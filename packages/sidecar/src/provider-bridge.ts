/**
 * WebSocket binary MsgPack provider bridge for the native graph runner (`/ws`).
 *
 * Exposes the sidecar's resolved providers (daemon secrets, environment,
 * browser-extension providers such as ChatGPT, and local providers) over the
 * authenticated loopback `/ws` connection so native workflows can execute LLM,
 * media, audio, and Agent nodes without a full NodeTool server.
 *
 * Supports zero-copy local file (`{ __file__: string }`) and daemon asset
 * (`{ __asset__: string }`) pass-through on request arguments, and spills large
 * binary replies/chunks (`>= 1 MiB`) into a validated `scratchDir` as
 * `{ __file__: string }` references.
 */
import { randomUUID } from "node:crypto";
import { readFile, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

import { ProcessingContext } from "@nodetool-ai/runtime/context";
import { runNativeWebSearch } from "@nodetool-ai/runtime/generation";
import { safeFetch } from "@nodetool-ai/runtime/safe-url";
import type {
  BaseProvider,
  ProcessingContextModelInterfaces,
  ProviderWebSocket
} from "@nodetool-ai/runtime";

import { assetIdOf } from "./store.js";

const MAX_OPEN_STREAMS = 128;

const FILE_REF_TAG = "__file__";
const ASSET_REF_TAG = "__asset__";

/** Binary outputs at or above this size (1 MiB) spill to `scratchDir` as `{ __file__ }` refs. */
export const FILE_REF_THRESHOLD_BYTES = 1_048_576;

export interface ProviderBridgeContext {
  store: ProcessingContextModelInterfaces;
  userId: string;
  secret(key: string): Promise<string | null>;
  resolveProvider(providerId: string, userId: string): Promise<BaseProvider>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function toPlainUint8Array(bytes: Uint8Array): Uint8Array {
  return bytes.constructor === Uint8Array
    ? bytes
    : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function validateAbsoluteFilePath(rawPath: string): string {
  if (!rawPath || rawPath.includes("\0")) {
    throw new Error("Invalid __file__ reference: path must be a non-empty string without NUL bytes");
  }
  if (!isAbsolute(rawPath)) {
    throw new Error(`Invalid __file__ reference '${rawPath}': path must be absolute`);
  }
  if (rawPath.split(/[\\/]/).includes("..")) {
    throw new Error(`Invalid __file__ reference '${rawPath}': path traversal ('..') is not allowed`);
  }
  return rawPath;
}

async function resolveAssetRefBytes(rawAssetId: string, ctx: ProviderBridgeContext): Promise<Uint8Array> {
  const trimmed = rawAssetId.trim();
  if (!trimmed) {
    throw new Error("Invalid __asset__ reference: asset ID must be non-empty");
  }
  const id = assetIdOf(trimmed);
  if (typeof ctx.store.readAssetBytes === "function") {
    const entry = await ctx.store.readAssetBytes({ userId: ctx.userId, id });
    if (!entry?.bytes) {
      throw new Error(`Asset '${trimmed}' could not be read`);
    }
    return toPlainUint8Array(entry.bytes);
  }
  const storeWithResolver = ctx.store as ProcessingContextModelInterfaces & {
    resolveAssetBytes?: (assetId: string) => Promise<{ bytes?: Uint8Array } | Uint8Array | null>;
  };
  if (typeof storeWithResolver.resolveAssetBytes === "function") {
    const resolved = await storeWithResolver.resolveAssetBytes(id);
    const bytes = resolved instanceof Uint8Array ? resolved : resolved?.bytes;
    if (!bytes) {
      throw new Error(`Asset '${trimmed}' could not be resolved`);
    }
    return toPlainUint8Array(bytes);
  }
  throw new Error(`Cannot resolve __asset__ '${trimmed}': store does not support readAssetBytes`);
}

/**
 * Recursively hydrates wire-level `{ __file__: string }` and `{ __asset__: string }`
 * references inside incoming `provider_call` / `provider_open` arguments into
 * `Uint8Array` instances so provider implementations receive bytes transparently.
 */
export async function hydrateWireArgs(value: unknown, ctx: ProviderBridgeContext): Promise<unknown> {
  if (Array.isArray(value)) {
    return Promise.all(value.map((item) => hydrateWireArgs(item, ctx)));
  }
  if (!isPlainObject(value)) {
    return value;
  }
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === FILE_REF_TAG) {
    const rawPath = value[FILE_REF_TAG];
    if (typeof rawPath !== "string") {
      throw new Error("Invalid __file__ reference: path must be a string");
    }
    const validPath = validateAbsoluteFilePath(rawPath);
    const bytes = await readFile(validPath);
    return toPlainUint8Array(bytes);
  }
  if (keys.length === 1 && keys[0] === ASSET_REF_TAG) {
    const rawAsset = value[ASSET_REF_TAG];
    if (typeof rawAsset !== "string") {
      throw new Error("Invalid __asset__ reference: asset ID must be a string");
    }
    return resolveAssetRefBytes(rawAsset, ctx);
  }
  const entries = await Promise.all(
    Object.entries(value).map(async ([key, entry]) => [key, await hydrateWireArgs(entry, ctx)] as const)
  );
  return Object.fromEntries(entries);
}

async function validateScratchDir(scratchDir: string | undefined): Promise<string | null> {
  if (!scratchDir || scratchDir.includes("\0")) return null;
  if (!isAbsolute(scratchDir)) return null;
  if (scratchDir.split(/[\\/]/).includes("..")) return null;
  try {
    const info = await stat(scratchDir);
    return info.isDirectory() ? scratchDir : null;
  } catch {
    return null;
  }
}

/**
 * Recursively spills `Uint8Array` / `Buffer` values of at least 1 MiB into
 * unique `0600` files inside a validated `scratchDir`, replacing each with
 * `{ __file__: filePath }`. Smaller blobs stay raw `Uint8Array` (MsgPack `bin`).
 */
export async function dehydrateWireValue(value: unknown, scratchDir?: string): Promise<unknown> {
  if (!scratchDir) return value;

  let validDirPromise: Promise<string | null> | null = null;
  const getValidDir = (): Promise<string | null> => {
    validDirPromise ??= validateScratchDir(scratchDir);
    return validDirPromise;
  };

  const walk = async (current: unknown): Promise<unknown> => {
    if (current instanceof Uint8Array) {
      if (current.byteLength >= FILE_REF_THRESHOLD_BYTES) {
        const dir = await getValidDir();
        if (dir !== null) {
          const filePath = join(dir, `bridge-${randomUUID()}.bin`);
          await writeFile(filePath, current, { mode: 0o600, flag: "wx" });
          return { [FILE_REF_TAG]: filePath };
        }
      }
      return current;
    }
    if (Array.isArray(current)) {
      let changed = false;
      const mapped = await Promise.all(
        current.map(async (item) => {
          const next = await walk(item);
          if (next !== item) changed = true;
          return next;
        })
      );
      return changed ? mapped : current;
    }
    if (!isPlainObject(current)) {
      return current;
    }
    let changed = false;
    const entries = await Promise.all(
      Object.entries(current).map(async ([key, entry]) => {
        const next = await walk(entry);
        if (next !== entry) changed = true;
        return [key, next] as const;
      })
    );
    return changed ? Object.fromEntries(entries) : current;
  };

  return walk(value);
}

async function serializeHostResponse(response: Response): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  const body = new Uint8Array(await response.arrayBuffer());
  return {
    status: response.status,
    statusText: response.statusText,
    headers,
    body
  };
}

function stripTransientFields(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (key === "signal" || key === "onProgress" || key === "scratchDir") continue;
    out[key] = value;
  }
  return out;
}

function extractScratchDir(frame: Record<string, unknown>, rawFrameArgs: Record<string, unknown>): string | undefined {
  if (typeof frame.scratchDir === "string" && frame.scratchDir.length > 0) {
    return frame.scratchDir;
  }
  if (typeof rawFrameArgs.scratchDir === "string" && rawFrameArgs.scratchDir.length > 0) {
    return rawFrameArgs.scratchDir;
  }
  return undefined;
}

function openProviderStream(
  resolved: BaseProvider,
  streamKind: unknown,
  rawArgs: Record<string, unknown>,
  signal: AbortSignal
): AsyncIterable<unknown> {
  if (streamKind === "text_to_speech") {
    return resolved.textToSpeech({
      ...rawArgs,
      signal
    } as Parameters<BaseProvider["textToSpeech"]>[0]);
  }
  return resolved.generateMessages({
    ...rawArgs,
    signal
  } as Parameters<BaseProvider["generateMessages"]>[0]);
}

async function executeProviderCall(
  providerId: string,
  method: string,
  rawArgs: Record<string, unknown>,
  context: ProviderBridgeContext,
  signal: AbortSignal
): Promise<unknown> {
  const resolved = await context.resolveProvider(providerId, context.userId);
  switch (method) {
    case "generateMessage":
      return resolved.generateMessage({
        ...rawArgs,
        signal
      } as Parameters<BaseProvider["generateMessage"]>[0]);
    case "generateText": {
      const providerWithText = resolved as BaseProvider & {
        generateText?: (args: Record<string, unknown>) => Promise<unknown>;
      };
      if (typeof providerWithText.generateText !== "function") {
        throw new Error(`Provider '${providerId}' does not support generateText`);
      }
      return providerWithText.generateText({ ...rawArgs, signal });
    }
    case "generateObject": {
      const providerWithObject = resolved as BaseProvider & {
        generateObject?: (args: Record<string, unknown>) => Promise<unknown>;
      };
      if (typeof providerWithObject.generateObject !== "function") {
        throw new Error(`Provider '${providerId}' does not support generateObject`);
      }
      return providerWithObject.generateObject({ ...rawArgs, signal });
    }
    case "webSearch": {
      const providerWithSearch = resolved as BaseProvider & {
        webSearch?: (args: Record<string, unknown>) => Promise<unknown>;
      };
      if (typeof providerWithSearch.webSearch !== "function") {
        throw new Error(`Provider '${providerId}' does not support webSearch`);
      }
      return providerWithSearch.webSearch({ ...rawArgs, signal });
    }
    case "nativeWebSearch":
      return runNativeWebSearch(resolved, {
        model: typeof rawArgs.model === "string" ? rawArgs.model : "",
        query: typeof rawArgs.query === "string" ? rawArgs.query : "",
        systemPrompt: typeof rawArgs.systemPrompt === "string" ? rawArgs.systemPrompt : undefined,
        signal
      });
    case "supportsStreamingTTS":
      return resolved.supportsStreamingTextToSpeech();
    case "getAvailableImageModels":
      return resolved.getAvailableImageModels();
    case "textToSpeechEncoded":
      return resolved.textToSpeechEncoded({
        ...rawArgs,
        signal
      } as Parameters<BaseProvider["textToSpeechEncoded"]>[0]);
    case "textToMusic":
      return resolved.textToMusic({
        ...rawArgs,
        signal
      } as Parameters<BaseProvider["textToMusic"]>[0]);
    case "audioToAudio": {
      const audio = rawArgs.audio;
      if (!(audio instanceof Uint8Array)) {
        throw new Error("audioToAudio requires Uint8Array audio bytes");
      }
      const options = isRecord(rawArgs.options) ? stripTransientFields(rawArgs.options) : {};
      return resolved.audioToAudio(audio, {
        ...options,
        signal
      } as Parameters<BaseProvider["audioToAudio"]>[1]);
    }
    case "postApi": {
      const providerWithApi = resolved as BaseProvider & {
        postApi?: (endpoint: string, payload: unknown, signal?: AbortSignal) => Promise<Response>;
      };
      if (typeof providerWithApi.postApi !== "function") {
        throw new Error(`Provider '${providerId}' does not support postApi`);
      }
      const endpoint = typeof rawArgs.endpoint === "string" ? rawArgs.endpoint : "";
      return serializeHostResponse(await providerWithApi.postApi(endpoint, rawArgs.payload, signal));
    }
    case "downloadMedia": {
      const url = typeof rawArgs.url === "string" ? rawArgs.url : "";
      if (!url) throw new Error("downloadMedia requires url");
      const providerWithDownload = resolved as BaseProvider & {
        downloadMedia?: (target: string, abort?: AbortSignal) => Promise<Uint8Array>;
        mediaHeaders?: (target: string) => Promise<Record<string, string> | undefined>;
      };
      if (typeof providerWithDownload.downloadMedia === "function") {
        return providerWithDownload.downloadMedia(url, signal);
      }
      const headers =
        typeof providerWithDownload.mediaHeaders === "function"
          ? await providerWithDownload.mediaHeaders(url)
          : undefined;
      const dlRes = await safeFetch(url, { headers, signal });
      if (!dlRes.ok) {
        throw new Error(`Media download failed (${dlRes.status}) for provider '${providerId}'`);
      }
      return new Uint8Array(await dlRes.arrayBuffer());
    }
    case "postModel": {
      const providerWithPost = resolved as BaseProvider & {
        postModel?: (model: unknown, method: unknown, body: unknown, signal?: AbortSignal) => Promise<Response>;
      };
      if (typeof providerWithPost.postModel !== "function") {
        throw new Error(`Provider '${providerId}' does not support postModel`);
      }
      return serializeHostResponse(
        await providerWithPost.postModel(rawArgs.model, rawArgs.method, rawArgs.body, signal)
      );
    }
    case "getVideoOperation": {
      const providerWithVideo = resolved as BaseProvider & {
        getVideoOperation?: (model: unknown, operationName: unknown, signal?: AbortSignal) => Promise<Response>;
      };
      if (typeof providerWithVideo.getVideoOperation !== "function") {
        throw new Error(`Provider '${providerId}' does not support getVideoOperation`);
      }
      return serializeHostResponse(
        await providerWithVideo.getVideoOperation(rawArgs.model, rawArgs.operationName, signal)
      );
    }
    case "mediaHeaders": {
      const providerWithHeaders = resolved as BaseProvider & {
        mediaHeaders?: (uri: unknown) => Promise<unknown> | unknown;
      };
      return typeof providerWithHeaders.mediaHeaders === "function"
        ? await providerWithHeaders.mediaHeaders(rawArgs.uri)
        : {};
    }
    case "metadata":
      return {
        supportsNativeWebSearch: Boolean(
          (resolved as BaseProvider & { supportsNativeWebSearch?: boolean }).supportsNativeWebSearch
        )
      };
    case "runGeneration": {
      const processing = new ProcessingContext({
        jobId: randomUUID(),
        userId: context.userId,
        secretResolver: (key) => context.secret(key),
        assetBytesResolver: async (reference) => {
          const entry = await context.store.readAssetBytes?.({
            userId: context.userId,
            id: assetIdOf(reference)
          });
          return entry?.bytes ?? null;
        }
      });
      processing.setModelInterfaces(context.store);
      processing.setProviderResolver((id) => context.resolveProvider(id, context.userId));
      const generationArgs: Parameters<ProcessingContext["runGeneration"]>[0] = {
        ...rawArgs,
        provider: providerId,
        signal
      } as Parameters<ProcessingContext["runGeneration"]>[0];
      const generated = await processing.runGeneration(generationArgs);
      return generated.output;
    }
    case "callEndpoint": {
      const providerWithEndpoint = resolved as BaseProvider & {
        callEndpoint?: (args: Record<string, unknown>) => Promise<unknown>;
      };
      if (typeof providerWithEndpoint.callEndpoint !== "function") {
        throw new Error(`Provider '${providerId}' does not support callEndpoint`);
      }
      return providerWithEndpoint.callEndpoint({ ...stripTransientFields(rawArgs), signal });
    }
    case "uploadMedia": {
      const providerWithUpload = resolved as BaseProvider & {
        uploadMedia?: (args: Record<string, unknown>) => Promise<unknown>;
      };
      if (typeof providerWithUpload.uploadMedia !== "function") {
        throw new Error(`Provider '${providerId}' does not support uploadMedia`);
      }
      return providerWithUpload.uploadMedia({ ...stripTransientFields(rawArgs), signal });
    }
    case "fetchBillingCost": {
      const providerWithBilling = resolved as BaseProvider & {
        fetchBillingCost?: (requestId: string) => Promise<unknown>;
      };
      if (typeof providerWithBilling.fetchBillingCost !== "function") {
        throw new Error(`Provider '${providerId}' does not support fetchBillingCost`);
      }
      const requestId = typeof rawArgs.requestId === "string" ? rawArgs.requestId : "";
      return providerWithBilling.fetchBillingCost(requestId);
    }
    case "runNodeGeneration": {
      const providerWithWan = resolved as BaseProvider & {
        runNodeGeneration?: (args: Record<string, unknown>) => Promise<unknown>;
      };
      if (typeof providerWithWan.runNodeGeneration !== "function") {
        throw new Error(`Provider '${providerId}' does not support runNodeGeneration`);
      }
      return providerWithWan.runNodeGeneration({ ...stripTransientFields(rawArgs), signal });
    }
    case "searchModels": {
      const providerWithSearchModels = resolved as BaseProvider & {
        searchModels?: (args: Record<string, unknown>) => Promise<unknown>;
      };
      if (typeof providerWithSearchModels.searchModels !== "function") {
        throw new Error(`Provider '${providerId}' does not support searchModels`);
      }
      return providerWithSearchModels.searchModels({ ...stripTransientFields(rawArgs), signal });
    }
    case "generateImage": {
      const providerWithImage = resolved as BaseProvider & {
        generateImage?: (args: Record<string, unknown>) => Promise<unknown>;
      };
      if (typeof providerWithImage.generateImage !== "function") {
        throw new Error(`Provider '${providerId}' does not support generateImage`);
      }
      return providerWithImage.generateImage({ ...stripTransientFields(rawArgs), signal });
    }
    case "runComfyWorkflow":
    case "runComfyOnCloud":
    case "runComfyOnWorker":
    case "runComfyGraph": {
      const providerWithComfy = resolved as BaseProvider & Record<string, unknown>;
      const fn = providerWithComfy[method];
      if (typeof fn !== "function") {
        throw new Error(`Provider '${providerId}' does not support ${method}`);
      }
      return (fn as (args: Record<string, unknown>) => Promise<unknown>).call(resolved, {
        ...stripTransientFields(rawArgs),
        signal
      });
    }
    case "screenshot": {
      const providerWithShot = resolved as BaseProvider & {
        screenshot?: (args: Record<string, unknown>) => Promise<unknown>;
      };
      if (typeof providerWithShot.screenshot !== "function") {
        throw new Error(`Provider '${providerId}' does not support screenshot`);
      }
      return providerWithShot.screenshot({ ...stripTransientFields(rawArgs), signal });
    }
    case "renderModel3D": {
      const providerWith3D = resolved as BaseProvider & {
        renderModel3D?: (args: Record<string, unknown>) => Promise<unknown>;
      };
      if (typeof providerWith3D.renderModel3D !== "function") {
        throw new Error(`Provider '${providerId}' does not support renderModel3D`);
      }
      return providerWith3D.renderModel3D({ ...stripTransientFields(rawArgs), signal });
    }
    default:
      throw new Error(`Unsupported provider method '${method}'`);
  }
}

/**
 * Per-WebSocket binary MsgPack provider bridge (`/ws` commands `provider_*`).
 *
 * Streams push chunks directly over `/ws` (`provider_chunk`, `provider_end`,
 * `provider_error`) and non-streaming calls reply asynchronously with raw
 * binary buffers (`Uint8Array` / `Buffer`) or zero-copy `{ __file__ }` refs.
 */
export class ProviderWsBridge {
  private readonly streams = new Map<string, AbortController>();
  private readonly sockets = new Map<string, ProviderWebSocket>();
  private readonly calls = new Map<string, AbortController>();
  private readonly active = new Set<Promise<void>>();
  private closed = false;

  constructor(
    private readonly context: ProviderBridgeContext,
    private readonly send: (message: Record<string, unknown>) => Promise<void>,
    private readonly logError: (message: string, error: unknown) => void
  ) {}

  static handles(command: string): boolean {
    return (
      command === "provider_open" ||
      command === "provider_close" ||
      command === "provider_call" ||
      command === "provider_cancel"
    );
  }

  handle(frame: Record<string, unknown>): void {
    if (this.closed) return;
    const command = frame.command;
    if (command === "provider_close") {
      const cursor = typeof frame.cursor === "string" ? frame.cursor : "";
      const controller = this.streams.get(cursor);
      if (controller) {
        this.streams.delete(cursor);
        controller.abort();
      }
      const socket = this.sockets.get(cursor);
      if (socket) {
        this.sockets.delete(cursor);
        try {
          socket.close();
        } catch {
          // Ignore errors when closing an already-closed upstream socket.
        }
      }
      if (typeof frame.id === "string" && frame.id) {
        void this.safeSend({ type: "provider_reply", id: frame.id, ok: true, value: null });
      }
      return;
    }
    if (command === "provider_cancel") {
      const id = typeof frame.id === "string" ? frame.id : "";
      const controller = this.calls.get(id);
      if (controller) {
        this.calls.delete(id);
        controller.abort();
      }
      return;
    }
    if (command === "provider_open") {
      this.track(this.runOpen(frame));
      return;
    }
    if (command === "provider_call") {
      this.track(this.runCall(frame));
    }
  }

  async closeAll(): Promise<void> {
    this.closed = true;
    for (const controller of this.streams.values()) controller.abort();
    this.streams.clear();
    for (const socket of this.sockets.values()) {
      try {
        socket.close();
      } catch {
        // Ignore teardown close errors.
      }
    }
    this.sockets.clear();
    for (const controller of this.calls.values()) controller.abort();
    this.calls.clear();
    await Promise.allSettled([...this.active]);
  }

  private track(work: Promise<void>): void {
    this.active.add(work);
    void work.finally(() => {
      this.active.delete(work);
    });
  }

  private async safeSend(message: Record<string, unknown>): Promise<void> {
    if (this.closed) return;
    try {
      await this.send(message);
    } catch (error) {
      if (!this.closed) this.logError("Provider WS send failed", error);
    }
  }

  private async runOpen(frame: Record<string, unknown>): Promise<void> {
    const id = typeof frame.id === "string" ? frame.id : "";
    const providerId = typeof frame.provider === "string" ? frame.provider.trim() : "";
    if (!id || !providerId) {
      if (id) await this.safeSend({ type: "provider_reply", id, ok: false, error: "id and provider are required" });
      return;
    }
    if (this.streams.size + this.sockets.size >= MAX_OPEN_STREAMS) {
      await this.safeSend({ type: "provider_reply", id, ok: false, error: "Too many open provider streams" });
      return;
    }
    const rawFrameArgs = isRecord(frame.args) ? frame.args : {};
    const scratchDir = extractScratchDir(frame, rawFrameArgs);
    const strippedArgs = stripTransientFields(rawFrameArgs);
    if (frame.stream === "websocket") {
      await this.runOpenWebSocket(id, providerId, strippedArgs, scratchDir);
      return;
    }
    const controller = new AbortController();
    const cursor = randomUUID();
    this.streams.set(cursor, controller);
    let replied = false;
    try {
      const hydratedArgs = (await hydrateWireArgs(strippedArgs, this.context)) as Record<string, unknown>;
      const resolved = await this.context.resolveProvider(providerId, this.context.userId);
      const iterable = openProviderStream(resolved, frame.stream, hydratedArgs, controller.signal);
      replied = true;
      await this.safeSend({ type: "provider_reply", id, ok: true, value: cursor });
      for await (const item of iterable) {
        if (controller.signal.aborted || this.closed) break;
        const wireValue = await dehydrateWireValue(item, scratchDir);
        await this.safeSend({ type: "provider_chunk", cursor, value: wireValue });
      }
      if (!controller.signal.aborted && !this.closed) {
        await this.safeSend({ type: "provider_end", cursor });
      }
    } catch (error) {
      if (!controller.signal.aborted && !this.closed) {
        this.logError(`Provider WS stream '${providerId}' failed`, error);
        if (replied) {
          await this.safeSend({ type: "provider_error", cursor, error: messageOf(error) });
        } else {
          await this.safeSend({ type: "provider_reply", id, ok: false, error: messageOf(error) });
        }
      }
    } finally {
      this.streams.delete(cursor);
    }
  }

  private async runOpenWebSocket(
    id: string,
    providerId: string,
    strippedArgs: Record<string, unknown>,
    scratchDir?: string
  ): Promise<void> {
    const controller = new AbortController();
    const cursor = randomUUID();
    this.streams.set(cursor, controller);
    let socket: ProviderWebSocket | null = null;
    let replied = false;
    let releaseOutbound: () => void = () => undefined;
    let onAbort: (() => void) | null = null;
    const closeSocket = (target: ProviderWebSocket | null): void => {
      if (!target) return;
      try {
        target.close();
      } catch {
        // Ignore close errors during abort or teardown.
      }
    };
    try {
      const hydratedArgs = (await hydrateWireArgs(strippedArgs, this.context)) as Record<string, unknown>;
      const resolved = (await this.context.resolveProvider(providerId, this.context.userId)) as BaseProvider & {
        openWebSocket?: (args: Record<string, unknown>) => Promise<ProviderWebSocket>;
      };
      if (typeof resolved.openWebSocket !== "function") {
        throw new Error(`Provider '${providerId}' does not support WebSocket sessions`);
      }
      if (controller.signal.aborted || this.closed) {
        return;
      }
      socket = await resolved.openWebSocket(hydratedArgs);

      let opening = socket.readyState === 0;
      let ended = false;
      let frameFailed = false;

      let resolveOpen!: () => void;
      let rejectOpen!: (error: Error) => void;
      const openPromise = new Promise<void>((resolve, reject) => {
        resolveOpen = resolve;
        rejectOpen = reject;
      });
      // Prevent an unhandled rejection if abort or error settles openPromise before it is awaited.
      openPromise.catch(() => undefined);

      let resolveDone!: () => void;
      const donePromise = new Promise<void>((resolve) => {
        resolveDone = resolve;
      });

      const outboundGate = new Promise<void>((resolve) => {
        releaseOutbound = resolve;
      });

      const finish = (): void => {
        if (ended) return;
        ended = true;
        resolveDone();
      };

      // Forward upstream messages sequentially until close or error, gated until
      // provider_reply has been sent so early frames arrive in order.
      let outbound: Promise<void> = outboundGate;
      const enqueue = (build: () => Promise<Record<string, unknown>>): void => {
        outbound = outbound.then(async () => {
          if (!replied || frameFailed || controller.signal.aborted || this.closed) return;
          try {
            const message = await build();
            await this.safeSend(message);
          } catch (error) {
            frameFailed = true;
            if (!controller.signal.aborted && !this.closed) {
              this.logError(`Provider WS socket '${providerId}' frame failed`, error);
              await this.safeSend({ type: "provider_error", cursor, error: messageOf(error) });
            }
            finish();
            closeSocket(socket);
          }
        });
      };

      // Attach listeners before any close() so cancelling while CONNECTING never
      // emits an unhandled 'error', and early frames/closes right after open are captured.
      socket.on("open", () => {
        if (!opening) return;
        opening = false;
        resolveOpen();
      });
      socket.on("message", (data, isBinary) => {
        if (ended || controller.signal.aborted || this.closed) return;
        let value: string | Uint8Array;
        if (typeof data === "string") {
          value = data;
        } else if (isBinary) {
          value = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        } else {
          value = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8");
        }
        enqueue(async () => ({
          type: "provider_chunk",
          cursor,
          value: await dehydrateWireValue(value, scratchDir)
        }));
      });
      socket.on("error", (err: Error) => {
        if (opening) {
          opening = false;
          ended = true;
          rejectOpen(err);
          resolveDone();
          return;
        }
        if (ended) return;
        ended = true;
        if (!controller.signal.aborted && !this.closed) {
          enqueue(async () => ({ type: "provider_error", cursor, error: messageOf(err) }));
        }
        resolveDone();
      });
      socket.on("close", () => {
        if (opening) {
          opening = false;
          ended = true;
          rejectOpen(new Error("Upstream WebSocket closed before opening"));
          resolveDone();
          return;
        }
        if (ended) return;
        ended = true;
        if (!controller.signal.aborted && !this.closed) {
          enqueue(async () => ({ type: "provider_end", cursor }));
        }
        resolveDone();
      });

      this.sockets.set(cursor, socket);
      if (controller.signal.aborted || this.closed) {
        closeSocket(socket);
        return;
      }

      onAbort = (): void => {
        if (opening) {
          opening = false;
          ended = true;
          rejectOpen(new Error("WebSocket open cancelled"));
          resolveDone();
        } else {
          finish();
        }
        closeSocket(socket);
      };
      controller.signal.addEventListener("abort", onAbort, { once: true });

      // Wait until the upstream socket opens (or fails before opening).
      if (socket.readyState === 0) {
        await openPromise;
      } else if (socket.readyState !== 1) {
        throw new Error("Upstream WebSocket closed before opening");
      }

      if (controller.signal.aborted || this.closed) {
        return;
      }

      replied = true;
      await this.safeSend({ type: "provider_reply", id, ok: true, value: cursor });
      releaseOutbound();

      await donePromise;
      await outbound;
    } catch (error) {
      if (!controller.signal.aborted && !this.closed) {
        this.logError(`Provider WS socket '${providerId}' failed`, error);
        if (replied) {
          await this.safeSend({ type: "provider_error", cursor, error: messageOf(error) });
        } else {
          await this.safeSend({ type: "provider_reply", id, ok: false, error: messageOf(error) });
        }
      }
    } finally {
      if (onAbort) {
        controller.signal.removeEventListener("abort", onAbort);
      }
      releaseOutbound();
      this.streams.delete(cursor);
      const activeSocket = this.sockets.get(cursor);
      this.sockets.delete(cursor);
      closeSocket(activeSocket ?? socket);
    }
  }

  private async runCall(frame: Record<string, unknown>): Promise<void> {
    const id = typeof frame.id === "string" ? frame.id : "";
    const providerId = typeof frame.provider === "string" ? frame.provider.trim() : "";
    const method = typeof frame.method === "string" ? frame.method.trim() : "";
    if (!id || !providerId || !method) {
      if (id) {
        await this.safeSend({ type: "provider_reply", id, ok: false, error: "id, provider, and method are required" });
      }
      return;
    }
    const rawFrameArgs = isRecord(frame.args) ? frame.args : {};
    const scratchDir = extractScratchDir(frame, rawFrameArgs);
    const strippedArgs = stripTransientFields(rawFrameArgs);
    if (method === "wsSend") {
      try {
        const hydratedArgs = (await hydrateWireArgs(strippedArgs, this.context)) as Record<string, unknown>;
        const cursor = typeof hydratedArgs.cursor === "string" ? hydratedArgs.cursor : "";
        const socket = this.sockets.get(cursor);
        if (!socket || socket.readyState !== 1) {
          await this.safeSend({
            type: "provider_reply",
            id,
            ok: false,
            error: "Provider WebSocket is not open"
          });
          return;
        }
        const data = hydratedArgs.data;
        if (typeof data !== "string" && !(data instanceof Uint8Array)) {
          await this.safeSend({
            type: "provider_reply",
            id,
            ok: false,
            error: "wsSend requires string or Uint8Array data"
          });
          return;
        }
        socket.send(data);
        await this.safeSend({ type: "provider_reply", id, ok: true, value: null });
      } catch (error) {
        await this.safeSend({ type: "provider_reply", id, ok: false, error: messageOf(error) });
      }
      return;
    }
    const controller = new AbortController();
    this.calls.set(id, controller);
    try {
      const hydratedArgs = (await hydrateWireArgs(strippedArgs, this.context)) as Record<string, unknown>;
      const result = await executeProviderCall(providerId, method, hydratedArgs, this.context, controller.signal);
      if (!controller.signal.aborted && !this.closed) {
        const wireValue = result === undefined ? null : await dehydrateWireValue(result, scratchDir);
        await this.safeSend({
          type: "provider_reply",
          id,
          ok: true,
          value: wireValue
        });
      }
    } catch (error) {
      if (!controller.signal.aborted && !this.closed) {
        this.logError(`Provider WS call '${providerId}:${method}' failed`, error);
        await this.safeSend({ type: "provider_reply", id, ok: false, error: messageOf(error) });
      }
    } finally {
      this.calls.delete(id);
    }
  }
}
