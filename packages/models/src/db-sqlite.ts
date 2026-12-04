/**
 * SQLite-only database entry point (`@nodetool-ai/models/db-sqlite`).
 *
 * Exposes read-only and writable SQLite connection openers and the portable
 * query/transaction helpers without importing PostgreSQL drivers, PostgreSQL
 * schemas, or database migrations.
 */

import Database from "better-sqlite3";
import {
  drizzle as drizzleSqlite,
  type BetterSQLite3Database
} from "drizzle-orm/better-sqlite3";
import * as schema from "./schema/index.js";
import { dbState } from "./db-runtime.js";

export {
  allowLegacyProjectWritesForTests,
  closeDb,
  executeRaw,
  forUpdate,
  getDatabase,
  getDb,
  getDbType,
  getPortableDb,
  getRawDb,
  heldNotifications,
  inTransaction,
  pingDb,
  portableDbOf,
  setTestDatabaseConnection,
  withHeldEffects,
  withSavepoint,
  withTransaction
} from "./db-runtime.js";
export type {
  DatabaseConnection,
  DbDialect,
  DbTransaction,
  HeldNotification,
  NodetoolDatabase
} from "./db-runtime.js";

/**
 * Open an existing SQLite file for reads only. Unlike `initDb` it creates no
 * file, sets no journal mode and applies no baseline, so the open writes
 * nothing. The connection runs under `query_only`.
 */
export function initReadOnlyDb(dbPath: string): BetterSQLite3Database<typeof schema> {
  if (dbState.pendingSqliteInit) {
    throw new Error(
      `A SQLite database ("${dbState.pendingSqliteInit.targetPath}") is currently initializing. Call closeDb() before opening "${dbPath}".`
    );
  }
  if (dbState.connection) {
    throw new Error("Call closeDb() before opening another connection.");
  }
  dbState.allowLegacyProjectWritesForTests = false;
  const sqlite = new Database(dbPath, { fileMustExist: true, timeout: 5000 });
  try {
    // A host that opened the file query_only refuses a second PRAGMA set.
    if (!sqlite.pragma("query_only", { simple: true })) sqlite.pragma("query_only = ON");
  } catch (error) {
    sqlite.close();
    throw error;
  }
  dbState.sqlite = sqlite;
  dbState.activeSqlitePath = dbPath;
  const db = drizzleSqlite(sqlite, { schema });
  dbState.connection = { dialect: "sqlite", db, schema };
  return db;
}

/**
 * Open a migrated SQLite database for writes, with no baseline and no
 * migration: the native Host's write instance, whose schema guard checked
 * the file at open.
 */
export function initWritableDb(dbPath: string): BetterSQLite3Database<typeof schema> {
  if (dbState.pendingSqliteInit) {
    throw new Error(
      `A SQLite database ("${dbState.pendingSqliteInit.targetPath}") is currently initializing. Call closeDb() before opening "${dbPath}".`
    );
  }
  if (dbState.connection) {
    throw new Error("Call closeDb() before opening another connection.");
  }
  dbState.allowLegacyProjectWritesForTests = false;
  const sqlite = new Database(dbPath, { fileMustExist: true, timeout: 30000 });
  try {
    sqlite.pragma("journal_mode = WAL");
    sqlite.pragma("synchronous = NORMAL");
  } catch (error) {
    sqlite.close();
    throw error;
  }
  dbState.sqlite = sqlite;
  dbState.activeSqlitePath = dbPath;
  const db = drizzleSqlite(sqlite, { schema });
  dbState.connection = { dialect: "sqlite", db, schema };
  return db;
}

/**
 * Open the SQLite file at `path` on a connection of its own, which answers
 * `SQLITE_BUSY` at once instead of waiting for a lock held elsewhere. For a
 * lock between processes that the operating system releases when its
 * holder exits (see `folder-lock-file.ts` in asset-services).
 */
export function openSqliteFile(path: string): Database.Database {
  return new Database(path, { timeout: 0 });
}
