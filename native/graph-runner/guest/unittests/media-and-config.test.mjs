import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { hostModulesPlugin } from "../host-modules.mjs";
import { transcodeVideo, trimVideoWindow } from "../host/media-native.mjs";
import { ClipEditInputError, composeClipEdits, fitClipEditResult } from "../host/compose-clip-edits.mjs";
import { AbortController } from "../env/abort-controller.mjs";
import { installIntl } from "../env/intl.mjs";
import { comparable, compareWorkspaceFiles, classifyCase } from "../../parity/run.mjs";
import * as parityCompare from "../../parity/compare.mjs";

const guestDir = dirname(dirname(fileURLToPath(import.meta.url)));

test("composeClipEdits, fitClipEditResult, and trimVideoWindow validate inputs and honor AbortSignal", async () => {
  await assert.rejects(
    () => composeClipEdits({ base: new Uint8Array([1]), segments: [], results: new Map() }),
    (err) => err instanceof ClipEditInputError && /Nothing to compose/.test(err.message)
  );

  await assert.rejects(
    () =>
      fitClipEditResult({
        result: new Uint8Array([1]),
        sliceSeconds: 1,
        offsetSeconds: 0.8,
        durationSeconds: 0.5
      }),
    (err) => err instanceof ClipEditInputError && /range does not lie inside/i.test(err.message)
  );

  const ac = new AbortController();
  ac.abort("stop-trim");
  await assert.rejects(
    () => trimVideoWindow(new Uint8Array([1, 2, 3]), 0, 1000, ac.signal),
    (err) => err === "stop-trim"
  );
  await assert.rejects(
    () => trimVideoWindow(new Uint8Array(0), 0, 1000),
    /positive finite range/i
  );
});

test("transcodeVideo delegates to host media pipeline with video filter null", async () => {
  const prevHost = globalThis.__host;
  const calls = [];
  globalThis.__host = {
    media: {
      hasEncoder: (name) => name === "libx264",
      sameFile: () => false,
      probe: async (p) => ({
        durationSec: 1.0,
        video: { width: 16, height: 16, nominalFps: 24, averageFps: 24, codec: "h264" },
        audio: null
      }),
      runPipeline: async (opts) => {
        calls.push(opts);
      }
    }
  };
  try {
    await transcodeVideo({
      inputPath: "/tmp/in.mp4",
      outPath: "/tmp/out.mp4",
      spec: { codec: "libx264", pixelFormat: "yuv420p" },
      format: "mp4",
      muxerOptions: { movflags: "+faststart" }
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].outPath, "/tmp/out.mp4");
    assert.equal(calls[0].spec.codec, "libx264");
    assert.equal(calls[0].format, "mp4");
    // ASTRA-F-GUEST-10: transcodeVideo preserves VFR timestamps without forcing fps=...
    assert.equal(calls[0].filter.graph, "[in]null[out]");
  } finally {
    globalThis.__host = prevHost;
  }
});

test("ASTRA-F-GUEST-9, ASTRA-F-GUEST-10, ASTRA-F-GUEST-27: composeClipEdits uses packetTiming duration, planned fps, and maxDurationSec without shortest", async () => {
  const prevHost = globalThis.__host;
  const runPipelineCalls = [];
  const muxStreamCopyCalls = [];
  const memFs = new Map();
  const baseBytes = new Uint8Array([1, 2, 3, 4]);
  const editBytes = new Uint8Array([5, 6, 7, 8]);

  const workDir = mkdtempSync(join(tmpdir(), "clip-edit-test-"));
  globalThis.__host = {
    files: {
      cwd: () => workDir,
      mkdtemp: (prefix) => mkdtempSync(prefix),
      mkdir: () => {},
      writeFile: (p, data) => {
        memFs.set(p, new Uint8Array(data));
      },
      readFile: (p) => memFs.get(p) ?? new Uint8Array([9, 9]),
      rm: () => {}
    },
    media: {
      hasEncoder: (name) => name === "libx264",
      sameFile: () => false,
      probe: async (src) => {
        // Replacement clip (editBytes or result-0.mp4) has nominal 60fps; base clip is 24fps VFR with audio.
        const isEdit =
          (src instanceof Uint8Array && src[0] === 5) ||
          (typeof src === "string" && src.includes("result-0.mp4"));
        if (isEdit) {
          return {
            durationSec: 1.0,
            video: { width: 16, height: 16, nominalFps: 60, averageFps: 60, constantFrameRate: true, codec: "h264" },
            audio: null
          };
        }
        return {
          durationSec: 0.8, // shorter audio or container duration
          video: { width: 16, height: 16, nominalFps: 60, averageFps: 24, constantFrameRate: false, codec: "h264" },
          audio: { codec: "aac", sampleRate: 48000, channels: 2 }
        };
      },
      // ASTRA-F-GUEST-27: VFR timestamps [0, 0.1, 0.2] with final frame held until 1.0s
      packetTiming: async (src) => {
        const isEdit = src instanceof Uint8Array && src[0] === 5;
        if (isEdit) {
          return {
            times: [0, 0.5],
            maxPacketEnd: 1.0,
            lastPacketDuration: 0.5,
            trackMetadataEnd: 1.0,
            audioEndSeconds: null
          };
        }
        return {
          times: [0, 0.1, 0.2],
          maxPacketEnd: 1.0,
          lastPacketDuration: 0.8,
          trackMetadataEnd: 1.0,
          audioEndSeconds: 0.8
        };
      },
      runPipeline: async (opts) => {
        runPipelineCalls.push(opts);
        memFs.set(opts.outPath, new Uint8Array([0xaa, 0xbb]));
      },
      muxStreamCopy: async (opts) => {
        muxStreamCopyCalls.push(opts);
        memFs.set(opts.outPath, new Uint8Array([0xcc, 0xdd]));
      }
    }
  };
  try {
    const out = await composeClipEdits({
      base: baseBytes,
      // First segment is the 60fps replacement edit; total covered = 1.0s matches packetTiming maxPacketEnd (1.0s),
      // whereas naive gap estimation would have estimated 0.3s and rejected this edit!
      segments: [
        { edit_id: "e1", asset_id: "a1", in_seconds: 0, duration_seconds: 0.5 },
        { edit_id: null, asset_id: null, in_seconds: 0.5, duration_seconds: 0.5 }
      ],
      results: new Map([["a1", { bytes: editBytes, rangeSeconds: 1.0 }]])
    });
    assert.deepEqual(out, new Uint8Array([0xcc, 0xdd]));

    // ASTRA-F-GUEST-10: planned fps is round(3 frames / 1.0s) = 3, NOT the replacement clip's 60fps,
    // and encodePicture does NOT append another fps=... filter after [outv].
    assert.equal(runPipelineCalls.length, 1);
    assert.equal(runPipelineCalls[0].fps, 3);
    assert.equal(runPipelineCalls[0].filter.output, "outv");
    assert.ok(!runPipelineCalls[0].filter.graph.includes("__transform_out"));

    // ASTRA-F-GUEST-9: muxing sets shortest: false and maxDurationSec: totalFrames / fps (1.0s).
    assert.equal(muxStreamCopyCalls.length, 1);
    assert.equal(muxStreamCopyCalls[0].shortest, false);
    assert.equal(muxStreamCopyCalls[0].maxDurationSec, 1);
  } finally {
    globalThis.__host = prevHost;
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("ASTRA-F-GUEST-10: transcodeVideo on VFR source (nominal 60, average 24) does not inject fps=60 filter", async () => {
  const prevHost = globalThis.__host;
  const calls = [];
  globalThis.__host = {
    media: {
      hasEncoder: (name) => name === "libx264",
      sameFile: () => false,
      probe: async () => ({
        durationSec: 2.0,
        video: { width: 32, height: 32, nominalFps: 60, averageFps: 24, constantFrameRate: false, codec: "h264" },
        audio: null
      }),
      runPipeline: async (opts) => calls.push(opts)
    }
  };
  try {
    await transcodeVideo({
      inputPath: "/tmp/vfr.mp4",
      outPath: "/tmp/vfr-out.mp4",
      spec: { codec: "libx264", pixelFormat: "yuv420p" }
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].filter.graph, "[in]null[out]");
  } finally {
    globalThis.__host = prevHost;
  }
});

test("ASTRA-F-GUEST-28, ASTRA-F-GUEST-29, ASTRA-F-GUEST-35: parity fixtures, workspace file verification, and scoped backend normalization", () => {
  // ASTRA-F-GUEST-28 & ASTRA-F-GUEST-29 fixture checks
  const followupPath = join(guestDir, "..", "parity", "cases", "hand", "media-followup.json");
  const followup = JSON.parse(readFileSync(followupPath, "utf8"));
  const framesCase = followup.cases.find((c) => c.id === "nodetool.video.FrameToVideo#frames");
  assert.ok(framesCase, "FrameToVideo#frames nonempty parity case must exist");
  const listNode = framesCase.graph.nodes.find((n) => n.type === "nodetool.constant.List");
  assert.ok(Array.isArray(listNode?.properties?.value) && listNode.properties.value.length >= 3);
  assert.ok(framesCase.graph.nodes.some((n) => n.type === "nodetool.video.GetVideoInfo"));
  assert.ok(framesCase.graph.nodes.some((n) => n.type === "nodetool.video.ExtractFrame"));

  const saveVideoCase = followup.cases.find((c) => c.id === "nodetool.video.SaveVideo#mp4");
  assert.deepEqual(saveVideoCase?.expected_workspace_files, ["saved.mp4"]);

  // ASTRA-F-GUEST-29: compareWorkspaceFiles & classifyCase detect missing/corrupted saved.mp4
  const tmp = mkdtempSync(join(tmpdir(), "parity-ws-test-"));
  try {
    const refDir = mkdtempSync(join(tmp, "ref-"));
    const natDir = mkdtempSync(join(tmp, "nat-"));
    writeFileSync(join(refDir, "saved.mp4"), Buffer.from([0, 1, 2, 3]));
    const caseDef = {
      id: "nodetool.video.SaveVideo#mp4",
      expected_workspace_files: ["saved.mp4"],
      workspaces: { reference: refDir, native: natDir }
    };
    const okMessages = [{ type: "job_update", job_id: "j1", status: "completed" }];
    const okNat = { status: 0, stdout: JSON.stringify(okMessages[0]) + "\n", stderr: "" };

    // Missing saved.mp4 in native -> mismatch
    const missingVerdict = classifyCase(caseDef, { messages: okMessages }, okNat, parityCompare);
    assert.equal(missingVerdict.status, "mismatch");
    assert.match(missingVerdict.reason, /missing in native: saved\.mp4/);

    // Truncated/corrupted saved.mp4 in native -> mismatch
    writeFileSync(join(natDir, "saved.mp4"), Buffer.from([0, 1]));
    assert.match(compareWorkspaceFiles(caseDef, parityCompare) ?? "", /content mismatch/);

    // Matching saved.mp4 -> parity
    writeFileSync(join(natDir, "saved.mp4"), Buffer.from([0, 1, 2, 3]));
    const passVerdict = classifyCase(caseDef, { messages: okMessages }, okNat, parityCompare);
    assert.equal(passVerdict.status, "parity");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  // ASTRA-F-GUEST-35: comparable() normalizes backend name ONLY in error fields, preserving output_update verbatim
  const refMsgs = [
    { type: "output_update", output_name: "text", value: 'cap is not granted on backend "server-context"' },
    { type: "node_update", node_id: "n1", status: "error", error: 'cap is not granted on backend "server-context"' },
    { type: "job_update", status: "failed", error: 'cap is not granted on backend "server-context"' }
  ];
  const natMsgs = [
    { type: "output_update", output_name: "text", value: 'cap is not granted on backend "native"' },
    { type: "node_update", node_id: "n1", status: "error", error: 'cap is not granted on backend "native"' },
    { type: "job_update", status: "failed", error: 'cap is not granted on backend "native"' }
  ];
  const normRef = comparable(refMsgs);
  const normNat = comparable(natMsgs);
  // Output values remain distinct
  assert.equal(normRef[0].value, 'cap is not granted on backend "server-context"');
  assert.equal(normNat[0].value, 'cap is not granted on backend "native"');
  // Error fields are normalized identically
  assert.equal(normRef[1].error, normNat[1].error);
  assert.equal(normRef[2].error, normNat[2].error);
});

test("legacy guest/env/intl.mjs validates entire locale lists and deduplicates supportedLocalesOf", () => {
  const target = {};
  installIntl(target);
  assert.throws(() => new target.Intl.NumberFormat(["en-US", "bad_locale!"]), RangeError);
  assert.deepEqual(target.Intl.NumberFormat.supportedLocalesOf(["en-us", "EN-US", "fr-FR", "en"]), ["en-US", "en"]);
});

test("guest/host/config.mjs bundles real pure config helpers and logger hook", async () => {
  const result = await build({
    entryPoints: [join(guestDir, "host", "config.mjs")],
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
    plugins: [hostModulesPlugin()]
  });
  const code = result.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  const mod = await import(dataUrl);

  assert.equal(mod.IS_NODE, false);
  assert.equal(
    mod.redactPrivateKeys("-----BEGIN PRIVATE KEY-----\nSECRET\n-----END PRIVATE KEY-----"),
    "[REDACTED:private-key]"
  );
  const redactor = mod.createTraceTextRedactor(new Set(["supersecretvalue123"]));
  assert.equal(redactor("val=supersecretvalue123"), "val=[REDACTED:secret]");
  assert.equal(mod.redactTraceText("token=abcdef12345"), "token=[REDACTED:credential]");
  assert.ok(Array.isArray(mod.settingCatalog()) && mod.settingCatalog().length > 0);
  assert.ok(mod.settingDefinition("OPENAI_API_KEY")?.isSecret === true);
  assert.equal(mod.packageManifestSchema.safeParse({ main: "./index.js" }).success, true);

  // setLogHook intercepts guest logger messages
  const seen = [];
  const prevHost = globalThis.__host;
  globalThis.__host = { log: (level, msg) => seen.push([level, msg]) };
  try {
    mod.setLogHook(({ message, args }) => ({ message: `[HOOKED] ${message}`, args }));
    mod.createLogger("test.logger").info("hello");
    assert.equal(seen.length, 1);
    assert.match(seen[0][1], /\[HOOKED\] hello/);
  } finally {
    mod.setLogHook(null);
    globalThis.__host = prevHost;
  }
});
