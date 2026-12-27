import { createLogger } from "@nodetool-ai/config";

const log = createLogger("transformers-js.model-cache");

/**
 * How long a loaded model must go unrequested and uncalled before it can be
 * evicted. Callers hold a model between fetching it and calling it, and some
 * (rerank, chat) use its tokenizer or model directly, which the cache cannot
 * see. The grace period keeps eviction from disposing a model in that gap.
 */
const EVICTION_GRACE_MS = 30_000;

/** A loaded model or pipeline that may free its native resources. */
export interface DisposableModel {
  dispose?: () => Promise<void> | void;
}

/** What a model call returns: a pipeline output, or a promise of one. */
type ModelOutput = object | string | number | boolean | null | undefined;

/** A callable pipeline, or a tracked method such as Kokoro's `generate`. */
type ModelMethod = (...args: ModelOutput[]) => ModelOutput;

/** A property read through the tracking proxy. */
type ModelMember = ModelMethod | ModelOutput;

interface Entry<T> {
  value: Promise<T>;
  loaded: T | undefined;
  inFlight: number;
  lastUsed: number;
}

/**
 * A least-recently-used cache of loaded models that disposes the models it
 * evicts. It holds at most `maxEntries` models when the extras are idle. A
 * model with a call in progress, a load in progress, or a use within the
 * grace period is never evicted, so the cache can briefly exceed its bound.
 *
 * Calls are counted when the model is itself callable (a pipeline) and for
 * the methods named in `trackedMethods` (Kokoro's `generate`).
 */
export class ModelCache<T extends object> {
  private readonly entries = new Map<string, Entry<T>>();

  constructor(
    private readonly maxEntries: number,
    private readonly dispose: (model: T) => Promise<void> | void,
    private readonly trackedMethods: readonly string[] = [],
    private readonly now: () => number = () => Date.now(),
    private readonly graceMs: number = EVICTION_GRACE_MS
  ) {}

  get(key: string, load: () => Promise<T>): Promise<T> {
    const existing = this.entries.get(key);
    if (existing) {
      this.entries.delete(key);
      this.entries.set(key, existing);
      existing.lastUsed = this.now();
      return existing.value;
    }
    const entry: Entry<T> = {
      value: load(),
      loaded: undefined,
      inFlight: 0,
      lastUsed: this.now()
    };
    entry.value = entry.value.then((model) => {
      entry.loaded = model;
      entry.lastUsed = this.now();
      return this.track(model, entry);
    });
    this.entries.set(key, entry);
    // Drop failed entries so a later invocation can retry.
    entry.value.catch(() => {
      if (this.entries.get(key) === entry) this.entries.delete(key);
    });
    this.evictIdle();
    return entry.value;
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }

  private evictIdle(): void {
    if (this.entries.size <= this.maxEntries) return;
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (this.entries.size <= this.maxEntries) return;
      if (
        entry.loaded === undefined ||
        entry.inFlight > 0 ||
        now - entry.lastUsed < this.graceMs
      ) {
        continue;
      }
      this.entries.delete(key);
      const model = entry.loaded;
      void Promise.resolve()
        .then(() => this.dispose(model))
        .catch((error: unknown) => {
          log.warn("Failed to dispose evicted model %s: %s", key, String(error));
        });
    }
  }

  private track(model: T, entry: Entry<T>): T {
    const begin = (): void => {
      entry.inFlight++;
      entry.lastUsed = this.now();
    };
    const end = (): void => {
      entry.inFlight--;
      entry.lastUsed = this.now();
    };
    const counted = <R>(call: () => R): R => {
      begin();
      let result: R;
      try {
        result = call();
      } catch (error) {
        end();
        throw error;
      }
      if (result instanceof Promise) {
        result.then(end, end);
      } else {
        end();
      }
      return result;
    };
    const proxyCache = new WeakMap<object, object>();
    const wrap = <U extends object>(
      obj: U,
      paths: readonly string[],
      isRoot: boolean
    ): U => {
      const direct = new Set<string>();
      const nested = new Map<string, string[]>();
      for (const path of paths) {
        const dot = path.indexOf(".");
        if (dot === -1) {
          direct.add(path);
        } else {
          const head = path.slice(0, dot);
          const tail = path.slice(dot + 1);
          const list = nested.get(head);
          if (list) list.push(tail);
          else nested.set(head, [tail]);
        }
      }
      const handler: ProxyHandler<U> = {
        get: (target, prop): ModelMember => {
          const value = (target as Record<PropertyKey, ModelMember>)[prop];
          if (typeof prop === "string") {
            if (direct.has(prop) && typeof value === "function") {
              const method = value as ModelMethod;
              return (...args: ModelOutput[]): ModelOutput =>
                counted(() => method.apply(target, args));
            }
            const childPaths = nested.get(prop);
            if (
              childPaths &&
              value !== null &&
              (typeof value === "object" || typeof value === "function")
            ) {
              const cached = proxyCache.get(value);
              if (cached) return cached;
              const wrapped = wrap(value, childPaths, false);
              proxyCache.set(value, wrapped);
              return wrapped;
            }
          }
          return value;
        }
      };
      if (isRoot) {
        handler.apply = (target, _thisArg, args: ModelOutput[]): ModelOutput => {
          // A plain call, not target.apply: a Transformers.js pipeline is a
          // closure re-parented onto a plain class, so it has no `apply` method.
          // The closure reads its own state, not `this`.
          const call = target as ModelMethod;
          return counted(() => call(...args));
        };
      }
      return new Proxy(obj, handler);
    };
    return wrap(model, this.trackedMethods, true);
  }
}
