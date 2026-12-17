// The globals of the write instance: the module globals, Buffer, a process
// with the real id that the folder lock file records, and crypto.randomUUID.
import { Buffer } from "buffer/";
import "../env.mjs";
import { installProcess } from "../../host/process.mjs";

const folders = globalThis.__host.folders;
globalThis.Buffer ??= Buffer;
installProcess(globalThis);
const virtual = globalThis.process;
const real = {
  pid: folders.pid(),
  platform: folders.platform(),
  kill(pid, signal) {
    if (signal !== 0 && signal !== undefined) throw Object.assign(new Error("only signal 0 is allowed"), { code: "EPERM" });
    if (!folders.alive(pid)) throw Object.assign(new Error(`kill ESRCH ${pid}`), { code: "ESRCH" });
    return true;
  }
};
globalThis.process = new Proxy(virtual, {
  get: (target, name) => (name in real ? real[name] : target[name]),
  has: (target, name) => name in real || name in target
});
globalThis.crypto ??= {};
globalThis.crypto.randomUUID ??= () => folders.randomUUID();
