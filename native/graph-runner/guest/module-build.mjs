// The one build library for guest bundles: the job guest (guest/build.mjs)
// and the service modules of docs/plans/native-apps/service-modules.md.
//
//   guestBuildOptions()   the esbuild options every guest bundle shares.
//   jobGuestPlugins()     the capability plugins of the job guest, ahead of
//                         its profile's own plugins.
//   buildServiceModule()  bundles one service module under the module
//                         contract and its slice table, checks its needs
//                         against the contract, writes <name>.js,
//                         <name>.manifest.json and, with a compiler,
//                         <name>.bin.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { bundleAssetPlugins } from "./bundle-assets-build.mjs";
import { ModuleGraph } from "./contract-analysis.mjs";
import { hostModulesPlugin } from "./host-modules.mjs";
import { imageNodePlugin } from "./host/image-node-plugin.mjs";
import { capabilityPlugins } from "./host/plugins.mjs";
import { MODULES } from "./module-contract.mjs";
import { checkContract, contractKey, contractPlugin } from "./module-contract-build.mjs";
import { providerCapabilitiesPlugin } from "./provider-capabilities-plugin.mjs";
import { lazyTextEncodingBanner } from "./text-encoding-banner.mjs";

const guestDir = dirname(fileURLToPath(import.meta.url));

export const HOST_API = 1;

/**
 * The contract specifiers each need depends on. `fetch` and `publicFetch`
 * use the guest's global fetch (host/fetch.mjs), which every bundle has.
 */
export const NEED_SPECIFIERS = {
  db: ["better-sqlite3"],
  folders: ["node:fs", "node:fs/promises"],
  fetch: [],
  publicFetch: [],
  sandbox: ["@nodetool-ai/agents/js-sandbox"],
  spawn: ["node:child_process"]
};

/**
 * The slice table: per module name, the imports that resolve to a guest file
 * (relative to guest/) in place of the real code. A key is a bare specifier,
 * or a repository path under packages/ that replaces the file wherever a
 * relative import reaches it. An export that a slice lacks fails the build.
 */
export const SLICES = {
  reads: {
    "@nodetool-ai/models": "modules/reads/slices/models.mjs",
    "@nodetool-ai/protocol": "modules/reads/slices/protocol.mjs",
    "@nodetool-ai/config": "modules/reads/slices/config.mjs",
    "node:fs": "modules/reads/slices/no-fs.mjs",
    postgres: "modules/reads/slices/no-postgres.mjs",
    "drizzle-orm/postgres-js": "modules/reads/slices/no-postgres.mjs",
    "packages/models/dist/schema-pg/index.js": "modules/reads/slices/no-postgres.mjs",
    "packages/models/dist/migrations/index.js": "modules/reads/slices/no-migrations.mjs",
    "packages/models/dist/migrations/versions.js": "modules/reads/slices/no-migrations.mjs",
    "packages/models/dist/migrations/sqlite-baseline.js": "modules/reads/slices/no-migrations.mjs"
  },
  documents: {
    "@nodetool-ai/models": "modules/documents/slices/models.mjs",
    "@nodetool-ai/config": "modules/documents/slices/config.mjs",
    "@nodetool-ai/runtime": "modules/documents/slices/runtime.mjs",
    "@nodetool-ai/storage": "modules/documents/slices/storage.mjs",
    "node:async_hooks": "modules/documents/slices/async-hooks.mjs",
    "node:timers/promises": "modules/documents/slices/timers-promises.mjs",
    "node:os": "modules/documents/slices/os.mjs",
    "node:crypto": "modules/documents/slices/crypto.mjs",
    "node:fs/promises": "modules/documents/slices/fs-promises.mjs",
    "text-encoding": "modules/documents/slices/text-encoding.mjs",
    "@nodetool-ai/agents/timeline-document-save": "modules/documents/slices/no-agents.mjs",
    "@nodetool-ai/agents/workflow-graph-save": "modules/documents/slices/no-agents.mjs",
    "@nodetool-ai/agents/sketch-render": "modules/documents/slices/no-agents.mjs",
    "@nodetool-ai/execution/js-script-debug": "modules/documents/slices/no-agents.mjs",
    // The folder lock and the project folder lookup are the real modules. The
    // contract table marks asset-services server-only for its media modules.
    "@nodetool-ai/asset-services/project-asset": "../../../packages/asset-services/dist/project-asset.js",
    "@nodetool-ai/asset-services/project-asset-file": "../../../packages/asset-services/dist/project-asset-file.js",
    "packages/asset-services/dist/asset-duration.js": "modules/documents/slices/no-media.mjs",
    "packages/asset-services/dist/thumbnail.js": "modules/documents/slices/no-media.mjs",
    "packages/asset-services/dist/storage.js": "modules/documents/slices/no-media.mjs",
    postgres: "modules/reads/slices/no-postgres.mjs",
    "drizzle-orm/postgres-js": "modules/reads/slices/no-postgres.mjs",
    "packages/models/dist/schema-pg/index.js": "modules/reads/slices/no-postgres.mjs",
    "packages/models/dist/migrations/index.js": "modules/reads/slices/no-migrations.mjs",
    "packages/models/dist/migrations/versions.js": "modules/reads/slices/no-migrations.mjs",
    "packages/models/dist/migrations/sqlite-baseline.js": "modules/reads/slices/no-migrations.mjs"
  }
};

/** The esbuild options every guest bundle shares. */
export async function guestBuildOptions({ entry, outfile, plugins, logLevel = "warning" }) {
  return {
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    outfile,
    banner: { js: await lazyTextEncodingBanner() },
    write: false,
    metafile: true,
    // Smaller source to parse and keep. Names stay: node code and stack traces read them.
    minifySyntax: true,
    minifyWhitespace: true,
    legalComments: "none",
    plugins,
    logLevel
  };
}

export function jobGuestPlugins() {
  return [providerCapabilitiesPlugin(), imageNodePlugin(), ...capabilityPlugins(), ...bundleAssetPlugins()];
}

/** Each need whose specifier the contract does not provide, with the reason. */
export function unprovidedNeeds(needs) {
  const missing = [];
  for (const [need, value] of Object.entries(needs ?? {})) {
    if (value === undefined || value === false || (Array.isArray(value) && value.length === 0)) continue;
    for (const spec of NEED_SPECIFIERS[need] ?? []) {
      const record = MODULES[contractKey(spec)];
      if (!record?.provider) {
        const why = record?.whole ? ` (${record.whole.reason}: ${record.whole.note})` : "";
        missing.push({ need, specifier: spec, message: `need "${need}" requires ${spec}, which the guest module contract does not provide${why}` });
      }
    }
  }
  return missing;
}

function checkManifest(manifest) {
  const fail = (message) => { throw new Error(`service module ${manifest?.name ?? "?"}: ${message}`); };
  if (typeof manifest?.name !== "string" || !/^[a-z][a-z0-9-]*$/.test(manifest.name)) fail("name must be a lowercase identifier");
  if (!Number.isInteger(manifest.version) || manifest.version < 1) fail("version must be a positive integer");
  if (manifest.hostApi !== HOST_API) fail(`hostApi must be ${HOST_API}`);
  if (!["serial", "concurrent"].includes(manifest.concurrency)) fail('concurrency must be "serial" or "concurrent"');
  for (const need of Object.keys(manifest.needs ?? {})) {
    if (!(need in NEED_SPECIFIERS)) fail(`unknown need "${need}"`);
  }
  const procedures = Object.entries(manifest.procedures ?? {});
  if (procedures.length === 0) fail("it has no procedures");
  for (const [name, p] of procedures) {
    if (!["call", "stream"].includes(p?.shape)) fail(`procedure ${name}: shape must be "call" or "stream"`);
    if (!["read", "write"].includes(p?.effect)) fail(`procedure ${name}: effect must be "read" or "write"`);
  }
  const missing = unprovidedNeeds(manifest.needs);
  if (missing.length) fail(missing.map((m) => m.message).join("; "));
}

const repoDir = join(guestDir, "../../..");

export function slicePlugin(slice) {
  const entries = new Map();
  const files = new Map();
  for (const [key, file] of Object.entries(slice ?? {})) {
    const target = isAbsolute(file) ? file : join(guestDir, file);
    if (key.startsWith("packages/")) files.set(join(repoDir, key), target);
    else entries.set(key, target);
  }
  return {
    name: "service-module-slice",
    setup(b) {
      b.onResolve({ filter: /.*/ }, (args) => {
        if (entries.has(args.path)) return { path: entries.get(args.path) };
        if (args.path.startsWith(".")) {
          const target = files.get(join(args.resolveDir, args.path));
          if (target) return { path: target };
        }
        return undefined;
      });
    }
  };
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/**
 * Builds one service module. `manifest` has the plan's shape: name, version,
 * hostApi, concurrency, needs, procedures ({shape, effect, transaction?}).
 * `compiler` is a nodetool-graph-runner binary for the bytecode step.
 * Returns the paths it wrote.
 */
export async function buildServiceModule({ entry, outDir, manifest, slices = SLICES, compiler }) {
  checkManifest(manifest);
  const outfile = join(outDir, `${manifest.name}.js`);
  const plugins = [slicePlugin(slices[manifest.name]), ...capabilityPlugins(), hostModulesPlugin(), contractPlugin()];
  const result = await build(await guestBuildOptions({ entry, outfile, plugins, logLevel: "silent" }));
  // A slice replaces its specifier, so the contract does not classify it.
  const sliced = new Set(Object.keys(slices[manifest.name] ?? {}));
  const graph = new ModuleGraph(result.metafile, (spec) => !sliced.has(spec) && contractKey(spec) !== null);
  const problems = await checkContract(graph.importedNames(), { complete: false });
  if (problems.length) {
    throw new Error(`service module ${manifest.name}: the guest module contract (guest/module-contract.mjs) does not match the bundle:\n  - ${problems.join("\n  - ")}`);
  }
  const output = result.outputFiles.find((f) => f.path.endsWith(".js"));
  mkdirSync(outDir, { recursive: true });
  writeFileSync(outfile, output.contents);
  const bundle = { sha256: sha256(output.contents) };
  let bytecode = null;
  if (compiler) {
    bytecode = join(outDir, `${manifest.name}.bin`);
    const run = spawnSync(compiler, ["compile", "--bundle", outfile, "--out", bytecode], { encoding: "utf8" });
    if (run.status !== 0) throw new Error(`service module ${manifest.name}: bytecode compile failed: ${run.stderr || run.error}`);
    bundle.bytecodeSha256 = sha256(readFileSync(bytecode));
  }
  const { name, version, hostApi, concurrency, needs = {}, procedures } = manifest;
  const manifestPath = join(outDir, `${name}.manifest.json`);
  writeFileSync(manifestPath, `${JSON.stringify({ name, version, hostApi, concurrency, needs, procedures, bundle }, null, 2)}\n`);
  return { bundle: outfile, manifest: manifestPath, bytecode };
}
