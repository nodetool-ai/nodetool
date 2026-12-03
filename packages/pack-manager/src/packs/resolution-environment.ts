import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { hostCopy, packageVersion, type PackResolution } from "./resolution.js";

/** A NodeTool or shared package in a `node_modules` folder above the CLI install or the pack project. */
export interface ShadowingPackage {
  readonly name: string;
  readonly path: string;
  readonly version: string | null;
}

/** A CLI copy of a host-shared package that packs ignore because its version differs. */
export interface MismatchedHostCopy {
  readonly name: string;
  readonly path: string;
  readonly version: string | null;
  readonly expected: string | null;
}

export interface ResolutionEnvironment {
  readonly shadowing: readonly ShadowingPackage[];
  readonly mismatchedHostCopies: readonly MismatchedHostCopy[];
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function readNames(directory: string): string[] {
  try { return readdirSync(directory); }
  catch (error) {
    if (hasCode(error, "ENOENT") || hasCode(error, "ENOTDIR")) { return []; }
    throw error;
  }
}

/** Every `node_modules` folder strictly above `boundary`, nearest first. */
function nodeModulesAbove(boundary: string): string[] {
  const result: string[] = [];
  let current = dirname(boundary);
  for (;;) {
    result.push(join(current, "node_modules"));
    const parent = dirname(current);
    if (parent === current) { return result; }
    current = parent;
  }
}

/**
 * Inspect the folders module resolution could reach besides the CLI install
 * and the pack project. Packs no longer load copies above either boundary, but
 * host modules outside both still can, and a stray copy there is how an old
 * `@nodetool-ai/*` package once shadowed the installed one.
 */
export function inspectResolutionEnvironment(resolution: PackResolution): ResolutionEnvironment {
  const sharedNames = [...new Set(resolution.sharedNames)];
  const shadowing: ShadowingPackage[] = [];
  const seen = new Set<string>();
  for (const modules of [...nodeModulesAbove(resolution.cliBoundary), ...nodeModulesAbove(resolution.projectRoot)]) {
    if (seen.has(modules)) { continue; }
    seen.add(modules);
    const names = [...readNames(join(modules, "@nodetool-ai")).map(name => `@nodetool-ai/${name}`), ...sharedNames];
    for (const name of names) {
      const path = join(modules, name);
      // A global install keeps the CLI itself in the folder above its boundary.
      if (path === resolution.cliRoot) { continue; }
      let version: string | null;
      try { version = packageVersion(path); }
      catch (error) {
        if (hasCode(error, "ENOENT") || hasCode(error, "ENOTDIR")) { continue; }
        throw error;
      }
      shadowing.push({ name, path, version });
    }
  }
  const mismatchedHostCopies: MismatchedHostCopy[] = [];
  const projectScope = readNames(join(resolution.projectRoot, "node_modules", "@nodetool-ai")).map(name => `@nodetool-ai/${name}`);
  const packNames = new Set(resolution.packNames);
  for (const name of [...new Set([...projectScope, ...sharedNames])].sort()) {
    if (packNames.has(name)) { continue; }
    const host = hostCopy(name, resolution);
    if (host && !host.accepted) {
      mismatchedHostCopies.push({ name, path: host.root, version: host.version, expected: host.expected });
    }
  }
  return { shadowing, mismatchedHostCopies };
}
