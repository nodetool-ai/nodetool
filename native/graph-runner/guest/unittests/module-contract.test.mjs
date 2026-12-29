import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MODULES, NODE_EXCEPTIONS, REASONS } from "../module-contract.mjs";
import { contractPlugin } from "../module-contract-build.mjs";
import { localAdmission } from "../local-nodes.mjs";
import { setTimeout as delay, setImmediate as immediate, setInterval as interval } from "../host/timers-promises.mjs";
import { AbortController } from "../env/abort-controller.mjs";
import { build } from "esbuild";

const guestDir = dirname(dirname(fileURLToPath(import.meta.url)));

test("module-contract has ported F4/F5 builtins and runtime/config pure helpers", () => {
  // Ported Node builtins
  for (const mod of ["node:events", "node:stream", "node:stream/promises", "node:stream/web", "node:zlib", "node:timers/promises"]) {
    assert.ok(MODULES[mod]?.provider, `${mod} should have a guest provider`);
    assert.equal(MODULES[mod].whole, undefined, `${mod} should no longer be whole-unavailable`);
    assert.ok(existsSync(join(guestDir, MODULES[mod].provider)), `provider missing for ${mod}`);
  }

  // Ported node:crypto exports
  for (const name of ["createCipheriv", "createDecipheriv", "pbkdf2Sync", "randomInt", "timingSafeEqual"]) {
    assert.equal(MODULES["node:crypto"].exports[name]?.kind, "guest-impl", `node:crypto.${name} should be implemented`);
  }

  // Ported @nodetool-ai/runtime pure helpers & media
  for (const name of [
    "RECOMMENDED_MODELS",
    "createSemaphore",
    "estimatePromptTokens",
    "headlessDenialReason",
    "isProviderGenerationsUnsupported",
    "isRunBudget",
    "objectTrackingRequestSchema",
    "parseObjectTrackingResult",
    "withSpan",
    "withAgentSpanGen"
  ]) {
    assert.equal(MODULES["@nodetool-ai/runtime"].exports[name]?.kind, "guest", `runtime.${name} should be wired`);
  }
  assert.equal(MODULES["@nodetool-ai/runtime/cost-calculator"].exports.calculateChatCost?.kind, "guest");
  assert.equal(MODULES["@nodetool-ai/runtime/media"].exports.transcodeVideo?.kind, "host");
  assert.equal(MODULES["@nodetool-ai/runtime/compose-clip-edits"].exports.composeClipEdits?.kind, "guest-impl");
  assert.equal(MODULES["@nodetool-ai/runtime/compose-clip-edits"].exports.fitClipEditResult?.kind, "guest-impl");
  assert.equal(MODULES["@nodetool-ai/runtime/trim-video-window"].exports.trimVideoWindow?.kind, "guest-impl");

  // Ported @nodetool-ai/config pure helpers
  for (const name of [
    "createTraceTextRedactor",
    "packageManifestSchema",
    "redactPrivateKeys",
    "redactTraceText",
    "settingCatalog",
    "settingDefinition"
  ]) {
    assert.equal(MODULES["@nodetool-ai/config"].exports[name]?.kind, "guest", `config.${name} should be wired`);
  }
  assert.equal(MODULES["@nodetool-ai/config"].exports.setLogHook?.kind, "guest-impl");

  // Every unavailable entry uses a valid reason and non-empty note, and server-only / native-addon stay classified.
  for (const [spec, rec] of Object.entries(MODULES)) {
    if (rec.whole) {
      assert.ok(REASONS[rec.whole.reason], `${spec}: invalid whole reason ${rec.whole.reason}`);
      assert.ok(rec.whole.note, `${spec}: missing note`);
    }
    for (const [name, entry] of Object.entries(rec.exports ?? {})) {
      if (entry.kind === "unavailable") {
        assert.ok(REASONS[entry.reason], `${spec}.${name}: invalid reason ${entry.reason}`);
        assert.ok(entry.note, `${spec}.${name}: missing note`);
      }
    }
  }
  assert.equal(MODULES.playwright.whole.reason, "host-binary");
  assert.equal(MODULES["onnxruntime-node"].whole.reason, "native-addon");
  assert.equal(MODULES["@nodetool-ai/runtime"].exports.generationRegistry.reason, "server-only");

  // RenderTimeline exceptions no longer list newly ported exports.
  const rtExceptions = new Set(NODE_EXCEPTIONS["nodetool.timeline.RenderTimeline"].exports);
  assert.equal(rtExceptions.has("@nodetool-ai/runtime/media.transcodeVideo"), false);
  assert.equal(rtExceptions.has("node:timers/promises.setImmediate"), false);
  assert.equal(rtExceptions.has("node:zlib.crc32"), false);
});

test("localAdmission admits newly qualified portable video and variable nodes", () => {
  const { types } = localAdmission();
  const admitted = new Set(types);
  for (const type of [
    "nodetool.variable.GetVariable",
    "nodetool.video.Fps",
    "nodetool.video.FrameToVideo",
    "nodetool.video.GetVideoInfo",
    "nodetool.video.Keyframe",
    "nodetool.video.SaveVideo"
  ]) {
    assert.ok(admitted.has(type), `${type} should be admitted in local-nodes.mjs`);
  }
});

test("timers/promises setTimeout and setImmediate resolve values and honor AbortSignal", async () => {
  assert.equal(await delay(5, "done"), "done");
  assert.equal(await immediate("now"), "now");

  const ac = new AbortController();
  ac.abort("cancelled");
  await assert.rejects(
    () => delay(50, "x", { signal: ac.signal }),
    (e) => e instanceof Error && e.name === "AbortError" && e.code === "ABORT_ERR" && e.cause === "cancelled"
  );
  await assert.rejects(
    () => immediate("x", { signal: ac.signal }),
    (e) => e instanceof Error && e.name === "AbortError" && e.code === "ABORT_ERR" && e.cause === "cancelled"
  );

  // ASTRA-F-GUEST-33: setInterval honors AbortError with cause and cleans up on break.
  const ac2 = new AbortController();
  let ticks = 0;
  for await (const val of interval(10, "tick", { signal: ac2.signal })) {
    assert.equal(val, "tick");
    ticks += 1;
    if (ticks === 2) break;
  }
  assert.equal(ticks, 2);

  const ac3 = new AbortController();
  ac3.abort("stop-interval");
  await assert.rejects(async () => {
    for await (const _v of interval(10, "tick", { signal: ac3.signal })) {
      // unreachable
    }
  }, (e) => e instanceof Error && e.name === "AbortError" && e.code === "ABORT_ERR" && e.cause === "stop-interval");
});

test("ASTRA-F-GUEST-24: CJS require() and ESM import of events and stream both receive constructible classes via contractPlugin", async () => {
  const result = await build({
    stdin: {
      contents: `
        const EventsCjs = require("events");
        const NodeEventsCjs = require("node:events");
        const StreamCjs = require("stream");
        const NodeStreamCjs = require("node:stream");
        import EventsEsm, { EventEmitter } from "node:events";
        import StreamEsm, { Readable, Writable } from "node:stream";
        export const report = {
          eventsCjsType: typeof EventsCjs,
          nodeEventsCjsType: typeof NodeEventsCjs,
          eventsConstructed: new EventsCjs() instanceof EventEmitter,
          eventsStaticOnce: typeof EventsCjs.once,
          eventsEsmSame: EventsEsm === EventEmitter,
          streamCjsType: typeof StreamCjs,
          nodeStreamCjsType: typeof NodeStreamCjs,
          streamConstructed: new StreamCjs() instanceof StreamEsm,
          streamReadable: StreamCjs.Readable === Readable,
          streamWritable: StreamCjs.Writable === Writable
        };
      `,
      resolveDir: guestDir,
      loader: "js"
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
    plugins: [contractPlugin()]
  });
  const code = result.outputFiles[0].text;
  const mod = await import(`data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`);
  assert.deepEqual(mod.report, {
    eventsCjsType: "function",
    nodeEventsCjsType: "function",
    eventsConstructed: true,
    eventsStaticOnce: "function",
    eventsEsmSame: true,
    streamCjsType: "function",
    nodeStreamCjsType: "function",
    streamConstructed: true,
    streamReadable: true,
    streamWritable: true
  });
});
