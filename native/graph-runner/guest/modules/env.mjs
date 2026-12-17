// The globals a service module sees beyond QuickJS-ng: timers, Intl,
// structuredClone and a console over the host log. Unlike the job guest's
// env/index.mjs it installs no media, canvas or process globals. Import it first.
import { installIntl } from "../env/intl.mjs";
import { installStructuredClone } from "../env/structured-clone.mjs";
import * as timers from "../host/timers.mjs";

for (const name of ["setTimeout", "setInterval", "setImmediate", "clearTimeout", "clearInterval", "clearImmediate"]) {
  if (typeof globalThis[name] !== "function") {
    Object.defineProperty(globalThis, name, { value: timers[name], writable: true, configurable: true, enumerable: true });
  }
}
installIntl(globalThis);
installStructuredClone(globalThis);

// The logger of @nodetool-ai/config writes through console, which a module
// instance does not have. Without it a warning on a failure path throws
// "console is not defined" and replaces the failure it describes.
if (typeof globalThis.console === "undefined" && typeof globalThis.__host?.log === "function") {
  const line = (level) => (...args) => globalThis.__host.log(level, args.map((arg) => String(arg)).join(" "));
  globalThis.console = { log: line("info"), info: line("info"), debug: line("debug"), warn: line("warn"), error: line("error") };
}
