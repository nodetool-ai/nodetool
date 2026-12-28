// Guest provider for @nodetool-ai/config: combines host-confined guest shims
// with pure config helpers from the real package (trace redaction, setting
// catalog, package manifest schema, and logger hook).
import * as fsMod from "./fs.mjs";
import * as fsPromisesMod from "./fs-promises.mjs";
import * as pathMod from "./path.mjs";
import * as osMod from "./os.mjs";
import * as urlMod from "./url.mjs";
import * as eventsMod from "./events.mjs";
import * as streamMod from "./stream.mjs";
import * as streamPromisesMod from "./stream-promises.mjs";
import * as streamWebMod from "../env/streams.mjs";
import * as zlibMod from "./zlib.mjs";
import * as cryptoMod from "./crypto.mjs";
import * as timersPromisesMod from "./timers-promises.mjs";

export {
  createTraceTextRedactor,
  redactPrivateKeys,
  redactTraceText
} from "guest-real:@nodetool-ai/config/trace-redaction.js";
export {
  settingCatalog,
  settingDefinition
} from "guest-real:@nodetool-ai/config/setting-catalog.js";
export {
  packageManifestSchema
} from "guest-real:@nodetool-ai/config/optional-modules.js";

let logHook = null;
let invokingHook = false;

export function setLogHook(hook) {
  logHook = typeof hook === "function" ? hook : null;
}

function write(level, name, message, args) {
  let msg = message;
  let rest = args;
  if (logHook && !invokingHook) {
    invokingHook = true;
    try {
      const output = logHook({ level, source: name, message: msg, args: rest });
      msg = output.message;
      rest = [...output.args];
    } catch {
      msg = "Log recording failed";
      rest = [];
    } finally {
      invokingHook = false;
    }
  }
  const extra =
    rest.length === 0
      ? ""
      : rest.length === 1
        ? ` ${JSON.stringify(rest[0])}`
        : ` ${rest.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")}`;
  globalThis.__host?.log(level, `${name} | ${msg}${extra}`);
}

export function createLogger(name) {
  return {
    debug: (message, ...args) => {
      if (logHook) write("debug", name, message, args);
    },
    info: (message, ...args) => write("info", name, message, args),
    warn: (message, ...args) => write("warn", name, message, args),
    error: (message, ...args) => write("error", name, message, args),
    child: () => createLogger(name)
  };
}

// The guest has no process environment unless the host provides one.
const guestEnv = () => globalThis.process?.env ?? {};

export const IS_NODE = false;

export function getEnv(key) {
  return guestEnv()[key];
}

export function safeProcessEnv() {
  return guestEnv();
}

export function safeProcessPlatform() {
  return "";
}

// Read by @nodetool-ai/models at load time (storage-maintenance.ts).
export function isAutomaticStorageCleanupEnabled(env = guestEnv()) {
  const value = env.NODETOOL_STORAGE_AUTO_CLEANUP?.trim().toLowerCase();
  return value === "1" || value === "true";
}

// SQLite database paths, inside the directory the host grants for database files.
function sqlitePath(file) {
  const dir = globalThis.__host?.sqlite?.directory?.();
  return dir ? `${dir.replace(/\/+$/, "")}/${file}` : ":memory:";
}
export const getDefaultDbPath = () => guestEnv().DB_PATH ?? sqlitePath("nodetool.sqlite3");
export const getDefaultVectorstoreDbPath = () => guestEnv().VECTORSTORE_DB_PATH ?? sqlitePath("vectorstore.db");

const builtins = {
  fs: () => fsMod.default,
  "fs/promises": () => fsPromisesMod.default,
  path: () => pathMod.default,
  os: () => osMod.default,
  url: () => urlMod.default,
  events: () => eventsMod.default,
  stream: () => streamMod.default,
  "stream/promises": () => streamPromisesMod.default,
  "stream/web": () => streamWebMod.default,
  zlib: () => zlibMod.default,
  crypto: () => cryptoMod.default,
  "timers/promises": () => timersPromisesMod.default
};

export function getNodeBuiltinSync(name) {
  const load = builtins[String(name).replace(/^node:/, "")];
  return load ? load() : null;
}

export async function importNodeBuiltin(name) {
  return getNodeBuiltinSync(name);
}

// Package assets a module reads at load time are inlined by guest/build.mjs.
export function loadPackageAssetJson(ref) {
  throw new Error(`Package asset ${ref.pkg}/${ref.path} requested on a non-Node runtime.`);
}

// Hidden server imports stay unavailable unless explicitly registered by the guest host.
export async function importHidden(specifier) {
  const load = globalThis.__guestImports?.[specifier];
  return typeof load === "function" ? await load() : null;
}

export const importOptionalModule = importHidden;

// The guest runs one owner's graph and never serves the cloud's users.
export function registerUserCredentialKey() {}
export const mayUseServerCredential = () => true;
export const isSharedServer = () => false;
