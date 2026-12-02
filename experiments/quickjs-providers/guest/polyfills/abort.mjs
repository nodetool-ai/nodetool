// Minimal AbortController and AbortSignal polyfill (including AbortSignal.any,
// AbortSignal.abort, AbortSignal.timeout, and throwIfAborted).

const ABORT_TOKEN = Symbol("abort");

export class AbortSignal {
  #aborted = false;
  #reason = undefined;
  #listeners = new Set();
  onabort = null;

  get aborted() {
    return this.#aborted;
  }

  get reason() {
    return this.#reason;
  }

  throwIfAborted() {
    if (this.#aborted) throw this.#reason;
  }

  addEventListener(type, listener, options) {
    if (type !== "abort" || typeof listener !== "function") return;
    if (this.#aborted) return;
    const entry = {
      listener,
      once: Boolean(typeof options === "object" ? options?.once : false)
    };
    this.#listeners.add(entry);
  }

  removeEventListener(type, listener) {
    if (type !== "abort") return;
    for (const entry of this.#listeners) {
      if (entry.listener === listener) {
        this.#listeners.delete(entry);
        break;
      }
    }
  }

  dispatchEvent(event) {
    if (event?.type !== "abort") return true;
    const entries = [...this.#listeners];
    for (const entry of entries) {
      if (entry.once) this.#listeners.delete(entry);
      entry.listener.call(this, event);
    }
    if (typeof this.onabort === "function") {
      this.onabort.call(this, event);
    }
    return true;
  }

  [ABORT_TOKEN](reason) {
    if (this.#aborted) return;
    this.#aborted = true;
    this.#reason =
      reason !== undefined
        ? reason
        : new DOMException("This operation was aborted", "AbortError");
    const event = { type: "abort", target: this, currentTarget: this };
    this.dispatchEvent(event);
    this.#listeners.clear();
  }

  static abort(reason) {
    const signal = new AbortSignal();
    signal[ABORT_TOKEN](reason);
    return signal;
  }

  static timeout(ms) {
    const signal = new AbortSignal();
    setTimeout(() => {
      signal[ABORT_TOKEN](new DOMException("The operation timed out.", "TimeoutError"));
    }, ms);
    return signal;
  }

  static any(signals) {
    const out = new AbortSignal();
    const list = Array.from(signals);
    for (const s of list) {
      if (s?.aborted) {
        out[ABORT_TOKEN](s.reason);
        return out;
      }
    }
    const onAbort = function () {
      for (const s of list) s?.removeEventListener("abort", onAbort);
      out[ABORT_TOKEN](this.reason);
    };
    for (const s of list) {
      s?.addEventListener("abort", onAbort, { once: true });
    }
    return out;
  }
}

export class AbortController {
  constructor() {
    this.signal = new AbortSignal();
  }

  abort(reason) {
    this.signal[ABORT_TOKEN](reason);
  }
}

export function installAbort(target = globalThis) {
  if (typeof target.AbortSignal !== "function") target.AbortSignal = AbortSignal;
  if (typeof target.AbortController !== "function") {
    target.AbortController = AbortController;
  }
}
