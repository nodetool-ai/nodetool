import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  NT_DOC_STATUS,
  applyScriptDelta,
  createScriptHandle,
  evaluateScriptBatch,
  evaluateScriptOp,
  loadScriptCore,
  loadScriptWasmCore,
  type DocumentCoreCallResult,
  type ScriptCoreModule,
} from "../src/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../../..");
const NAPI_ADDON_PATH = resolve(
  REPO_ROOT,
  "native/document-cores/build/nodetool_document_cores_napi.node"
);
const SCRIPT_CLI_PATH = resolve(
  REPO_ROOT,
  "native/document-cores/build/document_cores_script_cli"
);
const REQUIRE_NATIVE_CORES = process.env.NODETOOL_REQUIRE_NATIVE_CORES === "1";
const HAS_NAPI_ADDON = existsSync(NAPI_ADDON_PATH);
const HAS_NATIVE_TARGETS = existsSync(SCRIPT_CLI_PATH) && HAS_NAPI_ADDON;
const RUN_NATIVE_TARGETS = HAS_NATIVE_TARGETS || REQUIRE_NATIVE_CORES;
const RUN_NAPI_CHECKS = HAS_NAPI_ADDON || REQUIRE_NATIVE_CORES;

type ScriptCliCommand =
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

function runStaticScriptCli(commands: readonly ScriptCliCommand[]): CliResult[] {
  const stdout = execFileSync(SCRIPT_CLI_PATH, [], {
    input: JSON.stringify(commands),
    encoding: "utf8",
  });
  return JSON.parse(stdout) as CliResult[];
}

function runCommandsOnScriptModule(
  core: ScriptCoreModule,
  commands: readonly ScriptCliCommand[]
): CliResult[] {
  const handle = core.createScriptHandle();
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

describe("Script core three-target equivalence (static C++20 vs N-API vs WASM)", () => {
  it("produces byte-identical outcomes across all 27 canonical script ops, idSeed determinism, batch rollback, and de_DE.UTF-8 locale", async () => {
    const wasmCore = await loadScriptWasmCore();
    expect(wasmCore.backend).toBe("wasm");

    const seed = "0123456789abcdef0123456789abcdef";
    const mintedLine1 = sha256MintOracle(seed, 0, 0);
    const mintedSec1 = sha256MintOracle(seed, 0, 1);
    const mintedSpeaker1 = sha256MintOracle(seed, 3, 0);
    const mintedSplitTail = sha256MintOracle(seed, 6, 0);
    const mintedDupLine = sha256MintOracle(seed, 7, 0);
    const mintedInsertedLine = sha256MintOracle(seed, 8, 0);
    const mintedSec2 = sha256MintOracle(seed, 11, 0);

    const opCmd = (op: Record<string, unknown>, batchOpIndex: number): ScriptCliCommand => ({
      action: "applyOp",
      opJson: JSON.stringify(op),
      idSeed: seed,
      batchOpIndex,
    });

    const commands: ScriptCliCommand[] = [
      { action: "setLocale", locale: "de_DE.UTF-8" },

      // 0: addScriptLine on empty doc mints line + section
      opCmd({ op: "addScriptLine" }, 0),
      // 1: patchScriptLineText via 12-char hex prefix
      opCmd({ op: "patchScriptLineText", lineId: mintedLine1.slice(0, 12), text: "Hello world" }, 1),
      // 2: removeEmptyScriptLine on non-empty line -> no-op
      opCmd({ op: "removeEmptyScriptLine", lineId: mintedLine1 }, 2),
      // 3: addScriptSpeaker assigning to line1
      opCmd(
        {
          op: "addScriptSpeaker",
          name: "  Narrator ",
          color: "#3366ff",
          lineId: mintedLine1,
        },
        3
      ),
      // 4: updateScriptSpeaker via 12-char hex prefix
      opCmd(
        {
          op: "updateScriptSpeaker",
          speakerId: mintedSpeaker1.slice(0, 12),
          patch: {
            name: "Lead Narrator",
            voice: { provider: "elevenlabs", model: "v2", voice: "rachel" },
          },
        },
        4
      ),
      // 5: patchScriptLine (direction, pauseAfterMs, targetDurationMs)
      opCmd(
        {
          op: "patchScriptLine",
          lineId: mintedLine1,
          patch: {
            direction: "steady",
            pauseAfterMs: 250.5,
            targetDurationMs: 1450.25,
          },
        },
        5
      ),
      // 6: splitScriptLine
      opCmd({ op: "splitScriptLine", lineId: mintedLine1, before: "Hello", after: "world" }, 6),
      // 7: duplicateScriptLine
      opCmd({ op: "duplicateScriptLine", lineId: mintedSplitTail }, 7),
      // 8: insertScriptLine above anchor
      opCmd(
        {
          op: "insertScriptLine",
          anchorLineId: mintedLine1,
          placement: "above",
          speakerId: mintedSpeaker1,
        },
        8
      ),
      // 9: insertScriptLine invalid XOR rejected
      opCmd(
        {
          op: "insertScriptLine",
          anchorLineId: mintedLine1,
          sectionId: mintedSec1,
          placement: "below",
        },
        9
      ),
      // 10: removeEmptyScriptLine removes inserted blank line
      opCmd({ op: "removeEmptyScriptLine", lineId: mintedInsertedLine }, 10),
      // 11: addScriptSection
      opCmd({ op: "addScriptSection", title: "Scene 2", afterSectionId: mintedSec1 }, 11),
      // 12: setScriptSectionTitle
      opCmd({ op: "setScriptSectionTitle", sectionId: mintedSec2, title: "Act II" }, 12),
      // 13: patchScriptSection
      opCmd({ op: "patchScriptSection", sectionId: mintedSec2, patch: { title: "Act II Revised" } }, 13),
      // 14: moveScriptLine across sections
      opCmd(
        {
          op: "moveScriptLine",
          lineId: mintedDupLine,
          targetSectionId: mintedSec2,
          beforeLineId: null,
        },
        14
      ),
      // 15: stepScriptLine crossing back
      opCmd({ op: "stepScriptLine", lineId: mintedDupLine, delta: -1 }, 15),
      // 16: reorderScriptLines
      opCmd(
        {
          op: "reorderScriptLines",
          sectionId: mintedSec1,
          orderedLineIds: [mintedDupLine, mintedLine1, mintedSplitTail],
        },
        16
      ),
      // 17-20: takes (append, toggleFavorite, setCurrent, remove)
      opCmd(
        {
          op: "appendScriptTake",
          lineId: mintedLine1,
          take: {
            id: "take_1",
            assetId: "asset_audio_1",
            durationMs: 1234.5,
            words: [{ word: "Hello", startMs: 0, endMs: 420.5 }],
            textSnapshot: "Hello",
            voiceSnapshot: null,
            createdAt: "2026-01-01T00:00:00Z",
          },
        },
        17
      ),
      opCmd({ op: "toggleScriptTakeFavorite", lineId: mintedLine1, takeId: "take_1" }, 18),
      opCmd({ op: "setScriptCurrentTake", lineId: mintedLine1, takeId: null }, 19),
      opCmd({ op: "removeScriptTake", lineId: mintedLine1, takeId: "take_1" }, 20),
      // 21: removeScriptLine
      opCmd({ op: "removeScriptLine", lineId: mintedDupLine }, 21),
      // 22: setScriptSectionLines
      opCmd(
        {
          op: "setScriptSectionLines",
          sectionId: mintedSec2,
          lines: [{ id: "custom_line_9", text: "Closing remark", takes: [] }],
        },
        22
      ),
      // 23: setScriptMeta
      opCmd(
        {
          op: "setScriptMeta",
          name: "Spot v1",
          timelineId: "tl_1",
          storyboardId: "sb_1",
          templateId: "tpl_1",
          creative_context: { audience: "creators" },
        },
        23
      ),
      // 24: setScriptSetup (float under de_DE.UTF-8)
      opCmd(
        {
          op: "setScriptSetup",
          patch: { stage: "review", pace: "fast", length_seconds: 15.75 },
        },
        24
      ),
      // 25: applyWrittenScript preserves held speaker voice and line fields
      opCmd(
        {
          op: "applyWrittenScript",
          cast: [{ id: mintedSpeaker1, name: "Host" }],
          sections: [
            {
              id: mintedSec1,
              title: "Opening",
              lines: [
                {
                  id: mintedLine1,
                  speakerId: mintedSpeaker1,
                  text: "Welcome back",
                  direction: "upbeat",
                },
              ],
            },
          ],
        },
        25
      ),
      // 26: removeScriptSpeaker unassigns lines
      opCmd({ op: "removeScriptSpeaker", speakerId: mintedSpeaker1 }, 26),
      // 27: removeScriptSection
      opCmd({ op: "removeScriptSection", sectionId: mintedSec1 }, 27),

      // 28: applyBatch success + 29: applyBatch rollback with failedIndex
      {
        action: "applyBatch",
        opsJson: JSON.stringify([
          { op: "addScriptSection", sectionId: "sec_b", title: "Batched" },
          { op: "addScriptLine", sectionId: "sec_b" },
        ]),
        idSeed: seed,
      },
      {
        action: "applyBatch",
        opsJson: JSON.stringify([
          { op: "setScriptMeta", name: "Should Rollback" },
          { op: "removeScriptLine", lineId: "does_not_exist" },
        ]),
        idSeed: seed,
      },

      // 30: replaceScript
      opCmd(
        {
          op: "replaceScript",
          name: "Final Script",
          document: {
            cast: [],
            sections: [{ id: "final_sec", lines: [{ id: "final_line", text: "Done", takes: [] }] }],
          },
        },
        30
      ),

      { action: "getSnapshot", indent: 0 },
      { action: "getSnapshot", indent: 2 },
      { action: "dispose" },
      { action: "dispose" },
      { action: "getSnapshot", indent: 0 },
    ];

    const wasmResults = runCommandsOnScriptModule(wasmCore, commands);

    if (RUN_NATIVE_TARGETS) {
      expect(existsSync(SCRIPT_CLI_PATH)).toBe(true);
      expect(existsSync(NAPI_ADDON_PATH)).toBe(true);
      const napiCore = await loadScriptCore({ napiPath: NAPI_ADDON_PATH });
      expect(napiCore.backend).toBe("napi");

      const cppResults = runStaticScriptCli(commands);
      const napiResults = runCommandsOnScriptModule(napiCore, commands);

      expect(cppResults[0]?.applied).toBe("de_DE.UTF-8");

      for (let i = 1; i < commands.length; i++) {
        expect(napiResults[i], `N-API vs C++ mismatch at command #${i}`).toEqual(cppResults[i]);
        expect(wasmResults[i], `WASM vs C++ mismatch at command #${i}`).toEqual(cppResults[i]);
      }
    }

    // Spot-check idSeed determinism, failedIndex rollback, and post-dispose status
    const firstAdd = JSON.parse(wasmResults[1]!.json!) as { idMap: Record<string, string> };
    expect(firstAdd.idMap).toEqual({ line: mintedLine1, section: mintedSec1 });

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
    let napiMod: ScriptCoreModule | null = null;
    if (RUN_NAPI_CHECKS) {
      expect(existsSync(NAPI_ADDON_PATH)).toBe(true);
      napiMod = await loadScriptCore({ napiPath: NAPI_ADDON_PATH });
    }
    const wasmMod = await loadScriptCore({ preferBackend: "wasm" });

    const initial = JSON.stringify({
      id: "sc_wrap",
      name: "Wrapped Script",
      document: {
        cast: [{ id: "sp1", name: "Host", voice: null }],
        sections: [
          {
            id: "s1",
            title: "Intro",
            lines: [{ id: "l1", text: "First line", speakerId: "sp1", takes: [] }],
          },
        ],
      },
    });

    const batchOps = JSON.stringify([
      { op: "patchScriptLineText", lineId: "l1", text: "Updated line" },
      { op: "addScriptLine", sectionId: "s1" },
      { op: "setScriptMeta", name: "Wrapped Renamed", timelineId: "tl_7" },
    ]);

    const wasmBatch = wasmMod.evaluateScriptBatch(initial, batchOps, seed);
    if (napiMod !== null) {
      const napiBatch = napiMod.evaluateScriptBatch(initial, batchOps, seed);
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
    const fwdWasm = wasmMod.applyScriptDelta(initial, JSON.stringify(parsed.delta));
    if (napiMod !== null) {
      const fwdNapi = napiMod.applyScriptDelta(initial, JSON.stringify(parsed.delta));
      expect(fwdNapi).toEqual(fwdWasm);
    }
    expect(JSON.stringify(JSON.parse(fwdWasm.json).document)).toBe(afterDocStr);

    const undoWasm = wasmMod.applyScriptDelta(afterDocStr, JSON.stringify(parsed.inverseDelta));
    if (napiMod !== null) {
      const undoNapi = napiMod.applyScriptDelta(afterDocStr, JSON.stringify(parsed.inverseDelta));
      expect(undoNapi).toEqual(undoWasm);
    }
    expect(JSON.parse(undoWasm.json).document).toEqual(JSON.parse(initial));

    const h = await createScriptHandle(initial, { preferBackend: "wasm" });
    try {
      const r1 = await evaluateScriptOp(
        initial,
        JSON.stringify({ op: "setScriptMeta", name: "Op Rename" }),
        seed,
        0,
        { preferBackend: "wasm" }
      );
      expect(r1.status).toBe(NT_DOC_STATUS.OK);
      const r2 = await evaluateScriptBatch(initial, batchOps, seed, { preferBackend: "wasm" });
      expect(r2).toEqual(wasmBatch);
      const r3 = await applyScriptDelta(initial, JSON.stringify(parsed.delta), {
        preferBackend: "wasm",
      });
      expect(r3).toEqual(fwdWasm);
      expect(h.isDisposed()).toBe(false);
    } finally {
      h.dispose();
      expect(h.isDisposed()).toBe(true);
    }
  });
});
