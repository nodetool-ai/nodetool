/**
 * Database connection manager for Drizzle ORM.
 *
 * Supports both SQLite (via better-sqlite3) and PostgreSQL (via postgres.js).
 * Use initDb() for SQLite and initPostgresDb() for Supabase/PostgreSQL.
 */

import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  drizzle as drizzleSqlite,
  type BetterSQLite3Database
} from "drizzle-orm/better-sqlite3";
import * as schema from "./schema/index.js";
import {
  MIGRATION_TRACKING_TABLE,
  MIGRATION_LOCK_TABLE
} from "./migrations/state.js";
import { MigrationRunner, SQLiteMigrationAdapter } from "./migrations/index.js";
import { POST_BASELINE_TABLE_DDL } from "./migrations/versions.js";
import { changeLogTriggerStatements } from "./migrations/change-log.js";
import {
  applySqliteBaseline,
  SQLITE_BASELINE_VERSION
} from "./migrations/sqlite-baseline.js";
import { dbState } from "./db-runtime.js";

export {
  TABLE_COLUMNS,
  getCreateSchemaSql
} from "./migrations/sqlite-baseline.js";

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
  initReadOnlyDb,
  initWritableDb,
  openSqliteFile,
  pingDb,
  portableDbOf,
  setTestDatabaseConnection,
  withHeldEffects,
  withSavepoint,
  withTransaction
} from "./db-sqlite.js";
export type {
  DatabaseConnection,
  DbDialect,
  DbTransaction,
  HeldNotification,
  NodetoolDatabase
} from "./db-sqlite.js";

export {
  getPostgresClient,
  initPostgresDb,
  resolvePostgresClientOptions
} from "./db-postgres.js";
export type { PostgresClientOptions } from "./db-postgres.js";

/**
 * better-sqlite3 refuses to create a database file whose parent directory
 * does not exist yet ("Cannot open database because the directory does not
 * exist") — a first run on a fresh machine (a new CI container, a fresh
 * install) hits this before anything else has had a chance to create the
 * data directory. `:memory:` has no parent directory to create.
 */
function ensureDbDirExists(dbPath: string): void {
  if (dbPath === ":memory:") return;
  mkdirSync(dirname(dbPath), { recursive: true });
}

/**
 * Initialize a SQLite database connection with a file path.
 * Configures WAL mode, busy timeout, and synchronous mode.
 */
export function initDb(dbPath: string): BetterSQLite3Database<typeof schema> {
  dbState.allowLegacyProjectWritesForTests = false;
  if (dbState.connection?.dialect === "sqlite") return dbState.connection.db;
  if (dbState.connection?.dialect === "postgres") {
    throw new Error(
      "A PostgreSQL connection is already active. Call closeDb() before switching to SQLite."
    );
  }
  ensureDbDirExists(dbPath);
  const sqlite = new Database(dbPath);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("busy_timeout = 30000");
  sqlite.pragma("synchronous = NORMAL");
  try {
    initializeSqliteBaseline(sqlite);
  } catch (error) {
    sqlite.close();
    throw error;
  }
  dbState.sqlite = sqlite;
  const db = drizzleSqlite(sqlite, { schema });
  dbState.connection = { dialect: "sqlite", db, schema };

  return db;
}

/**
 * Initialize an in-memory SQLite database for testing.
 * Creates all tables from the Drizzle schema.
 */
export function initTestDb(
  options: { strictProjects?: boolean } = {}
): BetterSQLite3Database<typeof schema> {
  dbState.allowLegacyProjectWritesForTests = options.strictProjects !== true;
  if (dbState.sqlite) {
    try {
      dbState.sqlite.close();
    } catch {
      /* ignore */
    }
  }
  const sqlite = new Database(":memory:");
  try {
    initializeSqliteBaseline(sqlite);
    for (const statement of POST_BASELINE_TABLE_DDL) sqlite.exec(statement);
    installChangeLogTriggers(sqlite);
  } catch (error) {
    sqlite.close();
    throw error;
  }
  dbState.sqlite = sqlite;
  const db = drizzleSqlite(sqlite, { schema });
  dbState.connection = { dialect: "sqlite", db, schema };

  return db;
}

/** Creates the change log triggers for the tables `sqlite` has now. */
function installChangeLogTriggers(sqlite: Database.Database): void {
  const columnsOf = (table: string): string[] | null => {
    const rows = sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    return rows.length > 0 ? rows.map((r) => r.name) : null;
  };
  for (const statement of changeLogTriggerStatements(columnsOf)) sqlite.exec(statement);
}

/**
 * Apply pending SQLite migrations to a database file without initializing the
 * global Drizzle connection. Used by local backend startup before initDb().
 */
export async function migrateSqliteDb(dbPath: string): Promise<string[]> {
  ensureDbDirExists(dbPath);
  const sqlite = new Database(dbPath);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("busy_timeout = 30000");
  sqlite.pragma("synchronous = NORMAL");

  try {
    const adapter = new SQLiteMigrationAdapter(sqlite);
    const runner = new MigrationRunner(adapter);
    return await runner.migrate();
  } finally {
    sqlite.close();
  }
}

/**
 * Migrate a local SQLite file, then open it. Use this rather than `initDb`
 * for a file database: `initDb` applies only the baseline schema, so columns
 * added later (such as `nodetool_assets.favorite`) are missing on a new file.
 */
export async function initMigratedDb(dbPath: string): Promise<void> {
  await migrateSqliteDb(dbPath);
  initDb(dbPath);
}

/** Synchronous callers apply only the pinned compatibility migration. Historical data migrations remain pending. */
function initializeSqliteBaseline(sqlite: Database.Database): void {
  sqlite.exec(`CREATE TABLE IF NOT EXISTS ${MIGRATION_TRACKING_TABLE} (
    version TEXT PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL,
    applied_at TEXT NOT NULL, execution_time_ms INTEGER NOT NULL, baselined INTEGER DEFAULT 0
  )`);
  sqlite.exec(`CREATE TABLE IF NOT EXISTS ${MIGRATION_LOCK_TABLE} (
    id INTEGER PRIMARY KEY CHECK (id = 1), locked_at TEXT, locked_by TEXT
  ); INSERT OR IGNORE INTO ${MIGRATION_LOCK_TABLE} (id) VALUES (1)`);
  if (
    sqlite
      .prepare(
        `SELECT version FROM ${MIGRATION_TRACKING_TABLE} WHERE version = ?`
      )
      .get(SQLITE_BASELINE_VERSION)
  ) {
    return;
  }
  const migration = new MigrationRunner(new SQLiteMigrationAdapter(sqlite))
    .discoverMigrations()
    .find((entry) => entry.version === SQLITE_BASELINE_VERSION);
  if (!migration) {
    throw new Error(
      "The SQLite baseline migration is missing from the migration catalog."
    );
  }
  sqlite.transaction(() => {
    applySqliteBaseline(sqlite);
    sqlite
      .prepare(
        `INSERT INTO ${MIGRATION_TRACKING_TABLE} (version, name, checksum, applied_at, execution_time_ms, baselined) VALUES (?, ?, ?, ?, 0, 0)`
      )
      .run(
        migration.version,
        migration.name,
        migration.checksum,
        new Date().toISOString()
      );
  })();
}
