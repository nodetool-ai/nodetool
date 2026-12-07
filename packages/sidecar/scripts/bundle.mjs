// Builds the sidecar program: one ES module, dist/sidecar.mjs, for the Node
// version of .nvmrc, and its esbuild metafile, dist/sidecar.meta.json, which
// `npm run check:bundle` reads. A native addon import resolves to a module
// that throws when used, so the sidecar ships no .node file (sidecar.md R4).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

import { LOAD_FAILING, NATIVE_ADDONS } from "./guard.mjs";

const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(PACKAGE_DIR, "..", "..");
export const BUNDLE = join(PACKAGE_DIR, "dist", "sidecar.mjs");
export const METAFILE = join(PACKAGE_DIR, "dist", "sidecar.meta.json");
/** The names of the data files staged beside the bundle, for scripts/stage-sidecar.sh. */
export const ASSET_LIST = join(PACKAGE_DIR, "dist", "sidecar-assets.json");

const nodeVersion = readFileSync(join(REPO, ".nvmrc"), "utf8").trim().replace(/^v/, "");

/** The module an addon import resolves to: a proxy that throws at every use. */
function throwingModule(name) {
  return `
    const fail = () => { throw new Error("not available in the sidecar: " + ${name}); };
    const proxy = new Proxy(fail, {
      get(_target, prop) {
        if (prop === "__esModule") return false;
        if (prop === "default") return proxy;
        if (prop === Symbol.toPrimitive || prop === "then") return undefined;
        return new Proxy(fail, { apply: fail, construct: fail, get: fail });
      },
      apply: fail,
      construct: fail
    });
    module.exports = proxy;`;
}

/** An optional addon its importer loads in a try block: the load itself fails, and the importer falls back. */
function failingLoad(name) {
  return `throw new Error("not available in the sidecar: " + ${name});`;
}

const addons = {
  name: "native-addons",
  setup(b) {
    b.onResolve({ filter: /.*/ }, (args) => {
      const name = args.path;
      const root = name.startsWith("@") ? name.split("/").slice(0, 2).join("/") : name.split("/")[0];
      if (NATIVE_ADDONS.has(root) || LOAD_FAILING.has(root) || name.endsWith(".node")) {
        return { path: name, namespace: "native-addon" };
      }
      return undefined;
    });
    b.onLoad({ filter: /.*/, namespace: "native-addon" }, (args) => {
      const name = JSON.stringify(args.path);
      const root = args.path.startsWith("@") ? args.path.split("/").slice(0, 2).join("/") : args.path.split("/")[0];
      return { loader: "js", contents: LOAD_FAILING.has(root) ? failingLoad(name) : throwingModule(name) };
    });
  }
};

export async function bundle() {
  mkdirSync(dirname(BUNDLE), { recursive: true });
  const result = await build({
    entryPoints: [join(PACKAGE_DIR, "src", "bin.ts")],
    outfile: BUNDLE,
    bundle: true,
    format: "esm",
    platform: "node",
    target: `node${nodeVersion}`,
    // Workspace packages resolve to their sources, as in a development run.
    conditions: ["nodetool-dev", "import", "default"],
    mainFields: ["module", "main"],
    banner: {
      js: 'import { createRequire as __sidecarRequire } from "node:module"; const require = __sidecarRequire(import.meta.url);'
    },
    metafile: true,
    minifySyntax: true,
    legalComments: "none",
    logLevel: "warning",
    plugins: [addons]
  });
  writeFileSync(METAFILE, JSON.stringify(result.metafile));
  await stageAssets();
  return result.metafile;
}

/**
 * The provider data files loadPackageAssetJson reads (model manifests, the
 * Comfy GPU catalog, the preset catalog). In the bundle it finds each beside
 * the importer, so they are copied next to dist/sidecar.mjs from the
 * registry of packages/config (PACKAGE_RUNTIME_ASSETS).
 */
export function isSidecarAsset(asset) {
  return asset.path.endsWith("-manifest.json") || asset.path.endsWith("comfy-gpu-catalog.json") || asset.path === "preset-catalog.json";
}

async function stageAssets() {
  const registry = join(REPO, "packages", "config", "dist", "package-asset-registry.js");
  if (!existsSync(registry)) throw new Error(`no ${registry}: build packages/config first`);
  const { PACKAGE_RUNTIME_ASSETS } = await import(pathToFileURL(registry).href);
  const { stagePackageAssets } = await import(pathToFileURL(join(REPO, "scripts", "lib", "stage-package-assets.mjs")).href);
  const assets = PACKAGE_RUNTIME_ASSETS.filter(isSidecarAsset);
  const root = (pkg) => {
    const dir = join(REPO, "node_modules", pkg);
    return existsSync(join(dir, "package.json")) ? dir : null;
  };
  await stagePackageAssets(assets, dirname(BUNDLE), root);
  writeFileSync(ASSET_LIST, JSON.stringify(assets.map((asset) => basename(asset.path)).sort(), null, 2) + "\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await bundle();
}
