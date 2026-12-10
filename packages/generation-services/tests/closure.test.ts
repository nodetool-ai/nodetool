/**
 * The production closure of this package reaches data only through the
 * store port. It must not contain the Drizzle models, the database adapters,
 * the asset services or the keychain, so a host with its own store (the
 * daemon) runs the generation code without them.
 */
import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_NODE_MODULES = join(PACKAGE_DIR, "..", "..", "node_modules");

const FORBIDDEN = [
  "@nodetool-ai/models",
  "@nodetool-ai/models-core",
  "@nodetool-ai/database-sqlite",
  "@nodetool-ai/asset-services",
  "@nodetool-ai/security"
];

interface Manifest {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

function manifestOf(dir: string): Manifest {
  return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Manifest;
}

function productionDependencies(manifest: Manifest): string[] {
  return Object.keys({
    ...manifest.dependencies,
    ...manifest.optionalDependencies,
    ...manifest.peerDependencies
  });
}

/** Each workspace package in the production closure, with who pulls it in. */
function workspaceClosure(): Map<string, string> {
  const pulledBy = new Map<string, string>();
  const visit = (dir: string, from: string): void => {
    for (const name of productionDependencies(manifestOf(dir))) {
      if (!name.startsWith("@nodetool-ai/") || pulledBy.has(name)) continue;
      pulledBy.set(name, from);
      visit(realpathSync(join(REPO_NODE_MODULES, name)), name);
    }
  };
  visit(PACKAGE_DIR, "@nodetool-ai/generation-services");
  return pulledBy;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

/** The package name of a specifier: `@scope/name/sub` is `@scope/name`. */
function packageName(specifier: string): string {
  return specifier.split("/").slice(0, 2).join("/");
}

describe("the production closure of generation-services", () => {
  it("contains no Drizzle models, database adapter, asset services or keychain", () => {
    const closure = workspaceClosure();
    expect(closure.has("@nodetool-ai/runtime")).toBe(true);
    const found = FORBIDDEN.filter((name) => closure.has(name)).map(
      (name) => `${name} (from ${closure.get(name)})`
    );
    expect(found).toEqual([]);
  });

  it("imports only the workspace packages it declares", () => {
    const declared = new Set(
      productionDependencies(manifestOf(PACKAGE_DIR))
    );
    const files = sourceFiles(join(PACKAGE_DIR, "src"));
    expect(files.length).toBeGreaterThan(0);
    const undeclared: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(
        /\b(?:from|import)\s*\(?\s*"(@nodetool-ai\/[^"]+)"/gu
      )) {
        const name = packageName(match[1]);
        if (!declared.has(name)) {
          undeclared.push(`${name} in ${file.slice(PACKAGE_DIR.length + 1)}`);
        }
      }
    }
    expect(undeclared).toEqual([]);
  });
});
