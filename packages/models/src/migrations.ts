/**
 * Database migrations entry point (`@nodetool-ai/models/migrations`).
 *
 * Exposes `migrateSqliteDb` and the migration runner/adapters so the native
 * documents write guest and local tooling can apply SQLite migrations without
 * deep-importing `dist/` files or pulling in PostgreSQL or `Secret`.
 */

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MigrationRunner, SQLiteMigrationAdapter } from "./migrations/index.js";

export * from "./migrations/index.js";

function ensureSqliteDirExists(dbPath: string): void {
  if (dbPath === ":memory:" || dbPath.startsWith("file:")) return;
  const dir = dirname(dbPath);
  if (dir && dir !== ".") {
    mkdirSync(dir, { recursive: true });
  }
}

/**
 * Apply pending SQLite migrations to a database file without initializing the
 * global Drizzle connection. Used by local backend startup and the native
 * documents write guest before opening the database.
 */
export async function migrateSqliteDb(dbPath: string): Promise<string[]> {
  ensureSqliteDirExists(dbPath);
  const sqlite = new DatabaseSync(dbPath);
  sqlite.exec("PRAGMA journal_mode = WAL");
  sqlite.exec("PRAGMA busy_timeout = 30000");
  sqlite.exec("PRAGMA synchronous = NORMAL");

  try {
    const adapter = new SQLiteMigrationAdapter(sqlite);
    const runner = new MigrationRunner(adapter);
    return await runner.migrate();
  } finally {
    sqlite.close();
  }
}
