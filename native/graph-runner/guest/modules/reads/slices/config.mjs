// The part of @nodetool-ai/config that the bundled models use. The guest's
// full config shim reaches the file system and URL polyfills.
const write = (level, name, message) => globalThis.__host?.log?.(level, `${name}: ${message}`);

export function createLogger(name) {
  return {
    debug: () => {},
    info: (message) => write("info", name, message),
    warn: (message) => write("warn", name, message),
    error: (message) => write("error", name, message),
    child: () => createLogger(name)
  };
}
export { redactPrivateKeys } from "../../../../../../packages/config/dist/trace-redaction.js";
