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
using nodetool::document_cores::storyboard::makeNtStoryboardHandle;
using nodetool::document_cores::storyboard::StoryboardDocumentCore;
namespace savejson = nodetool::document_cores::savejson;

struct TestContext {
    int failures = 0;
};

void expectTrue(TestContext& ctx, std::string_view label, bool cond) {
    if (!cond) {
        std::cerr << "FAIL [" << label << "]: condition was false\n";
        ++ctx.failures;
    }
}

void expectEq(
    TestContext& ctx,
    std::string_view label,
    std::string_view actual,
    std::string_view expected) {
    if (actual != expected) {
        std::cerr << "FAIL [" << label << "]: expected \"" << expected
                  << "\", got \"" << actual << "\"\n";
        ++ctx.failures;
    }
}

void testAllStoryboardOpsAndDeltaRoundTrip(TestContext& ctx) {
    StoryboardDocumentCore core;
    const std::string seed = "0123456789abcdef0123456789abcdef";

    // 1. addShot mints shot deterministically
    const auto r1 = core.applyOp(R"({"op":"addShot"})", seed, 0);
    expectTrue(ctx, "addShot ok", r1.ok && r1.changed);
    const std::string shot1 = r1.idMap["shot"].get<std::string>();
    expectEq(ctx, "minted shot1", shot1, mintDeterministicId(seed, 0, 0));

    // 2. insertShot + duplicateShot
    const auto r2 = core.applyOp(R"({"op":"insertShot","afterShotId":")" + shot1 + R"("})", seed, 1);
    expectTrue(ctx, "insertShot ok", r2.ok && r2.changed);
    const std::string shot2 = r2.idMap["shot"].get<std::string>();

    const auto r3 = core.applyOp(
        R"({"op":"patchShotField","shotId":")" + shot1.substr(0, 12) + R"(","field":"action","value":"Wide opening"})",
        seed, 2);
    expectTrue(ctx, "patchShotField action prefix ok", r3.ok && r3.changed);

    const auto r4 = core.applyOp(
        R"({"op":"patchShotField","shotId":")" + shot1 + R"(","field":"camera.framing","value":"wide"})",
        seed, 3);
    expectTrue(ctx, "patchShotField camera.framing ok", r4.ok && r4.changed);

    const auto r5 = core.applyOp(
        R"({"op":"patchShotField","shotId":")" + shot1 + R"(","field":"duration_seconds","value":4.5})",
        seed, 4);
    expectTrue(ctx, "patchShotField duration sets manual", r5.ok && r5.document["shots"][0]["duration_source"] == "manual");

    // 3. createScene materializes legacy scene + new scene + minimal screenplay deterministically
    const auto r6 = core.applyOp(R"({"op":"createScene","slugline":"INT. LAB - NIGHT","lighting":"neon"})", seed, 5);
    expectTrue(ctx, "createScene ok", r6.ok && r6.changed);
    const std::string scene2 = r6.idMap["scene"].get<std::string>();
    const std::string shot3 = r6.idMap["shot"].get<std::string>();
    const std::string legacyScene = r6.idMap["legacyScene"].get<std::string>();
    expectTrue(ctx, "screenplay created", r6.document["screenplay"].is_object());
    expectTrue(ctx, "2 scenes present", r6.document["screenplay"]["scenes"].size() == 2U);

    // 4. moveShot + nudgeShot + reorderShots contiguity enforcement
    const auto r7 = core.applyOp(
        R"({"op":"moveShot","shotId":")" + shot2 + R"(","sceneId":")" + scene2 + R"(","position":0})",
        seed, 6);
    expectTrue(ctx, "moveShot ok", r7.ok && r7.changed);
    expectEq(ctx, "shot2 moved into scene2", r7.document["shots"][1]["scene_id"].get<std::string>(), scene2);

    const auto r8 = core.applyOp(
        R"({"op":"nudgeShot","shotId":")" + shot2 + R"(","direction":1})",
        seed, 7);
    expectTrue(ctx, "nudgeShot ok", r8.ok && r8.changed);

    // Splitting a scene via reorderShots is rejected
    const auto badReorder = core.applyOp(
        R"({"op":"reorderShots","orderedIds":[")" + shot3 + R"(",")" + shot1 + R"(",")" + shot2 + R"("]})",
        seed, 8);
    expectTrue(ctx, "split-scene reorderShots rejected", !badReorder.ok);

    // 5. Media ops: assignShotMedia, append, accept, removeShotVersion
    const auto r9 = core.applyOp(
        R"({"op":"assignShotMedia","shotId":")" + shot1 + R"(","mediaKind":"image","assetId":"img_asset_1"})",
        seed, 9);
    expectTrue(ctx, "assignShotMedia image ok", r9.ok && r9.document["shots"][0]["status"] == "keyframe_ready");

    const auto r10 = core.applyOp(
        R"({"op":"appendShotClipVersion","shotId":")" + shot1 +
            R"(","clip":{"type":"video","asset_id":"vid_1","uri":"asset://vid_1","covers":[{"shot_id":")" + shot1 +
            R"(","start_seconds":0,"end_seconds":4},{"shot_id":")" + shot3 + R"(","start_seconds":4,"end_seconds":8}]}})",
        seed, 10);
    expectTrue(ctx, "appendShotClipVersion ok", r10.ok && r10.changed);

    const auto r11 = core.applyOp(
        R"({"op":"acceptShotClipVersion","shotId":")" + shot1 + R"(","versionIndex":0})",
        seed, 11);
    expectTrue(ctx, "acceptShotClipVersion sets follower covered_by",
               r11.ok && r11.document["shots"][1]["covered_by"]["shot_id"] == shot1);

    // 6. Beats + Entities + Style preset + One-Take + Scene Clips
    const auto r12 = core.applyOp(
        R"({"op":"setBeats","beats":[{"id":"b1","label":"Hook","line":"Opening beat","shot_id":")" + shot1 + R"("},{"id":"b2","label":"Turn","line":"Mid beat"}]})",
        seed, 12);
    expectTrue(ctx, "setBeats ok", r12.ok && r12.changed);

    const auto r13 = core.applyOp(
        R"({"op":"updateBeat","beatId":"b1","patch":{"line":"Updated hook","duration_seconds":3.25}})",
        seed, 13);
    expectTrue(ctx, "updateBeat propagates to linked shot",
               r13.ok && r13.document["shots"][0]["action"] == "Updated hook");

    const auto r14 = core.applyOp(
        R"({"op":"setEntityIds","entityIds":["char_hero","style_noir"]})",
        seed, 14);
    expectTrue(ctx, "setEntityIds ok", r14.ok && r14.changed);

    const auto r15 = core.applyOp(
        R"({"op":"setStylePreset","entityId":"style_warm","styleDescriptor":"Warm 35mm","replacedStyleEntityIds":["style_noir"]})",
        seed, 15);
    expectTrue(ctx, "setStylePreset ok", r15.ok && r15.document["style"] == "Warm 35mm");

    const auto r16 = core.applyOp(
        R"({"op":"setSceneClip","sceneClip":{"id":"sc_clip_1","prompt":"Continuous","shot_ids":[")" + shot1 + R"(",")" + shot3 + R"(",")" + shot2 + R"("]}})",
        seed, 16);
    expectTrue(ctx, "setSceneClip ok", r16.ok && r16.changed);

    // 7. Batch rollback with failedIndex + delta/inverseDelta round-trip
    const std::string beforeBatchSnap = core.getSnapshot(0);
    const auto badBatch = core.applyBatch(
        R"([{"op":"setBoardMeta","brief":"Should rollback"},{"op":"removeShot","shotId":"missing_shot"}])",
        seed);
    expectTrue(ctx, "badBatch rejected", !badBatch.ok);
    expectTrue(ctx, "badBatch failedIndex==1", badBatch.failedIndex.has_value() && *badBatch.failedIndex == 1U);
    expectEq(ctx, "badBatch rolled back", core.getSnapshot(0), beforeBatchSnap);

    const auto goodBatch = core.applyBatch(
        R"([{"op":"setBoardMeta","brief":"Final brief","aspectRatio":"9:16","setupShotCount":8},{"op":"updateScene","sceneId":")" +
            legacyScene + R"(","patch":{"slugline":"EXT. ROOFTOP - DAY"}},{"op":"mergeSceneIntoPrevious","sceneId":")" +
            scene2 + R"("}])",
        seed);
    expectTrue(ctx, "goodBatch ok", goodBatch.ok && goodBatch.changed);
    const std::string afterBatchSnap = core.getSnapshot(0);

    StoryboardDocumentCore mirror;
    expectTrue(ctx, "mirror init ok", mirror.init(beforeBatchSnap).ok);
    const auto fwd = mirror.applyDelta(savejson::stringify(goodBatch.delta, 0));
    expectTrue(ctx, "mirror forward delta ok", fwd.ok && fwd.changed);
    expectEq(ctx, "mirror forward matches", mirror.getSnapshot(0), afterBatchSnap);

    const auto inv = mirror.applyDelta(savejson::stringify(goodBatch.inverseDelta, 0));
    expectTrue(ctx, "mirror inverse delta ok", inv.ok && inv.changed);
    expectEq(ctx, "mirror inverse restores before", mirror.getSnapshot(0), beforeBatchSnap);
}

void testWrappedEnvelopeAndCAbi(TestContext& ctx) {
    auto handle = makeNtStoryboardHandle();
    expectTrue(ctx, "handle created", handle != nullptr);
    const std::string initial = R"({"id":"sb1","name":"Board 1","document":{"shots":[{"type":"shot","id":"s1","index":0,"action":"A","status":"planned"}]}})";
    expectTrue(ctx, "init wrapped ok", nt_sb_init(handle.get(), initial.data(), initial.size()) == NT_DOC_OK);

    const std::string op = R"({"op":"setBoardMeta","name":"Board Renamed","brief":"New brief"})";
    const std::string seed = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    expectTrue(ctx, "applyOp wrapped ok",
               nt_sb_apply_op(handle.get(), op.data(), op.size(), seed.data(), seed.size(), 0) == NT_DOC_OK);
    const auto parsed = savejson::Ordered::parse(
        std::string_view(nt_sb_last_output_ptr(handle.get()), nt_sb_last_output_len(handle.get())));
    expectTrue(ctx, "wrapped envelope preserved",
               parsed["document"].contains("document") && parsed["document"]["name"] == "Board Renamed");

    // Compact ABI omits "document" while keeping delta/inverseDelta/revision (CPP-123)
    const std::string opCompact = R"({"op":"setBoardMeta","brief":"Compact brief"})";
    expectTrue(ctx, "applyOp compact ok",
               nt_sb_apply_op_compact(handle.get(), opCompact.data(), opCompact.size(), seed.data(), seed.size(), 1) == NT_DOC_OK);
    const auto compactParsed = savejson::Ordered::parse(
        std::string_view(nt_sb_last_output_ptr(handle.get()), nt_sb_last_output_len(handle.get())));
    expectTrue(ctx, "compact op omits document",
               compactParsed["ok"] == true && !compactParsed.contains("document") && compactParsed.contains("delta"));

    const std::string batchCompact = R"([{"op":"setBoardMeta","genre":"noir"}])";
    expectTrue(ctx, "applyBatch compact ok",
               nt_sb_apply_batch_compact(handle.get(), batchCompact.data(), batchCompact.size(), seed.data(), seed.size()) == NT_DOC_OK);
    const auto batchParsed = savejson::Ordered::parse(
        std::string_view(nt_sb_last_output_ptr(handle.get()), nt_sb_last_output_len(handle.get())));
    expectTrue(ctx, "compact batch omits document",
               batchParsed["ok"] == true && !batchParsed.contains("document") && batchParsed.contains("delta"));

    const std::string deltaStr = savejson::stringify(batchParsed["inverseDelta"], 0);
    expectTrue(ctx, "applyDelta compact ok",
               nt_sb_apply_delta_compact(handle.get(), deltaStr.data(), deltaStr.size()) == NT_DOC_OK);
    const auto deltaParsed = savejson::Ordered::parse(
        std::string_view(nt_sb_last_output_ptr(handle.get()), nt_sb_last_output_len(handle.get())));
    expectTrue(ctx, "compact delta omits document",
               deltaParsed["ok"] == true && !deltaParsed.contains("document") && deltaParsed.contains("inverseDelta"));

    // Dispose idempotency
    nt_sb_dispose(handle.get());
    nt_sb_dispose(handle.get());
    expectTrue(ctx, "is_disposed == 1", nt_sb_is_disposed(handle.get()) == 1);
    expectTrue(ctx, "post-dispose get_snapshot ERR_DISPOSED",
               nt_sb_get_snapshot(handle.get(), 0) == NT_DOC_ERR_DISPOSED);
}

void testLocaleIndependence(TestContext& ctx) {
    std::setlocale(LC_NUMERIC, "de_DE.UTF-8");
    StoryboardDocumentCore core;
    const std::string seed = "22222222222222222222222222222222";
    const auto r1 = core.applyOp(R"({"op":"addShot","shotId":"s1"})", seed, 0);
    expectTrue(ctx, "locale addShot ok", r1.ok);
    const auto r2 = core.applyOp(R"({"op":"patchShotField","shotId":"s1","field":"duration_seconds","value":2.75})", seed, 1);
    expectTrue(ctx, "locale duration ok", r2.ok);
    expectTrue(ctx, "decimal dot preserved", core.getSnapshot(0).find("2.75") != std::string::npos);
    std::setlocale(LC_NUMERIC, "C");
}

void testWrappedLifetimeRegressionsCpp1(TestContext& ctx) {
    StoryboardDocumentCore core;
    const std::string seed = "33333333333333333333333333333333";
    expectTrue(ctx, "cpp1 init",
               core.init(R"({"document":{"shots":[{"type":"shot","id":"s1","index":0,"action":"A","status":"planned"}]}})").ok);

    // Insert multiple envelope keys alongside inner keys so ordered_json reallocates
    const auto r1 = core.applyOp(
        R"({"op":"setBoardMeta","timelineId":"tl1","brief":"B1","name":"N1","genre":"drama","production_review_fingerprint":"fp1"})",
        seed, 0);
    expectTrue(ctx, "cpp1 setBoardMeta ok", r1.ok && r1.changed);
    expectEq(ctx, "cpp1 envelope timelineId", r1.document["timelineId"].get<std::string>(), "tl1");
    expectEq(ctx, "cpp1 envelope name", r1.document["name"].get<std::string>(), "N1");
    expectEq(ctx, "cpp1 inner brief", r1.document["document"]["brief"].get<std::string>(), "B1");
    expectEq(ctx, "cpp1 inner genre", r1.document["document"]["genre"].get<std::string>(), "drama");
    expectEq(ctx, "cpp1 screenplay fp",
             r1.document["document"]["screenplay"]["production_review_fingerprint"].get<std::string>(), "fp1");

    const auto r2 = core.applyOp(
        R"({"op":"setScreenplay","screenplay":{"type":"screenplay","id":"sp1","title":"Renamed Title","aspect_ratio":"4:5","shots":[{"type":"shot","id":"s1","index":0,"action":"Updated","status":"planned"}]}})",
        seed, 1);
    expectTrue(ctx, "cpp1 setScreenplay ok", r2.ok && r2.changed);
    expectEq(ctx, "cpp1 screenplay title propagated", r2.document["name"].get<std::string>(), "Renamed Title");
    expectEq(ctx, "cpp1 inner aspectRatio", r2.document["document"]["aspectRatio"].get<std::string>(), "4:5");

    // applyDelta inserting new envelope + inner keys together
    const auto r3 = core.applyDelta(
        R"({"kind":"storyboard","meta":{"set":{"projectId":"proj1","style":"Clean"},"unset":[]}})");
    expectTrue(ctx, "cpp1 applyDelta ok", r3.ok && r3.changed);
    expectEq(ctx, "cpp1 delta envelope projectId", r3.document["projectId"].get<std::string>(), "proj1");
    expectEq(ctx, "cpp1 delta inner style", r3.document["document"]["style"].get<std::string>(), "Clean");
}

void testIndexAndFloatBoundsCpp10And11(TestContext& ctx) {
    StoryboardDocumentCore core;
    const std::string seed = "44444444444444444444444444444444";
    expectTrue(ctx, "cpp10 init",
               core.init(R"({"shots":[{"type":"shot","id":"s1","index":1e20,"action":"A","status":"planned","clip":{"type":"video","asset_id":"v1","uri":"asset://v1"},"clip_versions":[{"type":"video","asset_id":"v1","uri":"asset://v1"}]}]})").ok);

    // CPP-11: addShot without sceneId must not invoke UB on 1e20 index
    const auto rAdd = core.applyOp(R"({"op":"addShot","shotId":"s2"})", seed, 0);
    expectTrue(ctx, "cpp11 addShot with 1e20 index ok", rAdd.ok && rAdd.changed);

    // CPP-10: 4294967296 (2^32) must never wrap to 0 on 32-bit WASM or native
    const auto badRem = core.applyOp(
        R"({"op":"removeShotVersion","shotId":"s1","mediaKind":"video","index":4294967296})", seed, 1);
    expectTrue(ctx, "cpp10 removeShotVersion 2^32 rejected", !badRem.ok);
    expectTrue(ctx, "cpp10 clip preserved", core.document()["shots"][0]["clip_versions"].size() == 1U);

    const auto badAcc = core.applyOp(
        R"({"op":"acceptShotClipVersion","shotId":"s1","versionIndex":4294967296})", seed, 2);
    expectTrue(ctx, "cpp10 acceptShotClipVersion 2^32 rejected", !badAcc.ok);

    const auto badBeatIdx = core.applyOp(
        R"({"op":"addBeat","beat":{"id":"b1","label":"L","line":"X"},"index":4294967296})", seed, 3);
    expectTrue(ctx, "cpp10 addBeat index 2^32 rejected", !badBeatIdx.ok);

    const auto badLegacyOrder = core.applyDelta(
        R"({"kind":"storyboard","shots":{"order":[{"at":4294967296,"id":"s1"}]}})");
    expectTrue(ctx, "cpp10 legacy order at 2^32 rejected", !badLegacyOrder.ok);
}

void testDeterministicMintCollisionCpp13(TestContext& ctx) {
    const std::string seed = "55555555555555555555555555555555";
    const std::string collidingShot = mintDeterministicId(seed, 0, 0);
    const std::string collidingScene = mintDeterministicId(seed, 1, 0);

    StoryboardDocumentCore core;
    expectTrue(ctx, "cpp13 init",
               core.init(R"({"screenplay":{"type":"screenplay","id":"sp1","title":"T","shots":[],"scenes":[{"type":"scene","id":")" +
                         collidingScene + R"(","slugline":"S"}]},"shots":[{"type":"shot","id":")" +
                         collidingShot + R"(","index":0,"action":"A","status":"planned","scene_id":")" +
                         collidingScene + R"("}]})").ok);

    const auto revBefore = core.revision();
    const auto dupShot = core.applyOp(R"({"op":"addShot"})", seed, 0);
    expectTrue(ctx, "cpp13 minted shot duplicate rejected", !dupShot.ok && dupShot.errorCode == "duplicate_id");
    expectTrue(ctx, "cpp13 rev unchanged after dup shot", core.revision() == revBefore);

    const auto dupBatch = core.applyBatch(
        R"([{"op":"setBoardMeta","brief":"Should rollback"},{"op":"createScene","slugline":"INT. DUP"}])",
        seed);
    expectTrue(ctx, "cpp13 batch dup scene rejected",
               !dupBatch.ok && dupBatch.errorCode == "duplicate_id" &&
               dupBatch.failedIndex.has_value() && *dupBatch.failedIndex == 1U);
    expectTrue(ctx, "cpp13 rev unchanged after batch failure", core.revision() == revBefore);
}

void testDeltaOrderAndDuplicateIdsCpp18And19(TestContext& ctx) {
    StoryboardDocumentCore core;
    expectTrue(ctx, "cpp18 init",
               core.init(R"({"shots":[{"type":"shot","id":"s1","index":0,"action":"A","status":"planned"},{"type":"shot","id":"s2","index":1,"action":"B","status":"planned"}]})").ok);
    const std::string snapBefore = core.getSnapshot(0);
    const auto revBefore = core.revision();

    // CPP-18: duplicate/missing permutation in orderIds must fail
    const auto badOrderIds = core.applyDelta(
        R"({"kind":"storyboard","shots":{"orderIds":["s2","s2"]}})");
    expectTrue(ctx, "cpp18 duplicate orderIds rejected", !badOrderIds.ok);
    expectEq(ctx, "cpp18 doc unchanged", core.getSnapshot(0), snapBefore);
    expectTrue(ctx, "cpp18 rev unchanged", core.revision() == revBefore);

    // CPP-18: partial legacy order displacing s1 with s2 must fail
    const auto badLegacyOrder = core.applyDelta(
        R"({"kind":"storyboard","shots":{"order":[{"at":0,"id":"s2"}]}})");
    expectTrue(ctx, "cpp18 bad legacy order rejected", !badLegacyOrder.ok);

    // CPP-19: setBeats, addBeat, setSceneClips reject duplicate/empty IDs
    const std::string seed = "66666666666666666666666666666666";
    expectTrue(ctx, "cpp19 setBeats dup rejected",
               !core.applyOp(R"({"op":"setBeats","beats":[{"id":"b1","label":"A","line":"1"},{"id":"b1","label":"B","line":"2"}]})", seed, 0).ok);
    expectTrue(ctx, "cpp19 setBeats empty rejected",
               !core.applyOp(R"({"op":"setBeats","beats":[{"id":"","label":"A","line":"1"}]})", seed, 1).ok);
    expectTrue(ctx, "cpp19 addBeat ok",
               core.applyOp(R"({"op":"addBeat","beat":{"id":"b1","label":"A","line":"1"}})", seed, 2).ok);
    const auto dupAddBeat = core.applyOp(
        R"({"op":"addBeat","beat":{"id":"b1","label":"B","line":"2"}})", seed, 3);
    expectTrue(ctx, "cpp19 addBeat dup rejected", !dupAddBeat.ok && dupAddBeat.errorCode == "duplicate_id");
    expectTrue(ctx, "cpp19 setSceneClips dup rejected",
               !core.applyOp(R"({"op":"setSceneClips","sceneClips":[{"id":"c1","shot_ids":["s1","s2"]},{"id":"c1","shot_ids":["s1","s2"]}]})", seed, 4).ok);
}

void testShotPatchValidationCpp20(TestContext& ctx) {
    StoryboardDocumentCore core;
    const std::string seed = "77777777777777777777777777777777";
    expectTrue(ctx, "cpp20 init",
               core.init(R"({"shots":[{"type":"shot","id":"s1","index":0,"action":"A","status":"planned"}]})").ok);

    expectTrue(ctx, "cpp20 updateShot invalid patch rejected",
               !core.applyOp(R"({"op":"updateShot","shotId":"s1","patch":{"action":null,"index":"zero","status":42}})", seed, 0).ok);
    expectTrue(ctx, "cpp20 updateShot unknown field rejected",
               !core.applyOp(R"({"op":"updateShot","shotId":"s1","patch":{"bogus":123}})", seed, 1).ok);
    expectTrue(ctx, "cpp20 applyShotDraft null type rejected",
               !core.applyOp(R"({"op":"applyShotDraft","shotId":"s1","patch":{"type":null}})", seed, 2).ok);
    expectTrue(ctx, "cpp20 applyShotDraft null index rejected",
               !core.applyOp(R"({"op":"applyShotDraft","shotId":"s1","patch":{"index":null}})", seed, 3).ok);
    expectTrue(ctx, "cpp20 applyShotDraft null status rejected",
               !core.applyOp(R"({"op":"applyShotDraft","shotId":"s1","patch":{"status":null}})", seed, 4).ok);
    expectTrue(ctx, "cpp20 applyShotDraft valid patch ok",
               core.applyOp(R"({"op":"applyShotDraft","shotId":"s1","patch":{"action":"Updated","motion":"pan"}})", seed, 5).ok);
}

void testCoverageReconciliationCpp21(TestContext& ctx) {
    StoryboardDocumentCore core;
    const std::string seed = "88888888888888888888888888888888";
    // Start with a legacy shot whose selected clip has NO covers array while s2 has covered_by pointing to s1
    expectTrue(ctx, "cpp21 init legacy",
               core.init(R"({"shots":[
                 {"type":"shot","id":"s1","index":0,"action":"A","status":"rendered",
                  "clip":{"type":"video","asset_id":"v_legacy","uri":"asset://v_legacy"},
                  "clip_versions":[
                    {"type":"video","asset_id":"v_legacy","uri":"asset://v_legacy"},
                    {"type":"video","asset_id":"v_solo","uri":"asset://v_solo"}
                  ]},
                 {"type":"shot","id":"s2","index":1,"action":"B","status":"rendered",
                  "covered_by":{"shot_id":"s1","start_seconds":4,"end_seconds":8}}
               ]})").ok);

    // Switch to v_solo: legacy coverage MUST be saved onto v_legacy AND s2 cleared
    const auto sw1 = core.applyOp(
        R"({"op":"acceptShotClipVersion","shotId":"s1","versionIndex":1})", seed, 0);
    expectTrue(ctx, "cpp21 switch to solo ok", sw1.ok && sw1.changed);
    expectTrue(ctx, "cpp21 follower cleared on solo", sw1.document["shots"][1]["covered_by"].is_null());
    expectEq(ctx, "cpp21 follower status reset", sw1.document["shots"][1]["status"].get<std::string>(), "planned");
    expectTrue(ctx, "cpp21 legacy covers preserved on v0",
               sw1.document["shots"][0]["clip_versions"][0].contains("covers") &&
               sw1.document["shots"][0]["clip_versions"][0]["covers"].size() == 2U);

    // Switch back to v_legacy: follower coverage MUST be restored
    const auto sw2 = core.applyOp(
        R"({"op":"acceptShotClipVersion","shotId":"s1","versionIndex":0})", seed, 1);
    expectTrue(ctx, "cpp21 switch back to legacy ok", sw2.ok && sw2.changed);
    expectEq(ctx, "cpp21 follower restored", sw2.document["shots"][1]["covered_by"]["shot_id"].get<std::string>(), "s1");
    expectEq(ctx, "cpp21 follower status rendered again", sw2.document["shots"][1]["status"].get<std::string>(), "rendered");

    // Remove selected version (v_legacy): follower cleared again
    const auto rem = core.applyOp(
        R"({"op":"removeShotVersion","shotId":"s1","mediaKind":"video","index":0})", seed, 2);
    expectTrue(ctx, "cpp21 remove selected version ok", rem.ok && rem.changed);
    expectTrue(ctx, "cpp21 follower cleared after remove", rem.document["shots"][1]["covered_by"].is_null());
    expectEq(ctx, "cpp21 follower status reset after remove", rem.document["shots"][1]["status"].get<std::string>(), "planned");
}

void testPrefixResolutionBeatSyncAndFailureClearCpp101To103(TestContext& ctx) {
    const std::string seed = "99999999999999999999999999999999";
    const std::string sceneFull = "aaaaaaaaaaaaaaaa0000000000000001";
    const std::string entityFull = "bbbbbbbbbbbbbbbb0000000000000001";
    const std::string clipFull = "cccccccccccccccc0000000000000001";
    const std::string ambPrefix = "dddddddddddd";
    const std::string ambScene1 = ambPrefix + "00000000000000000001";
    const std::string ambScene2 = ambPrefix + "00000000000000000002";

    StoryboardDocumentCore core;
    expectTrue(ctx, "cpp101 init",
               core.init(R"({
                 "screenplay":{"type":"screenplay","id":"sp1","title":"T","shots":[],"scenes":[
                   {"type":"scene","id":")" + sceneFull + R"(","slugline":"S1"},
                   {"type":"scene","id":")" + ambScene1 + R"(","slugline":"A1"},
                   {"type":"scene","id":")" + ambScene2 + R"(","slugline":"A2"}
                 ]},
                 "shots":[
                   {"type":"shot","id":"s1","index":0,"action":"action","status":"failed","failure_reason":"boom","scene_id":")" + ambScene1 + R"("},
                   {"type":"shot","id":"s2","index":1,"action":"B","status":"planned","scene_id":")" + sceneFull + R"("},
                   {"type":"shot","id":"s_amb","index":2,"action":"C","status":"planned","scene_id":")" + ambScene2 + R"("}
                 ],
                 "beats":[{"id":"b1","label":"L","line":"old","shot_id":"s1"}],
                 "entityIds":[")" + entityFull + R"("],
                 "scene_clips":[{"id":")" + clipFull + R"(","shot_ids":["s1","s2"]}]
               })").ok);

    auto findShot = [](const savejson::Ordered& doc, const std::string& id) -> const savejson::Ordered* {
        for (const auto& s : doc["shots"]) {
            if (s.contains("id") && s["id"] == id) {
                return &s;
            }
        }
        return nullptr;
    };

    // CPP-101: canonical resolution and ambiguity rejection
    const auto rAdd = core.applyOp(
        R"({"op":"addShot","shotId":"s3","sceneId":")" + sceneFull.substr(0, 12) + R"("})", seed, 0);
    expectTrue(ctx, "cpp101 addShot resolves scene prefix",
               rAdd.ok && findShot(rAdd.document, "s3") != nullptr &&
               (*findShot(rAdd.document, "s3"))["scene_id"] == sceneFull);

    const auto rAmbAdd = core.applyOp(
        R"({"op":"addShot","shotId":"s4","sceneId":")" + ambPrefix + R"("})", seed, 1);
    expectTrue(ctx, "cpp101 addShot rejects ambiguous scene prefix",
               !rAmbAdd.ok && rAmbAdd.errorCode == "ambiguous_id");

    const auto rMove = core.applyOp(
        R"({"op":"moveShot","shotId":"s1","sceneId":")" + sceneFull.substr(0, 12) + R"(","position":0})", seed, 2);
    expectTrue(ctx, "cpp101 moveShot resolves scene prefix",
               rMove.ok && findShot(rMove.document, "s1") != nullptr &&
               (*findShot(rMove.document, "s1"))["scene_id"] == sceneFull);

    const auto rToggle = core.applyOp(
        R"({"op":"toggleShotEntity","shotId":"s1","entityId":")" + entityFull.substr(0, 12) + R"(","currentIds":[]})", seed, 3);
    expectTrue(ctx, "cpp101 toggleShotEntity resolves entity prefix",
               rToggle.ok && findShot(rToggle.document, "s1") != nullptr &&
               (*findShot(rToggle.document, "s1"))["entity_ids"].size() == 1U &&
               (*findShot(rToggle.document, "s1"))["entity_ids"][0] == entityFull);

    const auto rToggleOff = core.applyOp(
        R"({"op":"toggleShotEntity","shotId":"s1","entityId":")" + entityFull.substr(0, 12) + R"("})", seed, 4);
    expectTrue(ctx, "cpp101 toggleShotEntity off resolves entity prefix",
               rToggleOff.ok && findShot(rToggleOff.document, "s1") != nullptr &&
               (*findShot(rToggleOff.document, "s1"))["entity_ids"].empty());

    const auto rRemClip = core.applyOp(
        R"({"op":"removeSceneClip","sceneClipId":")" + clipFull.substr(0, 12) + R"("})", seed, 5);
    expectTrue(ctx, "cpp101 removeSceneClip resolves prefix",
               rRemClip.ok && rRemClip.document["scene_clips"].empty());

    // CPP-102: patchShotField with same shot action still reports changed when linked beat changes
    const auto rBeatSync = core.applyOp(
        R"({"op":"patchShotField","shotId":"s1","field":"action","value":"action"})", seed, 6);
    expectTrue(ctx, "cpp102 beat-only change reported",
               rBeatSync.ok && rBeatSync.changed && rBeatSync.document["beats"][0]["line"] == "action");

    // CPP-103: assignShotMedia clears failure_reason when moving off failed status
    const auto rMedia = core.applyOp(
        R"({"op":"assignShotMedia","shotId":"s1","mediaKind":"video","assetId":"vid_ok"})", seed, 7);
    expectTrue(ctx, "cpp103 media assignment ok", rMedia.ok && rMedia.changed);
    const auto* s1AfterMedia = findShot(rMedia.document, "s1");
    expectTrue(ctx, "cpp103 s1 present", s1AfterMedia != nullptr);
    expectEq(ctx, "cpp103 status rendered", (*s1AfterMedia)["status"].get<std::string>(), "rendered");
    expectTrue(ctx, "cpp103 failure_reason cleared", !s1AfterMedia->contains("failure_reason"));

    // CPP-7/CPP-88: embedded raw NUL rejected by strict JSON parsing
    std::string nulOp = R"({"op":"setBoardMeta","brief":"x"})";
    nulOp.push_back('\0');
    nulOp += "bad";
    const auto rNul = core.applyOp(nulOp, seed, 8);
    expectTrue(ctx, "cpp88 embedded NUL rejected", !rNul.ok && rNul.errorCode == "invalid_json");
}

void testCarbonCrit6_7_11(TestContext& ctx) {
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
        StoryboardDocumentCore core;
        expectTrue(ctx, "crit6 sb init wrapped ok",
                   core.init(R"({"id":"sb1","name":"SB","document":{"shots":[{"id":"s1","scene_id":"sc1","index":0,"action":"a"}],"screenplay":{"scenes":[{"id":"sc1"}]},"brief":"","style":"","entityIds":[],"aspectRatio":"16:9","genre":""}})").ok);
        const std::int64_t revBefore = core.revision();
        const std::string snapBefore = core.getSnapshot(0);

        // Op JSON depth is 127 (<=128); document.shots[0].extra adds 4 levels => 129 (>128).
        const std::string deepOp =
            R"({"op":"upsertShot","shot":{"id":"s1","scene_id":"sc1","index":0,"action":"a","extra":)" + makeNested(125) + "}}";
        const auto opRes = core.applyOp(deepOp, seed, 0);
        expectTrue(ctx, "crit6 sb applyOp rejects >128 depth",
                   !opRes.ok && opRes.errorMessage.find("depth") != std::string::npos);
        expectTrue(ctx, "crit6 sb applyOp rev unchanged", core.revision() == revBefore);
        expectEq(ctx, "crit6 sb applyOp snap unchanged", core.getSnapshot(0), snapBefore);

        const std::string deepBatch = "[" + deepOp + "]";
        const auto batchRes = core.applyBatch(deepBatch, seed);
        expectTrue(ctx, "crit6 sb applyBatch rejects >128 depth",
                   !batchRes.ok && batchRes.errorMessage.find("depth") != std::string::npos);
        expectTrue(ctx, "crit6 sb applyBatch rev unchanged", core.revision() == revBefore);
        expectEq(ctx, "crit6 sb applyBatch snap unchanged", core.getSnapshot(0), snapBefore);

        // Wrapped document.shots[0].extra has depth 1(doc)+1(document)+1(shots)+1(shot)+124 = 128; delta shots.upserted[0].extra has depth 1(delta)+1(shots)+1(upserted)+1(shot)+124 = 128.
        // Exceeding 128 in delta is also rejected cleanly without mutation.
        const std::string deepDelta =
            R"({"kind":"storyboard","shots":{"upserted":[{"id":"s1","scene_id":"sc1","index":0,"action":"a","extra":)" + makeNested(125) + "}]}}";
        const auto deltaRes = core.applyDelta(deepDelta);
        expectTrue(ctx, "crit6 sb applyDelta rejects >128 depth",
                   !deltaRes.ok && deltaRes.errorMessage.find("depth") != std::string::npos);
        expectTrue(ctx, "crit6 sb applyDelta rev unchanged", core.revision() == revBefore);
        expectEq(ctx, "crit6 sb applyDelta snap unchanged", core.getSnapshot(0), snapBefore);
    }

    // CARBON-CRIT-7: execApplyTextEdit and execSetScreenplay validate inner document before mutating
    {
        StoryboardDocumentCore core;
        expectTrue(ctx, "crit7 sb init wrapped ok",
                   core.init(R"({"id":"sb1","name":"OriginalName","document":{"shots":[{"id":"s1","scene_id":"sc1","index":0,"action":"a"}],"screenplay":{"scenes":[{"id":"sc1"}]},"brief":"","style":"","entityIds":[],"aspectRatio":"16:9","genre":""}})").ok);
        const std::int64_t revBefore = core.revision();
        const std::string snapBefore = core.getSnapshot(0);

        const auto badTextEdit = core.applyOp(
            R"({"op":"applyTextEdit","screenplay":null,"shots":[{"id":"dup","action":"a"},{"id":"dup","action":"b"}],"brief":"","style":"","entityIds":[],"aspectRatio":"16:9","genre":""})",
            seed, 0);
        expectTrue(ctx, "crit7 applyTextEdit rejects duplicate shot ids", !badTextEdit.ok);
        expectTrue(ctx, "crit7 applyTextEdit rev unchanged", core.revision() == revBefore);
        expectEq(ctx, "crit7 applyTextEdit snap unchanged", core.getSnapshot(0), snapBefore);

        const auto badLookPresets = core.applyOp(
            R"({"op":"applyTextEdit","screenplay":null,"shots":[{"id":"s1","action":"a"}],"brief":"","style":"","entityIds":[],"aspectRatio":"16:9","genre":"","look_preset_ids":"nope"})",
            seed, 1);
        expectTrue(ctx, "crit7 applyTextEdit rejects invalid look_preset_ids", !badLookPresets.ok);
        expectEq(ctx, "crit7 applyTextEdit look_preset_ids snap unchanged", core.getSnapshot(0), snapBefore);

        const auto badScreenplay = core.applyOp(
            R"({"op":"setScreenplay","screenplay":{"title":"ShouldNotPersist","shots":[{"id":"dup","action":"a"},{"id":"dup","action":"b"}]}})",
            seed, 2);
        expectTrue(ctx, "crit7 setScreenplay rejects duplicate shot ids", !badScreenplay.ok);
        expectTrue(ctx, "crit7 setScreenplay rev unchanged", core.revision() == revBefore);
        expectEq(ctx, "crit7 setScreenplay snap unchanged", core.getSnapshot(0), snapBefore);
    }

    // CARBON-CRIT-11: removeShots, reorderShots, reprojectScriptShots fail atomically with ambiguous_id
    {
        const std::string validFull = "111111111111aaaaaaaaaaaaaaaaaaaa";
        const std::string validPref = validFull.substr(0, 12);
        const std::string amb1 = "abcdef01234500000000000000000001";
        const std::string amb2 = "abcdef01234500000000000000000002";
        const std::string ambPref = "abcdef012345";

        StoryboardDocumentCore core;
        const std::string initDoc =
            R"({"shots":[)"
            R"({"id":")" + validFull + R"(","scene_id":"sc1","index":0,"action":"keep"},)"
            R"({"id":")" + amb1 + R"(","scene_id":"sc1","index":1,"action":"a1"},)"
            R"({"id":")" + amb2 + R"(","scene_id":"sc1","index":2,"action":"a2"})"
            R"(],"screenplay":{"scenes":[{"id":"sc1"}]},"brief":"","style":"","entityIds":[],"aspectRatio":"16:9","genre":""})";
        expectTrue(ctx, "crit11 sb init ok", core.init(initDoc).ok);
        const std::int64_t revBefore = core.revision();
        const std::string snapBefore = core.getSnapshot(0);

        const auto remRes = core.applyOp(
            R"({"op":"removeShots","shotIds":[")" + validPref + R"(",")" + ambPref + R"("]})",
            seed, 0);
        expectTrue(ctx, "crit11 removeShots rejects ambiguous atomically", !remRes.ok && remRes.errorCode == "ambiguous_id");
        expectTrue(ctx, "crit11 removeShots rev unchanged", core.revision() == revBefore);
        expectEq(ctx, "crit11 removeShots snap unchanged", core.getSnapshot(0), snapBefore);

        const auto reordRes = core.applyOp(
            R"({"op":"reorderShots","orderedIds":[")" + ambPref + R"(",")" + validPref + R"("]})",
            seed, 1);
        expectTrue(ctx, "crit11 reorderShots rejects ambiguous atomically", !reordRes.ok && reordRes.errorCode == "ambiguous_id");
        expectTrue(ctx, "crit11 reorderShots rev unchanged", core.revision() == revBefore);
        expectEq(ctx, "crit11 reorderShots snap unchanged", core.getSnapshot(0), snapBefore);

        const auto reprojRes = core.applyOp(
            R"({"op":"reprojectScriptShots","shotPatches":[{"shotId":")" + validPref + R"(","dialogue":"changed"},{"shotId":")" + ambPref + R"(","dialogue":"bad"}]})",
            seed, 2);
        expectTrue(ctx, "crit11 reprojectScriptShots rejects ambiguous atomically", !reprojRes.ok && reprojRes.errorCode == "ambiguous_id");
        expectTrue(ctx, "crit11 reprojectScriptShots rev unchanged", core.revision() == revBefore);
        expectEq(ctx, "crit11 reprojectScriptShots snap unchanged", core.getSnapshot(0), snapBefore);

        const auto singleAmb = core.applyOp(
            R"({"op":"removeShot","shotId":")" + ambPref + R"("})",
            seed, 3);
        expectTrue(ctx, "crit11 removeShot returns ambiguous_id", !singleAmb.ok && singleAmb.errorCode == "ambiguous_id");
    }
}

void testLegacyCameraCompatibility(TestContext& ctx) {
    const std::string legacyBoard = R"({
        "id": "sb-legacy",
        "name": "Sommernacht am See",
        "document": {
            "brief": "",
            "style": "",
            "aspectRatio": "16:9",
            "shots": [
                {"id": "s1", "action": "Lake at dusk.", "camera": "  Extreme wide, low at the waterline  "},
                {"id": "s2", "action": "Dock.", "camera": "   \t\n  "},
                {"id": "s3", "action": "Reeds.", "camera": null},
                {"id": "s4", "action": "Pier."},
                {"id": "s5", "action": "Lantern.", "camera": {}},
                {"id": "s6", "action": "Boat.", "camera": {"framing": "medium", "custom_rig": "crane"}}
            ]
        }
    })";

    StoryboardDocumentCore core;
    const auto initRes = core.init(legacyBoard);
    expectTrue(ctx, "legacy camera init ok", initRes.ok);
    expectTrue(ctx, "legacy camera init revision 0", initRes.revision == 0);
    const auto& shots = initRes.document["document"]["shots"];
    expectTrue(ctx, "s1 legacy string -> movement",
        shots[0]["camera"].is_object() &&
        shots[0]["camera"]["movement"] == "Extreme wide, low at the waterline");
    expectTrue(ctx, "s2 whitespace string -> omitted", !shots[1].contains("camera"));
    expectTrue(ctx, "s3 null camera preserved", shots[2].contains("camera") && shots[2]["camera"].is_null());
    expectTrue(ctx, "s4 missing camera stays missing", !shots[3].contains("camera"));
    expectTrue(ctx, "s5 empty object preserved", shots[4]["camera"].is_object() && shots[4]["camera"].empty());
    expectTrue(ctx, "s6 unknown camera extension preserved",
        shots[5]["camera"].is_object() &&
        shots[5]["camera"]["framing"] == "medium" &&
        shots[5]["camera"]["custom_rig"] == "crane");

    // Unrelated edit succeeds and delta touches only the edited shot.
    const auto unrelated = core.applyOp(
        R"({"op":"patchShotField","shotId":"s4","field":"action","value":"Pier at night."})",
        "seed-leg", 0);
    expectTrue(ctx, "unrelated edit ok", unrelated.ok && unrelated.changed);
    expectTrue(ctx, "unrelated delta does not touch s1",
        unrelated.delta["shots"]["fields"].size() == 1U &&
        unrelated.delta["shots"]["fields"][0]["id"] == "s4");

    // Explicit camera sub-field edit preserves normalized legacy movement.
    const auto camEdit = core.applyOp(
        R"({"op":"patchShotField","shotId":"s1","field":"camera.lens","value":"35mm"})",
        "seed-leg", 1);
    expectTrue(ctx, "camera.lens edit ok", camEdit.ok && camEdit.changed);
    const auto& s1Cam = camEdit.document["document"]["shots"][0]["camera"];
    expectTrue(ctx, "camera.lens preserves legacy movement",
        s1Cam.is_object() &&
        s1Cam["movement"] == "Extreme wide, low at the waterline" &&
        s1Cam["lens"] == "35mm");

    // Non-string/non-object/non-null camera values fail with shot ID and field name.
    for (const std::string& badCam : {std::string("42"), std::string("true"), std::string(R"(["wide"])")}) {
        StoryboardDocumentCore badCore;
        const std::string badJson =
            R"({"shots":[{"id":"shot-bad","action":"A.","camera":)" + badCam + R"(}]})";
        const auto badRes = badCore.init(badJson);
        expectTrue(ctx, "invalid camera rejected: " + badCam, !badRes.ok);
        expectTrue(ctx, "invalid camera error cites shot id and camera: " + badRes.errorMessage,
            badRes.errorMessage.find("shot-bad") != std::string::npos &&
            badRes.errorMessage.find("camera") != std::string::npos);
    }

    // replaceStoryboard and applyShotDraft also normalize legacy string camera.
    const auto draftRes = core.applyOp(
        R"({"op":"applyShotDraft","shotId":"s4","patch":{"camera":"Slow push in"}})",
        "seed-leg", 2);
    expectTrue(ctx, "applyShotDraft legacy string normalized",
        draftRes.ok && draftRes.document["document"]["shots"][3]["camera"]["movement"] == "Slow push in");

    // F10: Malformed known structured camera subfields rejected on init, updateShot, and applyShotDraft
    //      with shot id and field path, while unknown extension fields remain preserved.
    for (const auto& [badCamObj, expectedField] : std::vector<std::pair<std::string, std::string>>{
             {R"({"lens":42})", "camera.lens"},
             {R"({"movement":false})", "camera.movement"},
             {R"({"framing":123})", "camera.framing"},
             {R"({"angle":null})", "camera.angle"},
             {R"({"equipment":["tripod"]})", "camera.equipment"},
             {R"({"preset_ids":"push-in"})", "camera.preset_ids"},
             {R"({"preset_ids":["a","b","c","d"]})", "camera.preset_ids"},
             {R"({"preset_ids":["a",99]})", "camera.preset_ids[1]"},
         }) {
        StoryboardDocumentCore badCore;
        const std::string badJson =
            R"({"shots":[{"id":"shot-bad-sub","action":"A.","camera":)" + badCamObj + R"(}]})";
        const auto badRes = badCore.init(badJson);
        expectTrue(ctx, "init rejects malformed structured camera: " + badCamObj, !badRes.ok);
        expectTrue(ctx, "init error cites shot id and field path: " + badRes.errorMessage,
            badRes.errorMessage.find("shot-bad-sub") != std::string::npos &&
            badRes.errorMessage.find(expectedField) != std::string::npos);

        const auto badDraft = core.applyOp(
            R"({"op":"applyShotDraft","shotId":"s4","patch":{"camera":)" + badCamObj + R"(}})",
            "seed-leg", 3);
        expectTrue(ctx, "applyShotDraft rejects malformed structured camera: " + badCamObj, !badDraft.ok);
        expectTrue(ctx, "applyShotDraft error cites shot id and field path: " + badDraft.errorMessage,
            badDraft.errorMessage.find("s4") != std::string::npos &&
            badDraft.errorMessage.find(expectedField) != std::string::npos);
    }

    // Unknown extension keys on a valid structured camera are preserved.
    const auto validExtDraft = core.applyOp(
        R"({"op":"applyShotDraft","shotId":"s4","patch":{"camera":{"lens":"50mm","preset_ids":["push-in"],"custom_rig":"technocrane"}}})",
        "seed-leg", 4);
    expectTrue(ctx, "valid structured camera with extension preserved",
        validExtDraft.ok &&
        validExtDraft.document["document"]["shots"][3]["camera"]["lens"] == "50mm" &&
        validExtDraft.document["document"]["shots"][3]["camera"]["custom_rig"] == "technocrane");

    // P0.3: getSnapshot preserves exact 64-bit integers beyond 2^53.
    StoryboardDocumentCore exactCore;
    const std::string exactDoc =
        R"({"shots":[{"id":"s1","action":"A.","ext_i64":9007199254740993,"ext_max":9223372036854775807,"ext_min":-9223372036854775808,"ext_u64":18446744073709551615}]})";
    expectTrue(ctx, "exact int64 storyboard init ok", exactCore.init(exactDoc).ok);
    const std::string exactSnap = exactCore.getSnapshot(0);
    expectTrue(ctx, "storyboard snapshot preserves 2^53+1", exactSnap.find("9007199254740993") != std::string::npos);
    expectTrue(ctx, "storyboard snapshot preserves INT64_MAX", exactSnap.find("9223372036854775807") != std::string::npos);
    expectTrue(ctx, "storyboard snapshot preserves INT64_MIN", exactSnap.find("-9223372036854775808") != std::string::npos);
    expectTrue(ctx, "storyboard snapshot preserves UINT64_MAX", exactSnap.find("18446744073709551615") != std::string::npos);
}

} // namespace

int main() {
    TestContext ctx;
    testAllStoryboardOpsAndDeltaRoundTrip(ctx);
    testWrappedEnvelopeAndCAbi(ctx);
    testLocaleIndependence(ctx);
    testWrappedLifetimeRegressionsCpp1(ctx);
    testIndexAndFloatBoundsCpp10And11(ctx);
    testDeterministicMintCollisionCpp13(ctx);
    testDeltaOrderAndDuplicateIdsCpp18And19(ctx);
    testShotPatchValidationCpp20(ctx);
    testCoverageReconciliationCpp21(ctx);
    testPrefixResolutionBeatSyncAndFailureClearCpp101To103(ctx);
    testCarbonCrit6_7_11(ctx);
    testLegacyCameraCompatibility(ctx);

    if (ctx.failures > 0) {
        std::cerr << "tst_storyboard_core FAILED with " << ctx.failures << " failure(s)\n";
        return 1;
    }
    std::cout << "tst_storyboard_core PASSED\n";
    return 0;
}
