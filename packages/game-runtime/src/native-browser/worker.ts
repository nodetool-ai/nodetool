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

function hasSkippedFrameSideEffects(header: BinaryFrameHeaderSummary, lastGeneration: number): boolean {
  if (lastGeneration >= 0 && header.generation !== lastGeneration) { return true; }
  const s = header.sections;
  return (s[NATIVE_BINARY_SECTION.Events]?.count ?? 0) > 0 ||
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
  let lastGeneration = -1;
  let initializing = false;
  let failed = false;
  let releaseAssets: () => void = () => {};
  let observeMetrics: (dispatchMs: number) => NativeBrowserMetrics = () => { throw new Error("Native module is not ready"); };

  const postPollResult = (
    requestId: string,
    result: NativeBinaryWasmPollResult,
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
            pool.release(value.buffer);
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
          const result = dispatcher.stepBinary(
            new Uint8Array(value.inputBuffer, 0, byteLength),
            (needed) => pool!.acquire(needed),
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
          const result = dispatcher.frameBinary(
            value.sessionId,
            (needed) => pool!.acquire(needed),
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
            throw new Error("Invalid packet byteLength");
          }
          dispatcher.pushPacket(new Uint8Array(value.buffer, 0, byteLength));
          scope.postMessage({ type: "packetAck", requestId: value.requestId });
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
          mpTransport?.close(1000, "reconnect_override");
          mpTransport = undefined;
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
                    activeDispatcher.mpResume(performance.now(), true);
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
                  }
                } catch (error) {
                  if (!initialSettled) {
                    initialSettled = true;
                    transport.close(1011, "mp_connect_failed");
                    if (mpTransport === transport) { mpTransport = undefined; }
                    scope.postMessage({
                      type: "mpError",
                      requestId: cmd.requestId,
                      message: error instanceof Error ? error.message : String(error)
                    });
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
                  transport.close(1006, "connect_closed");
                  if (mpTransport === transport) { mpTransport = undefined; }
                  scope.postMessage({
                    type: "mpError",
                    requestId: cmd.requestId,
                    message: "Multiplayer WebSocket closed before connection completed"
                  });
                  return;
                }
                try { activeDispatcher.mpDisconnect(unexpected ? 8 : 1); }
                catch { /* Ignore disconnect notification errors during shutdown. */ }
              },
              onError: (error) => {
                if (!initialSettled && mpTransport === transport) {
                  initialSettled = true;
                  transport.close(1006, "connect_error");
                  mpTransport = undefined;
                  scope.postMessage({
                    type: "mpError",
                    requestId: cmd.requestId,
                    message: error.message
                  });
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
          let result = dispatcher.mpPoll(
            value.nowMs,
            value.renderDt,
            (needed) => pool!.acquire(needed),
            (header) => hasSkippedFrameSideEffects(header, lastGeneration)
          );
          // Drain any overflow packets buffered while WASM's inbound queue was full and run one
          // bounded follow-up poll so bursts >64 clear cleanly without stalling or crashing.
          if (result.status !== "error" && mpTransport) {
            const drainedAfter = mpTransport.drainInbound((bytes) => dispatcher!.pushPacket(bytes));
            if (drainedAfter > 0) {
              if (result.status === "ok" && !result.visualSkipped) {
                pool.release(result.buffer);
              }
              result = dispatcher.mpPoll(
                value.nowMs,
                0,
                (needed) => pool!.acquire(needed),
                (header) => hasSkippedFrameSideEffects(header, lastGeneration)
              );
            }
          }
          mpTransport?.flushOutbound(() => dispatcher!.popPacket());
          const diagnostics = dispatcher.mpDiagnostics(value.nowMs);
          postPollResult(value.requestId, result, observeMetrics(performance.now() - started), diagnostics);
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
          const result = dispatcher.mpSubmitInput(
            new Uint8Array(value.inputBuffer, 0, byteLength),
            value.nowMs,
            value.fixedDt,
            (needed) => pool!.acquire(needed),
            (header) => hasSkippedFrameSideEffects(header, lastGeneration)
          );
          mpTransport?.flushOutbound(() => dispatcher!.popPacket());
          const diagnostics = dispatcher.mpDiagnostics(value.nowMs);
          postPollResult(value.requestId, result, observeMetrics(performance.now() - started), diagnostics);
          return;
        }
        if (value.type === "mpSuspend" && "requestId" in value && typeof value.requestId === "string" &&
            "nowMs" in value && typeof value.nowMs === "number" && dispatcher) {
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
            const reusedOpen = mpTransport.resume();
            if (reusedOpen) {
              dispatcher.mpResume(value.nowMs, false);
              mpTransport.flushOutbound(() => dispatcher!.popPacket());
            }
          } else {
            dispatcher.mpResume(value.nowMs, false);
          }
          const diagnostics = dispatcher.mpDiagnostics(value.nowMs);
          scope.postMessage({ type: "mpAck", requestId: value.requestId, diagnostics, metrics: observeMetrics(performance.now() - started) });
          return;
        }
        if (value.type === "mpDiagnostics" && "requestId" in value && typeof value.requestId === "string" &&
            "nowMs" in value && typeof value.nowMs === "number" && dispatcher) {
          const diagnostics = dispatcher.mpDiagnostics(value.nowMs);
          scope.postMessage({ type: "mpDiagnostics", requestId: value.requestId, diagnostics });
          return;
        }
        if (value.type === "mpDisconnect" && "requestId" in value && typeof value.requestId === "string" && dispatcher) {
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
        mpTransport?.close(1011, "worker_fatal");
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
