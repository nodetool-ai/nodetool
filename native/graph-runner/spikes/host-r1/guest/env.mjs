// guest/env/index.mjs without canvas, media and WebAssembly, and with the
// real process id that the folder lock file records (required change 2).
import { Buffer } from "buffer/";
import { randomUUID } from "../../../guest/host/crypto.mjs";
import { installIcu } from "../../../guest/env/icu.mjs";
import "../../../guest/env/url.mjs";
import { installProcess } from "../../../guest/host/process.mjs";
import { installIntl } from "../../../guest/env/intl.mjs";
import { installStructuredClone } from "../../../guest/env/structured-clone.mjs";
import * as timers from "../../../guest/host/timers.mjs";

for (const name of ["setTimeout", "setInterval", "setImmediate", "clearTimeout", "clearInterval", "clearImmediate"]) {
  globalThis[name] ??= timers[name];
}
globalThis.Buffer ??= Buffer;
installIntl(globalThis);
installStructuredClone(globalThis);
installProcess(globalThis);
installIcu(globalThis);
globalThis.crypto ??= { randomUUID };
const virtual = globalThis.process;
const real = { pid: globalThis.__spike?.pid?.(), kill: (pid) => globalThis.__spike.alive(pid) };
globalThis.process = new Proxy({}, {
  get: (_, name) => (name in real ? real[name] : virtual[name]),
  has: (_, name) => name in real || name in virtual
});
