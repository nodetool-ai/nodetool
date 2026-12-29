// node:timers/promises over the guest timers, honoring AbortSignal with
// Node-compatible AbortError rejections and drift-free repeating intervals.
import { createAbortError } from "./events.mjs";

export function setTimeout(delay = 1, value, options = {}) {
  const signal = options?.signal;
  if (signal?.aborted) return Promise.reject(createAbortError(signal));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      globalThis.clearTimeout(id);
      reject(createAbortError(signal));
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
  if (signal?.aborted) return Promise.reject(createAbortError(signal));
  return new Promise((resolve, reject) => {
    const schedule = typeof globalThis.setImmediate === "function"
      ? (fn) => globalThis.setImmediate(fn)
      : (fn) => globalThis.setTimeout(fn, 0);
    const cancel = typeof globalThis.clearImmediate === "function"
      ? (id) => globalThis.clearImmediate(id)
      : (id) => globalThis.clearTimeout(id);
    const onAbort = () => {
      cancel(id);
      reject(createAbortError(signal));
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
  if (signal?.aborted) throw createAbortError(signal);

  let pendingTicks = 0;
  let aborted = false;
  let waitingResolve = null;
  let waitingReject = null;

  const stopTimer = () => {
    if (timerId !== null) {
      globalThis.clearInterval(timerId);
      timerId = null;
    }
    signal?.removeEventListener?.("abort", onAbort);
  };

  const onAbort = () => {
    aborted = true;
    stopTimer();
    if (waitingReject) {
      const reject = waitingReject;
      waitingResolve = null;
      waitingReject = null;
      reject(createAbortError(signal));
    }
  };

  let timerId = globalThis.setInterval(() => {
    if (aborted) return;
    if (waitingResolve) {
      const resolve = waitingResolve;
      waitingResolve = null;
      waitingReject = null;
      resolve();
    } else {
      pendingTicks += 1;
    }
  }, delay);

  signal?.addEventListener?.("abort", onAbort, { once: true });

  try {
    for (;;) {
      if (aborted || signal?.aborted) {
        throw createAbortError(signal);
      }
      if (pendingTicks > 0) {
        pendingTicks -= 1;
      } else {
        await new Promise((resolve, reject) => {
          if (aborted || signal?.aborted) {
            reject(createAbortError(signal));
            return;
          }
          waitingResolve = resolve;
          waitingReject = reject;
        });
      }
      if (aborted || signal?.aborted) {
        throw createAbortError(signal);
      }
      yield value;
    }
  } finally {
    stopTimer();
  }
}

export default { setTimeout, setImmediate, setInterval };
