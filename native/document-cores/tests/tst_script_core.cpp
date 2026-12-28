#include "common/id_seed.h"
#include "common/save_json.h"
#include "script/script_c_abi.h"
#include "script/script_core.h"

#include <clocale>
#include <iostream>
#include <memory>
#include <new>
#include <string>
#include <string_view>

namespace {

using nodetool::document_cores::mintDeterministicId;
using nodetool::document_cores::script::makeNtScriptHandle;
using nodetool::document_cores::script::ScriptApplyDeltaOutcome;
using nodetool::document_cores::script::ScriptDocumentCore;
using nodetool::document_cores::script::ScriptOpOutcome;
namespace savejson = nodetool::document_cores::savejson;

struct TestContext {
    int failures = 0;

    void expectTrue(std::string_view label, bool cond) {
        if (!cond) {
            std::cerr << "FAIL [" << label << "]: condition was false\n";
            ++failures;
        }
    }

    void expectEq(std::string_view label, std::string_view actual, std::string_view expected) {
        if (actual != expected) {
            std::cerr << "FAIL [" << label << "]: expected \"" << expected
                      << "\", got \"" << actual << "\"\n";
            ++failures;
        }
    }
};

void testAllScriptOpsAndDeltaRoundTrip(TestContext& ctx) {
    ScriptDocumentCore core;
    const std::string seed = "0123456789abcdef0123456789abcdef";

    // 1. addScriptLine on empty doc mints section + line deterministically
    const auto r1 = core.applyOp(R"({"op":"addScriptLine"})", seed, 0);
    ctx.expectTrue("addScriptLine empty ok", r1.ok && r1.changed);
    const std::string line1 = r1.idMap["line"].get<std::string>();
    const std::string sec1 = r1.idMap["section"].get<std::string>();
    ctx.expectEq("minted line1", line1, mintDeterministicId(seed, 0, 0));
    ctx.expectEq("minted sec1", sec1, mintDeterministicId(seed, 0, 1));

    // 2. patchScriptLineText with 12-char hex prefix
    const auto r2 = core.applyOp(
        R"({"op":"patchScriptLineText","lineId":")" + line1.substr(0, 12) + R"(","text":"Hello world"})",
        seed, 1);
    ctx.expectTrue("patchScriptLineText prefix ok", r2.ok && r2.changed);

    // 3. removeEmptyScriptLine on non-empty line is a no-op
    const auto r3 = core.applyOp(
        R"({"op":"removeEmptyScriptLine","lineId":")" + line1 + R"("})",
        seed, 2);
    ctx.expectTrue("removeEmptyScriptLine non-empty noop", r3.ok && !r3.changed);

    // 4. addScriptSpeaker + assign to line
    const auto r4 = core.applyOp(
        R"({"op":"addScriptSpeaker","name":"  Alice  ","color":"#ffaa00","lineId":")" + line1 + R"("})",
        seed, 3);
    ctx.expectTrue("addScriptSpeaker ok", r4.ok && r4.changed);
    const std::string sp1 = r4.idMap["speaker"].get<std::string>();
    ctx.expectEq("minted speaker", sp1, mintDeterministicId(seed, 3, 0));

    // 5. updateScriptSpeaker with 12-hex prefix
    const auto r5 = core.applyOp(
        R"({"op":"updateScriptSpeaker","speakerId":")" + sp1.substr(0, 12) +
            R"(","patch":{"name":"Alice Cooper","voice":{"provider":"elevenlabs","model":"v2","voice":"rachel"}}})",
        seed, 4);
    ctx.expectTrue("updateScriptSpeaker ok", r5.ok && r5.changed);

    // 6. patchScriptLine
    const auto r6 = core.applyOp(
        R"({"op":"patchScriptLine","lineId":")" + line1 +
            R"(","patch":{"direction":"warmly","pauseAfterMs":350,"targetDurationMs":1200}})",
        seed, 5);
    ctx.expectTrue("patchScriptLine ok", r6.ok && r6.changed);

    // 7. splitScriptLine moves pauseAfterMs to tail
    const auto r7 = core.applyOp(
        R"({"op":"splitScriptLine","lineId":")" + line1 +
            R"(","before":"Hello","after":"world"})",
        seed, 6);
    ctx.expectTrue("splitScriptLine ok", r7.ok && r7.changed);
    const std::string line2 = r7.idMap["line"].get<std::string>();
    ctx.expectTrue("head lost pauseAfterMs", !r7.document["sections"][0]["lines"][0].contains("pauseAfterMs"));
    ctx.expectTrue("tail kept pauseAfterMs", r7.document["sections"][0]["lines"][1]["pauseAfterMs"] == 350);

    // 8. duplicateScriptLine
    const auto r8 = core.applyOp(
        R"({"op":"duplicateScriptLine","lineId":")" + line2 + R"("})",
        seed, 7);
    ctx.expectTrue("duplicateScriptLine ok", r8.ok && r8.changed);
    const std::string line3 = r8.idMap["line"].get<std::string>();

    // 9. insertScriptLine above anchor + by section index + XOR validation
    const auto badIns = core.applyOp(
        R"({"op":"insertScriptLine","anchorLineId":")" + line1 + R"(","sectionId":")" + sec1 + R"(","placement":"above"})",
        seed, 8);
    ctx.expectTrue("insertScriptLine xor rejected", !badIns.ok);

    const auto r9 = core.applyOp(
        R"({"op":"insertScriptLine","anchorLineId":")" + line1 + R"(","placement":"above","speakerId":")" + sp1 + R"("})",
        seed, 8);
    ctx.expectTrue("insertScriptLine anchor ok", r9.ok && r9.changed);
    const std::string line0 = r9.idMap["line"].get<std::string>();

    // 10. removeEmptyScriptLine removes the empty inserted line
    const auto r10 = core.applyOp(
        R"({"op":"removeEmptyScriptLine","lineId":")" + line0 + R"("})",
        seed, 9);
    ctx.expectTrue("removeEmptyScriptLine empty ok", r10.ok && r10.changed);

    // 11. addScriptSection + setScriptSectionTitle + patchScriptSection + moveScriptLine + stepScriptLine
    const auto r11 = core.applyOp(
        R"({"op":"addScriptSection","title":"Act II","afterSectionId":")" + sec1 + R"("})",
        seed, 10);
    ctx.expectTrue("addScriptSection ok", r11.ok && r11.changed);
    const std::string sec2 = r11.idMap["section"].get<std::string>();

    const auto r12 = core.applyOp(
        R"({"op":"moveScriptLine","lineId":")" + line3 + R"(","targetSectionId":")" + sec2 + R"(","beforeLineId":null})",
        seed, 11);
    ctx.expectTrue("moveScriptLine ok", r12.ok && r12.changed);

    const auto r13 = core.applyOp(
        R"({"op":"stepScriptLine","lineId":")" + line3 + R"(","delta":-1})",
        seed, 12);
    ctx.expectTrue("stepScriptLine crosses section back", r13.ok && r13.changed);
    ctx.expectTrue("sec2 now empty", r13.document["sections"][1]["lines"].empty());

    // 12. Takes: append, setCurrent, toggleFavorite, remove
    const auto r14 = core.applyOp(
        R"({"op":"appendScriptTake","lineId":")" + line1 +
            R"(","take":{"id":"t1","assetId":"a1","durationMs":900,"words":[],"textSnapshot":"Hello","voiceSnapshot":null,"createdAt":"2026-01-01T00:00:00Z"}})",
        seed, 13);
    ctx.expectTrue("appendScriptTake ok", r14.ok && r14.changed);
    const auto r15 = core.applyOp(
        R"({"op":"toggleScriptTakeFavorite","lineId":")" + line1 + R"(","takeId":"t1"})",
        seed, 14);
    ctx.expectTrue("toggleScriptTakeFavorite ok", r15.ok && r15.changed);
    const auto r16 = core.applyOp(
        R"({"op":"setScriptCurrentTake","lineId":")" + line1 + R"(","takeId":null})",
        seed, 15);
    ctx.expectTrue("setScriptCurrentTake null ok", r16.ok && r16.changed);
    const auto r17 = core.applyOp(
        R"({"op":"removeScriptTake","lineId":")" + line1 + R"(","takeId":"t1"})",
        seed, 16);
    ctx.expectTrue("removeScriptTake ok", r17.ok && r17.changed);

    // 13. setScriptMeta + setScriptSetup + applyWrittenScript + removeScriptSpeaker + removeScriptSection
    const auto r18 = core.applyOp(
        R"({"op":"setScriptMeta","name":"Launch Spot","timelineId":"tl1","creative_context":{"audience":"devs"}})",
        seed, 17);
    ctx.expectTrue("setScriptMeta ok", r18.ok && r18.changed);
    const auto r19 = core.applyOp(
        R"({"op":"setScriptSetup","patch":{"stage":"voices","pace":"fast","length_seconds":30.5}})",
        seed, 18);
    ctx.expectTrue("setScriptSetup ok", r19.ok && r19.changed);

    // 14. Batch rollback with failedIndex + undo/redo delta roundtrip
    const std::string beforeBatchSnap = core.getSnapshot(0);
    const auto badBatch = core.applyBatch(
        R"([{"op":"setScriptSectionTitle","sectionId":")" + sec2 + R"(","title":"Temp"},{"op":"removeScriptLine","lineId":"missing_line"}])",
        seed);
    ctx.expectTrue("badBatch rejected", !badBatch.ok);
    ctx.expectTrue("badBatch failedIndex==1", badBatch.failedIndex.has_value() && *badBatch.failedIndex == 1U);
    ctx.expectEq("badBatch rolled back snapshot", core.getSnapshot(0), beforeBatchSnap);

    const auto goodBatch = core.applyBatch(
        R"([{"op":"setScriptSectionTitle","sectionId":")" + sec2 + R"(","title":"Finale"},{"op":"addScriptLine","sectionId":")" + sec2 + R"("},{"op":"removeScriptSpeaker","speakerId":")" + sp1 + R"("}])",
        seed);
    ctx.expectTrue("goodBatch ok", goodBatch.ok && goodBatch.changed);
    const std::string afterBatchSnap = core.getSnapshot(0);

    // Forward delta on mirror core reproduces afterBatchSnap byte-for-byte
    ScriptDocumentCore mirror;
    ctx.expectTrue("mirror init ok", mirror.init(beforeBatchSnap).ok);
    const auto fwd = mirror.applyDelta(savejson::stringify(goodBatch.delta, 0));
    ctx.expectTrue("mirror forward delta ok", fwd.ok && fwd.changed);
    ctx.expectEq("mirror forward snapshot matches", mirror.getSnapshot(0), afterBatchSnap);

    // Inverse delta restores beforeBatchSnap byte-for-byte
    const auto inv = mirror.applyDelta(savejson::stringify(goodBatch.inverseDelta, 0));
    ctx.expectTrue("mirror inverse delta ok", inv.ok && inv.changed);
    ctx.expectEq("mirror inverse snapshot matches", mirror.getSnapshot(0), beforeBatchSnap);
}

void testWrappedEnvelopeAndCAbi(TestContext& ctx) {
    auto handle = makeNtScriptHandle();
    ctx.expectTrue("handle created", handle != nullptr);
    const std::string initial = R"({"id":"sc1","name":"Original","document":{"cast":[],"sections":[{"id":"s1","lines":[{"id":"l1","text":"hi","takes":[]}]}]}})";
    ctx.expectTrue("init wrapped ok", nt_script_init(handle.get(), initial.data(), initial.size()) == NT_DOC_OK);

    const std::string op = R"({"op":"setScriptMeta","name":"Renamed","timelineId":"tl9"})";
    const std::string seed = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    ctx.expectTrue("applyOp wrapped ok",
               nt_script_apply_op(handle.get(), op.data(), op.size(), seed.data(), seed.size(), 0) == NT_DOC_OK);
    const auto parsed = savejson::Ordered::parse(
        std::string_view(nt_script_last_output_ptr(handle.get()), nt_script_last_output_len(handle.get())));
    ctx.expectTrue("wrapped envelope preserved", parsed["document"].contains("document") && parsed["document"]["name"] == "Renamed");

    // Compact mutation API (ASTRA-DOC-CPP-123)
    const std::string op2 = R"({"op":"patchScriptLineText","lineId":"l1","text":"compact edit"})";
    ctx.expectTrue("applyOpCompact ok",
               nt_script_apply_op_compact(handle.get(), op2.data(), op2.size(), seed.data(), seed.size(), 1) == NT_DOC_OK);
    const auto compactParsed = savejson::Ordered::parse(
        std::string_view(nt_script_last_output_ptr(handle.get()), nt_script_last_output_len(handle.get())));
    ctx.expectTrue("compact op omits document", compactParsed["ok"] == true && !compactParsed.contains("document"));
    ctx.expectTrue("compact op has delta", compactParsed.contains("delta") && compactParsed["delta"]["kind"] == "script");

    const std::string invStr = savejson::stringify(compactParsed["inverseDelta"], 0);
    ctx.expectTrue("applyDeltaCompact ok",
               nt_script_apply_delta_compact(handle.get(), invStr.data(), invStr.size()) == NT_DOC_OK);
    const auto deltaCompactParsed = savejson::Ordered::parse(
        std::string_view(nt_script_last_output_ptr(handle.get()), nt_script_last_output_len(handle.get())));
    ctx.expectTrue("compact delta omits document", deltaCompactParsed["ok"] == true && !deltaCompactParsed.contains("document"));

    const std::string batchOps = R"([{"op":"patchScriptLineText","lineId":"l1","text":"batch compact"}])";
    ctx.expectTrue("applyBatchCompact ok",
               nt_script_apply_batch_compact(handle.get(), batchOps.data(), batchOps.size(), seed.data(), seed.size()) == NT_DOC_OK);
    const auto batchCompactParsed = savejson::Ordered::parse(
        std::string_view(nt_script_last_output_ptr(handle.get()), nt_script_last_output_len(handle.get())));
    ctx.expectTrue("compact batch omits document", batchCompactParsed["ok"] == true && !batchCompactParsed.contains("document"));

    // Dispose idempotency
    nt_script_dispose(handle.get());
    nt_script_dispose(handle.get());
    ctx.expectTrue("is_disposed == 1", nt_script_is_disposed(handle.get()) == 1);
    ctx.expectTrue("post-dispose get_snapshot ERR_DISPOSED",
               nt_script_get_snapshot(handle.get(), 0) == NT_DOC_ERR_DISPOSED);
}

void testLocaleIndependence(TestContext& ctx) {
    std::setlocale(LC_NUMERIC, "de_DE.UTF-8");
    ScriptDocumentCore core;
    const std::string seed = "11111111111111111111111111111111";
    const auto r = core.applyOp(R"({"op":"setScriptSetup","patch":{"length_seconds":12.5}})", seed, 0);
    ctx.expectTrue("locale setup ok", r.ok);
    ctx.expectTrue("decimal dot preserved", core.getSnapshot(0).find("12.5") != std::string::npos);
    std::setlocale(LC_NUMERIC, "C");
}

void testCpp1WrappedMetaNoDanglingRef(TestContext& ctx) {
    ScriptDocumentCore core;
    const std::string initial = R"({"document":{"sections":[]}})";
    ctx.expectTrue("cpp1 init ok", core.init(initial).ok);

    const std::string beforeSnap = core.getSnapshot(0);
    const auto r = core.applyOp(
        R"({"op":"setScriptMeta","name":"N","timelineId":"tl1","storyboardId":"sb1","templateId":"tpl1","creative_context":{"tone":"crisp"}})",
        "0123456789abcdef0123456789abcdef", 0);
    ctx.expectTrue("cpp1 setScriptMeta ok", r.ok && r.changed);
    ctx.expectEq("cpp1 timelineId", r.document["timelineId"].get<std::string>(), "tl1");
    ctx.expectEq("cpp1 storyboardId", r.document["storyboardId"].get<std::string>(), "sb1");
    ctx.expectEq("cpp1 templateId", r.document["document"]["templateId"].get<std::string>(), "tpl1");
    ctx.expectEq("cpp1 tone", r.document["document"]["creative_context"]["tone"].get<std::string>(), "crisp");

    // Mixed envelope + inner delta set/unset
    ScriptDocumentCore mirror;
    ctx.expectTrue("cpp1 mirror init ok", mirror.init(beforeSnap).ok);
    const auto fwd = mirror.applyDelta(savejson::stringify(r.delta, 0));
    ctx.expectTrue("cpp1 mirror forward ok", fwd.ok && fwd.changed);
    ctx.expectEq("cpp1 mirror forward snap", mirror.getSnapshot(0), core.getSnapshot(0));
    const auto inv = mirror.applyDelta(savejson::stringify(r.inverseDelta, 0));
    ctx.expectTrue("cpp1 mirror inverse ok", inv.ok && inv.changed);
    ctx.expectEq("cpp1 mirror inverse snap", mirror.getSnapshot(0), beforeSnap);
}

void testCpp6PrepareFailureDoesNotCommit(TestContext& ctx) {
    ScriptDocumentCore core;
    const std::string initial = R"({"cast":[],"sections":[{"id":"s1","lines":[{"id":"l1","text":"old","takes":[]}]}]})";
    ctx.expectTrue("cpp6 init ok", core.init(initial).ok);
    const std::string beforeSnap = core.getSnapshot(0);
    const std::int64_t beforeRev = core.revision();

    bool caught = false;
    try {
        core.applyOpPrepared(
            R"({"op":"patchScriptLineText","lineId":"l1","text":"new"})",
            "0123456789abcdef0123456789abcdef", 0, true,
            [](const ScriptOpOutcome&, void*) { throw std::bad_alloc(); },
            nullptr);
    } catch (const std::bad_alloc&) {
        caught = true;
    }
    ctx.expectTrue("cpp6 op bad_alloc propagated", caught);
    ctx.expectTrue("cpp6 op rev unchanged", core.revision() == beforeRev);
    ctx.expectEq("cpp6 op doc unchanged", core.getSnapshot(0), beforeSnap);

    caught = false;
    try {
        core.applyDeltaPrepared(
            R"({"kind":"script","meta":{"set":{"templateId":"t1"},"unset":[]}})",
            true,
            [](const ScriptApplyDeltaOutcome&, void*) { throw std::bad_alloc(); },
            nullptr);
    } catch (const std::bad_alloc&) {
        caught = true;
    }
    ctx.expectTrue("cpp6 delta bad_alloc propagated", caught);
    ctx.expectTrue("cpp6 delta rev unchanged", core.revision() == beforeRev);
    ctx.expectEq("cpp6 delta doc unchanged", core.getSnapshot(0), beforeSnap);

    const auto compact = core.applyOp(R"({"op":"patchScriptLineText","lineId":"l1","text":"new"})", "0123456789abcdef0123456789abcdef", 0, false);
    ctx.expectTrue("cpp6 compact outcome ok", compact.ok && compact.changed);
    ctx.expectTrue("cpp6 compact outcome document empty", compact.document.is_object() && compact.document.empty());
}

void testCpp13DuplicateMintedIdsRejected(TestContext& ctx) {
    ScriptDocumentCore core;
    const std::string seed = "fedcba9876543210fedcba9876543210";

    const auto r1 = core.applyOp(R"({"op":"addScriptLine"})", seed, 0);
    ctx.expectTrue("cpp13 first addScriptLine ok", r1.ok && r1.changed);
    const std::int64_t revAfterFirst = core.revision();
    const std::string snapAfterFirst = core.getSnapshot(0);

    const auto r2 = core.applyOp(R"({"op":"addScriptLine"})", seed, 0);
    ctx.expectTrue("cpp13 duplicate minted line rejected", !r2.ok);
    ctx.expectEq("cpp13 line errorCode", r2.errorCode, "duplicate_id");
    ctx.expectTrue("cpp13 rev unchanged", core.revision() == revAfterFirst);
    ctx.expectEq("cpp13 snap unchanged", core.getSnapshot(0), snapAfterFirst);

    const auto s1 = core.applyOp(R"({"op":"addScriptSection","title":"S1"})", seed, 5);
    ctx.expectTrue("cpp13 first addScriptSection ok", s1.ok);
    const auto s2 = core.applyOp(R"({"op":"addScriptSection","title":"S2"})", seed, 5);
    ctx.expectTrue("cpp13 duplicate minted section rejected", !s2.ok);
    ctx.expectEq("cpp13 section errorCode", s2.errorCode, "duplicate_id");

    const auto sp1 = core.applyOp(R"({"op":"addScriptSpeaker","name":"A"})", seed, 7);
    ctx.expectTrue("cpp13 first addScriptSpeaker ok", sp1.ok);
    const auto sp2 = core.applyOp(R"({"op":"addScriptSpeaker","name":"B"})", seed, 7);
    ctx.expectTrue("cpp13 duplicate minted speaker rejected", !sp2.ok);
    ctx.expectEq("cpp13 speaker errorCode", sp2.errorCode, "duplicate_id");
}

void testCpp18DeltaOrderValidation(TestContext& ctx) {
    ScriptDocumentCore core;
    const std::string initial =
        R"({"cast":[{"id":"sp1","name":"A"}],"sections":[{"id":"s1","lines":[{"id":"l1","text":"a","takes":[]}]},{"id":"s2","lines":[{"id":"l2","text":"b","takes":[]}]}]})";
    ctx.expectTrue("cpp18 init ok", core.init(initial).ok);
    const std::string beforeSnap = core.getSnapshot(0);
    const std::int64_t beforeRev = core.revision();

    // Duplicate line in lineOrder
    const auto d1 = core.applyDelta(R"({"kind":"script","lineOrder":[{"sectionId":"s1","ids":["l1","l1"]}]})");
    ctx.expectTrue("cpp18 dup lineOrder rejected", !d1.ok);
    ctx.expectTrue("cpp18 dup lineOrder rev unchanged", core.revision() == beforeRev);

    // Duplicate section in sections.order
    const auto d2 = core.applyDelta(R"({"kind":"script","sections":{"order":["s2","s2"]}})");
    ctx.expectTrue("cpp18 dup section order rejected", !d2.ok);
    ctx.expectTrue("cpp18 dup section rev unchanged", core.revision() == beforeRev);

    // Incomplete section order
    const auto d3 = core.applyDelta(R"({"kind":"script","sections":{"order":["s1"]}})");
    ctx.expectTrue("cpp18 incomplete section order rejected", !d3.ok);

    // Line placed in two sections
    const auto d4 = core.applyDelta(R"({"kind":"script","lineOrder":[{"sectionId":"s1","ids":["l1","l2"]},{"sectionId":"s2","ids":["l2"]}]})");
    ctx.expectTrue("cpp18 cross-section dup line rejected", !d4.ok);

    // Orphan line missing from lineOrder
    const auto d5 = core.applyDelta(R"({"kind":"script","lineOrder":[{"sectionId":"s1","ids":[]}]})");
    ctx.expectTrue("cpp18 orphan line rejected", !d5.ok);

    // Unknown line in lineOrder
    const auto d6 = core.applyDelta(R"({"kind":"script","lineOrder":[{"sectionId":"s1","ids":["l1","missing"]}]})");
    ctx.expectTrue("cpp18 unknown line rejected", !d6.ok);

    ctx.expectEq("cpp18 doc unchanged after rejections", core.getSnapshot(0), beforeSnap);
    ctx.expectTrue("cpp18 rev unchanged after rejections", core.revision() == beforeRev);
}

void testCpp19DuplicateTakeIds(TestContext& ctx) {
    ScriptDocumentCore core;
    const std::string initial =
        R"({"cast":[],"sections":[{"id":"s1","lines":[{"id":"l1","text":"hi","takes":[]}]}]})";
    ctx.expectTrue("cpp19 init ok", core.init(initial).ok);

    const auto r1 = core.applyOp(
        R"({"op":"appendScriptTake","lineId":"l1","take":{"id":"t1","assetId":"a1","durationMs":100}})",
        "0123456789abcdef0123456789abcdef", 0);
    ctx.expectTrue("cpp19 first take ok", r1.ok && r1.changed);
    const std::int64_t revAfterFirst = core.revision();

    const auto r2 = core.applyOp(
        R"({"op":"appendScriptTake","lineId":"l1","take":{"id":"t1","assetId":"a2","durationMs":200}})",
        "0123456789abcdef0123456789abcdef", 1);
    ctx.expectTrue("cpp19 duplicate take rejected", !r2.ok);
    ctx.expectEq("cpp19 errorCode", r2.errorCode, "duplicate_id");
    ctx.expectTrue("cpp19 rev unchanged", core.revision() == revAfterFirst);

    const auto r3 = core.applyOp(
        R"({"op":"appendScriptTake","lineId":"l1","take":{"id":"   ","assetId":"a2","durationMs":200}})",
        "0123456789abcdef0123456789abcdef", 2);
    ctx.expectTrue("cpp19 whitespace take id rejected", !r3.ok);

    const auto badInit = core.init(
        R"({"cast":[],"sections":[{"id":"s1","lines":[{"id":"l1","text":"hi","takes":[{"id":"t1"},{"id":"t1"}]}]}]})");
    ctx.expectTrue("cpp19 init rejects duplicate take ids", !badInit.ok);
}

void testCpp99CanonicalAndAmbiguousIds(TestContext& ctx) {
    const std::string spFull = "abcdef01234511111111111111111111";
    const std::string lineA = "111111111111aaaaaaaaaaaaaaaaaaaa";
    const std::string lineB = "111111111111bbbbbbbbbbbbbbbbbbbb";
    const std::string takeFull = "222222222222cccccccccccccccccccc";
    const std::string secA = "333333333333aaaaaaaaaaaaaaaaaaaa";
    const std::string secB = "333333333333bbbbbbbbbbbbbbbbbbbb";

    ScriptDocumentCore core;
    const std::string initial =
        R"({"cast":[{"id":")" + spFull + R"(","name":"Alice"}],"sections":[{"id":")" + secA +
        R"(","lines":[{"id":")" + lineA + R"(","text":"a","takes":[{"id":")" + takeFull +
        R"("}]},{"id":")" + lineB + R"(","text":"b","takes":[]}]},{"id":")" + secB + R"(","lines":[]}]})";
    ctx.expectTrue("cpp99 init ok", core.init(initial).ok);

    // Assign speaker using 12-char prefix -> stored as full canonical ID
    const auto r1 = core.applyOp(
        R"({"op":"patchScriptLine","lineId":")" + lineA + R"(","patch":{"speakerId":")" + spFull.substr(0, 12) +
            R"(","currentTakeId":")" + takeFull.substr(0, 12) + R"("}})",
        "00000000000000000000000000000000", 0);
    ctx.expectTrue("cpp99 patch prefix ok", r1.ok && r1.changed);
    ctx.expectEq("cpp99 stored canonical speakerId",
                 r1.document["sections"][0]["lines"][0]["speakerId"].get<std::string>(), spFull);
    ctx.expectEq("cpp99 stored canonical currentTakeId",
                 r1.document["sections"][0]["lines"][0]["currentTakeId"].get<std::string>(), takeFull);

    // Removing speaker by full ID clears the reference
    const auto r2 = core.applyOp(
        R"({"op":"removeScriptSpeaker","speakerId":")" + spFull + R"("})",
        "00000000000000000000000000000000", 1);
    ctx.expectTrue("cpp99 removeSpeaker ok", r2.ok && r2.changed);
    ctx.expectTrue("cpp99 speakerId cleared", r2.document["sections"][0]["lines"][0]["speakerId"].is_null());

    // Ambiguous beforeLineId returns ambiguous_id instead of silently appending
    const auto r3 = core.applyOp(
        R"({"op":"moveScriptLine","lineId":")" + lineA + R"(","targetSectionId":")" + secA + R"(","beforeLineId":"111111111111"})",
        "00000000000000000000000000000000", 2);
    ctx.expectTrue("cpp99 ambiguous beforeLineId rejected", !r3.ok);
    ctx.expectEq("cpp99 ambiguous beforeLineId code", r3.errorCode, "ambiguous_id");

    // Ambiguous afterSectionId returns ambiguous_id instead of silently appending
    const auto r4 = core.applyOp(
        R"({"op":"addScriptSection","title":"S3","afterSectionId":"333333333333"})",
        "00000000000000000000000000000000", 3);
    ctx.expectTrue("cpp99 ambiguous afterSectionId rejected", !r4.ok);
    ctx.expectEq("cpp99 ambiguous afterSectionId code", r4.errorCode, "ambiguous_id");

    // Ambiguous addScriptSpeaker.lineId returns ambiguous_id and does not add speaker
    const std::int64_t revBefore = core.revision();
    const auto r5 = core.applyOp(
        R"({"op":"addScriptSpeaker","name":"Bob","lineId":"111111111111"})",
        "00000000000000000000000000000000", 4);
    ctx.expectTrue("cpp99 ambiguous speaker lineId rejected", !r5.ok);
    ctx.expectEq("cpp99 ambiguous speaker lineId code", r5.errorCode, "ambiguous_id");
    ctx.expectTrue("cpp99 rev unchanged", core.revision() == revBefore);
}

void testCpp100KeyOrderAndKindOnlyDelta(TestContext& ctx) {
    const std::string initial = R"({"sections":[{"id":"s","lines":[]}]})";
    ScriptDocumentCore core;
    ScriptDocumentCore mirror;
    ctx.expectTrue("cpp100 core init ok", core.init(initial).ok);
    ctx.expectTrue("cpp100 mirror init ok", mirror.init(initial).ok);

    const auto r1 = core.applyOp(
        R"({"op":"setScriptSectionTitle","sectionId":"s","title":"Act I"})",
        "0123456789abcdef0123456789abcdef", 0);
    ctx.expectTrue("cpp100 set title ok", r1.ok && r1.changed);

    const std::string expectedSnap = R"({"sections":[{"id":"s","lines":[],"title":"Act I"}]})";
    ctx.expectEq("cpp100 local key order", core.getSnapshot(0), expectedSnap);

    const auto fwd = mirror.applyDelta(savejson::stringify(r1.delta, 0));
    ctx.expectTrue("cpp100 replay ok", fwd.ok && fwd.changed);
    ctx.expectEq("cpp100 replay key order matches", mirror.getSnapshot(0), expectedSnap);

    // Kind-only delta is an immediate no-op with unchanged revision
    const std::int64_t revBefore = core.revision();
    const auto noop = core.applyDelta(R"({"kind":"script"})");
    ctx.expectTrue("cpp100 kind-only ok", noop.ok && !noop.changed);
    ctx.expectTrue("cpp100 kind-only rev unchanged", core.revision() == revBefore);
    ctx.expectEq("cpp100 kind-only snap unchanged", core.getSnapshot(0), expectedSnap);
}

void testCarbonCrit6And7(TestContext& ctx) {
    const std::string seed = "0123456789abcdef0123456789abcdef";
    auto makeNested = [](std::size_t depth) {
        std::string s = "0";
        for (std::size_t i = 0; i < depth; ++i) {
            s = "{\"a\":" + s + "}";
        }
        return s;
    };

    // CARBON-CRIT-6: post-mutation JSON depth > kMaxJsonDepth rejected in applyOp, applyBatch, applyDelta
    {
        ScriptDocumentCore core;
        ctx.expectTrue("crit6 script init wrapped ok",
                       core.init(R"({"id":"sc1","document":{"sections":[{"id":"s1","lines":[]}]}})").ok);
        const std::int64_t revBefore = core.revision();
        const std::string snapBefore = core.getSnapshot(0);

        // Op JSON depth is 126 (<=128), wrapped doc depth is 5 + 123 = 128? Use 124 => op depth 127, doc depth 130.
        const std::string deepOp =
            R"({"op":"setScriptSectionLines","sectionId":"s1","lines":[{"id":"l1","text":"hi","meta":)" + makeNested(124) + "}]}";
        const auto opRes = core.applyOp(deepOp, seed, 0);
        ctx.expectTrue("crit6 script applyOp rejects >128 depth",
                       !opRes.ok && opRes.errorMessage.find("depth") != std::string::npos);
        ctx.expectTrue("crit6 script applyOp rev unchanged", core.revision() == revBefore);
        ctx.expectEq("crit6 script applyOp snap unchanged", core.getSnapshot(0), snapBefore);

        const std::string deepBatch = "[" + deepOp + "]";
        const auto batchRes = core.applyBatch(deepBatch, seed);
        ctx.expectTrue("crit6 script applyBatch rejects >128 depth",
                       !batchRes.ok && batchRes.errorMessage.find("depth") != std::string::npos);
        ctx.expectTrue("crit6 script applyBatch rev unchanged", core.revision() == revBefore);
        ctx.expectEq("crit6 script applyBatch snap unchanged", core.getSnapshot(0), snapBefore);

        // Delta exceeding max depth is rejected cleanly without mutation.
        const std::string deepDelta =
            R"({"kind":"script","sections":{"upserted":[{"id":"s1","lines":[{"id":"l1","text":"hi","meta":)" + makeNested(123) + "}]}]}}";
        const auto deltaRes = core.applyDelta(deepDelta);
        ctx.expectTrue("crit6 script applyDelta rejects >128 depth",
                       !deltaRes.ok && deltaRes.errorMessage.find("depth") != std::string::npos);
        ctx.expectTrue("crit6 script applyDelta rev unchanged", core.revision() == revBefore);
        ctx.expectEq("crit6 script applyDelta snap unchanged", core.getSnapshot(0), snapBefore);
    }

    // CARBON-CRIT-7: addScriptSection and setScriptSectionLines reject invalid/duplicate takes
    {
        ScriptDocumentCore core;
        ctx.expectTrue("crit7 script init ok",
                       core.init(R"({"sections":[{"id":"s1","lines":[]}]})").ok);
        const std::int64_t revBefore = core.revision();
        const std::string snapBefore = core.getSnapshot(0);

        const auto badAdd = core.applyOp(
            R"({"op":"addScriptSection","sectionId":"s2","lines":[{"id":"l1","takes":[{"id":"t1"},{"id":"t1"}]}]})",
            seed, 0);
        ctx.expectTrue("crit7 addScriptSection rejects duplicate take id", !badAdd.ok);
        ctx.expectTrue("crit7 addScriptSection rev unchanged", core.revision() == revBefore);
        ctx.expectEq("crit7 addScriptSection snap unchanged", core.getSnapshot(0), snapBefore);

        const auto badAddNonArray = core.applyOp(
            R"({"op":"addScriptSection","sectionId":"s2","lines":[{"id":"l1","takes":"oops"}]})",
            seed, 1);
        ctx.expectTrue("crit7 addScriptSection rejects non-array takes", !badAddNonArray.ok);

        const auto badSet = core.applyOp(
            R"({"op":"setScriptSectionLines","sectionId":"s1","lines":[{"id":"l1","takes":[{"id":""}]}]})",
            seed, 2);
        ctx.expectTrue("crit7 setScriptSectionLines rejects empty take id", !badSet.ok);
        ctx.expectTrue("crit7 setScriptSectionLines rev unchanged", core.revision() == revBefore);
        ctx.expectEq("crit7 setScriptSectionLines snap unchanged", core.getSnapshot(0), snapBefore);
    }

    // P0.3: getSnapshot preserves exact 64-bit integers beyond 2^53.
    {
        ScriptDocumentCore exactCore;
        const std::string exactDoc =
            R"({"sections":[{"id":"s1","lines":[{"id":"l1","text":"hi","ext_i64":9007199254740993,"ext_max":9223372036854775807,"ext_u64":18446744073709551615}]}]})";
        ctx.expectTrue("exact int64 script init ok", exactCore.init(exactDoc).ok);
        const std::string exactSnap = exactCore.getSnapshot(0);
        ctx.expectTrue("script snapshot preserves 2^53+1", exactSnap.find("9007199254740993") != std::string::npos);
        ctx.expectTrue("script snapshot preserves INT64_MAX", exactSnap.find("9223372036854775807") != std::string::npos);
        ctx.expectTrue("script snapshot preserves UINT64_MAX", exactSnap.find("18446744073709551615") != std::string::npos);
    }
}

} // namespace

int main() {
    TestContext ctx;
    testAllScriptOpsAndDeltaRoundTrip(ctx);
    testWrappedEnvelopeAndCAbi(ctx);
    testLocaleIndependence(ctx);
    testCpp1WrappedMetaNoDanglingRef(ctx);
    testCpp6PrepareFailureDoesNotCommit(ctx);
    testCpp13DuplicateMintedIdsRejected(ctx);
    testCpp18DeltaOrderValidation(ctx);
    testCpp19DuplicateTakeIds(ctx);
    testCpp99CanonicalAndAmbiguousIds(ctx);
    testCpp100KeyOrderAndKindOnlyDelta(ctx);
    testCarbonCrit6And7(ctx);

    if (ctx.failures > 0) {
        std::cerr << "tst_script_core FAILED with " << ctx.failures << " failure(s)\n";
        return 1;
    }
    std::cout << "tst_script_core PASSED\n";
    return 0;
}
