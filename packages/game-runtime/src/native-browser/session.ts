import { nativeRuntimeRequest, nativeRuntimeResponse, type NativeRuntimeRequest, type NativeRuntimeResponse } from "@nodetool-ai/protocol/native-game";
import {
  NATIVE_BINARY_MAX_INPUT_BYTES,
  NATIVE_BINARY_MAX_PACKET_BYTES,
  NATIVE_BROWSER_MAX_MESSAGE_BYTES,
  nativeMultiplayerDiagnostics,
  type NativeMultiplayerDiagnostics
} from "./wasm.js";
import { validateMultiplayerEndpoint } from "./multiplayer-transport.js";
import { nativeAssetPath } from "./assets.js";
import { z } from "zod";

const memoryBytes = z.number().int().nonnegative();
export const nativeBrowserMetrics = z.strictObject({
  initialLinearMemoryBytes: memoryBytes, linearMemoryBytes: memoryBytes, peakLinearMemoryBytes: memoryBytes,
  observedGrowthCount: z.number().int().nonnegative(), moduleInitializationMs: z.number().finite().nonnegative(),
  lastDispatchMs: z.number().finite().nonnegative()
});
export type NativeBrowserMetrics = z.infer<typeof nativeBrowserMetrics>;

export type NativeBinaryFrameReply =
  | {
      readonly kind: "frame";
      readonly frameSeq: number;
      readonly byteLength: number;
      readonly buffer: ArrayBuffer;
    }
  | {
      readonly kind: "skipped";
      readonly frameSeq: number;
      readonly tick: number;
      readonly generation: number;
      readonly byteLength: number;
      readonly sideEffectBuffer?: ArrayBuffer;
    };

export type NativeMultiplayerFrameReply =
  | {
      readonly kind: "frame";
      readonly frameSeq: number;
      readonly byteLength: number;
      readonly buffer: ArrayBuffer;
      readonly diagnostics: NativeMultiplayerDiagnostics;
    }
  | {
      readonly kind: "skipped";
      readonly frameSeq: number;
      readonly tick: number;
      readonly generation: number;
      readonly byteLength: number;
      readonly sideEffectBuffer?: ArrayBuffer;
      readonly diagnostics: NativeMultiplayerDiagnostics;
    }
  | {
      readonly kind: "no_frame";
      readonly diagnostics: NativeMultiplayerDiagnostics;
    };

export interface NativeBrowserMultiplayerConnectOptions {
  readonly endpoint: string | URL;
  readonly sessionId?: string;
  readonly buildIdentity?: string;
  readonly documentDigest?: string;
  readonly assetManifestDigest?: string;
  readonly nowMs?: number;
  readonly pingIntervalMs?: number;
  readonly baselineRetryIntervalMs?: number;
  readonly reconnectGraceMs?: number;
  readonly autoReconnect?: boolean;
}

export interface NativeBrowserSession {
  request(request: NativeRuntimeRequest, signal?: AbortSignal): Promise<NativeRuntimeResponse>;
  supportsBinary(): boolean;
  supportsMultiplayer(): boolean;
  stepBinary(inputBuffer: ArrayBuffer, byteLength?: number, signal?: AbortSignal): Promise<NativeBinaryFrameReply>;
  frameBinary(sessionId: string, signal?: AbortSignal): Promise<NativeBinaryFrameReply>;
  returnFrameBuffer(buffer: ArrayBuffer): void;
  pushPacket(packet: ArrayBuffer, byteLength?: number, signal?: AbortSignal): Promise<void>;
  popPacket(signal?: AbortSignal): Promise<ArrayBuffer | null>;
  connectMultiplayer(options: NativeBrowserMultiplayerConnectOptions, signal?: AbortSignal): Promise<NativeMultiplayerDiagnostics>;
  pollMultiplayer(nowMs: number, renderDt: number, signal?: AbortSignal): Promise<NativeMultiplayerFrameReply>;
  submitMultiplayerInput(
    inputBuffer: ArrayBuffer,
    byteLength: number | undefined,
    nowMs: number,
    fixedDt: number,
    signal?: AbortSignal
  ): Promise<NativeMultiplayerFrameReply>;
  suspendMultiplayer(nowMs: number, disconnectTransport?: boolean, signal?: AbortSignal): Promise<NativeMultiplayerDiagnostics>;
  resumeMultiplayer(nowMs: number, signal?: AbortSignal): Promise<NativeMultiplayerDiagnostics>;
  multiplayerDiagnostics(nowMs?: number, signal?: AbortSignal): Promise<NativeMultiplayerDiagnostics>;
  disconnectMultiplayer(signal?: AbortSignal): Promise<NativeMultiplayerDiagnostics>;
  releaseAssets(): Promise<void>;
  /** Observed WASM linear-memory extent. This does not measure live C++ allocations or GPU memory. */
  metrics(): Readonly<NativeBrowserMetrics> | null;
  close(): Promise<void>;
}
export interface NativeBrowserWorkerTransport {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
  addEventListener(type: "message", listener: (event: MessageEvent<unknown>) => void): void;
  addEventListener(type: "error", listener: (event: Event) => void): void;
  removeEventListener(type: "message", listener: (event: MessageEvent<unknown>) => void): void;
  removeEventListener(type: "error", listener: (event: Event) => void): void;
}
export interface NativeBrowserSessionOptions {
  readonly workerUrl: string | URL;
  readonly moduleUrl: string | URL;
  readonly wasmUrl: string | URL;
  readonly assets?: readonly { readonly path: string; readonly bytes: Uint8Array }[];
  readonly requestTimeoutMs?: number;
  readonly maxQueuedRequests?: number;
  readonly maxQueuedBytes?: number;
  readonly binaryPoolSize?: number;
  readonly createWorker?: (url: string | URL) => NativeBrowserWorkerTransport;
}
export class NativeBrowserSessionError extends Error {
  constructor(readonly code: "closed" | "backpressure" | "protocol" | "session_lost" | "cancelled", message: string) {
    super(message); this.name = "NativeBrowserSessionError";
  }
}

type Pending =
  | {
      readonly kind: "json";
      readonly requestId: string;
      readonly request: NativeRuntimeRequest;
      readonly bytes: number;
      readonly signal?: AbortSignal;
      readonly resolve: (value: NativeRuntimeResponse) => void;
      readonly reject: (error: unknown) => void;
      readonly abort: () => void;
      readonly releaseAssets?: boolean;
      timer?: ReturnType<typeof setTimeout>;
    }
  | {
      readonly kind: "stepBinary";
      readonly requestId: string;
      readonly inputBuffer: ArrayBuffer;
      readonly payloadBytes: number;
      readonly bytes: number;
      readonly signal?: AbortSignal;
      readonly resolve: (value: NativeBinaryFrameReply) => void;
      readonly reject: (error: unknown) => void;
      readonly abort: () => void;
      timer?: ReturnType<typeof setTimeout>;
    }
  | {
      readonly kind: "frameBinary";
      readonly requestId: string;
      readonly sessionId: string;
      readonly bytes: number;
      readonly signal?: AbortSignal;
      readonly resolve: (value: NativeBinaryFrameReply) => void;
      readonly reject: (error: unknown) => void;
      readonly abort: () => void;
      timer?: ReturnType<typeof setTimeout>;
    }
  | {
      readonly kind: "pushPacket";
      readonly requestId: string;
      readonly buffer: ArrayBuffer;
      readonly payloadBytes: number;
      readonly bytes: number;
      readonly signal?: AbortSignal;
      readonly resolve: () => void;
      readonly reject: (error: unknown) => void;
      readonly abort: () => void;
      timer?: ReturnType<typeof setTimeout>;
    }
  | {
      readonly kind: "popPacket";
      readonly requestId: string;
      readonly bytes: number;
      readonly signal?: AbortSignal;
      readonly resolve: (value: ArrayBuffer | null) => void;
      readonly reject: (error: unknown) => void;
      readonly abort: () => void;
      timer?: ReturnType<typeof setTimeout>;
    }
  | {
      readonly kind: "mpConnect";
      readonly requestId: string;
      readonly payload: Record<string, unknown>;
      readonly bytes: number;
      readonly signal?: AbortSignal;
      readonly resolve: (value: NativeMultiplayerDiagnostics) => void;
      readonly reject: (error: unknown) => void;
      readonly abort: () => void;
      timer?: ReturnType<typeof setTimeout>;
    }
  | {
      readonly kind: "mpPoll";
      readonly requestId: string;
      readonly nowMs: number;
      readonly renderDt: number;
      readonly bytes: number;
      readonly signal?: AbortSignal;
      readonly resolve: (value: NativeMultiplayerFrameReply) => void;
      readonly reject: (error: unknown) => void;
      readonly abort: () => void;
      timer?: ReturnType<typeof setTimeout>;
    }
  | {
      readonly kind: "mpSubmitInput";
      readonly requestId: string;
      readonly inputBuffer: ArrayBuffer;
      readonly payloadBytes: number;
      readonly nowMs: number;
      readonly fixedDt: number;
      readonly bytes: number;
      readonly signal?: AbortSignal;
      readonly resolve: (value: NativeMultiplayerFrameReply) => void;
      readonly reject: (error: unknown) => void;
      readonly abort: () => void;
      timer?: ReturnType<typeof setTimeout>;
    }
  | {
      readonly kind: "mpControl";
      readonly commandType: "mpSuspend" | "mpResume" | "mpDiagnostics" | "mpDisconnect";
      readonly requestId: string;
      readonly payload: Record<string, unknown>;
      readonly bytes: number;
      readonly signal?: AbortSignal;
      readonly resolve: (value: NativeMultiplayerDiagnostics) => void;
      readonly reject: (error: unknown) => void;
      readonly abort: () => void;
      timer?: ReturnType<typeof setTimeout>;
    };

/** One live dispatcher, one in-flight call. Terminating it invalidates its authenticated snapshots. */
export async function createNativeBrowserSession(options: NativeBrowserSessionOptions): Promise<NativeBrowserSession> {
  const timeout = options.requestTimeoutMs ?? 30_000;
  const maxRequests = options.maxQueuedRequests ?? 64;
  const maxBytes = options.maxQueuedBytes ?? NATIVE_BROWSER_MAX_MESSAGE_BYTES;
  if (!Number.isFinite(timeout) || timeout <= 0 || !Number.isInteger(maxRequests) || maxRequests < 1 ||
      maxRequests > 64 || !Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > NATIVE_BROWSER_MAX_MESSAGE_BYTES) {
    throw new Error("Invalid native browser session limits");
  }
  if (options.binaryPoolSize !== undefined && (!Number.isInteger(options.binaryPoolSize) || options.binaryPoolSize < 1 || options.binaryPoolSize > 16)) {
    throw new Error("Invalid native browser binary pool size");
  }
  let assetBytes = 0;
  const assetPaths = new Set<string>();
  if ((options.assets?.length ?? 0) > 4096) { throw new Error("Native staged asset count exceeds its budget"); }
  for (const asset of options.assets ?? []) {
    const path = nativeAssetPath(asset.path);
    if (assetPaths.has(path)) { throw new Error("Duplicate native staged asset path"); }
    assetPaths.add(path); assetBytes += asset.bytes.byteLength;
    if (assetBytes > 256 * 1024 * 1024) { throw new Error("Native staged assets exceed byte budget"); }
  }
  const worker: NativeBrowserWorkerTransport = options.createWorker?.(options.workerUrl) ?? new Worker(options.workerUrl, { type: "module" });
  const queue: Pending[] = [];
  const bufferLeases = new WeakMap<ArrayBuffer, number>();
  let active: Pending | undefined;
  let queuedBytes = 0;
  let closed = false;
  let binarySupported = false;
  let multiplayerSupported = false;
  let binarySeq = 0;
  let metrics: NativeBrowserMetrics | null = null;
  let readyResolve: () => void = () => {};
  let readyReject: (reason: unknown) => void = () => {};
  const ready = new Promise<void>((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  const dispose = (item: Pending): void => { clearTimeout(item.timer); item.signal?.removeEventListener("abort", item.abort); queuedBytes -= item.bytes; };
  const fail = (error: Error): void => {
    if (closed) { return; }
    closed = true; worker.terminate();
    worker.removeEventListener("message", message); worker.removeEventListener("error", workerError);
    readyReject(error);
    if (active) { dispose(active); active.reject(error); active = undefined; }
    for (const item of queue.splice(0)) { dispose(item); item.reject(error); }
  };
  const pump = (): void => {
    if (closed || active || !queue.length) { return; }
    active = queue.shift();
    if (!active) { return; }
    active.timer = setTimeout(() => fail(new NativeBrowserSessionError("session_lost", "Native call exceeded its deadline. The live session was lost.")), timeout);
    try {
      if (active.kind === "json") {
        worker.postMessage(active.releaseAssets ? { type: "releaseAssets", requestId: active.requestId } : { type: "request", request: active.request });
      } else if (active.kind === "stepBinary") {
        worker.postMessage({ type: "stepBinary", requestId: active.requestId, inputBuffer: active.inputBuffer, byteLength: active.payloadBytes }, [active.inputBuffer]);
      } else if (active.kind === "frameBinary") {
        worker.postMessage({ type: "frameBinary", requestId: active.requestId, sessionId: active.sessionId });
      } else if (active.kind === "pushPacket") {
        worker.postMessage({ type: "pushPacket", requestId: active.requestId, buffer: active.buffer, byteLength: active.payloadBytes }, [active.buffer]);
      } else if (active.kind === "popPacket") {
        worker.postMessage({ type: "popPacket", requestId: active.requestId });
      } else if (active.kind === "mpConnect") {
        worker.postMessage({ type: "mpConnect", requestId: active.requestId, ...active.payload });
      } else if (active.kind === "mpPoll") {
        worker.postMessage({ type: "mpPoll", requestId: active.requestId, nowMs: active.nowMs, renderDt: active.renderDt });
      } else if (active.kind === "mpSubmitInput") {
        worker.postMessage({
          type: "mpSubmitInput",
          requestId: active.requestId,
          inputBuffer: active.inputBuffer,
          byteLength: active.payloadBytes,
          nowMs: active.nowMs,
          fixedDt: active.fixedDt
        }, [active.inputBuffer]);
      } else {
        worker.postMessage({ type: active.commandType, requestId: active.requestId, ...active.payload });
      }
    }
    catch (error) { fail(new NativeBrowserSessionError("session_lost", `Worker dispatch failed: ${String(error)}`)); }
  };
  const message = (event: MessageEvent<unknown>): void => {
    const value = event.data;
    if (typeof value !== "object" || value === null || !("type" in value)) { fail(new NativeBrowserSessionError("protocol", "Malformed worker message")); return; }
    if ("metrics" in value) {
      const parsed = nativeBrowserMetrics.safeParse(value.metrics);
      if (!parsed.success) { fail(new NativeBrowserSessionError("protocol", "Invalid native worker metrics")); return; }
      metrics = parsed.data;
    }
    if (value.type === "ready") {
      binarySupported = "supportsBinary" in value && value.supportsBinary === true;
      multiplayerSupported = "supportsMultiplayer" in value && value.supportsMultiplayer === true;
      readyResolve();
      return;
    }
    if (value.type === "fatal") {
      const detail = "message" in value && typeof value.message === "string" ? value.message.slice(0, 4096) : "Unknown worker failure";
      fail(new NativeBrowserSessionError("session_lost", `${detail}. The live native browser session was lost.`)); return;
    }
    if (value.type === "assetsReleased" && "requestId" in value && active?.kind === "json" && active.releaseAssets && value.requestId === active.requestId) {
      const item = active; active = undefined; dispose(item);
      item.resolve({ protocolVersion: 1, requestId: item.requestId, status: "ok", result: { closed: true } }); pump(); return;
    }
    if (value.type === "mpConnected" && active?.kind === "mpConnect" && "requestId" in value && value.requestId === active.requestId && "diagnostics" in value) {
      const parsed = nativeMultiplayerDiagnostics.safeParse(value.diagnostics);
      if (!parsed.success) { fail(new NativeBrowserSessionError("protocol", "Invalid multiplayer diagnostics")); return; }
      const item = active; active = undefined; dispose(item);
      item.resolve(parsed.data); pump(); return;
    }
    if (value.type === "mpError" && active && (active.kind === "mpConnect" || active.kind === "mpControl" || active.kind === "mpPoll" || active.kind === "mpSubmitInput") &&
        "requestId" in value && value.requestId === active.requestId && "message" in value && typeof value.message === "string") {
      const item = active; active = undefined; dispose(item);
      item.reject(new Error(value.message)); pump(); return;
    }
    if ((value.type === "mpAck" || value.type === "mpDiagnostics") && active?.kind === "mpControl" &&
        "requestId" in value && value.requestId === active.requestId && "diagnostics" in value) {
      const parsed = nativeMultiplayerDiagnostics.safeParse(value.diagnostics);
      if (!parsed.success) { fail(new NativeBrowserSessionError("protocol", "Invalid multiplayer diagnostics")); return; }
      const item = active; active = undefined; dispose(item);
      item.resolve(parsed.data); pump(); return;
    }
    if (value.type === "mpNoFrame" && (active?.kind === "mpPoll" || active?.kind === "mpSubmitInput") &&
        "requestId" in value && value.requestId === active.requestId && "diagnostics" in value) {
      const parsed = nativeMultiplayerDiagnostics.safeParse(value.diagnostics);
      if (!parsed.success) { fail(new NativeBrowserSessionError("protocol", "Invalid multiplayer diagnostics")); return; }
      const item = active; active = undefined; dispose(item);
      item.resolve({ kind: "no_frame", diagnostics: parsed.data }); pump(); return;
    }
    if (value.type === "binaryFrame" && (active?.kind === "stepBinary" || active?.kind === "frameBinary" || active?.kind === "mpPoll" || active?.kind === "mpSubmitInput") &&
        "requestId" in value && value.requestId === active.requestId &&
        "buffer" in value && value.buffer instanceof ArrayBuffer &&
        "frameSeq" in value && typeof value.frameSeq === "number" &&
        "byteLength" in value && typeof value.byteLength === "number" &&
        Number.isSafeInteger(value.byteLength) && value.byteLength > 0 && value.byteLength <= value.buffer.byteLength) {
      const item = active;
      const isMp = item.kind === "mpPoll" || item.kind === "mpSubmitInput";
      let diag: NativeMultiplayerDiagnostics | undefined;
      if (isMp) {
        if (!("diagnostics" in value)) { fail(new NativeBrowserSessionError("protocol", "Missing multiplayer diagnostics")); return; }
        const parsed = nativeMultiplayerDiagnostics.safeParse(value.diagnostics);
        if (!parsed.success) { fail(new NativeBrowserSessionError("protocol", "Invalid multiplayer diagnostics")); return; }
        diag = parsed.data;
      }
      active = undefined; dispose(item);
      if ("visualSkipped" in value && value.visualSkipped === true) {
        const tick = "tick" in value && typeof value.tick === "number" ? value.tick : 0;
        const generation = "generation" in value && typeof value.generation === "number" ? value.generation : 0;
        if (item.kind === "mpPoll" || item.kind === "mpSubmitInput") {
          item.resolve({ kind: "skipped", frameSeq: value.frameSeq, tick, generation, byteLength: value.byteLength, sideEffectBuffer: value.buffer, diagnostics: diag! });
        } else {
          item.resolve({ kind: "skipped", frameSeq: value.frameSeq, tick, generation, byteLength: value.byteLength, sideEffectBuffer: value.buffer });
        }
      } else {
        if ("leaseId" in value && typeof value.leaseId === "number") {
          bufferLeases.set(value.buffer, value.leaseId);
        }
        if (item.kind === "mpPoll" || item.kind === "mpSubmitInput") {
          item.resolve({ kind: "frame", frameSeq: value.frameSeq, byteLength: value.byteLength, buffer: value.buffer, diagnostics: diag! });
        } else {
          item.resolve({ kind: "frame", frameSeq: value.frameSeq, byteLength: value.byteLength, buffer: value.buffer });
        }
      }
      pump(); return;
    }
    if (value.type === "binaryFrameSkipped" && (active?.kind === "stepBinary" || active?.kind === "frameBinary" || active?.kind === "mpPoll" || active?.kind === "mpSubmitInput") &&
        "requestId" in value && value.requestId === active.requestId &&
        "frameSeq" in value && typeof value.frameSeq === "number" &&
        "tick" in value && typeof value.tick === "number" &&
        "generation" in value && typeof value.generation === "number" &&
        "byteLength" in value && typeof value.byteLength === "number") {
      const item = active;
      const isMp = item.kind === "mpPoll" || item.kind === "mpSubmitInput";
      let diag: NativeMultiplayerDiagnostics | undefined;
      if (isMp) {
        if (!("diagnostics" in value)) { fail(new NativeBrowserSessionError("protocol", "Missing multiplayer diagnostics")); return; }
        const parsed = nativeMultiplayerDiagnostics.safeParse(value.diagnostics);
        if (!parsed.success) { fail(new NativeBrowserSessionError("protocol", "Invalid multiplayer diagnostics")); return; }
        diag = parsed.data;
      }
      active = undefined; dispose(item);
      if (item.kind === "mpPoll" || item.kind === "mpSubmitInput") {
        item.resolve({ kind: "skipped", frameSeq: value.frameSeq, tick: value.tick, generation: value.generation, byteLength: value.byteLength, diagnostics: diag! });
      } else {
        item.resolve({ kind: "skipped", frameSeq: value.frameSeq, tick: value.tick, generation: value.generation, byteLength: value.byteLength });
      }
      pump(); return;
    }
    if (value.type === "binaryError" && (active?.kind === "stepBinary" || active?.kind === "frameBinary" || active?.kind === "mpPoll" || active?.kind === "mpSubmitInput") &&
        "requestId" in value && value.requestId === active.requestId &&
        "message" in value && typeof value.message === "string") {
      const item = active; active = undefined; dispose(item);
      item.reject(new Error(value.message));
      pump(); return;
    }
    if (value.type === "packetAck" && active?.kind === "pushPacket" && "requestId" in value && value.requestId === active.requestId) {
      const item = active; active = undefined; dispose(item);
      item.resolve(); pump(); return;
    }
    if (value.type === "packetError" && active?.kind === "pushPacket" && "requestId" in value && value.requestId === active.requestId &&
        "message" in value && typeof value.message === "string") {
      const item = active; active = undefined; dispose(item);
      const code = "code" in value && value.code === "backpressure" ? "backpressure" : "protocol";
      item.reject(new NativeBrowserSessionError(code, value.message)); pump(); return;
    }
    if (value.type === "packet" && active?.kind === "popPacket" && "requestId" in value && value.requestId === active.requestId &&
        "buffer" in value && (value.buffer === null || value.buffer instanceof ArrayBuffer)) {
      const item = active; active = undefined; dispose(item);
      item.resolve(value.buffer); pump(); return;
    }
    if (value.type !== "response" || !("response" in value)) { fail(new NativeBrowserSessionError("protocol", "Unexpected worker message")); return; }
    try {
      if (new TextEncoder().encode(JSON.stringify(value.response)).byteLength > NATIVE_BROWSER_MAX_MESSAGE_BYTES) { throw new Error("Response exceeds byte budget"); }
      const response = nativeRuntimeResponse.parse(value.response);
      if (!active || active.kind !== "json" || active.requestId !== response.requestId) { throw new Error("Worker response request ID does not match the in-flight call"); }
      const item = active; active = undefined; dispose(item); item.resolve(response); pump();
    } catch (error) { fail(new NativeBrowserSessionError("protocol", String(error))); }
  };
  const workerError = (): void => fail(new NativeBrowserSessionError("session_lost", "Native worker crashed. The live session was lost."));
  worker.addEventListener("message", message); worker.addEventListener("error", workerError);
  const startupTimer = setTimeout(() => fail(new NativeBrowserSessionError("session_lost", "Native worker startup exceeded its deadline")), timeout);
  try {
    const initMessage: Record<string, unknown> = {
      type: "initialize",
      moduleUrl: String(options.moduleUrl),
      wasmUrl: String(options.wasmUrl),
      assets: options.assets ?? []
    };
    if (options.binaryPoolSize !== undefined) { initMessage.binaryPoolSize = options.binaryPoolSize; }
    worker.postMessage(initMessage);
    await ready;
  } catch (error) {
    fail(new NativeBrowserSessionError("session_lost", String(error)));
    // A synchronous structured-clone failure occurs before the ready promise is awaited.
    await ready.catch(() => {});
    throw error;
  }
  finally { clearTimeout(startupTimer); }

  const admit = <T>(
    requestId: string,
    bytes: number,
    signal: AbortSignal | undefined,
    build: (resolve: (value: T) => void, reject: (error: unknown) => void, abort: () => void) => Pending
  ): Promise<T> => {
    signal?.throwIfAborted();
    if (closed) { return Promise.reject(new NativeBrowserSessionError("closed", "Native browser session is closed")); }
    if (queue.length + Number(Boolean(active)) >= maxRequests || bytes > maxBytes - queuedBytes) {
      return Promise.reject(new NativeBrowserSessionError("backpressure", "Native browser request queue is full"));
    }
    if (active?.requestId === requestId || queue.some((item) => item.requestId === requestId)) {
      return Promise.reject(new NativeBrowserSessionError("protocol", "Native request ID is already pending"));
    }
    return new Promise<T>((resolve, reject) => {
      const abort = (): void => {
        if (active === item) { fail(new NativeBrowserSessionError("session_lost", "In-flight request cancelled. The live session was lost.")); }
        else { const index = queue.indexOf(item); if (index >= 0) { queue.splice(index, 1); dispose(item); reject(new NativeBrowserSessionError("cancelled", "Queued native request cancelled")); } }
      };
      const item: Pending = build(resolve, reject, abort);
      queuedBytes += bytes; queue.push(item); signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) { abort(); } else { pump(); }
    });
  };

  const enqueue = async (input: NativeRuntimeRequest, signal?: AbortSignal, releaseAssets = false): Promise<NativeRuntimeResponse> => {
    signal?.throwIfAborted();
    if (closed) { throw new NativeBrowserSessionError("closed", "Native browser session is closed"); }
    const request = nativeRuntimeRequest.parse(input);
    const bytes = new TextEncoder().encode(JSON.stringify(request)).byteLength;
    return admit<NativeRuntimeResponse>(request.requestId, bytes, signal, (resolve, reject, abort) => ({
      kind: "json", requestId: request.requestId, request, bytes, signal, resolve, reject, abort, releaseAssets
    }));
  };

  return {
    request: enqueue,
    supportsBinary: () => binarySupported,
    supportsMultiplayer: () => multiplayerSupported,
    async stepBinary(inputBuffer, byteLength, signal) {
      const payloadBytes = byteLength ?? inputBuffer.byteLength;
      if (!Number.isSafeInteger(payloadBytes) || payloadBytes < 1 || payloadBytes > inputBuffer.byteLength || payloadBytes > NATIVE_BINARY_MAX_INPUT_BYTES) {
        throw new Error("Invalid binary input buffer length");
      }
      const accountingBytes = inputBuffer.byteLength;
      const requestId = `bin-step-${binarySeq++}`;
      return admit<NativeBinaryFrameReply>(requestId, accountingBytes, signal, (resolve, reject, abort) => ({
        kind: "stepBinary", requestId, inputBuffer, payloadBytes, bytes: accountingBytes, signal, resolve, reject, abort
      }));
    },
    async frameBinary(sessionId, signal) {
      const bytes = new TextEncoder().encode(sessionId).byteLength;
      if (bytes < 1 || bytes > 128) { throw new Error("Invalid binary session ID"); }
      const requestId = `bin-frame-${binarySeq++}`;
      return admit<NativeBinaryFrameReply>(requestId, bytes, signal, (resolve, reject, abort) => ({
        kind: "frameBinary", requestId, sessionId, bytes, signal, resolve, reject, abort
      }));
    },
    returnFrameBuffer(buffer) {
      if (closed || !(buffer instanceof ArrayBuffer) || buffer.byteLength === 0) { return; }
      const leaseId = bufferLeases.get(buffer);
      bufferLeases.delete(buffer);
      const message = leaseId !== undefined
        ? { type: "returnBuffer", buffer, leaseId }
        : { type: "returnBuffer", buffer };
      try { worker.postMessage(message, [buffer]); }
      catch { /* Session may already be closing; ignore detached transfer errors. */ }
    },
    async pushPacket(packet, byteLength, signal) {
      const payloadBytes = byteLength ?? packet.byteLength;
      if (!Number.isSafeInteger(payloadBytes) || payloadBytes < 1 || payloadBytes > packet.byteLength || payloadBytes > NATIVE_BINARY_MAX_PACKET_BYTES) {
        throw new Error("Invalid packet buffer length");
      }
      const accountingBytes = packet.byteLength;
      const requestId = `pkt-push-${binarySeq++}`;
      return admit<void>(requestId, accountingBytes, signal, (resolve, reject, abort) => ({
        kind: "pushPacket", requestId, buffer: packet, payloadBytes, bytes: accountingBytes, signal, resolve, reject, abort
      }));
    },
    async popPacket(signal) {
      const requestId = `pkt-pop-${binarySeq++}`;
      return admit<ArrayBuffer | null>(requestId, 1, signal, (resolve, reject, abort) => ({
        kind: "popPacket", requestId, bytes: 1, signal, resolve, reject, abort
      }));
    },
    async connectMultiplayer(connectOptions, signal) {
      const endpoint = validateMultiplayerEndpoint(connectOptions.endpoint).toString();
      const nowMs = connectOptions.nowMs ?? performance.now();
      const payload: Record<string, unknown> = { endpoint, nowMs };
      if (connectOptions.sessionId !== undefined) { payload.sessionId = connectOptions.sessionId; }
      if (connectOptions.buildIdentity !== undefined) { payload.buildIdentity = connectOptions.buildIdentity; }
      if (connectOptions.documentDigest !== undefined) { payload.documentDigest = connectOptions.documentDigest; }
      if (connectOptions.assetManifestDigest !== undefined) { payload.assetManifestDigest = connectOptions.assetManifestDigest; }
      if (connectOptions.pingIntervalMs !== undefined) { payload.pingIntervalMs = connectOptions.pingIntervalMs; }
      if (connectOptions.baselineRetryIntervalMs !== undefined) { payload.baselineRetryIntervalMs = connectOptions.baselineRetryIntervalMs; }
      if (connectOptions.reconnectGraceMs !== undefined) { payload.reconnectGraceMs = connectOptions.reconnectGraceMs; }
      if (connectOptions.autoReconnect !== undefined) { payload.autoReconnect = connectOptions.autoReconnect; }
      const bytes = new TextEncoder().encode(JSON.stringify(payload)).byteLength;
      const requestId = `mp-connect-${binarySeq++}`;
      return admit<NativeMultiplayerDiagnostics>(requestId, bytes, signal, (resolve, reject, abort) => ({
        kind: "mpConnect", requestId, payload, bytes, signal, resolve, reject, abort
      }));
    },
    async pollMultiplayer(nowMs, renderDt, signal) {
      if (!Number.isFinite(nowMs) || nowMs < 0 || !Number.isFinite(renderDt) || renderDt < 0 || renderDt > 1) {
        throw new Error("Invalid multiplayer poll timing parameters");
      }
      const requestId = `mp-poll-${binarySeq++}`;
      return admit<NativeMultiplayerFrameReply>(requestId, 16, signal, (resolve, reject, abort) => ({
        kind: "mpPoll", requestId, nowMs, renderDt, bytes: 16, signal, resolve, reject, abort
      }));
    },
    async submitMultiplayerInput(inputBuffer, byteLength, nowMs, fixedDt, signal) {
      const payloadBytes = byteLength ?? inputBuffer.byteLength;
      if (!Number.isSafeInteger(payloadBytes) || payloadBytes < 1 || payloadBytes > inputBuffer.byteLength || payloadBytes > NATIVE_BINARY_MAX_INPUT_BYTES) {
        throw new Error("Invalid binary input buffer length");
      }
      if (!Number.isFinite(nowMs) || nowMs < 0 || !Number.isFinite(fixedDt) || fixedDt < 0 || fixedDt > 1) {
        throw new Error("Invalid multiplayer input timing parameters");
      }
      const accountingBytes = inputBuffer.byteLength;
      const requestId = `mp-input-${binarySeq++}`;
      return admit<NativeMultiplayerFrameReply>(requestId, accountingBytes, signal, (resolve, reject, abort) => ({
        kind: "mpSubmitInput", requestId, inputBuffer, payloadBytes, nowMs, fixedDt, bytes: accountingBytes, signal, resolve, reject, abort
      }));
    },
    async suspendMultiplayer(nowMs, disconnectTransport = false, signal) {
      const requestId = `mp-suspend-${binarySeq++}`;
      return admit<NativeMultiplayerDiagnostics>(requestId, 16, signal, (resolve, reject, abort) => ({
        kind: "mpControl", commandType: "mpSuspend", requestId, payload: { nowMs, disconnectTransport }, bytes: 16, signal, resolve, reject, abort
      }));
    },
    async resumeMultiplayer(nowMs, signal) {
      const requestId = `mp-resume-${binarySeq++}`;
      return admit<NativeMultiplayerDiagnostics>(requestId, 16, signal, (resolve, reject, abort) => ({
        kind: "mpControl", commandType: "mpResume", requestId, payload: { nowMs }, bytes: 16, signal, resolve, reject, abort
      }));
    },
    async multiplayerDiagnostics(nowMs = performance.now(), signal) {
      const requestId = `mp-diag-${binarySeq++}`;
      return admit<NativeMultiplayerDiagnostics>(requestId, 16, signal, (resolve, reject, abort) => ({
        kind: "mpControl", commandType: "mpDiagnostics", requestId, payload: { nowMs }, bytes: 16, signal, resolve, reject, abort
      }));
    },
    async disconnectMultiplayer(signal) {
      const requestId = `mp-disconnect-${binarySeq++}`;
      return admit<NativeMultiplayerDiagnostics>(requestId, 16, signal, (resolve, reject, abort) => ({
        kind: "mpControl", commandType: "mpDisconnect", requestId, payload: { nowMs: performance.now() }, bytes: 16, signal, resolve, reject, abort
      }));
    },
    metrics: () => metrics ? { ...metrics } : null,
    async releaseAssets() {
      await enqueue({ protocolVersion: 1, requestId: `release-${crypto.randomUUID()}`, operation: "hello" }, undefined, true);
    },
    async close() { fail(new NativeBrowserSessionError("closed", "Native browser session is closed")); }
  };
}
