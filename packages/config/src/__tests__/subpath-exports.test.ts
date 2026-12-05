import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const FORBIDDEN_SPECIFIERS = ["zod", "js-yaml", "postgres"];

function extractImportSpecifiers(code: string): string[] {
  const stripped = code
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  const specifiers: string[] = [];
  const staticRe = /(?:import|export)\s+(?:[^"'`]*?\s+from\s+)?["']([^"']+)["']/g;
  const dynamicRe = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;
  for (const re of [staticRe, dynamicRe]) {
    for (const match of stripped.matchAll(re)) {
      if (match[1]) specifiers.push(match[1]);
    }
  }
  return specifiers;
}

/** The modules a dist entry reaches: bare specifiers and files inside dist. */
interface DistModuleGraph {
  externals: Set<string>;
  internals: Set<string>;
}

function collectDistModuleGraph(entryRelPath: string): DistModuleGraph {
  const entryPath = path.join(PKG_DIR, entryRelPath);
  const visited = new Set<string>();
  const externals = new Set<string>();
  const internals = new Set<string>();
  const queue = [entryPath];

  while (queue.length > 0) {
    const current = queue.pop()!;
    if (visited.has(current)) continue;
    visited.add(current);
    const code = readFileSync(current, "utf8");
    for (const spec of extractImportSpecifiers(code)) {
      if (spec.startsWith(".")) {
        const resolved = path.resolve(path.dirname(current), spec);
        const rel = path.relative(path.join(PKG_DIR, "dist"), resolved).split(path.sep).join("/");
        internals.add(rel);
        if (existsSync(resolved) && !visited.has(resolved)) {
          queue.push(resolved);
        }
      } else {
        externals.add(spec);
      }
    }
  }

  return { externals, internals };
}

describe("config subpath exports", () => {
  it("declares sideEffects for threadpool only and subpath exports in package.json", () => {
    const pkg = JSON.parse(readFileSync(path.join(PKG_DIR, "package.json"), "utf8"));
    expect(pkg.sideEffects).toEqual(["./src/threadpool.ts", "./dist/threadpool.js"]);
    for (const key of [".", "./paths", "./types", "./threadpool"]) {
      expect(pkg.exports[key]).toBeDefined();
      expect(pkg.exports[key]["nodetool-dev"]).toMatch(/^\.\/src\/.+\.ts$/);
      expect(pkg.exports[key].types).toMatch(/^\.\/dist\/.+\.d\.ts$/);
      expect(pkg.exports[key].import).toMatch(/^\.\/dist\/.+\.js$/);
      expect(pkg.exports[key].default).toMatch(/^\.\/dist\/.+\.js$/);
    }
  });

  it("verifies every declared dist JS and .d.ts export target exists and audits guest subpaths", () => {
    const pkg = JSON.parse(readFileSync(path.join(PKG_DIR, "package.json"), "utf8"));
    // SAFETY: the previous test checks that every export entry is an object of path strings.
    for (const [subpath, target] of Object.entries(pkg.exports as Record<string, Record<string, string>>)) {
      for (const field of ["import", "default", "types"] as const) {
        const rel = target[field];
        expect(rel, `exports[${subpath}].${field} must be declared`).toBeTruthy();
        const fullPath = path.resolve(PKG_DIR, rel);
        expect(existsSync(fullPath), `${rel} (for ${subpath}.${field}) must exist on disk`).toBe(true);
      }
    }

    for (const entry of ["dist/paths.js", "dist/types.js"]) {
      const fullPath = path.join(PKG_DIR, entry);
      expect(existsSync(fullPath), `${entry} must exist before auditing`).toBe(true);
      const { externals } = collectDistModuleGraph(entry);
      for (const spec of externals) {
        expect(spec.startsWith("node:"), `${entry} must not statically import ${spec}`).toBe(false);
      }
      for (const forbidden of FORBIDDEN_SPECIFIERS) {
        expect(externals.has(forbidden), `${entry} must not import ${forbidden}`).toBe(false);
      }
    }
  });

  it("retains the startup side effect of import '@nodetool-ai/config/threadpool' under esbuild", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "config-threadpool-bundle-"));
    const outFile = path.join(dir, "bundle.mjs");
    const prev = process.env["UV_THREADPOOL_SIZE"];
    try {
      await build({
        stdin: {
          contents: `import "@nodetool-ai/config/threadpool";\nexport const ran = true;\n`,
          resolveDir: PKG_DIR,
          loader: "js"
        },
        outfile: outFile,
        bundle: true,
        format: "esm",
        platform: "node",
        conditions: ["nodetool-dev", "import", "module", "default"]
      });

      const bundled = readFileSync(outFile, "utf8");
      expect(bundled).toContain("UV_THREADPOOL_SIZE");

      delete process.env["UV_THREADPOOL_SIZE"];
      await import(pathToFileURL(outFile).href);
      expect(process.env["UV_THREADPOOL_SIZE"]).toBe("128");
    } finally {
      if (prev === undefined) delete process.env["UV_THREADPOOL_SIZE"];
      else process.env["UV_THREADPOOL_SIZE"] = prev;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
