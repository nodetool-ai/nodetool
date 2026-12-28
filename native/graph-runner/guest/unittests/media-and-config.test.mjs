import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { hostModulesPlugin } from "../host-modules.mjs";
import { transcodeVideo, trimVideoWindow } from "../host/media-native.mjs";
import { ClipEditInputError, composeClipEdits, fitClipEditResult } from "../host/compose-clip-edits.mjs";
import { AbortController } from "../env/abort-controller.mjs";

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
  } finally {
    globalThis.__host = prevHost;
  }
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
