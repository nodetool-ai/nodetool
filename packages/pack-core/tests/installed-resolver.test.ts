import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readCatalogIndex } from "../src/catalog-data.js";
import { MissingPackError } from "../src/errors.js";
import { resolveInstalledPack } from "../src/installed-resolver.js";
import { setPackLoaderContext, type PackLoaderContext } from "../src/loader-context.js";

const roots: string[] = [];

function createPackageDir(manifest: Record<string, unknown>, files: Record<string, string> = {}): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pack-core-resolver-")));
  roots.push(root);
  const pkgRoot = join(root, "pkg");
  mkdirSync(pkgRoot, { recursive: true });
  writeFileSync(join(pkgRoot, "package.json"), JSON.stringify(manifest));
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = join(pkgRoot, relPath);
    mkdirSync(join(fullPath, ".."), { recursive: true });
    writeFileSync(fullPath, content);
  }
  return pkgRoot;
}

afterEach(() => {
  setPackLoaderContext(undefined);
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("resolveInstalledPack", () => {
  const catalog = readCatalogIndex();
  const pack = catalog.packs[0];
  if (!pack) {
    throw new Error("Expected at least one catalog pack in index");
  }

  it("uses context.install in MissingPackError when pack is missing from context", () => {
    setPackLoaderContext({
      coreVersion: catalog.coreVersion,
      packs: [],
      install: { supported: false, reason: "global context should not win", command: null }
    });
    const context: PackLoaderContext = {
      coreVersion: catalog.coreVersion,
      packs: [],
      install: { supported: true, reason: null, command: null }
    };

    let caught: unknown;
    try {
      resolveInstalledPack(pack, pack.npm.name, context);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(MissingPackError);
    const missing = caught as MissingPackError;
    expect(missing.details.install.supported).toBe(true);
    expect(missing.details.install.command).toContain(pack.id);
  });

  it("uses context.install in MissingPackError when manifest version mismatches coreVersion", () => {
    const pkgRoot = createPackageDir({
      name: pack.npm.name,
      version: "0.0.0",
      exports: { ".": "./index.js" }
    }, { "index.js": "export const ok = true;\n" });

    const context: PackLoaderContext = {
      coreVersion: catalog.coreVersion,
      packs: [{
        id: pack.id,
        packages: [{ npm: pack.npm.name, version: catalog.coreVersion, realPackageRoot: pkgRoot }]
      }],
      install: { supported: true, reason: null, command: "custom-install-cmd" }
    };

    let caught: unknown;
    try {
      resolveInstalledPack(pack, pack.npm.name, context);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(MissingPackError);
    expect((caught as MissingPackError).details.install).toEqual(context.install);
  });

  it.each([
    "./Node_Modules/dep/index.js",
    "./NODE_MODULES/dep/index.js",
    "./sub/Node_Modules/index.js"
  ])("rejects case-variant node_modules export target %s", (targetPath) => {
    const pkgRoot = createPackageDir({
      name: pack.npm.name,
      version: catalog.coreVersion,
      exports: { ".": targetPath }
    });
    const context: PackLoaderContext = {
      coreVersion: catalog.coreVersion,
      packs: [{
        id: pack.id,
        packages: [{ npm: pack.npm.name, version: catalog.coreVersion, realPackageRoot: pkgRoot }]
      }],
      install: { supported: false, reason: "test", command: null }
    };

    expect(() => resolveInstalledPack(pack, pack.npm.name, context)).toThrow("Invalid export target");
  });

  it.each([
    { label: "exports ./", manifest: { exports: { ".": "./" } } },
    { label: "exports ./.", manifest: { exports: { ".": "./." } } },
    { label: "main .", manifest: { main: "." } }
  ])("rejects export resolving to package root ($label)", ({ manifest }) => {
    const pkgRoot = createPackageDir({
      name: pack.npm.name,
      version: catalog.coreVersion,
      ...manifest
    });
    const context: PackLoaderContext = {
      coreVersion: catalog.coreVersion,
      packs: [{
        id: pack.id,
        packages: [{ npm: pack.npm.name, version: catalog.coreVersion, realPackageRoot: pkgRoot }]
      }],
      install: { supported: false, reason: "test", command: null }
    };

    expect(() => resolveInstalledPack(pack, pack.npm.name, context)).toThrow("Invalid export target");
  });

  it("rejects symlink export pointing back to package root", () => {
    const pkgRoot = createPackageDir({
      name: pack.npm.name,
      version: catalog.coreVersion,
      exports: { ".": "./self-link" }
    });
    symlinkSync(pkgRoot, join(pkgRoot, "self-link"));
    const context: PackLoaderContext = {
      coreVersion: catalog.coreVersion,
      packs: [{
        id: pack.id,
        packages: [{ npm: pack.npm.name, version: catalog.coreVersion, realPackageRoot: pkgRoot }]
      }],
      install: { supported: false, reason: "test", command: null }
    };

    expect(() => resolveInstalledPack(pack, pack.npm.name, context)).toThrow("Invalid export target");
  });

  it("resolves valid export target inside admitted package root", () => {
    const pkgRoot = createPackageDir({
      name: pack.npm.name,
      version: catalog.coreVersion,
      exports: { ".": "./dist/index.js" }
    }, { "dist/index.js": "export const ok = true;\n" });

    const context: PackLoaderContext = {
      coreVersion: catalog.coreVersion,
      packs: [{
        id: pack.id,
        packages: [{ npm: pack.npm.name, version: catalog.coreVersion, realPackageRoot: pkgRoot }]
      }],
      install: { supported: false, reason: "test", command: null }
    };

    expect(resolveInstalledPack(pack, pack.npm.name, context)).toBe(
      pathToFileURL(join(pkgRoot, "dist", "index.js")).href
    );
  });
});
