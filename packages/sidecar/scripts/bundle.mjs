// Builds the sidecar program: entry ES module `dist/sidecar.mjs` plus lazy
// split chunks `dist/sidecar-*.mjs` for the Node version of .nvmrc, and its
// esbuild metafile `dist/sidecar.meta.json`, which `npm run check:bundle`
// reads. A native addon import resolves to a module that throws when used, so
// the sidecar ships no .node file (sidecar.md R4).
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

import { nativeAddonStubs } from "./guard.mjs";

const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(PACKAGE_DIR, "..", "..");
const DIST_DIR = join(PACKAGE_DIR, "dist");
export const BUNDLE = join(DIST_DIR, "sidecar.mjs");
export const METAFILE = join(DIST_DIR, "sidecar.meta.json");
/** The names of the data files and split chunks staged beside the entry, for stage-sidecar.sh. */
export const ASSET_LIST = join(DIST_DIR, "sidecar-assets.json");

const nodeVersion = readFileSync(join(REPO, ".nvmrc"), "utf8").trim().replace(/^v/, "");

function removeStaleChunks() {
  if (!existsSync(DIST_DIR)) return;
  for (const name of readdirSync(DIST_DIR)) {
    if (name.startsWith("sidecar-") && name.endsWith(".mjs")) {
      rmSync(join(DIST_DIR, name), { force: true });
    }
  }
}

export async function bundle() {
  mkdirSync(DIST_DIR, { recursive: true });
  removeStaleChunks();
  const result = await build({
    entryPoints: { sidecar: join(PACKAGE_DIR, "src", "bin.ts") },
    outdir: DIST_DIR,
    entryNames: "[name]",
    chunkNames: "sidecar-[name]-[hash]",
    outExtension: { ".js": ".mjs" },
    bundle: true,
    splitting: true,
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
    plugins: [nativeAddonStubs()]
  });
  writeFileSync(METAFILE, JSON.stringify(result.metafile));
  const chunkFiles = Object.keys(result.metafile.outputs)
    .map((outputPath) => basename(outputPath))
    .filter((name) => name !== "sidecar.mjs" && name.endsWith(".mjs"))
    .sort();
  await stageAssets(chunkFiles);
  return result.metafile;
}

/**
 * The provider data files loadPackageAssetJson reads (model manifests, the
 * Comfy GPU catalog, the preset catalog). In the bundle it finds each beside
 * the importer, so they are copied next to dist/sidecar.mjs from the
 * registry of packages/config (PACKAGE_RUNTIME_ASSETS).
 */
export function isSidecarAsset(asset) {
  return (
    asset.path.endsWith("-manifest.json") ||
    asset.path.endsWith("comfy-gpu-catalog.json") ||
    asset.path === "preset-catalog.json" ||
    asset.path === "render3d-page.js"
  );
}

async function stageAssets(chunkFiles = []) {
  const registry = join(REPO, "packages", "config", "dist", "package-asset-registry.js");
  if (!existsSync(registry)) throw new Error(`no ${registry}: build packages/config first`);
  const { PACKAGE_RUNTIME_ASSETS } = await import(pathToFileURL(registry).href);
  const { stagePackageAssets } = await import(pathToFileURL(join(REPO, "scripts", "lib", "stage-package-assets.mjs")).href);
  const assets = PACKAGE_RUNTIME_ASSETS.filter(isSidecarAsset);
  const root = (pkg) => {
    const dir = join(REPO, "node_modules", pkg);
    return existsSync(join(dir, "package.json")) ? dir : null;
  };
  await stagePackageAssets(assets, DIST_DIR, root);
  const staged = [...assets.map((asset) => basename(asset.path)), ...chunkFiles].sort();
  writeFileSync(ASSET_LIST, JSON.stringify(staged, null, 2) + "\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await bundle();
}
