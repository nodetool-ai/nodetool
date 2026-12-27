// Guest adapter for the native C++ Python worker bridge (`python:*` host ops).
// Keeps media bytes and secrets off the QuickJS heap: media refs and required
// setting names pass through to C++, which loads assets/files, injects secrets,
// executes over the v4 MsgPack bridge, and materializes output assets directly.
import {
  isNonEmptyString,
  isPythonNodeType,
  missingRuntimePackageError,
  missingRuntimePackageOf
} from "@nodetool-ai/protocol";
import { fromReply, toBinaryWire, toJson } from "../values.mjs";

const MISSING_PYTHON_PREFIX = "MISSING_RUNTIME:python:";

function hostContext() {
  return globalThis.__host?.context ?? null;
}

function hostHas(op) {
  return hostContext()?.has?.(op) === true;
}

function logWarn(message) {
  if (typeof globalThis.__host?.log === "function") {
    globalThis.__host.log("warn", message);
  } else if (typeof console?.warn === "function") {
    console.warn(message);
  }
}

export function pythonTypeMetadataToString(typeMeta) {
  if (typeof typeMeta === "string") return typeMeta;
  if (!typeMeta || typeof typeMeta.type !== "string") return "any";
  const args = Array.isArray(typeMeta.type_args)
    ? typeMeta.type_args.map(pythonTypeMetadataToString).filter(Boolean)
    : [];
  return args.length > 0 ? `${typeMeta.type}[${args.join(", ")}]` : typeMeta.type;
}

export function pythonOutputCorrelation(meta) {
  if (
    meta?.output_correlation &&
    typeof meta.output_correlation === "object" &&
    !Array.isArray(meta.output_correlation) &&
    Object.keys(meta.output_correlation).length > 0
  ) {
    return meta.output_correlation;
  }
  if (meta?.is_streaming_output) {
    return Object.fromEntries(
      (meta.outputs ?? [])
        .filter((o) => typeof o?.name === "string" && o.name)
        .map((o) => [o.name, { kind: "iteration", source: "__execution__", group: "stream" }])
    );
  }
  return {};
}

export function pythonInputMode(meta) {
  if (typeof meta?.input_mode === "string" && meta.input_mode.length > 0) {
    return meta.input_mode;
  }
  return meta?.is_streaming_input ? "stream" : "buffered";
}

export function describePythonMeta(meta) {
  const isStreamingInput = Boolean(meta?.is_streaming_input);
  const isStreamingOutput = Boolean(meta?.is_streaming_output);
  return {
    is_streaming_input: isStreamingInput,
    is_streaming_output: isStreamingOutput,
    is_controlled: false,
    is_join_node: false,
    is_trigger: false,
    retry_safe: false,
    always_emit_output_updates: false,
    audio_sink: false,
    input_mode: pythonInputMode(meta),
    output_correlation: pythonOutputCorrelation(meta),
    has_run: isStreamingInput
  };
}

export function resolvedPythonTypeEntry(meta) {
  const propertyTypes = Object.fromEntries(
    (meta.properties ?? [])
      .filter((prop) => typeof prop?.name === "string" && prop.name)
      .map((prop) => [prop.name, pythonTypeMetadataToString(prop.type)])
  );
  const outputs = Object.fromEntries(
    (meta.outputs ?? [])
      .filter((output) => typeof output?.name === "string" && output.name)
      .map((output) => [output.name, pythonTypeMetadataToString(output.type)])
  );
  const isStreamingInput = Boolean(meta.is_streaming_input);
  const isStreamingOutput = Boolean(meta.is_streaming_output);
  return {
    nodeType: meta.node_type,
    propertyTypes,
    outputs,
    supportsDynamicInputs: Boolean(meta.is_dynamic),
    descriptorDefaults: {
      name: meta.title || meta.node_type,
      is_streaming_input: isStreamingInput,
      is_streaming_output: isStreamingOutput,
      is_controlled: false,
      is_join_node: false,
      is_trigger: false,
      retry_safe: false,
      input_mode: pythonInputMode(meta),
      output_correlation: pythonOutputCorrelation(meta)
    }
  };
}

function isListTypeString(typeString) {
  if (typeof typeString !== "string") return false;
  const s = typeString.trim();
  const bracket = s.indexOf("[");
  if (bracket === -1 || !s.endsWith("]")) return s === "list";
  return s.slice(0, bracket) === "list";
}

function isNestedListTypeString(typeString) {
  if (!isListTypeString(typeString)) return false;
  const s = typeString.trim();
  const open = s.indexOf("[");
  const close = s.lastIndexOf("]");
  if (open === -1 || close <= open) return false;
  const inner = s.slice(open + 1, close);
  let depth = 0;
  let firstArg = inner;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === "[") depth += 1;
    else if (ch === "]") depth -= 1;
    else if (ch === "," && depth === 0) {
      firstArg = inner.slice(0, i);
      break;
    }
  }
  return isListTypeString(firstArg);
}

function collapseStreamingHandleValues(values, propertyType) {
  const isList = isListTypeString(propertyType);
  if (values.length === 1) {
    const value = values[0];
    if (isList && !Array.isArray(value)) return [value];
    return value;
  }
  if (isList && !isNestedListTypeString(propertyType)) {
    const flattened = [];
    for (const value of values) {
      if (Array.isArray(value)) flattened.push(...value);
      else flattened.push(value);
    }
    return flattened;
  }
  return values;
}

async function emitPythonOutputs(outputs, values, outputCorrelation, { skipNullish }) {
  if (!values || typeof values !== "object") return;
  const groupValues = {};
  let hasGroupValues = false;
  const aggregateEntries = [];
  for (const [slot, value] of Object.entries(values)) {
    if (skipNullish && (value === null || value === undefined)) continue;
    if (outputCorrelation?.[slot]?.kind === "aggregate") {
      aggregateEntries.push([slot, value]);
    } else {
      groupValues[slot] = value;
      hasGroupValues = true;
    }
  }
  if (hasGroupValues) {
    if (typeof outputs.emitGroup === "function") {
      await outputs.emitGroup(groupValues);
    } else {
      for (const [slot, value] of Object.entries(groupValues)) {
        await outputs.emit(slot, value);
      }
    }
  }
  for (const [slot, value] of aggregateEntries) {
    await outputs.emit(slot, value);
  }
}

function abortError(message = "Run cancelled") {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

function throwIfAborted(signal) {
  if (!signal) return;
  if (typeof signal.throwIfAborted === "function") {
    signal.throwIfAborted();
    return;
  }
  if (signal.aborted) {
    throw signal.reason ?? abortError();
  }
}

function raceWithAbort(promise, signal) {
  if (!signal || typeof signal.addEventListener !== "function") return promise;
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(signal.reason ?? abortError());
  }
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      signal.removeEventListener?.("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      promise.catch(() => {});
      reject(signal.reason ?? abortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (err) => {
        cleanup();
        reject(err);
      }
    );
  });
}

async function invokeHostOp(op, payload = {}) {
  const host = hostContext();
  if (!host?.has?.(op)) {
    throw new Error(`ProcessingContext service '${op}' is not granted`);
  }
  let reply;
  if (host.isBinary?.(op)) {
    const wire = toBinaryWire(payload);
    reply = wire.blobs
      ? await host.callAsync(op, wire.text, wire.blobs)
      : await host.callAsync(op, wire.text);
  } else if (typeof host.callAsync === "function" && host.isAsync?.(op) !== false) {
    reply = await host.callAsync(op, toJson(payload));
  } else {
    reply = host.call(op, toJson(payload));
  }
  return fromReply(reply);
}

function mapMissingRuntimeError(err) {
  if (missingRuntimePackageOf(err) === "python") {
    return err;
  }
  const message = err instanceof Error ? err.message : String(err ?? "");
  if (message.startsWith(MISSING_PYTHON_PREFIX)) {
    return missingRuntimePackageError("Python worker", "python", err);
  }
  return null;
}

function buildConnectRequest(options, wsUrl) {
  const req = {};
  if (typeof wsUrl === "string" && wsUrl.trim().length > 0) {
    req.wsUrl = wsUrl;
  }
  const workerToken = options?.workerToken ?? globalThis.process?.env?.NODETOOL_WORKER_TOKEN;
  if (typeof workerToken === "string" && workerToken.length > 0) {
    req.workerToken = workerToken;
  }
  const command = options?.command ?? options?.pythonPath;
  if (typeof command === "string" && command.length > 0) {
    req.command = command;
  }
  const args = options?.args ?? options?.workerArgs;
  if (Array.isArray(args)) {
    req.args = args;
  }
  return req;
}

function buildExecuteRequest(config, inputs, context, mode) {
  const cleanInputs = {};
  if (inputs && typeof inputs === "object") {
    for (const [key, value] of Object.entries(inputs)) {
      if (key !== "_secrets" && !key.startsWith("__") && key !== "constructor" && key !== "prototype") {
        cleanInputs[key] = value;
      }
    }
  }
  const req = {
    nodeType: config.nodeType,
    requiredSettings: config.requiredSettings,
    outputTypes: config.outputTypes,
    inputs: cleanInputs
  };
  if (isNonEmptyString(config.nodeId)) req.nodeId = config.nodeId;
  if (isNonEmptyString(context?.jobId)) req.jobId = context.jobId;
  if (isNonEmptyString(context?.workflowId)) req.workflowId = context.workflowId;
  if (isNonEmptyString(context?.userId)) req.userId = context.userId;
  if (typeof config.requiresVramGb === "number") req.requiresVramGb = config.requiresVramGb;
  if (mode !== undefined) req.mode = mode;
  return req;
}

async function openPythonStream(req, nodeType, signal, bridge) {
  const openPromise = invokeHostOp("python:stream_open", req);
  let opened;
  try {
    opened = await raceWithAbort(openPromise, signal);
  } catch (err) {
    openPromise.then(
      (res) => {
        if (isNonEmptyString(res?.streamId) && hostHas("python:stream_close")) {
          const closePromise = invokeHostOp("python:stream_close", { streamId: res.streamId }).catch((closeErr) => {
            logWarn(
              `Python bridge stream_close failed for aborted open '${res.streamId}': ${closeErr instanceof Error ? closeErr.message : String(closeErr)}`
            );
          });
          bridge?._trackCleanup?.(closePromise);
        }
      },
      () => {}
    );
    throw err;
  }
  const streamId = opened?.streamId;
  if (!isNonEmptyString(streamId)) {
    throw new Error(`python:stream_open did not return a valid streamId for '${nodeType}'`);
  }
  return streamId;
}

function createStreamCloser(streamId, bridge) {
  let closePromise = null;
  const closeStream = () => {
    if (!closePromise) {
      closePromise = (
        hostHas("python:stream_close")
          ? invokeHostOp("python:stream_close", { streamId }).catch((err) => {
              logWarn(
                `Python bridge stream_close failed for stream '${streamId}': ${err instanceof Error ? err.message : String(err)}`
              );
            })
          : Promise.resolve()
      ).finally(() => {
        bridge?._unregisterStream?.(streamId, closeStream);
      });
      bridge?._trackCleanup?.(closePromise);
    }
    return closePromise;
  };
  bridge?._registerStream?.(streamId, closeStream);
  return closeStream;
}

class GuestPythonBridge {
  constructor(protocolVersion, nodes, options = {}) {
    this._connected = true;
    this._protocolVersion = typeof protocolVersion === "number" ? protocolVersion : 0;
    this._supportsJobLifecycle =
      typeof options?.supportsJobLifecycle === "boolean"
        ? options.supportsJobLifecycle
        : this._protocolVersion >= 4;
    this._nodes = Array.isArray(nodes) ? nodes : [];
    this._nodeMap = new Map();
    for (const meta of this._nodes) {
      if (isNonEmptyString(meta?.node_type)) {
        this._nodeMap.set(meta.node_type, meta);
      }
    }
    this._pendingRequests = 0;
    this._activeStreams = new Map();
    this._pendingClosures = new Set();
  }

  get isConnected() {
    return this._connected;
  }

  get protocolVersion() {
    return this._protocolVersion;
  }

  get pendingRequestCount() {
    return this._pendingRequests;
  }

  isAvailable() {
    return this._connected;
  }

  hasNodeType(nodeType) {
    return typeof nodeType === "string" && this._nodeMap.has(nodeType);
  }

  getNodeMetadata() {
    return this._nodes;
  }

  supportsJobLifecycle() {
    return (
      this._connected &&
      this._supportsJobLifecycle &&
      hostHas("python:job_start") &&
      hostHas("python:job_end")
    );
  }

  async closeActiveStreams() {
    const activeClosers = [...this._activeStreams.values()];
    for (const closeStream of activeClosers) {
      void closeStream();
    }
    while (this._pendingClosures.size > 0) {
      const pending = [...this._pendingClosures];
      await Promise.allSettled(pending);
    }
  }

  async jobStart(job) {
    if (!this.supportsJobLifecycle() || !isNonEmptyString(job?.jobId)) return;
    const payload = { jobId: job.jobId };
    if (isNonEmptyString(job.workflowId)) payload.workflowId = job.workflowId;
    if (isNonEmptyString(job.userId)) payload.userId = job.userId;
    try {
      await invokeHostOp("python:job_start", payload);
    } catch (err) {
      logWarn(
        `Python bridge job.start failed for job ${job.jobId}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  async jobEnd(job) {
    if (!this.supportsJobLifecycle() || !isNonEmptyString(job?.jobId)) return;
    const payload = { jobId: job.jobId };
    if (isNonEmptyString(job.workflowId)) payload.workflowId = job.workflowId;
    if (isNonEmptyString(job.userId)) payload.userId = job.userId;
    if (isNonEmptyString(job.reason)) payload.reason = job.reason;
    try {
      await invokeHostOp("python:job_end", payload);
    } catch (err) {
      logWarn(
        `Python bridge job.end failed for job ${job.jobId}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  async evictModels(req = {}) {
    if (!this._connected || this._protocolVersion < 4 || !hostHas("python:evict")) {
      return { evicted: [] };
    }
    const payload = {};
    if (Array.isArray(req?.node_ids)) payload.node_ids = req.node_ids;
    if (typeof req?.job_id === "string") payload.job_id = req.job_id;
    if (typeof req?.target_vram_gb === "number") payload.target_vram_gb = req.target_vram_gb;
    const result = await invokeHostOp("python:evict", payload);
    const out = {
      evicted: Array.isArray(result?.evicted) ? result.evicted : []
    };
    if (typeof result?.freed_vram_gb === "number") {
      out.freed_vram_gb = result.freed_vram_gb;
    }
    return out;
  }

  async close() {
    if (!this._connected) return;
    this._connected = false;
    await this.closeActiveStreams();
    if (!hostHas("python:close")) return;
    await invokeHostOp("python:close", {}).catch((err) => {
      logWarn(`Python bridge close failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  }

  _registerStream(streamId, closeStream) {
    this._activeStreams.set(streamId, closeStream);
  }

  _unregisterStream(streamId, closeStream) {
    if (this._activeStreams.get(streamId) === closeStream) {
      this._activeStreams.delete(streamId);
    }
  }

  _trackCleanup(promise) {
    const tracked = Promise.resolve(promise).finally(() => {
      this._pendingClosures.delete(tracked);
    });
    this._pendingClosures.add(tracked);
    return tracked;
  }

  _beginRequest() {
    this._pendingRequests += 1;
  }

  _endRequest() {
    this._pendingRequests = Math.max(0, this._pendingRequests - 1);
  }
}

class GuestPythonNodeExecutor {
  constructor(bridge, config) {
    this._bridge = bridge;
    this._config = config;
  }

  async process(inputs, context) {
    const signal = context?.signal;
    throwIfAborted(signal);
    if (!this._bridge?.isConnected) {
      throw new Error(`Python bridge is not connected for node '${this._config.nodeType}'`);
    }

    this._bridge._beginRequest?.();
    try {
      if (!hostHas("python:stream_open") && hostHas("python:execute")) {
        const req = buildExecuteRequest(this._config, inputs, context);
        const res = await raceWithAbort(invokeHostOp("python:execute", req), signal);
        throwIfAborted(signal);
        if (Array.isArray(res?.events) && typeof context?.postMessage === "function") {
          for (const event of res.events) {
            if (event) context.postMessage(event);
          }
        }
        return res?.outputs ?? {};
      }

      const req = buildExecuteRequest(this._config, inputs, context, "execute");
      const streamId = await openPythonStream(req, this._config.nodeType, signal, this._bridge);
      const closeStream = createStreamCloser(streamId, this._bridge);
      const onAbort = () => {
        void closeStream();
      };
      signal?.addEventListener?.("abort", onAbort, { once: true });

      try {
        if (signal?.aborted) {
          await closeStream();
          throwIfAborted(signal);
        }
        let lastOutputs = {};
        for (;;) {
          throwIfAborted(signal);
          let item;
          try {
            item = await raceWithAbort(invokeHostOp("python:stream_next", { streamId }), signal);
          } catch (err) {
            if (signal?.aborted) throwIfAborted(signal);
            throw err;
          }
          throwIfAborted(signal);
          if (!item || item.kind === "done") {
            return lastOutputs;
          }
          if (item.kind === "event") {
            if (item.event && typeof context?.postMessage === "function") {
              context.postMessage(item.event);
            }
            continue;
          }
          if (item.kind === "chunk") {
            lastOutputs = item.outputs ?? {};
            continue;
          }
          if (item.kind === "result") {
            return item.outputs ?? {};
          }
        }
      } finally {
        signal?.removeEventListener?.("abort", onAbort);
        await closeStream();
      }
    } finally {
      this._bridge._endRequest?.();
    }
  }

  async *genProcess(inputs, context) {
    const signal = context?.signal;
    throwIfAborted(signal);
    if (!this._bridge?.isConnected) {
      throw new Error(`Python bridge is not connected for node '${this._config.nodeType}'`);
    }
    if (!hostHas("python:stream_open")) {
      yield await this.process(inputs, context);
      return;
    }

    this._bridge._beginRequest?.();
    try {
      const req = buildExecuteRequest(this._config, inputs, context, "stream");
      const streamId = await openPythonStream(req, this._config.nodeType, signal, this._bridge);
      const closeStream = createStreamCloser(streamId, this._bridge);
      const onAbort = () => {
        void closeStream();
      };
      signal?.addEventListener?.("abort", onAbort, { once: true });

      try {
        if (signal?.aborted) {
          await closeStream();
          throwIfAborted(signal);
        }
        let emittedCount = 0;
        let finalResult = null;
        for (;;) {
          throwIfAborted(signal);
          let item;
          try {
            item = await raceWithAbort(invokeHostOp("python:stream_next", { streamId }), signal);
          } catch (err) {
            if (signal?.aborted) throwIfAborted(signal);
            throw err;
          }
          throwIfAborted(signal);
          if (!item || item.kind === "done") {
            break;
          }
          if (item.kind === "event") {
            if (item.event && typeof context?.postMessage === "function") {
              context.postMessage(item.event);
            }
            continue;
          }
          if (item.kind === "chunk") {
            emittedCount += 1;
            yield item.outputs ?? {};
            continue;
          }
          if (item.kind === "result") {
            finalResult = item.outputs ?? {};
            break;
          }
        }
        if (emittedCount === 0 && finalResult !== null) {
          yield finalResult;
        }
      } finally {
        signal?.removeEventListener?.("abort", onAbort);
        await closeStream();
      }
    } finally {
      this._bridge._endRequest?.();
    }
  }
}

class StreamingInputGuestPythonNodeExecutor extends GuestPythonNodeExecutor {
  async run(inputs, outputs, context) {
    const signal = context?.signal ?? inputs?.signal;
    throwIfAborted(signal);

    const received = new Map();
    for await (const [handle, envelope] of inputs.anyWithEnvelope()) {
      throwIfAborted(signal);
      let bucket = received.get(handle);
      if (!bucket) {
        bucket = [];
        received.set(handle, bucket);
      }
      bucket.push(envelope);
    }
    throwIfAborted(signal);

    const merged = {
      ...(this._config.properties && typeof this._config.properties === "object"
        ? this._config.properties
        : {}),
      ...(this._config.dynamicProperties && typeof this._config.dynamicProperties === "object"
        ? this._config.dynamicProperties
        : {})
    };
    for (const [handle, envelopes] of received.entries()) {
      merged[handle] = collapseStreamingHandleValues(
        envelopes.map((e) => e.data),
        this._config.propertyTypes?.[handle]
      );
    }

    const preparedInputs =
      typeof this._config.prepareInputs === "function"
        ? this._config.prepareInputs(merged)
        : merged;

    if (this._config.isStreamingOutput) {
      for await (const chunk of this.genProcess(preparedInputs, context)) {
        throwIfAborted(signal);
        await emitPythonOutputs(outputs, chunk, this._config.outputCorrelation, {
          skipNullish: true
        });
      }
      return;
    }

    const result = await this.process(preparedInputs, context);
    throwIfAborted(signal);
    await emitPythonOutputs(outputs, result, this._config.outputCorrelation, {
      skipNullish: false
    });
  }
}

/**
 * Connect the native C++ Python worker bridge for a graph when any node is not
 * resolved by the TS registry. Pure-TS graphs return `null` with zero host
 * calls.
 */
export async function connectPythonBridgeForGraph(nodes, hasTsExecutor, options) {
  const needsPython =
    Array.isArray(nodes) &&
    nodes.some((n) => isNonEmptyString(n?.type) && !hasTsExecutor(n.type));
  if (!needsPython) return null;

  const wsUrl = options?.wsUrl ?? globalThis.process?.env?.NODETOOL_WORKER_URL;
  const hasExplicitWsUrl = typeof wsUrl === "string" && wsUrl.trim().length > 0;
  const hasKnownPythonNode = nodes.some(
    (n) => isNonEmptyString(n?.type) && !hasTsExecutor(n.type) && isPythonNodeType(n.type)
  );

  if (!hostHas("python:connect")) {
    if (hasKnownPythonNode || hasExplicitWsUrl) {
      throw missingRuntimePackageError("Python worker", "python");
    }
    logWarn("Python worker bridge is not granted; Python nodes will be unresolved.");
    return null;
  }

  try {
    const response = await invokeHostOp("python:connect", buildConnectRequest(options, wsUrl));
    const protocolVersion =
      typeof response?.protocolVersion === "number"
        ? response.protocolVersion
        : typeof response?.protocol_version === "number"
          ? response.protocol_version
          : 0;
    return new GuestPythonBridge(protocolVersion, response?.nodes ?? [], {
      supportsJobLifecycle: response?.supportsJobLifecycle
    });
  } catch (err) {
    const mapped = mapMissingRuntimeError(err);
    if (hasExplicitWsUrl) {
      throw mapped ?? err;
    }
    if (hasKnownPythonNode) {
      throw mapped ?? missingRuntimePackageError("Python worker", "python", err, { reason: "broken" });
    }
    logWarn(`Python worker bridge unavailable; Python nodes will be unresolved: ${String(err)}`);
    return null;
  }
}

/**
 * Resolve a thin guest executor that forwards execution and streaming to the
 * C++ `PythonNodeExecutor` via `python:stream_open` / `python:stream_next` /
 * `python:stream_close`.
 */
export function resolvePythonNodeExecutor(bridge, node, options) {
  if (!bridge || !bridge.isConnected) {
    if (isNonEmptyString(node?.type) && isPythonNodeType(node.type)) {
      throw missingRuntimePackageError("Python worker", "python");
    }
    return null;
  }
  if (!isNonEmptyString(node?.type) || !bridge.hasNodeType(node.type)) {
    return null;
  }

  const metaList = typeof bridge.getNodeMetadata === "function" ? bridge.getNodeMetadata() : [];
  const meta = Array.isArray(metaList) ? metaList.find((m) => m?.node_type === node.type) : undefined;
  const outputTypes = Object.fromEntries(
    (meta?.outputs ?? [])
      .map((o) => [o?.name, typeof o?.type === "string" ? o.type : o?.type?.type])
      .filter(([name, type]) => isNonEmptyString(name) && isNonEmptyString(type))
  );
  const propertyTypes = Object.fromEntries(
    (meta?.properties ?? [])
      .filter((prop) => isNonEmptyString(prop?.name))
      .map((prop) => [prop.name, pythonTypeMetadataToString(prop.type)])
  );
  if (Array.isArray(node?.dynamic_inputs)) {
    for (const slot of node.dynamic_inputs) {
      if (isNonEmptyString(slot?.name) && !(slot.name in propertyTypes)) {
        propertyTypes[slot.name] = pythonTypeMetadataToString(slot.type);
      }
    }
  }
  const requiredSettings = Array.isArray(meta?.required_settings) ? [...meta.required_settings] : [];
  const isStreamingInput = Boolean(meta?.is_streaming_input);
  const config = {
    nodeType: node.type,
    nodeId: isNonEmptyString(node.id) ? node.id : undefined,
    outputTypes,
    propertyTypes,
    requiredSettings,
    requiresVramGb: typeof meta?.requires_vram_gb === "number" ? meta.requires_vram_gb : undefined,
    isStreamingInput,
    isStreamingOutput: Boolean(meta?.is_streaming_output),
    outputCorrelation: pythonOutputCorrelation(meta),
    properties: node?.properties ?? node?.data ?? {},
    dynamicProperties: node?.dynamic_properties ?? {},
    prepareInputs: typeof options?.prepareInputs === "function" ? options.prepareInputs : undefined
  };

  return isStreamingInput
    ? new StreamingInputGuestPythonNodeExecutor(bridge, config)
    : new GuestPythonNodeExecutor(bridge, config);
}
