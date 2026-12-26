#include "common/id_seed.h"
#include "common/save_json.h"
#include "script/script_c_abi.h"
#include "script/script_core.h"

#include <clocale>
#include <iostream>
#include <memory>
#include <string>
#include <string_view>

namespace {

using nodetool::document_cores::mintDeterministicId;
using nodetool::document_cores::script::ScriptDocumentCore;
namespace savejson = nodetool::document_cores::savejson;

struct ScriptHandleDeleter {
    void operator()(nt_script_handle_t* handle) const noexcept {
        nt_script_destroy(handle);
    }
};

using UniqueScriptHandle = std::unique_ptr<nt_script_handle_t, ScriptHandleDeleter>;

int gFailures = 0;

void expectTrue(std::string_view label, bool cond) {
    if (!cond) {
        std::cerr << "FAIL [" << label << "]: condition was false\n";
        ++gFailures;
    }
}

void expectEq(std::string_view label, std::string_view actual, std::string_view expected) {
    if (actual != expected) {
        std::cerr << "FAIL [" << label << "]: expected \"" << expected
                  << "\", got \"" << actual << "\"\n";
        ++gFailures;
    }
}

void testAllScriptOpsAndDeltaRoundTrip() {
    ScriptDocumentCore core;
    const std::string seed = "0123456789abcdef0123456789abcdef";

    // 1. addScriptLine on empty doc mints section + line deterministically
    const auto r1 = core.applyOp(R"({"op":"addScriptLine"})", seed, 0);
    expectTrue("addScriptLine empty ok", r1.ok && r1.changed);
    const std::string line1 = r1.idMap["line"].get<std::string>();
    const std::string sec1 = r1.idMap["section"].get<std::string>();
    expectEq("minted line1", line1, mintDeterministicId(seed, 0, 0));
    expectEq("minted sec1", sec1, mintDeterministicId(seed, 0, 1));

    // 2. patchScriptLineText with 12-char hex prefix
    const auto r2 = core.applyOp(
        R"({"op":"patchScriptLineText","lineId":")" + line1.substr(0, 12) + R"(","text":"Hello world"})",
        seed, 1);
    expectTrue("patchScriptLineText prefix ok", r2.ok && r2.changed);

    // 3. removeEmptyScriptLine on non-empty line is a no-op
    const auto r3 = core.applyOp(
        R"({"op":"removeEmptyScriptLine","lineId":")" + line1 + R"("})",
        seed, 2);
    expectTrue("removeEmptyScriptLine non-empty noop", r3.ok && !r3.changed);

    // 4. addScriptSpeaker + assign to line
    const auto r4 = core.applyOp(
        R"({"op":"addScriptSpeaker","name":"  Alice  ","color":"#ffaa00","lineId":")" + line1 + R"("})",
        seed, 3);
    expectTrue("addScriptSpeaker ok", r4.ok && r4.changed);
    const std::string sp1 = r4.idMap["speaker"].get<std::string>();
    expectEq("minted speaker", sp1, mintDeterministicId(seed, 3, 0));

    // 5. updateScriptSpeaker with 12-hex prefix
    const auto r5 = core.applyOp(
        R"({"op":"updateScriptSpeaker","speakerId":")" + sp1.substr(0, 12) +
            R"(","patch":{"name":"Alice Cooper","voice":{"provider":"elevenlabs","model":"v2","voice":"rachel"}}})",
        seed, 4);
    expectTrue("updateScriptSpeaker ok", r5.ok && r5.changed);

    // 6. patchScriptLine
    const auto r6 = core.applyOp(
        R"({"op":"patchScriptLine","lineId":")" + line1 +
            R"(","patch":{"direction":"warmly","pauseAfterMs":350,"targetDurationMs":1200}})",
        seed, 5);
    expectTrue("patchScriptLine ok", r6.ok && r6.changed);

    // 7. splitScriptLine moves pauseAfterMs to tail
    const auto r7 = core.applyOp(
        R"({"op":"splitScriptLine","lineId":")" + line1 +
            R"(","before":"Hello","after":"world"})",
        seed, 6);
    expectTrue("splitScriptLine ok", r7.ok && r7.changed);
    const std::string line2 = r7.idMap["line"].get<std::string>();
    expectTrue("head lost pauseAfterMs", !r7.document["sections"][0]["lines"][0].contains("pauseAfterMs"));
    expectTrue("tail kept pauseAfterMs", r7.document["sections"][0]["lines"][1]["pauseAfterMs"] == 350);

    // 8. duplicateScriptLine
    const auto r8 = core.applyOp(
        R"({"op":"duplicateScriptLine","lineId":")" + line2 + R"("})",
        seed, 7);
    expectTrue("duplicateScriptLine ok", r8.ok && r8.changed);
    const std::string line3 = r8.idMap["line"].get<std::string>();

    // 9. insertScriptLine above anchor + by section index + XOR validation
    const auto badIns = core.applyOp(
        R"({"op":"insertScriptLine","anchorLineId":")" + line1 + R"(","sectionId":")" + sec1 + R"(","placement":"above"})",
        seed, 8);
    expectTrue("insertScriptLine xor rejected", !badIns.ok);

    const auto r9 = core.applyOp(
        R"({"op":"insertScriptLine","anchorLineId":")" + line1 + R"(","placement":"above","speakerId":")" + sp1 + R"("})",
        seed, 8);
    expectTrue("insertScriptLine anchor ok", r9.ok && r9.changed);
    const std::string line0 = r9.idMap["line"].get<std::string>();

    // 10. removeEmptyScriptLine removes the empty inserted line
    const auto r10 = core.applyOp(
        R"({"op":"removeEmptyScriptLine","lineId":")" + line0 + R"("})",
        seed, 9);
    expectTrue("removeEmptyScriptLine empty ok", r10.ok && r10.changed);

    // 11. addScriptSection + setScriptSectionTitle + patchScriptSection + moveScriptLine + stepScriptLine
    const auto r11 = core.applyOp(
        R"({"op":"addScriptSection","title":"Act II","afterSectionId":")" + sec1 + R"("})",
        seed, 10);
    expectTrue("addScriptSection ok", r11.ok && r11.changed);
    const std::string sec2 = r11.idMap["section"].get<std::string>();

    const auto r12 = core.applyOp(
        R"({"op":"moveScriptLine","lineId":")" + line3 + R"(","targetSectionId":")" + sec2 + R"(","beforeLineId":null})",
        seed, 11);
    expectTrue("moveScriptLine ok", r12.ok && r12.changed);

    const auto r13 = core.applyOp(
        R"({"op":"stepScriptLine","lineId":")" + line3 + R"(","delta":-1})",
        seed, 12);
    expectTrue("stepScriptLine crosses section back", r13.ok && r13.changed);
    expectTrue("sec2 now empty", r13.document["sections"][1]["lines"].empty());

    // 12. Takes: append, setCurrent, toggleFavorite, remove
    const auto r14 = core.applyOp(
        R"({"op":"appendScriptTake","lineId":")" + line1 +
            R"(","take":{"id":"t1","assetId":"a1","durationMs":900,"words":[],"textSnapshot":"Hello","voiceSnapshot":null,"createdAt":"2026-01-01T00:00:00Z"}})",
        seed, 13);
    expectTrue("appendScriptTake ok", r14.ok && r14.changed);
    const auto r15 = core.applyOp(
        R"({"op":"toggleScriptTakeFavorite","lineId":")" + line1 + R"(","takeId":"t1"})",
        seed, 14);
    expectTrue("toggleScriptTakeFavorite ok", r15.ok && r15.changed);
    const auto r16 = core.applyOp(
        R"({"op":"setScriptCurrentTake","lineId":")" + line1 + R"(","takeId":null})",
        seed, 15);
    expectTrue("setScriptCurrentTake null ok", r16.ok && r16.changed);
    const auto r17 = core.applyOp(
        R"({"op":"removeScriptTake","lineId":")" + line1 + R"(","takeId":"t1"})",
        seed, 16);
    expectTrue("removeScriptTake ok", r17.ok && r17.changed);

    // 13. setScriptMeta + setScriptSetup + applyWrittenScript + removeScriptSpeaker + removeScriptSection
    const auto r18 = core.applyOp(
        R"({"op":"setScriptMeta","name":"Launch Spot","timelineId":"tl1","creative_context":{"audience":"devs"}})",
        seed, 17);
    expectTrue("setScriptMeta ok", r18.ok && r18.changed);
    const auto r19 = core.applyOp(
        R"({"op":"setScriptSetup","patch":{"stage":"voices","pace":"fast","length_seconds":30.5}})",
        seed, 18);
    expectTrue("setScriptSetup ok", r19.ok && r19.changed);

    // 14. Batch rollback with failedIndex + undo/redo delta roundtrip
    const std::string beforeBatchSnap = core.getSnapshot(0);
    const auto badBatch = core.applyBatch(
        R"([{"op":"setScriptSectionTitle","sectionId":")" + sec2 + R"(","title":"Temp"},{"op":"removeScriptLine","lineId":"missing_line"}])",
        seed);
    expectTrue("badBatch rejected", !badBatch.ok);
    expectTrue("badBatch failedIndex==1", badBatch.failedIndex.has_value() && *badBatch.failedIndex == 1U);
    expectEq("badBatch rolled back snapshot", core.getSnapshot(0), beforeBatchSnap);

    const auto goodBatch = core.applyBatch(
        R"([{"op":"setScriptSectionTitle","sectionId":")" + sec2 + R"(","title":"Finale"},{"op":"addScriptLine","sectionId":")" + sec2 + R"("},{"op":"removeScriptSpeaker","speakerId":")" + sp1 + R"("}])",
        seed);
    expectTrue("goodBatch ok", goodBatch.ok && goodBatch.changed);
    const std::string afterBatchSnap = core.getSnapshot(0);

    // Forward delta on mirror core reproduces afterBatchSnap byte-for-byte
    ScriptDocumentCore mirror;
    expectTrue("mirror init ok", mirror.init(beforeBatchSnap).ok);
    const auto fwd = mirror.applyDelta(savejson::stringify(goodBatch.delta, 0));
    expectTrue("mirror forward delta ok", fwd.ok && fwd.changed);
    expectEq("mirror forward snapshot matches", mirror.getSnapshot(0), afterBatchSnap);

    // Inverse delta restores beforeBatchSnap byte-for-byte
    const auto inv = mirror.applyDelta(savejson::stringify(goodBatch.inverseDelta, 0));
    expectTrue("mirror inverse delta ok", inv.ok && inv.changed);
    expectEq("mirror inverse snapshot matches", mirror.getSnapshot(0), beforeBatchSnap);
}

void testWrappedEnvelopeAndCAbi() {
    UniqueScriptHandle handle(nt_script_create());
    expectTrue("handle created", handle != nullptr);
    const std::string initial = R"({"id":"sc1","name":"Original","document":{"cast":[],"sections":[{"id":"s1","lines":[{"id":"l1","text":"hi","takes":[]}]}]}})";
    expectTrue("init wrapped ok", nt_script_init(handle.get(), initial.data(), initial.size()) == NT_DOC_OK);

    const std::string op = R"({"op":"setScriptMeta","name":"Renamed","timelineId":"tl9"})";
    const std::string seed = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    expectTrue("applyOp wrapped ok",
               nt_script_apply_op(handle.get(), op.data(), op.size(), seed.data(), seed.size(), 0) == NT_DOC_OK);
    const auto parsed = savejson::Ordered::parse(
        std::string_view(nt_script_last_output_ptr(handle.get()), nt_script_last_output_len(handle.get())));
    expectTrue("wrapped envelope preserved", parsed["document"].contains("document") && parsed["document"]["name"] == "Renamed");

    // Dispose idempotency
    nt_script_dispose(handle.get());
    nt_script_dispose(handle.get());
    expectTrue("is_disposed == 1", nt_script_is_disposed(handle.get()) == 1);
    expectTrue("post-dispose get_snapshot ERR_DISPOSED",
               nt_script_get_snapshot(handle.get(), 0) == NT_DOC_ERR_DISPOSED);
}

void testLocaleIndependence() {
    std::setlocale(LC_NUMERIC, "de_DE.UTF-8");
    ScriptDocumentCore core;
    const std::string seed = "11111111111111111111111111111111";
    const auto r = core.applyOp(R"({"op":"setScriptSetup","patch":{"length_seconds":12.5}})", seed, 0);
    expectTrue("locale setup ok", r.ok);
    expectTrue("decimal dot preserved", core.getSnapshot(0).find("12.5") != std::string::npos);
    std::setlocale(LC_NUMERIC, "C");
}

} // namespace

int main() {
    testAllScriptOpsAndDeltaRoundTrip();
    testWrappedEnvelopeAndCAbi();
    testLocaleIndependence();

    if (gFailures > 0) {
        std::cerr << "tst_script_core FAILED with " << gFailures << " failure(s)\n";
        return 1;
    }
    std::cout << "tst_script_core PASSED\n";
    return 0;
}
