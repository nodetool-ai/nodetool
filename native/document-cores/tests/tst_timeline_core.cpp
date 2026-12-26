#include "common/id_seed.h"
#include "common/save_json.h"
#include "timeline/timeline_c_abi.h"
#include "timeline/timeline_core.h"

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

int gFailures = 0;

void check(bool cond, std::string_view msg) {
    if (!cond) {
        std::cerr << "FAIL: " << msg << '\n';
        ++gFailures;
    }
}

void testRegistryAndDomains() {
    const CommandRegistry& reg = defaultCommandRegistry();
    check(reg.size() == 90U, "defaultCommandRegistry has all 90 canonical timeline ops");

    // Disjoint-domain checks: ONLY Markers <-> Clips are independent.
    check(areDomainsIndependent(MutationDomain::Markers, MutationDomain::Clips), "markers <-> clips independent");
    check(areDomainsIndependent(MutationDomain::Clips, MutationDomain::Markers), "clips <-> markers independent");
    check(!areDomainsIndependent(MutationDomain::Markers, MutationDomain::Markers), "markers <-> markers conflict");
    check(!areDomainsIndependent(MutationDomain::Clips, MutationDomain::Clips), "clips <-> clips conflict");
    check(!areDomainsIndependent(MutationDomain::Tracks, MutationDomain::Clips), "tracks <-> clips conflict");
    check(!areDomainsIndependent(MutationDomain::Meta, MutationDomain::Markers), "meta <-> markers conflict");
    check(!areDomainsIndependent(MutationDomain::Global, MutationDomain::Markers), "global <-> markers conflict");

    check(classifyOpDomain("markers.add") == MutationDomain::Markers, "markers.add domain");
    check(classifyOpDomain("moveClips") == MutationDomain::Clips, "moveClips domain");
    check(classifyOpDomain("createTrack") == MutationDomain::Tracks, "createTrack domain");
    check(classifyOpDomain("setTimelineMeta") == MutationDomain::Meta, "setTimelineMeta domain");
    check(classifyOpDomain("replaceTimeline") == MutationDomain::Global, "replaceTimeline domain");
    check(classifyOpDomain("nonexistentOp") == MutationDomain::Global, "unknown op defaults to global");

    const std::vector<std::string_view> clipsOnly = {"moveClips", "trimClip", "splitClips"};
    const std::vector<std::string_view> mixed = {"moveClips", "createTrack"};
    check(canRebaseIndependent("markers.add", clipsOnly), "markers.add rebases over clips-only intervening ops");
    check(!canRebaseIndependent("markers.add", mixed), "markers.add rejects rebase over tracks op");
    check(!canRebaseIndependent("moveClips", clipsOnly), "moveClips rejects rebase over clips op");
    const std::vector<std::string_view> markersOnly = {"markers.add", "markers.update"};
    check(canRebaseIndependent("splitClips", markersOnly), "splitClips rebases over markers-only ops");
}

void testCoreOpsDeltaAndInverse() {
    TimelineDocumentCore core;
    const std::string seed = "0123456789abcdef0123456789abcdef";

    // Create tracks deterministically
    auto r1 = core.applyOp(R"({"op":"createTrack","type":"video","name":"V1"})", seed, 0);
    check(r1.ok && r1.changed && r1.revision == 1, "createTrack V1 succeeds");
    const std::string v1Id = mintDeterministicId(seed, 0, 0);
    check(r1.idMap["track"] == v1Id, "createTrack deterministic id");
    check(r1.domain == "tracks", "createTrack domain is tracks");
    check(classifyDeltaDomain(r1.delta) == MutationDomain::Tracks, "createTrack delta domain is tracks");

    auto r2 = core.applyOp(R"({"op":"createTrack","type":"audio","name":"A1"})", seed, 1);
    check(r2.ok && r2.changed && r2.revision == 2, "createTrack A1 succeeds");
    const std::string a1Id = mintDeterministicId(seed, 1, 0);

    // Add clips + split + move + trim + marker
    const std::string addClipOp =
        R"({"op":"addClip","clip":{"trackId":")" + v1Id +
        R"(","name":"Shot 1","mediaType":"video","startMs":0,"durationMs":4000,"inPointMs":0,"outPointMs":4000}})";
    auto r3 = core.applyOp(addClipOp, seed, 2);
    check(r3.ok && r3.changed && r3.revision == 3, "addClip succeeds");
    const std::string c1Id = mintDeterministicId(seed, 2, 0);
    check(r3.idMap["clip"] == c1Id, "addClip deterministic id");
    check(classifyDeltaDomain(r3.delta) == MutationDomain::Clips, "addClip delta domain is clips");

    // Split clip at 1500ms
    const std::string splitOp =
        R"({"op":"splitClips","scope":"clip","clipId":")" + c1Id.substr(0, 12) + R"(","atMs":1500})";
    auto r4 = core.applyOp(splitOp, seed, 3);
    check(r4.ok && r4.changed && r4.revision == 4, "splitClips with 12-hex prefix succeeds");
    const std::string c2Id = mintDeterministicId(seed, 3, 0);
    check(r4.idMap["clip"] == c2Id, "splitClips deterministic right id");
    check(core.document()["clips"].size() == 2U, "splitClips creates 2 clips");
    check(core.document()["clips"][0]["durationMs"] == 1500.0, "left half duration 1500");
    check(core.document()["clips"][1]["startMs"] == 1500.0, "right half start 1500");
    check(core.document()["clips"][1]["durationMs"] == 2500.0, "right half duration 2500");

    // Disjoint marker add
    auto r5 = core.applyOp(R"({"op":"markers.add","timeMs":1250.4,"label":"Beat 1","color":"#34A853"})", seed, 4);
    check(r5.ok && r5.changed && r5.revision == 5, "markers.add succeeds");
    check(r5.domain == "markers", "markers.add domain is markers");
    check(classifyDeltaDomain(r5.delta) == MutationDomain::Markers, "markers.add delta domain is markers");
    check(!r5.delta.contains("removed") && !r5.delta.contains("inserted"), "markers delta omits clip fields");

    // Undo / redo via inverseDelta & delta round-trip
    const std::string snapBeforeSplit = [&] {
        TimelineDocumentCore replay;
        (void)replay.init(savejson::stringify(r3.document, 0));
        return replay.getSnapshot(0);
    }();
    TimelineDocumentCore roundtrip;
    (void)roundtrip.init(snapBeforeSplit);
    auto fwd = roundtrip.applyDelta(savejson::stringify(r4.delta, 0));
    check(fwd.ok && fwd.changed, "applyDelta forward split succeeds");
    check(savejson::stringify(fwd.document, 0) == savejson::stringify(r4.document, 0), "forward delta matches doc");

    auto inv = roundtrip.applyDelta(savejson::stringify(r4.inverseDelta, 0));
    check(inv.ok && inv.changed, "applyDelta inverse split succeeds");
    check(roundtrip.getSnapshot(0) == snapBeforeSplit, "inverseDelta restores exact snapshot");

    // Atomic batch rollback with failedIndex
    const std::string snapRev5 = core.getSnapshot(0);
    const std::string badBatch =
        R"([{"op":"markers.add","timeMs":500,"label":"Temp"},{"op":"removeTrack","trackId":"missing_track"}])";
    auto failBatch = core.applyBatch(badBatch, seed);
    check(!failBatch.ok, "failing batch rejected");
    check(failBatch.failedIndex.has_value() && *failBatch.failedIndex == 1U, "failedIndex == 1");
    check(core.revision() == 5, "revision unchanged after failed batch");
    check(core.getSnapshot(0) == snapRev5, "document unchanged after failed batch");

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
    check(goodBatch.ok && goodBatch.changed && goodBatch.revision == 6, "multi-family batch succeeds");
    check(goodBatch.domain == "global", "mixed-domain batch classifies as global");
}

void testCAbiDisposalAndLocale() {
    (void)std::setlocale(LC_NUMERIC, "de_DE.UTF-8");

    struct Deleter {
        void operator()(nt_tl_handle_t* h) const noexcept { nt_tl_destroy(h); }
    };
    std::unique_ptr<nt_tl_handle_t, Deleter> h(nt_tl_create());
    check(h != nullptr, "nt_tl_create succeeds");
    check(nt_tl_is_disposed(h.get()) == 0, "fresh handle not disposed");

    const std::string opA = "markers.add";
    const std::string opB = R"({"op":"moveClips","clipId":"c1","deltaMs":100})";
    const auto indStatus = nt_tl_are_ops_independent(
        h.get(), opA.data(), opA.size(), opB.data(), opB.size());
    check(indStatus == NT_DOC_OK, "nt_tl_are_ops_independent succeeds");
    const std::string indOut(nt_tl_last_output_ptr(h.get()), nt_tl_last_output_len(h.get()));
    const auto indJson = savejson::Ordered::parse(indOut);
    check(indJson["ok"] == true && indJson["independent"] == true, "markers.add vs moveClips independent via C ABI");

    const std::string opMeta = R"({"op":"setTimelineMeta","fps":23.976})";
    const std::string seed = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const auto metaStatus = nt_tl_apply_op(
        h.get(), opMeta.data(), opMeta.size(), seed.data(), seed.size(), 0);
    check(metaStatus == NT_DOC_OK, "setTimelineMeta float under de_DE.UTF-8 succeeds");
    const std::string metaOut(nt_tl_last_output_ptr(h.get()), nt_tl_last_output_len(h.get()));
    check(metaOut.find("23.976") != std::string::npos, "locale-independent decimal point formatting");

    // Idempotent dispose + post-dispose error
    nt_tl_dispose(h.get());
    nt_tl_dispose(h.get());
    check(nt_tl_is_disposed(h.get()) == 1, "handle disposed");
    const auto postStatus = nt_tl_get_snapshot(h.get(), 0);
    check(postStatus == NT_DOC_ERR_DISPOSED, "post-dispose returns NT_DOC_ERR_DISPOSED");
}

} // namespace

int main() {
    testRegistryAndDomains();
    testCoreOpsDeltaAndInverse();
    testCAbiDisposalAndLocale();
    if (gFailures > 0) {
        std::cerr << gFailures << " test failure(s)\n";
        return 1;
    }
    std::cout << "All timeline_core tests passed.\n";
    return 0;
}
