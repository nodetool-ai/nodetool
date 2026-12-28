// Spec-compliant AbortController and AbortSignal for the QuickJS guest.

const INTERNAL = Symbol("AbortSignal.internal");

function createAbortError(message = "This operation was aborted") {
  if (typeof globalThis.DOMException === "function") {
    return new globalThis.DOMException(message, "AbortError");
  }
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function createTimeoutError(message = "The operation was aborted due to timeout") {
  if (typeof globalThis.DOMException === "function") {
    return new globalThis.DOMException(message, "TimeoutError");
  }
  const err = new Error(message);
  err.name = "TimeoutError";
  return err;
}

function parseListenerOptions(options) {
  if (typeof options === "boolean") {
    return { capture: options, once: false, signal: undefined };
  }
  if (options && typeof options === "object") {
    return {
      capture: Boolean(options.capture),
      once: Boolean(options.once),
      signal: options.signal
    };
  }
  return { capture: false, once: false, signal: undefined };
}

function createAbortEvent(target) {
  let immediateStopped = false;
  let defaultPrevented = false;
  return {
    type: "abort",
    target,
    currentTarget: target,
    srcElement: target,
    bubbles: false,
    cancelable: false,
    composed: false,
    isTrusted: false,
    eventPhase: 2,
    timeStamp: typeof globalThis.performance?.now === "function" ? globalThis.performance.now() : Date.now(),
    get defaultPrevented() {
      return defaultPrevented;
    },
    get _immediateStopped() {
      return immediateStopped;
    },
    preventDefault() {
      if (this.cancelable) defaultPrevented = true;
    },
    stopPropagation() {},
    stopImmediatePropagation() {
      immediateStopped = true;
    }
  };
}

const HAS_WEAK_REF = typeof WeakRef === "function";
const DEPENDENT_CLEANUP_REGISTRY =
  typeof FinalizationRegistry === "function"
    ? new FinalizationRegistry((cleanups) => {
        for (const fn of cleanups) {
          try {
            fn();
          } catch {}
        }
      })
    : null;

export class AbortSignal {
  #aborted = false;
  #reason = undefined;
  #onabort = null;
  #listeners = new Map();
  #dependents = new Set();
  #sourceCleanups = null;

  constructor(token) {
    if (token !== INTERNAL) {
      throw new TypeError("Illegal constructor");
    }
  }

  get aborted() {
    return this.#aborted;
  }

  get reason() {
    return this.#reason;
  }

  get onabort() {
    return this.#onabort;
  }

  set onabort(handler) {
    this.#onabort = typeof handler === "function" ? handler : null;
  }

  throwIfAborted() {
    if (this.#aborted) {
      throw this.#reason;
    }
  }

  addEventListener(type, listener, options) {
    if (listener === null || listener === undefined) return;
    if (typeof listener !== "function" && typeof listener !== "object") return;
    const eventType = String(type);
    const { capture, once, signal } = parseListenerOptions(options);
    if (signal?.aborted) return;

    let list = this.#listeners.get(eventType);
    if (!list) {
      list = [];
      this.#listeners.set(eventType, list);
    }
    if (list.some((entry) => entry.listener === listener && entry.capture === capture)) {
      return;
    }
    const entry = { listener, capture, once, cleanup: null };
    if (signal && typeof signal.addEventListener === "function") {
      const onOptionAbort = () => {
        this.removeEventListener(eventType, listener, capture);
      };
      entry.cleanup = () => signal.removeEventListener?.("abort", onOptionAbort);
      signal.addEventListener("abort", onOptionAbort, { once: true });
    }
    list.push(entry);
  }

  removeEventListener(type, listener, options) {
    if (listener === null || listener === undefined) return;
    const eventType = String(type);
    const { capture } = parseListenerOptions(options);
    const list = this.#listeners.get(eventType);
    if (!list) return;
    const index = list.findIndex((entry) => entry.listener === listener && entry.capture === capture);
    if (index !== -1) {
      const [removed] = list.splice(index, 1);
      removed.cleanup?.();
      if (list.length === 0) this.#listeners.delete(eventType);
    }
  }

  dispatchEvent(event) {
    if (!event || typeof event.type !== "string") {
      throw new TypeError("Failed to execute 'dispatchEvent': parameter 1 is not an Event.");
    }
    const eventType = event.type;
    if (eventType === "abort" && typeof this.#onabort === "function") {
      try {
        this.#onabort.call(this, event);
      } catch {
        // Isolate observer errors so remaining abort listeners still fire.
      }
    }
    const list = this.#listeners.get(eventType);
    if (list && list.length > 0) {
      const snapshot = list.slice();
      for (const entry of snapshot) {
        if (event._immediateStopped) break;
        if (!list.includes(entry)) continue;
        if (entry.once) {
          this.removeEventListener(eventType, entry.listener, entry.capture);
        }
        try {
          if (typeof entry.listener === "function") {
            entry.listener.call(this, event);
          } else if (typeof entry.listener.handleEvent === "function") {
            entry.listener.handleEvent(event);
          }
        } catch {
          // Isolate observer errors so remaining abort listeners still fire.
        }
      }
    }
    return !event.defaultPrevented;
  }

  #detachFromSources() {
    if (!this.#sourceCleanups) return;
    const cleanups = this.#sourceCleanups;
    this.#sourceCleanups = null;
    if (DEPENDENT_CLEANUP_REGISTRY) {
      DEPENDENT_CLEANUP_REGISTRY.unregister(this);
    }
    for (const fn of cleanups) {
      try {
        fn();
      } catch {}
    }
  }

  // Mark this signal and all live transitive dependents aborted BEFORE
  // dispatching any public "abort" events, so observer calls such as
  // stopImmediatePropagation() can never block composite signal propagation.
  #collectAndMarkAborted(reason, abortedOrder) {
    if (this.#aborted) return;
    this.#aborted = true;
    this.#reason = reason;
    this.#detachFromSources();
    abortedOrder.push(this);

    if (this.#dependents.size === 0) return;
    const refs = [...this.#dependents];
    this.#dependents.clear();
    for (const ref of refs) {
      const dep = HAS_WEAK_REF ? ref.deref() : ref;
      if (dep && !dep.#aborted) {
        dep.#collectAndMarkAborted(reason, abortedOrder);
      }
    }
  }

  #addDependent(ref) {
    this.#dependents.add(ref);
    return () => {
      this.#dependents.delete(ref);
    };
  }

  /** @internal */
  _abort(reason) {
    if (this.#aborted) return;
    const resolvedReason = reason === undefined ? createAbortError() : reason;
    const abortedOrder = [];
    this.#collectAndMarkAborted(resolvedReason, abortedOrder);
    for (const signal of abortedOrder) {
      signal.dispatchEvent(createAbortEvent(signal));
    }
  }

  static abort(reason) {
    const signal = new AbortSignal(INTERNAL);
    signal._abort(reason);
    return signal;
  }

  static timeout(milliseconds) {
    const ms = Number(milliseconds);
    if (!Number.isFinite(ms) || ms < 0) {
      throw new RangeError("AbortSignal.timeout milliseconds must be a non-negative finite number");
    }
    const signal = new AbortSignal(INTERNAL);
    const delay = Math.trunc(ms);
    globalThis.setTimeout(() => {
      signal._abort(createTimeoutError());
    }, delay);
    return signal;
  }

  static any(signals) {
    if (signals == null || typeof signals[Symbol.iterator] !== "function") {
      throw new TypeError("AbortSignal.any requires an iterable of AbortSignal objects");
    }
    const inputList = [];
    const seen = new Set();
    for (const s of signals) {
      if (
        !s ||
        typeof s !== "object" ||
        typeof s.aborted !== "boolean" ||
        typeof s.addEventListener !== "function"
      ) {
        throw new TypeError("AbortSignal.any received a non-AbortSignal value");
      }
      if (!seen.has(s)) {
        seen.add(s);
        inputList.push(s);
      }
    }

    const composite = new AbortSignal(INTERNAL);
    for (const s of inputList) {
      if (s.aborted) {
        composite._abort(s.reason);
        return composite;
      }
    }
    if (inputList.length === 0) return composite;

    const ref = HAS_WEAK_REF ? new WeakRef(composite) : composite;
    const cleanups = [];
    for (const s of inputList) {
      if (s instanceof AbortSignal) {
        cleanups.push(s.#addDependent(ref));
      } else {
        const onForeignAbort = () => {
          const target = HAS_WEAK_REF ? ref.deref() : ref;
          if (!target) {
            s.removeEventListener("abort", onForeignAbort);
            return;
          }
          target._abort(s.reason);
        };
        s.addEventListener("abort", onForeignAbort, { once: true });
        cleanups.push(() => s.removeEventListener("abort", onForeignAbort));
      }
    }
    composite.#sourceCleanups = cleanups;
    if (DEPENDENT_CLEANUP_REGISTRY) {
      DEPENDENT_CLEANUP_REGISTRY.register(composite, cleanups, composite);
    }
    return composite;
  }

  get [Symbol.toStringTag]() {
    return "AbortSignal";
  }
}

export class AbortController {
  #signal;

  constructor() {
    this.#signal = new AbortSignal(INTERNAL);
  }

  get signal() {
    return this.#signal;
  }

  abort(reason) {
    this.#signal._abort(reason);
  }

  get [Symbol.toStringTag]() {
    return "AbortController";
  }
}

export function installAbortController(target = globalThis) {
  for (const [name, value] of [
    ["AbortController", AbortController],
    ["AbortSignal", AbortSignal]
  ]) {
    Object.defineProperty(target, name, {
      value,
      writable: true,
      configurable: true,
      enumerable: false
    });
  }
}
