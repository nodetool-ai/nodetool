import { fileURLToPath } from "node:url";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { readFile, readdir } from "node:fs/promises";
import { z } from "zod";
import { readCatalogIndex } from "@nodetool-ai/pack-core/catalog-data";
import { resolveInstalledPack } from "@nodetool-ai/pack-core/installed-resolver";
import { setPackLoaderContext } from "@nodetool-ai/pack-core/loader-context";
import { verifyCliFeature } from "../cli-feature.js";
import { readInstalledPacks, type InstalledPackSnapshot } from "./installed.js";
import { loaderContextForSnapshot } from "./host.js";
import type { NodeCatalogIndex } from "@nodetool-ai/pack-core/types";
import { readInstallTree } from "./install-tree.js";
import { findPackageRoot, hostCopy, isHostShared, packageVersion, resolvePackDependency, within, type PackResolution } from "./resolution.js";

const NODE_SDK_PACKAGE = "@nodetool-ai/node-sdk";
const packageDependencies = z.object({
  dependencies: z.record(z.string(), z.string()).optional(),
  peerDependencies: z.record(z.string(), z.string()).optional()
});
const sdkManifest = z.object({ version: z.string() });
const hiddenLockSchema = z.object({ packages: z.record(z.string(), z.object({ hasInstallScript: z.boolean().optional(), optional: z.boolean().optional() })) });
type VerifyRegistration = (packId: string, registrar: unknown, expectedNodeTypes: readonly string[]) => void;

/**
 * Where each host-shared dependency of an installed package resolves, one line
 * per dependency: `<name> resolved: <path>, version: <version>`.
 */
export async function describeResolvedDependencies(packageRoots: readonly string[], resolution: PackResolution): Promise<string[]> {
  const packNames = new Set(resolution.packNames);
  const sharedNames = new Set(resolution.sharedNames);
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const root of packageRoots) {
    const manifest = packageDependencies.parse(JSON.parse(await readFile(join(root, "package.json"), "utf8")));
    const names = [...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.peerDependencies ?? {})]
      .filter(name => isHostShared(name, packNames, sharedNames) || name.startsWith("@nodetool-ai/")).sort();
    for (const name of names) {
      const resolved = resolvePackDependency(name, root, resolution);
      const key = `${name}\0${resolved ?? ""}`;
      if (seen.has(key)) { continue; }
      seen.add(key);
      if (!resolved) {
        const host = hostCopy(name, resolution);
        lines.push(`${name} resolved: none${host && !host.accepted ? ` (ignored CLI copy ${host.root}, version: ${host.version ?? "unknown"}, expected: ${host.expected ?? "any"})` : ""}`);
        continue;
      }
      const source = within(realpathSync(resolution.projectRoot), resolved) ? "pack project" : "CLI";
      lines.push(`${name} resolved: ${resolved}, version: ${packageVersion(resolved) ?? "unknown"} (${source})`);
    }
  }
  return lines;
}

/** Name an import failure together with the copies its dependencies resolved to. */
async function loadFailure(id: string, packageRoots: readonly string[], resolution: PackResolution | null, cause: unknown): Promise<Error> {
  const message = cause instanceof Error ? cause.message : String(cause);
  const lines = resolution ? await describeResolvedDependencies(packageRoots, resolution).catch(() => []) : [];
  return new Error([`Pack ${id} failed to load: ${message}`, ...lines.map(line => `  ${line}`)].join("\n"), { cause });
}

/** The `.node` binaries of a native addon built by node-gyp, or shipped as prebuilds for this platform. */
async function nativeBinaries(root: string): Promise<string[] | null> {
  try { await readFile(join(root, "binding.gyp")); }
  catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")) { return null; }
    throw error;
  }
  const found: string[] = [];
  for (const directory of [join(root, "build", "Release"), join(root, "build", "Debug"), join(root, "prebuilds", `${process.platform}-${process.arch}`)]) {
    try {
      for (const entry of (await readdir(directory)).sort()) {
        if (entry.endsWith(".node")) { found.push(join(directory, entry)); }
      }
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) { throw error; }
    }
    if (found.length) { break; }
  }
  return found;
}

/**
 * Load the binary of every native addon in the pack project from the copy the
 * resolution rule selects. The installer skips most install scripts, so an
 * addon works only when that copy was built: the CLI's copy, or one the
 * installer rebuilt. An unbuilt addon that only optional dependencies reach is
 * reported and skipped.
 */
export async function verifyNativeBindings(resolution: PackResolution): Promise<string[]> {
  let raw: string;
  try { raw = await readFile(join(resolution.projectRoot, "node_modules", ".package-lock.json"), "utf8"); }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") { return []; }
    throw error;
  }
  const load = createRequire(import.meta.url);
  const lines: string[] = [];
  const checked = new Set<string>();
  for (const [path, entry] of Object.entries(hiddenLockSchema.parse(JSON.parse(raw)).packages)) {
    if (!entry.hasInstallScript || !path.startsWith("node_modules/")) { continue; }
    const name = path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
    const root = resolvePackDependency(name, join(resolution.projectRoot, dirname(path)), resolution);
    if (!root || checked.has(root)) { continue; }
    checked.add(root);
    const binaries = await nativeBinaries(root);
    if (binaries === null) { continue; }
    const version = packageVersion(root) ?? "unknown";
    if (binaries.length === 0) {
      // npm marks a package optional when only optionalDependencies reach it, so its importers handle a failed load.
      if (entry.optional) {
        lines.push(`${name} optional native addon has no built binary, skipped: ${root}, version: ${version}`);
        continue;
      }
      throw new Error(`Native addon ${name} resolved: ${root}, version: ${version} has no built binary. ` +
        "The installer does not run its install script, and the CLI has no copy of the same version.");
    }
    try { load(binaries[0]!); }
    catch (cause) {
      throw new Error(`Native addon ${name} resolved: ${root}, version: ${version} failed to load ${binaries[0]!}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    }
    lines.push(`${name} native binding loaded: ${binaries[0]!}, version: ${version}`);
  }
  return lines;
}

/**
 * Verify selected feature modules without importing a node registry in the
 * lean host. Returns a report of the copies each pack's host-shared
 * dependencies and native addons resolved to.
 */
export async function verifyPackLoads(snapshot: InstalledPackSnapshot, catalog: NodeCatalogIndex, ids: readonly string[]): Promise<string[]> {
  const report: string[] = [];
  const context = loaderContextForSnapshot(snapshot);
  setPackLoaderContext(context);
  const nodePacks: typeof catalog.packs[number][] = [];
  for (const id of ids) {
    const pack = catalog.packs.find(candidate => candidate.id === id);
    if (!pack || !snapshot.packs.some(candidate => candidate.id === id)) { throw new Error(`Load check pack unavailable: ${id}`); }
    if (pack.kind === "cli-feature") {
      const installed = snapshot.packs.find(entry => entry.id === id);
      const roots = installed ? [installed.realPackageRoot, ...installed.providedPackages.map(entry => entry.realPackageRoot)] : [];
      try {
        const module: unknown = await import(resolveInstalledPack(pack, pack.npm.name, context));
        verifyCliFeature(module, pack);
      } catch (cause) { throw await loadFailure(id, roots, snapshot.resolution, cause); }
      if (snapshot.resolution) { report.push(`${id}:`, ...(await describeResolvedDependencies(roots, snapshot.resolution)).map(line => `  ${line}`)); }
    } else {
      nodePacks.push(pack);
    }
  }
  if (nodePacks.length) {
    const resolution = snapshot.resolution;
    if (!resolution) { throw new Error("Node pack load checks need an installed pack project"); }
    const projectRoot = realpathSync(resolution.projectRoot);
    // The CLI's own SDK wins when it has one at the admitted version. Otherwise the project's hoisted copy does.
    const cliSdk = hostCopy(NODE_SDK_PACKAGE, resolution);
    const projectSdk = cliSdk?.accepted ? null : findPackageRoot(NODE_SDK_PACKAGE, projectRoot, projectRoot);
    const expected = (cliSdk?.accepted ? cliSdk.root : null) ?? projectSdk ?? cliSdk?.root ?? null;
    if (!expected) { throw new Error("Node packs require an installed node-sdk"); }
    const sdk = sdkManifest.parse(JSON.parse(await readFile(join(expected, "package.json"), "utf8")));
    if (sdk.version !== context.coreVersion) { throw new Error("Node SDK version differs from the admitted core version"); }
    if (projectSdk && !within(projectRoot, projectSdk)) { throw new Error("Node SDK resolves outside the pack project"); }
    const sdkPin = catalog.installPins?.find(pin => pin.name === NODE_SDK_PACKAGE);
    if (sdkPin && within(projectRoot, expected)) {
      const entry = (await readInstallTree(projectRoot)).find(item => item.realPath === expected);
      if (!entry || sdkPin.version !== entry.version || sdkPin.integrity !== entry.integrity) { throw new Error("Node SDK integrity differs from its catalog pin"); }
    }
    const typesByPack = new Map<string, string[]>();
    for (const [nodeType, owner] of Object.entries(catalog.owners)) {
      const types = typesByPack.get(owner) ?? [];
      types.push(nodeType);
      typesByPack.set(owner, types);
    }
    for (const pack of nodePacks) {
      const installed = snapshot.packs.find(entry => entry.id === pack.id);
      if (!installed) { throw new Error(`Load check pack unavailable: ${pack.id}`); }
      const manifest = packageDependencies.parse(JSON.parse(await readFile(join(installed.realPackageRoot, "package.json"), "utf8")));
      if (!manifest.dependencies?.[NODE_SDK_PACKAGE] && !manifest.peerDependencies?.[NODE_SDK_PACKAGE]) {
        throw new Error(`Node pack ${pack.id} does not declare its SDK dependency`);
      }
      for (const entry of [installed, ...installed.providedPackages]) {
        if (resolvePackDependency(NODE_SDK_PACKAGE, entry.realPackageRoot, resolution) !== expected) { throw new Error(`Pack resolves another node-sdk: ${entry.npm}`); }
      }
      // The SDK is admitted through the selected pack's declared dependency and the resolution rule above.
      const sdkPack = { ...pack, npm: { name: NODE_SDK_PACKAGE, version: sdk.version, integrity: sdkPin?.integrity ?? "" }, provides: [] };
      const sdkContext = { ...context, packs: [{ id: pack.id, packages: [{ npm: NODE_SDK_PACKAGE, version: sdk.version, realPackageRoot: expected }] }] };
      const verifierModule: unknown = await import(resolveInstalledPack(sdkPack, `${NODE_SDK_PACKAGE}/pack-verifier`, sdkContext));
      const verifier = z.object({ verifyNodePackRegistration: z.custom<VerifyRegistration>(value => typeof value === "function") }).parse(verifierModule);
      const roots = [installed.realPackageRoot, ...installed.providedPackages.map(entry => entry.realPackageRoot)];
      try {
        const module: unknown = await import(resolveInstalledPack(pack, pack.npm.name, context));
        const registrar = z.record(z.string(), z.unknown()).parse(module)[pack.registrar];
        verifier.verifyNodePackRegistration(pack.id, registrar, typesByPack.get(pack.id) ?? []);
      } catch (cause) { throw await loadFailure(pack.id, roots, resolution, cause); }
      report.push(`${pack.id}:`, ...(await describeResolvedDependencies(roots, resolution)).map(line => `  ${line}`));
    }
  }
  if (snapshot.resolution) { report.push(...await verifyNativeBindings(snapshot.resolution)); }
  return report;
}

async function main(): Promise<void> {
  const [cliRoot, cliBoundary, projectRoot, ...ids] = process.argv.slice(2);
  if (!cliRoot || !cliBoundary || !projectRoot) { throw new Error("Pack load check requires the CLI root, its boundary and a pack project"); }
  const catalog = readCatalogIndex();
  // A local mode whose install root is the boundary gives the same resolution as the caller's global or local mode.
  const mode = { kind: "local" as const, cliRoot, packsRoot: dirname(projectRoot), legacyInstallRoot: cliBoundary,
    coreVersion: catalog.coreVersion, pathStyle: process.platform === "win32" ? "win32" as const : "posix" as const };
  const report = await verifyPackLoads(readInstalledPacks(mode, catalog, { projectRoot }), catalog, ids);
  process.stdout.write(report.map(line => `${line}\n`).join(""));
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
