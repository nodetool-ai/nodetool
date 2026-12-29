import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { missingRuntimeDetailsOf, missingRuntimePackageOf } from "@nodetool-ai/protocol";
import { fromReply, toBinaryWire } from "../values.mjs";
import { MODULES } from "../module-contract.mjs";
import {
  connectPythonBridgeForGraph,
  describePythonMeta,
  pythonInputMode,
  pythonOutputCorrelation,
  resolvedPythonTypeEntry,
  resolvePythonNodeExecutor
} from "./python.mjs";

const ALL_PYTHON_OPS = [
  "python:connect",
  "python:job_start",
  "python:job_end",
  "python:execute",
  "python:stream_open",
  "python:stream_next",
  "python:stream_close",
  "python:evict",
  "python:close"
];

function installMockHost(handlers, { granted = ALL_PYTHON_OPS, binary = ALL_PYTHON_OPS } = {}) {
  const grantedSet = new Set(granted);
  const binarySet = new Set(binary);
  const calls = [];
  const logs = [];
  globalThis.__host = {
    log(level, message) {
      logs.push({ level, message });
    },
    context: {
      has: (op) => grantedSet.has(op),
      isAsync: (op) => grantedSet.has(op),
      isBinary: (op) => binarySet.has(op),
      async callAsync(op, text, blobs) {
        const parsed = fromReply(blobs ? { text, blobs } : text);
        calls.push({ op, payload: parsed, rawText: text, blobs });
        const handler = handlers[op];
        if (!handler) {
          throw new Error(`Unexpected mock host op: ${op}`);
        }
        const result = await handler(parsed, { text, blobs });
        if (typeof result === "string" || (result && typeof result === "object" && "text" in result && "blobs" in result)) {
          return result;
        }
        const wire = toBinaryWire(result ?? {});
        return wire.blobs ? wire : wire.text;
      }
    }
  };
  return { calls, logs };
}

const savedWorkerUrl = process.env.NODETOOL_WORKER_URL;
const savedWorkerToken = process.env.NODETOOL_WORKER_TOKEN;

afterEach(() => {
  delete globalThis.__host;
  if (savedWorkerUrl === undefined) delete process.env.NODETOOL_WORKER_URL;
  else process.env.NODETOOL_WORKER_URL = savedWorkerUrl;
  if (savedWorkerToken === undefined) delete process.env.NODETOOL_WORKER_TOKEN;
  else process.env.NODETOOL_WORKER_TOKEN = savedWorkerToken;
});

describe("connectPythonBridgeForGraph", () => {
  test("short-circuits returning null with zero host calls for pure-TS and empty graphs", async () => {
    const { calls } = installMockHost({
      "python:connect": () => {
        throw new Error("should not be called");
      }
    });

    assert.equal(await connectPythonBridgeForGraph([{ type: "nodetool.constant.String" }], () => true), null);
    assert.equal(await connectPythonBridgeForGraph([], () => false), null);
    assert.equal(
      await connectPythonBridgeForGraph([{ type: "" }, { type: undefined }, { type: "ts.Node" }], (t) => t === "ts.Node"),
      null
    );
    assert.equal(calls.length, 0);
  });

  test("maps missing python:connect grant to MissingRuntimePackageError for known Python nodes or explicit wsUrl", async () => {
    const { logs } = installMockHost({}, { granted: [] });

    await assert.rejects(
      connectPythonBridgeForGraph([{ type: "huggingface.vision.Classify" }], () => false),
      (err) => {
        assert.equal(missingRuntimePackageOf(err), "python");
        assert.equal(missingRuntimeDetailsOf(err)?.reason, "missing");
        return true;
      }
    );

    await assert.rejects(
      connectPythonBridgeForGraph([{ type: "custom.Node" }], () => false, { wsUrl: "ws://worker:9000" }),
      (err) => missingRuntimePackageOf(err) === "python"
    );

    const fallback = await connectPythonBridgeForGraph([{ type: "custom.UnknownNode" }], () => false);
    assert.equal(fallback, null);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].level, "warn");
  });

  test("maps MISSING_RUNTIME:python: errors from python:connect to MissingRuntimePackageError", async () => {
    const causeError = new Error("MISSING_RUNTIME:python: python3 binary not found");
    installMockHost({
      "python:connect": () => {
        throw causeError;
      }
    });

    await assert.rejects(
      connectPythonBridgeForGraph([{ type: "mlx.TextToImage" }], () => false),
      (err) => {
        assert.equal(missingRuntimePackageOf(err), "python");
        assert.equal(missingRuntimeDetailsOf(err)?.reason, "missing");
        assert.equal(err.cause, causeError);
        return true;
      }
    );

    await assert.rejects(
      connectPythonBridgeForGraph([{ type: "custom.Node" }], () => false, { wsUrl: "ws://remote:8080" }),
      (err) => {
        assert.equal(missingRuntimePackageOf(err), "python");
        assert.equal(err.cause, causeError);
        return true;
      }
    );
  });

  test("handles non-missing python:connect errors matching python-graph-resolver policy", async () => {
    const { logs } = installMockHost({
      "python:connect": () => {
        throw new Error("worker crashed on startup");
      }
    });

    // Known Python node -> broken runtime package error.
    await assert.rejects(
      connectPythonBridgeForGraph([{ type: "huggingface.audio.Transcribe" }], () => false),
      (err) => {
        assert.equal(missingRuntimePackageOf(err), "python");
        assert.equal(missingRuntimeDetailsOf(err)?.reason, "broken");
        return true;
      }
    );

    // Explicit remote wsUrl -> surfaces the original error.
    await assert.rejects(
      connectPythonBridgeForGraph([{ type: "custom.Node" }], () => false, { wsUrl: "ws://remote:8080" }),
      /worker crashed on startup/
    );

    // Local unknown non-Python node -> logs warning and returns null.
    const result = await connectPythonBridgeForGraph([{ type: "typo.Missing" }], () => false);
    assert.equal(result, null);
    assert.ok(logs.some((entry) => entry.level === "warn" && entry.message.includes("worker crashed on startup")));
  });

  test("connects and forwards bridge options, job lifecycle, eviction, and idempotent close", async () => {
    const nodes = [
      {
        node_type: "huggingface.image.Upscale",
        title: "Upscale",
        description: "Upscale image",
        properties: [],
        outputs: [{ name: "image", type: { type: "ImageRef" } }],
        required_settings: ["HF_TOKEN"],
        requires_vram_gb: 6
      }
    ];
    const { calls, logs } = installMockHost({
      "python:connect": () => ({ connected: true, protocolVersion: 4, nodes }),
      "python:job_start": () => ({ ok: true }),
      "python:job_end": (req) => {
        if (req.reason === "failed") throw new Error("worker already exiting");
        return { ok: true };
      },
      "python:evict": () => ({ evicted: ["model-a"], freed_vram_gb: 4.5 }),
      "python:close": () => ({ ok: true })
    });

    const bridge = await connectPythonBridgeForGraph(
      [{ type: "ts.Known" }, { type: "huggingface.image.Upscale" }],
      (t) => t === "ts.Known",
      { wsUrl: "ws://worker:7777", workerToken: "tok", pythonPath: "/opt/py/bin/python", workerArgs: ["-m", "worker"] }
    );

    assert.ok(bridge);
    assert.equal(bridge.isConnected, true);
    assert.equal(bridge.hasNodeType("huggingface.image.Upscale"), true);
    assert.equal(bridge.hasNodeType("unknown.Node"), false);
    assert.deepEqual(bridge.getNodeMetadata(), nodes);
    assert.equal(bridge.supportsJobLifecycle(), true);
    assert.equal(bridge.pendingRequestCount, 0);

    assert.deepEqual(calls[0], {
      op: "python:connect",
      payload: {
        wsUrl: "ws://worker:7777",
        workerToken: "tok",
        command: "/opt/py/bin/python",
        args: ["-m", "worker"]
      },
      rawText: calls[0].rawText,
      blobs: undefined
    });

    await bridge.jobStart({ jobId: "job-1", workflowId: null, userId: "user-1" });
    assert.deepEqual(calls.at(-1).payload, { jobId: "job-1", userId: "user-1" });

    // jobEnd swallows worker errors so bookkeeping never breaks run settlement.
    await bridge.jobEnd({ jobId: "job-1", workflowId: "wf-1", userId: "user-1", reason: "failed" });
    assert.deepEqual(calls.at(-1).payload, {
      jobId: "job-1",
      workflowId: "wf-1",
      userId: "user-1",
      reason: "failed"
    });
    assert.ok(logs.some((entry) => entry.level === "warn" && entry.message.includes("job.end failed")));

    const evictResult = await bridge.evictModels({ node_ids: ["n1"], job_id: "job-1", target_vram_gb: 4 });
    assert.deepEqual(evictResult, { evicted: ["model-a"], freed_vram_gb: 4.5 });
    assert.deepEqual(calls.at(-1).payload, { node_ids: ["n1"], job_id: "job-1", target_vram_gb: 4 });

    await bridge.close();
    assert.equal(bridge.isConnected, false);
    assert.equal(bridge.supportsJobLifecycle(), false);
    const closeCalls = calls.filter((c) => c.op === "python:close").length;
    assert.equal(closeCalls, 1);

    // Second close is a no-op.
    await bridge.close();
    assert.equal(calls.filter((c) => c.op === "python:close").length, 1);
  });

  test("gates job lifecycle and eviction on protocolVersion >= 4", async () => {
    const { calls } = installMockHost({
      "python:connect": () => ({
        connected: true,
        protocolVersion: 3,
        nodes: [{ node_type: "py.Legacy", outputs: [], required_settings: [] }]
      })
    });

    const bridge = await connectPythonBridgeForGraph([{ type: "py.Legacy" }], () => false);
    assert.ok(bridge);
    assert.equal(bridge.supportsJobLifecycle(), false);
    await bridge.jobStart({ jobId: "j1" });
    await bridge.jobEnd({ jobId: "j1", reason: "completed" });
    assert.deepEqual(await bridge.evictModels({ job_id: "j1" }), { evicted: [] });
    assert.deepEqual(calls.map((c) => c.op), ["python:connect"]);
  });
});

describe("resolvePythonNodeExecutor", () => {
  test("mirrors python-graph-resolver when bridge is absent, disconnected, or lacks node type", async () => {
    assert.equal(resolvePythonNodeExecutor(null, { id: "n1", type: "unknown.Node" }), null);
    assert.throws(
      () => resolvePythonNodeExecutor(null, { id: "n2", type: "huggingface.text.Generate" }),
      (err) => missingRuntimePackageOf(err) === "python"
    );

    installMockHost({
      "python:connect": () => ({
        connected: true,
        protocolVersion: 4,
        nodes: [{ node_type: "py.Known", outputs: [], required_settings: [] }]
      }),
      "python:close": () => ({ ok: true })
    });
    const bridge = await connectPythonBridgeForGraph([{ type: "py.Known" }], () => false);
    assert.equal(resolvePythonNodeExecutor(bridge, { id: "n3", type: "py.Other" }), null);

    await bridge.close();
    assert.throws(
      () => resolvePythonNodeExecutor(bridge, { id: "n4", type: "mlx.Generate" }),
      (err) => missingRuntimePackageOf(err) === "python"
    );
  });

  test("executes via python:stream_open/next/close, delivers live events, returns materialized outputs, and keeps secrets/media out of JS", async () => {
    const binaryChunk = new Uint8Array([10, 20, 30, 40]);
    const inlineInputBytes = new Uint8Array([1, 2, 3]);
    const nextItems = [
      {
        kind: "event",
        event: { type: "node_progress", node_id: "node-1", progress: 1, total: 2, workflow_id: "wf-9" }
      },
      {
        kind: "event",
        event: { type: "log_update", node_id: "node-1", node_name: "Upscale", content: "halfway", severity: "info" }
      },
      {
        kind: "event",
        event: { type: "binary_update", node_id: "node-1", output_name: "preview", binary: binaryChunk }
      },
      {
        kind: "result",
        outputs: { image: { type: "image", uri: "asset://0123456789abcdef0123456789abcdef", asset_id: "0123456789abcdef0123456789abcdef" } }
      }
    ];

    let pendingDuringNext = -1;
    const { calls } = installMockHost({
      "python:connect": () => ({
        connected: true,
        protocolVersion: 4,
        nodes: [
          {
            node_type: "huggingface.image.Upscale",
            outputs: [{ name: "image", type: { type: "ImageRef" } }],
            required_settings: ["HF_TOKEN"],
            requires_vram_gb: 8
          }
        ]
      }),
      "python:stream_open": () => ({ streamId: "stream-42" }),
      "python:stream_next": () => {
        pendingDuringNext = bridge.pendingRequestCount;
        return nextItems.shift() ?? { kind: "done" };
      },
      "python:stream_close": () => ({ ok: true })
    });

    const bridge = await connectPythonBridgeForGraph([{ type: "huggingface.image.Upscale" }], () => false);
    const executor = resolvePythonNodeExecutor(bridge, { id: "node-1", type: "huggingface.image.Upscale" });
    assert.ok(executor);

    const posted = [];
    let secretReadCount = 0;
    const context = {
      jobId: "job-9",
      workflowId: "wf-9",
      userId: "user-9",
      signal: new AbortController().signal,
      postMessage: (msg) => posted.push(msg),
      getSecret: async () => {
        secretReadCount += 1;
        return "should-not-be-read-in-js";
      }
    };

    const outputs = await executor.process(
      {
        image: { type: "image", uri: "asset://abcdef0123456789abcdef0123456789" },
        inlineMask: inlineInputBytes,
        _secrets: { leaked: "nope" },
        __internal: true
      },
      context
    );

    assert.equal(secretReadCount, 0);
    assert.equal(pendingDuringNext, 1);
    assert.equal(bridge.pendingRequestCount, 0);

    const openCall = calls.find((c) => c.op === "python:stream_open");
    assert.ok(openCall);
    assert.equal(openCall.payload.mode, "execute");
    assert.equal(openCall.payload.nodeType, "huggingface.image.Upscale");
    assert.equal(openCall.payload.nodeId, "node-1");
    assert.equal(openCall.payload.jobId, "job-9");
    assert.equal(openCall.payload.workflowId, "wf-9");
    assert.equal(openCall.payload.userId, "user-9");
    assert.equal(openCall.payload.requiresVramGb, 8);
    assert.deepEqual(openCall.payload.requiredSettings, ["HF_TOKEN"]);
    assert.deepEqual(openCall.payload.outputTypes, { image: "ImageRef" });
    assert.deepEqual(openCall.payload.inputs.image, { type: "image", uri: "asset://abcdef0123456789abcdef0123456789" });
    assert.deepEqual(openCall.payload.inputs.inlineMask, inlineInputBytes);
    assert.equal(openCall.blobs?.length, 1);
    assert.equal("_secrets" in openCall.payload.inputs, false);
    assert.equal("__internal" in openCall.payload.inputs, false);

    assert.equal(posted.length, 3);
    assert.equal(posted[0].type, "node_progress");
    assert.equal(posted[1].type, "log_update");
    assert.equal(posted[2].type, "binary_update");
    assert.deepEqual(posted[2].binary, binaryChunk);

    assert.deepEqual(outputs, {
      image: { type: "image", uri: "asset://0123456789abcdef0123456789abcdef", asset_id: "0123456789abcdef0123456789abcdef" }
    });
    assert.equal(calls.filter((c) => c.op === "python:stream_close").length, 1);
  });

  test("streams chunks and live events via genProcess with mode='stream'", async () => {
    const queue = [
      { kind: "event", event: { type: "node_progress", node_id: "s1", progress: 1, total: 3 } },
      { kind: "chunk", outputs: { text: "hello " } },
      { kind: "chunk", outputs: { text: "world" } },
      { kind: "done" }
    ];
    const { calls } = installMockHost({
      "python:connect": () => ({
        connected: true,
        protocolVersion: 4,
        nodes: [
          {
            node_type: "huggingface.text.StreamTokens",
            outputs: [{ name: "text", type: { type: "str" } }],
            required_settings: [],
            is_streaming_output: true
          }
        ]
      }),
      "python:stream_open": () => ({ streamId: "stream-tokens" }),
      "python:stream_next": () => queue.shift() ?? { kind: "done" },
      "python:stream_close": () => ({ ok: true })
    });

    const bridge = await connectPythonBridgeForGraph([{ type: "huggingface.text.StreamTokens" }], () => false);
    const executor = resolvePythonNodeExecutor(bridge, { id: "s1", type: "huggingface.text.StreamTokens" });

    const posted = [];
    const chunks = [];
    for await (const chunk of executor.genProcess({ prompt: "hi" }, { postMessage: (m) => posted.push(m) })) {
      chunks.push(chunk);
    }

    assert.equal(calls.find((c) => c.op === "python:stream_open")?.payload.mode, "stream");
    assert.deepEqual(posted, [{ type: "node_progress", node_id: "s1", progress: 1, total: 3 }]);
    assert.deepEqual(chunks, [{ text: "hello " }, { text: "world" }]);
    assert.equal(calls.filter((c) => c.op === "python:stream_close").length, 1);
    assert.equal(bridge.pendingRequestCount, 0);
  });

  test("calls python:stream_close when AbortSignal fires during execution or streaming", async () => {
    let releaseNext = null;
    const closedIds = [];
    const { calls } = installMockHost({
      "python:connect": () => ({
        connected: true,
        protocolVersion: 4,
        nodes: [{ node_type: "py.LongNode", outputs: [], required_settings: [] }]
      }),
      "python:stream_open": () => ({ streamId: "stream-abort" }),
      "python:stream_next": () =>
        new Promise((resolve) => {
          releaseNext = resolve;
        }),
      "python:stream_close": (req) => {
        closedIds.push(req.streamId);
        releaseNext?.({ kind: "done" });
        return { ok: true };
      }
    });

    const bridge = await connectPythonBridgeForGraph([{ type: "py.LongNode" }], () => false);
    const executor = resolvePythonNodeExecutor(bridge, { id: "n-abort", type: "py.LongNode" });

    const controller = new AbortController();
    const runPromise = executor.process({ steps: 100 }, { signal: controller.signal });

    // Wait until python:stream_next is actually in flight.
    while (!releaseNext) {
      await new Promise((r) => setTimeout(r, 5));
    }
    controller.abort(Object.assign(new Error("user cancelled"), { name: "AbortError" }));

    await assert.rejects(runPromise, /user cancelled/);
    assert.deepEqual(closedIds, ["stream-abort"]);
    assert.equal(calls.filter((c) => c.op === "python:stream_close").length, 1);
    assert.equal(bridge.pendingRequestCount, 0);

    // Already-aborted signal fails before calling python:stream_open.
    const openCountBefore = calls.filter((c) => c.op === "python:stream_open").length;
    await assert.rejects(executor.process({ steps: 1 }, { signal: controller.signal }), /user cancelled/);
    assert.equal(calls.filter((c) => c.op === "python:stream_open").length, openCountBefore);
  });

  test("closes stream when consumer breaks early out of genProcess", async () => {
    let chunkIndex = 0;
    const { calls } = installMockHost({
      "python:connect": () => ({
        connected: true,
        protocolVersion: 4,
        nodes: [{ node_type: "py.Stream", outputs: [{ name: "n", type: { type: "int" } }], required_settings: [], is_streaming_output: true }]
      }),
      "python:stream_open": () => ({ streamId: "stream-early" }),
      "python:stream_next": () => ({ kind: "chunk", outputs: { n: ++chunkIndex } }),
      "python:stream_close": () => ({ ok: true })
    });

    const bridge = await connectPythonBridgeForGraph([{ type: "py.Stream" }], () => false);
    const executor = resolvePythonNodeExecutor(bridge, { id: "s2", type: "py.Stream" });

    const seen = [];
    for await (const chunk of executor.genProcess({}, {})) {
      seen.push(chunk.n);
      if (seen.length === 2) break;
    }

    assert.deepEqual(seen, [1, 2]);
    assert.equal(calls.filter((c) => c.op === "python:stream_close").length, 1);
    assert.equal(bridge.pendingRequestCount, 0);
  });

  test("falls back to python:execute when python:stream_open is not granted", async () => {
    const { calls } = installMockHost(
      {
        "python:connect": () => ({
          connected: true,
          protocolVersion: 4,
          nodes: [{ node_type: "py.Simple", outputs: [{ name: "out", type: { type: "str" } }], required_settings: [] }]
        }),
        "python:execute": () => ({
          outputs: { out: "ok" },
          events: [{ type: "log_update", node_id: "n5", content: "done", severity: "info" }]
        })
      },
      { granted: ["python:connect", "python:execute"] }
    );

    const bridge = await connectPythonBridgeForGraph([{ type: "py.Simple" }], () => false);
    const executor = resolvePythonNodeExecutor(bridge, { id: "n5", type: "py.Simple" });

    const posted = [];
    const outputs = await executor.process({ x: 1 }, { postMessage: (e) => posted.push(e) });
    assert.deepEqual(outputs, { out: "ok" });
    assert.deepEqual(posted, [{ type: "log_update", node_id: "n5", content: "done", severity: "info" }]);
    assert.equal(calls.filter((c) => c.op === "python:execute").length, 1);
  });

  test("genProcess yields terminal result when no chunks were emitted", async () => {
    const queue = [
      { kind: "result", outputs: { answer: 42 } },
      { kind: "done" }
    ];
    installMockHost({
      "python:connect": () => ({
        connected: true,
        protocolVersion: 4,
        nodes: [{ node_type: "py.SingleInStream", outputs: [{ name: "answer", type: { type: "int" } }], required_settings: [], is_streaming_output: true }]
      }),
      "python:stream_open": () => ({ streamId: "stream-single" }),
      "python:stream_next": () => queue.shift() ?? { kind: "done" },
      "python:stream_close": () => ({ ok: true })
    });

    const bridge = await connectPythonBridgeForGraph([{ type: "py.SingleInStream" }], () => false);
    const executor = resolvePythonNodeExecutor(bridge, { id: "s3", type: "py.SingleInStream" });
    const items = [];
    for await (const item of executor.genProcess({}, {})) {
      items.push(item);
    }
    assert.deepEqual(items, [{ answer: 42 }]);
  });

  test("closes late-arriving streamId if AbortSignal fires during python:stream_open", async () => {
    let finishOpen = null;
    const closedIds = [];
    installMockHost({
      "python:connect": () => ({
        connected: true,
        protocolVersion: 4,
        nodes: [{ node_type: "py.SlowOpen", outputs: [], required_settings: [] }]
      }),
      "python:stream_open": () =>
        new Promise((resolve) => {
          finishOpen = resolve;
        }),
      "python:stream_close": (req) => {
        closedIds.push(req.streamId);
        return { ok: true };
      }
    });

    const bridge = await connectPythonBridgeForGraph([{ type: "py.SlowOpen" }], () => false);
    const executor = resolvePythonNodeExecutor(bridge, { id: "s4", type: "py.SlowOpen" });
    const controller = new AbortController();
    const pending = executor.process({}, { signal: controller.signal });

    while (!finishOpen) {
      await new Promise((r) => setTimeout(r, 5));
    }
    controller.abort(Object.assign(new Error("aborted during open"), { name: "AbortError" }));
    await assert.rejects(pending, /aborted during open/);

    finishOpen({ streamId: "stream-late" });
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(closedIds, ["stream-late"]);
    assert.equal(bridge.pendingRequestCount, 0);
  });

  test("module-contract maps connectPythonBridgeForGraph and resolvePythonNodeExecutor to host/python.mjs", () => {
    const runtimeExports = MODULES["@nodetool-ai/runtime"].exports;
    assert.deepEqual(runtimeExports.connectPythonBridgeForGraph, { kind: "guest-impl", file: "host/python.mjs" });
    assert.deepEqual(runtimeExports.resolvePythonNodeExecutor, { kind: "guest-impl", file: "host/python.mjs" });
  });
});

describe("ASTRA-PY-5: cancellation cleanup for python:stream_close and python:job_end", () => {
  test("closes active streams paused between pulls and awaits stream_close before jobEnd under cancellation", async () => {
    let cancelled = false;
    let releaseClose = null;
    const callOrder = [];

    installMockHost({
      "python:connect": () => ({
        connected: true,
        protocolVersion: 4,
        nodes: [
          {
            node_type: "py.SlowStream",
            outputs: [{ name: "text", type: { type: "str" } }],
            required_settings: [],
            is_streaming_output: true
          }
        ]
      }),
      "python:job_start": () => {
        callOrder.push("job_start");
        return { ok: true };
      },
      "python:stream_open": () => {
        if (cancelled) throw new Error("Run cancelled");
        callOrder.push("stream_open");
        return { streamId: "stream-paused" };
      },
      "python:stream_next": () => {
        if (cancelled) throw new Error("Run cancelled");
        callOrder.push("stream_next");
        return { kind: "chunk", outputs: { text: "chunk-1" } };
      },
      "python:stream_close": (req) => {
        callOrder.push(`stream_close:start:${req.streamId}`);
        return new Promise((resolve) => {
          releaseClose = () => {
            callOrder.push(`stream_close:end:${req.streamId}`);
            resolve({ ok: true });
          };
        });
      },
      "python:job_end": (req) => {
        callOrder.push(`job_end:${req.reason}`);
        return { ok: true };
      }
    });

    const bridge = await connectPythonBridgeForGraph([{ type: "py.SlowStream" }], () => false);
    await bridge.jobStart({ jobId: "job-cancel", workflowId: "wf-cancel" });

    const executor = resolvePythonNodeExecutor(bridge, { id: "n-stream", type: "py.SlowStream" });
    const controller = new AbortController();
    const iter = executor.genProcess({}, { signal: controller.signal });

    // Pull first chunk so the generator is now paused at `yield` with NO in-flight stream_next.
    const first = await iter.next();
    assert.equal(first.done, false);
    assert.deepEqual(first.value, { text: "chunk-1" });

    // Cancel the run while paused between pulls.
    cancelled = true;
    controller.abort(Object.assign(new Error("Run cancelled"), { name: "AbortError" }));

    // Abandon the generator (mirrors entry.mjs release() on cancelled GuestFrames).
    const returnPromise = iter.return();

    // Finish run: must await in-flight stream_close BEFORE sending job_end.
    const finishPromise = (async () => {
      await bridge.closeActiveStreams();
      await bridge.jobEnd({ jobId: "job-cancel", workflowId: "wf-cancel", reason: "cancelled" });
    })();

    while (!releaseClose) {
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.equal(callOrder.includes("job_end:cancelled"), false);

    releaseClose();
    await Promise.all([returnPromise, finishPromise]);

    assert.deepEqual(callOrder, [
      "job_start",
      "stream_open",
      "stream_next",
      "stream_close:start:stream-paused",
      "stream_close:end:stream-paused",
      "job_end:cancelled"
    ]);
    assert.equal(bridge.pendingRequestCount, 0);
  });

  test("logs warning when python:stream_close fails without masking the abort error", async () => {
    let releaseNext = null;
    const { logs } = installMockHost({
      "python:connect": () => ({
        connected: true,
        protocolVersion: 4,
        nodes: [{ node_type: "py.FailClose", outputs: [], required_settings: [] }]
      }),
      "python:stream_open": () => ({ streamId: "stream-err" }),
      "python:stream_next": () =>
        new Promise((resolve) => {
          releaseNext = resolve;
        }),
      "python:stream_close": () => {
        throw new Error("stream close rejected");
      }
    });

    const bridge = await connectPythonBridgeForGraph([{ type: "py.FailClose" }], () => false);
    const executor = resolvePythonNodeExecutor(bridge, { id: "n-err", type: "py.FailClose" });
    const controller = new AbortController();
    const pending = executor.process({}, { signal: controller.signal });

    while (!releaseNext) {
      await new Promise((r) => setTimeout(r, 5));
    }
    controller.abort(Object.assign(new Error("cancelled"), { name: "AbortError" }));
    await assert.rejects(pending, /cancelled/);
    releaseNext({ kind: "done" });

    assert.ok(logs.some((entry) => entry.level === "warn" && entry.message.includes("stream close rejected")));
  });

  test("respects explicit supportsJobLifecycle: false from python:connect", async () => {
    const { calls } = installMockHost({
      "python:connect": () => ({
        connected: true,
        protocolVersion: 4,
        supportsJobLifecycle: false,
        nodes: [{ node_type: "py.NoStatus", outputs: [], required_settings: [] }]
      })
    });

    const bridge = await connectPythonBridgeForGraph([{ type: "py.NoStatus" }], () => false);
    assert.equal(bridge.supportsJobLifecycle(), false);
    await bridge.jobStart({ jobId: "j-nostatus" });
    await bridge.jobEnd({ jobId: "j-nostatus", reason: "completed" });
    assert.deepEqual(calls.map((c) => c.op), ["python:connect"]);
  });
});

describe("ASTRA-PY-7: streaming-input Python nodes preserve connected inputs", () => {
  function makeMockInputs(envelopes, signal) {
    return {
      signal,
      async *anyWithEnvelope() {
        for (const [handle, data, lineage = {}] of envelopes) {
          yield [handle, { data, correlation_lineage: lineage }];
        }
      }
    };
  }

  function makeMockOutputs() {
    const groups = [];
    const emits = [];
    const collected = {};
    return {
      groups,
      emits,
      collected,
      async emitGroup(values) {
        groups.push({ ...values });
        Object.assign(collected, values);
      },
      async emit(slot, value) {
        emits.push({ slot, value });
        collected[slot] = value;
      }
    };
  }

  test("describePythonMeta and resolvedPythonTypeEntry report has_run: true and input_mode: 'stream' for streaming-input nodes", () => {
    const streamInMeta = {
      node_type: "py.CollectText",
      title: "Collect Text",
      is_streaming_input: true,
      is_streaming_output: false,
      properties: [{ name: "items", type: { type: "list", type_args: [{ type: "str" }] } }],
      outputs: [{ name: "summary", type: { type: "str" } }]
    };
    const desc = describePythonMeta(streamInMeta);
    assert.equal(desc.is_streaming_input, true);
    assert.equal(desc.has_run, true);
    assert.equal(desc.input_mode, "stream");

    const resolved = resolvedPythonTypeEntry(streamInMeta);
    assert.equal(resolved.descriptorDefaults.is_streaming_input, true);
    assert.equal(resolved.descriptorDefaults.input_mode, "stream");
    assert.equal(resolved.propertyTypes.items, "list[str]");

    const bufferedMeta = {
      node_type: "py.Buffered",
      is_streaming_input: false,
      is_streaming_output: false,
      properties: [],
      outputs: []
    };
    assert.equal(describePythonMeta(bufferedMeta).has_run, false);
    assert.equal(describePythonMeta(bufferedMeta).input_mode, "buffered");
    assert.equal(pythonInputMode({ is_streaming_input: true, input_mode: "controlled" }), "controlled");
  });

  test("run() consumes connected input envelopes, merges with node properties, and emits outputs without dropping inputs", async () => {
    let capturedInputs = null;
    installMockHost({
      "python:connect": () => ({
        connected: true,
        protocolVersion: 4,
        nodes: [
          {
            node_type: "py.StreamInputAgg",
            is_streaming_input: true,
            is_streaming_output: false,
            properties: [
              { name: "prompt", type: { type: "str" } },
              { name: "items", type: { type: "list", type_args: [{ type: "str" }] } },
              { name: "nested", type: { type: "list", type_args: [{ type: "list", type_args: [{ type: "int" }] }] } },
              { name: "prefix", type: { type: "str" } }
            ],
            outputs: [{ name: "result", type: { type: "str" } }],
            output_correlation: {
              result: { kind: "aggregate", source: "items", collapse: "innermost" }
            },
            required_settings: []
          }
        ]
      }),
      "python:stream_open": (req) => {
        capturedInputs = req.inputs;
        return { streamId: "stream-in-1" };
      },
      "python:stream_next": () => ({
        kind: "result",
        outputs: { result: `${capturedInputs.prefix}:${capturedInputs.prompt}:${capturedInputs.items.join(",")}` }
      }),
      "python:stream_close": () => ({ ok: true })
    });

    const bridge = await connectPythonBridgeForGraph([{ type: "py.StreamInputAgg" }], () => false);
    const executor = resolvePythonNodeExecutor(
      bridge,
      {
        id: "agg-1",
        type: "py.StreamInputAgg",
        properties: { prefix: "P", prompt: "default-prompt" },
        dynamic_properties: { extra: 7 }
      },
      {
        prepareInputs: (raw) => ({ ...raw, prepared: true })
      }
    );

    assert.equal(typeof executor.run, "function");
    const inputs = makeMockInputs([
      ["prompt", "connected-prompt"],
      ["items", "a"],
      ["items", ["b", "c"]],
      ["nested", [1, 2]],
      ["nested", [3, 4]]
    ]);
    const outputs = makeMockOutputs();

    await executor.run(inputs, outputs, { jobId: "j-agg", workflowId: "wf-agg" });

    assert.deepEqual(capturedInputs, {
      prefix: "P",
      prompt: "connected-prompt",
      extra: 7,
      items: ["a", "b", "c"],
      nested: [[1, 2], [3, 4]],
      prepared: true
    });
    // Aggregate slot is emitted via outputs.emit() so Actor collapses lineage.
    assert.deepEqual(outputs.emits, [{ slot: "result", value: "P:connected-prompt:a,b,c" }]);
    assert.deepEqual(outputs.collected, { result: "P:connected-prompt:a,b,c" });
  });

  test("run() supports streaming-input + streaming-output Python nodes and emits chunks via emitGroup", async () => {
    const chunks = [
      { kind: "chunk", outputs: { image: "img-0", caption: "cap-0", ignored: null } },
      { kind: "chunk", outputs: { image: "img-1", caption: "cap-1" } },
      { kind: "done" }
    ];
    let capturedInputs = null;
    installMockHost({
      "python:connect": () => ({
        connected: true,
        protocolVersion: 4,
        nodes: [
          {
            node_type: "py.StreamBoth",
            is_streaming_input: true,
            is_streaming_output: true,
            properties: [{ name: "tokens", type: { type: "str" } }],
            outputs: [
              { name: "image", type: { type: "ImageRef" } },
              { name: "caption", type: { type: "str" } }
            ],
            required_settings: []
          }
        ]
      }),
      "python:stream_open": (req) => {
        capturedInputs = req.inputs;
        return { streamId: "stream-both" };
      },
      "python:stream_next": () => chunks.shift() ?? { kind: "done" },
      "python:stream_close": () => ({ ok: true })
    });

    const bridge = await connectPythonBridgeForGraph([{ type: "py.StreamBoth" }], () => false);
    const executor = resolvePythonNodeExecutor(bridge, { id: "sb-1", type: "py.StreamBoth", properties: {} });
    const inputs = makeMockInputs([
      ["tokens", "tok-1"],
      ["tokens", "tok-2"]
    ]);
    const outputs = makeMockOutputs();

    await executor.run(inputs, outputs, {});
    assert.deepEqual(capturedInputs, { tokens: ["tok-1", "tok-2"] });
    assert.deepEqual(outputs.groups, [
      { image: "img-0", caption: "cap-0" },
      { image: "img-1", caption: "cap-1" }
    ]);
  });

  test("run() aborts cleanly without invoking python:stream_open when cancelled during input drain", async () => {
    let openCalls = 0;
    installMockHost({
      "python:connect": () => ({
        connected: true,
        protocolVersion: 4,
        nodes: [
          {
            node_type: "py.StreamInCancel",
            is_streaming_input: true,
            properties: [{ name: "x", type: { type: "str" } }],
            outputs: [],
            required_settings: []
          }
        ]
      }),
      "python:stream_open": () => {
        openCalls += 1;
        return { streamId: "never" };
      }
    });

    const bridge = await connectPythonBridgeForGraph([{ type: "py.StreamInCancel" }], () => false);
    const executor = resolvePythonNodeExecutor(bridge, { id: "sc-1", type: "py.StreamInCancel", properties: {} });
    const controller = new AbortController();
    const inputs = {
      signal: controller.signal,
      async *anyWithEnvelope() {
        yield ["x", { data: "partial", correlation_lineage: {} }];
        controller.abort(Object.assign(new Error("cancelled while draining"), { name: "AbortError" }));
      }
    };
    const outputs = makeMockOutputs();

    await assert.rejects(executor.run(inputs, outputs, { signal: controller.signal }), /cancelled while draining/);
    assert.equal(openCalls, 0);
  });

  test("non-streaming-input Python executor does not expose run()", async () => {
    installMockHost({
      "python:connect": () => ({
        connected: true,
        protocolVersion: 4,
        nodes: [{ node_type: "py.Regular", is_streaming_input: false, outputs: [], required_settings: [] }]
      })
    });

    const bridge = await connectPythonBridgeForGraph([{ type: "py.Regular" }], () => false);
    const executor = resolvePythonNodeExecutor(bridge, { id: "reg-1", type: "py.Regular" });
    assert.equal(executor.run, undefined);
  });
});

describe("ASTRA-PY-24: default streaming correlation shares a group across outputs", () => {
  test("assigns a shared iteration group to all outputs of a streaming Python node without explicit output_correlation", () => {
    const meta = {
      node_type: "py.StreamPair",
      title: "Stream Pair",
      is_streaming_output: true,
      properties: [],
      outputs: [
        { name: "image", type: { type: "ImageRef" } },
        { name: "caption", type: { type: "str" } }
      ]
    };

    const corr = pythonOutputCorrelation(meta);
    assert.deepEqual(corr, {
      image: { kind: "iteration", source: "__execution__", group: "stream" },
      caption: { kind: "iteration", source: "__execution__", group: "stream" }
    });
    assert.equal(corr.image.group, corr.caption.group);
    assert.deepEqual(describePythonMeta(meta).output_correlation, corr);
    assert.deepEqual(resolvedPythonTypeEntry(meta).descriptorDefaults.output_correlation, corr);

    // Empty output_correlation object still falls back to the shared streaming group.
    assert.deepEqual(pythonOutputCorrelation({ ...meta, output_correlation: {} }), corr);
  });

  test("preserves explicitly supplied output_correlation verbatim", () => {
    const explicit = {
      image: { kind: "iteration", source: "__execution__", group: "frames" },
      caption: { kind: "iteration", source: "__execution__", group: "frames" },
      summary: { kind: "single", source: "__execution__" }
    };
    const meta = {
      node_type: "py.ExplicitCorr",
      is_streaming_output: true,
      outputs: [
        { name: "image", type: { type: "ImageRef" } },
        { name: "caption", type: { type: "str" } },
        { name: "summary", type: { type: "str" } }
      ],
      output_correlation: explicit
    };

    assert.deepEqual(pythonOutputCorrelation(meta), explicit);
    assert.deepEqual(describePythonMeta(meta).output_correlation, explicit);
    assert.deepEqual(resolvedPythonTypeEntry(meta).descriptorDefaults.output_correlation, explicit);
  });

  test("returns empty correlation for non-streaming outputs without explicit metadata", () => {
    assert.deepEqual(
      pythonOutputCorrelation({
        node_type: "py.Static",
        is_streaming_output: false,
        outputs: [{ name: "out", type: { type: "str" } }]
      }),
      {}
    );
  });
});
