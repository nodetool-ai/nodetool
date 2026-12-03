import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const FORBIDDEN_SPECIFIERS = [
  "zod",
  "postgres",
  "ws",
  "undici",
  "sharp",
  "node-av",
  "@nodetool-ai/browser",
  "node-llama-cpp",
  "@aki-io/aki-io",
  "@comfyorg/sdk",
  "@fal-ai/client",
  "replicate"
];

const FORBIDDEN_INTERNAL_PATTERNS = [
  /^providers\/index(\.js|\.ts)?$/,
  /^context(\.js|\.ts)?$/,
  /^python-/,
  /^host-binaries(\.js|\.ts)?$/,
  /^comfy-executor(\.js|\.ts)?$/,
  /^blender-executor(\.js|\.ts)?$/,
  /^storage-workspace(\.js|\.ts)?$/
];

function extractStaticImportSpecifiers(code: string): string[] {
  const stripped = code
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  const specifiers: string[] = [];
  const staticRe = /(?:import|export)\s+(?:[^"'`]*?\s+from\s+)?["']([^"']+)["']/g;
  for (const match of stripped.matchAll(staticRe)) {
    if (match[1]) specifiers.push(match[1]);
  }
  return specifiers;
}

function collectDistModuleGraph(entryRelPath: string): {
  externals: Set<string>;
  internals: Set<string>;
} {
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
    for (const spec of extractStaticImportSpecifiers(code)) {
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

describe("runtime subpath exports", () => {
  it("declares sideEffects: false and subpath exports in package.json", () => {
    const pkg = JSON.parse(readFileSync(path.join(PKG_DIR, "package.json"), "utf8"));
    expect(pkg.sideEffects).toBe(false);
    for (const key of [".", "./providers", "./chat", "./workspace", "./media-ref"]) {
      expect(pkg.exports[key]).toBeDefined();
      expect(pkg.exports[key]["nodetool-dev"]).toMatch(/^\.\/src\/.+\.ts$/);
      expect(pkg.exports[key].types).toMatch(/^\.\/dist\/.+\.d\.ts$/);
      expect(pkg.exports[key].import).toMatch(/^\.\/dist\/.+\.js$/);
      expect(pkg.exports[key].default).toMatch(/^\.\/dist\/.+\.js$/);
    }
  });

  it("keeps static node:* builtins, zod, provider registry, and heavy executors out of guest subpath exports", () => {
    for (const entry of [
      "dist/providers.js",
      "dist/chat.js",
      "dist/workspace.js",
      "dist/media-ref.js"
    ]) {
      const fullPath = path.join(PKG_DIR, entry);
      if (!existsSync(fullPath)) continue;
      const { externals, internals } = collectDistModuleGraph(entry);
      for (const spec of externals) {
        expect(spec.startsWith("node:"), `${entry} must not statically import ${spec}`).toBe(false);
      }
      for (const forbidden of FORBIDDEN_SPECIFIERS) {
        expect(externals.has(forbidden), `${entry} must not import ${forbidden}`).toBe(false);
      }
      for (const internal of internals) {
        for (const pattern of FORBIDDEN_INTERNAL_PATTERNS) {
          expect(pattern.test(internal), `${entry} must not reach ${internal}`).toBe(false);
        }
      }
    }
  });
});
