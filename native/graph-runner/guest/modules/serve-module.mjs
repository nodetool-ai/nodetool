// The guest half of the service-module protocol (service-modules.md 4.2).
// The Host calls __module.manifest/start/cancel. The guest answers through
// __host.emit and exactly one __host.end per call.

const CODES = new Set(["NotGranted", "Conflict", "Invalid", "Unauthorized", "Cancelled", "Unsupported", "NotFound", "Internal"]);

function errorOf(error, aborted) {
  if (aborted) return { code: "Cancelled", message: "the call was cancelled" };
  const code = CODES.has(error?.code) ? error.code : "Internal";
  const out = { code, message: String(error?.message ?? error) };
  if (typeof error?.status === "number") out.status = error.status;
  if (Array.isArray(error?.issues)) out.issues = error.issues;
  return out;
}

/** A signal that works without a global AbortController. */
function signalPair() {
  if (typeof AbortController === "function") {
    const controller = new AbortController();
    return { signal: controller.signal, abort: () => controller.abort() };
  }
  const listeners = [];
  const signal = { aborted: false, addEventListener: (_t, fn) => listeners.push(fn), removeEventListener() {} };
  return { signal, abort: () => { if (signal.aborted) return; signal.aborted = true; for (const fn of listeners) fn(); } };
}

export function serveModule(module, env) {
  const open = new Map();
  const host = globalThis.__host;
  globalThis.__module = {
    manifest: () => JSON.stringify(module.manifest),
    start(callId, procedure, callerText, payload) {
      const { signal, abort } = signalPair();
      open.set(callId, abort);
      const end = (result) => {
        if (!open.delete(callId)) return;
        host.end(callId, JSON.stringify(result));
      };
      const proc = module.procedures[procedure];
      if (!proc) return end({ ok: false, error: { code: "Unsupported", message: `no procedure ${procedure}` } });
      let input;
      try {
        input = typeof payload === "string" ? JSON.parse(payload || "null") : payload;
      } catch (error) {
        return end({ ok: false, error: { code: "Invalid", message: `the input is not JSON: ${error.message}` } });
      }
      const ctx = {
        callId,
        signal,
        caller: JSON.parse(callerText),
        emit: (item) => { if (!signal.aborted) host.emit(callId, JSON.stringify(item)); },
        log: (level, message) => host.log(level, `${module.manifest.name}.${procedure} ${callId}: ${message}`),
        now: () => Date.now()
      };
      Promise.resolve()
        .then(() => proc.run(input, ctx, env))
        .then(
          (value) => end(signal.aborted ? { ok: false, error: errorOf(null, true) } : { ok: true, value: value ?? null }),
          (error) => end({ ok: false, error: errorOf(error, signal.aborted) })
        );
    },
    cancel(callId) {
      open.get(callId)?.();
    }
  };
}
