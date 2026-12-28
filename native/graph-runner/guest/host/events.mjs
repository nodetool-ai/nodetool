// Node-compatible EventEmitter for the QuickJS guest (`node:events`).

let globalDefaultMaxListeners = 10;

export class AbortError extends Error {
  constructor(cause) {
    super("The operation was aborted", cause !== undefined ? { cause } : undefined);
    this.name = "AbortError";
    this.code = "ABORT_ERR";
    if (cause !== undefined && this.cause !== cause) {
      this.cause = cause;
    }
  }
}

export function createAbortError(signal) {
  return new AbortError(signal?.reason);
}

function checkListener(listener) {
  if (typeof listener !== "function") {
    throw new TypeError(`The "listener" argument must be of type Function. Received ${typeof listener}`);
  }
}

export class EventEmitter {
  #events = new Map();
  #maxListeners = undefined;

  static get defaultMaxListeners() {
    return globalDefaultMaxListeners;
  }

  static set defaultMaxListeners(n) {
    if (typeof n !== "number" || Number.isNaN(n) || n < 0) {
      throw new RangeError(`The value of "defaultMaxListeners" is out of range. Received ${n}`);
    }
    globalDefaultMaxListeners = n;
  }

  setMaxListeners(n) {
    if (typeof n !== "number" || Number.isNaN(n) || n < 0) {
      throw new RangeError(`The value of "n" is out of range. Received ${n}`);
    }
    this.#maxListeners = n;
    return this;
  }

  getMaxListeners() {
    return this.#maxListeners === undefined ? EventEmitter.defaultMaxListeners : this.#maxListeners;
  }

  #add(eventName, listener, prepend) {
    checkListener(listener);
    if (this.#events.has("newListener")) {
      this.emit("newListener", eventName, listener.listener ?? listener);
    }
    let list = this.#events.get(eventName);
    if (!list) {
      list = [];
      this.#events.set(eventName, list);
    }
    if (prepend) list.unshift(listener);
    else list.push(listener);
    return this;
  }

  addListener(eventName, listener) {
    return this.on(eventName, listener);
  }

  on(eventName, listener) {
    return this.#add(eventName, listener, false);
  }

  prependListener(eventName, listener) {
    return this.#add(eventName, listener, true);
  }

  #wrapOnce(eventName, listener) {
    checkListener(listener);
    let fired = false;
    const emitter = this;
    function onceWrapper(...args) {
      if (fired) return;
      fired = true;
      emitter.removeListener(eventName, onceWrapper);
      listener.apply(emitter, args);
    }
    onceWrapper.listener = listener;
    return onceWrapper;
  }

  once(eventName, listener) {
    return this.on(eventName, this.#wrapOnce(eventName, listener));
  }

  prependOnceListener(eventName, listener) {
    return this.prependListener(eventName, this.#wrapOnce(eventName, listener));
  }

  removeListener(eventName, listener) {
    checkListener(listener);
    const list = this.#events.get(eventName);
    if (!list) return this;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i] === listener || list[i].listener === listener) {
        const [removed] = list.splice(i, 1);
        if (list.length === 0) this.#events.delete(eventName);
        if (this.#events.has("removeListener")) {
          this.emit("removeListener", eventName, removed.listener ?? removed);
        }
        break;
      }
    }
    return this;
  }

  off(eventName, listener) {
    return this.removeListener(eventName, listener);
  }

  removeAllListeners(eventName) {
    if (eventName === undefined) {
      const keys = [...this.#events.keys()];
      for (const key of keys) {
        if (key === "removeListener") continue;
        this.removeAllListeners(key);
      }
      this.#events.delete("removeListener");
      return this;
    }
    const list = this.#events.get(eventName);
    if (!list) return this;
    this.#events.delete(eventName);
    if (this.#events.has("removeListener")) {
      for (let i = list.length - 1; i >= 0; i--) {
        this.emit("removeListener", eventName, list[i].listener ?? list[i]);
      }
    }
    return this;
  }

  emit(eventName, ...args) {
    const list = this.#events.get(eventName);
    if (!list || list.length === 0) {
      if (eventName === "error") {
        const err = args[0];
        if (err instanceof Error) throw err;
        const wrapped = new Error(`Unhandled error.${err !== undefined ? ` (${String(err)})` : ""}`);
        wrapped.context = err;
        throw wrapped;
      }
      return false;
    }
    const snapshot = list.slice();
    for (const fn of snapshot) {
      fn.apply(this, args);
    }
    return true;
  }

  listeners(eventName) {
    const list = this.#events.get(eventName);
    if (!list) return [];
    return list.map((fn) => fn.listener ?? fn);
  }

  rawListeners(eventName) {
    const list = this.#events.get(eventName);
    return list ? list.slice() : [];
  }

  listenerCount(eventName, listener) {
    const list = this.#events.get(eventName);
    if (!list) return 0;
    if (listener === undefined) return list.length;
    let count = 0;
    for (const fn of list) {
      if (fn === listener || fn.listener === listener) count++;
    }
    return count;
  }

  eventNames() {
    return [...this.#events.keys()];
  }
}

export function once(emitter, name, options = {}) {
  const signal = options?.signal;
  if (signal?.aborted) {
    return Promise.reject(createAbortError(signal));
  }
  return new Promise((resolve, reject) => {
    const isTarget = typeof emitter.addEventListener === "function" && typeof emitter.once !== "function";
    const onEvent = (...args) => {
      cleanup();
      resolve(args);
    };
    const onError = (err) => {
      cleanup();
      reject(err);
    };
    const onAbort = () => {
      cleanup();
      reject(createAbortError(signal));
    };
    const cleanup = () => {
      if (isTarget) {
        emitter.removeEventListener(name, onEvent);
      } else {
        emitter.removeListener(name, onEvent);
        if (name !== "error") emitter.removeListener("error", onError);
      }
      signal?.removeEventListener?.("abort", onAbort);
    };
    if (isTarget) {
      emitter.addEventListener(name, onEvent, { once: true });
    } else {
      emitter.once(name, onEvent);
      if (name !== "error") emitter.once("error", onError);
    }
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

export function getEventListeners(emitter, name) {
  if (typeof emitter.listeners === "function") return emitter.listeners(name);
  return [];
}

export function setMaxListeners(n = EventEmitter.defaultMaxListeners, ...targets) {
  for (const target of targets) {
    if (typeof target?.setMaxListeners === "function") {
      target.setMaxListeners(n);
    }
  }
}

export const defaultMaxListeners = 10;

EventEmitter.EventEmitter = EventEmitter;
EventEmitter.once = once;
EventEmitter.getEventListeners = getEventListeners;
EventEmitter.setMaxListeners = setMaxListeners;

export default EventEmitter;
