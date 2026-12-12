import { z } from "zod";
import { nativeRuntimeRequest } from "@nodetool-ai/protocol/native-game";
import { nativeAssetPath } from "./assets.js";
import {
  BinaryFrameBufferPool,
  NATIVE_BINARY_SECTION,
  NativeWasmDispatcher,
  nativeWasmResponse,
  type BinaryFrameHeaderSummary,
  type NativeWasmModule
} from "./wasm.js";
import type { NativeBrowserMetrics } from "./session.js";

interface WorkerScope {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent<unknown>) => void): void;
}
type ModuleFactory = (options: { locateFile: (path: string) => string; noInitialRun: boolean }) => Promise<NativeWasmModule>;
const factorySchema = z.custom<ModuleFactory>((value) => typeof value === "function");
const initialization = z.strictObject({
  type: z.literal("initialize"), moduleUrl: z.url(), wasmUrl: z.url(),
  assets: z.array(z.strictObject({ path: z.string(), bytes: z.instanceof(Uint8Array) })).max(4096),
  binaryPoolSize: z.number().int().min(1).max(16).optional()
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
export function installNativeBrowserWorker(scope: WorkerScope): void {
  let dispatcher: NativeWasmDispatcher | undefined;
  let pool: BinaryFrameBufferPool | undefined;
  let lastGeneration = -1;
  let initializing = false;
  let failed = false;
  let releaseAssets: () => void = () => {};
  let observeMetrics: (dispatchMs: number) => NativeBrowserMetrics = () => { throw new Error("Native module is not ready"); };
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
          const imported: unknown = await import(/* @vite-ignore */ input.moduleUrl);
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
          scope.postMessage({ type: "ready", supportsBinary: dispatcher.supportsBinary(), metrics: observeMetrics(0) }); return;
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
        if (value.type !== "request" || !("request" in value) || !dispatcher) { throw new Error("Native worker is not ready"); }
        const request = nativeRuntimeRequest.parse(value.request);
        const started = performance.now();
        const response = nativeWasmResponse(dispatcher.dispatch(request), request.requestId);
        scope.postMessage({ type: "response", response, metrics: observeMetrics(performance.now() - started) });
      } catch (error) {
        failed = true; dispatcher?.close();
        scope.postMessage({ type: "fatal", message: error instanceof Error ? error.message : String(error) });
      }
    })();
  });
}

// This entry point is bundled only as a dedicated module worker.
if (typeof globalThis.addEventListener === "function" && typeof globalThis.postMessage === "function") {
  installNativeBrowserWorker(globalThis as unknown as WorkerScope);
}
