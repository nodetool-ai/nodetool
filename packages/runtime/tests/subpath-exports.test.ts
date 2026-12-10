import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const FORBIDDEN_SPECIFIERS = [
  "zod",
  "postgres",
  "ws",
  "undici",
  "sharp",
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
  it("declares explicit sideEffects for registration modules and subpath exports in package.json", () => {
    const pkg = JSON.parse(readFileSync(path.join(PKG_DIR, "package.json"), "utf8"));
    expect(pkg.sideEffects).toEqual([
      "./src/index.ts",
      "./dist/index.js",
      "./src/storage-workspace.ts",
      "./dist/storage-workspace.js",
      "./src/providers/index.ts",
      "./dist/providers/index.js",
      "./src/providers/builtin-registry.ts",
      "./dist/providers/builtin-registry.js"
    ]);
    for (const key of [".", "./providers", "./chat", "./workspace", "./media-ref"]) {
      expect(pkg.exports[key]).toBeDefined();
      expect(pkg.exports[key]["nodetool-dev"]).toMatch(/^\.\/src\/.+\.ts$/);
      expect(pkg.exports[key].types).toMatch(/^\.\/dist\/.+\.d\.ts$/);
      expect(pkg.exports[key].import).toMatch(/^\.\/dist\/.+\.js$/);
      expect(pkg.exports[key].default).toMatch(/^\.\/dist\/.+\.js$/);
    }
  });

  it("verifies every declared dist JS and .d.ts export target exists and audits guest subpaths", () => {
    const pkg = JSON.parse(readFileSync(path.join(PKG_DIR, "package.json"), "utf8"));
    for (const [subpath, target] of Object.entries(
      pkg.exports as Record<string, string | Record<string, string>>
    )) {
      if (typeof target === "string") {
        const fullPath = path.resolve(PKG_DIR, target);
        expect(existsSync(fullPath), `${target} (for ${subpath}) must exist on disk`).toBe(true);
        continue;
      }
      for (const field of ["import", "default", "types"] as const) {
        const rel = target[field];
        expect(rel, `exports[${subpath}].${field} must be declared`).toBeTruthy();
        const fullPath = path.resolve(PKG_DIR, rel);
        expect(existsSync(fullPath), `${rel} (for ${subpath}.${field}) must exist on disk`).toBe(true);
      }
    }

    for (const entry of [
      "dist/providers.js",
      "dist/chat.js",
      "dist/workspace.js",
      "dist/media-ref.js"
    ]) {
      const fullPath = path.join(PKG_DIR, entry);
      expect(existsSync(fullPath), `${entry} must exist before auditing`).toBe(true);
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

  it("preserves workspace factory and provider registrations when bundled with esbuild", async () => {
    const bundleDir = mkdtempSync(path.join(PKG_DIR, ".tmp-sideeffects-bundle-"));
    const workspaceDir = mkdtempSync(path.join(tmpdir(), "runtime-sideeffects-workspace-"));
    const outFile = path.join(bundleDir, "bundle.mjs");
    try {
      const pkg = JSON.parse(readFileSync(path.join(PKG_DIR, "package.json"), "utf8"));
      const externalDeps = [
        ...Object.keys(pkg.dependencies ?? {}),
        ...Object.keys(pkg.peerDependencies ?? {}),
        ...Object.keys(pkg.devDependencies ?? {})
      ].flatMap((dep) => [dep, `${dep}/*`]);

      await build({
        stdin: {
          contents: `
            import { ProcessingContext, listRegisteredProviderIds } from "@nodetool-ai/runtime";
            export function run(workspaceDir) {
              const ctx = new ProcessingContext({ workspaceDir });
              return {
                hasWorkspace: ctx.workspace !== null,
                localDir: ctx.workspace?.localDir ?? null,
                providers: listRegisteredProviderIds()
              };
            }
          `,
          resolveDir: PKG_DIR,
          loader: "js"
        },
        outfile: outFile,
        bundle: true,
        format: "esm",
        platform: "node",
        conditions: ["nodetool-dev", "import", "module", "default"],
        external: externalDeps
      });

      const mod = await import(pathToFileURL(outFile).href);
      const result = mod.run(workspaceDir);
      expect(result.hasWorkspace).toBe(true);
      expect(result.localDir).toBeTruthy();
      expect(result.providers).toContain("openai");
      expect(result.providers).toContain("anthropic");
    } finally {
      rmSync(bundleDir, { recursive: true, force: true });
      rmSync(workspaceDir, { recursive: true, force: true });
    }
  });
});
