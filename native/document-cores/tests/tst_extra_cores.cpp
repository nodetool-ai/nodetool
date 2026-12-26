#include "common/id_seed.h"
#include "common/patch_engine.h"
#include "common/save_json.h"
#include "extras/extras_c_abi.h"
#include "extras/extras_core.h"

#include <clocale>
#include <iostream>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

namespace {

using nodetool::document_cores::mintDeterministicId;
using nodetool::document_cores::sha256Hex;
using nodetool::document_cores::extras::ExtraDocumentCore;
using nodetool::document_cores::extras::ExtraDocumentKind;
namespace patch = nodetool::document_cores::patch;
namespace savejson = nodetool::document_cores::savejson;

struct ExtraHandleDeleter {
    void operator()(nt_extra_handle_t* handle) const noexcept {
        nt_extra_destroy(handle);
    }
};

using UniqueExtraHandle = std::unique_ptr<nt_extra_handle_t, ExtraHandleDeleter>;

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

void testPatchEngineJsonAndUnifiedDiff() {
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
    expectTrue("jsonPatch apply ok", applied.ok && applied.changed);
    expectEq("jsonPatch moved", std::to_string(applied.document["moved"].get<int>()), "10");
    expectEq("jsonPatch backup", applied.document["meta"]["backup"].get<std::string>(), "orig");
    expectTrue("jsonPatch name removed", !applied.document["meta"].contains("name"));

    // Undo via inversePatch restores exact equality with `before`.
    const auto undone = patch::applyJsonPatch(applied.document, applied.inversePatch);
    expectTrue("jsonPatch inverse ok", undone.ok);
    expectTrue("jsonPatch inverse restores before", undone.document == before);

    // computeJsonPatch round-trip.
    const auto computed = patch::computeJsonPatch(before, applied.document);
    const auto replayed = patch::applyJsonPatch(before, computed);
    expectTrue("computeJsonPatch replay ok", replayed.ok && replayed.document == applied.document);

    // Failed test rolls back and reports failedIndex.
    const auto badPatch = savejson::Ordered::parse(
        R"([{"op":"replace","path":"/a~1b","value":99},{"op":"test","path":"/a~1b","value":1}])");
    const auto failed = patch::applyJsonPatch(before, badPatch);
    expectTrue("bad test fails", !failed.ok && failed.failedIndex == 1U);

    // Self-descendant move fails cleanly.
    const auto selfMove = savejson::Ordered::parse(
        R"([{"op":"move","from":"/meta","path":"/meta/child"}])");
    const auto selfMoveRes = patch::applyJsonPatch(before, selfMove);
    expectTrue("self-descendant move rejected", !selfMoveRes.ok && selfMoveRes.failedIndex == 0U);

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
        expectTrue("unifiedDiff fwd ok #" + std::to_string(i), fwd.ok);
        expectEq("unifiedDiff fwd text #" + std::to_string(i), fwd.text, dst);
        const auto inv = patch::invertUnifiedDiff(diff);
        expectTrue("unifiedDiff invert ok #" + std::to_string(i), inv.has_value());
        const auto back = patch::applyUnifiedDiff(dst, *inv);
        expectTrue("unifiedDiff back ok #" + std::to_string(i), back.ok);
        expectEq("unifiedDiff back text #" + std::to_string(i), back.text, src);
    }
}

void testSketchCore() {
    ExtraDocumentCore core(ExtraDocumentKind::ImageDocument);
    const std::string seed = "0123456789abcdef0123456789abcdef";
    const std::string validBlob = "ntlayer:" + sha256Hex("pixel-bytes-v1");

    // 1. Reject inline data: base64 in addLayer and init.
    const auto badAdd = core.applyOp(
        R"({"op":"addLayer","layer":{"name":"Bad","type":"raster","data":"data:image/png;base64,iVBORw0KGgo="}})",
        seed, 0);
    expectTrue("sketch rejects inline base64 addLayer", !badAdd.ok);
    expectEq("sketch rejects code", badAdd.errorCode, "inline_base64_rejected");

    const auto badInit = core.init(
        R"({"sketch":{"version":3,"canvas":{"width":64,"height":64},"layers":[{"id":"l1","name":"L1","type":"raster","data":"DATA:image/png;base64,AAA"}],"activeLayerId":"l1","maskLayerId":null},"layerBindings":[]})");
    expectTrue("sketch rejects inline base64 init", !badInit.ok);
    expectEq("sketch init error code", badInit.errorCode, "inline_base64_rejected");

    // 2. Valid layer add with minted ID + ntlayer:<sha256>.
    const auto r1 = core.applyOp(
        R"({"op":"addLayer","layer":{"name":"Background","type":"raster","blobRef":")" + validBlob + R"("}})",
        seed, 0);
    expectTrue("sketch addLayer ok", r1.ok && r1.changed);
    const std::string layer1 = r1.idMap["layer"].get<std::string>();
    expectEq("sketch minted layer1", layer1, mintDeterministicId(seed, 0, 0));

    // 3. Reject inline base64 in setLayerBlobRef and invalid blobRef format.
    const auto badBlob = core.applyOp(
        R"({"op":"setLayerBlobRef","layerId":")" + layer1 + R"(","blobRef":"data:image/png;base64,AAA"})",
        seed, 1);
    expectTrue("setLayerBlobRef rejects base64", !badBlob.ok);
    expectEq("setLayerBlobRef base64 code", badBlob.errorCode, "inline_base64_rejected");

    const auto badRefFmt = core.applyOp(
        R"({"op":"setLayerBlobRef","layerId":")" + layer1 + R"(","blobRef":"ntlayer:not-hex"})",
        seed, 1);
    expectTrue("setLayerBlobRef rejects malformed ref", !badRefFmt.ok);
    expectEq("setLayerBlobRef malformed code", badRefFmt.errorCode, "invalid_blob_ref");

    // 4. 12-char hex prefix works for setLayerOpacity, setLayerVisibility, setLayerTransform.
    const std::string beforeSnap = core.getSnapshot(0);
    const auto batchRes = core.applyBatch(
        R"([
            {"op":"setLayerOpacity","layerId":")" + layer1.substr(0, 12) + R"(","opacity":0.5},
            {"op":"setLayerBlendMode","layerId":")" + layer1 + R"(","blendMode":"multiply"},
            {"op":"setLayerTransform","layerId":")" + layer1 + R"(","transform":{"x":12.5,"y":-4.25,"rotation":45}},
            {"op":"setCanvas","width":2048,"height":1024,"backgroundColor":"#101010"}
        ])",
        seed);
    expectTrue("sketch batch ok", batchRes.ok && batchRes.changed);

    // 5. Delta round-trip back to beforeSnap and forward again.
    const auto invRes = core.applyDelta(savejson::stringify(batchRes.inverseDelta, 0));
    expectTrue("sketch inverseDelta ok", invRes.ok);
    expectEq("sketch inverseDelta restores exact snapshot", core.getSnapshot(0), beforeSnap);

    const auto fwdRes = core.applyDelta(savejson::stringify(batchRes.delta, 0));
    expectTrue("sketch forward delta ok", fwdRes.ok);
    expectEq("sketch forward delta matches batch", core.getSnapshot(0), savejson::stringify(batchRes.document, 0));
}

void testApplicationCore() {
    ExtraDocumentCore core(ExtraDocumentKind::Application);
    const std::string seed = "11111111111111111111111111111111";

    const auto r1 = core.applyOp(
        R"({"op":"addOperation","operation":{"name":"Run","workflowId":"wf_1"}})",
        seed, 0);
    expectTrue("app addOperation ok", r1.ok && r1.changed);
    const std::string opId = r1.idMap["operation"].get<std::string>();
    expectEq("app minted opId", opId, mintDeterministicId(seed, 0, 0));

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
    expectTrue("app batch ok", batchRes.ok && batchRes.changed);
    expectEq("app batch var id", batchRes.idMap["1.variable"].get<std::string>(), mintDeterministicId(seed, 1, 0));
    expectEq("app batch res id", batchRes.idMap["2.resource"].get<std::string>(), mintDeterministicId(seed, 2, 0));

    const auto invRes = core.applyDelta(savejson::stringify(batchRes.inverseDelta, 0));
    expectTrue("app inverseDelta ok", invRes.ok);
    expectEq("app inverseDelta restores beforeBatch", core.getSnapshot(0), beforeBatch);
}

void testJsScriptCore() {
    ExtraDocumentCore core(ExtraDocumentKind::JsScript);
    const std::string seed = "22222222222222222222222222222222";

    const auto r1 = core.applyOp(
        R"({"op":"setCode","code":"const x = 1;\nemit('out', x);\n"})",
        seed, 0);
    expectTrue("jsscript setCode ok", r1.ok && r1.changed);
    const std::string snap1 = core.getSnapshot(0);

    const auto r2 = core.applyOp(
        R"({"op":"patchCodeRange","startOffset":10,"endOffset":11,"insertText":"42"})",
        seed, 1);
    expectTrue("jsscript patchCodeRange ok", r2.ok && r2.changed);
    expectEq("jsscript code updated", r2.document["code"].get<std::string>(), "const x = 42;\nemit('out', x);\n");
    expectTrue("jsscript inverseDelta has unifiedDiff", r2.inverseDelta["code"].contains("unifiedDiff"));

    const auto undo = core.applyDelta(savejson::stringify(r2.inverseDelta, 0));
    expectTrue("jsscript undo ok", undo.ok);
    expectEq("jsscript undo restores snap1", core.getSnapshot(0), snap1);
}

void testGameCore() {
    ExtraDocumentCore core(ExtraDocumentKind::Game);
    const std::string seed = "33333333333333333333333333333333";

    const auto r1 = core.applyOp(
        R"({"op":"add_entity","scene_id":"main","entity":{"name":"Player","transform2d":{"x":10,"y":20.5}}})",
        seed, 0);
    expectTrue("game add_entity ok", r1.ok && r1.changed);
    const std::string entId = r1.idMap["entity"].get<std::string>();
    expectEq("game minted entity id", entId, mintDeterministicId(seed, 0, 0));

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
    expectTrue("game batch ok", batchRes.ok && batchRes.changed);
    expectTrue("game delta has draftSha256", batchRes.delta.contains("draftSha256"));

    // Atomic batch rollback test: failing op at index 1 leaves doc unchanged.
    const std::string beforeFail = core.getSnapshot(0);
    const auto failBatch = core.applyBatch(
        R"([
            {"op":"set_game","pixels_per_unit":64},
            {"op":"remove_scene","scene_id":"does_not_exist"}
        ])",
        seed);
    expectTrue("game failing batch fails at index 1", !failBatch.ok && failBatch.failedIndex == 1U);
    expectEq("game failing batch rolls back", core.getSnapshot(0), beforeFail);

    // Undo batch via inverseDelta.
    const auto undo = core.applyDelta(savejson::stringify(batchRes.inverseDelta, 0));
    expectTrue("game inverseDelta ok", undo.ok);
    expectEq("game inverseDelta restores beforeBatch", core.getSnapshot(0), beforeBatch);
}

void testModel3dCore() {
    ExtraDocumentCore core(ExtraDocumentKind::Model3d);
    const std::string seed = "44444444444444444444444444444444";

    const auto r1 = core.applyOp(
        R"({"op":"add_object","kind":"cube","name":"HeroBox","position":[1,2.5,-3]})",
        seed, 0);
    expectTrue("model3d add_object ok", r1.ok && r1.changed);
    const std::string objId = r1.idMap["object"].get<std::string>();
    expectEq("model3d minted object id", objId, mintDeterministicId(seed, 0, 0));

    const std::string beforeBatch = core.getSnapshot(0);
    const auto batchRes = core.applyBatch(
        R"([
            {"op":"set_transform","target":"herobox","position":[2,3,4],"scale":[2,2,2]},
            {"op":"set_material_color","target":")" + objId.substr(0, 12) + R"(","color":"#ff5500"},
            {"op":"set_camera","target":"HeroBox","lookAt":[0,0,0],"fov":50},
            {"op":"select_object","target":"HeroBox"}
        ])",
        seed);
    expectTrue("model3d batch ok", batchRes.ok && batchRes.changed);
    expectEq("model3d selectedTarget", batchRes.document["selectedTarget"].get<std::string>(), objId);

    const auto undo = core.applyDelta(savejson::stringify(batchRes.inverseDelta, 0));
    expectTrue("model3d inverseDelta ok", undo.ok);
    expectEq("model3d inverseDelta restores beforeBatch", core.getSnapshot(0), beforeBatch);
}

void testTextDocumentCore() {
    ExtraDocumentCore core(ExtraDocumentKind::TextDocument);
    const std::string seed = "55555555555555555555555555555555";

    const auto r1 = core.applyOp(
        R"({"op":"replaceText","text":"alpha\nbeta\ngamma\n"})",
        seed, 0);
    expectTrue("text replaceText ok", r1.ok && r1.changed);
    const std::string snap1 = core.getSnapshot(0);

    const auto r2 = core.applyOp(
        R"({"op":"replaceLines","startLine":1,"endLine":2,"lines":["BETA_1","BETA_2"]})",
        seed, 1);
    expectTrue("text replaceLines ok", r2.ok && r2.changed);
    expectEq("text after replaceLines", r2.document["text"].get<std::string>(), "alpha\nBETA_1\nBETA_2\ngamma\n");
    expectEq("text delta contentHash", r2.delta["contentHash"].get<std::string>(), sha256Hex("alpha\nBETA_1\nBETA_2\ngamma\n"));

    const auto undo = core.applyDelta(savejson::stringify(r2.inverseDelta, 0));
    expectTrue("text undo ok", undo.ok);
    expectEq("text undo restores snap1", core.getSnapshot(0), snap1);

    const auto redo = core.applyDelta(savejson::stringify(r2.delta, 0));
    expectTrue("text redo ok", redo.ok);
    expectEq("text redo restores r2", redo.document["text"].get<std::string>(), "alpha\nBETA_1\nBETA_2\ngamma\n");
}

void testCAbiAndLocaleParity() {
    const char* prevLocale = std::setlocale(LC_NUMERIC, nullptr);
    const std::string savedLocale = prevLocale != nullptr ? prevLocale : "C";
    (void)std::setlocale(LC_NUMERIC, "de_DE.UTF-8");

    UniqueExtraHandle badHandle(nt_extra_create("not_a_kind", 10));
    expectTrue("invalid kind returns null", badHandle == nullptr);

    UniqueExtraHandle handle(nt_extra_create("sketch", 6));
    expectTrue("sketch alias creates handle", handle != nullptr);
    expectTrue("not disposed initially", nt_extra_is_disposed(handle.get()) == 0);

    const std::string seed = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const std::string op = R"({"op":"setCanvas","width":1280.5,"height":720.25})";
    const nt_doc_status_t st = nt_extra_apply_op(handle.get(), op.data(), op.size(), seed.data(), seed.size(), 0);
    expectTrue("c_abi setCanvas ok under de_DE", st == NT_DOC_OK);
    const std::string outJson(nt_extra_last_output_ptr(handle.get()), nt_extra_last_output_len(handle.get()));
    expectTrue("locale-independent decimal dot", outJson.find("1280.5") != std::string::npos);

    nt_extra_dispose(handle.get());
    nt_extra_dispose(handle.get()); // idempotent
    expectTrue("disposed after dispose", nt_extra_is_disposed(handle.get()) == 1);
    const nt_doc_status_t postDispose = nt_extra_get_snapshot(handle.get(), 0);
    expectTrue("post-dispose returns NT_DOC_ERR_DISPOSED", postDispose == NT_DOC_ERR_DISPOSED);

    (void)std::setlocale(LC_NUMERIC, savedLocale.c_str());
}

} // namespace

int main() {
    const std::vector<std::pair<const char*, void (*)()>> tests = {
        {"testPatchEngineJsonAndUnifiedDiff", testPatchEngineJsonAndUnifiedDiff},
        {"testSketchCore", testSketchCore},
        {"testApplicationCore", testApplicationCore},
        {"testJsScriptCore", testJsScriptCore},
        {"testGameCore", testGameCore},
        {"testModel3dCore", testModel3dCore},
        {"testTextDocumentCore", testTextDocumentCore},
        {"testCAbiAndLocaleParity", testCAbiAndLocaleParity},
    };
    for (const auto& [name, fn] : tests) {
        try {
            fn();
        } catch (const std::exception& ex) {
            std::cerr << "EXCEPTION in " << name << ": " << ex.what() << '\n';
            ++gFailures;
        }
    }

    if (gFailures > 0) {
        std::cerr << gFailures << " failure(s) in tst_extra_cores\n";
        return 1;
    }
    std::cout << "tst_extra_cores: all tests passed\n";
    return 0;
}
