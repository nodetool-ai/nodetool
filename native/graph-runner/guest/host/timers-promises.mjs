// node:timers/promises over the guest timers, honoring AbortSignal.

function abortReason(signal) {
  if (signal?.reason !== undefined) return signal.reason;
  if (typeof globalThis.DOMException === "function") {
    return new globalThis.DOMException("The operation was aborted", "AbortError");
  }
  return Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
}

export function setTimeout(delay = 1, value, options = {}) {
  const signal = options?.signal;
  if (signal?.aborted) return Promise.reject(abortReason(signal));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      globalThis.clearTimeout(id);
      reject(abortReason(signal));
    };
    const id = globalThis.setTimeout(() => {
      signal?.removeEventListener?.("abort", onAbort);
      resolve(value);
    }, delay);
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

export function setImmediate(value, options = {}) {
  const signal = options?.signal;
  if (signal?.aborted) return Promise.reject(abortReason(signal));
  return new Promise((resolve, reject) => {
    const schedule = typeof globalThis.setImmediate === "function"
      ? (fn) => globalThis.setImmediate(fn)
      : (fn) => globalThis.setTimeout(fn, 0);
    const cancel = typeof globalThis.clearImmediate === "function"
      ? (id) => globalThis.clearImmediate(id)
      : (id) => globalThis.clearTimeout(id);
    const onAbort = () => {
      cancel(id);
      reject(abortReason(signal));
    };
    const id = schedule(() => {
      signal?.removeEventListener?.("abort", onAbort);
      resolve(value);
    });
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

export async function* setInterval(delay = 1, value, options = {}) {
  const signal = options?.signal;
  if (signal?.aborted) throw abortReason(signal);
  for (;;) {
    await setTimeout(delay, undefined, { signal });
    yield value;
  }
}

export default { setTimeout, setImmediate, setInterval };
