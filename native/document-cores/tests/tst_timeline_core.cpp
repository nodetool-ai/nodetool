#include "common/id_seed.h"
#include "common/save_json.h"
#include "timeline/timeline_c_abi.h"
#include "timeline/timeline_core.h"

#include <algorithm>
#include <clocale>
#include <cmath>
#include <iostream>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

namespace {

namespace savejson = nodetool::document_cores::savejson;
using namespace nodetool::document_cores::timeline;
using nodetool::document_cores::mintDeterministicId;

struct TestContext {
    int failures = 0;

    void check(bool cond, std::string_view msg) {
        if (!cond) {
            std::cerr << "FAIL: " << msg << '\n';
            ++failures;
        }
    }
};

void testRegistryAndDomains(TestContext& ctx) {
    const CommandRegistry& reg = defaultCommandRegistry();
    ctx.check(reg.size() == 90U, "defaultCommandRegistry has all 90 canonical timeline ops");

    // Disjoint-domain checks: ONLY Markers <-> Clips are independent.
    ctx.check(areDomainsIndependent(MutationDomain::Markers, MutationDomain::Clips), "markers <-> clips independent");
    ctx.check(areDomainsIndependent(MutationDomain::Clips, MutationDomain::Markers), "clips <-> markers independent");
    ctx.check(!areDomainsIndependent(MutationDomain::Markers, MutationDomain::Markers), "markers <-> markers conflict");
    ctx.check(!areDomainsIndependent(MutationDomain::Clips, MutationDomain::Clips), "clips <-> clips conflict");
    ctx.check(!areDomainsIndependent(MutationDomain::Tracks, MutationDomain::Clips), "tracks <-> clips conflict");
    ctx.check(!areDomainsIndependent(MutationDomain::Meta, MutationDomain::Markers), "meta <-> markers conflict");
    ctx.check(!areDomainsIndependent(MutationDomain::Global, MutationDomain::Markers), "global <-> markers conflict");

    ctx.check(classifyOpDomain("markers.add") == MutationDomain::Markers, "markers.add domain");
    ctx.check(classifyOpDomain("moveClips") == MutationDomain::Clips, "moveClips domain");
    ctx.check(classifyOpDomain("createTrack") == MutationDomain::Tracks, "createTrack domain");
    ctx.check(classifyOpDomain("setTimelineMeta") == MutationDomain::Meta, "setTimelineMeta domain");
    ctx.check(classifyOpDomain("replaceTimeline") == MutationDomain::Global, "replaceTimeline domain");
    ctx.check(classifyOpDomain("nonexistentOp") == MutationDomain::Global, "unknown op defaults to global");

    const std::vector<std::string_view> clipsOnly = {"moveClips", "trimClip", "splitClips"};
    const std::vector<std::string_view> mixed = {"moveClips", "createTrack"};
    ctx.check(canRebaseIndependent("markers.add", clipsOnly), "markers.add rebases over clips-only intervening ops");
    ctx.check(!canRebaseIndependent("markers.add", mixed), "markers.add rejects rebase over tracks op");
    ctx.check(!canRebaseIndependent("moveClips", clipsOnly), "moveClips rejects rebase over clips op");
    const std::vector<std::string_view> markersOnly = {"markers.add", "markers.update"};
    ctx.check(canRebaseIndependent("splitClips", markersOnly), "splitClips rebases over markers-only ops");

    // CPP-164: classifyOpSpecDomain returns std::nullopt on malformed JSON without throwing.
    ctx.check(!classifyOpSpecDomain("{").has_value(), "classifyOpSpecDomain returns nullopt on malformed JSON");
    ctx.check(!classifyOpSpecDomain("[{\"op\":\"moveClips\"").has_value(), "classifyOpSpecDomain returns nullopt on truncated array");

    // CPP-4: custom CommandRegistry owns its specs and names safely after caller storage expires.
    std::unique_ptr<TimelineDocumentCore> customCore;
    {
        std::string opName = "custom.noop";
        std::vector<CommandSpec> localSpecs = {
            {opName, MutationDomain::Meta, [](savejson::Ordered&, const savejson::Ordered&, std::string_view, std::uint64_t) {
                 return OpExecResult{true, false, {}, {}, savejson::Ordered::object()};
             }},
        };
        CommandRegistry tempReg(localSpecs);
        customCore = std::make_unique<TimelineDocumentCore>(tempReg);
        opName = "MUTATED_NAME";
        localSpecs.clear();
    }
    auto customRes = customCore->applyOp(R"({"op":"custom.noop"})", "seed", 0);
    ctx.check(customRes.ok && !customRes.changed, "custom CommandRegistry outlives caller backing storage");
}

void testCoreOpsDeltaAndInverse(TestContext& ctx) {
    TimelineDocumentCore core;
    const std::string seed = "0123456789abcdef0123456789abcdef";

    // Create tracks deterministically
    auto r1 = core.applyOp(R"({"op":"createTrack","type":"video","name":"V1"})", seed, 0);
    ctx.check(r1.ok && r1.changed && r1.revision == 1, "createTrack V1 succeeds");
    const std::string v1Id = mintDeterministicId(seed, 0, 0);
    ctx.check(r1.idMap["track"] == v1Id, "createTrack deterministic id");
    ctx.check(r1.domain == "tracks", "createTrack domain is tracks");
    ctx.check(classifyDeltaDomain(r1.delta) == MutationDomain::Tracks, "createTrack delta domain is tracks");

    auto r2 = core.applyOp(R"({"op":"createTrack","type":"audio","name":"A1"})", seed, 1);
    ctx.check(r2.ok && r2.changed && r2.revision == 2, "createTrack A1 succeeds");
    const std::string a1Id = mintDeterministicId(seed, 1, 0);

    // Add clips + split + move + trim + marker
    const std::string addClipOp =
        R"({"op":"addClip","clip":{"trackId":")" + v1Id +
        R"(","name":"Shot 1","mediaType":"video","startMs":0,"durationMs":4000,"inPointMs":0,"outPointMs":4000}})";
    auto r3 = core.applyOp(addClipOp, seed, 2);
    ctx.check(r3.ok && r3.changed && r3.revision == 3, "addClip succeeds");
    const std::string c1Id = mintDeterministicId(seed, 2, 0);
    ctx.check(r3.idMap["clip"] == c1Id, "addClip deterministic id");
    ctx.check(classifyDeltaDomain(r3.delta) == MutationDomain::Clips, "addClip delta domain is clips");

    // Split clip at 1500ms
    const std::string splitOp =
        R"({"op":"splitClips","scope":"clip","clipId":")" + c1Id.substr(0, 12) + R"(","atMs":1500})";
    auto r4 = core.applyOp(splitOp, seed, 3);
    ctx.check(r4.ok && r4.changed && r4.revision == 4, "splitClips with 12-hex prefix succeeds");
    const std::string c2Id = mintDeterministicId(seed, 3, 0);
    ctx.check(r4.idMap["clip"] == c2Id, "splitClips deterministic right id");
    ctx.check(core.document()["clips"].size() == 2U, "splitClips creates 2 clips");
    ctx.check(core.document()["clips"][0]["durationMs"] == 1500.0, "left half duration 1500");
    ctx.check(core.document()["clips"][1]["startMs"] == 1500.0, "right half start 1500");
    ctx.check(core.document()["clips"][1]["durationMs"] == 2500.0, "right half duration 2500");

    // Disjoint marker add
    auto r5 = core.applyOp(R"({"op":"markers.add","timeMs":1250.4,"label":"Beat 1","color":"#34A853"})", seed, 4);
    ctx.check(r5.ok && r5.changed && r5.revision == 5, "markers.add succeeds");
    ctx.check(r5.domain == "markers", "markers.add domain is markers");
    ctx.check(classifyDeltaDomain(r5.delta) == MutationDomain::Markers, "markers.add delta domain is markers");
    ctx.check(!r5.delta.contains("removed") && !r5.delta.contains("inserted"), "markers delta omits clip fields");

    // Undo / redo via inverseDelta & delta round-trip
    const std::string snapBeforeSplit = [&] {
        TimelineDocumentCore replay;
        (void)replay.init(savejson::stringify(r3.document, 0));
        return replay.getSnapshot(0);
    }();
    TimelineDocumentCore roundtrip;
    (void)roundtrip.init(snapBeforeSplit);
    auto fwd = roundtrip.applyDelta(savejson::stringify(r4.delta, 0));
    ctx.check(fwd.ok && fwd.changed, "applyDelta forward split succeeds");
    ctx.check(savejson::stringify(fwd.document, 0) == savejson::stringify(r4.document, 0), "forward delta matches doc");

    auto inv = roundtrip.applyDelta(savejson::stringify(r4.inverseDelta, 0));
    ctx.check(inv.ok && inv.changed, "applyDelta inverse split succeeds");
    ctx.check(roundtrip.getSnapshot(0) == snapBeforeSplit, "inverseDelta restores exact snapshot");

    // Atomic batch rollback with failedIndex
    const std::string snapRev5 = core.getSnapshot(0);
    const std::string badBatch =
        R"([{"op":"markers.add","timeMs":500,"label":"Temp"},{"op":"removeTrack","trackId":"missing_track"}])";
    auto failBatch = core.applyBatch(badBatch, seed);
    ctx.check(!failBatch.ok, "failing batch rejected");
    ctx.check(failBatch.failedIndex.has_value() && *failBatch.failedIndex == 1U, "failedIndex == 1");
    ctx.check(core.revision() == 5, "revision unchanged after failed batch");
    ctx.check(core.getSnapshot(0) == snapRev5, "document unchanged after failed batch");

    // Add audio clip & test crossfade + fades + speed + MIDI + keyframes + automation + metadata
    const std::string batchOk =
        std::string(R"([)") +
        R"({"op":"addClip","clip":{"id":"aud1","trackId":")" + a1Id + R"(","mediaType":"audio","startMs":0,"durationMs":2000}},)" +
        R"({"op":"addClip","clip":{"id":"aud2","trackId":")" + a1Id + R"(","mediaType":"audio","startMs":2000,"durationMs":2000}},)" +
        R"({"op":"applyAudioCrossfades","clipIds":["aud1","aud2"],"durationMs":400},)" +
        R"({"op":"setClipsGain","clipIds":["aud1"],"db":-6.5,"mode":"set"},)" +
        R"({"op":"setTrackAutomationMode","trackId":")" + a1Id + R"(","mode":"write"},)" +
        R"({"op":"writeTrackAutomationPass","trackId":")" + a1Id + R"(","param":"volumeDb","pass":{"startMs":0,"endMs":1000,"samples":[{"timeMs":0,"value":0},{"timeMs":1000,"value":-3.25}]}},)" +
        R"({"op":"setTimelineMeta","name":"Demo Cut","fps":29.97,"width":1920,"height":1080,"durationMs":4000})" +
        R"(])";
    auto goodBatch = core.applyBatch(batchOk, seed);
    ctx.check(goodBatch.ok && goodBatch.changed && goodBatch.revision == 6, "multi-family batch succeeds");
    ctx.check(goodBatch.domain == "global", "mixed-domain batch classifies as global");
}

void testAstraRegressions(TestContext& ctx) {
    const std::string seed = "11111111111111111111111111111111";

    // CPP-1 & CPP-22: wrapped metadata edit + round-trip delta/inverse without dangling refs or duplicate keys.
    {
        TimelineDocumentCore wrapped;
        auto initRes = wrapped.init(R"({"id":"tl1","name":"Old","document":{"tracks":[],"clips":[],"markers":[]}})");
        ctx.check(initRes.ok, "CPP-22 init wrapped timeline");
        const std::string snapBefore = wrapped.getSnapshot(0);
        auto metaRes = wrapped.applyOp(R"({"op":"setTimelineMeta","name":"New","templateId":"tmpl1"})", seed, 0);
        ctx.check(metaRes.ok && metaRes.changed, "CPP-22 wrapped setTimelineMeta succeeds");
        ctx.check(wrapped.document()["name"] == "New", "CPP-22 envelope name updated");
        ctx.check(!wrapped.document()["document"].contains("name"), "CPP-22 inner name not duplicated");
        ctx.check(wrapped.document()["document"]["templateId"] == "tmpl1", "CPP-1/22 inner templateId written");

        TimelineDocumentCore mirror;
        (void)mirror.init(snapBefore);
        auto fwd = mirror.applyDelta(savejson::stringify(metaRes.delta, 0));
        ctx.check(fwd.ok && fwd.changed && mirror.document()["name"] == "New", "CPP-22 mirror forward delta");
        auto inv = mirror.applyDelta(savejson::stringify(metaRes.inverseDelta, 0));
        ctx.check(inv.ok && inv.changed && mirror.document()["name"] == "Old", "CPP-22 inverse restores Old name");
        ctx.check(!mirror.document()["document"].contains("templateId"), "CPP-22 inverse removes templateId");

        // Envelope-only name edit reports changed == true.
        auto envOnly = wrapped.applyOp(R"({"op":"setTimelineMeta","name":"RenamedOnly"})", seed, 1);
        ctx.check(envOnly.ok && envOnly.changed && envOnly.document["name"] == "RenamedOnly", "CPP-22 envelope-only change detected");
    }

    // CPP-2: addClip on initialized doc with absent clips array (must not invalidate track ref).
    {
        TimelineDocumentCore core;
        auto initRes = core.init(R"({"tracks":[{"id":"v","type":"video","name":"V","index":0,"visible":true,"locked":false}]})");
        ctx.check(initRes.ok, "CPP-2 init without clips array");
        auto addRes = core.applyOp(R"({"op":"addClip","clip":{"trackId":"v","startMs":0,"durationMs":1000}})", seed, 0);
        ctx.check(addRes.ok && addRes.changed, "CPP-2 addClip initializes clips safely");
        ctx.check(core.document()["clips"][0]["trackId"] == "v", "CPP-2 clip trackId intact");
        // CPP-35: canonical defaults supplied.
        ctx.check(core.document()["clips"][0]["sourceType"] == "generated", "CPP-35 sourceType default");
        ctx.check(core.document()["clips"][0]["locked"] == false, "CPP-35 locked default");
        ctx.check(core.document()["clips"][0]["status"] == "draft", "CPP-35 status default");
    }

    // CPP-10: reject oversized 4294967296 track index and row-diff index.
    {
        TimelineDocumentCore core;
        auto badTrack = core.applyOp(R"({"op":"createTrack","type":"video","atIndex":4294967296})", seed, 0);
        ctx.check(!badTrack.ok && badTrack.errorCode == "invalid_argument", "CPP-10 reject oversized atIndex");
        auto badDelta = core.applyDelta(
            R"({"kind":"timeline","tracks":{"removed":[],"inserted":[{"index":4294967296,"track":{"id":"t1"}}]}})");
        ctx.check(!badDelta.ok && badDelta.errorCode == "invalid_argument", "CPP-10 reject oversized delta index");
    }

    // CPP-11: pattern-head trim with huge deltaMs rejected safely.
    {
        TimelineDocumentCore core;
        (void)core.init(
            R"({"tracks":[{"id":"m","type":"midi","name":"M","index":0,"visible":true,"locked":false}],"clips":[{"id":"p1","trackId":"m","name":"P","mediaType":"midi","sourceType":"generated","status":"draft","locked":false,"startMs":1000,"durationMs":1000,"versions":[],"pattern":{"version":1,"seed":0,"lengthSteps":16,"stepRate":"1/16","playback":"forward","legato":false,"swing":0,"swingDivision":"1/16","pitchSource":"off","scale":"chromatic","noTranspose":false,"scaleQuantize":false,"midiChannel":1,"automationMode":"latch","mono":false,"name":"P","rows":[]}}]})");
        auto badTrim = core.applyOp(R"({"op":"trimClip","clipId":"p1","edge":"start","deltaMs":1e20})", seed, 0);
        ctx.check(!badTrim.ok, "CPP-11 huge pattern-head trim rejected");
    }

    // CPP-13: duplicate deterministically minted IDs rejected with duplicate_id.
    {
        TimelineDocumentCore core;
        auto m1 = core.applyOp(R"({"op":"markers.add","timeMs":100,"label":"A"})", seed, 0);
        ctx.check(m1.ok && m1.changed, "CPP-13 first marker succeeds");
        auto m2 = core.applyOp(R"({"op":"markers.add","timeMs":200,"label":"B"})", seed, 0);
        ctx.check(!m2.ok && m2.errorCode == "duplicate_id", "CPP-13 duplicate minted marker returns duplicate_id");
        ctx.check(core.revision() == 1, "CPP-13 revision unchanged on duplicate_id");

        auto t1 = core.applyOp(R"({"op":"createTrack","type":"video","name":"V"})", seed, 0);
        ctx.check(t1.ok, "CPP-13 first track succeeds");
        auto t2 = core.applyOp(R"({"op":"createTrack","type":"video","name":"V2"})", seed, 0);
        ctx.check(!t2.ok && t2.errorCode == "duplicate_id", "CPP-13 duplicate minted track returns duplicate_id");
    }

    // CPP-23: transcription CAS checks full clip semantic equality.
    {
        TimelineDocumentCore core;
        (void)core.init(
            R"({"tracks":[{"id":"a","type":"audio","name":"A","index":0,"visible":true,"locked":false}],"clips":[{"id":"c1","trackId":"a","name":"VO","mediaType":"audio","sourceType":"imported","status":"generated","locked":false,"startMs":0,"durationMs":1000,"inPointMs":0,"outPointMs":1000,"currentAssetId":"assetA","versions":[]}]})");
        const std::string staleExpected =
            R"({"id":"c1","trackId":"a","name":"VO","mediaType":"audio","sourceType":"imported","status":"generated","locked":false,"startMs":0,"durationMs":1000,"inPointMs":0,"outPointMs":1000,"currentAssetId":"assetA","versions":[]})";
        auto trimRes = core.applyOp(R"({"op":"trimClip","clipId":"c1","edge":"start","deltaMs":-500})", seed, 0);
        ctx.check(trimRes.ok, "CPP-23 trim before transcription succeeds");
        auto txFail = core.applyOp(
            std::string(R"({"op":"assist.applyTranscription","clipId":"c1","expectedClip":)") + staleExpected +
                R"(,"words":[{"word":"hi","startMs":0,"endMs":200}]})",
            seed, 1);
        ctx.check(!txFail.ok && txFail.errorCode == "conflict", "CPP-23 stale expectedClip rejected with conflict");
    }

    // CPP-24: deleting a group preserves and ungroups children; rejects locked child.
    {
        TimelineDocumentCore core;
        (void)core.init(
            R"({"tracks":[{"id":"v","type":"video","name":"V","index":0,"visible":true,"locked":false}],"clips":[{"id":"g","trackId":"v","name":"G","mediaType":"group","sourceType":"generated","status":"draft","locked":false,"startMs":0,"durationMs":1000,"versions":[]},{"id":"child","trackId":"v","name":"C","mediaType":"video","sourceType":"generated","status":"draft","locked":false,"startMs":0,"durationMs":1000,"parentId":"g","versions":[]}]})");
        auto delRes = core.applyOp(R"({"op":"deleteClips","clipId":"g","linked":true})", seed, 0);
        ctx.check(delRes.ok && delRes.changed, "CPP-24 delete group succeeds");
        ctx.check(core.document()["clips"].size() == 1U, "CPP-24 child retained when group deleted");
        ctx.check(core.document()["clips"][0]["id"] == "child", "CPP-24 surviving clip is child");
        ctx.check(!core.document()["clips"][0].contains("parentId"), "CPP-24 child ungrouped");

        TimelineDocumentCore lockedCore;
        (void)lockedCore.init(
            R"({"tracks":[{"id":"v","type":"video","name":"V","index":0,"visible":true,"locked":false}],"clips":[{"id":"g","trackId":"v","name":"G","mediaType":"group","sourceType":"generated","status":"draft","locked":false,"startMs":0,"durationMs":1000,"versions":[]},{"id":"child","trackId":"v","name":"C","mediaType":"video","sourceType":"generated","status":"draft","locked":true,"startMs":0,"durationMs":1000,"parentId":"g","versions":[]}]})");
        auto delLocked = lockedCore.applyOp(R"({"op":"deleteClips","clipId":"g","linked":true})", seed, 0);
        ctx.check(!delLocked.ok && delLocked.errorCode == "conflict", "CPP-24 reject group delete when child is locked");
    }

    // CPP-25: removeTrack rejects locked track and cleans up mediaTracks & bindings.
    {
        TimelineDocumentCore core;
        (void)core.init(
            R"({"tracks":[{"id":"v1","type":"video","name":"V1","index":0,"visible":true,"locked":true},{"id":"v2","type":"video","name":"V2","index":1,"visible":true,"locked":false}],"clips":[{"id":"a","trackId":"v1","name":"A","mediaType":"video","sourceType":"generated","status":"draft","locked":false,"startMs":0,"durationMs":1000,"versions":[]},{"id":"b","trackId":"v2","name":"B","mediaType":"video","sourceType":"generated","status":"draft","locked":false,"startMs":0,"durationMs":1000,"trackBinding":{"trackId":"mt1","mode":"position"},"versions":[]}],"mediaTracks":[{"id":"mt1","clipId":"a","sourceAssetId":"s","name":"T","kind":"point","sourceStartMs":0,"sourceEndMs":1000,"samples":[],"status":"ready"}]})");
        auto rmLocked = core.applyOp(R"({"op":"removeTrack","trackId":"v1"})", seed, 0);
        ctx.check(!rmLocked.ok && rmLocked.errorCode == "conflict", "CPP-25 reject locked track removal");
        (void)core.applyOp(R"({"op":"setTrack","trackId":"v1","property":"locked","value":false})", seed, 1);
        auto rmOk = core.applyOp(R"({"op":"removeTrack","trackId":"v1"})", seed, 2);
        ctx.check(rmOk.ok && rmOk.changed, "CPP-25 unlocked track removal succeeds");
        ctx.check(core.document()["mediaTracks"].empty(), "CPP-25 owned mediaTracks removed");
        ctx.check(!core.document()["clips"][0].contains("trackBinding"), "CPP-25 dangling trackBinding cleared");
    }

    // CPP-26 & CPP-27 & CPP-28 & CPP-29: short track prefix exclusion, locked joinFade, paste eligibility, failed range trim abort.
    {
        const std::string tid = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        TimelineDocumentCore core;
        (void)core.init(
            std::string(R"({"tracks":[{"id":")") + tid +
            R"(","type":"video","name":"V","index":0,"visible":true,"locked":false}],"clips":[{"id":"c1","trackId":")" +
            tid + R"(","name":"C1","mediaType":"video","sourceType":"generated","status":"draft","locked":false,"startMs":0,"durationMs":1000,"versions":[]}]})");
        auto rmExcl = core.applyOp(
            std::string(R"({"op":"removeRange","startMs":0,"endMs":1000,"untargetedTrackIds":[")") + tid.substr(0, 12) + R"("]})",
            seed, 0);
        ctx.check(rmExcl.ok && !rmExcl.changed, "CPP-27 short track prefix excludes clip from removeRange");
        ctx.check(core.document()["clips"].size() == 1U, "CPP-27 clip preserved");

        auto pasteExcl = core.applyOp(
            std::string(R"({"op":"paste","atMs":0,"untargetedTrackIds":[")") + tid +
                R"("],"clips":[{"id":"p","trackId":")" + tid + R"(","mediaType":"video","startMs":0,"durationMs":500}]})",
            seed, 1);
        ctx.check(!pasteExcl.ok && pasteExcl.errorCode == "conflict", "CPP-28 paste rejects when all destination tracks excluded");

        TimelineDocumentCore remapCore;
        (void)remapCore.init(
            R"({"tracks":[{"id":"v","type":"video","name":"V","index":0,"visible":true,"locked":false}],"clips":[{"id":"c1","trackId":"v","name":"C1","mediaType":"video","sourceType":"generated","status":"draft","locked":false,"startMs":0,"durationMs":2000,"versions":[],"timeRemap":{"keyframes":[{"t":0,"sourceMs":0},{"t":1,"sourceMs":500}]}},{"id":"c2","trackId":"v","name":"C2","mediaType":"video","sourceType":"generated","status":"draft","locked":false,"startMs":2000,"durationMs":1000,"versions":[]}]})");
        auto rmRemap = remapCore.applyOp(R"({"op":"removeRange","startMs":1000,"endMs":2000,"ripple":true})", seed, 0);
        ctx.check(!rmRemap.ok, "CPP-29 removeRange aborts on untrimmable remapped clip");
        ctx.check(remapCore.document()["clips"][1]["startMs"] == 2000.0, "CPP-29 second clip did not ripple after failure");

        TimelineDocumentCore lockFadeCore;
        (void)lockFadeCore.init(
            R"({"tracks":[{"id":"v","type":"video","name":"V","index":0,"visible":true,"locked":false}],"clips":[{"id":"c1","trackId":"v","name":"C1","mediaType":"video","sourceType":"generated","status":"draft","locked":true,"startMs":0,"durationMs":1000,"versions":[]},{"id":"c2","trackId":"v","name":"C2","mediaType":"video","sourceType":"generated","status":"draft","locked":false,"startMs":1000,"durationMs":1000,"versions":[]}]})");
        auto fadeRes = lockFadeCore.applyOp(R"({"op":"removeRange","startMs":1000,"endMs":2000,"ripple":true,"joinFadeMs":250})", seed, 0);
        ctx.check(fadeRes.ok && fadeRes.changed, "CPP-26 removeRange with joinFadeMs succeeds");
        ctx.check(!lockFadeCore.document()["clips"][0].contains("fadeOutMs"), "CPP-26 locked clip did not receive fade");
    }

    // CPP-30 & CPP-31 & CPP-32: split caption ownership, animations, paramCurves, MIDI durationTick, merge.
    {
        TimelineDocumentCore core;
        (void)core.init(
            R"({"tracks":[{"id":"v","type":"video","name":"V","index":0,"visible":true,"locked":false}],"clips":[{"id":"c1","trackId":"v","name":"C1","mediaType":"video","sourceType":"generated","status":"draft","locked":false,"startMs":0,"durationMs":1000,"inPointMs":0,"outPointMs":1000,"currentAssetId":"asset1","fadeOutMs":100,"versions":[],"caption":{"words":[{"word":"cross","startMs":400,"endMs":600}]},"animations":[{"id":"animIn","role":"in","preset":"fadeIn","durationMs":200}],"paramCurves":[{"property":"volumeDb","keyframes":[{"t":0,"value":0},{"t":1,"value":-10}]}]}]})");
        auto splitRes = core.applyOp(R"({"op":"splitClips","scope":"clip","clipId":"c1","atMs":500})", seed, 0);
        ctx.check(splitRes.ok && splitRes.changed, "CPP-30 split succeeds");
        const auto& left = core.document()["clips"][0];
        const auto& right = core.document()["clips"][1];
        ctx.check(left["caption"]["words"].size() == 1U && left["caption"]["words"][0]["endMs"] == 500.0, "CPP-30 crossing word kept & clipped on left");
        ctx.check(right["caption"]["words"].empty(), "CPP-30 crossing word not duplicated on right");
        ctx.check(left["animations"].size() == 1U && right["animations"].empty(), "CPP-30 'in' animation stays on left only");
        ctx.check(left["paramCurves"][0]["keyframes"][1]["value"] == -5.0, "CPP-30 left paramCurve sliced at midpoint");
        ctx.check(right["paramCurves"][0]["keyframes"][0]["value"] == -5.0, "CPP-30 right paramCurve sliced at midpoint");

        // CPP-31: merge rejects non-contiguous source windows.
        TimelineDocumentCore ncCore;
        (void)ncCore.init(
            R"({"tracks":[{"id":"v","type":"video","name":"V","index":0,"visible":true,"locked":false}],"clips":[{"id":"c1","trackId":"v","name":"C1","mediaType":"video","sourceType":"generated","status":"draft","locked":false,"startMs":0,"durationMs":1000,"inPointMs":0,"outPointMs":1000,"currentAssetId":"asset1","versions":[]},{"id":"c2","trackId":"v","name":"C2","mediaType":"video","sourceType":"generated","status":"draft","locked":false,"startMs":1000,"durationMs":1000,"inPointMs":5000,"outPointMs":6000,"currentAssetId":"asset1","versions":[]}]})");
        auto badMerge = ncCore.applyOp(R"({"op":"mergeClipsAt","timeMs":1000})", seed, 0);
        ctx.check(badMerge.ok && !badMerge.changed, "CPP-31 non-contiguous source windows not merged");

        // CPP-32: MIDI durationTick resize & split.
        TimelineDocumentCore midiCore;
        (void)midiCore.init(
            R"({"tempo":{"bpm":120,"offsetMs":0,"timeSignature":{"beatsPerBar":4,"beatUnit":4}},"tracks":[{"id":"m","type":"midi","name":"M","index":0,"visible":true,"locked":false}],"clips":[{"id":"mc","trackId":"m","name":"MC","mediaType":"midi","sourceType":"generated","status":"draft","locked":false,"startMs":0,"durationMs":1000,"inPointMs":0,"outPointMs":1000,"versions":[],"notes":[{"id":"n1","pitch":60,"velocity":100,"startTick":0,"durationTick":1400}]}]})");
        auto splitMidi = midiCore.applyOp(R"({"op":"splitClips","scope":"clip","clipId":"mc","atMs":500,"crossing":"split"})", seed, 0);
        ctx.check(splitMidi.ok && splitMidi.changed, "CPP-32 MIDI split succeeds");
        ctx.check(midiCore.document()["clips"][0]["notes"][0]["durationTick"] == 960, "CPP-32 left note 960 ticks");
        ctx.check(midiCore.document()["clips"][1]["notes"][0]["durationTick"] == 440, "CPP-32 right note 440 ticks");
        ctx.check(midiCore.document()["clips"][1]["notes"][0]["id"] != "n1", "CPP-32 split right note got fresh deterministic ID");
        ctx.check(midiCore.document()["clips"][1]["inPointMs"] == 0.0, "CPP-32 right MIDI inPointMs reset to 0");

        auto resizeMidi = midiCore.applyOp(R"({"op":"midi.resizeNotes","clipId":"mc","noteIds":["n1"],"deltaTick":120,"minTick":1})", seed, 1);
        ctx.check(resizeMidi.ok && resizeMidi.changed, "CPP-32 midi.resizeNotes succeeds");
        ctx.check(midiCore.document()["clips"][0]["notes"][0]["durationTick"] == 1080, "CPP-32 durationTick updated");
        ctx.check(!midiCore.document()["clips"][0]["notes"][0].contains("durationTicks"), "CPP-32 no durationTicks typo");
    }

    // CPP-33, CPP-34, CPP-111: canonical keyframe schema, allowlists, simultaneous moveMany.
    {
        TimelineDocumentCore core;
        (void)core.init(
            R"({"tracks":[{"id":"v","type":"video","name":"V","index":0,"visible":true,"locked":false}],"clips":[{"id":"c1","trackId":"v","name":"C1","mediaType":"video","sourceType":"generated","status":"draft","locked":false,"startMs":0,"durationMs":1000,"versions":[]}]})");
        auto badKfField = core.applyOp(R"({"op":"keyframes.field","clipId":"c1","field":"id","value":7})", seed, 0);
        ctx.check(!badKfField.ok && badKfField.errorCode == "invalid_argument", "CPP-34 keyframes.field rejects id mutation");
        auto badPatch = core.applyOp(R"({"op":"patchClip","clipId":"c1","patch":{"trackId":null}})", seed, 1);
        ctx.check(!badPatch.ok && badPatch.errorCode == "invalid_argument", "CPP-34 patchClip rejects null trackId");
        auto badPasteAttr = core.applyOp(R"({"op":"pasteAttributes","selectedIds":["c1"],"source":{"id":"other"},"groups":["id"]})", seed, 2);
        ctx.check(!badPasteAttr.ok && badPasteAttr.errorCode == "invalid_argument", "CPP-34 pasteAttributes rejects id group");

        auto kf0 = core.applyOp(R"({"op":"keyframes.field","clipId":"c1","field":"opacity","atMs":0,"value":0})", seed, 3);
        auto kf5 = core.applyOp(R"({"op":"keyframes.field","clipId":"c1","field":"opacity","atMs":500,"value":1})", seed, 4);
        ctx.check(kf0.ok && kf5.ok, "CPP-33 canonical keyframe writes succeed");
        const auto& anim0 = core.document()["clips"][0]["animations"][0];
        ctx.check(anim0["preset"] == "custom" && anim0["role"] == "emphasis" && anim0.contains("id"), "CPP-33 canonical animation shape");
        ctx.check(anim0["custom"]["curves"][0]["keyframes"][1]["t"] == 0.5, "CPP-33 normalized t == 0.5");

        auto mv = core.applyOp(
            R"({"op":"keyframes.moveMany","clipId":"c1","keys":[{"row":"opacity","timeMs":0},{"row":"opacity","timeMs":500}],"deltaMs":500})",
            seed, 5);
        ctx.check(mv.ok && mv.changed, "CPP-111 moveMany succeeds");
        const auto& kfs = core.document()["clips"][0]["animations"][0]["custom"]["curves"][0]["keyframes"];
        ctx.check(kfs.size() == 2U && kfs[0]["t"] == 0.5 && kfs[1]["t"] == 1.0, "CPP-111 keys moved once to [0.5, 1.0]");
    }

    // CPP-35, CPP-36, CPP-110, CPP-112, CPP-113, CPP-114, CPP-115, CPP-116, CPP-88.
    {
        TimelineDocumentCore core;
        auto t = core.applyOp(R"({"op":"createTrack","type":"audio","name":"A"})", seed, 0);
        const std::string aid = t.idMap["track"].get<std::string>();
        auto pass = core.applyOp(
            std::string(R"({"op":"writeTrackAutomationPass","trackId":")") + aid +
                R"(","param":"pan","target":{"param":"pan","kind":"mixer"},"pass":{"startMs":0,"endMs":1000,"samples":[{"timeMs":0,"value":0},{"timeMs":1000,"value":0.5}]}})",
            seed, 1);
        ctx.check(pass.ok && pass.changed, "CPP-110 first automation pass succeeds");
        ctx.check(core.document()["tracks"][0]["automation"][0].contains("id"), "CPP-110 automation lane has id");
        auto pass2 = core.applyOp(
            std::string(R"({"op":"writeTrackAutomationPass","trackId":")") + aid +
                R"(","param":"pan","target":{"kind":"mixer","param":"pan"},"pass":{"startMs":0,"endMs":1000,"samples":[{"timeMs":0,"value":0},{"timeMs":1000,"value":0.2}]}})",
            seed, 2);
        ctx.check(pass2.ok && core.document()["tracks"][0]["automation"].size() == 1U, "CPP-110 reordered target key matches existing lane");

        // CPP-116: mixer pan out of range rejected.
        auto badPan = core.applyOp(std::string(R"({"op":"setTrackMixer","trackId":")") + aid + R"(","pan":8})", seed, 3);
        ctx.check(!badPan.ok && badPan.errorCode == "invalid_argument", "CPP-116 out-of-range pan rejected");

        // CPP-35: addTextOnTop writes textStyle.text.
        auto txt = core.applyOp(R"({"op":"addTextOnTop","atMs":0,"text":"Hello"})", seed, 4);
        ctx.check(txt.ok && txt.changed, "CPP-35 addTextOnTop succeeds");
        ctx.check(core.document()["clips"][0]["textStyle"]["text"] == "Hello", "CPP-35 canonical textStyle.text");
        ctx.check(!core.document()["clips"][0].contains("text"), "CPP-35 no stray top-level text");

        // CPP-112: duplicate & duplicateWithGap offsets.
        TimelineDocumentCore dupCore;
        (void)dupCore.init(
            R"({"tracks":[{"id":"v","type":"video","name":"V","index":0,"visible":true,"locked":false}],"clips":[{"id":"c1","trackId":"v","name":"C1","mediaType":"video","sourceType":"generated","status":"draft","locked":false,"startMs":0,"durationMs":250,"versions":[]}]})");
        auto d0 = dupCore.applyOp(R"({"op":"duplicate","clipId":"c1","offsetMs":0})", seed, 0);
        ctx.check(d0.ok && dupCore.document()["clips"][1]["startMs"] == 250.0, "CPP-112 duplicate offsetMs=0 starts at 250");
        TimelineDocumentCore dupGapCore;
        (void)dupGapCore.init(
            R"({"tracks":[{"id":"v","type":"video","name":"V","index":0,"visible":true,"locked":false}],"clips":[{"id":"c1","trackId":"v","name":"C1","mediaType":"video","sourceType":"generated","status":"draft","locked":false,"startMs":0,"durationMs":250,"versions":[]}]})");
        auto dg = dupGapCore.applyOp(R"({"op":"duplicateWithGap","clipId":"c1"})", seed, 0);
        ctx.check(dg.ok && dupGapCore.document()["clips"][1]["startMs"] == 1250.0, "CPP-112 duplicateWithGap starts at 1250");

        // CPP-113: altDragCopy moves original ID, leaves copy at original position.
        TimelineDocumentCore altCore;
        (void)altCore.init(
            R"({"tracks":[{"id":"v","type":"video","name":"V","index":0,"visible":true,"locked":false}],"clips":[{"id":"a","trackId":"v","name":"A","mediaType":"video","sourceType":"generated","status":"draft","locked":false,"startMs":0,"durationMs":500,"versions":[]}]})");
        auto alt = altCore.applyOp(R"({"op":"altDragCopy","clipId":"a","deltaMs":1000})", seed, 0);
        ctx.check(alt.ok && alt.changed, "CPP-113 altDragCopy succeeds");
        const std::string copyId = alt.idMap["a"].get<std::string>();
        bool origMoved = false;
        bool copyStayed = false;
        for (const auto& c : altCore.document()["clips"]) {
            if (c["id"] == "a" && c["startMs"] == 1000.0) {
                origMoved = true;
            }
            if (c["id"] == copyId && c["startMs"] == 0.0) {
                copyStayed = true;
            }
        }
        ctx.check(origMoved && copyStayed, "CPP-113 original moved to 1000, copy stayed at 0");

        // CPP-115: setClipSpeed overflow rejected.
        auto badSpeed = altCore.applyOp(R"({"op":"setClipSpeed","clipId":"a","speedMultiplier":1e-308})", seed, 1);
        ctx.check(!badSpeed.ok && badSpeed.errorCode == "invalid_argument", "CPP-115 overflowing speed rejected");

        // CPP-116: overlapping fades keep sum <= span.
        (void)altCore.applyOp(R"({"op":"applyFades","clipIds":["a"],"fadeOutMs":450})", seed, 2);
        (void)altCore.applyOp(R"({"op":"applyFades","clipIds":["a"],"fadeInMs":300})", seed, 3);
        for (const auto& c : altCore.document()["clips"]) {
            if (c["id"] == "a") {
                const double fi = c.contains("fadeInMs") ? c["fadeInMs"].get<double>() : 0.0;
                const double fo = c.contains("fadeOutMs") ? c["fadeOutMs"].get<double>() : 0.0;
                ctx.check(fi + fo <= 500.0 + 1e-6, "CPP-116 overlapping fades constrained to <= durationMs");
            }
        }

        // CPP-36 & CPP-114: frameHold.add splits at playhead; frameHold.options preserves non-hold remap & holdOn='out'.
        TimelineDocumentCore fhCore;
        (void)fhCore.init(
            R"({"fps":30,"tracks":[{"id":"v","type":"video","name":"V","index":0,"visible":true,"locked":false},{"id":"a","type":"audio","name":"A","index":1,"visible":true,"locked":false}],"clips":[{"id":"v1","trackId":"v","name":"V1","mediaType":"video","sourceType":"generated","status":"draft","locked":false,"startMs":0,"durationMs":1000,"inPointMs":0,"outPointMs":1000,"linkId":"lnk","versions":[]},{"id":"a1","trackId":"a","name":"A1","mediaType":"audio","sourceType":"generated","status":"draft","locked":false,"startMs":0,"durationMs":1000,"inPointMs":0,"outPointMs":1000,"linkId":"lnk","versions":[]}]})");
        auto fhAdd = fhCore.applyOp(R"({"op":"frameHold.add","clipIds":["v1"],"atMs":400})", seed, 0);
        ctx.check(fhAdd.ok && fhAdd.changed, "CPP-36 frameHold.add succeeds");
        ctx.check(!fhCore.document()["clips"][0].contains("timeRemap"), "CPP-36 left segment not frozen");
        // Verify holdOn='out' picks last displayable frame (< 1000ms at 30fps).
        TimelineDocumentCore outCore;
        (void)outCore.init(
            R"({"fps":30,"tracks":[{"id":"v","type":"video","name":"V","index":0,"visible":true,"locked":false}],"clips":[{"id":"v1","trackId":"v","name":"V1","mediaType":"video","sourceType":"generated","status":"draft","locked":false,"startMs":0,"durationMs":1000,"inPointMs":0,"outPointMs":1000,"versions":[]}]})");
        auto holdOut = outCore.applyOp(R"({"op":"frameHold.options","clipIds":["v1"],"enabled":true,"holdOn":"out"})", seed, 0);
        ctx.check(holdOut.ok && holdOut.changed, "CPP-114 holdOn=out succeeds");
        const double outSrc = outCore.document()["clips"][0]["timeRemap"]["sourceTimeMs"].get<double>();
        ctx.check(outSrc < 1000.0 && outSrc > 960.0, "CPP-114 holdOn=out selects last displayable frame");

        // Verify frameHold.insertSegment ripples linked audio and clears timed content on inserted hold.
        TimelineDocumentCore insCore;
        (void)insCore.init(
            R"({"fps":30,"tracks":[{"id":"v","type":"video","name":"V","index":0,"visible":true,"locked":false},{"id":"a","type":"audio","name":"A","index":1,"visible":true,"locked":false}],"clips":[{"id":"v1","trackId":"v","name":"V1","mediaType":"video","sourceType":"generated","status":"draft","locked":false,"startMs":0,"durationMs":1000,"inPointMs":0,"outPointMs":1000,"linkId":"lnk","fadeInMs":100,"caption":{"words":[{"word":"hi","startMs":0,"endMs":200}]},"versions":[]},{"id":"a1","trackId":"a","name":"A1","mediaType":"audio","sourceType":"generated","status":"draft","locked":false,"startMs":0,"durationMs":1000,"inPointMs":0,"outPointMs":1000,"linkId":"lnk","versions":[]}]})");
        auto insRes = insCore.applyOp(R"({"op":"frameHold.insertSegment","clipId":"v1","atMs":500,"durationMs":200})", seed, 0);
        ctx.check(insRes.ok && insRes.changed, "CPP-36 frameHold.insertSegment succeeds");
        const std::string holdId = insRes.idMap["holdClip"].get<std::string>();
        double maxVideoEnd = 0.0;
        double maxAudioEnd = 0.0;
        bool holdCleared = false;
        for (const auto& c : insCore.document()["clips"]) {
            const double end = c["startMs"].get<double>() + c["durationMs"].get<double>();
            if (c["trackId"] == "v") {
                maxVideoEnd = std::max(maxVideoEnd, end);
            } else if (c["trackId"] == "a") {
                maxAudioEnd = std::max(maxAudioEnd, end);
            }
            if (c["id"] == holdId) {
                holdCleared = !c.contains("caption") && !c.contains("fadeInMs") && !c.contains("linkId");
            }
        }
        ctx.check(maxVideoEnd == 1200.0 && maxAudioEnd == 1200.0, "CPP-36 linked audio rippled to match video");
        ctx.check(holdCleared, "CPP-36 inserted hold cleared inherited timed content");

        TimelineDocumentCore optCore;
        (void)optCore.init(
            R"({"fps":30,"tracks":[{"id":"v","type":"video","name":"V","index":0,"visible":true,"locked":false}],"clips":[{"id":"rev","trackId":"v","name":"Rev","mediaType":"video","sourceType":"generated","status":"draft","locked":false,"startMs":0,"durationMs":1000,"inPointMs":0,"outPointMs":1000,"versions":[],"timeRemap":{"keyframes":[{"t":0,"sourceMs":1000},{"t":1,"sourceMs":0}]}}]})");
        auto disRev = optCore.applyOp(R"({"op":"frameHold.options","clipIds":["rev"],"enabled":false})", seed, 0);
        ctx.check(disRev.ok && !disRev.changed && optCore.document()["clips"][0].contains("timeRemap"), "CPP-114 non-hold remap preserved");

        // CPP-88: embedded NUL rejected in applyOp.
        static constexpr char kNulOp[] = "{\"op\":\"markers.add\",\"timeMs\":10}\0bad";
        const std::string_view nulOp(kNulOp, sizeof(kNulOp) - 1U);
        auto nulRes = core.applyOp(nulOp, seed, 9);
        ctx.check(!nulRes.ok && nulRes.errorCode == "invalid_json", "CPP-88 embedded NUL rejected");
    }
}

void testCAbiDisposalAndLocale(TestContext& ctx) {
    (void)std::setlocale(LC_NUMERIC, "de_DE.UTF-8");

    // CPP-168: RAII factory helper.
    UniqueNtTimelineHandle h = makeNtTimelineHandle();
    ctx.check(h != nullptr, "makeNtTimelineHandle succeeds");
    ctx.check(nt_tl_is_disposed(h.get()) == 0, "fresh handle not disposed");

    const std::string opA = "markers.add";
    const std::string opB = R"({"op":"moveClips","clipId":"c1","deltaMs":100})";
    const auto indStatus = nt_tl_are_ops_independent(
        h.get(), opA.data(), opA.size(), opB.data(), opB.size());
    ctx.check(indStatus == NT_DOC_OK, "nt_tl_are_ops_independent succeeds");
    const std::string indOut(nt_tl_last_output_ptr(h.get()), nt_tl_last_output_len(h.get()));
    const auto indJson = savejson::Ordered::parse(indOut);
    ctx.check(indJson["ok"] == true && indJson["independent"] == true, "markers.add vs moveClips independent via C ABI");

    const std::string opMeta = R"({"op":"setTimelineMeta","fps":23.976})";
    const std::string seed = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const auto metaStatus = nt_tl_apply_op(
        h.get(), opMeta.data(), opMeta.size(), seed.data(), seed.size(), 0);
    ctx.check(metaStatus == NT_DOC_OK, "setTimelineMeta float under de_DE.UTF-8 succeeds");
    const std::string metaOut(nt_tl_last_output_ptr(h.get()), nt_tl_last_output_len(h.get()));
    ctx.check(metaOut.find("23.976") != std::string::npos, "locale-independent decimal point formatting");

    // CPP-123: compact mutation omits document.
    const std::string opMarker = R"({"op":"markers.add","timeMs":100,"label":"M"})";
    const auto compactStatus = nt_tl_apply_op_compact(
        h.get(), opMarker.data(), opMarker.size(), seed.data(), seed.size(), 1);
    ctx.check(compactStatus == NT_DOC_OK, "nt_tl_apply_op_compact succeeds");
    const std::string compactOut(nt_tl_last_output_ptr(h.get()), nt_tl_last_output_len(h.get()));
    const auto compactJson = savejson::Ordered::parse(compactOut);
    ctx.check(compactJson["ok"] == true && !compactJson.contains("document") && compactJson.contains("delta"), "CPP-123 compact envelope omits document");

    // Idempotent dispose + post-dispose error
    nt_tl_dispose(h.get());
    nt_tl_dispose(h.get());
    ctx.check(nt_tl_is_disposed(h.get()) == 1, "handle disposed");
    const auto postStatus = nt_tl_get_snapshot(h.get(), 0);
    ctx.check(postStatus == NT_DOC_ERR_DISPOSED, "post-dispose returns NT_DOC_ERR_DISPOSED");
}

void testCarbonCrit11AmbiguousPrefixes(TestContext& ctx) {
    const std::string seed = "0123456789abcdef0123456789abcdef";
    const std::string validClip = "111111111111aaaaaaaaaaaaaaaaaaaa";
    const std::string validPref = validClip.substr(0, 12);
    const std::string ambClip1 = "abcdef01234500000000000000000001";
    const std::string ambClip2 = "abcdef01234500000000000000000002";
    const std::string ambPref = "abcdef012345";
    const std::string validMarker = "222222222222bbbbbbbbbbbbbbbbbbbb";
    const std::string ambMarker1 = "fedcba98765400000000000000000001";
    const std::string ambMarker2 = "fedcba98765400000000000000000002";
    const std::string ambMarkerPref = "fedcba987654";
    const std::string ambTrack1 = "33333333333300000000000000000001";
    const std::string ambTrack2 = "33333333333300000000000000000002";
    const std::string ambTrackPref = "333333333333";

    TimelineDocumentCore core;
    const std::string initDoc =
        R"({"fps":30,"bpm":120,"tracks":[{"id":"t1","name":"V1","kind":"video"},)"
        R"({"id":")" + ambTrack1 + R"(","name":"V2","kind":"video"},)"
        R"({"id":")" + ambTrack2 + R"(","name":"V3","kind":"video"}],)"
        R"("clips":[)"
        R"({"id":")" + validClip + R"(","trackId":"t1","mediaType":"video","startMs":0,"durationMs":1000},)"
        R"({"id":")" + ambClip1 + R"(","trackId":"t1","mediaType":"video","startMs":1000,"durationMs":1000},)"
        R"({"id":")" + ambClip2 + R"(","trackId":"t1","mediaType":"video","startMs":2000,"durationMs":1000})"
        R"(],"markers":[)"
        R"({"id":")" + validMarker + R"(","timeMs":100,"label":"ok"},)"
        R"({"id":")" + ambMarker1 + R"(","timeMs":200,"label":"m1"},)"
        R"({"id":")" + ambMarker2 + R"(","timeMs":300,"label":"m2"})"
        R"(]})";
    ctx.check(core.init(initDoc).ok, "crit11 tl init ok");
    const std::int64_t revBefore = core.revision();
    const std::string snapBefore = core.getSnapshot(0);

    // parseSelectionIds path (moveClips) fails atomically with ambiguous_id
    const auto moveRes = core.applyOp(
        R"({"op":"moveClips","selectedIds":[")" + validPref + R"(",")" + ambPref + R"("],"deltaMs":500})",
        seed, 0);
    ctx.check(!moveRes.ok && moveRes.errorCode == "ambiguous_id", "crit11 moveClips rejects ambiguous prefix atomically");
    ctx.check(core.revision() == revBefore && core.getSnapshot(0) == snapBefore, "crit11 moveClips leaves state unchanged");

    // splitClips selection fails atomically with ambiguous_id
    const auto splitRes = core.applyOp(
        R"({"op":"splitClips","scope":"selection","selectedIds":[")" + validPref + R"(",")" + ambPref + R"("],"atMs":500})",
        seed, 1);
    ctx.check(!splitRes.ok && splitRes.errorCode == "ambiguous_id", "crit11 splitClips rejects ambiguous prefix atomically");
    ctx.check(core.revision() == revBefore && core.getSnapshot(0) == snapBefore, "crit11 splitClips leaves state unchanged");

    // markers.remove fails atomically with ambiguous_id
    const auto markerRes = core.applyOp(
        R"({"op":"markers.remove","ids":[")" + validMarker.substr(0, 12) + R"(",")" + ambMarkerPref + R"("]})",
        seed, 2);
    ctx.check(!markerRes.ok && markerRes.errorCode == "ambiguous_id", "crit11 markers.remove rejects ambiguous prefix atomically");
    ctx.check(core.revision() == revBefore && core.getSnapshot(0) == snapBefore, "crit11 markers.remove leaves state unchanged");

    // SOL-FINAL-5: trimClip (findClipIndex) rejects ambiguous 12-char prefix with ambiguous_id.
    const auto trimRes = core.applyOp(
        R"({"op":"trimClip","clipId":")" + ambPref + R"(","edge":"end","deltaMs":-100})",
        seed, 3);
    ctx.check(!trimRes.ok && trimRes.errorCode == "ambiguous_id", "sol-final-5 trimClip rejects ambiguous prefix");
    ctx.check(core.revision() == revBefore && core.getSnapshot(0) == snapBefore, "sol-final-5 trimClip leaves state unchanged");

    // SOL-FINAL-5: setTrackMixer (findTrackIndex) rejects ambiguous 12-char prefix with ambiguous_id.
    const auto trackMixerRes = core.applyOp(
        R"({"op":"setTrackMixer","trackId":")" + ambTrackPref + R"(","volumeDb":-6})",
        seed, 4);
    ctx.check(!trackMixerRes.ok && trackMixerRes.errorCode == "ambiguous_id", "sol-final-5 setTrackMixer rejects ambiguous prefix");
    ctx.check(core.revision() == revBefore && core.getSnapshot(0) == snapBefore, "sol-final-5 setTrackMixer leaves state unchanged");

    // SOL-FINAL-5: moveClips toTrackId (findTrackIndex) rejects ambiguous 12-char prefix with ambiguous_id.
    const auto moveTrackRes = core.applyOp(
        R"({"op":"moveClips","clipId":")" + validPref + R"(","deltaMs":100,"toTrackId":")" + ambTrackPref + R"("})",
        seed, 5);
    ctx.check(!moveTrackRes.ok && moveTrackRes.errorCode == "ambiguous_id", "sol-final-5 moveClips toTrackId rejects ambiguous prefix");
    ctx.check(core.revision() == revBefore && core.getSnapshot(0) == snapBefore, "sol-final-5 moveClips toTrackId leaves state unchanged");

    // Non-existent prefix still returns not_found.
    const auto missingTrimRes = core.applyOp(
        R"({"op":"trimClip","clipId":"000000000000","edge":"end","deltaMs":-100})",
        seed, 6);
    ctx.check(!missingTrimRes.ok && missingTrimRes.errorCode == "not_found", "sol-final-5 trimClip missing prefix returns not_found");

    // P0.3: timeline snapshot preserves exact 64-bit integers beyond 2^53.
    TimelineDocumentCore exactCore;
    const std::string exactDoc =
        R"({"id":"tl1","name":"Exact","fps":30,"tracks":[],"markers":[],"ext_i64":9007199254740993,"ext_max":9223372036854775807,"ext_u64":18446744073709551615})";
    ctx.check(exactCore.init(exactDoc).ok, "exact int64 timeline init ok");
    const std::string exactSnap = exactCore.getSnapshot(0);
    ctx.check(exactSnap.find("9007199254740993") != std::string::npos, "timeline snapshot preserves 2^53+1");
    ctx.check(exactSnap.find("9223372036854775807") != std::string::npos, "timeline snapshot preserves INT64_MAX");
    ctx.check(exactSnap.find("18446744073709551615") != std::string::npos, "timeline snapshot preserves UINT64_MAX");

    // F1 (P0): mixed integer/float numeric representations must trigger conflict detection.
    TimelineDocumentCore conflictCore;
    const std::string conflictDoc =
        R"({"id":"tl-c","fps":30,"bpm":120,"tracks":[{"id":"a1","name":"A1","kind":"audio"}],)"
        R"("clips":[{"id":"c1","trackId":"a1","mediaType":"audio","startMs":0,"durationMs":1000,"currentAssetId":"asset-1","seed":9007199254740993}],)"
        R"("markers":[]})";
    ctx.check(conflictCore.init(conflictDoc).ok, "F1 conflict timeline init ok");

    const auto intMismatch = conflictCore.applyOp(
        R"({"op":"assist.applyTranscription","clipId":"c1",)"
        R"("expectedClip":{"id":"c1","trackId":"a1","mediaType":"audio","startMs":0,"durationMs":1000,"currentAssetId":"asset-1","seed":9007199254740992},)"
        R"("words":[{"word":"hi","startMs":0,"endMs":100}]})",
        seed, 7);
    ctx.check(!intMismatch.ok && intMismatch.errorCode == "conflict",
              "F1 int mismatch (9007199254740993 vs 9007199254740992) triggers conflict");
    ctx.check(conflictCore.revision() == 0, "F1 int mismatch leaves revision at 0");

    const auto floatMismatch = conflictCore.applyOp(
        R"({"op":"assist.applyTranscription","clipId":"c1",)"
        R"("expectedClip":{"id":"c1","trackId":"a1","mediaType":"audio","startMs":0,"durationMs":1000,"currentAssetId":"asset-1","seed":9007199254740992.0},)"
        R"("words":[{"word":"hi","startMs":0,"endMs":100}]})",
        seed, 8);
    ctx.check(!floatMismatch.ok && floatMismatch.errorCode == "conflict",
              "F1 mixed int/float mismatch (9007199254740993 vs 9007199254740992.0) triggers conflict");
    ctx.check(conflictCore.revision() == 0, "F1 float mismatch leaves revision at 0");

    const auto exactMatch = conflictCore.applyOp(
        R"({"op":"assist.applyTranscription","clipId":"c1",)"
        R"("expectedClip":{"id":"c1","trackId":"a1","mediaType":"audio","startMs":0,"durationMs":1000,"currentAssetId":"asset-1","seed":9007199254740993},)"
        R"("words":[{"word":"hi","startMs":0,"endMs":100}]})",
        seed, 9);
    ctx.check(exactMatch.ok && exactMatch.revision == 1,
              "F1 exact match (9007199254740993) succeeds and advances revision");
}

} // namespace

int main() {
    TestContext ctx;
    testRegistryAndDomains(ctx);
    testCoreOpsDeltaAndInverse(ctx);
    testAstraRegressions(ctx);
    testCAbiDisposalAndLocale(ctx);
    testCarbonCrit11AmbiguousPrefixes(ctx);
    if (ctx.failures > 0) {
        std::cerr << ctx.failures << " test failure(s)\n";
        return 1;
    }
    std::cout << "All timeline_core tests passed.\n";
    return 0;
}
