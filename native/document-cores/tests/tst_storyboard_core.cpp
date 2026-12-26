#include "common/id_seed.h"
#include "common/save_json.h"
#include "storyboard/storyboard_c_abi.h"
#include "storyboard/storyboard_core.h"

#include <clocale>
#include <iostream>
#include <memory>
#include <string>
#include <string_view>

namespace {

using nodetool::document_cores::mintDeterministicId;
using nodetool::document_cores::storyboard::StoryboardDocumentCore;
namespace savejson = nodetool::document_cores::savejson;

struct StoryboardHandleDeleter {
    void operator()(nt_sb_handle_t* handle) const noexcept {
        nt_sb_destroy(handle);
    }
};

using UniqueStoryboardHandle = std::unique_ptr<nt_sb_handle_t, StoryboardHandleDeleter>;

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

void testAllStoryboardOpsAndDeltaRoundTrip() {
    StoryboardDocumentCore core;
    const std::string seed = "0123456789abcdef0123456789abcdef";

    // 1. addShot mints shot deterministically
    const auto r1 = core.applyOp(R"({"op":"addShot"})", seed, 0);
    expectTrue("addShot ok", r1.ok && r1.changed);
    const std::string shot1 = r1.idMap["shot"].get<std::string>();
    expectEq("minted shot1", shot1, mintDeterministicId(seed, 0, 0));

    // 2. insertShot + duplicateShot
    const auto r2 = core.applyOp(R"({"op":"insertShot","afterShotId":")" + shot1 + R"("})", seed, 1);
    expectTrue("insertShot ok", r2.ok && r2.changed);
    const std::string shot2 = r2.idMap["shot"].get<std::string>();

    const auto r3 = core.applyOp(
        R"({"op":"patchShotField","shotId":")" + shot1.substr(0, 12) + R"(","field":"action","value":"Wide opening"})",
        seed, 2);
    expectTrue("patchShotField action prefix ok", r3.ok && r3.changed);

    const auto r4 = core.applyOp(
        R"({"op":"patchShotField","shotId":")" + shot1 + R"(","field":"camera.framing","value":"wide"})",
        seed, 3);
    expectTrue("patchShotField camera.framing ok", r4.ok && r4.changed);

    const auto r5 = core.applyOp(
        R"({"op":"patchShotField","shotId":")" + shot1 + R"(","field":"duration_seconds","value":4.5})",
        seed, 4);
    expectTrue("patchShotField duration sets manual", r5.ok && r5.document["shots"][0]["duration_source"] == "manual");

    // 3. createScene materializes legacy scene + new scene + minimal screenplay deterministically
    const auto r6 = core.applyOp(R"({"op":"createScene","slugline":"INT. LAB - NIGHT","lighting":"neon"})", seed, 5);
    expectTrue("createScene ok", r6.ok && r6.changed);
    const std::string scene2 = r6.idMap["scene"].get<std::string>();
    const std::string shot3 = r6.idMap["shot"].get<std::string>();
    const std::string legacyScene = r6.idMap["legacyScene"].get<std::string>();
    expectTrue("screenplay created", r6.document["screenplay"].is_object());
    expectTrue("2 scenes present", r6.document["screenplay"]["scenes"].size() == 2U);

    // 4. moveShot + nudgeShot + reorderShots contiguity enforcement
    const auto r7 = core.applyOp(
        R"({"op":"moveShot","shotId":")" + shot2 + R"(","sceneId":")" + scene2 + R"(","position":0})",
        seed, 6);
    expectTrue("moveShot ok", r7.ok && r7.changed);
    expectEq("shot2 moved into scene2", r7.document["shots"][1]["scene_id"].get<std::string>(), scene2);

    const auto r8 = core.applyOp(
        R"({"op":"nudgeShot","shotId":")" + shot2 + R"(","direction":1})",
        seed, 7);
    expectTrue("nudgeShot ok", r8.ok && r8.changed);

    // Splitting a scene via reorderShots is rejected
    const auto badReorder = core.applyOp(
        R"({"op":"reorderShots","orderedIds":[")" + shot3 + R"(",")" + shot1 + R"(",")" + shot2 + R"("]})",
        seed, 8);
    expectTrue("split-scene reorderShots rejected", !badReorder.ok);

    // 5. Media ops: assignShotMedia, append, accept, removeShotVersion
    const auto r9 = core.applyOp(
        R"({"op":"assignShotMedia","shotId":")" + shot1 + R"(","mediaKind":"image","assetId":"img_asset_1"})",
        seed, 9);
    expectTrue("assignShotMedia image ok", r9.ok && r9.document["shots"][0]["status"] == "keyframe_ready");

    const auto r10 = core.applyOp(
        R"({"op":"appendShotClipVersion","shotId":")" + shot1 +
            R"(","clip":{"type":"video","asset_id":"vid_1","uri":"asset://vid_1","covers":[{"shot_id":")" + shot1 +
            R"(","start_seconds":0,"end_seconds":4},{"shot_id":")" + shot3 + R"(","start_seconds":4,"end_seconds":8}]}})",
        seed, 10);
    expectTrue("appendShotClipVersion ok", r10.ok && r10.changed);

    const auto r11 = core.applyOp(
        R"({"op":"acceptShotClipVersion","shotId":")" + shot1 + R"(","versionIndex":0})",
        seed, 11);
    expectTrue("acceptShotClipVersion sets follower covered_by",
               r11.ok && r11.document["shots"][1]["covered_by"]["shot_id"] == shot1);

    // 6. Beats + Entities + Style preset + One-Take + Scene Clips
    const auto r12 = core.applyOp(
        R"({"op":"setBeats","beats":[{"id":"b1","label":"Hook","line":"Opening beat","shot_id":")" + shot1 + R"("},{"id":"b2","label":"Turn","line":"Mid beat"}]})",
        seed, 12);
    expectTrue("setBeats ok", r12.ok && r12.changed);

    const auto r13 = core.applyOp(
        R"({"op":"updateBeat","beatId":"b1","patch":{"line":"Updated hook","duration_seconds":3.25}})",
        seed, 13);
    expectTrue("updateBeat propagates to linked shot",
               r13.ok && r13.document["shots"][0]["action"] == "Updated hook");

    const auto r14 = core.applyOp(
        R"({"op":"setEntityIds","entityIds":["char_hero","style_noir"]})",
        seed, 14);
    expectTrue("setEntityIds ok", r14.ok && r14.changed);

    const auto r15 = core.applyOp(
        R"({"op":"setStylePreset","entityId":"style_warm","styleDescriptor":"Warm 35mm","replacedStyleEntityIds":["style_noir"]})",
        seed, 15);
    expectTrue("setStylePreset ok", r15.ok && r15.document["style"] == "Warm 35mm");

    const auto r16 = core.applyOp(
        R"({"op":"setSceneClip","sceneClip":{"id":"sc_clip_1","prompt":"Continuous","shot_ids":[")" + shot1 + R"(",")" + shot3 + R"(",")" + shot2 + R"("]}})",
        seed, 16);
    expectTrue("setSceneClip ok", r16.ok && r16.changed);

    // 7. Batch rollback with failedIndex + delta/inverseDelta round-trip
    const std::string beforeBatchSnap = core.getSnapshot(0);
    const auto badBatch = core.applyBatch(
        R"([{"op":"setBoardMeta","brief":"Should rollback"},{"op":"removeShot","shotId":"missing_shot"}])",
        seed);
    expectTrue("badBatch rejected", !badBatch.ok);
    expectTrue("badBatch failedIndex==1", badBatch.failedIndex.has_value() && *badBatch.failedIndex == 1U);
    expectEq("badBatch rolled back", core.getSnapshot(0), beforeBatchSnap);

    const auto goodBatch = core.applyBatch(
        R"([{"op":"setBoardMeta","brief":"Final brief","aspectRatio":"9:16","setupShotCount":8},{"op":"updateScene","sceneId":")" +
            legacyScene + R"(","patch":{"slugline":"EXT. ROOFTOP - DAY"}},{"op":"mergeSceneIntoPrevious","sceneId":")" +
            scene2 + R"("}])",
        seed);
    expectTrue("goodBatch ok", goodBatch.ok && goodBatch.changed);
    const std::string afterBatchSnap = core.getSnapshot(0);

    StoryboardDocumentCore mirror;
    expectTrue("mirror init ok", mirror.init(beforeBatchSnap).ok);
    const auto fwd = mirror.applyDelta(savejson::stringify(goodBatch.delta, 0));
    expectTrue("mirror forward delta ok", fwd.ok && fwd.changed);
    expectEq("mirror forward matches", mirror.getSnapshot(0), afterBatchSnap);

    const auto inv = mirror.applyDelta(savejson::stringify(goodBatch.inverseDelta, 0));
    expectTrue("mirror inverse delta ok", inv.ok && inv.changed);
    expectEq("mirror inverse restores before", mirror.getSnapshot(0), beforeBatchSnap);
}

void testWrappedEnvelopeAndCAbi() {
    UniqueStoryboardHandle handle(nt_sb_create());
    expectTrue("handle created", handle != nullptr);
    const std::string initial = R"({"id":"sb1","name":"Board 1","document":{"shots":[{"type":"shot","id":"s1","index":0,"action":"A","status":"planned"}]}})";
    expectTrue("init wrapped ok", nt_sb_init(handle.get(), initial.data(), initial.size()) == NT_DOC_OK);

    const std::string op = R"({"op":"setBoardMeta","name":"Board Renamed","brief":"New brief"})";
    const std::string seed = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    expectTrue("applyOp wrapped ok",
               nt_sb_apply_op(handle.get(), op.data(), op.size(), seed.data(), seed.size(), 0) == NT_DOC_OK);
    const auto parsed = savejson::Ordered::parse(
        std::string_view(nt_sb_last_output_ptr(handle.get()), nt_sb_last_output_len(handle.get())));
    expectTrue("wrapped envelope preserved",
               parsed["document"].contains("document") && parsed["document"]["name"] == "Board Renamed");

    // Dispose idempotency
    nt_sb_dispose(handle.get());
    nt_sb_dispose(handle.get());
    expectTrue("is_disposed == 1", nt_sb_is_disposed(handle.get()) == 1);
    expectTrue("post-dispose get_snapshot ERR_DISPOSED",
               nt_sb_get_snapshot(handle.get(), 0) == NT_DOC_ERR_DISPOSED);
}

void testLocaleIndependence() {
    std::setlocale(LC_NUMERIC, "de_DE.UTF-8");
    StoryboardDocumentCore core;
    const std::string seed = "22222222222222222222222222222222";
    const auto r1 = core.applyOp(R"({"op":"addShot","shotId":"s1"})", seed, 0);
    expectTrue("locale addShot ok", r1.ok);
    const auto r2 = core.applyOp(R"({"op":"patchShotField","shotId":"s1","field":"duration_seconds","value":2.75})", seed, 1);
    expectTrue("locale duration ok", r2.ok);
    expectTrue("decimal dot preserved", core.getSnapshot(0).find("2.75") != std::string::npos);
    std::setlocale(LC_NUMERIC, "C");
}

} // namespace

int main() {
    testAllStoryboardOpsAndDeltaRoundTrip();
    testWrappedEnvelopeAndCAbi();
    testLocaleIndependence();

    if (gFailures > 0) {
        std::cerr << "tst_storyboard_core FAILED with " << gFailures << " failure(s)\n";
        return 1;
    }
    std::cout << "tst_storyboard_core PASSED\n";
    return 0;
}
