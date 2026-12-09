import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { afterEach, describe, expect, it } from "vitest";
import { closeDb, initTestDb } from "../src/db.js";
import * as dbSqlite from "../src/db-sqlite.js";
import * as dbPostgres from "../src/db-postgres.js";
import * as reads from "../src/reads.js";
import * as documents from "../src/documents.js";

const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const FORBIDDEN_SPECIFIERS = [
  "postgres",
  "drizzle-orm/postgres-js",
  "@1password/sdk",
  "@nodetool-ai/game-runtime"
];

const FORBIDDEN_INTERNAL_PATTERNS = [
  /(^|\/)schema-pg(\/|$)/,
  /(^|\/)migrations(\/|$)/,
  /(^|\/)secret(\.js|\.ts)?$/,
  /(^|\/)secret-helper(\.js|\.ts)?$/,
  /(^|\/)onepassword(\.js|\.ts)?$/,
  /(^|\/)game(\.js|\.ts)?$/,
  /(^|\/)native-game(\.js|\.ts)?$/
];

function extractImportSpecifiers(code: string): string[] {
  const specifiers: string[] = [];
  const staticRe = /(?:import|export)\s+(?:[^"'`]*?\s+from\s+)?["']([^"']+)["']/g;
  const dynamicRe = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;
  for (const re of [staticRe, dynamicRe]) {
    for (const match of code.matchAll(re)) {
      if (match[1]) specifiers.push(match[1]);
    }
  }
  return specifiers;
}

function collectDistModuleGraph(entryRelPath: string): {
  files: string[];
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

  return {
    files: [...visited].map((file) => path.relative(PKG_DIR, file).split(path.sep).join("/")),
    externals,
    internals
  };
}

describe("package subpath exports", () => {
  afterEach(async () => {
    await closeDb();
  });

  it("declares sideEffects: false and subpath exports in package.json", () => {
    const pkg = JSON.parse(readFileSync(path.join(PKG_DIR, "package.json"), "utf8"));
    expect(pkg.sideEffects).toBe(false);
    for (const key of [".", "./db-sqlite", "./db-postgres", "./reads", "./documents", "./secret", "./migrations"]) {
      expect(pkg.exports[key]).toBeDefined();
      expect(pkg.exports[key]["nodetool-dev"]).toMatch(/^\.\/src\/.+\.ts$/);
      expect(pkg.exports[key].types).toMatch(/^\.\/dist\/.+\.d\.ts$/);
      expect(pkg.exports[key].import).toMatch(/^\.\/dist\/.+\.js$/);
      expect(pkg.exports[key].default).toMatch(/^\.\/dist\/.+\.js$/);
    }
  });

  it("shares singleton database connection state across db, db-sqlite, db-postgres, reads, and documents", () => {
    initTestDb();
    expect(dbSqlite.getDbType()).toBe("sqlite");
    expect(dbPostgres.getDbType()).toBe("sqlite");
    expect(reads.getDbType()).toBe("sqlite");
    expect(documents.getDbType()).toBe("sqlite");
    expect(dbSqlite.getPortableDb()).toBe(reads.getPortableDb());
    expect(dbSqlite.getPortableDb()).toBe(documents.getPortableDb());
  });

  it("verifies every declared dist JS and .d.ts export target exists and audits guest subpaths", () => {
    const pkg = JSON.parse(readFileSync(path.join(PKG_DIR, "package.json"), "utf8"));
    for (const [subpath, target] of Object.entries(pkg.exports as Record<string, Record<string, string>>)) {
      for (const field of ["import", "default", "types"] as const) {
        const rel = target[field];
        expect(rel, `exports[${subpath}].${field} must be declared`).toBeTruthy();
        const fullPath = path.resolve(PKG_DIR, rel);
        expect(existsSync(fullPath), `${rel} (for ${subpath}.${field}) must exist on disk`).toBe(true);
      }
    }

    for (const entry of ["dist/db-sqlite.js", "dist/reads.js", "dist/documents.js"]) {
      const fullPath = path.join(PKG_DIR, entry);
      expect(existsSync(fullPath), `${entry} must exist before auditing`).toBe(true);
      const { externals, internals } = collectDistModuleGraph(entry);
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

  it("preserves built-in workflow and timeline restore handlers when restoreDeletedDocument is bundled with esbuild", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "models-restore-bundle-"));
    const outFile = path.join(dir, "bundle.mjs");
    try {
      await build({
        stdin: {
          contents: `
            import { initTestDb, closeDb, getRawDb, restoreDeletedDocument } from "@nodetool-ai/models";
            export async function run() {
              initTestDb();
              try {
                const raw = getRawDb();
                const now = new Date().toISOString();
                const future = new Date(Date.now() + 86_400_000).toISOString();
                const wfId = "wf_bundle_restore_1";
                const tlId = "tl_bundle_restore_1";
                raw.prepare(\`
                  INSERT INTO nodetool_deleted_documents
                    (id, kind, document_id, user_id, project_id, name, payload, deleted_at, purge_at, purging_since)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
                \`).run(
                  "del_wf_1",
                  "workflow",
                  wfId,
                  "u1",
                  "default",
                  "Bundled WF",
                  JSON.stringify({
                    row: {
                      id: wfId,
                      user_id: "u1",
                      project_id: "default",
                      name: "Bundled WF",
                      description: "",
                      tags: "[]",
                      access: "private",
                      graph: '{"nodes":[],"edges":[]}',
                      run_mode: "workflow",
                      created_at: now,
                      updated_at: now
                    },
                    dependents: {}
                  }),
                  now,
                  future
                );
                raw.prepare(\`
                  INSERT INTO nodetool_deleted_documents
                    (id, kind, document_id, user_id, project_id, name, payload, deleted_at, purge_at, purging_since)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
                \`).run(
                  "del_tl_1",
                  "timeline",
                  tlId,
                  "u1",
                  "default",
                  "Bundled TL",
                  JSON.stringify({
                    row: {
                      id: tlId,
                      user_id: "u1",
                      project_id: "default",
                      name: "Bundled TL",
                      fps: 30,
                      width: 1920,
                      height: 1080,
                      duration_ms: 1000,
                      document: '{"tracks":[],"clips":[],"markers":[]}',
                      created_at: now,
                      updated_at: now
                    },
                    dependents: {}
                  }),
                  now,
                  future
                );
                const wfOutcome = await restoreDeletedDocument("u1", "workflow", wfId);
                const tlOutcome = await restoreDeletedDocument("u1", "timeline", tlId);
                const wfRow = raw.prepare("SELECT id, name FROM nodetool_workflows WHERE id = ?").get(wfId);
                const tlRow = raw.prepare("SELECT id, name FROM timeline_sequences WHERE id = ?").get(tlId);
                return { wfOutcome, tlOutcome, wfRow, tlRow };
              } finally {
                await closeDb();
              }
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
        external: [
          "node:sqlite",
          "@nodetool-ai/models-core/node-sqlite",
          "postgres",
          "@1password/sdk",
          "drizzle-orm",
          "drizzle-orm/*",
          "@nodetool-ai/config",
          "@nodetool-ai/config/*",
          "@nodetool-ai/protocol",
          "@nodetool-ai/protocol/*",
          "@nodetool-ai/models-core",
          "@nodetool-ai/security",
          "@nodetool-ai/app-runtime",
          "@nodetool-ai/game-runtime",
          "@nodetool-ai/image-editor",
          "@nodetool-ai/timeline",
          "zod"
        ]
      });

      const mod = await import(pathToFileURL(outFile).href);
      const res = await mod.run();
      expect(res.wfOutcome).toEqual({ outcome: "restored" });
      expect(res.tlOutcome).toEqual({ outcome: "restored" });
      expect(res.wfRow).toEqual({ id: "wf_bundle_restore_1", name: "Bundled WF" });
      expect(res.tlRow).toEqual({ id: "tl_bundle_restore_1", name: "Bundled TL" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
