// The globals a service module sees beyond QuickJS-ng: timers, Intl and
// structuredClone. Unlike the job guest's env/index.mjs it installs no
// media, canvas or process globals. Import it first.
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
