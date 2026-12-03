import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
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
    for (const key of [".", "./db-sqlite", "./db-postgres", "./reads", "./documents", "./secret"]) {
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

  it("keeps postgres, migrations, Secret, and game-runtime out of dist/db-sqlite.js, dist/reads.js, and dist/documents.js", () => {
    for (const entry of ["dist/db-sqlite.js", "dist/reads.js", "dist/documents.js"]) {
      const fullPath = path.join(PKG_DIR, entry);
      if (!existsSync(fullPath)) continue;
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
});
