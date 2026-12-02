// The guest changes the service bundle needs, applied to the in-memory module
// contract and to module resolution. No file under guest/ changes.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MODULES } from "../../guest/module-contract.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const spike = (file) => `../spikes/host-r1/guest/${file}`;
const impl = (file, names) => Object.fromEntries(names.map((n) => [n, { kind: "guest-impl", file: spike(file) }]));

export function apply() {
  MODULES["node:async_hooks"] = { provider: spike("async-hooks.mjs"), wrap: true, exports: impl("async-hooks.mjs", ["AsyncLocalStorage", "default"]) };
  MODULES["node:os"] = { provider: spike("os.mjs"), wrap: true, exports: impl("os.mjs", ["homedir", "hostname", "platform", "tmpdir", "uptime", "type", "default"]) };
  MODULES["node:fs/promises"] = {
    provider: spike("fs-promises.mjs"),
    wrap: true,
    exports: impl("fs-promises.mjs", ["access", "constants", "copyFile", "default", "link", "lstat", "mkdir", "mkdtemp", "open", "readFile", "readdir", "readlink", "realpath", "rename", "rm", "rmdir", "stat", "unlink", "writeFile"])
  };
  MODULES["node:timers/promises"] = { provider: spike("timers-promises.mjs"), wrap: true, exports: impl("timers-promises.mjs", ["setTimeout", "default"]) };
  MODULES["node:crypto"] = { provider: spike("crypto.mjs"), wrap: true, exports: { ...MODULES["node:crypto"].exports, ...impl("crypto.mjs", ["createHash", "createHmac", "randomBytes", "randomUUID", "default"]) } };
  MODULES["@nodetool-ai/storage"] = {
    provider: spike("storage.mjs"),
    exports: { ...MODULES["@nodetool-ai/storage"].exports, ...impl("storage.mjs", ["assetKeyCandidates", "assetKeyOwner", "assetObjectKey", "normalizeStorageKey", "setAssetFolderPathLookup"]) }
  };
  MODULES["@nodetool-ai/runtime"] = {
    provider: spike("runtime.mjs"),
    exports: impl("runtime.mjs", ["NestedFolders", "RESERVED_WORKSPACE_DIR", "WorkspaceFolderCheckError", "WorkspacePathError", "WorkspaceReservedPathError", "getProjectFolderResolver", "isReservedWorkspaceKey", "setProjectFolderResolver"]),
    rest: { kind: "unavailable", reason: "server-only", note: "not part of the service guest" }
  };
}

const packages = join(here, "..", "..", "..", "..", "packages");
const dist = (pkg, file) => join(packages, pkg.split("/")[1], "dist", file);
/** Server modules the save and the load need, taken from their real dist files. */
const SPIKE = {
  "document-refs": dist("@nodetool-ai/websocket", "lib/document-refs.js"),
  "document-access": dist("@nodetool-ai/websocket", "lib/document-access.js"),
  "document-save-rules": dist("@nodetool-ai/websocket", "lib/document-save-rules.js"),
  workspace: join(here, "guest", "workspace.mjs")
};

const LEAN = /packages[\\/](protocol|timeline|models|models-core|app-runtime|game-runtime|security|security-core|document-services)[\\/]dist[\\/]/;
/** Modules left out of the service bundle: reaching one fails. */
const LEFT_OUT = new Set(["postgres", "@1password/sdk", "drizzle-orm/postgres-js"]);

export function plugins() {
  const agentsImport = process.env.SPIKE_FILE_IMPORT === "1";
  return [{
    name: "host-r1",
    setup(b) {
      // asset-services is "server-only" as a whole in the table. The folder
      // lock lives in it, so the real modules load, without the media ones.
      b.onResolve({ filter: /^@nodetool-ai\/asset-services\// }, (args) => ({
        path: dist("@nodetool-ai/asset-services", `${args.path.split("/").slice(2).join("/").replace(/\.js$/, "")}.js`)
      }));
      b.onResolve({ filter: /^\.\/(asset-duration|thumbnail|storage)\.js$/ }, (args) =>
        /asset-services[\\/]dist/.test(args.importer) ? { path: args.path, namespace: "host-r1-out" } : undefined
      );
      // Alternative: a module of these packages that nothing imports from is
      // left out, which is what "sideEffects": false in their manifests does.
      if (process.env.SPIKE_LEAN === "1") {
        b.onResolve({ filter: /.*/ }, async (args) => {
          if (args.pluginData === "lean" || args.kind === "entry-point") return undefined;
          const r = await b.resolve(args.path, { kind: args.kind, importer: args.importer, resolveDir: args.resolveDir, namespace: args.namespace, pluginData: "lean" });
          if (r.errors.length || !LEAN.test(r.path)) return r.errors.length ? undefined : { ...r, pluginData: r.pluginData === "lean" ? undefined : r.pluginData };
          return { path: r.path, namespace: r.namespace, sideEffects: false };
        });
      }
      // Alternative B: the set function tests each key with two regular
      // expressions. Documents repeat a few hundred keys, so it remembers them.
      if (process.env.SPIKE_REFS === "1") {
        b.onLoad({ filter: /protocol[\\/]dist[\\/]closure\.js$/ }, (args) => {
          const source = readFileSync(args.path, "utf8");
          const out = source.replace("ASSET_ID_KEY.test(key)", "known(idKeys, ASSET_ID_KEY, key)").replace("BY_ASSET_ID_KEY.test(key)", "known(byIdKeys, BY_ASSET_ID_KEY, key)");
          if (out === source) throw new Error("closure.js changed");
          return { contents: `${out}
const idKeys = new Map(), byIdKeys = new Map();
function known(map, pattern, key) {
  let hit = map.get(key);
  if (hit === undefined) { hit = pattern.test(key); if (map.size < 4096) map.set(key, hit); }
  return hit;
}`, loader: "js", resolveDir: dirname(args.path) };
        });
      }
      b.onResolve({ filter: /^spike:/ }, (args) => {
        const name = args.path.slice(6);
        return name === "stripped-paths" ? { path: name, namespace: "host-r1-slice" } : { path: SPIKE[name] };
      });
      // collectStrippedPaths is in the timeline validator, which imports the
      // compositor. The function is sliced out of the real file.
      b.onLoad({ filter: /.*/, namespace: "host-r1-slice" }, () => {
        const source = readFileSync(dist("@nodetool-ai/execution", "timeline-debug/validate.js"), "utf8");
        const slice = (name) => new RegExp(`^(?:export )?function ${name}\\([\\s\\S]*?^}`, "m").exec(source)?.[0];
        const walk = slice("collectStrippedPaths");
        const record = slice("isRecord") ?? "const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);";
        if (!walk) throw new Error("collectStrippedPaths moved");
        return { contents: `${record}\n${walk}`, loader: "js" };
      });
      b.onResolve({ filter: /.*/ }, (args) => {
        if (LEFT_OUT.has(args.path)) return { path: args.path, namespace: "host-r1-out" };
        if (!agentsImport && args.path === "@nodetool-ai/agents/timeline-document-save") return { path: args.path, namespace: "host-r1-out" };
        return undefined;
      });
      b.onLoad({ filter: /.*/, namespace: "host-r1-out" }, (args) => ({
        contents: `module.exports = new Proxy({}, { get(t, name) { if (name === "__esModule") return false; return () => { throw new Error("service guest: ${args.path}." + String(name) + " is left out"); }; } });`,
        loader: "js"
      }));
    }
  }];
}
