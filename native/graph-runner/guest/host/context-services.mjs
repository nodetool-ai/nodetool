import { readFile, writeFile, unlink } from "node:fs/promises";
import { hostResponse, installFetch } from "./fetch.mjs";
import { installCryptoGlobals } from "./crypto.mjs";
// Only explicitly supplied callbacks are reachable. There is no provider registry,
// database singleton, process environment or credential fallback in this module.
import { PERMISSION_GATE_CONTEXT_KEY } from "guest-real:@nodetool-ai/runtime/permission-gate.js";
import { BaseProvider } from "guest-real:@nodetool-ai/runtime/providers/base-provider.js";
import { fromJson, fromReply, toBinaryWire, toJson } from "../values.mjs";
import { hasProviderJobs, runProviderJob } from "./provider-jobs.mjs";
// The logic of these members is shared with ProcessingContext. The guest
// supplies the hosts (runtime/src/node-context/context-host.ts): the context
// itself for media and providers, generationHost() for the envelope.
import { resolveMessageMediaUris } from "guest-real:@nodetool-ai/runtime/node-context/message-media.js";
import { providerSupportsStreamingTTS } from "guest-real:@nodetool-ai/runtime/node-context/provider-dispatch.js";
import {
  audioToAudio,
  runGeneration,
  runGenerationWith,
  streamGeneration,
  textToMusic,
  textToSpeechEncoded
} from "guest-real:@nodetool-ai/runtime/node-context/generation.js";

// The reason the run's signal aborts with, and the default of
// ContextAbortController.abort(): an AbortError, as AbortController's own
// default reason is.
export function abortError(message = "Run cancelled") {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

const FILE_REF_THRESHOLD_BYTES = 1_048_576;
const FILE_REF_TAG = "__file__";

function isPlainObject(value) {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    ArrayBuffer.isView(value) ||
    value instanceof ArrayBuffer
  ) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isFileRef(value) {
  if (!isPlainObject(value)) return false;
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0] === FILE_REF_TAG && typeof value[FILE_REF_TAG] === "string";
}

function resolveScratchDir(context) {
  const dir =
    context?.workspace?.localDir ??
    context?.workspaceDir ??
    globalThis.__host?.files?.cwd?.() ??
    null;
  if (typeof dir !== "string" || dir.length === 0 || dir === "/") return null;
  if (!dir.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(dir)) return null;
  return dir;
}

function bridgeFileUuid() {
  const hostUuid = globalThis.__host?.context?.randomUUID;
  if (typeof hostUuid === "function") return hostUuid();
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
}

function hasLargeBytes(value) {
  if (value instanceof Uint8Array) return value.byteLength >= FILE_REF_THRESHOLD_BYTES;
  if (Array.isArray(value)) return value.some(hasLargeBytes);
  if (isPlainObject(value)) return Object.values(value).some(hasLargeBytes);
  return false;
}

function hasFileRef(value) {
  if (isFileRef(value)) return true;
  if (Array.isArray(value)) return value.some(hasFileRef);
  if (isPlainObject(value)) return Object.values(value).some(hasFileRef);
  return false;
}

function stripTrailingSlashes(dir) {
  let end = dir.length;
  while (end > 0 && (dir[end - 1] === "/" || dir[end - 1] === "\\")) {
    end -= 1;
  }
  return dir.slice(0, end);
}

async function dehydrateLargeBytes(value, scratchDir, spilledFiles) {
  if (value instanceof Uint8Array) {
    if (value.byteLength >= FILE_REF_THRESHOLD_BYTES) {
      const base = stripTrailingSlashes(scratchDir);
      const filePath = `${base}/bridge-${bridgeFileUuid()}.bin`;
      try {
        await writeFile(filePath, value);
        spilledFiles.push(filePath);
        return { [FILE_REF_TAG]: filePath };
      } catch {
        // Fall back to inline binary wire transport when scratchDir is not writable.
        return value;
      }
    }
    return value;
  }
  if (Array.isArray(value)) {
    let changed = false;
    const out = await Promise.all(
      value.map(async (item) => {
        const next = await dehydrateLargeBytes(item, scratchDir, spilledFiles);
        if (next !== item) changed = true;
        return next;
      })
    );
    return changed ? out : value;
  }
  if (isPlainObject(value)) {
    let changed = false;
    const entries = await Promise.all(
      Object.entries(value).map(async ([k, v]) => {
        const next = await dehydrateLargeBytes(v, scratchDir, spilledFiles);
        if (next !== v) changed = true;
        return [k, next];
      })
    );
    return changed ? Object.fromEntries(entries) : value;
  }
  return value;
}

async function hydrateFileRefs(value, scratchDir) {
  if (isFileRef(value)) {
    const filePath = value[FILE_REF_TAG];
    const raw = await readFile(filePath);
    const bytes = raw.constructor === Uint8Array
      ? raw
      : new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    if (scratchDir) {
      const prefix = `${stripTrailingSlashes(scratchDir)}/bridge-`;
      if (filePath.startsWith(prefix) && filePath.endsWith(".bin")) {
        try { await unlink(filePath); } catch {}
      }
    }
    return bytes;
  }
  if (Array.isArray(value)) {
    let changed = false;
    const out = await Promise.all(
      value.map(async (item) => {
        const next = await hydrateFileRefs(item, scratchDir);
        if (next !== item) changed = true;
        return next;
      })
    );
    return changed ? out : value;
  }
  if (isPlainObject(value)) {
    let changed = false;
    const entries = await Promise.all(
      Object.entries(value).map(async ([k, v]) => {
        const next = await hydrateFileRefs(v, scratchDir);
        if (next !== v) changed = true;
        return [k, next];
      })
    );
    return changed ? Object.fromEntries(entries) : value;
  }
  return value;
}

export function contextCall(context, name, args) {
  context.signal.throwIfAborted();
  const host = globalThis.__host?.context;
  if (!host?.has(name))
    throw new Error(`ProcessingContext service '${name}' is not granted`);
  // An embedder grants each operation for one transport. An asynchronous
  // grant runs off the runner thread and settles as a macrotask. A
  // cancellation the host reports (an AbortError) becomes the run signal's
  // reason. Any other error stays what it is, even when the run was
  // cancelled after it was delivered.
  const asAbort = (error) => {
    if (error?.name === "AbortError") context.signal.throwIfAborted();
    throw error;
  };
  const isBinary = Boolean(host.isBinary?.(name));
  const scratchDir = isBinary ? resolveScratchDir(context) : null;
  const finish = async (value) => {
    context.signal.throwIfAborted();
    const decoded = fromReply(value);
    if (!hasFileRef(decoded)) return decoded;
    const hydrated = await hydrateFileRefs(decoded, scratchDir);
    context.signal.throwIfAborted();
    return hydrated;
  };
  if (isBinary && scratchDir && hasLargeBytes(args)) {
    const spilledFiles = [];
    const cleanup = async () => {
      for (const filePath of spilledFiles) {
        try { await unlink(filePath); } catch {}
      }
    };
    return (async () => {
      try {
        const dehydrated = await dehydrateLargeBytes(args, scratchDir, spilledFiles);
        context.signal.throwIfAborted();
        const envelope =
          isPlainObject(dehydrated) && !("scratchDir" in dehydrated)
            ? { ...dehydrated, scratchDir }
            : dehydrated;
        const wire = toBinaryWire(envelope);
        const value = await (wire.blobs
          ? host.callAsync(name, wire.text, wire.blobs)
          : host.callAsync(name, wire.text));
        return await finish(value);
      } catch (error) {
        asAbort(error);
      } finally {
        await cleanup();
      }
    })();
  }
  let reply;
  try {
    if (isBinary) {
      const envelope =
        scratchDir && isPlainObject(args) && !("scratchDir" in args)
          ? { ...args, scratchDir }
          : args;
      const wire = toBinaryWire(envelope);
      reply = wire.blobs ? host.callAsync(name, wire.text, wire.blobs) : host.callAsync(name, wire.text);
    } else if (host.isAsync?.(name)) {
      reply = host.callAsync(name, toJson(args));
    } else {
      reply = host.call(name, toJson(args));
    }
  } catch (error) {
    asAbort(error);
  }
  return Promise.resolve(reply).then(finish, asAbort);
}

export class ContextAbortSignal {
  constructor() {
    this.aborted = false;
    this.reason = undefined;
    this.listeners = new Map();
  }
  addEventListener(name, listener, options) {
    if (name === "abort") this.listeners.set(listener, options?.once === true);
  }
  removeEventListener(name, listener) {
    if (name === "abort") this.listeners.delete(listener);
  }
  throwIfAborted() {
    if (this.aborted) throw this.reason;
  }
  static abort(reason) {
    const controller = new ContextAbortController();
    controller.abort(reason);
    return controller.signal;
  }
  static any(signals) {
    const controller = new ContextAbortController(),
      subscriptions = [];
    const abort = (signal) => {
      controller.abort(signal.reason);
      for (const [other, listener] of subscriptions)
        other.removeEventListener("abort", listener);
    };
    for (const signal of signals) {
      if (signal.aborted) {
        abort(signal);
        break;
      }
      const listener = () => abort(signal);
      subscriptions.push([signal, listener]);
      signal.addEventListener("abort", listener, { once: true });
    }
    return controller.signal;
  }
  static timeout(ms) {
    const controller = new ContextAbortController();
    setTimeout(() => controller.abort(new Error("Operation timed out")), ms);
    return controller.signal;
  }
}
export class ContextAbortController {
  constructor() {
    this.signal = new ContextAbortSignal();
  }
  abort(reason = abortError()) {
    if (this.signal.aborted) return;
    this.signal.aborted = true;
    this.signal.reason = reason;
    for (const [listener, once] of this.signal.listeners) {
      if (once) this.signal.listeners.delete(listener);
      try {
        const event = { type: "abort", target: this.signal };
        if (typeof listener === "function") listener.call(this.signal, event);
        else listener.handleEvent(event);
      } catch {
        /* One observer cannot prevent cancellation of the other operations. */
      }
    }
  }
}

globalThis.AbortController ??= ContextAbortController;
globalThis.AbortSignal ??= ContextAbortSignal;
installCryptoGlobals();
installFetch();

// Signals with an abort listener, checked once when the host reports the run's
// cancellation (cancelHostSignals), so no timer polls the host.
const listening = new Set();
export function cancelHostSignals() {
  for (const check of [...listening]) check();
}
export function hostSignal() {
  const controller = new ContextAbortController();
  const listeners = new Set();
  const poll = () => {
    if (globalThis.__host?.context?.aborted() && !controller.signal.aborted) {
      listening.delete(poll);
      controller.abort(abortError());
    }
  };
  return {
    get aborted() {
      poll();
      return controller.signal.aborted;
    },
    get reason() {
      poll();
      return controller.signal.reason;
    },
    addEventListener(name, listener, options) {
      poll();
      controller.signal.addEventListener(name, listener, options);
      if (name === "abort" && !controller.signal.aborted) {
        listeners.add(listener);
        listening.add(poll);
      }
    },
    removeEventListener(name, listener) {
      controller.signal.removeEventListener(name, listener);
      listeners.delete(listener);
      if (listeners.size === 0) listening.delete(poll);
    },
    throwIfAborted() {
      poll();
      controller.signal.throwIfAborted();
    }
  };
}
// The host calls `cancel` once from the run's cancellation. `signal` makes a
// run signal, as a node's context.signal.
globalThis.__hostAbort = { cancel: cancelHostSignals, signal: hostSignal };

// The run's abort signal combined with a caller's, as provider jobs check it.
// The run's cancellation reaches a waiting job through the host, so only the
// caller's own signal, `caller`, needs an abort listener.
function runSignal(context, signal) {
  if (!signal || signal === context.signal) return context.signal;
  return {
    caller: signal,
    get aborted() {
      return context.signal.aborted || signal.aborted;
    },
    throwIfAborted() {
      context.signal.throwIfAborted();
      signal.throwIfAborted();
    }
  };
}

export function nativeProvider(context, provider) {
  const invoke = (method, args) => {
    const host = globalThis.__host?.context;
    const exact = `provider:${provider}:${method}`;
    if (host?.has(exact)) return contextCall(context, exact, args);
    if (method === "open" && host?.has("provider:*:open")) {
      return contextCall(context, "provider:*:open", { provider, args });
    }
    if (method === "next" && host?.has("provider:*:next")) {
      return contextCall(context, "provider:*:next", { provider, ...args });
    }
    if (host?.has("provider:*:call")) {
      return contextCall(context, "provider:*:call", { provider, method, args });
    }
    return contextCall(context, exact, args);
  };
  const openStream = async function* (args, stream) {
    // Cursor operations preserve incremental delivery and let the embedding
    // adapter release in-flight model work when the consumer stops early.
    const host = globalThis.__host?.context;
    const exact = `provider:${provider}:open`;
    const cursor = host?.has(exact)
      ? await contextCall(context, exact, args)
      : host?.has("provider:*:open")
        ? await contextCall(context, "provider:*:open", {
            provider,
            ...(stream ? { stream } : {}),
            args
          })
        : await contextCall(context, exact, args);
    try {
      for (;;) {
        const item = await invoke("next", { cursor });
        if (item.done) return;
        yield item.value;
      }
    } finally {
      const h = globalThis.__host?.context;
      const close = `provider:${provider}:close`;
      // Cleanup must run even after cancellation, on either transport.
      if (h?.isAsync?.(close)) await h.callAsync(close, toJson({ cursor }));
      else if (h?.has(close)) h.call(close, toJson({ cursor }));
      else if (h?.isAsync?.("provider:*:close")) {
        await h.callAsync("provider:*:close", toJson({ provider, cursor }));
      } else if (h?.has("provider:*:close")) {
        h.call("provider:*:close", toJson({ provider, cursor }));
      }
    }
  };
  const adapter = Object.assign(new BaseProvider(provider), {
    provider,
    generateMessages(args) {
      return openStream(args, undefined);
    },
    textToSpeech(args) {
      return openStream(args, "text_to_speech");
    },
    textToSpeechEncoded: (args) => invoke("textToSpeechEncoded", args),
    textToMusic: (args) => invoke("textToMusic", args),
    audioToAudio: (audio, options) => invoke("audioToAudio", { audio, options }),
    getAvailableImageModels: () => invoke("getAvailableImageModels", {}),
    generateMessage: (args) => invoke("generateMessage", args),
    generateText: (args) => invoke("generateText", args),
    generateObject: (args) => invoke("generateObject", args),
    async postModel(model, method, body, signal = context.signal) {
      signal?.throwIfAborted();
      const result = await invoke("postModel", { model, method, body });
      signal?.throwIfAborted();
      return hostResponse(result);
    },
    async postApi(endpoint, payload, signal = context.signal) {
      signal?.throwIfAborted();
      const result = await invoke("postApi", { endpoint, payload });
      signal?.throwIfAborted();
      return hostResponse(result);
    },
    async getVideoOperation(model, operationName, signal = context.signal) {
      signal?.throwIfAborted();
      const result = await invoke("getVideoOperation", {
        model,
        operationName
      });
      signal?.throwIfAborted();
      return hostResponse(result);
    },
    mediaHeaders: (uri) => invoke("mediaHeaders", { uri })
  });
  const host = globalThis.__host.context;
  if (hasProviderJobs(provider)) {
    const job = (method, { signal, onProgress, ...args }) =>
      runProviderJob({ provider, method, args, signal: runSignal(context, signal), onProgress });
    Object.assign(adapter, {
      supportsEndpointCalls: () => true,
      callEndpoint: (request) => job("callEndpoint", request),
      uploadMedia: (upload) => job("uploadMedia", upload),
      downloadMedia: (url, signal) => job("downloadMedia", { url, signal })
    });
  } else if (host.has("provider:*:call")) {
    Object.assign(adapter, {
      supportsEndpointCalls: () => true,
      callEndpoint: ({ signal, onProgress: _onProgress, ...args }) => {
        signal?.throwIfAborted();
        return invoke("callEndpoint", args);
      },
      uploadMedia: ({ signal, onProgress: _onProgress, ...args }) => {
        signal?.throwIfAborted();
        return invoke("uploadMedia", args);
      },
      fetchBillingCost: (requestId) => invoke("fetchBillingCost", { requestId }),
      runNodeGeneration: ({ signal, onProgress: _onProgress, ...args }) => {
        signal?.throwIfAborted();
        return invoke("runNodeGeneration", args);
      },
      searchModels: ({ signal, ...args } = {}) => {
        signal?.throwIfAborted();
        return invoke("searchModels", args);
      },
      generateImage: ({ signal, ...args }) => {
        signal?.throwIfAborted();
        return invoke("generateImage", args);
      },
      runComfyWorkflow: ({ signal, onEvent: _onEvent, ...args }) => {
        signal?.throwIfAborted();
        return invoke("runComfyWorkflow", args);
      },
      runComfyOnCloud: ({ signal, onEvent: _onEvent, ...args }) => {
        signal?.throwIfAborted();
        return invoke("runComfyOnCloud", args);
      },
      runComfyOnWorker: ({ signal, onEvent: _onEvent, ...args }) => {
        signal?.throwIfAborted();
        return invoke("runComfyOnWorker", args);
      },
      runComfyGraph: ({ signal, onEvent: _onEvent, ...args }) => {
        signal?.throwIfAborted();
        return invoke("runComfyGraph", args);
      },
      screenshot: ({ signal, ...args }) => {
        signal?.throwIfAborted();
        return invoke("screenshot", args);
      },
      renderModel3D: ({ signal, ...args }) => {
        signal?.throwIfAborted();
        return invoke("renderModel3D", args);
      },
      downloadMedia: async (url, signal = context.signal) => {
        signal?.throwIfAborted();
        const bytes = await invoke("downloadMedia", { url });
        signal?.throwIfAborted();
        return bytes;
      }
    });
  }
  if (host.has(`provider:${provider}:webSearch`) || host.has("provider:*:call"))
    adapter.webSearch = (args) => invoke("webSearch", args);
  if (host.has("provider:*:call")) {
    adapter.nativeWebSearch = (args) => invoke("nativeWebSearch", args);
  }
  if (host.has("provider:*:open") && host.has("provider:*:call")) {
    adapter.openWebSocket = async (args) => {
      const listeners = new Map();
      const emit = (event, ...values) => {
        const set = listeners.get(event);
        if (!set) return;
        for (const fn of [...set]) {
          try {
            fn(...values);
          } catch {
            // Listener failures are handled by the caller's own error hooks.
          }
        }
      };
      let cursor = null;
      let readyState = 0;
      let locallyClosed = false;
      let sendQueue = Promise.resolve();

      const closeCursor = async () => {
        const active = cursor;
        if (!active) return;
        cursor = null;
        const h = globalThis.__host?.context;
        if (h?.isAsync?.("provider:*:close")) {
          await h.callAsync("provider:*:close", toJson({ provider, cursor: active }));
        } else if (h?.has("provider:*:close")) {
          h.call("provider:*:close", toJson({ provider, cursor: active }));
        }
      };

      const socket = {
        get readyState() {
          return readyState;
        },
        on(event, fn) {
          if (!listeners.has(event)) listeners.set(event, new Set());
          listeners.get(event).add(fn);
          return socket;
        },
        off(event, fn) {
          listeners.get(event)?.delete(fn);
          return socket;
        },
        send(data) {
          if (readyState !== 1 || locallyClosed) return;
          sendQueue = sendQueue.then(async () => {
            if (!cursor || locallyClosed) return;
            try {
              await invoke("wsSend", { cursor, data });
            } catch (error) {
              if (!locallyClosed) {
                emit("error", error instanceof Error ? error : new Error(String(error)));
              }
            }
          });
        },
        close() {
          if (locallyClosed) return;
          locallyClosed = true;
          const wasClosed = readyState === 3;
          readyState = 3;
          void sendQueue.finally(closeCursor).finally(() => {
            if (!wasClosed) emit("close");
          });
        }
      };

      const onAbort = () => socket.close();
      context.signal.addEventListener("abort", onAbort, { once: true });

      void (async () => {
        try {
          const opened = await contextCall(context, "provider:*:open", {
            provider,
            stream: "websocket",
            args
          });
          cursor = opened;
          if (locallyClosed || context.signal.aborted) {
            await closeCursor();
            return;
          }
          readyState = 1;
          emit("open");
          for (;;) {
            const item = await invoke("next", { cursor });
            if (item.done) break;
            if (locallyClosed) break;
            emit("message", item.value);
          }
          if (!locallyClosed) {
            readyState = 3;
            emit("close");
          }
        } catch (error) {
          if (!locallyClosed) {
            readyState = 3;
            emit("error", error instanceof Error ? error : new Error(String(error)));
            emit("close");
          }
        } finally {
          context.signal.removeEventListener("abort", onAbort);
          await closeCursor();
        }
      })();

      return socket;
    };
  }
  Object.defineProperty(adapter, "supportsNativeWebSearch", {
    get: () =>
      host.has(`provider:${provider}:metadata`) &&
      fromJson(host.call(`provider:${provider}:metadata`, "{}"))
        .supportsNativeWebSearch === true
  });
  return adapter;
}

function guardedProvider(context, provider) {
  const wrappers = new Map();
  return new Proxy(provider, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (
        typeof value !== "function" ||
        ![
          "generateMessages",
          "generateMessagesTraced",
          "generateLoop",
          "generateMessage",
          "generateMessageTraced",
          "generateObject",
          "generateText",
          "webSearch"
        ].includes(key)
      )
        return value;
      if (!wrappers.has(key)) {
        const streaming = [
          "generateMessages",
          "generateMessagesTraced",
          "generateLoop"
        ].includes(key);
        const invoke = (args) =>
          value.call(target, {
            ...args,
            signal: args?.signal ?? context.signal
          });
        wrappers.set(
          key,
          streaming
            ? async function* (args) {
                context.signal.throwIfAborted();
                for await (const item of invoke(args)) {
                  context.signal.throwIfAborted();
                  yield item;
                }
                context.signal.throwIfAborted();
              }
            : async (args) => {
                context.signal.throwIfAborted();
                const result = await invoke(args);
                context.signal.throwIfAborted();
                return result;
              }
        );
      }
      return wrappers.get(key);
    }
  });
}

const NO_GENERATION_REGISTRY = Object.freeze({ register() {}, settle() {} });

const PROVIDER_GRANT_METHODS = ["open", "generateMessage", "generateText", "generateObject", "postModel", "webSearch", "jobs:start"];

function hasWildcardProviderGrant() {
  const host = globalThis.__host?.context;
  return !!(host?.has("provider:*:open") || host?.has("provider:*:call"));
}

/** Whether the host granted any provider method for this id. */
function providerGranted(id) {
  return (
    hasWildcardProviderGrant() ||
    PROVIDER_GRANT_METHODS.some((method) => globalThis.__host?.context?.has(`provider:${id}:${method}`))
  );
}

export class ContextServices {
  initializeNativePermissions() {
    if (!globalThis.__host?.context?.has("permission:request")) return;
    this.set(PERMISSION_GATE_CONTEXT_KEY, {
      mode: "default",
      sessionAllow: new Set(),
      requestApproval: async (request) => {
        const decision = await contextCall(this, "permission:request", {
          ...request,
          userId: this.userId,
          jobId: this.jobId
        });
        if (!["allow", "allow_for_chat", "deny"].includes(decision))
          throw new TypeError("Invalid native tool permission decision");
        return decision;
      }
    });
  }
  setProviderResolver(resolver) {
    this._providerResolver = resolver;
  }
  get hasProviderResolver() {
    return this._providerResolver !== null || !!globalThis.__host?.context;
  }
  registerProvider(id, provider) {
    this._providers.set(id, guardedProvider(this, provider));
  }
  async getProvider(id) {
    if (typeof id !== "string" || !id.trim())
      throw new Error("providerId is required");
    this.signal.throwIfAborted();
    if (this._providers.has(id)) return this._providers.get(id);
    if (this._providerPromises.has(id)) return this._providerPromises.get(id);
    const pending = (async () => {
      const provider = this._providerResolver
        ? await this._providerResolver(id)
        : providerGranted(id)
          ? nativeProvider(this, id)
          : null;
      this.signal.throwIfAborted();
      if (!provider)
        throw new Error(`ProcessingContext provider '${id}' is not granted`);
      provider.setMessageEmitter?.((message) => this.postMessage(message));
      const scoped = guardedProvider(this, provider);
      this._providers.set(id, scoped);
      return scoped;
    })();
    this._providerPromises.set(id, pending);
    try {
      return await pending;
    } finally {
      this._providerPromises.delete(id);
    }
  }
  /**
   * A vendor endpoint call. With provider jobs granted it runs as a host job,
   * and the embedder records the generation. Otherwise it goes to the
   * resolved provider's callEndpoint.
   */
  async callProviderEndpoint({ provider, capability, model, input, route, nodeId, onProgress, signal }) {
    const args = { capability, model, input };
    if (route !== undefined) args.route = route;
    if (nodeId !== undefined) args.nodeId = nodeId;
    if (hasProviderJobs(provider)) {
      return runProviderJob({ provider, method: "callEndpoint", args, signal: runSignal(this, signal), onProgress });
    }
    const resolved = await this.getProvider(provider);
    if (!resolved.supportsEndpointCalls?.()) {
      throw new Error(`${provider} does not support endpoint calls`);
    }
    const request = { model, input, signal: signal ?? this.signal };
    if (route !== undefined) request.route = route;
    if (onProgress) request.onProgress = onProgress;
    return resolved.callEndpoint(request);
  }
  async uploadProviderMedia({ provider, signal, ...upload }) {
    if (hasProviderJobs(provider)) {
      return runProviderJob({ provider, method: "uploadMedia", args: upload, signal: runSignal(this, signal) });
    }
    return (await this.getProvider(provider)).uploadMedia({ ...upload, signal: signal ?? this.signal });
  }
  async downloadProviderMedia({ provider, url, signal }) {
    if (hasProviderJobs(provider)) {
      return runProviderJob({ provider, method: "downloadMedia", args: { url }, signal: runSignal(this, signal) });
    }
    return (await this.getProvider(provider)).downloadMedia(url, signal ?? this.signal);
  }
  async isProviderConfigured(id) {
    return (
      this._providers.has(id) ||
      !!this._providerResolver ||
      hasWildcardProviderGrant() ||
      !!globalThis.__host?.context?.has(`provider:${id}:open`) ||
      hasProviderJobs(id)
    );
  }
  setInjectedTools(tools) {
    this._injectedTools = [...tools];
  }
  getInjectedTool(name) {
    return this._injectedTools.find((tool) => tool.name === name) ?? null;
  }
  setSendControlEvent(fn) {
    this._sendControlEvent = fn;
  }
  get hasControlEventSupport() {
    return this._sendControlEvent !== null;
  }
  async sendControlEvent(id, properties) {
    this.signal.throwIfAborted();
    return this._sendControlEvent
      ? this._sendControlEvent(id, properties)
      : null;
  }
  setModelInterfaces(interfaces) {
    this._modelInterfaces = interfaces;
  }
  hasModelInterface(name) {
    return (
      typeof this._modelInterfaces?.[name] === "function" ||
      !!globalThis.__host?.context?.has(`model:${name}`)
    );
  }
  async _callModel(name, args) {
    this.signal.throwIfAborted();
    const scoped = { ...args, userId: this.userId };
    const fn = this._modelInterfaces?.[name];
    const result = fn
      ? await fn(scoped)
      : await contextCall(this, `model:${name}`, scoped);
    this.signal.throwIfAborted();
    return result;
  }
  async getSetting(key) {
    const value = this.hasModelInterface("getSetting")
      ? await this._callModel("getSetting", { key })
      : null;
    return value || this.environment[key] || globalThis.process?.env?.[key] || null;
  }
  async findProjectAsset(path) {
    if (!this.projectId || !this.hasModelInterface("findProjectAsset")) {
      return null;
    }
    return this._callModel("findProjectAsset", {
      projectId: this.projectId,
      path
    });
  }
  createMessage(req) {
    return this._callModel("createMessage", { req });
  }
  getThreadMessages(threadId, limit, startKey, reverse) {
    return this._callModel("getMessages", {
      threadId,
      limit,
      startKey,
      reverse
    });
  }
  getJob(jobId) {
    return this._callModel("getJob", { jobId });
  }
  getScript(id) {
    return this._callModel("getScript", { id });
  }
  createScript(args) {
    return this._callModel("createScript", args);
  }
  updateScript(id, args) {
    return this._callModel("updateScript", { ...args, id });
  }
  getStoryboard(id) {
    return this._callModel("getStoryboard", { id });
  }
  listStoryboards(args = {}) {
    return this._callModel("listStoryboards", args);
  }
  findRecastStoryboard(args) {
    return this._callModel("findRecastStoryboard", args);
  }
  createStoryboard(args) {
    return this._callModel("createStoryboard", args);
  }
  updateStoryboard(id, args) {
    return this._callModel("updateStoryboard", { ...args, id });
  }
  getImageDocument(id) {
    return this._callModel("getImageDocument", { id });
  }
  createImageDocument(args) {
    return this._callModel("createImageDocument", args);
  }
  getTimelineSequence(id) {
    return this._callModel("getTimelineSequence", { id });
  }
  createTimelineSequence(sequence) {
    return this._callModel("createTimelineSequence", { sequence });
  }
  updateTimelineSequence(id, sequence) {
    return this._callModel("updateTimelineSequence", { id, sequence });
  }
  listEntities(args = {}) {
    return this._callModel("listEntities", args);
  }
  getEntity(id) {
    return this._callModel("getEntity", { id });
  }
  upsertEntity(args) {
    return this._callModel("upsertEntity", args);
  }
  updateAssetBytes(args) {
    return this._callModel("updateAssetBytes", args);
  }
  listFolderAssets(folderId) {
    return this._callModel("listFolderAssets", { folderId });
  }
  /**
   * The host of the shared generation envelope. The native runner has no
   * durable generation lifecycle, no process-wide registry of live
   * generations and no app runs, so those parts are empty.
   */
  generationHost() {
    return { context: this, lifecycle: null, registry: NO_GENERATION_REGISTRY, insideAppRun: () => false };
  }
  /**
   * The context resolves a provider for generate_message, and for other
   * capabilities when the host has no prediction grant for them. A granted
   * `prediction:<id>:<capability>` means the embedder's adapter makes the
   * call and owns its media conversion, so the envelope runs without a
   * provider around it. With fake providers the host drops those grants.
   */
  runGeneration(req) {
    const grant = `prediction:${req.provider}:${req.capability}`;
    const host = globalThis.__host?.context;
    const wildcardGeneration =
      req.capability !== "generate_message" &&
      !host?.has(grant) &&
      !this._providers.has(req.provider) &&
      this._providerResolver === null &&
      host?.has("provider:*:call");
    if (wildcardGeneration) {
      return runGenerationWith(
        this.generationHost(),
        req,
        () => contextCall(this, "provider:*:call", { provider: req.provider, method: "runGeneration", args: req }),
        { withoutProvider: true }
      );
    }
    const local =
      req.capability === "generate_message" ||
      (!host?.has(grant) &&
        (this._providers.has(req.provider) || this._providerResolver !== null || providerGranted(req.provider)));
    if (local) return runGeneration(this.generationHost(), req);
    return runGenerationWith(this.generationHost(), req, () => contextCall(this, grant, req), { withoutProvider: true });
  }
  async runProviderPrediction(req) {
    return (await this.runGeneration(req)).output;
  }
  streamProviderPrediction(req) {
    return streamGeneration(this, req);
  }
  resolveMessageMediaUris(messages) {
    return resolveMessageMediaUris(this, messages);
  }
  providerSupportsStreamingTTS(providerId) {
    if (
      !this._providers.has(providerId) &&
      this._providerResolver === null &&
      globalThis.__host?.context?.has("provider:*:call")
    ) {
      return contextCall(this, "provider:*:call", {
        provider: providerId,
        method: "supportsStreamingTTS",
        args: {}
      });
    }
    return providerSupportsStreamingTTS(this, providerId);
  }
  textToSpeechEncoded(req) {
    return textToSpeechEncoded(this.generationHost(), req);
  }
  textToMusic(req) {
    return textToMusic(this.generationHost(), req);
  }
  audioToAudio(req) {
    return audioToAudio(this.generationHost(), req);
  }
  emit(message) {
    this.postMessage(message);
  }
  postMessage(message) {
    this.signal.throwIfAborted();
    const host = globalThis.__host?.context;
    const sendToHost = typeof host?.postMessage === "function" && host.has("message");
    // The host keeps every message it receives, so the guest does not.
    if (!sendToHost) this._messages.push(message);
    if (message.type === "node_update" && message.node_id)
      this._nodeStatuses.set(message.node_id, message);
    if (message.type === "edge_update" && message.edge_id)
      this._edgeStatuses.set(message.edge_id, message);
    for (const listener of this._messageListeners) {
      try {
        listener(message);
      } catch {
        /* Observers cannot stop the run. */
      }
    }
    if (sendToHost) host.postMessage(toJson(message));
  }
  addMessageListener(listener) {
    this._messageListeners.add(listener);
    return () => this.removeMessageListener(listener);
  }
  removeMessageListener(listener) {
    this._messageListeners.delete(listener);
  }
  addToTotalCost(cost) {
    this._costs.add(cost);
  }
  getTotalCost() {
    return this._costs.total;
  }
  setProviderCost(provider, amount, unit = "USD", extra = {}) {
    this._providerCost = { provider, amount, unit, ...extra };
  }
  getMessages() {
    return [...this._messages];
  }
  hasMessages() {
    return this._messages.length > 0;
  }
  popMessage() {
    return this._messages.shift();
  }
  clearMessages() {
    this._messages.length = 0;
  }
  getNodeStatuses() {
    return Object.fromEntries(this._nodeStatuses);
  }
  getEdgeStatuses() {
    return Object.fromEntries(this._edgeStatuses);
  }
  async popMessageAsync() {
    if (this.hasMessages()) return this.popMessage();
    return new Promise((resolve, reject) => {
      const dispose = this.addMessageListener(() => {
        cleanup();
        resolve(this.popMessage());
      });
      const abort = () => {
        cleanup();
        reject(this.signal.reason);
      };
      const cleanup = () => {
        dispose();
        this.signal.removeEventListener("abort", abort);
      };
      this.signal.addEventListener("abort", abort, { once: true });
      if (this.signal.aborted) abort();
    });
  }
  getProviderCost() {
    return this._providerCost;
  }
  clearProviderCost() {
    this._providerCost = null;
  }
  async sleep(ms, signal = this.signal) {
    signal.throwIfAborted();
    if (!Number.isFinite(ms) || ms < 0)
      throw new RangeError("Invalid sleep duration");
    await new Promise((resolve, reject) => {
      const done = () => {
        signal.removeEventListener("abort", abort);
        resolve();
      };
      const timer = setTimeout(done, ms);
      const abort = () => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
    signal.throwIfAborted();
  }
}
