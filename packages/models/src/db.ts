/**
 * Database connection manager for Drizzle ORM.
 *
 * Supports both SQLite (via node:sqlite) and PostgreSQL (via postgres.js).
 * Use initDb() for SQLite and initPostgresDb() for Supabase/PostgreSQL.
 */

import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  drizzle as drizzleSqlite,
  runSqliteTransaction,
  type NodeSqliteDatabase
} from "@nodetool-ai/models-core/node-sqlite";
import * as schema from "./schema/index.js";
import {
  MIGRATION_TRACKING_TABLE,
  MIGRATION_LOCK_TABLE
} from "./migrations/state.js";
import { MigrationRunner, SQLiteMigrationAdapter } from "./migrations/index.js";
import { POST_BASELINE_TABLE_DDL } from "./migrations/versions.js";
import {
  applySqliteBaseline,
  SQLITE_BASELINE_VERSION
} from "./migrations/sqlite-baseline.js";
import {
  closeActiveConnectionOnly,
  dbState,
  type PendingSqliteInitReservation
} from "./db-runtime.js";
import { normalizeSqliteTargetPath } from "./db-sqlite.js";

export {
  TABLE_COLUMNS,
  getCreateSchemaSql
} from "./migrations/sqlite-baseline.js";

export {
  allowLegacyProjectWritesForTests,
  closeDb,
  executeRaw,
  executeRawQuery,
  executeRawWrite,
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
  isDaemonDb,
  isSqliteBusyError,
  isSqliteUniqueError,
  normalizeSqliteTargetPath,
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
  NodetoolDatabase,
  NormalizeSqlitePathDeps,
  RawWriteResult
} from "./db-sqlite.js";

export {
  callDaemon,
  consumeCommittedDaemonTxEvent,
  enqueueDaemonTxEvent,
  initDaemonDb,
  isHeldNotificationCommittedOnDaemon,
  modelChangeToDaemonWriteEvent
} from "./db-daemon.js";
export type {
  DaemonCloseableSqlClient,
  DaemonSqlClient,
  DaemonSqlDatabase,
  DaemonSqlSavepointAction,
  DaemonSqlValue,
  DaemonSqliteDatabase,
  DaemonWriteEvent,
  DaemonWriteEventRevision,
  InitDaemonDbOptions,
  TransactionOptions
} from "./db-daemon.js";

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

const activeSqliteDbPaths = new WeakMap<DatabaseSync, string>();

function getActiveSqliteDbPath(): string | null {
  if (dbState.connection?.dialect !== "sqlite" || !dbState.sqlite) {
    return null;
  }
  const recorded = activeSqliteDbPaths.get(dbState.sqlite);
  if (recorded !== undefined) {
    return recorded;
  }
  if (dbState.activeSqlitePath !== null) {
    return dbState.activeSqlitePath;
  }
  const location = dbState.sqlite.location();
  return location === null ? ":memory:" : normalizeSqliteTargetPath(location);
}

function assertCompatibleActiveSqliteTarget(
  requestedPath: string,
  normalizedRequested: string,
  ownerReservation?: PendingSqliteInitReservation
): void {
  if (dbState.connection?.dialect === "postgres") {
    throw new Error(
      "A PostgreSQL connection is already active. Call closeDb() before switching to SQLite."
    );
  }
  if (dbState.daemon !== null) {
    throw new Error(
      "A daemon SQLite connection is already active. Call closeDb() before opening a local SQLite database."
    );
  }
  const pending = dbState.pendingSqliteInit;
  if (pending !== null && pending !== ownerReservation) {
    if (pending.targetPath !== normalizedRequested) {
      throw new Error(
        `A SQLite database ("${pending.targetPath}") is currently initializing. Call closeDb() before opening "${requestedPath}".`
      );
    }
    if (ownerReservation === undefined) {
      throw new Error(
        `SQLite database ("${pending.targetPath}") is currently initializing asynchronously via initMigratedDb(). Await it or call closeDb() first.`
      );
    }
  }
  const activePath = getActiveSqliteDbPath();
  if (activePath === null) {
    return;
  }
  if (activePath !== normalizedRequested) {
    throw new Error(
      `A SQLite database ("${activePath}") is already open. Call closeDb() before opening "${requestedPath}".`
    );
  }
}

function openSqliteDbInternal(
  requestedPath: string,
  normalizedRequested: string,
  ownerReservation?: PendingSqliteInitReservation
): NodeSqliteDatabase<typeof schema> {
  assertCompatibleActiveSqliteTarget(
    requestedPath,
    normalizedRequested,
    ownerReservation
  );
  dbState.allowLegacyProjectWritesForTests = false;
  if (dbState.connection?.dialect === "sqlite") return dbState.connection.db;
  ensureDbDirExists(normalizedRequested);
  const sqlite = new DatabaseSync(normalizedRequested);
  sqlite.exec("PRAGMA journal_mode = WAL");
  sqlite.exec("PRAGMA busy_timeout = 30000");
  sqlite.exec("PRAGMA synchronous = NORMAL");
  try {
    initializeSqliteBaseline(sqlite);
  } catch (error) {
    sqlite.close();
    throw error;
  }
  const canonicalOpenPath =
    normalizedRequested === ":memory:" || normalizedRequested === ""
      ? normalizedRequested
      : normalizeSqliteTargetPath(normalizedRequested);
  activeSqliteDbPaths.set(sqlite, canonicalOpenPath);
  dbState.activeSqlitePath = canonicalOpenPath;
  dbState.sqlite = sqlite;
  const db = drizzleSqlite(sqlite, { schema });
  dbState.connection = { dialect: "sqlite", db, schema };

  return db;
}

/**
 * Initialize a SQLite database connection with a file path.
 * Configures WAL mode, busy timeout, and synchronous mode.
 */
export function initDb(dbPath: string): NodeSqliteDatabase<typeof schema> {
  const normalizedRequested = normalizeSqliteTargetPath(dbPath);
  return openSqliteDbInternal(dbPath, normalizedRequested);
}

/**
 * Initialize an in-memory SQLite database for testing.
 * Creates all tables from the Drizzle schema.
 */
export function initTestDb(
  options: { strictProjects?: boolean } = {}
): NodeSqliteDatabase<typeof schema> {
  if (dbState.pendingSqliteInit) {
    dbState.pendingSqliteInit.aborted = true;
    dbState.pendingSqliteInit = null;
  }
  dbState.daemon = null;
  dbState.allowLegacyProjectWritesForTests = options.strictProjects !== true;
  if (dbState.sqlite) {
    try {
      dbState.sqlite.close();
    } catch {
      /* ignore */
    }
  }
  const sqlite = new DatabaseSync(":memory:");
  try {
    initializeSqliteBaseline(sqlite);
    for (const statement of POST_BASELINE_TABLE_DDL) sqlite.exec(statement);
  } catch (error) {
    sqlite.close();
    throw error;
  }
  activeSqliteDbPaths.set(sqlite, ":memory:");
  dbState.activeSqlitePath = ":memory:";
  dbState.sqlite = sqlite;
  const db = drizzleSqlite(sqlite, { schema });
  dbState.connection = { dialect: "sqlite", db, schema };

  return db;
}

import { migrateSqliteDb } from "./migrations.js";

export { migrateSqliteDb };

/**
 * Migrate a local SQLite file, then open it. Use this rather than `initDb`
 * for a file database: `initDb` applies only the baseline schema, so columns
 * added later (such as `nodetool_assets.favorite`) are missing on a new file.
 *
 * For transient targets (`:memory:` or `""`), opens the retained connection
 * first and runs migrations directly on it so post-baseline migrations are not
 * discarded when a temporary handle closes (`A1R4-4`).
 *
 * Reserves the canonical target synchronously in shared `dbState` before
 * awaiting migration, passes that canonical target to both migration and the
 * retained open (`A1R7-9`, `A1R7-10`), and rejects if a different database
 * target is active or initializing until `closeDb()` completes.
 */
export async function initMigratedDb(dbPath: string): Promise<void> {
  const normalizedTarget = normalizeSqliteTargetPath(dbPath);
  if (dbState.pendingSqliteInit !== null) {
    if (
      dbState.pendingSqliteInit.targetPath === normalizedTarget &&
      !dbState.pendingSqliteInit.aborted
    ) {
      return dbState.pendingSqliteInit.promise;
    }
    throw new Error(
      `A SQLite database ("${dbState.pendingSqliteInit.targetPath}") is currently initializing. Call closeDb() before opening "${dbPath}".`
    );
  }
  assertCompatibleActiveSqliteTarget(dbPath, normalizedTarget);

  const reservation: PendingSqliteInitReservation = {
    targetPath: normalizedTarget,
    promise: Promise.resolve(),
    aborted: false
  };
  dbState.pendingSqliteInit = reservation;

  const run = (async () => {
    try {
      if (normalizedTarget === ":memory:" || normalizedTarget === "") {
        openSqliteDbInternal(normalizedTarget, normalizedTarget, reservation);
        const runner = new MigrationRunner(new SQLiteMigrationAdapter(dbState.sqlite!));
        await runner.migrate();
        if (reservation.aborted) {
          await closeActiveConnectionOnly();
          throw new Error(
            `SQLite database initialization for "${dbPath}" was cancelled by closeDb().`
          );
        }
        return;
      }
      await migrateSqliteDb(normalizedTarget);
      if (reservation.aborted) {
        throw new Error(
          `SQLite database initialization for "${dbPath}" was cancelled by closeDb().`
        );
      }
      openSqliteDbInternal(normalizedTarget, normalizedTarget, reservation);
    } finally {
      if (dbState.pendingSqliteInit === reservation) {
        dbState.pendingSqliteInit = null;
      }
    }
  })();

  reservation.promise = run;
  return run;
}

/** Synchronous callers apply only the pinned compatibility migration. Historical data migrations remain pending. */
function initializeSqliteBaseline(sqlite: DatabaseSync): void {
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
  runSqliteTransaction(sqlite, () => {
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
  });
}
