import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  NT_DOC_STATUS,
  applyExtraDelta,
  applyJsonPatch,
  applyUnifiedDiff,
  computeJsonPatch,
  computeUnifiedDiff,
  createExtraHandle,
  evaluateExtraBatch,
  evaluateExtraOp,
  invertUnifiedDiff,
  loadExtraCore,
  loadExtraWasmCore,
  type DocumentCoreCallResult,
  type ExtraCoreModule,
  type ExtraDocumentHandle,
  type ExtraDocumentKindInput,
} from "../src/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../../..");
const NAPI_ADDON_PATH = resolve(
  REPO_ROOT,
  "native/document-cores/build/nodetool_document_cores_napi.node"
);
const EXTRA_CLI_PATH = resolve(
  REPO_ROOT,
  "native/document-cores/build/document_cores_extra_cli"
);
const REQUIRE_NATIVE_CORES = process.env.NODETOOL_REQUIRE_NATIVE_CORES === "1";
const HAS_NAPI_ADDON = existsSync(NAPI_ADDON_PATH);
const HAS_NATIVE_TARGETS = existsSync(EXTRA_CLI_PATH) && HAS_NAPI_ADDON;
const RUN_NATIVE_TARGETS = HAS_NATIVE_TARGETS || REQUIRE_NATIVE_CORES;
const RUN_NAPI_CHECKS = HAS_NAPI_ADDON || REQUIRE_NATIVE_CORES;

type ExtraCliCommand =
  | { action: "create"; kind: ExtraDocumentKindInput; initialJson?: string }
  | { action: "init"; initialJson: string }
  | { action: "applyOp"; opJson: string; idSeed: string; batchOpIndex: number }
  | { action: "applyBatch"; opsJson: string; idSeed: string }
  | { action: "applyDelta"; deltaJson: string }
  | { action: "getSnapshot"; indent: number }
  | { action: "applyJsonPatch"; docJson: string; patchJson: string }
  | { action: "computeJsonPatch"; beforeJson: string; afterJson: string }
  | { action: "applyUnifiedDiff"; beforeText: string; diffText: string }
  | { action: "computeUnifiedDiff"; beforeText: string; afterText: string; contextLines?: number }
  | { action: "invertUnifiedDiff"; diffText: string }
  | { action: "dispose" }
  | { action: "setLocale"; locale: string };

interface CliResult {
  status: number;
  json?: string;
  disposed?: boolean;
  applied?: string;
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function sha256MintOracle(idSeed: string, batchOpIndex: number, mintOrdinal: number): string {
  return sha256Hex(`${idSeed}:${batchOpIndex}:${mintOrdinal}`).slice(0, 32);
}

function runStaticExtraCli(commands: readonly ExtraCliCommand[]): CliResult[] {
  const stdout = execFileSync(EXTRA_CLI_PATH, [], {
    input: JSON.stringify(commands),
    encoding: "utf8",
  });
  return JSON.parse(stdout) as CliResult[];
}

function runCommandsOnExtraModule(
  core: ExtraCoreModule,
  commands: readonly ExtraCliCommand[]
): CliResult[] {
  let handle: ExtraDocumentHandle | null = null;
  const results: CliResult[] = [];
  try {
    for (const cmd of commands) {
      if (cmd.action === "setLocale") {
        results.push({ status: NT_DOC_STATUS.OK, applied: "js" });
        continue;
      }
      if (cmd.action === "create") {
        handle?.dispose();
        handle = core.createExtraHandle(cmd.kind, cmd.initialJson);
        results.push({ status: NT_DOC_STATUS.OK, json: '{"ok":true}' });
        continue;
      }
      if (cmd.action === "dispose") {
        handle?.dispose();
        results.push({
          status: NT_DOC_STATUS.OK,
          json: '{"ok":true}',
          disposed: handle?.isDisposed() ?? true,
        });
        continue;
      }
      let res: DocumentCoreCallResult;
      switch (cmd.action) {
        case "init":
          res = handle!.getSnapshot(0);
          break;
        case "applyOp":
          res = handle!.applyOp(cmd.opJson, cmd.idSeed, cmd.batchOpIndex);
          break;
        case "applyBatch":
          res = handle!.applyBatch(cmd.opsJson, cmd.idSeed);
          break;
        case "applyDelta":
          res = handle!.applyDelta(cmd.deltaJson);
          break;
        case "getSnapshot":
          res = handle!.getSnapshot(cmd.indent);
          break;
        case "applyJsonPatch":
          res = core.applyJsonPatch(cmd.docJson, cmd.patchJson);
          break;
        case "computeJsonPatch":
          res = core.computeJsonPatch(cmd.beforeJson, cmd.afterJson);
          break;
        case "applyUnifiedDiff":
          res = core.applyUnifiedDiff(cmd.beforeText, cmd.diffText);
          break;
        case "computeUnifiedDiff":
          res = core.computeUnifiedDiff(cmd.beforeText, cmd.afterText, cmd.contextLines ?? 3);
          break;
        case "invertUnifiedDiff":
          res = core.invertUnifiedDiff(cmd.diffText);
          break;
      }
      results.push({ status: res.status, json: res.json });
    }
  } finally {
    handle?.dispose();
  }
  return results;
}

function assertThreeTargetParity(
  staticRes: readonly CliResult[],
  napiRes: readonly CliResult[],
  wasmRes: readonly CliResult[],
  commands: readonly ExtraCliCommand[]
): void {
  expect(napiRes.length).toBe(staticRes.length);
  expect(wasmRes.length).toBe(staticRes.length);
  for (let i = 0; i < commands.length; i += 1) {
    const cmd = commands[i];
    if (cmd.action === "setLocale" || cmd.action === "create") {
      continue;
    }
    expect(napiRes[i].status, `N-API status mismatch at step ${i} (${cmd.action})`).toBe(
      staticRes[i].status
    );
    expect(wasmRes[i].status, `WASM status mismatch at step ${i} (${cmd.action})`).toBe(
      staticRes[i].status
    );
    expect(napiRes[i].json, `N-API JSON mismatch at step ${i} (${cmd.action})`).toBe(
      staticRes[i].json
    );
    expect(wasmRes[i].json, `WASM JSON mismatch at step ${i} (${cmd.action})`).toBe(
      staticRes[i].json
    );
  }
}

describe("Phase 5 extra cores three-target equivalence (static C++20 vs N-API vs WASM)", () => {
  it("matches byte-for-byte across all 6 document kinds, base64 rejection, idSeed determinism, batch rollback, and de_DE.UTF-8 locale", async () => {
    const wasmCore = await loadExtraWasmCore();
    expect(wasmCore.backend).toBe("wasm");

    const seed = "0123456789abcdef0123456789abcdef";
    const layer1 = sha256MintOracle(seed, 0, 0);
    const layer2 = sha256MintOracle(seed, 1, 0);
    const blobRef1 = `ntlayer:${sha256Hex("raster-layer-1-bytes")}`;
    const blobRef2 = `ntlayer:${sha256Hex("raster-layer-2-bytes")}`;

    const appOp1 = sha256MintOracle(seed, 0, 0);
    const appVar1 = sha256MintOracle(seed, 1, 0);
    const appRes1 = sha256MintOracle(seed, 2, 0);

    const gameEnt1 = sha256MintOracle(seed, 0, 0);
    const gameDup1 = sha256MintOracle(seed, 1, 0);

    const m3dObj1 = sha256MintOracle(seed, 0, 0);
    const m3dModel1 = sha256MintOracle(seed, 1, 0);

    const opCmd = (op: Record<string, unknown>, batchOpIndex: number): ExtraCliCommand => ({
      action: "applyOp",
      opJson: JSON.stringify(op),
      idSeed: seed,
      batchOpIndex,
    });

    const commands: ExtraCliCommand[] = [
      { action: "setLocale", locale: "de_DE.UTF-8" },

      // ── 1. Sketch (image_document) via "sketch" alias ──
      { action: "create", kind: "sketch" },
      // Reject inline base64 data URL
      opCmd(
        {
          op: "addLayer",
          layer: { name: "Bad", type: "raster", data: "data:image/png;base64,iVBORw0KGgo=" },
        },
        0
      ),
      // Valid layer 1 & layer 2 with minted IDs and ntlayer:<sha256>
      opCmd({ op: "addLayer", layer: { name: "Base", type: "raster", blobRef: blobRef1 } }, 0),
      opCmd({ op: "addLayer", layer: { name: "Overlay", type: "raster", parentId: layer1 } }, 1),
      // Reject inline base64 in setLayerBlobRef
      opCmd({ op: "setLayerBlobRef", layerId: layer2, blobRef: "data:image/webp;base64,AAA" }, 2),
      // Valid setLayerBlobRef via 12-char hex prefix
      opCmd(
        {
          op: "setLayerBlobRef",
          layerId: layer2.slice(0, 12),
          blobRef: blobRef2,
          contentBounds: { x: 0, y: 0, width: 512.5, height: 256.25 },
        },
        3
      ),
      // Atomic batch with float values under de_DE.UTF-8
      {
        action: "applyBatch",
        opsJson: JSON.stringify([
          { op: "setLayerVisibility", layerId: layer1.slice(0, 12), visible: false },
          { op: "setLayerOpacity", layerId: layer2, opacity: 0.75 },
          { op: "setLayerBlendMode", layerId: layer2, blendMode: "screen" },
          { op: "setLayerTransform", layerId: layer2, transform: { x: 10.5, y: -3.25, rotation: 15.5 } },
          { op: "setCanvas", width: 1920, height: 1080, backgroundColor: "#0a0a0a" },
          { op: "upsertLayerBinding", binding: { layerId: layer1, kind: "text-to-image", prompt: "sky" } },
          { op: "setSketchSetup", setup: { stage: "review", brief: "sunset" } },
        ]),
        idSeed: seed,
      },
      // Failing batch rolls back cleanly with failedIndex=1
      {
        action: "applyBatch",
        opsJson: JSON.stringify([
          { op: "setCanvas", width: 500 },
          { op: "removeLayer", layerId: "missing_layer" },
        ]),
        idSeed: seed,
      },
      opCmd({ op: "reorderLayers", orderedLayerIds: [layer2, layer1] }, 4),
      opCmd({ op: "setMaskLayer", layerId: layer2 }, 5),
      opCmd({ op: "removeLayer", layerId: layer1, cascadeChildren: false }, 6),
      { action: "getSnapshot", indent: 0 },

      // ── 2. Application ──
      { action: "create", kind: "application" },
      opCmd({ op: "addOperation", operation: { name: "Gen", workflowId: "wf_1" } }, 0),
      opCmd({ op: "addVariable", variable: { name: "topic", scope: "user", persist: true, default: "cats" } }, 1),
      opCmd({ op: "addResource", resource: { name: "Media", kind: "asset", scope: { projectId: "default" } } }, 2),
      opCmd({ op: "updateOperation", operationId: appOp1.slice(0, 12), patch: { policy: "queue", timeoutMs: 4500.5 } }, 3),
      opCmd({ op: "updateVariable", variableId: appVar1.slice(0, 12), patch: { default: "dogs" } }, 4),
      opCmd({ op: "updateResource", resourceId: appRes1, patch: { operations: ["read", "create"] } }, 5),
      opCmd({ op: "setUiRootProps", props: { title: "Demo App", pad: 12.5 } }, 6),
      opCmd({ op: "upsertUiNode", node: { type: "Text", props: { id: "n1", text: "Hello" } } }, 7),
      opCmd({ op: "upsertUiNode", node: { type: "Button", props: { id: "n2", label: "Run" } } }, 8),
      opCmd({ op: "moveUiNode", nodeId: "n2", toIndex: 0 }, 9),
      opCmd({ op: "setAppMeta", name: "App v2", description: "Headless", presentation: "chat", theme: { id: "slate" } }, 10),
      { action: "getSnapshot", indent: 0 },

      // ── 3. JsScript ──
      { action: "create", kind: "jsscript" },
      opCmd({ op: "setCode", code: "const a = 1;\nconst b = 2;\nemit('sum', a + b);\n" }, 0),
      opCmd({ op: "patchCodeRange", startOffset: 10, endOffset: 11, insertText: "100" }, 1),
      opCmd({ op: "upsertInputPort", port: { name: "x", type: "int" } }, 2),
      opCmd({ op: "upsertOutputPort", port: { name: "sum", type: "int" } }, 3),
      opCmd({ op: "upsertTestCase", test: { name: "basic", inputs: { x: 1 }, expect: { sum: 102 } } }, 4),
      opCmd({ op: "setTimeoutSeconds", timeoutSeconds: 45.5 }, 5),
      opCmd({ op: "setSecrets", secrets: ["OPENAI_API_KEY"] }, 6),
      opCmd({ op: "setPalette", palette: { category: "Math" } }, 7),
      opCmd({ op: "setJsScriptMeta", description: "Adds numbers" }, 8),
      { action: "getSnapshot", indent: 0 },

      // ── 4. Game ──
      { action: "create", kind: "game" },
      opCmd({ op: "add_entity", scene_id: "main", entity: { name: "Hero", transform2d: { x: 1.5, y: 2.25 } } }, 0),
      opCmd({ op: "duplicate_entity", entity_id: gameEnt1.slice(0, 12), offset: { x: 10.5, y: -0.25 } }, 1),
      opCmd({ op: "add_behavior", entity_id: gameEnt1, behavior: { kind: "script", source: "return 1" } }, 2),
      opCmd({ op: "set_script", entity_id: gameEnt1, index: 0, source: "return 2", max_commands: 100 }, 3),
      opCmd({ op: "set_script_params", entity_id: gameEnt1, index: 0, values: { speed: 5.5 } }, 4),
      opCmd({ op: "set_lighting", scene_id: "main", lighting: { ambient: 0.25, points: [] } }, 5),
      opCmd({ op: "add_light", scene_id: "main", light: { x: 0, y: 5, intensity: 1.5 } }, 6),
      opCmd({ op: "add_background", scene_id: "main", background: { id: "sky", parallax: 0.2 } }, 7),
      opCmd({ op: "set_effects", effects: [{ kind: "bloom", strength: 0.5 }], hud_effect_order: "afterEffects" }, 8),
      opCmd({ op: "bind_asset", slot: "hero", binding: { assetId: "asset_hero" } }, 9),
      opCmd({ op: "set_prefab", prefab_id: "coin", prefab: { name: "Coin", transform2d: { x: 0, y: 0 } } }, 10),
      opCmd({ op: "instantiate_prefab", scene_id: "main", prefab_id: "coin", transform: { x: 50, y: 25 } }, 11),
      opCmd({ op: "move_entity", entity_id: gameDup1, to_index: 0 }, 12),
      opCmd({ op: "set_game", pixels_per_unit: 32.5 }, 13),
      opCmd({ op: "set_audio", mixer: { master: 0.8 } }, 14),
      opCmd({ op: "set_performance", performance: { targetFps: 60 } }, 15),
      { action: "getSnapshot", indent: 0 },

      // ── 5. Model3d ──
      { action: "create", kind: "model3d" },
      opCmd({ op: "add_object", kind: "box", name: "Crate", position: [1.5, 2.25, -3.75] }, 0),
      opCmd({ op: "add_model", model: "asset_glb_1", name: "Avatar", height: 1.75 }, 1),
      opCmd({ op: "set_transform", target: "crate", position: [4, 5, 6], scale: [1.25, 1.25, 1.25] }, 2),
      opCmd({ op: "set_material_color", target: m3dObj1.slice(0, 12), color: "#33aaee" }, 3),
      opCmd({ op: "set_visibility", target: m3dObj1, visible: false }, 4),
      opCmd({ op: "set_figure", target: m3dModel1, body: "neutral", pose: "idle", height: 1.8 }, 5),
      opCmd({ op: "pose_figure", target: m3dModel1, joints: { head: [0, 15, 0] } }, 6),
      opCmd({ op: "key_figure_pose", target: m3dModel1, atMs: 500, pose: "wave" }, 7),
      opCmd({ op: "set_camera", target: m3dObj1, lookAt: [0, 1, 0], fov: 45.5 }, 8),
      opCmd({ op: "select_object", target: "avatar" }, 9),
      opCmd({ op: "rename_object", target: "crate", name: "WoodenCrate" }, 10),
      { action: "getSnapshot", indent: 0 },

      // ── 6. Text-Document ──
      { action: "create", kind: "text-document" },
      opCmd({ op: "replaceText", text: "line 1\n🚀 line 2\nline 3\n" }, 0),
      opCmd({ op: "replaceLines", startLine: 1, endLine: 2, lines: ["✨ updated 2", "inserted 2b"] }, 1),
      opCmd({ op: "insertText", offset: 6, text: "!" }, 2),
      opCmd({ op: "deleteRange", startOffset: 6, endOffset: 7 }, 3),
      { action: "getSnapshot", indent: 0 },

      // ── 7. Patch engine (RFC 6902 + Unified Diff) ──
      {
        action: "computeJsonPatch",
        beforeJson: JSON.stringify({ "a/b": 1, "c~d": [1, 2], keep: true }),
        afterJson: JSON.stringify({ "a/b": 2.5, "c~d": [1, 2, 3], added: "ok", keep: true }),
      },
      {
        action: "applyJsonPatch",
        docJson: JSON.stringify({ "a/b": 1, "c~d": [1, 2] }),
        patchJson: JSON.stringify([
          { op: "test", path: "/a~1b", value: 1 },
          { op: "replace", path: "/a~1b", value: 9.25 },
          { op: "add", path: "/c~0d/-", value: 99 },
        ]),
      },
      {
        action: "computeUnifiedDiff",
        beforeText: "alpha\nbeta\ngamma",
        afterText: "alpha\nBETA\ngamma\n",
        contextLines: 2,
      },
      { action: "dispose" },
      { action: "getSnapshot", indent: 0 },
    ];

    const wasmRes = runCommandsOnExtraModule(wasmCore, commands);

    if (RUN_NATIVE_TARGETS) {
      expect(existsSync(EXTRA_CLI_PATH)).toBe(true);
      expect(existsSync(NAPI_ADDON_PATH)).toBe(true);
      const napiCore = await loadExtraCore({ napiPath: NAPI_ADDON_PATH });
      expect(napiCore.backend).toBe("napi");

      const staticRes = runStaticExtraCli(commands);
      const napiRes = runCommandsOnExtraModule(napiCore, commands);

      assertThreeTargetParity(staticRes, napiRes, wasmRes, commands);
    }

    // Spot-check key invariants in parsed output.
    const badBase64Env = JSON.parse(wasmRes[2].json ?? "{}") as { ok: boolean; error?: { code: string } };
    expect(badBase64Env.ok).toBe(false);
    expect(badBase64Env.error?.code).toBe("inline_base64_rejected");

    const badBlobEnv = JSON.parse(wasmRes[5].json ?? "{}") as { ok: boolean; error?: { code: string } };
    expect(badBlobEnv.ok).toBe(false);
    expect(badBlobEnv.error?.code).toBe("inline_base64_rejected");

    const failedBatchEnv = JSON.parse(wasmRes[8].json ?? "{}") as {
      ok: boolean;
      error?: { failedIndex?: number };
    };
    expect(failedBatchEnv.ok).toBe(false);
    expect(failedBatchEnv.error?.failedIndex).toBe(1);

    // Post-dispose check.
    expect(wasmRes.at(-1)?.status).toBe(NT_DOC_STATUS.ERR_DISPOSED);
  });

  it("round-trips undo/redo deltas, unified diffs, and RFC 6902 patches identically across N-API and WASM", async () => {
    const optsNapi = { napiPath: NAPI_ADDON_PATH };
    const optsWasm = { preferBackend: "wasm" as const };
    const seed = "abcdef0123456789abcdef0123456789";

    if (RUN_NAPI_CHECKS) {
      expect(existsSync(NAPI_ADDON_PATH)).toBe(true);
    }

    // Text-document unified-diff undo/redo round-trip.
    const initialTextDoc = JSON.stringify({ text: "first\nsecond\nthird" });
    const textOp = JSON.stringify({
      op: "replaceLines",
      startLine: 1,
      endLine: 2,
      lines: ["SECOND_A", "SECOND_B"],
    });
    const wasmStep = await evaluateExtraOp("text-document", initialTextDoc, textOp, seed, 0, optsWasm);
    if (RUN_NAPI_CHECKS) {
      const napiStep = await evaluateExtraOp("text-document", initialTextDoc, textOp, seed, 0, optsNapi);
      expect(napiStep).toEqual(wasmStep);
    }

    const parsedStep = JSON.parse(wasmStep.json) as {
      ok: boolean;
      document: { text: string };
      delta: { unifiedDiff: string };
      inverseDelta: { unifiedDiff: string };
    };
    expect(parsedStep.ok).toBe(true);
    expect(parsedStep.document.text).toBe("first\nSECOND_A\nSECOND_B\nthird");

    const undoneWasm = await applyExtraDelta(
      "text-document",
      JSON.stringify(parsedStep.document),
      JSON.stringify(parsedStep.inverseDelta),
      optsWasm
    );
    if (RUN_NAPI_CHECKS) {
      const undoneNapi = await applyExtraDelta(
        "text-document",
        JSON.stringify(parsedStep.document),
        JSON.stringify(parsedStep.inverseDelta),
        optsNapi
      );
      expect(undoneNapi).toEqual(undoneWasm);
    }
    expect((JSON.parse(undoneWasm.json) as { document: { text: string } }).document.text).toBe(
      "first\nsecond\nthird"
    );

    // Unified diff invert + apply round-trip.
    const diffResWasm = await computeUnifiedDiff("a\nb", "a\nB\n", 1, optsWasm);
    if (RUN_NAPI_CHECKS) {
      const diffRes = await computeUnifiedDiff("a\nb", "a\nB\n", 1, optsNapi);
      expect(diffRes).toEqual(diffResWasm);
    }
    const { unifiedDiff } = JSON.parse(diffResWasm.json) as { unifiedDiff: string };

    const invResWasm = await invertUnifiedDiff(unifiedDiff, optsWasm);
    if (RUN_NAPI_CHECKS) {
      const invRes = await invertUnifiedDiff(unifiedDiff, optsNapi);
      expect(invRes).toEqual(invResWasm);
    }
    const { inverseDiff } = JSON.parse(invResWasm.json) as { inverseDiff: string };

    const backWasm = await applyUnifiedDiff("a\nB\n", inverseDiff, optsWasm);
    if (RUN_NAPI_CHECKS) {
      const backNapi = await applyUnifiedDiff("a\nB\n", inverseDiff, optsNapi);
      expect(backNapi).toEqual(backWasm);
    }
    expect((JSON.parse(backWasm.json) as { text: string }).text).toBe("a\nb");

    // RFC 6902 JSON Patch compute + apply + inverse round-trip.
    const docBefore = JSON.stringify({ title: "v1", items: [1, 2, 3], nested: { flag: false } });
    const docAfter = JSON.stringify({ title: "v2", items: [1, 4, 3, 5], nested: { flag: true } });
    const patchWasm = await computeJsonPatch(docBefore, docAfter, optsWasm);
    if (RUN_NAPI_CHECKS) {
      const patchNapi = await computeJsonPatch(docBefore, docAfter, optsNapi);
      expect(patchNapi).toEqual(patchWasm);
    }
    const { patch } = JSON.parse(patchWasm.json) as { patch: unknown[] };

    const appliedWasm = await applyJsonPatch(docBefore, JSON.stringify(patch), optsWasm);
    if (RUN_NAPI_CHECKS) {
      const appliedNapi = await applyJsonPatch(docBefore, JSON.stringify(patch), optsNapi);
      expect(appliedNapi).toEqual(appliedWasm);
    }
    const appliedEnv = JSON.parse(appliedWasm.json) as {
      ok: boolean;
      document: unknown;
      inversePatch: unknown[];
    };
    expect(appliedEnv.ok).toBe(true);
    expect(appliedEnv.document).toEqual(JSON.parse(docAfter));

    const revertedWasm = await applyJsonPatch(
      JSON.stringify(appliedEnv.document),
      JSON.stringify(appliedEnv.inversePatch),
      optsWasm
    );
    if (RUN_NAPI_CHECKS) {
      const revertedNapi = await applyJsonPatch(
        JSON.stringify(appliedEnv.document),
        JSON.stringify(appliedEnv.inversePatch),
        optsNapi
      );
      expect(revertedNapi).toEqual(revertedWasm);
    }
    expect((JSON.parse(revertedWasm.json) as { document: unknown }).document).toEqual(
      JSON.parse(docBefore)
    );

    // Handle lifecycle idempotency across N-API and WASM.
    const lifecycleTargets = RUN_NAPI_CHECKS ? [optsNapi, optsWasm] : [optsWasm];
    for (const opts of lifecycleTargets) {
      const h = await createExtraHandle("image_document", undefined, opts);
      expect(h.isDisposed()).toBe(false);
      const batch = await evaluateExtraBatch(
        "jsscript",
        "",
        JSON.stringify([{ op: "setCode", code: "emit('a', 1);" }]),
        seed,
        opts
      );
      expect(batch.status).toBe(NT_DOC_STATUS.OK);
      h.dispose();
      h.dispose();
      expect(h.isDisposed()).toBe(true);
      expect(h.getSnapshot(0).status).toBe(NT_DOC_STATUS.ERR_DISPOSED);
    }
  });
});
