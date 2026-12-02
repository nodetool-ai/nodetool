// Minimal console shim forwarding warnings/errors to __exp.log.

export function installConsole(target = globalThis) {
  if (typeof target.console === "object" && target.console !== null) return;
  const emit = (level, args) => {
    if (typeof target.__exp?.log !== "function") return;
    const text = args
      .map((a) => {
        if (typeof a === "string") return a;
        try {
          return JSON.stringify(a);
        } catch {
          return String(a);
        }
      })
      .join(" ");
    target.__exp.log(`[${level}] ${text}`);
  };
  target.console = {
    log: (...a) => emit("log", a),
    info: (...a) => emit("info", a),
    warn: (...a) => emit("warn", a),
    error: (...a) => emit("error", a),
    debug: () => {}
  };
}
