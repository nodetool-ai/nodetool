import { z } from "zod";
import { nativeRuntimeRequest } from "@nodetool-ai/protocol/native-game";
import { nativeAssetPath } from "./assets.js";
import {
  BrowserMultiplayerTransport,
  type BrowserMultiplayerTransportOptions,
  type BrowserWebSocketLike
} from "./multiplayer-transport.js";
import {
  BinaryFrameBufferPool,
  NATIVE_BINARY_SECTION,
  NativePacketQueueError,
  NativeWasmDispatcher,
  nativeWasmResponse,
  type BinaryFrameHeaderSummary,
  type NativeBinaryWasmPollResult,
  type NativeMultiplayerConnectConfig,
  type NativeMultiplayerDiagnostics,
  type NativeWasmModule
} from "./wasm.js";
import type { NativeBrowserMetrics } from "./session.js";

interface WorkerScope {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent<unknown>) => void): void;
}
export interface InstallNativeBrowserWorkerOptions {
  readonly createWebSocket?: (url: string) => BrowserWebSocketLike;
  readonly importModule?: (url: string) => Promise<unknown>;
}
type ModuleFactory = (options: { locateFile: (path: string) => string; noInitialRun: boolean }) => Promise<NativeWasmModule>;
const factorySchema = z.custom<ModuleFactory>((value) => typeof value === "function");
const initialization = z.strictObject({
  type: z.literal("initialize"), moduleUrl: z.url(), wasmUrl: z.url(),
  assets: z.array(z.strictObject({ path: z.string(), bytes: z.instanceof(Uint8Array) })).max(4096),
  binaryPoolSize: z.number().int().min(1).max(16).optional()
});
const mpConnectCommand = z.strictObject({
  type: z.literal("mpConnect"),
  requestId: z.string().min(1).max(128),
  endpoint: z.string().min(1).max(2048),
  sessionId: z.string().min(1).max(128).optional(),
  buildIdentity: z.string().max(256).optional(),
  documentDigest: z.string().max(256).optional(),
  assetManifestDigest: z.string().max(256).optional(),
  nowMs: z.number().finite().nonnegative(),
  pingIntervalMs: z.number().int().min(50).max(60000).optional(),
  baselineRetryIntervalMs: z.number().int().min(50).max(30000).optional(),
  reconnectGraceMs: z.number().int().min(1000).max(300000).optional(),
  autoReconnect: z.boolean().optional()
});

export function hasSkippedFrameSideEffects(header: BinaryFrameHeaderSummary, lastGeneration: number): boolean {
  if (lastGeneration >= 0 && header.generation !== lastGeneration) { return true; }
  const s = header.sections;
  return (s[NATIVE_BINARY_SECTION.Particles]?.count ?? 0) > 0 ||
    (s[NATIVE_BINARY_SECTION.Music]?.count ?? 0) > 0 ||
    (s[NATIVE_BINARY_SECTION.Events]?.count ?? 0) > 0 ||
    (s[NATIVE_BINARY_SECTION.PresentationEvents]?.count ?? 0) > 0 ||
    (s[NATIVE_BINARY_SECTION.HostRequests]?.count ?? 0) > 0 ||
    (s[NATIVE_BINARY_SECTION.QueryResults]?.count ?? 0) > 0 ||
    (s[NATIVE_BINARY_SECTION.Logs]?.count ?? 0) > 0;
}

/** Worker scope injection permits transport tests without importing Node hosting. */
export function installNativeBrowserWorker(scope: WorkerScope, options: InstallNativeBrowserWorkerOptions = {}): void {
  let dispatcher: NativeWasmDispatcher | undefined;
  let pool: BinaryFrameBufferPool | undefined;
  let mpTransport: BrowserMultiplayerTransport | undefined;
  let pendingResume: { readonly requestId: string; readonly nowMs: number; readonly started: number } | undefined;
  let lastGeneration = -1;
  let initializing = false;
  let failed = false;
  let releaseAssets: () => void = () => {};
  let observeMetrics: (dispatchMs: number) => NativeBrowserMetrics = () => { throw new Error("Native module is not ready"); };

  const acquireWithLease = (): { acquire: (needed: number) => ArrayBuffer | null; getLeaseId: () => number | undefined } => {
    let capturedLeaseId: number | undefined;
    return {
      acquire: (needed: number) => {
        const lease = pool?.acquireLease(needed) ?? null;
        capturedLeaseId = lease?.leaseId;
        return lease?.buffer ?? null;
      },
      getLeaseId: () => capturedLeaseId
    };
  };

  const rejectPendingResume = (message: string): void => {
    if (!pendingResume) { return; }
    const req = pendingResume;
    pendingResume = undefined;
    scope.postMessage({ type: "mpError", requestId: req.requestId, message });
  };

  const postPollResult = (
    requestId: string,
    result: NativeBinaryWasmPollResult,
    leaseId: number | undefined,
    nextMetrics: NativeBrowserMetrics,
    diagnostics: NativeMultiplayerDiagnostics
  ): void => {
    if (result.status === "error") {
      scope.postMessage({ type: "binaryError", requestId, message: result.message, metrics: nextMetrics, diagnostics });
      return;
    }
    if (result.status === "no_frame") {
      scope.postMessage({ type: "mpNoFrame", requestId, metrics: nextMetrics, diagnostics });
      return;
    }
    lastGeneration = result.header.generation;
    if (!result.visualSkipped) {
      scope.postMessage({
        type: "binaryFrame",
        requestId,
        frameSeq: result.frameSeq,
        byteLength: result.byteLength,
        buffer: result.buffer,
        leaseId,
        visualSkipped: false,
        metrics: nextMetrics,
        diagnostics
      }, [result.buffer]);
      return;
    }
    if (result.sideEffectBuffer) {
      scope.postMessage({
        type: "binaryFrame",
        requestId,
        frameSeq: result.frameSeq,
        tick: result.header.tick,
        generation: result.header.generation,
        byteLength: result.byteLength,
        buffer: result.sideEffectBuffer,
        visualSkipped: true,
        metrics: nextMetrics,
        diagnostics
      }, [result.sideEffectBuffer]);
      return;
    }
    scope.postMessage({
      type: "binaryFrameSkipped",
      requestId,
      frameSeq: result.frameSeq,
      tick: result.header.tick,
      generation: result.header.generation,
      byteLength: result.byteLength,
      metrics: nextMetrics,
      diagnostics
    });
  };

  scope.addEventListener("message", (event) => {
    void (async () => {
      if (failed) { return; }
      try {
        const value = event.data;
        if (typeof value !== "object" || value === null || !("type" in value)) { throw new Error("Malformed native worker command"); }
        if (value.type === "initialize") {
          if (initializing || dispatcher) { throw new Error("Native worker already initialized"); }
          initializing = true;
          const input = initialization.parse(value);
          const moduleUrl = new URL(input.moduleUrl), wasmUrl = new URL(input.wasmUrl);
          if (!["http:", "https:"].includes(moduleUrl.protocol) || moduleUrl.origin !== wasmUrl.origin || moduleUrl.origin !== location.origin) { throw new Error("Native module and WASM require same-origin HTTP URLs"); }
          const paths = new Set<string>(); let total = 0;
          for (const asset of input.assets) {
            const path = nativeAssetPath(asset.path);
            if (paths.has(path)) { throw new Error("Duplicate staged asset path"); }
            paths.add(path); total += asset.bytes.byteLength;
          }
          if (total > 256 * 1024 * 1024) { throw new Error("Staged assets exceed byte budget"); }
          // Emscripten uses actual worker crypto for snapshot entropy. No deterministic substitute is installed.
          if (!globalThis.crypto?.getRandomValues) { throw new Error("Secure browser entropy is unavailable"); }
          const imported: unknown = options.importModule
            ? await options.importModule(input.moduleUrl)
            : await import(/* @vite-ignore */ input.moduleUrl);
          const factory = z.object({ default: factorySchema }).parse(imported).default;
          const moduleStarted = performance.now();
          const module = await factory({ locateFile: (path) => {
            if (path.endsWith(".wasm")) { return input.wasmUrl; }
            throw new Error(`Undeclared native runtime fetch ${path}`);
          }, noInitialRun: true });
          let metrics: NativeBrowserMetrics = { initialLinearMemoryBytes: module.HEAPU8.byteLength,
            linearMemoryBytes: module.HEAPU8.byteLength, peakLinearMemoryBytes: module.HEAPU8.byteLength,
            observedGrowthCount: 0, moduleInitializationMs: performance.now() - moduleStarted, lastDispatchMs: 0 };
          observeMetrics = (dispatchMs) => {
            const bytes = module.HEAPU8.byteLength;
            metrics = { ...metrics, linearMemoryBytes: bytes, peakLinearMemoryBytes: Math.max(metrics.peakLinearMemoryBytes, bytes),
              observedGrowthCount: metrics.observedGrowthCount + Number(bytes > metrics.linearMemoryBytes), lastDispatchMs: dispatchMs };
            return metrics;
          };
          for (const asset of input.assets) {
            const path = nativeAssetPath(asset.path);
            module.FS.mkdirTree(path.slice(0, path.lastIndexOf("/"))); module.FS.writeFile(path, asset.bytes);
          }
          // FS owns its copy. Do not retain the staging message's byte arrays in the live module closure.
          input.assets.length = 0;
          releaseAssets = () => { for (const path of paths) { module.FS.unlink(path); } paths.clear(); };
          dispatcher = new NativeWasmDispatcher(module);
          pool = new BinaryFrameBufferPool(input.binaryPoolSize ?? 3);
          scope.postMessage({
            type: "ready",
            supportsBinary: dispatcher.supportsBinary(),
            supportsMultiplayer: dispatcher.supportsMultiplayer(),
            metrics: observeMetrics(0)
          });
          return;
        }
        if (value.type === "returnBuffer") {
          if ("buffer" in value && value.buffer instanceof ArrayBuffer && pool) {
            const leaseId = "leaseId" in value && typeof value.leaseId === "number" ? value.leaseId : undefined;
            pool.release(value.buffer, leaseId);
          }
          return;
        }
        if (value.type === "releaseAssets" && "requestId" in value && typeof value.requestId === "string" && dispatcher) {
          releaseAssets(); scope.postMessage({ type: "assetsReleased", requestId: value.requestId }); return;
        }
        if (value.type === "stepBinary" && "requestId" in value && typeof value.requestId === "string" &&
            "inputBuffer" in value && value.inputBuffer instanceof ArrayBuffer && dispatcher && pool) {
          const byteLength = "byteLength" in value && typeof value.byteLength === "number"
            ? value.byteLength : value.inputBuffer.byteLength;
          if (!Number.isSafeInteger(byteLength) || byteLength < 1 || byteLength > value.inputBuffer.byteLength) {
            throw new Error("Invalid binary step input byteLength");
          }
          const started = performance.now();
          const leaseSlot = acquireWithLease();
          const result = dispatcher.stepBinary(
            new Uint8Array(value.inputBuffer, 0, byteLength),
            leaseSlot.acquire,
            (header) => hasSkippedFrameSideEffects(header, lastGeneration)
          );
          const nextMetrics = observeMetrics(performance.now() - started);
          if (result.status === "error") {
            scope.postMessage({ type: "binaryError", requestId: value.requestId, message: result.message, metrics: nextMetrics });
            return;
          }
          lastGeneration = result.header.generation;
          if (!result.visualSkipped) {
            scope.postMessage({
              type: "binaryFrame",
              requestId: value.requestId,
              frameSeq: result.frameSeq,
              byteLength: result.byteLength,
              buffer: result.buffer,
              leaseId: leaseSlot.getLeaseId(),
              visualSkipped: false,
              metrics: nextMetrics
            }, [result.buffer]);
            return;
          }
          if (result.sideEffectBuffer) {
            scope.postMessage({
              type: "binaryFrame",
              requestId: value.requestId,
              frameSeq: result.frameSeq,
              tick: result.header.tick,
              generation: result.header.generation,
              byteLength: result.byteLength,
              buffer: result.sideEffectBuffer,
              visualSkipped: true,
              metrics: nextMetrics
            }, [result.sideEffectBuffer]);
            return;
          }
          scope.postMessage({
            type: "binaryFrameSkipped",
            requestId: value.requestId,
            frameSeq: result.frameSeq,
            tick: result.header.tick,
            generation: result.header.generation,
            byteLength: result.byteLength,
            metrics: nextMetrics
          });
          return;
        }
        if (value.type === "frameBinary" && "requestId" in value && typeof value.requestId === "string" &&
            "sessionId" in value && typeof value.sessionId === "string" && dispatcher && pool) {
          const started = performance.now();
          const leaseSlot = acquireWithLease();
          const result = dispatcher.frameBinary(
            value.sessionId,
            leaseSlot.acquire,
            (header) => hasSkippedFrameSideEffects(header, lastGeneration)
          );
          const nextMetrics = observeMetrics(performance.now() - started);
          if (result.status === "error") {
            scope.postMessage({ type: "binaryError", requestId: value.requestId, message: result.message, metrics: nextMetrics });
            return;
          }
          lastGeneration = result.header.generation;
          if (!result.visualSkipped) {
            scope.postMessage({
              type: "binaryFrame",
              requestId: value.requestId,
              frameSeq: result.frameSeq,
              byteLength: result.byteLength,
              buffer: result.buffer,
              leaseId: leaseSlot.getLeaseId(),
              visualSkipped: false,
              metrics: nextMetrics
            }, [result.buffer]);
            return;
          }
          if (result.sideEffectBuffer) {
            scope.postMessage({
              type: "binaryFrame",
              requestId: value.requestId,
              frameSeq: result.frameSeq,
              tick: result.header.tick,
              generation: result.header.generation,
              byteLength: result.byteLength,
              buffer: result.sideEffectBuffer,
              visualSkipped: true,
              metrics: nextMetrics
            }, [result.sideEffectBuffer]);
            return;
          }
          scope.postMessage({
            type: "binaryFrameSkipped",
            requestId: value.requestId,
            frameSeq: result.frameSeq,
            tick: result.header.tick,
            generation: result.header.generation,
            byteLength: result.byteLength,
            metrics: nextMetrics
          });
          return;
        }
        if (value.type === "pushPacket" && "requestId" in value && typeof value.requestId === "string" &&
            "buffer" in value && value.buffer instanceof ArrayBuffer && dispatcher) {
          const byteLength = "byteLength" in value && typeof value.byteLength === "number"
            ? value.byteLength : value.buffer.byteLength;
          if (!Number.isSafeInteger(byteLength) || byteLength < 1 || byteLength > value.buffer.byteLength) {
            scope.postMessage({ type: "packetError", requestId: value.requestId, code: "protocol", message: "Invalid packet byteLength" });
            return;
          }
          try {
            dispatcher.pushPacket(new Uint8Array(value.buffer, 0, byteLength));
            scope.postMessage({ type: "packetAck", requestId: value.requestId });
          } catch (error) {
            if (error instanceof NativePacketQueueError) {
              scope.postMessage({
                type: "packetError",
                requestId: value.requestId,
                code: error.isBackpressure ? "backpressure" : "protocol",
                message: error.message
              });
              return;
            }
            throw error;
          }
          return;
        }
        if (value.type === "popPacket" && "requestId" in value && typeof value.requestId === "string" && dispatcher) {
          const packet = dispatcher.popPacket();
          if (packet) {
            scope.postMessage({ type: "packet", requestId: value.requestId, buffer: packet }, [packet]);
          } else {
            scope.postMessage({ type: "packet", requestId: value.requestId, buffer: null });
          }
          return;
        }
        if (value.type === "mpConnect" && dispatcher) {
          const cmd = mpConnectCommand.parse(value);
          if (!dispatcher.supportsMultiplayer()) {
            scope.postMessage({ type: "mpError", requestId: cmd.requestId, message: "Native WASM module does not support multiplayer" });
            return;
          }
          rejectPendingResume("Multiplayer connection replaced");
          if (mpTransport) {
            mpTransport.close(1000, "reconnect_override");
            mpTransport = undefined;
          }
          try {
            dispatcher.mpDisconnect(1);
          } catch {
            /* Ignore if no previous multiplayer client was active. */
          }
          const connectConfigBase: { -readonly [K in keyof NativeMultiplayerConnectConfig]: NativeMultiplayerConnectConfig[K] } = {
            nowMs: cmd.nowMs
          };
          if (cmd.sessionId !== undefined) { connectConfigBase.sessionId = cmd.sessionId; }
          if (cmd.buildIdentity !== undefined) { connectConfigBase.buildIdentity = cmd.buildIdentity; }
          if (cmd.documentDigest !== undefined) { connectConfigBase.documentDigest = cmd.documentDigest; }
          if (cmd.assetManifestDigest !== undefined) { connectConfigBase.assetManifestDigest = cmd.assetManifestDigest; }
          if (cmd.pingIntervalMs !== undefined) { connectConfigBase.pingIntervalMs = cmd.pingIntervalMs; }
          if (cmd.baselineRetryIntervalMs !== undefined) { connectConfigBase.baselineRetryIntervalMs = cmd.baselineRetryIntervalMs; }
          const connectConfig: NativeMultiplayerConnectConfig = connectConfigBase;
          const started = performance.now();
          let initialSettled = false;
          const activeDispatcher = dispatcher;
          let transport!: BrowserMultiplayerTransport;
          try {
            const transportOptions: { -readonly [K in keyof BrowserMultiplayerTransportOptions]: BrowserMultiplayerTransportOptions[K] } = {
              endpoint: cmd.endpoint,
              onOpen: (isReconnect) => {
                if (failed || mpTransport !== transport) { return; }
                try {
                  if (!isReconnect) {
                    activeDispatcher.mpConnect(connectConfig);
                  } else {
                    const resumeNow = pendingResume?.nowMs ?? performance.now();
                    activeDispatcher.mpResume(resumeNow, true);
                  }
                  transport.flushOutbound(() => activeDispatcher.popPacket());
                  if (!initialSettled) {
                    initialSettled = true;
                    const diagnostics = activeDispatcher.mpDiagnostics(cmd.nowMs);
                    scope.postMessage({
                      type: "mpConnected",
                      requestId: cmd.requestId,
                      diagnostics,
                      metrics: observeMetrics(performance.now() - started)
                    });
                  } else if (pendingResume) {
                    const req = pendingResume;
                    pendingResume = undefined;
                    const diagnostics = activeDispatcher.mpDiagnostics(req.nowMs);
                    scope.postMessage({
                      type: "mpAck",
                      requestId: req.requestId,
                      diagnostics,
                      metrics: observeMetrics(performance.now() - req.started)
                    });
                  }
                } catch (error) {
                  const message = error instanceof Error ? error.message : String(error);
                  if (!initialSettled) {
                    initialSettled = true;
                    transport.close(3001, "mp_connect_failed");
                    if (mpTransport === transport) { mpTransport = undefined; }
                    try { activeDispatcher.mpDisconnect(1); }
                    catch { /* Ignore cleanup disconnect error. */ }
                    scope.postMessage({
                      type: "mpError",
                      requestId: cmd.requestId,
                      message
                    });
                  } else {
                    rejectPendingResume(message);
                    try { activeDispatcher.mpDisconnect(8); }
                    catch { /* Ignore disconnect notification error. */ }
                    transport.retrySocket(3001, "mp_resume_failed");
                  }
                }
              },
              onPacket: (bytes) => {
                if (failed || mpTransport !== transport) { return; }
                activeDispatcher.pushPacket(bytes);
              },
              onClose: ({ unexpected }) => {
                if (failed || mpTransport !== transport) { return; }
                if (!initialSettled) {
                  initialSettled = true;
                  transport.close(3002, "connect_closed");
                  if (mpTransport === transport) { mpTransport = undefined; }
                  try { activeDispatcher.mpDisconnect(1); }
                  catch { /* Ignore cleanup disconnect error. */ }
                  scope.postMessage({
                    type: "mpError",
                    requestId: cmd.requestId,
                    message: "Multiplayer WebSocket closed before connection completed"
                  });
                  return;
                }
                if (pendingResume && (!unexpected || cmd.autoReconnect === false)) {
                  rejectPendingResume("Multiplayer WebSocket closed before resume completed");
                }
                try { activeDispatcher.mpDisconnect(unexpected ? 8 : 1); }
                catch { /* Ignore disconnect notification errors during shutdown. */ }
              },
              onError: (error) => {
                if (!initialSettled && mpTransport === transport) {
                  initialSettled = true;
                  transport.close(3003, "connect_error");
                  mpTransport = undefined;
                  try { activeDispatcher.mpDisconnect(1); }
                  catch { /* Ignore cleanup disconnect error. */ }
                  scope.postMessage({
                    type: "mpError",
                    requestId: cmd.requestId,
                    message: error.message
                  });
                  return;
                }
                if (pendingResume && transport.currentState !== "reconnecting") {
                  rejectPendingResume(error.message);
                }
              }
            };
            if (cmd.autoReconnect !== undefined) { transportOptions.autoReconnect = cmd.autoReconnect; }
            if (cmd.reconnectGraceMs !== undefined) { transportOptions.reconnectGraceMs = cmd.reconnectGraceMs; }
            if (options.createWebSocket) { transportOptions.createWebSocket = options.createWebSocket; }
            transport = new BrowserMultiplayerTransport(transportOptions);
            mpTransport = transport;
            transport.connect();
          } catch (error) {
            if (mpTransport === transport) {
              mpTransport = undefined;
            }
            try { activeDispatcher.mpDisconnect(1); }
            catch { /* Ignore cleanup disconnect error. */ }
            if (!initialSettled) {
              initialSettled = true;
              scope.postMessage({
                type: "mpError",
                requestId: cmd.requestId,
                message: error instanceof Error ? error.message : String(error)
              });
            }
          }
          return;
        }
        if (value.type === "mpPoll" && "requestId" in value && typeof value.requestId === "string" &&
            "nowMs" in value && typeof value.nowMs === "number" &&
            "renderDt" in value && typeof value.renderDt === "number" && dispatcher && pool) {
          const started = performance.now();
          mpTransport?.drainInbound((bytes) => dispatcher!.pushPacket(bytes));
          let leaseSlot = acquireWithLease();
          let result = dispatcher.mpPoll(
            value.nowMs,
            value.renderDt,
            leaseSlot.acquire,
            (header) => hasSkippedFrameSideEffects(header, lastGeneration)
          );
          // Drain overflow packets buffered while WASM's inbound queue was full. Preserve the first
          // frame whenever it carries events or other side effects; coalesce only pure visual output.
          if (result.status !== "error" && mpTransport) {
            const drainedAfter = mpTransport.drainInbound((bytes) => dispatcher!.pushPacket(bytes));
            const hasSideEffects = result.status === "ok" && (
              hasSkippedFrameSideEffects(result.header, lastGeneration) ||
              (result.visualSkipped && result.sideEffectBuffer !== null)
            );
            if (drainedAfter > 0 && !hasSideEffects) {
              if (result.status === "ok" && !result.visualSkipped) {
                pool.release(result.buffer, leaseSlot.getLeaseId());
              }
              leaseSlot = acquireWithLease();
              result = dispatcher.mpPoll(
                value.nowMs,
                0,
                leaseSlot.acquire,
                (header) => hasSkippedFrameSideEffects(header, lastGeneration)
              );
            }
          }
          mpTransport?.flushOutbound(() => dispatcher!.popPacket());
          const diagnostics = dispatcher.mpDiagnostics(value.nowMs);
          postPollResult(value.requestId, result, leaseSlot.getLeaseId(), observeMetrics(performance.now() - started), diagnostics);
          return;
        }
        if (value.type === "mpSubmitInput" && "requestId" in value && typeof value.requestId === "string" &&
            "inputBuffer" in value && value.inputBuffer instanceof ArrayBuffer &&
            "nowMs" in value && typeof value.nowMs === "number" &&
            "fixedDt" in value && typeof value.fixedDt === "number" && dispatcher && pool) {
          const byteLength = "byteLength" in value && typeof value.byteLength === "number"
            ? value.byteLength : value.inputBuffer.byteLength;
          if (!Number.isSafeInteger(byteLength) || byteLength < 1 || byteLength > value.inputBuffer.byteLength) {
            throw new Error("Invalid multiplayer binary input byteLength");
          }
          const started = performance.now();
          mpTransport?.drainInbound((bytes) => dispatcher!.pushPacket(bytes));
          const leaseSlot = acquireWithLease();
          const result = dispatcher.mpSubmitInput(
            new Uint8Array(value.inputBuffer, 0, byteLength),
            value.nowMs,
            value.fixedDt,
            leaseSlot.acquire,
            (header) => hasSkippedFrameSideEffects(header, lastGeneration)
          );
          mpTransport?.flushOutbound(() => dispatcher!.popPacket());
          const diagnostics = dispatcher.mpDiagnostics(value.nowMs);
          postPollResult(value.requestId, result, leaseSlot.getLeaseId(), observeMetrics(performance.now() - started), diagnostics);
          return;
        }
        if (value.type === "mpSuspend" && "requestId" in value && typeof value.requestId === "string" &&
            "nowMs" in value && typeof value.nowMs === "number" && dispatcher) {
          rejectPendingResume("Multiplayer suspended before previous resume completed");
          const disconnectTransport = "disconnectTransport" in value && value.disconnectTransport === true;
          const started = performance.now();
          dispatcher.mpSuspend(value.nowMs, disconnectTransport);
          mpTransport?.flushOutbound(() => dispatcher!.popPacket());
          mpTransport?.suspend(disconnectTransport);
          const diagnostics = dispatcher.mpDiagnostics(value.nowMs);
          scope.postMessage({ type: "mpAck", requestId: value.requestId, diagnostics, metrics: observeMetrics(performance.now() - started) });
          return;
        }
        if (value.type === "mpResume" && "requestId" in value && typeof value.requestId === "string" &&
            "nowMs" in value && typeof value.nowMs === "number" && dispatcher) {
          const started = performance.now();
          if (mpTransport) {
            pendingResume = { requestId: value.requestId, nowMs: value.nowMs, started };
            const reusedOpen = mpTransport.resume();
            if (reusedOpen) {
              pendingResume = undefined;
              dispatcher.mpResume(value.nowMs, false);
              mpTransport.flushOutbound(() => dispatcher!.popPacket());
              const diagnostics = dispatcher.mpDiagnostics(value.nowMs);
              scope.postMessage({ type: "mpAck", requestId: value.requestId, diagnostics, metrics: observeMetrics(performance.now() - started) });
            } else if (pendingResume && mpTransport.currentState === "closed") {
              rejectPendingResume("Multiplayer transport is closed");
            }
          } else {
            dispatcher.mpResume(value.nowMs, false);
            const diagnostics = dispatcher.mpDiagnostics(value.nowMs);
            scope.postMessage({ type: "mpAck", requestId: value.requestId, diagnostics, metrics: observeMetrics(performance.now() - started) });
          }
          return;
        }
        if (value.type === "mpDiagnostics" && "requestId" in value && typeof value.requestId === "string" &&
            "nowMs" in value && typeof value.nowMs === "number" && dispatcher) {
          const diagnostics = dispatcher.mpDiagnostics(value.nowMs);
          scope.postMessage({ type: "mpDiagnostics", requestId: value.requestId, diagnostics });
          return;
        }
        if (value.type === "mpDisconnect" && "requestId" in value && typeof value.requestId === "string" && dispatcher) {
          rejectPendingResume("Multiplayer disconnected");
          const nowMs = "nowMs" in value && typeof value.nowMs === "number" ? value.nowMs : performance.now();
          mpTransport?.close(1000, "client_disconnect");
          mpTransport = undefined;
          dispatcher.mpDisconnect(1);
          const diagnostics = dispatcher.mpDiagnostics(nowMs);
          scope.postMessage({ type: "mpAck", requestId: value.requestId, diagnostics });
          return;
        }
        if (value.type !== "request" || !("request" in value) || !dispatcher) { throw new Error("Native worker is not ready"); }
        const request = nativeRuntimeRequest.parse(value.request);
        const started = performance.now();
        const response = nativeWasmResponse(dispatcher.dispatch(request), request.requestId);
        scope.postMessage({ type: "response", response, metrics: observeMetrics(performance.now() - started) });
      } catch (error) {
        failed = true;
        rejectPendingResume(error instanceof Error ? error.message : String(error));
        mpTransport?.close(3004, "worker_fatal");
        mpTransport = undefined;
        dispatcher?.close();
        scope.postMessage({ type: "fatal", message: error instanceof Error ? error.message : String(error) });
      }
    })();
  });
}

// This entry point is bundled only as a dedicated module worker.
if (typeof globalThis.addEventListener === "function" && typeof globalThis.postMessage === "function") {
  installNativeBrowserWorker(globalThis as unknown as WorkerScope);
}
