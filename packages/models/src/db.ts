/**
 * Database connection manager for Drizzle ORM.
 *
 * Supports both SQLite (via better-sqlite3) and PostgreSQL (via postgres.js).
 * Use initDb() for SQLite and initPostgresDb() for Supabase/PostgreSQL.
 */

import Database from "better-sqlite3";
import { lstatSync, mkdirSync, readlinkSync, realpathSync, type Stats } from "node:fs";
import { dirname, isAbsolute, join, parse, resolve } from "node:path";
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
import {
  applySqliteBaseline,
  SQLITE_BASELINE_VERSION
} from "./migrations/sqlite-baseline.js";
import { dbState } from "./db-runtime.js";

export {
  TABLE_COLUMNS,
  getCreateSchemaSql
} from "./migrations/sqlite-baseline.js";

import { closeDb as closeRuntimeDb } from "./db-sqlite.js";

export {
  allowLegacyProjectWritesForTests,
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

const activeSqliteDbPaths = new WeakMap<Database.Database, string>();
const MAX_SYMLINK_HOPS = 40;

interface PendingSqliteInitReservation {
  readonly targetPath: string;
  promise: Promise<void>;
  aborted: boolean;
}

let pendingSqliteInit: PendingSqliteInitReservation | null = null;

function isFsErrnoCode(err: unknown, ...codes: string[]): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" && codes.includes(code);
}

function realpathNativeSync(targetPath: string): string {
  return typeof realpathSync.native === "function"
    ? realpathSync.native(targetPath)
    : realpathSync(targetPath);
}

function splitPathSegments(relativePart: string): string[] {
  const raw =
    process.platform === "win32"
      ? relativePart.split(/[\\/]+/)
      : relativePart.split(/\/+/);
  return raw.filter((segment) => segment.length > 0);
}

/**
 * Compute canonical SQLite file identity in filesystem order without
 * pre-collapsing `symlink/..` lexically (`A1R6-7`), while preserving
 * transient `:memory:` and `""` targets verbatim.
 */
function normalizeSqliteTargetPath(dbPath: string): string {
  if (dbPath === ":memory:" || dbPath === "") {
    return dbPath;
  }

  try {
    return realpathNativeSync(dbPath);
  } catch (err) {
    if (!isFsErrnoCode(err, "ENOENT", "ENOTDIR")) {
      throw err;
    }
  }

  let resolved: string;
  const queue: string[] = [];
  if (isAbsolute(dbPath)) {
    const parsed = parse(dbPath);
    if (
      process.platform === "win32" &&
      (parsed.root === "\\" || parsed.root === "/")
    ) {
      resolved = parse(resolve(dbPath)).root;
    } else {
      resolved = parsed.root;
    }
    queue.push(...splitPathSegments(dbPath.slice(parsed.root.length)));
  } else {
    try {
      resolved = realpathNativeSync(process.cwd());
    } catch {
      resolved = process.cwd();
    }
    queue.push(...splitPathSegments(dbPath));
  }

  let hops = 0;
  while (queue.length > 0) {
    const segment = queue.shift()!;
    if (segment === "." || segment === "") continue;
    if (segment === "..") {
      resolved = dirname(resolved);
      continue;
    }

    const next = join(resolved, segment);
    let st: Stats | null = null;
    try {
      st = lstatSync(next);
    } catch (err) {
      if (isFsErrnoCode(err, "ENOENT", "ENOTDIR")) {
        resolved = next;
        continue;
      }
      throw err;
    }

    if (st.isSymbolicLink()) {
      hops += 1;
      if (hops > MAX_SYMLINK_HOPS) {
        const loopErr = new Error(
          `Too many levels of symbolic links while resolving "${dbPath}".`
        ) as NodeJS.ErrnoException;
        loopErr.code = "ELOOP";
        throw loopErr;
      }
      const linkTarget = readlinkSync(next);
      if (isAbsolute(linkTarget)) {
        const linkParsed = parse(linkTarget);
        if (
          process.platform === "win32" &&
          (linkParsed.root === "\\" || linkParsed.root === "/")
        ) {
          resolved = parse(resolved).root;
        } else {
          resolved = linkParsed.root;
        }
        queue.unshift(...splitPathSegments(linkTarget.slice(linkParsed.root.length)));
      } else {
        queue.unshift(...splitPathSegments(linkTarget));
      }
      continue;
    }

    try {
      resolved = realpathNativeSync(next);
    } catch {
      resolved = next;
    }
  }

  return resolved;
}

function getActiveSqliteDbPath(): string | null {
  if (dbState.connection?.dialect !== "sqlite" || !dbState.sqlite) {
    return null;
  }
  const recorded = activeSqliteDbPaths.get(dbState.sqlite);
  if (recorded !== undefined) {
    return recorded;
  }
  return normalizeSqliteTargetPath(dbState.sqlite.name);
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
  if (pendingSqliteInit !== null && pendingSqliteInit !== ownerReservation) {
    if (pendingSqliteInit.targetPath !== normalizedRequested) {
      throw new Error(
        `A SQLite database ("${pendingSqliteInit.targetPath}") is currently initializing. Call closeDb() before opening "${requestedPath}".`
      );
    }
    if (ownerReservation === undefined) {
      throw new Error(
        `SQLite database ("${pendingSqliteInit.targetPath}") is currently initializing asynchronously via initMigratedDb(). Await it or call closeDb() first.`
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
  dbPath: string,
  normalizedRequested: string,
  ownerReservation?: PendingSqliteInitReservation
): BetterSQLite3Database<typeof schema> {
  assertCompatibleActiveSqliteTarget(dbPath, normalizedRequested, ownerReservation);
  dbState.allowLegacyProjectWritesForTests = false;
  if (dbState.connection?.dialect === "sqlite") return dbState.connection.db;
  ensureDbDirExists(normalizedRequested);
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
  activeSqliteDbPaths.set(sqlite, normalizeSqliteTargetPath(dbPath));
  dbState.sqlite = sqlite;
  const db = drizzleSqlite(sqlite, { schema });
  dbState.connection = { dialect: "sqlite", db, schema };

  return db;
}

/**
 * Close the active database connection and coordinate release of any in-flight
 * `initMigratedDb()` target reservation (`A1R6-6`).
 */
export async function closeDb(): Promise<void> {
  const pending = pendingSqliteInit;
  if (pending) {
    pending.aborted = true;
    try {
      await pending.promise;
    } catch {
      // Ignore errors from the cancelled initialization.
    }
    if (pendingSqliteInit === pending) {
      pendingSqliteInit = null;
    }
  }
  await closeRuntimeDb();
}

/**
 * Initialize a SQLite database connection with a file path.
 * Configures WAL mode, busy timeout, and synchronous mode.
 */
export function initDb(dbPath: string): BetterSQLite3Database<typeof schema> {
  const normalizedRequested = normalizeSqliteTargetPath(dbPath);
  return openSqliteDbInternal(dbPath, normalizedRequested);
}

/**
 * Initialize an in-memory SQLite database for testing.
 * Creates all tables from the Drizzle schema.
 */
export function initTestDb(
  options: { strictProjects?: boolean } = {}
): BetterSQLite3Database<typeof schema> {
  if (pendingSqliteInit) {
    pendingSqliteInit.aborted = true;
    pendingSqliteInit = null;
  }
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
  } catch (error) {
    sqlite.close();
    throw error;
  }
  activeSqliteDbPaths.set(sqlite, ":memory:");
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
 * Reserves the canonical target synchronously before awaiting migration and
 * rejects if a different database target is active or initializing until
 * `closeDb()` completes (`A1R5-3`, `A1R6-6`, `A1R6-7`).
 */
export async function initMigratedDb(dbPath: string): Promise<void> {
  const normalizedTarget = normalizeSqliteTargetPath(dbPath);
  if (pendingSqliteInit !== null) {
    if (pendingSqliteInit.targetPath === normalizedTarget && !pendingSqliteInit.aborted) {
      return pendingSqliteInit.promise;
    }
    throw new Error(
      `A SQLite database ("${pendingSqliteInit.targetPath}") is currently initializing. Call closeDb() before opening "${dbPath}".`
    );
  }
  assertCompatibleActiveSqliteTarget(dbPath, normalizedTarget);

  const reservation: PendingSqliteInitReservation = {
    targetPath: normalizedTarget,
    promise: Promise.resolve(),
    aborted: false
  };
  pendingSqliteInit = reservation;

  const run = (async () => {
    try {
      if (dbPath === ":memory:" || dbPath === "") {
        openSqliteDbInternal(dbPath, normalizedTarget, reservation);
        const runner = new MigrationRunner(new SQLiteMigrationAdapter(dbState.sqlite!));
        await runner.migrate();
        if (reservation.aborted) {
          await closeRuntimeDb();
          throw new Error(`SQLite database initialization for "${dbPath}" was cancelled by closeDb().`);
        }
        return;
      }
      await migrateSqliteDb(dbPath);
      if (reservation.aborted) {
        throw new Error(`SQLite database initialization for "${dbPath}" was cancelled by closeDb().`);
      }
      openSqliteDbInternal(dbPath, normalizedTarget, reservation);
    } finally {
      if (pendingSqliteInit === reservation) {
        pendingSqliteInit = null;
      }
    }
  })();

  reservation.promise = run;
  return run;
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
