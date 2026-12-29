import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  NT_DOC_STATUS,
  applyTimelineDelta,
  areTimelineOpsIndependent,
  createTimelineHandle,
  evaluateTimelineBatch,
  evaluateTimelineOp,
  loadTimelineCore,
  loadTimelineWasmCore,
  type DocumentCoreCallResult,
  type TimelineCoreModule,
} from "../src/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../../..");
const NAPI_ADDON_PATH = resolve(
  REPO_ROOT,
  "native/document-cores/build/nodetool_document_cores_napi.node"
);
const TIMELINE_CLI_PATH = resolve(
  REPO_ROOT,
  "native/document-cores/build/document_cores_timeline_cli"
);
const REQUIRE_NATIVE_CORES = process.env.NODETOOL_REQUIRE_NATIVE_CORES === "1";
const HAS_NAPI_ADDON = existsSync(NAPI_ADDON_PATH);
const HAS_NATIVE_TARGETS = existsSync(TIMELINE_CLI_PATH) && HAS_NAPI_ADDON;
const RUN_NATIVE_TARGETS = HAS_NATIVE_TARGETS || REQUIRE_NATIVE_CORES;
const RUN_NAPI_CHECKS = HAS_NAPI_ADDON || REQUIRE_NATIVE_CORES;

type TimelineCliCommand =
  | { action: "init"; initialJson: string }
  | { action: "applyOp"; opJson: string; idSeed: string; batchOpIndex: number }
  | { action: "applyBatch"; opsJson: string; idSeed: string }
  | { action: "applyDelta"; deltaJson: string }
  | { action: "getSnapshot"; indent: number }
  | { action: "areIndependent"; opA: string; opB: string }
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

function runStaticTimelineCli(commands: readonly TimelineCliCommand[]): CliResult[] {
  const stdout = execFileSync(TIMELINE_CLI_PATH, [], {
    input: JSON.stringify(commands),
    encoding: "utf8",
  });
  return JSON.parse(stdout) as CliResult[];
}

function runCommandsOnTimelineModule(
  core: TimelineCoreModule,
  commands: readonly TimelineCliCommand[]
): CliResult[] {
  const handle = core.createTimelineHandle();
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
        case "areIndependent":
          res = core.areTimelineOpsIndependent(cmd.opA, cmd.opB);
          break;
      }
      results.push({ status: res.status, json: res.json });
    }
  } finally {
    handle.dispose();
  }
  return results;
}

describe("Timeline core three-target equivalence (static C++20 vs N-API vs WASM)", () => {
  it("produces byte-identical outcomes across all canonical timeline op families, idSeed determinism, batch rollback, disjoint domains, and de_DE.UTF-8 locale", async () => {
    const wasmCore = await loadTimelineWasmCore();
    expect(wasmCore.backend).toBe("wasm");

    const seed = "0123456789abcdef0123456789abcdef";
    const v1Id = sha256MintOracle(seed, 0, 0);
    const a1Id = sha256MintOracle(seed, 1, 0);
    const m1Id = sha256MintOracle(seed, 2, 0);
    const ch1Id = sha256MintOracle(seed, 3, 0);
    const vClip1 = sha256MintOracle(seed, 6, 0);
    const vClipRight = sha256MintOracle(seed, 9, 0);
    const marker1 = sha256MintOracle(seed, 24, 0);
    const groupId = sha256MintOracle(seed, 20, 0);

    const opCmd = (op: Record<string, unknown>, batchOpIndex: number): TimelineCliCommand => ({
      action: "applyOp",
      opJson: JSON.stringify(op),
      idSeed: seed,
      batchOpIndex,
    });

    const commands: TimelineCliCommand[] = [
      { action: "setLocale", locale: "de_DE.UTF-8" },

      // 0-5: Tracks (createTrack, setTrack, reorderTracks, setTrackFolders)
      opCmd({ op: "createTrack", type: "video", name: "V1" }, 0),
      opCmd({ op: "createTrack", type: "audio", name: "A1" }, 1),
      opCmd({ op: "createTrack", type: "midi", name: "M1" }, 2),
      opCmd({ op: "createTrack", type: "chord", name: "C1", atIndex: 3 }, 3),
      opCmd({ op: "setTrack", trackId: v1Id, property: "heightPx", value: 96.5 }, 4),
      opCmd({ op: "reorderTracks", orderedIds: [v1Id, a1Id, m1Id, ch1Id] }, 5),

      // 6-8: Clip CRUD (addClip, addClips, patchClip)
      opCmd(
        {
          op: "addClip",
          clip: {
            trackId: v1Id,
            name: "Main Shot",
            mediaType: "video",
            currentAssetId: "asset_vid_1",
            startMs: 0,
            durationMs: 6000,
            inPointMs: 500,
            outPointMs: 6500,
          },
        },
        6
      ),
      opCmd(
        {
          op: "addClips",
          clips: [
            { id: "aud1", trackId: a1Id, mediaType: "audio", startMs: 0, durationMs: 3000, inPointMs: 0, outPointMs: 3000 },
            { id: "aud2", trackId: a1Id, mediaType: "audio", startMs: 3000, durationMs: 3000, inPointMs: 0, outPointMs: 3000 },
            { id: "midi1", trackId: m1Id, mediaType: "midi", startMs: 0, durationMs: 4000 },
          ],
        },
        7
      ),
      opCmd({ op: "patchClip", clipId: vClip1.slice(0, 12), patch: { opacity: 0.925 } }, 8),

      // 9-19: Timing / edit ops (splitClips, moveClips deltaMs + frames, trimClip, rippleTrimClip,
      // rollClipEdge, rateStretchClip, slideClip, slipClip, closeGapAt, removeRange, resolveDropAction)
      opCmd({ op: "splitClips", scope: "clip", clipId: vClip1, atMs: 2500 }, 9),
      opCmd({ op: "moveClips", clipId: vClipRight, deltaMs: 500 }, 10),
      opCmd({ op: "moveClips", clipId: vClipRight, frames: -3 }, 11),
      opCmd({ op: "trimClip", clipId: vClip1, edge: "end", deltaMs: -250 }, 12),
      opCmd({ op: "rippleTrimClip", clipId: vClip1, edge: "end", deltaMs: 250 }, 13),
      opCmd({ op: "slipClip", clipId: vClip1, sourceDeltaMs: 100 }, 14),
      opCmd({ op: "rateStretchClip", clipId: vClipRight, edge: "end", durationMs: 2000 }, 15),
      opCmd({ op: "closeGapAt", trackId: v1Id, timeMs: 2600 }, 16),
      opCmd({ op: "rollClipEdge", clipId: vClip1, edge: "end", deltaMs: 100 }, 17),
      opCmd({ op: "slideClip", clipId: vClipRight, deltaMs: -50 }, 18),
      opCmd({ op: "resolveDropAction", clipId: vClip1, mode: "overlap" }, 19),

      // 20-23: Groups & links (groupClips, ungroupClips, linkClips, unlinkClips)
      opCmd({ op: "groupClips", selectedIds: [vClip1, vClipRight] }, 20),
      opCmd({ op: "ungroupClips", clipId: groupId }, 21),
      opCmd({ op: "linkClips", clipIds: [vClip1, "aud1"] }, 22),
      opCmd({ op: "unlinkClips", clipId: vClip1 }, 23),

      // 24-26: Markers (disjoint "markers" domain)
      opCmd({ op: "markers.add", timeMs: 1250.4, label: "Hook", color: "#34A853", durationMs: 500 }, 24),
      opCmd({ op: "markers.update", ids: [marker1], patch: { label: "Hook Revised", note: "Beat drop" } }, 25),
      opCmd({ op: "markers.add", id: "mk_temp", timeMs: 3000, label: "Temp" }, 26),
      opCmd({ op: "markers.remove", id: "mk_temp" }, 27),

      // 28-33: Transitions, fades & audio crossfades
      opCmd({ op: "setClipTransition", clipId: vClipRight, mode: "crossfade" }, 28),
      opCmd({ op: "setClipTransition", clipId: vClipRight, patch: { easing: "easeInOut", softness: 0.25 } }, 29),
      opCmd({ op: "setTransitionDuration", clipId: vClipRight, durationMs: 350 }, 30),
      opCmd({ op: "removeTransition", clipId: vClipRight }, 31),
      opCmd({ op: "applyFades", clipIds: ["aud1"], fadeInMs: 200, fadeOutMs: 150, fadeInShape: "sCurve" }, 32),
      opCmd({ op: "clearFades", clipIds: ["aud1"] }, 33),
      opCmd({ op: "applyAudioCrossfades", clipIds: ["aud1", "aud2"], durationMs: 300 }, 34),

      // 35-37: Frame hold
      opCmd({ op: "frameHold.add", clipIds: [vClipRight], atMs: 3000 }, 35),
      opCmd({ op: "frameHold.options", clipIds: [vClipRight], enabled: false }, 36),
      opCmd({ op: "frameHold.insertSegment", clipId: vClip1, atMs: 1000, durationMs: 400 }, 37),

      // 38-45: Speed, time-remap, transform, crop, mask, gain, stepPattern, caption
      opCmd({ op: "setClipSpeed", clipId: vClipRight, speedMultiplier: 1.25 }, 38),
      opCmd({ op: "setClipTimeRemap", clipId: vClipRight, timeRemap: null }, 39),
      opCmd({ op: "setClipTransform", clipId: vClip1, transform: { x: 10.5, y: -5.25, scale: 1.1 } }, 40),
      opCmd({ op: "setClipCrop", clipId: vClip1, crop: { top: 0.05, bottom: 0.05, left: 0, right: 0 } }, 41),
      opCmd({ op: "setClipMask", clipId: vClip1, mask: { shape: "rectangle", feather: 4.5 } }, 42),
      opCmd({ op: "setClipsGain", clipIds: ["aud1", "aud2"], db: -3.5, mode: "adjust" }, 43),
      opCmd({ op: "setClipStepPattern", clipId: "midi1", stepPattern: { steps: 16, rows: [] } }, 44),
      opCmd({ op: "setClipStepPattern", clipId: "midi1", stepPattern: null }, 45),

      // 46-54: MIDI ops
      opCmd(
        {
          op: "midi.setNotes",
          clipId: "midi1",
          notes: [
            { id: "n1", pitch: 60, startTick: 0, durationTicks: 480, velocity: 100 },
            { id: "n2", pitch: 64, startTick: 480, durationTicks: 480, velocity: 90 },
          ],
        },
        46
      ),
      opCmd({ op: "midi.setControllers", clipId: "midi1", controllers: [{ cc: 1, points: [{ tick: 0, value: 64 }] }] }, 47),
      opCmd({ op: "midi.moveNotes", clipId: "midi1", noteIds: ["n1"], deltaTick: 120, deltaPitch: 2 }, 48),
      opCmd({ op: "midi.resizeNotes", clipId: "midi1", noteIds: ["n1"], deltaTick: 240, minTick: 60 }, 49),
      opCmd({ op: "midi.setNoteVelocities", clipId: "midi1", notes: [{ id: "n1", velocity: 115 }] }, 50),
      opCmd({ op: "midi.addNotes", clipId: "midi1", notes: [{ pitch: 67, startTick: 960, durationTicks: 480, velocity: 88 }] }, 51),
      opCmd({ op: "midi.patchNotes", clipId: "midi1", notes: [{ id: "n2", velocity: 75 }], addedNotes: [{ id: "n4", pitch: 72, startTick: 1440, durationTicks: 240, velocity: 80 }] }, 52),
      opCmd({ op: "midi.removeNotes", clipId: "midi1", noteIds: ["n4"] }, 53),
      opCmd({ op: "midi.setEvents", clipId: "midi1", notes: [{ id: "n1", pitch: 62, startTick: 120, durationTicks: 720, velocity: 115 }], controllers: [] }, 54),

      // 55-64: Keyframes & Automation
      opCmd({ op: "setTrackAutomationMode", trackId: a1Id, mode: "write" }, 55),
      opCmd(
        {
          op: "writeTrackAutomationPass",
          trackId: a1Id,
          param: "volumeDb",
          pass: { startMs: 0, endMs: 1000, samples: [{ timeMs: 0, value: 0 }, { timeMs: 1000, value: -6.25 }] },
        },
        56
      ),
      opCmd({ op: "keyframes.input", clipId: vClip1, row: "position", input: 0, value: 12.5, atMs: 500 }, 57),
      opCmd({ op: "keyframes.field", clipId: vClip1, field: "opacity", value: 0.75, atMs: 500 }, 58),
      opCmd({ op: "keyframes.key", clipId: vClip1, rows: ["scale"], atMs: 250 }, 59),
      opCmd({ op: "keyframes.move", clipId: vClip1, row: "opacity", fromMs: 500, toMs: 750 }, 60),
      opCmd({ op: "keyframes.easing", clipId: vClip1, row: "opacity", easing: "easeOut", atMs: 750 }, 61),
      opCmd({ op: "keyframes.moveMany", clipId: vClip1, keys: [{ row: "opacity", timeMs: 750 }], deltaMs: 50 }, 62),
      opCmd({ op: "keyframes.easingMany", clipId: vClip1, keys: [{ row: "opacity", timeMs: 800 }], easing: "linear" }, 63),
      opCmd({ op: "keyframes.bypass", clipId: vClip1, group: "motion", enabled: true }, 64),
      opCmd({ op: "keyframes.deleteMany", clipId: vClip1, keys: [{ row: "opacity", timeMs: 800 }] }, 65),
      opCmd({ op: "keyframes.stopwatch", clipId: vClip1, row: "scale", atMs: 0 }, 66),
      opCmd({ op: "keyframes.toggle", clipId: vClip1, row: "rotation", atMs: 100 }, 67),
      opCmd({ op: "keyframes.delete", clipId: vClip1, row: "rotation", atMs: 100 }, 68),
      opCmd({ op: "keyframes.animations", clipId: vClip1, animations: [] }, 69),

      // 70-75: Clipboard ops
      opCmd(
        {
          op: "paste",
          clips: [{ id: "cb1", trackId: v1Id, mediaType: "video", startMs: 0, durationMs: 500 }],
          atMs: 8000,
          mode: "overlap",
        },
        70
      ),
      opCmd(
        {
          op: "pasteInsert",
          clips: [{ id: "cb2", trackId: v1Id, mediaType: "video", startMs: 0, durationMs: 400 }],
          atMs: 9000,
        },
        71
      ),
      opCmd({ op: "pasteAttributes", selectedIds: [vClipRight], source: { opacity: 0.8 }, groups: ["opacity"] }, 72),
      opCmd({ op: "duplicate", clipId: vClipRight, offsetMs: 250 }, 73),
      opCmd({ op: "duplicateWithGap", clipId: vClipRight }, 74),
      opCmd({ op: "altDragCopy", clipId: vClipRight, deltaMs: 1000, mode: "overlap" }, 75),

      // 76-86: Transcription, subtitles, mixer, effects, instrument, chords, master, music, tempo, meta, global tracks
      opCmd(
        {
          op: "assist.applyTranscription",
          clipId: vClip1,
          expectedClip: { id: vClip1, currentAssetId: "asset_vid_1" },
          words: [{ word: "Hello", startMs: 0, endMs: 400 }, { word: "world", startMs: 400, endMs: 900 }],
        },
        76
      ),
      opCmd({ op: "setClipCaption", clipId: vClipRight, caption: { words: [{ word: "Cut", startMs: 0, endMs: 200 }] } }, 77),
      opCmd({ op: "setTranscript", transcript: [{ id: "line1", text: "Hello world" }], scriptEnabled: true }, 78),
      opCmd({ op: "setTrackMixer", trackId: a1Id, volumeDb: -2.5, pan: 0.15 }, 79),
      opCmd({ op: "setTrackEffects", trackId: a1Id, effects: [{ id: "fx1", type: "gain", enabled: true, gainDb: 1.5 }] }, 80),
      opCmd({ op: "setTrackInstrument", trackId: m1Id, instrument: { type: "wavetable", gainDb: -6 } }, 81),
      opCmd({ op: "setTrackChords", trackId: ch1Id, chords: [{ id: "ch1", startTick: 0, durationTicks: 1920, symbol: "Cmaj7" }] }, 82),
      opCmd({ op: "setTrackFolders", trackFolders: [{ id: "f1", name: "Audio Bus", trackIds: [a1Id] }] }, 83),
      opCmd({ op: "setMasterChannel", master: { volumeDb: -0.5, effects: [] } }, 84),
      opCmd({ op: "setMusic", music: { autoCrossfadeMs: 10, promptHistory: ["Warm synth"] } }, 85),
      opCmd({ op: "setTempo", tempo: { bpm: 128, offsetMs: 0, timeSignature: { beatsPerBar: 4, beatUnit: 4 } }, rescaleMidi: true }, 86),
      opCmd({ op: "addTextOnTop", atMs: 500, text: "Title Card", durationMs: 2000 }, 87),
      opCmd({ op: "duplicateTrack", trackId: ch1Id }, 88),
      opCmd({ op: "setTimelineMeta", name: "Master Cut", fps: 23.976, width: 3840, height: 2160, durationMs: 12000, dropFrame: false }, 89),

      // Disjoint-domain independence checks across all 3 targets
      { action: "areIndependent", opA: "markers.add", opB: "moveClips" },
      { action: "areIndependent", opA: '{"op":"splitClips","scope":"all","atMs":1000}', opB: '{"op":"markers.update","ids":["m1"],"patch":{"label":"x"}}' },
      { action: "areIndependent", opA: "markers.add", opB: "markers.remove" },
      { action: "areIndependent", opA: "moveClips", opB: "trimClip" },
      { action: "areIndependent", opA: "createTrack", opB: "markers.add" },
      { action: "areIndependent", opA: "replaceTimeline", opB: "moveClips" },

      // Atomic batch success + atomic rollback with failedIndex
      {
        action: "applyBatch",
        opsJson: JSON.stringify([
          { op: "markers.add", id: "batch_m1", timeMs: 4200, label: "Batch Marker" },
          { op: "markers.update", ids: ["batch_m1"], patch: { color: "#E5484D" } },
        ]),
        idSeed: seed,
      },
      {
        action: "applyBatch",
        opsJson: JSON.stringify([
          { op: "markers.add", id: "rollback_m1", timeMs: 5000, label: "Should Rollback" },
          { op: "removeTrack", trackId: "does_not_exist" },
        ]),
        idSeed: seed,
      },

      // Range delete + clip delete + replaceTimeline
      opCmd({ op: "removeRange", startMs: 100, endMs: 300, ripple: true }, 90),
      opCmd({ op: "deleteClips", clipId: "aud2" }, 91),
      opCmd({ op: "rippleDeleteClips", clipId: "aud1" }, 92),
      opCmd(
        {
          op: "replaceTimeline",
          name: "Final Cut",
          document: {
            fps: 24,
            width: 1920,
            height: 1080,
            durationMs: 2000,
            tracks: [{ id: "t_final", name: "V1", type: "video", index: 0, visible: true, locked: false }],
            clips: [{ id: "c_final", trackId: "t_final", mediaType: "video", startMs: 0, durationMs: 2000, versions: [] }],
            markers: [{ id: "m_final", timeMs: 500, label: "Intro" }],
          },
        },
        93
      ),

      { action: "getSnapshot", indent: 0 },
      { action: "getSnapshot", indent: 2 },
      { action: "dispose" },
      { action: "dispose" },
      { action: "getSnapshot", indent: 0 },
    ];

    const wasmResults = runCommandsOnTimelineModule(wasmCore, commands);

    if (RUN_NATIVE_TARGETS) {
      expect(existsSync(TIMELINE_CLI_PATH)).toBe(true);
      expect(existsSync(NAPI_ADDON_PATH)).toBe(true);
      const napiCore = await loadTimelineCore({ napiPath: NAPI_ADDON_PATH });
      expect(napiCore.backend).toBe("napi");

      const cppResults = runStaticTimelineCli(commands);
      const napiResults = runCommandsOnTimelineModule(napiCore, commands);

      expect(cppResults[0]?.applied).toBe("de_DE.UTF-8");

      for (let i = 1; i < commands.length; i++) {
        expect(napiResults[i], `N-API vs C++ mismatch at command #${i}`).toEqual(cppResults[i]);
        expect(wasmResults[i], `WASM vs C++ mismatch at command #${i}`).toEqual(cppResults[i]);
      }
    }

    // Spot-check idSeed determinism
    const createV1 = JSON.parse(wasmResults[1]!.json!) as { ok: boolean; domain: string; idMap: Record<string, string> };
    expect(createV1.ok).toBe(true);
    expect(createV1.domain).toBe("tracks");
    expect(createV1.idMap).toEqual({ track: v1Id });

    // Spot-check disjoint domain independence results
    const firstIndIdx = commands.findIndex((c) => c.action === "areIndependent");
    expect(JSON.parse(wasmResults[firstIndIdx]!.json!)).toEqual({
      ok: true,
      independent: true,
      domainA: "markers",
      domainB: "clips",
    });
    expect(JSON.parse(wasmResults[firstIndIdx + 1]!.json!)).toEqual({
      ok: true,
      independent: true,
      domainA: "clips",
      domainB: "markers",
    });
    expect(JSON.parse(wasmResults[firstIndIdx + 2]!.json!).independent).toBe(false);
    expect(JSON.parse(wasmResults[firstIndIdx + 3]!.json!).independent).toBe(false);
    expect(JSON.parse(wasmResults[firstIndIdx + 4]!.json!).independent).toBe(false);
    expect(JSON.parse(wasmResults[firstIndIdx + 5]!.json!).independent).toBe(false);

    // Spot-check batch rollback failedIndex
    const failBatchIdx = commands.findIndex(
      (c) => c.action === "applyBatch" && c.opsJson.includes("does_not_exist")
    );
    const failBatchOut = JSON.parse(wasmResults[failBatchIdx]!.json!) as {
      ok: boolean;
      error: { failedIndex: number };
    };
    expect(failBatchOut.ok).toBe(false);
    expect(failBatchOut.error.failedIndex).toBe(1);

    // Post-dispose check
    expect(wasmResults[commands.length - 1]!.status).toBe(NT_DOC_STATUS.ERR_DISPOSED);
  });

  it("supports undo/redo inverseDelta round-trips, disjoint markers vs clips rebase simulation, and stateless helpers identically across N-API and WASM", async () => {
    const seed = "fedcba9876543210fedcba9876543210";
    let napiMod: TimelineCoreModule | null = null;
    if (RUN_NAPI_CHECKS) {
      expect(existsSync(NAPI_ADDON_PATH)).toBe(true);
      napiMod = await loadTimelineCore({ napiPath: NAPI_ADDON_PATH });
    }
    const wasmMod = await loadTimelineCore({ preferBackend: "wasm" });

    const initial = JSON.stringify({
      fps: 30,
      width: 1920,
      height: 1080,
      durationMs: 5000,
      tracks: [
        { id: "t1", name: "V1", type: "video", index: 0, visible: true, locked: false },
      ],
      clips: [
        { id: "c1", trackId: "t1", mediaType: "video", startMs: 0, durationMs: 3000, inPointMs: 0, outPointMs: 3000, versions: [] },
      ],
      markers: [
        { id: "m1", timeMs: 1000, label: "Start" },
      ],
    });

    // 1. Disjoint markers vs clips rebase simulation:
    // Client A edits clips (moveClips), Client B concurrently adds a marker based on rev 0.
    const clipOp = JSON.stringify({ op: "moveClips", clipId: "c1", deltaMs: 500 });
    const markerOp = JSON.stringify({ op: "markers.add", id: "m2", timeMs: 2500, label: "Cue" });

    const indWasm = wasmMod.areTimelineOpsIndependent(clipOp, markerOp);
    if (napiMod !== null) {
      const indNapi = napiMod.areTimelineOpsIndependent(clipOp, markerOp);
      expect(indNapi).toEqual(indWasm);
    }
    expect(JSON.parse(indWasm.json).independent).toBe(true);

    // Apply clipOp on rev 0 -> rev 1
    const r1Wasm = wasmMod.evaluateTimelineOp(initial, clipOp, seed, 0);
    if (napiMod !== null) {
      const r1Napi = napiMod.evaluateTimelineOp(initial, clipOp, seed, 0);
      expect(r1Napi).toEqual(r1Wasm);
    }
    const r1Parsed = JSON.parse(r1Wasm.json) as {
      ok: boolean;
      domain: string;
      document: Record<string, unknown>;
      delta: Record<string, unknown>;
      inverseDelta: Record<string, unknown>;
    };
    expect(r1Parsed.ok).toBe(true);
    expect(r1Parsed.domain).toBe("clips");
    expect(r1Parsed.delta.markers).toBeUndefined();

    // Rebase markerOp onto rev 1 -> rev 2
    const rev1Doc = JSON.stringify(r1Parsed.document);
    const r2Wasm = wasmMod.evaluateTimelineOp(rev1Doc, markerOp, seed, 1);
    if (napiMod !== null) {
      const r2Napi = napiMod.evaluateTimelineOp(rev1Doc, markerOp, seed, 1);
      expect(r2Napi).toEqual(r2Wasm);
    }
    const r2Parsed = JSON.parse(r2Wasm.json) as {
      ok: boolean;
      domain: string;
      document: Record<string, unknown>;
      delta: Record<string, unknown>;
      inverseDelta: Record<string, unknown>;
    };
    expect(r2Parsed.ok).toBe(true);
    expect(r2Parsed.domain).toBe("markers");
    expect(r2Parsed.delta.removed).toBeUndefined();
    expect(r2Parsed.delta.inserted).toBeUndefined();

    // Undo rev 2 -> rev 1 -> rev 0 via inverseDelta
    const rev2Doc = JSON.stringify(r2Parsed.document);
    const undo2 = wasmMod.applyTimelineDelta(rev2Doc, JSON.stringify(r2Parsed.inverseDelta));
    if (napiMod !== null) {
      expect(napiMod.applyTimelineDelta(rev2Doc, JSON.stringify(r2Parsed.inverseDelta))).toEqual(undo2);
    }
    expect(JSON.parse(undo2.json).document).toEqual(r1Parsed.document);

    const undo1 = wasmMod.applyTimelineDelta(rev1Doc, JSON.stringify(r1Parsed.inverseDelta));
    if (napiMod !== null) {
      expect(napiMod.applyTimelineDelta(rev1Doc, JSON.stringify(r1Parsed.inverseDelta))).toEqual(undo1);
    }
    expect(JSON.parse(undo1.json).document).toEqual(JSON.parse(initial));

    // Redo rev 0 -> rev 1 -> rev 2 via forward deltas
    const redo1 = await applyTimelineDelta(initial, JSON.stringify(r1Parsed.delta), { preferBackend: "wasm" });
    expect(JSON.parse(redo1.json).document).toEqual(r1Parsed.document);
    const redo2 = await applyTimelineDelta(rev1Doc, JSON.stringify(r2Parsed.delta), { preferBackend: "wasm" });
    expect(JSON.parse(redo2.json).document).toEqual(r2Parsed.document);

    // Top-level stateless helpers + handle lifecycle
    const h = await createTimelineHandle(initial, { preferBackend: "wasm" });
    try {
      const sOp = await evaluateTimelineOp(initial, markerOp, seed, 0, { preferBackend: "wasm" });
      expect(sOp.status).toBe(NT_DOC_STATUS.OK);
      const sBatch = await evaluateTimelineBatch(
        initial,
        JSON.stringify([
          { op: "moveClips", clipId: "c1", deltaMs: 250 },
          { op: "setTimelineMeta", name: "Stateless Batch" },
        ]),
        seed,
        { preferBackend: "wasm" }
      );
      expect(sBatch.status).toBe(NT_DOC_STATUS.OK);
      const sInd = await areTimelineOpsIndependent("markers.add", "trimClip", { preferBackend: "wasm" });
      expect(JSON.parse(sInd.json).independent).toBe(true);
      expect(h.isDisposed()).toBe(false);
    } finally {
      h.dispose();
      expect(h.isDisposed()).toBe(true);
    }
  });
});
