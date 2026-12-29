import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  NT_DOC_STATUS,
  applyStoryboardDelta,
  createStoryboardHandle,
  evaluateStoryboardBatch,
  evaluateStoryboardOp,
  loadStoryboardCore,
  loadStoryboardWasmCore,
  type DocumentCoreCallResult,
  type StoryboardCoreModule,
} from "../src/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../../..");
const NAPI_ADDON_PATH = resolve(
  REPO_ROOT,
  "native/document-cores/build/nodetool_document_cores_napi.node"
);
const STORYBOARD_CLI_PATH = resolve(
  REPO_ROOT,
  "native/document-cores/build/document_cores_storyboard_cli"
);
const REQUIRE_NATIVE_CORES = process.env.NODETOOL_REQUIRE_NATIVE_CORES === "1";
const HAS_NAPI_ADDON = existsSync(NAPI_ADDON_PATH);
const HAS_NATIVE_TARGETS = existsSync(STORYBOARD_CLI_PATH) && HAS_NAPI_ADDON;
const RUN_NATIVE_TARGETS = HAS_NATIVE_TARGETS || REQUIRE_NATIVE_CORES;
const RUN_NAPI_CHECKS = HAS_NAPI_ADDON || REQUIRE_NATIVE_CORES;

type StoryboardCliCommand =
  | { action: "init"; initialJson: string }
  | { action: "applyOp"; opJson: string; idSeed: string; batchOpIndex: number }
  | { action: "applyBatch"; opsJson: string; idSeed: string }
  | { action: "applyDelta"; deltaJson: string }
  | { action: "getSnapshot"; indent: number }
  | { action: "dispose" }
  | { action: "setLocale"; locale: string };

interface CliResult {
  status: number;
  json?: string;
  disposed?: boolean;
  applied?: string;
}

function sha256MintOracle(idSeed: string, batchOpIndex: number, mintOrdinal: number): string {
  return createHash("sha256")
    .update(`${idSeed}:${batchOpIndex}:${mintOrdinal}`)
    .digest("hex")
    .slice(0, 32);
}

function runStaticStoryboardCli(commands: readonly StoryboardCliCommand[]): CliResult[] {
  const stdout = execFileSync(STORYBOARD_CLI_PATH, [], {
    input: JSON.stringify(commands),
    encoding: "utf8",
  });
  return JSON.parse(stdout) as CliResult[];
}

function runCommandsOnStoryboardModule(
  core: StoryboardCoreModule,
  commands: readonly StoryboardCliCommand[]
): CliResult[] {
  const handle = core.createStoryboardHandle();
  const results: CliResult[] = [];
  try {
    for (const cmd of commands) {
      if (cmd.action === "setLocale") {
        results.push({ status: NT_DOC_STATUS.OK, applied: "js" });
        continue;
      }
      if (cmd.action === "dispose") {
        handle.dispose();
        results.push({
          status: NT_DOC_STATUS.OK,
          json: '{"ok":true}',
          disposed: handle.isDisposed(),
        });
        continue;
      }
      let res: DocumentCoreCallResult;
      switch (cmd.action) {
        case "init":
          res = handle.getSnapshot(0);
          break;
        case "applyOp":
          res = handle.applyOp(cmd.opJson, cmd.idSeed, cmd.batchOpIndex);
          break;
        case "applyBatch":
          res = handle.applyBatch(cmd.opsJson, cmd.idSeed);
          break;
        case "applyDelta":
          res = handle.applyDelta(cmd.deltaJson);
          break;
        case "getSnapshot":
          res = handle.getSnapshot(cmd.indent);
          break;
      }
      results.push({ status: res.status, json: res.json });
    }
  } finally {
    handle.dispose();
  }
  return results;
}

describe("Storyboard core three-target equivalence (static C++20 vs N-API vs WASM)", () => {
  it("produces byte-identical outcomes across all 45 canonical storyboard ops, idSeed determinism, batch rollback, and de_DE.UTF-8 locale", async () => {
    const wasmCore = await loadStoryboardWasmCore();
    expect(wasmCore.backend).toBe("wasm");

    const seed = "0123456789abcdef0123456789abcdef";
    const mintedShot1 = sha256MintOracle(seed, 0, 0);
    const mintedShot2 = sha256MintOracle(seed, 1, 0);
    const mintedDupShot = sha256MintOracle(seed, 2, 0);
    const mintedScene2 = sha256MintOracle(seed, 8, 0);
    const mintedShot4 = sha256MintOracle(seed, 8, 1);
    const mintedLegacyScene = sha256MintOracle(seed, 8, 2);

    const opCmd = (op: Record<string, unknown>, batchOpIndex: number): StoryboardCliCommand => ({
      action: "applyOp",
      opJson: JSON.stringify(op),
      idSeed: seed,
      batchOpIndex,
    });

    const commands: StoryboardCliCommand[] = [
      { action: "setLocale", locale: "de_DE.UTF-8" },

      // 0-2: addShot, insertShot, duplicateShot
      opCmd({ op: "addShot" }, 0),
      opCmd({ op: "insertShot", afterShotId: mintedShot1 }, 1),
      opCmd({ op: "duplicateShot", shotId: mintedShot2 }, 2),

      // 3-7: patchShotField (text, camera, duration float under de_DE.UTF-8, render_mode, production.references), updateShot, setShotStatus, applyShotDraft
      opCmd({ op: "patchShotField", shotId: mintedShot1.slice(0, 12), field: "action", value: "Hero enters" }, 3),
      opCmd({ op: "patchShotField", shotId: mintedShot1, field: "camera.framing", value: "medium" }, 4),
      opCmd({ op: "patchShotField", shotId: mintedShot1, field: "duration_seconds", value: 3.75 }, 5),
      opCmd(
        {
          op: "patchShotField",
          shotId: mintedShot1,
          field: "production.references",
          value: [{ uri: "asset://asset_ref_full_id", name: "Lookbook" }],
        },
        6
      ),
      opCmd(
        {
          op: "updateShot",
          shotId: mintedShot2,
          patch: { action: "Cut to close-up", still_model: { id: "flux", provider: "fal", extra_ignored: true } },
        },
        7
      ),

      // 8: createScene (materializes legacy scene + screenplay + scene2 + shot4 deterministically)
      opCmd({ op: "createScene", slugline: "INT. STUDIO - NIGHT", lighting: "moody" }, 8),
      // 9: updateScene
      opCmd({ op: "updateScene", sceneId: mintedLegacyScene, patch: { slugline: "EXT. STREET - DAY", lighting: "bright" } }, 9),
      // 10: moveShot + 11: nudgeShot + 12: reorderShots (valid + invalid split)
      opCmd({ op: "moveShot", shotId: mintedDupShot, sceneId: mintedScene2, position: 0 }, 10),
      opCmd({ op: "nudgeShot", shotId: mintedDupShot, direction: 1 }, 11),
      opCmd({ op: "reorderShots", orderedIds: [mintedShot2, mintedShot1, mintedShot4, mintedDupShot] }, 12),
      opCmd({ op: "reorderShots", orderedIds: [mintedShot4, mintedShot1, mintedDupShot, mintedShot2] }, 13),

      // 14-16: applyShotDraft, setShotStatus, upsertShot
      opCmd(
        {
          op: "applyShotDraft",
          shotId: mintedShot2,
          patch: { notes: "Keep eyes sharp", slug: "CLOSEUP" },
          sceneId: mintedScene2,
          lighting: "soft blue",
        },
        14
      ),
      opCmd({ op: "setShotStatus", shotId: mintedShot1, status: "failed", failureReason: "Timeout" }, 15),
      opCmd(
        {
          op: "upsertShot",
          shot: { type: "shot", id: "upserted_shot", index: 4, action: "Insert card", status: "planned", scene_id: mintedScene2 },
        },
        16
      ),

      // 17-26: Media ops (assignShotMedia, setShotKeyframe, appendShotKeyframeVersion, acceptShotKeyframeVersion,
      // setShotClip, appendShotClipVersion, acceptShotClipVersion, removeShotVersion, setShotClipEdits, setShotTakeNotes)
      opCmd({ op: "assignShotMedia", shotId: mintedShot1, mediaKind: "image", assetId: "img_1" }, 17),
      opCmd({ op: "setShotKeyframe", shotId: mintedShot1, keyframe: { type: "image", asset_id: "img_2", uri: "asset://img_2" } }, 18),
      opCmd({ op: "appendShotKeyframeVersion", shotId: mintedShot1, keyframe: { type: "image", asset_id: "img_3", uri: "asset://img_3" } }, 19),
      opCmd({ op: "acceptShotKeyframeVersion", shotId: mintedShot1, versionIndex: 0 }, 20),
      opCmd({ op: "removeShotVersion", shotId: mintedShot1, mediaKind: "image", index: 2 }, 21),
      opCmd(
        {
          op: "setShotClip",
          shotId: mintedShot1,
          clip: { type: "video", asset_id: "vid_1", uri: "asset://vid_1", waits_for_pick: true },
          clipEdits: [],
        },
        22
      ),
      opCmd(
        {
          op: "appendShotClipVersion",
          shotId: mintedShot1,
          clip: {
            type: "video",
            asset_id: "vid_2",
            uri: "asset://vid_2",
            covers: [
              { shot_id: mintedShot1, start_seconds: 0, end_seconds: 3.5 },
              { shot_id: mintedShot4, start_seconds: 3.5, end_seconds: 7.25 },
            ],
          },
        },
        23
      ),
      opCmd({ op: "acceptShotClipVersion", shotId: mintedShot1, versionIndex: 1 }, 24),
      opCmd(
        {
          op: "setShotClipEdits",
          shotId: mintedShot1,
          clipEdits: [
            {
              id: "ed1",
              base_asset_id: "vid_2",
              start_seconds: 0.5,
              end_seconds: 1.5,
              frame_seconds: 1.0,
              comment: "Fix hand",
              marks: [],
              status: "open",
              created_by: "user",
            },
          ],
        },
        25
      ),
      opCmd(
        {
          op: "setShotTakeNotes",
          shotId: mintedShot1,
          takeNotes: [
            {
              id: "tn1",
              take_asset_id: "vid_2",
              seconds: 1.25,
              text: "Good pacing",
              marks: [],
              created_by: "user",
            },
          ],
        },
        26
      ),

      // 27-31: Beats (setBeats, addBeat, updateBeat, moveBeat, removeBeat)
      opCmd(
        {
          op: "setBeats",
          beats: [
            { id: "b1", label: "Hook", line: "Opening hook", shot_id: mintedShot1 },
            { id: "b2", label: "Middle", line: "Rising action", shot_id: mintedShot4 },
          ],
        },
        27
      ),
      opCmd({ op: "addBeat", beat: { id: "b3", label: "Tag", line: "Outro beat" }, index: 1 }, 28),
      opCmd({ op: "updateBeat", beatId: "b1", patch: { line: "Sharp hook", duration_seconds: 4.25 } }, 29),
      opCmd({ op: "moveBeat", beatId: "b3", toIndex: 2 }, 30),
      opCmd({ op: "removeBeat", beatId: "b3" }, 31),

      // 32-34: Entities & style presets
      opCmd({ op: "setEntityIds", entityIds: ["char_a", "style_old"] }, 32),
      opCmd({ op: "toggleShotEntity", shotId: mintedShot1, entityId: "char_a" }, 33),
      opCmd(
        {
          op: "setStylePreset",
          entityId: "style_new",
          styleDescriptor: "Anamorphic warm",
          replacedStyleEntityIds: ["style_old"],
        },
        34
      ),

      // 35-38: One-take & scene clips
      opCmd(
        {
          op: "setOneTake",
          oneTake: { prompt: "Single tracking shot", duration_seconds: 10.5, model: { id: "veo", provider: "google", extra: 1 } },
        },
        35
      ),
      opCmd(
        {
          op: "setSceneClip",
          sceneClip: { id: "clip_grp_1", prompt: "Group 1", shot_ids: [mintedShot1, mintedShot4, mintedDupShot] },
        },
        36
      ),
      opCmd(
        {
          op: "setSceneClips",
          sceneClips: [{ id: "clip_grp_1", prompt: "Group 1 updated", shot_ids: [mintedShot1, mintedShot4] }],
        },
        37
      ),
      opCmd({ op: "removeSceneClip", sceneClipId: "clip_grp_1" }, 38),

      // 39-41: Script link, reproject, clearScriptLink
      opCmd(
        {
          op: "setScriptLink",
          scriptId: "script_99",
          lineIdsByShotId: { [mintedShot1]: ["line_a"] },
          textByLineId: { line_a: "Spoken line" },
        },
        39
      ),
      opCmd(
        {
          op: "reprojectScriptShots",
          shotPatches: [{ shotId: mintedShot1, dialogue: "Spoken line v2", script_text_snapshot: "Spoken line v2" }],
        },
        40
      ),
      opCmd({ op: "clearScriptLink" }, 41),

      // 42-45: removeShot, removeShots, mergeSceneIntoPrevious, setBoardMeta
      opCmd({ op: "removeShot", shotId: "upserted_shot" }, 42),
      opCmd({ op: "removeShots", shotIds: [mintedDupShot] }, 43),
      opCmd({ op: "mergeSceneIntoPrevious", sceneId: mintedScene2 }, 44),
      opCmd(
        {
          op: "setBoardMeta",
          name: "Campaign Board",
          brief: "Product launch",
          aspectRatio: "9:16",
          genre: "commercial",
          setupStage: "done",
          setupShotCount: 6,
          production_review_fingerprint: "fp_123",
        },
        45
      ),

      // 46: setScreenplay
      opCmd(
        {
          op: "setScreenplay",
          screenplay: {
            type: "screenplay",
            id: "sp_new",
            title: "Directed Cut",
            shots: [
              { type: "shot", id: mintedShot1, index: 0, action: "Directed opening", status: "planned" },
              { type: "shot", id: "sp_shot_2", index: 1, action: "Directed close", status: "planned" },
            ],
          },
        },
        46
      ),

      // 47: applyTextEdit
      opCmd(
        {
          op: "applyTextEdit",
          screenplay: null,
          shots: [{ type: "shot", id: "txt_shot_1", index: 0, action: "From markdown", status: "planned" }],
          brief: "Markdown brief",
          style: "Clean",
          entityIds: [],
          aspectRatio: "16:9",
          genre: "explainer",
        },
        47
      ),

      // 48-49: applyBatch success + atomic rollback with failedIndex
      {
        action: "applyBatch",
        opsJson: JSON.stringify([
          { op: "addShot", shotId: "batch_s1" },
          { op: "patchShotField", shotId: "batch_s1", field: "duration_seconds", value: 2.5 },
        ]),
        idSeed: seed,
      },
      {
        action: "applyBatch",
        opsJson: JSON.stringify([
          { op: "setBoardMeta", brief: "Should rollback" },
          { op: "removeShot", shotId: "does_not_exist" },
        ]),
        idSeed: seed,
      },

      // 50: replaceStoryboard
      opCmd(
        {
          op: "replaceStoryboard",
          name: "Final Board",
          document: {
            screenplay: null,
            shots: [{ type: "shot", id: "final_shot", index: 0, action: "Final frame", status: "planned" }],
            brief: "Final",
            style: "Minimal",
            entityIds: [],
            aspectRatio: "16:9",
            setupStage: "done",
            genre: "",
            directorModel: null,
            imageModel: null,
            videoModel: null,
          },
        },
        50
      ),

      { action: "getSnapshot", indent: 0 },
      { action: "getSnapshot", indent: 2 },
      { action: "dispose" },
      { action: "dispose" },
      { action: "getSnapshot", indent: 0 },
    ];

    const wasmResults = runCommandsOnStoryboardModule(wasmCore, commands);

    if (RUN_NATIVE_TARGETS) {
      expect(existsSync(STORYBOARD_CLI_PATH)).toBe(true);
      expect(existsSync(NAPI_ADDON_PATH)).toBe(true);
      const napiCore = await loadStoryboardCore({ napiPath: NAPI_ADDON_PATH });
      expect(napiCore.backend).toBe("napi");

      const cppResults = runStaticStoryboardCli(commands);
      const napiResults = runCommandsOnStoryboardModule(napiCore, commands);

      expect(cppResults[0]?.applied).toBe("de_DE.UTF-8");

      for (let i = 1; i < commands.length; i++) {
        expect(napiResults[i], `N-API vs C++ mismatch at command #${i}`).toEqual(cppResults[i]);
        expect(wasmResults[i], `WASM vs C++ mismatch at command #${i}`).toEqual(cppResults[i]);
      }
    }

    // Spot-check idSeed determinism, failedIndex rollback, and post-dispose status
    const firstAdd = JSON.parse(wasmResults[1]!.json!) as { idMap: Record<string, string> };
    expect(firstAdd.idMap).toEqual({ shot: mintedShot1 });

    const createSceneOut = JSON.parse(wasmResults[9]!.json!) as { idMap: Record<string, string> };
    expect(createSceneOut.idMap.scene).toBe(mintedScene2);
    expect(createSceneOut.idMap.shot).toBe(mintedShot4);
    expect(createSceneOut.idMap.legacyScene).toBe(mintedLegacyScene);

    const failBatchIdx = commands.findIndex(
      (c) => c.action === "applyBatch" && c.opsJson.includes("does_not_exist")
    );
    const failBatchOut = JSON.parse(wasmResults[failBatchIdx]!.json!) as {
      ok: boolean;
      error: { failedIndex: number };
    };
    expect(failBatchOut.ok).toBe(false);
    expect(failBatchOut.error.failedIndex).toBe(1);
    expect(wasmResults[commands.length - 1]!.status).toBe(NT_DOC_STATUS.ERR_DISPOSED);
  });

  it("supports undo/redo inverseDelta round-trips and stateless helpers identically across N-API and WASM", async () => {
    const seed = "fedcba9876543210fedcba9876543210";
    let napiMod: StoryboardCoreModule | null = null;
    if (RUN_NAPI_CHECKS) {
      expect(existsSync(NAPI_ADDON_PATH)).toBe(true);
      napiMod = await loadStoryboardCore({ napiPath: NAPI_ADDON_PATH });
    }
    const wasmMod = await loadStoryboardCore({ preferBackend: "wasm" });

    const initial = JSON.stringify({
      id: "sb_wrap",
      name: "Wrapped Board",
      document: {
        screenplay: null,
        shots: [
          { type: "shot", id: "s1", index: 0, action: "Shot A", status: "planned" },
          { type: "shot", id: "s2", index: 1, action: "Shot B", status: "planned" },
        ],
        brief: "Initial brief",
        style: "",
        entityIds: [],
        aspectRatio: "16:9",
        setupStage: "done",
        genre: "",
        directorModel: null,
        imageModel: null,
        videoModel: null,
      },
    });

    const batchOps = JSON.stringify([
      { op: "patchShotField", shotId: "s1", field: "action", value: "Shot A revised" },
      { op: "createScene", slugline: "INT. OFFICE - DAY" },
      { op: "setBoardMeta", name: "Wrapped Board v2", timelineId: "tl_2" },
    ]);

    const wasmBatch = wasmMod.evaluateStoryboardBatch(initial, batchOps, seed);
    if (napiMod !== null) {
      const napiBatch = napiMod.evaluateStoryboardBatch(initial, batchOps, seed);
      expect(napiBatch).toEqual(wasmBatch);
    }

    const parsed = JSON.parse(wasmBatch.json) as {
      ok: boolean;
      document: unknown;
      delta: unknown;
      inverseDelta: unknown;
    };
    expect(parsed.ok).toBe(true);

    const afterDocStr = JSON.stringify(parsed.document);
    const fwdWasm = wasmMod.applyStoryboardDelta(initial, JSON.stringify(parsed.delta));
    if (napiMod !== null) {
      const fwdNapi = napiMod.applyStoryboardDelta(initial, JSON.stringify(parsed.delta));
      expect(fwdNapi).toEqual(fwdWasm);
    }
    expect(JSON.stringify(JSON.parse(fwdWasm.json).document)).toBe(afterDocStr);

    const undoWasm = wasmMod.applyStoryboardDelta(afterDocStr, JSON.stringify(parsed.inverseDelta));
    if (napiMod !== null) {
      const undoNapi = napiMod.applyStoryboardDelta(afterDocStr, JSON.stringify(parsed.inverseDelta));
      expect(undoNapi).toEqual(undoWasm);
    }
    expect(JSON.parse(undoWasm.json).document).toEqual(JSON.parse(initial));

    const h = await createStoryboardHandle(initial, { preferBackend: "wasm" });
    try {
      const r1 = await evaluateStoryboardOp(
        initial,
        JSON.stringify({ op: "setBoardMeta", brief: "Stateless op" }),
        seed,
        0,
        { preferBackend: "wasm" }
      );
      expect(r1.status).toBe(NT_DOC_STATUS.OK);
      const r2 = await evaluateStoryboardBatch(initial, batchOps, seed, { preferBackend: "wasm" });
      expect(r2).toEqual(wasmBatch);
      const r3 = await applyStoryboardDelta(initial, JSON.stringify(parsed.delta), {
        preferBackend: "wasm",
      });
      expect(r3).toEqual(fwdWasm);
      expect(h.isDisposed()).toBe(false);
    } finally {
      h.dispose();
      expect(h.isDisposed()).toBe(true);
    }
  });

  it("matches native/document-cores/tests/storyboard-parity.json identically across WASM, N-API, and CLI", async () => {
    const corpusPath = resolve(REPO_ROOT, "native/document-cores/tests/storyboard-parity.json");
    const corpus = JSON.parse(readFileSync(corpusPath, "utf8")) as {
      base: Record<string, unknown> & { shots: Record<string, unknown>[] };
      cases: Array<{
        valid: boolean;
        document?: Record<string, unknown>;
        shot?: Record<string, unknown>;
      }>;
    };
    expect(corpus.cases.length).toBeGreaterThan(0);

    const wasmCore = await loadStoryboardWasmCore();
    const napiCore = RUN_NAPI_CHECKS
      ? await loadStoryboardCore({ napiPath: NAPI_ADDON_PATH })
      : null;

    const initAccepted = (core: StoryboardCoreModule, docJson: string): boolean => {
      try {
        const handle = core.createStoryboardHandle(docJson);
        handle.dispose();
        return true;
      } catch {
        return false;
      }
    };

    const docJsons = corpus.cases.map((testCase) => {
      const doc = structuredClone(corpus.base);
      if (testCase.document) {
        Object.assign(doc, testCase.document);
      }
      if (testCase.shot) {
        Object.assign(doc.shots[0]!, testCase.shot);
      }
      return JSON.stringify(doc);
    });

    const cliResults = RUN_NATIVE_TARGETS
      ? runStaticStoryboardCli(docJsons.map((initialJson) => ({ action: "init", initialJson })))
      : null;

    for (let i = 0; i < corpus.cases.length; i++) {
      const testCase = corpus.cases[i]!;
      const docJson = docJsons[i]!;
      const label = `case #${i}: ${JSON.stringify(testCase)}`;
      expect(initAccepted(wasmCore, docJson), `WASM ${label}`).toBe(testCase.valid);
      if (napiCore !== null) {
        expect(initAccepted(napiCore, docJson), `N-API ${label}`).toBe(testCase.valid);
      }
      if (cliResults !== null) {
        expect(cliResults[i]?.status === NT_DOC_STATUS.OK, `CLI ${label}`).toBe(testCase.valid);
      }
    }
  });
});
