#include "common/id_seed.h"
#include "common/patch_engine.h"
#include "common/save_json.h"
#include "extras/extras_c_abi.h"
#include "extras/extras_core.h"

#include <clocale>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

namespace {

using nodetool::document_cores::mintDeterministicId;
using nodetool::document_cores::sha256Hex;
using nodetool::document_cores::extras::ExtraDocumentCore;
using nodetool::document_cores::extras::ExtraDocumentKind;
using nodetool::document_cores::extras::ExtraOpOutcome;
using nodetool::document_cores::extras::UniqueNtExtraHandle;
using nodetool::document_cores::extras::makeNtExtraHandle;
namespace patch = nodetool::document_cores::patch;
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

void testPatchEngineJsonAndUnifiedDiff(TestContext& ctx) {
    // RFC 6902 add/replace/remove/move/copy/test + JSON Pointer ~0/~1 escaping + inverse round-trip.
    const auto before = savejson::Ordered::parse(
        R"({"a/b":1,"c~d":[10,20,30],"meta":{"name":"orig"}})");
    const auto patchOps = savejson::Ordered::parse(
        R"([
            {"op":"test","path":"/a~1b","value":1},
            {"op":"replace","path":"/a~1b","value":2.5},
            {"op":"add","path":"/c~0d/-","value":40},
            {"op":"copy","from":"/meta/name","path":"/meta/backup"},
            {"op":"move","from":"/c~0d/0","path":"/moved"},
            {"op":"remove","path":"/meta/name"}
        ])");
    const auto applied = patch::applyJsonPatch(before, patchOps);
    ctx.expectTrue("jsonPatch apply ok", applied.ok && applied.changed);
    ctx.expectEq("jsonPatch moved", std::to_string(applied.document["moved"].get<int>()), "10");
    ctx.expectEq("jsonPatch backup", applied.document["meta"]["backup"].get<std::string>(), "orig");
    ctx.expectTrue("jsonPatch name removed", !applied.document["meta"].contains("name"));

    // Undo via inversePatch restores exact equality with `before`.
    const auto undone = patch::applyJsonPatch(applied.document, applied.inversePatch);
    ctx.expectTrue("jsonPatch inverse ok", undone.ok);
    ctx.expectTrue("jsonPatch inverse restores before", undone.document == before);

    // computeJsonPatch round-trip.
    const auto computed = patch::computeJsonPatch(before, applied.document);
    const auto replayed = patch::applyJsonPatch(before, computed);
    ctx.expectTrue("computeJsonPatch replay ok", replayed.ok && replayed.document == applied.document);

    // Failed test rolls back and reports failedIndex.
    const auto badPatch = savejson::Ordered::parse(
        R"([{"op":"replace","path":"/a~1b","value":99},{"op":"test","path":"/a~1b","value":1}])");
    const auto failed = patch::applyJsonPatch(before, badPatch);
    ctx.expectTrue("bad test fails", !failed.ok && failed.failedIndex == 1U);

    // Self-descendant move fails cleanly.
    const auto selfMove = savejson::Ordered::parse(
        R"([{"op":"move","from":"/meta","path":"/meta/child"}])");
    const auto selfMoveRes = patch::applyJsonPatch(before, selfMove);
    ctx.expectTrue("self-descendant move rejected", !selfMoveRes.ok && selfMoveRes.failedIndex == 0U);

    // Unified diff across trailing-newline flips, empty docs, and UTF-8 emoji.
    const std::vector<std::pair<std::string, std::string>> textPairs = {
        {"", "hello"},
        {"", "hello\n"},
        {"hello", ""},
        {"hello\n", ""},
        {"a\nb", "a\nb\n"},
        {"a\nb\n", "a\nb"},
        {"a\nb", "a"},
        {"a\nb\nc\nd\ne\nf", "a\nB\nc\nd\ne\nF"},
        {"line1\n🚀 emoji\nline3\n", "line1\n✨ updated\nline3\n"},
    };
    for (std::size_t i = 0; i < textPairs.size(); ++i) {
        const auto& [src, dst] = textPairs[i];
        const std::string diff = patch::computeUnifiedDiff(src, dst);
        const auto fwd = patch::applyUnifiedDiff(src, diff);
        ctx.expectTrue("unifiedDiff fwd ok #" + std::to_string(i), fwd.ok);
        ctx.expectEq("unifiedDiff fwd text #" + std::to_string(i), fwd.text, dst);
        const auto inv = patch::invertUnifiedDiff(diff);
        ctx.expectTrue("unifiedDiff invert ok #" + std::to_string(i), inv.has_value());
        const auto back = patch::applyUnifiedDiff(dst, *inv);
        ctx.expectTrue("unifiedDiff back ok #" + std::to_string(i), back.ok);
        ctx.expectEq("unifiedDiff back text #" + std::to_string(i), back.text, src);
    }
}

void testSketchCore(TestContext& ctx) {
    ExtraDocumentCore core(ExtraDocumentKind::ImageDocument);
    const std::string seed = "0123456789abcdef0123456789abcdef";
    const std::string validBlob = "ntlayer:" + sha256Hex("pixel-bytes-v1");

    // 1. Reject inline data: base64 in addLayer and init.
    const auto badAdd = core.applyOp(
        R"({"op":"addLayer","layer":{"name":"Bad","type":"raster","data":"data:image/png;base64,iVBORw0KGgo="}})",
        seed, 0);
    ctx.expectTrue("sketch rejects inline base64 addLayer", !badAdd.ok);
    ctx.expectEq("sketch rejects code", badAdd.errorCode, "inline_base64_rejected");

    const auto badInit = core.init(
        R"({"sketch":{"version":3,"canvas":{"width":64,"height":64},"layers":[{"id":"l1","name":"L1","type":"raster","data":"DATA:image/png;base64,AAA"}],"activeLayerId":"l1","maskLayerId":null},"layerBindings":[]})");
    ctx.expectTrue("sketch rejects inline base64 init", !badInit.ok);
    ctx.expectEq("sketch init error code", badInit.errorCode, "inline_base64_rejected");

    // 2. Default sketch handle retains wrapped_ == true (CPP-37).
    const auto r1 = core.applyOp(
        R"({"op":"addLayer","layer":{"name":"Background","type":"raster","blobRef":")" + validBlob + R"("}})",
        seed, 0);
    ctx.expectTrue("sketch addLayer ok", r1.ok && r1.changed);
    ctx.expectTrue("sketch default remains wrapped", r1.document.contains("sketch") && !r1.document.contains("layers"));
    const std::string layer1 = r1.idMap["layer"].get<std::string>();
    ctx.expectEq("sketch minted layer1", layer1, mintDeterministicId(seed, 0, 0));

    // 3. Reject inline base64 in setLayerBlobRef and invalid blobRef format.
    const auto badBlob = core.applyOp(
        R"({"op":"setLayerBlobRef","layerId":")" + layer1 + R"(","blobRef":"data:image/png;base64,AAA"})",
        seed, 1);
    ctx.expectTrue("setLayerBlobRef rejects base64", !badBlob.ok);
    ctx.expectEq("setLayerBlobRef base64 code", badBlob.errorCode, "inline_base64_rejected");

    const auto badRefFmt = core.applyOp(
        R"({"op":"setLayerBlobRef","layerId":")" + layer1 + R"(","blobRef":"ntlayer:not-hex"})",
        seed, 1);
    ctx.expectTrue("setLayerBlobRef rejects malformed ref", !badRefFmt.ok);
    ctx.expectEq("setLayerBlobRef malformed code", badRefFmt.errorCode, "invalid_blob_ref");

    // 4. Reject inline data: in setSketchSetup and bad field type in updateLayer (CPP-105).
    const auto badSetup = core.applyOp(
        R"({"op":"setSketchSetup","setup":{"ref":"data:image/png;base64,AAA"}})",
        seed, 1);
    ctx.expectTrue("setSketchSetup rejects inline data URL", !badSetup.ok);
    ctx.expectEq("setSketchSetup code", badSetup.errorCode, "inline_base64_rejected");

    const auto badVisPatch = core.applyOp(
        R"({"op":"updateLayer","layerId":")" + layer1 + R"(","patch":{"visible":"false"}})",
        seed, 1);
    ctx.expectTrue("updateLayer rejects string visible", !badVisPatch.ok);
    ctx.expectEq("updateLayer visible code", badVisPatch.errorCode, "invalid_argument");

    // 5. 12-char hex prefix works for setLayerOpacity, setLayerVisibility, setLayerTransform.
    const std::string beforeSnap = core.getSnapshot(0);
    const auto batchRes = core.applyBatch(
        R"([
            {"op":"setLayerOpacity","layerId":")" + layer1.substr(0, 12) + R"(","opacity":0.5},
            {"op":"setLayerBlendMode","layerId":")" + layer1 + R"(","blendMode":"multiply"},
            {"op":"setLayerTransform","layerId":")" + layer1 + R"(","transform":{"x":12.5,"y":-4.25,"rotation":45}},
            {"op":"setCanvas","width":2048,"height":1024,"backgroundColor":"#101010"}
        ])",
        seed);
    ctx.expectTrue("sketch batch ok", batchRes.ok && batchRes.changed);

    // 6. Delta round-trip back to beforeSnap and forward again.
    const auto invRes = core.applyDelta(savejson::stringify(batchRes.inverseDelta, 0));
    ctx.expectTrue("sketch inverseDelta ok", invRes.ok);
    ctx.expectEq("sketch inverseDelta restores exact snapshot", core.getSnapshot(0), beforeSnap);

    const auto fwdRes = core.applyDelta(savejson::stringify(batchRes.delta, 0));
    ctx.expectTrue("sketch forward delta ok", fwdRes.ok);
    ctx.expectEq("sketch forward delta matches batch", core.getSnapshot(0), savejson::stringify(batchRes.document, 0));

    // 7. Canvas field removal encodes unset and round-trips (CPP-41).
    ExtraDocumentCore canvasCore(ExtraDocumentKind::ImageDocument);
    ctx.expectTrue(
        "sketch canvas init",
        canvasCore.init(R"({"sketch":{"version":3,"canvas":{"width":64,"height":64},"layers":[],"activeLayerId":"","maskLayerId":null},"layerBindings":[]})").ok);
    const std::string canvasBefore = canvasCore.getSnapshot(0);
    const auto bgOp = canvasCore.applyOp(R"({"op":"setCanvas","backgroundColor":"#123456"})", seed, 0);
    ctx.expectTrue("sketch setCanvas bg ok", bgOp.ok && bgOp.changed);
    ctx.expectTrue("sketch canvas inverse has unset", bgOp.inverseDelta["canvas"].contains("unset"));
    const auto bgUndo = canvasCore.applyDelta(savejson::stringify(bgOp.inverseDelta, 0));
    ctx.expectTrue("sketch canvas undo ok", bgUndo.ok);
    ctx.expectEq("sketch canvas undo removes backgroundColor", canvasCore.getSnapshot(0), canvasBefore);

    // 8. Ambiguous layer prefix in upsertLayerBinding rejected (CPP-104) + batch cascadeChildren type error keeps failedIndex (CPP-106).
    ExtraDocumentCore ambCore(ExtraDocumentKind::ImageDocument);
    ctx.expectTrue(
        "sketch amb init",
        ambCore.init(R"({"sketch":{"version":3,"canvas":{"width":64,"height":64},"layers":[{"id":"abcdef01234500000000000000000001","name":"A","type":"raster"},{"id":"abcdef01234500000000000000000002","name":"B","type":"raster"}],"activeLayerId":"","maskLayerId":null},"layerBindings":[]})").ok);
    const auto ambBind = ambCore.applyOp(
        R"({"op":"upsertLayerBinding","binding":{"layerId":"abcdef012345"}})",
        seed, 0);
    ctx.expectTrue("upsertLayerBinding rejects ambiguous prefix", !ambBind.ok);
    ctx.expectEq("upsertLayerBinding ambiguous code", ambBind.errorCode, "ambiguous_id");

    const auto badCascadeBatch = ambCore.applyBatch(
        R"([
            {"op":"setCanvas","width":128},
            {"op":"removeLayer","layerId":"abcdef01234500000000000000000001","cascadeChildren":"false"}
        ])",
        seed);
    ctx.expectTrue("bad cascadeChildren batch fails", !badCascadeBatch.ok);
    ctx.expectEq("bad cascadeChildren code", badCascadeBatch.errorCode, "invalid_argument");
    ctx.expectTrue("bad cascadeChildren failedIndex == 1", badCascadeBatch.failedIndex == 1U);

    // 9. Partial layer order is deterministic (appends unspecified in original order) and rejects duplicates (CPP-40).
    const auto partialOrd = ambCore.applyDelta(
        R"({"kind":"image_document","layers":{"order":["abcdef01234500000000000000000002"]}})");
    ctx.expectTrue("sketch partial order ok", partialOrd.ok);
    ctx.expectEq("sketch partial order first", partialOrd.document["sketch"]["layers"][0]["id"].get<std::string>(), "abcdef01234500000000000000000002");
    ctx.expectEq("sketch partial order second", partialOrd.document["sketch"]["layers"][1]["id"].get<std::string>(), "abcdef01234500000000000000000001");
    const auto dupOrd = ambCore.applyDelta(
        R"({"kind":"image_document","layers":{"order":["abcdef01234500000000000000000001","abcdef01234500000000000000000001"]}})");
    ctx.expectTrue("sketch duplicate order rejected", !dupOrd.ok);
}

void testApplicationCore(TestContext& ctx) {
    ExtraDocumentCore core(ExtraDocumentKind::Application);
    const std::string seed = "11111111111111111111111111111111";

    const auto r1 = core.applyOp(
        R"({"op":"addOperation","operation":{"name":"Run","workflowId":"wf_1"}})",
        seed, 0);
    ctx.expectTrue("app addOperation ok", r1.ok && r1.changed);
    const std::string opId = r1.idMap["operation"].get<std::string>();
    ctx.expectEq("app minted opId", opId, mintDeterministicId(seed, 0, 0));

    // Reject empty resource scope (CPP-109).
    const auto badRes = core.applyOp(
        R"({"op":"addResource","resource":{"name":"Empty","kind":"asset","scope":{}}})",
        seed, 1);
    ctx.expectTrue("app rejects empty resource scope", !badRes.ok);
    ctx.expectEq("app empty scope code", badRes.errorCode, "invalid_argument");

    const std::string beforeBatch = core.getSnapshot(0);
    const auto batchRes = core.applyBatch(
        R"([
            {"op":"updateOperation","operationId":")" + opId.substr(0, 12) + R"(","patch":{"policy":"queue"}},
            {"op":"addVariable","variable":{"name":"prompt","scope":"user","persist":true,"default":"hi"}},
            {"op":"addResource","resource":{"name":"Assets","kind":"asset","scope":{"projectId":"default"}}},
            {"op":"setUiRootProps","props":{"title":"Studio App"}},
            {"op":"upsertUiNode","node":{"type":"Button","props":{"id":"btn_1","label":"Go"}}},
            {"op":"setAppMeta","name":"My App","presentation":"page","theme":{"id":"dark"}}
        ])",
        seed);
    ctx.expectTrue("app batch ok", batchRes.ok && batchRes.changed);
    ctx.expectEq("app batch var id", batchRes.idMap["1.variable"].get<std::string>(), mintDeterministicId(seed, 1, 0));
    ctx.expectEq("app batch res id", batchRes.idMap["2.resource"].get<std::string>(), mintDeterministicId(seed, 2, 0));

    // Reject updateResource clearing scope (CPP-109).
    const std::string resId = batchRes.idMap["2.resource"].get<std::string>();
    const auto badResUpd = core.applyOp(
        R"({"op":"updateResource","resourceId":")" + resId + R"(","patch":{"scope":{}}})",
        seed, 9);
    ctx.expectTrue("app updateResource rejects empty scope", !badResUpd.ok);

    const auto invRes = core.applyDelta(savejson::stringify(batchRes.inverseDelta, 0));
    ctx.expectTrue("app inverseDelta ok", invRes.ok);
    ctx.expectEq("app inverseDelta restores beforeBatch", core.getSnapshot(0), beforeBatch);

    // UI root.type change with changed rootProps emits replaced:true + ui (CPP-43).
    ExtraDocumentCore uiCore(ExtraDocumentKind::Application);
    ctx.expectTrue(
        "app ui init",
        uiCore.init(R"({"schemaVersion":4,"ui":{"root":{"type":"A","props":{"t":"1"}},"content":[],"zones":{}},"operations":[],"resources":[],"variables":[]})").ok);
    const auto uiRep = uiCore.applyOp(
        R"({"op":"replaceUi","ui":{"root":{"type":"B","props":{"t":"2"}},"content":[],"zones":{}}})",
        seed, 0);
    ctx.expectTrue("app replaceUi ok", uiRep.ok && uiRep.changed);
    ctx.expectTrue("app replaceUi emits replaced:true", uiRep.delta["ui"].value("replaced", false));
    ctx.expectTrue("app replaceUi emits full ui", uiRep.delta["ui"].contains("ui"));

    // Incomplete replacement UI delta rejected (CPP-42).
    const auto badUiDelta = uiCore.applyDelta(R"({"kind":"application","ui":{"replaced":true}})");
    ctx.expectTrue("app rejects replaced:true without ui", !badUiDelta.ok);

    // Ordered array inverse restores original order when first variable removed (CPP-39).
    ExtraDocumentCore varCore(ExtraDocumentKind::Application);
    ctx.expectTrue(
        "app var init",
        varCore.init(R"({"schemaVersion":4,"ui":{"root":{"props":{}},"content":[],"zones":{}},"operations":[],"resources":[],"variables":[{"id":"v1","name":"a"},{"id":"v2","name":"b"}]})").ok);
    const std::string varSnap = varCore.getSnapshot(0);
    const auto rmVar = varCore.applyOp(R"({"op":"removeVariable","variableId":"v1"})", seed, 0);
    ctx.expectTrue("app removeVariable ok", rmVar.ok);
    ctx.expectTrue("app removeVariable inverse has order", rmVar.inverseDelta["variables"].contains("order"));
    const auto undoVar = varCore.applyDelta(savejson::stringify(rmVar.inverseDelta, 0));
    ctx.expectTrue("app undo removeVariable ok", undoVar.ok);
    ctx.expectEq("app undo restores variable order", varCore.getSnapshot(0), varSnap);
}

void testJsScriptCore(TestContext& ctx) {
    ExtraDocumentCore core(ExtraDocumentKind::JsScript);
    const std::string seed = "22222222222222222222222222222222";

    const auto r1 = core.applyOp(
        R"({"op":"setCode","code":"const x = 1;\nemit('out', x);\n"})",
        seed, 0);
    ctx.expectTrue("jsscript setCode ok", r1.ok && r1.changed);
    const std::string snap1 = core.getSnapshot(0);

    // No-op emits kind-specific delta and replays cleanly without advancing revision (CPP-38).
    const auto noop = core.applyOp(
        R"({"op":"setCode","code":"const x = 1;\nemit('out', x);\n"})",
        seed, 0);
    ctx.expectTrue("jsscript noop ok", noop.ok && !noop.changed);
    ctx.expectEq("jsscript noop delta kind", noop.delta.value("kind", std::string{}), "jsscript");
    const std::int64_t revBeforeNoopReplay = core.revision();
    const auto noopReplay = core.applyDelta(savejson::stringify(noop.delta, 0));
    ctx.expectTrue("jsscript noop replay ok", noopReplay.ok && !noopReplay.changed);
    ctx.expectTrue("jsscript noop replay preserves rev", core.revision() == revBeforeNoopReplay);
    const auto legacyEmpty = core.applyDelta("{}");
    ctx.expectTrue("jsscript legacy empty delta ok", legacyEmpty.ok && !legacyEmpty.changed);

    const auto r2 = core.applyOp(
        R"({"op":"patchCodeRange","startOffset":10,"endOffset":11,"insertText":"42"})",
        seed, 1);
    ctx.expectTrue("jsscript patchCodeRange ok", r2.ok && r2.changed);
    ctx.expectEq("jsscript code updated", r2.document["code"].get<std::string>(), "const x = 42;\nemit('out', x);\n");
    ctx.expectTrue("jsscript inverseDelta has unifiedDiff", r2.inverseDelta["code"].contains("unifiedDiff"));
    ctx.expectTrue("jsscript delta has contentHash", r2.delta["code"].contains("contentHash"));

    // Reject replaced:true code delta missing payload (CPP-42).
    const auto badCodeDelta = core.applyDelta(R"({"kind":"jsscript","code":{"replaced":true}})");
    ctx.expectTrue("jsscript rejects empty replacement delta", !badCodeDelta.ok);

    // Reject contentHash mismatch before committing (CPP-44).
    auto wrongHash = r2.inverseDelta;
    wrongHash["code"]["contentHash"] = sha256Hex("wrong");
    const auto badHashRes = core.applyDelta(savejson::stringify(wrongHash, 0));
    ctx.expectTrue("jsscript rejects wrong contentHash", !badHashRes.ok);
    ctx.expectEq("jsscript wrong hash keeps code", core.document()["code"].get<std::string>(), "const x = 42;\nemit('out', x);\n");

    const auto undo = core.applyDelta(savejson::stringify(r2.inverseDelta, 0));
    ctx.expectTrue("jsscript undo ok", undo.ok);
    ctx.expectEq("jsscript undo restores snap1", core.getSnapshot(0), snap1);

    // Pure reorder emits order in both directions and restores cleanly (CPP-39).
    ExtraDocumentCore ordCore(ExtraDocumentKind::JsScript);
    ctx.expectTrue(
        "jsscript ord init",
        ordCore.init(R"({"schemaVersion":1,"code":"","inputs":[{"name":"a","type":"string"},{"name":"b","type":"string"}],"outputs":[],"secrets":[],"timeoutSeconds":30,"tests":[]})").ok);
    const std::string ordBefore = ordCore.getSnapshot(0);
    const auto moved = ordCore.applyOp(
        R"({"op":"upsertInputPort","port":{"name":"b","type":"string"},"index":0})",
        seed, 0);
    ctx.expectTrue("jsscript reorder ok", moved.ok && moved.changed);
    ctx.expectTrue("jsscript reorder inverse has order", moved.inverseDelta["inputs"].contains("order"));
    const auto ordUndo = ordCore.applyDelta(savejson::stringify(moved.inverseDelta, 0));
    ctx.expectTrue("jsscript reorder undo ok", ordUndo.ok);
    ctx.expectEq("jsscript reorder undo restores snap", ordCore.getSnapshot(0), ordBefore);
}

void testGameCore(TestContext& ctx) {
    ExtraDocumentCore core(ExtraDocumentKind::Game);
    const std::string seed = "33333333333333333333333333333333";

    const auto r1 = core.applyOp(
        R"({"op":"add_entity","scene_id":"main","entity":{"name":"Player","transform2d":{"x":10,"y":20.5}}})",
        seed, 0);
    ctx.expectTrue("game add_entity ok", r1.ok && r1.changed);
    const std::string entId = r1.idMap["entity"].get<std::string>();
    ctx.expectEq("game minted entity id", entId, mintDeterministicId(seed, 0, 0));

    // add_entity applies 2D defaults (CPP-47) and update_entity protects id / replaces props (CPP-47).
    const auto minEnt = core.applyOp(R"({"op":"add_entity","scene_id":"main","entity":{"id":"z"}})", seed, 1);
    ctx.expectTrue("game minimal 2d add_entity ok", minEnt.ok);
    ctx.expectTrue("game minimal entity gets transform2d", minEnt.document["scenes"][0]["entities"][1].contains("transform2d"));

    const auto nullId = core.applyOp(R"({"op":"update_entity","entity_id":"z","set":{"id":null}})", seed, 2);
    ctx.expectTrue("game rejects set:{id:null}", !nullId.ok);

    ctx.expectTrue("game set props initial", core.applyOp(R"({"op":"update_entity","entity_id":"z","set":{"props":{"old":1,"keep":2}}})", seed, 3).ok);
    const auto repProps = core.applyOp(R"({"op":"update_entity","entity_id":"z","set":{"props":{"fresh":3}}})", seed, 4);
    ctx.expectTrue("game replace props ok", repProps.ok);
    ctx.expectTrue("game replace props removes old key", !repProps.document["scenes"][0]["entities"][1]["props"].contains("old"));

    // Clean up entity z before batch undo test.
    ctx.expectTrue("game remove z", core.applyOp(R"({"op":"remove_entity","entity_id":"z"})", seed, 5).ok);

    const std::string beforeBatch = core.getSnapshot(0);
    const auto batchRes = core.applyBatch(
        R"([
            {"op":"add_scene","scene_id":"level2"},
            {"op":"duplicate_entity","entity_id":")" + entId.substr(0, 12) + R"(","offset":{"x":5,"y":-2.5}},
            {"op":"bind_asset","slot":"hero_sprite","binding":{"assetId":"a1"}},
            {"op":"set_game","pixels_per_unit":32,"entry_scene_id":"level2"},
            {"op":"set_prefab","prefab_id":"enemy","prefab":{"name":"Goblin","transform2d":{"x":0,"y":0}}},
            {"op":"instantiate_prefab","scene_id":"level2","prefab_id":"enemy","transform":{"x":100,"y":50}}
        ])",
        seed);
    ctx.expectTrue("game batch ok", batchRes.ok && batchRes.changed);
    ctx.expectTrue("game delta has draftSha256", batchRes.delta.contains("draftSha256"));

    // Atomic batch rollback test: failing op at index 1 leaves doc unchanged.
    const std::string beforeFail = core.getSnapshot(0);
    const auto failBatch = core.applyBatch(
        R"([
            {"op":"set_game","pixels_per_unit":64},
            {"op":"remove_scene","scene_id":"does_not_exist"}
        ])",
        seed);
    ctx.expectTrue("game failing batch fails at index 1", !failBatch.ok && failBatch.failedIndex == 1U);
    ctx.expectEq("game failing batch rolls back", core.getSnapshot(0), beforeFail);

    // Undo batch via inverseDelta.
    const auto undo = core.applyDelta(savejson::stringify(batchRes.inverseDelta, 0));
    ctx.expectTrue("game inverseDelta ok", undo.ok);
    ctx.expectEq("game inverseDelta restores beforeBatch", core.getSnapshot(0), beforeBatch);

    // set_document preserves id and revision (CPP-45).
    ExtraDocumentCore idCore(ExtraDocumentKind::Game);
    ctx.expectTrue("game id init", idCore.init(R"({"id":"g1","revision":"r4","entrySceneId":"a","scenes":[{"id":"a","entities":[]}],"assets":{}})").ok);
    const auto setDoc = idCore.applyOp(R"({"op":"set_document","document":{"id":"other","revision":"r2","entrySceneId":"a","scenes":[{"id":"a","entities":[]}],"assets":{}}})", seed, 0);
    ctx.expectTrue("game set_document ok", setDoc.ok);
    ctx.expectEq("game set_document keeps id", setDoc.document["id"].get<std::string>(), "g1");
    ctx.expectEq("game set_document keeps revision", setDoc.document["revision"].get<std::string>(), "r4");

    // Referenced scene/entity/asset removals fail with conflict (CPP-46).
    ExtraDocumentCore refCore(ExtraDocumentKind::Game);
    ctx.expectTrue(
        "game ref init",
        refCore.init(R"({"entrySceneId":"a","scenes":[{"id":"a","entities":[{"id":"p","transform2d":{"x":0,"y":0},"sprite":{"assetId":"spr"},"behaviors":[{"kind":"sceneTransition","sceneId":"b"},{"kind":"spawn","prefabId":"tpl"}]},{"id":"tpl","transform2d":{"x":0,"y":0},"behaviors":[]}]},{"id":"b","entities":[]}],"assets":{"spr":{"assetId":"asset1"}}})").ok);
    const auto rmScene = refCore.applyOp(R"({"op":"remove_scene","scene_id":"b"})", seed, 0);
    ctx.expectTrue("game remove referenced scene fails", !rmScene.ok && rmScene.errorCode == "conflict");
    const auto rmEnt = refCore.applyOp(R"({"op":"remove_entity","entity_id":"tpl"})", seed, 0);
    ctx.expectTrue("game remove referenced entity fails", !rmEnt.ok && rmEnt.errorCode == "conflict");
    const auto rmAsset = refCore.applyOp(R"({"op":"unbind_asset","slot":"spr"})", seed, 0);
    ctx.expectTrue("game unbind referenced asset fails", !rmAsset.ok && rmAsset.errorCode == "conflict");

    // set_script_params keeps declarations in params and merges values (CPP-48).
    ExtraDocumentCore spCore(ExtraDocumentKind::Game);
    ctx.expectTrue(
        "game sp init",
        spCore.init(R"({"entrySceneId":"a","scenes":[{"id":"a","entities":[{"id":"e","transform2d":{"x":0,"y":0},"behaviors":[{"kind":"script","source":"","params":{"speed":{"type":"number","default":1}},"values":{"speed":2}}]}]}],"assets":{}})").ok);
    const auto spRes = spCore.applyOp(
        R"({"op":"set_script_params","entity_id":"e","index":0,"values":{"speed":5}})",
        seed, 0);
    ctx.expectTrue("game set_script_params ok", spRes.ok);
    const auto& beh = spRes.document["scenes"][0]["entities"][0]["behaviors"][0];
    ctx.expectTrue("game set_script_params preserves param decl", beh["params"]["speed"].is_object());
    ctx.expectTrue("game set_script_params updates values", beh["values"]["speed"].get<int>() == 5);

    // 3D instantiate_prefab + duplicate_entity + set_game camelCase mapping (CPP-49, CPP-50).
    ExtraDocumentCore g3Core(ExtraDocumentKind::Game);
    ctx.expectTrue(
        "game 3d init",
        g3Core.init(R"({"schemaVersion":3,"entrySceneId":"s1","presentation":{"fov":60,"fog":true},"inputAxes":["x"],"scenes":[{"id":"s1","entities":[{"id":"root","transform3d":{"position":{"x":1,"y":2,"z":3}},"behaviors":[]},{"id":"child","parentId":"root","transform3d":{"position":{"x":0,"y":0,"z":0}},"behaviors":[]}]}],"prefabs":{"rig":{"rootId":"r","entities":[{"id":"r","transform3d":{"position":{"x":0,"y":0,"z":0}}},{"id":"c","parentId":"r","transform3d":{"position":{"x":0,"y":1,"z":0}}}]}},"assets":{}})").ok);
    const auto dup3 = g3Core.applyOp(
        R"({"op":"duplicate_entity","entity_id":"root","new_id":"root2","offset":{"x":10,"y":0,"z":-1}})",
        seed, 0);
    ctx.expectTrue("game 3d duplicate subtree ok", dup3.ok);
    ctx.expectTrue("game 3d duplicate expands child", dup3.document["scenes"][0]["entities"].size() == 4U);
    ctx.expectTrue("game 3d duplicate offsets object position.x", dup3.document["scenes"][0]["entities"][2]["transform3d"]["position"]["x"].get<double>() == 11.0);
    ctx.expectEq("game 3d duplicate remaps child parentId", dup3.document["scenes"][0]["entities"][3]["parentId"].get<std::string>(), "root2");

    const auto inst3 = g3Core.applyOp(
        R"({"op":"instantiate_prefab","scene_id":"s1","prefab_id":"rig","instance_id":"rig1"})",
        seed, 1);
    ctx.expectTrue("game 3d instantiate_prefab expands hierarchy", inst3.ok && inst3.document["scenes"][0]["entities"].size() == 6U);

    const auto sg3 = g3Core.applyOp(
        R"({"op":"set_game","input_axes":[],"presentation":{"fov":75}})",
        seed, 2);
    ctx.expectTrue("game 3d set_game ok", sg3.ok);
    ctx.expectTrue("game 3d set_game maps inputAxes", sg3.document["inputAxes"].empty() && !sg3.document.contains("input_axes"));
    ctx.expectTrue("game 3d set_game merges presentation", sg3.document["presentation"]["fov"].get<int>() == 75 && sg3.document["presentation"]["fog"].get<bool>());

    // applyGameDelta entities branch + reject unknown section (CPP-51) + deterministic partial scenes order (CPP-40).
    ExtraDocumentCore dCore(ExtraDocumentKind::Game);
    ctx.expectTrue(
        "game delta init",
        dCore.init(R"({"entrySceneId":"a","scenes":[{"id":"a","entities":[{"id":"e","transform2d":{"x":0,"y":0},"behaviors":[]}]},{"id":"b","entities":[]},{"id":"c","entities":[]}],"assets":{}})").ok);
    const auto entDelta = dCore.applyDelta(R"({"kind":"game","entities":{"sceneId":"a","removed":["e"]}})");
    ctx.expectTrue("game entities delta ok", entDelta.ok && entDelta.changed);
    ctx.expectTrue("game entities delta removes e", dCore.document()["scenes"][0]["entities"].empty());
    const auto badSec = dCore.applyDelta(R"({"kind":"game","bogus":{}})");
    ctx.expectTrue("game rejects unsupported delta section", !badSec.ok);
    const auto pOrd = dCore.applyDelta(R"({"kind":"game","scenes":{"order":["b"]}})");
    ctx.expectTrue("game partial scenes order ok", pOrd.ok);
    ctx.expectEq("game partial scenes order[0]", pOrd.document["scenes"][0]["id"].get<std::string>(), "b");
    ctx.expectEq("game partial scenes order[1]", pOrd.document["scenes"][1]["id"].get<std::string>(), "a");
    ctx.expectEq("game partial scenes order[2]", pOrd.document["scenes"][2]["id"].get<std::string>(), "c");
}

void testModel3dCore(TestContext& ctx) {
    ExtraDocumentCore core(ExtraDocumentKind::Model3d);
    const std::string seed = "44444444444444444444444444444444";

    const auto r1 = core.applyOp(
        R"({"op":"add_object","kind":"cube","name":"HeroBox","position":[1,2.5,-3]})",
        seed, 0);
    ctx.expectTrue("model3d add_object ok", r1.ok && r1.changed);
    const std::string objId = r1.idMap["object"].get<std::string>();
    ctx.expectEq("model3d minted object id", objId, mintDeterministicId(seed, 0, 0));

    const std::string beforeBatch = core.getSnapshot(0);
    const auto batchRes = core.applyBatch(
        R"([
            {"op":"set_transform","target":"herobox","position":[2,3,4],"scale":[2,2,2]},
            {"op":"set_material_color","target":")" + objId.substr(0, 12) + R"(","color":"#ff5500"},
            {"op":"set_camera","target":"HeroBox","lookAt":[0,0,0],"fov":50},
            {"op":"select_object","target":"HeroBox"}
        ])",
        seed);
    ctx.expectTrue("model3d batch ok", batchRes.ok && batchRes.changed);
    ctx.expectEq("model3d selectedTarget", batchRes.document["selectedTarget"].get<std::string>(), objId);

    const auto undo = core.applyDelta(savejson::stringify(batchRes.inverseDelta, 0));
    ctx.expectTrue("model3d inverseDelta ok", undo.ok);
    ctx.expectEq("model3d inverseDelta restores beforeBatch", core.getSnapshot(0), beforeBatch);

    // Canonical bones / lookAt / aim pose_figure and key_figure_pose (CPP-107).
    const auto poseRes = core.applyOp(
        R"({"op":"pose_figure","target":"HeroBox","bones":{"head":[0,15,0]},"lookAt":[0,1,2],"aim":{"rightArm":[1,1,1]}})",
        seed, 1);
    ctx.expectTrue("model3d pose_figure canonical ok", poseRes.ok && poseRes.changed);
    ctx.expectTrue("model3d pose_figure stores bones", poseRes.document["objects"][0]["figure"]["bones"].contains("head"));

    const auto keyRes = core.applyOp(
        R"({"op":"key_figure_pose","target":"HeroBox","atMs":100,"pose":"wave","bones":{"head":[0,10,0]}})",
        seed, 2);
    ctx.expectTrue("model3d key_figure_pose canonical ok", keyRes.ok && keyRes.changed);
    ctx.expectTrue("model3d key_figure_pose stores bones", keyRes.document["objects"][0]["figure"]["keyframes"][0]["bones"].contains("head"));

    // Resolve by uuid even when id differs and another object matches name (CPP-108).
    ExtraDocumentCore uuidCore(ExtraDocumentKind::Model3d);
    ctx.expectTrue(
        "model3d uuid init",
        uuidCore.init(R"({"version":1,"objects":[{"id":"hero","uuid":"actual-uuid","name":"Other"},{"id":"decoy","uuid":"decoy-uuid","name":"actual-uuid"}],"selectedTarget":null})").ok);
    const auto selUuid = uuidCore.applyOp(R"({"op":"select_object","target":"actual-uuid"})", seed, 0);
    ctx.expectTrue("model3d select by uuid ok", selUuid.ok);
    ctx.expectEq("model3d uuid beats name", selUuid.document["selectedTarget"].get<std::string>(), "hero");

    // Deleting first object emits order and inverse restores original order (CPP-39).
    const std::string ordBefore = uuidCore.getSnapshot(0);
    const auto delRes = uuidCore.applyOp(R"({"op":"delete_object","target":"hero"})", seed, 1);
    ctx.expectTrue("model3d delete_object ok", delRes.ok);
    ctx.expectTrue("model3d delete inverse has order", delRes.inverseDelta["objects"].contains("order"));
    const auto delUndo = uuidCore.applyDelta(savejson::stringify(delRes.inverseDelta, 0));
    ctx.expectTrue("model3d delete undo ok", delUndo.ok);
    ctx.expectEq("model3d delete undo restores order", uuidCore.getSnapshot(0), ordBefore);
}

void testTextDocumentCore(TestContext& ctx) {
    ExtraDocumentCore core(ExtraDocumentKind::TextDocument);
    const std::string seed = "55555555555555555555555555555555";

    const auto r1 = core.applyOp(
        R"({"op":"replaceText","text":"alpha\nbeta\ngamma\n"})",
        seed, 0);
    ctx.expectTrue("text replaceText ok", r1.ok && r1.changed);
    const std::string snap1 = core.getSnapshot(0);

    // Oversized offset 4294967296 rejected consistently across native and 32-bit WASM (CPP-10).
    const auto bigOff = core.applyOp(
        R"({"op":"insertText","offset":4294967296,"text":"*"})",
        seed, 1);
    ctx.expectTrue("text rejects offset 4294967296", !bigOff.ok);
    ctx.expectEq("text oversized offset code", bigOff.errorCode, "invalid_argument");

    const auto r2 = core.applyOp(
        R"({"op":"replaceLines","startLine":1,"endLine":2,"lines":["BETA_1","BETA_2"]})",
        seed, 1);
    ctx.expectTrue("text replaceLines ok", r2.ok && r2.changed);
    ctx.expectEq("text after replaceLines", r2.document["text"].get<std::string>(), "alpha\nBETA_1\nBETA_2\ngamma\n");
    ctx.expectEq("text delta contentHash", r2.delta["contentHash"].get<std::string>(), sha256Hex("alpha\nBETA_1\nBETA_2\ngamma\n"));

    // Reject contentHash / byteLength mismatch on delta replay (CPP-44).
    auto badInv = r2.inverseDelta;
    badInv["byteLength"] = 9999;
    const auto badInvRes = core.applyDelta(savejson::stringify(badInv, 0));
    ctx.expectTrue("text rejects mismatched byteLength", !badInvRes.ok);
    ctx.expectEq("text mismatch leaves doc unchanged", core.document()["text"].get<std::string>(), "alpha\nBETA_1\nBETA_2\ngamma\n");

    const auto undo = core.applyDelta(savejson::stringify(r2.inverseDelta, 0));
    ctx.expectTrue("text undo ok", undo.ok);
    ctx.expectEq("text undo restores snap1", core.getSnapshot(0), snap1);

    const auto redo = core.applyDelta(savejson::stringify(r2.delta, 0));
    ctx.expectTrue("text redo ok", redo.ok);
    ctx.expectEq("text redo restores r2", redo.document["text"].get<std::string>(), "alpha\nBETA_1\nBETA_2\ngamma\n");
}

void testPrepareRollbackAndStrictJson(TestContext& ctx) {
    // Prepare callback throwing leaves live doc_ and revision_ untouched (CPP-6).
    ExtraDocumentCore core(ExtraDocumentKind::TextDocument);
    const std::string seed = "66666666666666666666666666666666";
    ctx.expectTrue("prep init", core.applyOp(R"({"op":"replaceText","text":"orig"})", seed, 0).ok);
    const std::int64_t revBefore = core.revision();
    bool threw = false;
    try {
        (void)core.applyOpWithPrepare(
            R"({"op":"replaceText","text":"next"})",
            seed, 1, true,
            [](void*, const ExtraOpOutcome&, bool) {
                throw std::runtime_error("simulated prepare failure");
            },
            nullptr);
    } catch (const std::runtime_error&) {
        threw = true;
    }
    ctx.expectTrue("prepare threw", threw);
    ctx.expectEq("prepare rollback keeps text", core.document()["text"].get<std::string>(), "orig");
    ctx.expectTrue("prepare rollback keeps rev", core.revision() == revBefore);

    // Embedded raw NUL rejected by strict JSON parsing (CPP-88).
    std::string withNul = R"({"op":"replaceText","text":"ok"})";
    withNul.push_back('\0');
    withNul += "bad";
    const auto nulRes = core.applyOp(withNul, seed, 2);
    ctx.expectTrue("strict parse rejects embedded NUL", !nulRes.ok);
    ctx.expectEq("strict parse NUL errorCode", nulRes.errorCode, "invalid_json");
}

void testCAbiAndLocaleParity(TestContext& ctx) {
    const char* prevLocale = std::setlocale(LC_NUMERIC, nullptr);
    const std::string savedLocale = prevLocale != nullptr ? prevLocale : "C";
    (void)std::setlocale(LC_NUMERIC, "de_DE.UTF-8");

    UniqueNtExtraHandle badHandle = makeNtExtraHandle("not_a_kind", 10);
    ctx.expectTrue("invalid kind returns null", badHandle == nullptr);

    UniqueNtExtraHandle handle = makeNtExtraHandle("sketch", 6);
    ctx.expectTrue("sketch alias creates handle", handle != nullptr);
    ctx.expectTrue("not disposed initially", nt_extra_is_disposed(handle.get()) == 0);

    const std::string seed = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const std::string op = R"({"op":"setCanvas","width":1280.5,"height":720.25})";
    const nt_doc_status_t st = nt_extra_apply_op(handle.get(), op.data(), op.size(), seed.data(), seed.size(), 0);
    ctx.expectTrue("c_abi setCanvas ok under de_DE", st == NT_DOC_OK);
    const std::string outJson(nt_extra_last_output_ptr(handle.get()), nt_extra_last_output_len(handle.get()));
    ctx.expectTrue("locale-independent decimal dot", outJson.find("1280.5") != std::string::npos);

    // Compact mutation omits `document` (CPP-123).
    const std::string compactOp = R"({"op":"setCanvas","width":640})";
    const nt_doc_status_t cst = nt_extra_apply_op_compact(handle.get(), compactOp.data(), compactOp.size(), seed.data(), seed.size(), 1);
    ctx.expectTrue("c_abi compact apply_op ok", cst == NT_DOC_OK);
    const std::string compactOut(nt_extra_last_output_ptr(handle.get()), nt_extra_last_output_len(handle.get()));
    ctx.expectTrue("c_abi compact omits document", compactOut.find("\"document\"") == std::string::npos);

    nt_extra_dispose(handle.get());
    nt_extra_dispose(handle.get()); // idempotent
    ctx.expectTrue("disposed after dispose", nt_extra_is_disposed(handle.get()) == 1);
    const nt_doc_status_t postDispose = nt_extra_get_snapshot(handle.get(), 0);
    ctx.expectTrue("post-dispose returns NT_DOC_ERR_DISPOSED", postDispose == NT_DOC_ERR_DISPOSED);

    (void)std::setlocale(LC_NUMERIC, savedLocale.c_str());
}

void testCarbonCrit7GameDeltaValidation(TestContext& ctx) {
    ExtraDocumentCore core(ExtraDocumentKind::Game);
    const std::string initDoc =
        R"({"version":1,"entrySceneId":"s1","scenes":[{"id":"s1","name":"One","entities":[]},{"id":"s2","name":"Two","entities":[]}],"assets":{}})";
    ctx.expectTrue("crit7 game init ok", core.init(initDoc).ok);
    const std::int64_t revBefore = core.revision();
    const std::string snapBefore = core.getSnapshot(0);

    // Removing entrySceneId via delta must fail with invalid_delta without mutating state.
    const auto rmEntry = core.applyDelta(R"({"kind":"game","scenes":{"removed":["s1"]}})");
    ctx.expectTrue("crit7 game delta rejects removing entrySceneId", !rmEntry.ok && rmEntry.errorCode == "invalid_delta");
    ctx.expectTrue("crit7 game delta entrySceneId rev unchanged", core.revision() == revBefore);
    ctx.expectEq("crit7 game delta entrySceneId snap unchanged", core.getSnapshot(0), snapBefore);

    // Removing all scenes via delta must fail with invalid_delta without mutating state.
    const auto rmAll = core.applyDelta(R"({"kind":"game","scenes":{"removed":["s1","s2"]}})");
    ctx.expectTrue("crit7 game delta rejects empty scenes", !rmAll.ok && rmAll.errorCode == "invalid_delta");
    ctx.expectTrue("crit7 game delta empty scenes rev unchanged", core.revision() == revBefore);
    ctx.expectEq("crit7 game delta empty scenes snap unchanged", core.getSnapshot(0), snapBefore);
}

} // namespace

int main() {
    TestContext ctx;
    const std::vector<std::pair<const char*, void (*)(TestContext&)>> tests = {
        {"testPatchEngineJsonAndUnifiedDiff", testPatchEngineJsonAndUnifiedDiff},
        {"testSketchCore", testSketchCore},
        {"testApplicationCore", testApplicationCore},
        {"testJsScriptCore", testJsScriptCore},
        {"testGameCore", testGameCore},
        {"testModel3dCore", testModel3dCore},
        {"testTextDocumentCore", testTextDocumentCore},
        {"testPrepareRollbackAndStrictJson", testPrepareRollbackAndStrictJson},
        {"testCAbiAndLocaleParity", testCAbiAndLocaleParity},
        {"testCarbonCrit7GameDeltaValidation", testCarbonCrit7GameDeltaValidation},
    };
    for (const auto& [name, fn] : tests) {
        try {
            fn(ctx);
        } catch (const std::exception& ex) {
            std::cerr << "EXCEPTION in " << name << ": " << ex.what() << '\n';
            ++ctx.failures;
        }
    }

    if (ctx.failures > 0) {
        std::cerr << ctx.failures << " failure(s) in tst_extra_cores\n";
        return 1;
    }
    std::cout << "tst_extra_cores: all tests passed\n";
    return 0;
}
