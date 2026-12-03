/**
 * Database connection manager for Drizzle ORM.
 *
 * Supports both SQLite (via better-sqlite3) and PostgreSQL (via postgres.js).
 * Use initDb() for SQLite and initPostgresDb() for Supabase/PostgreSQL.
 */

import Database from "better-sqlite3";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  drizzle as drizzleSqlite,
  type BetterSQLite3Database
} from "drizzle-orm/better-sqlite3";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { Sql } from "postgres";
import * as schema from "./schema/index.js";
import * as pgSchema from "./schema-pg/index.js";
import {
  MIGRATION_TRACKING_TABLE,
  MIGRATION_LOCK_TABLE
} from "./migrations/state.js";
import { MigrationRunner, SQLiteMigrationAdapter } from "./migrations/index.js";
import type { DBModel, ModelChangeEvent, ModelChangeMeta } from "./base-model.js";
import { POST_BASELINE_TABLE_DDL } from "./migrations/versions.js";
import { changeLogTriggerStatements } from "./migrations/change-log.js";
import {
  applySqliteBaseline,
  SQLITE_BASELINE_VERSION
} from "./migrations/sqlite-baseline.js";
export {
  TABLE_COLUMNS,
  getCreateSchemaSql
} from "./migrations/sqlite-baseline.js";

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

export type DbDialect = "sqlite" | "postgres";

/**
 * A Drizzle database instance backed by either SQLite (better-sqlite3) or
 * PostgreSQL (postgres.js). The two dialects expose the same query-builder
 * surface (`select`/`insert`/`update`/`delete`), so callers can work with
 * either transparently.
 */
export type NodetoolDatabase =
  | BetterSQLite3Database<typeof schema>
  | PgDatabase<PgQueryResultHKT, typeof pgSchema>;

export type DatabaseConnection =
  | {
      dialect: "sqlite";
      db: BetterSQLite3Database<typeof schema>;
      schema: typeof schema;
    }
  | {
      dialect: "postgres";
      db: PgDatabase<PgQueryResultHKT, typeof pgSchema>;
      schema: typeof pgSchema;
    };

let _connection: DatabaseConnection | null = null;
let _sqlite: Database.Database | null = null;
let _pgClient: Sql | null = null;
let _closeTestConnection: (() => Promise<void>) | null = null;
let _executeTestRaw: ((statement: string) => Promise<{ rows: unknown[] }>) | null = null;
let _allowLegacyProjectWritesForTests = false;

/**
 * Initialize a SQLite database connection with a file path.
 * Configures WAL mode, busy timeout, and synchronous mode.
 */
export function initDb(dbPath: string): BetterSQLite3Database<typeof schema> {
  _allowLegacyProjectWritesForTests = false;
  if (_connection?.dialect === "sqlite") return _connection.db;
  if (_connection?.dialect === "postgres") {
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
  _sqlite = sqlite;
  const db = drizzleSqlite(sqlite, { schema });
  _connection = { dialect: "sqlite", db, schema };

  return db;
}

const DEFAULT_PG_POOL_MAX = 10;
const TRANSACTION_POOLER_PORT = "6543";

export interface PostgresClientOptions {
  max: number;
  idle_timeout: number;
  connect_timeout: number;
  prepare: boolean;
}

/**
 * Options for the application's postgres.js client.
 *
 * `DATABASE_POOL_MAX` caps the connections one process opens. A Supabase
 * session-mode pooler gives every client its own server connection and
 * rejects a new one with `EMAXCONNSESSION` once its pool size is reached, so
 * the cap times the number of server processes must stay under that size.
 *
 * Port 6543 is Supabase's transaction-mode pooler, which shares server
 * connections between clients and cannot keep named prepared statements
 * across transactions, so prepared statements are turned off there.
 */
export function resolvePostgresClientOptions(
  connectionString: string,
  env: NodeJS.ProcessEnv = process.env
): PostgresClientOptions {
  const rawMax = env["DATABASE_POOL_MAX"]?.trim();
  let max = DEFAULT_PG_POOL_MAX;
  if (rawMax) {
    max = Number(rawMax);
    if (!Number.isInteger(max) || max < 1) {
      throw new Error(
        `DATABASE_POOL_MAX must be a positive integer, got "${rawMax}".`
      );
    }
  }
  let port = "";
  try {
    port = new URL(connectionString).port;
  } catch {
    /* postgres.js reports a malformed URL itself */
  }
  return {
    max,
    idle_timeout: 20,
    connect_timeout: 10,
    prepare: port !== TRANSACTION_POOLER_PORT
  };
}

/**
 * Initialize a PostgreSQL database connection.
 * Accepts a connection string (e.g. Supabase DATABASE_URL or DIRECT_URL).
 *
 * For Supabase, use the connection pooler URL (port 6543, transaction mode)
 * for the application, and the direct URL (port 5432) for migrations.
 * Migrations must be run separately via MigrationRunner + PostgresJsMigrationAdapter.
 * See {@link resolvePostgresClientOptions} for the pool size and pooler mode.
 */
export async function initPostgresDb(connectionString: string): Promise<void> {
  _allowLegacyProjectWritesForTests = false;
  if (_connection?.dialect === "postgres") return;
  if (_connection?.dialect === "sqlite") {
    throw new Error(
      "A SQLite connection is already active. Call closeDb() before switching to PostgreSQL."
    );
  }

  // Dynamic import so that the `postgres` package is only loaded when needed,
  // keeping the SQLite-only path free of the extra dependency at runtime.
  const { default: postgres } = await import("postgres");
  const { drizzle: drizzlePg } = await import("drizzle-orm/postgres-js");

  const client = postgres(
    connectionString,
    resolvePostgresClientOptions(connectionString)
  );

  _pgClient = client;
  _connection = {
    dialect: "postgres",
    db: drizzlePg(client, { schema: pgSchema }),
    schema: pgSchema
  };
}

/**
 * Open an existing SQLite file for reads only. Unlike `initDb` it creates no
 * file, sets no journal mode and applies no baseline, so the open writes
 * nothing. The connection runs under `query_only`.
 */
export function initReadOnlyDb(dbPath: string): BetterSQLite3Database<typeof schema> {
  if (_connection) {
    throw new Error("Call closeDb() before opening another connection.");
  }
  _allowLegacyProjectWritesForTests = false;
  const sqlite = new Database(dbPath, { fileMustExist: true, timeout: 5000 });
  // A host that opened the file query_only refuses a second PRAGMA set.
  if (!sqlite.pragma("query_only", { simple: true })) sqlite.pragma("query_only = ON");
  _sqlite = sqlite;
  const db = drizzleSqlite(sqlite, { schema });
  _connection = { dialect: "sqlite", db, schema };
  return db;
}

/**
 * Open a migrated SQLite database for writes, with no baseline and no
 * migration: the native Host's write instance, whose schema guard checked
 * the file at open.
 */
export function initWritableDb(dbPath: string): BetterSQLite3Database<typeof schema> {
  if (_connection) {
    throw new Error("Call closeDb() before opening another connection.");
  }
  _allowLegacyProjectWritesForTests = false;
  const sqlite = new Database(dbPath, { fileMustExist: true, timeout: 30000 });
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("synchronous = NORMAL");
  _sqlite = sqlite;
  const db = drizzleSqlite(sqlite, { schema });
  _connection = { dialect: "sqlite", db, schema };
  return db;
}

/**
 * Initialize an in-memory SQLite database for testing.
 * Creates all tables from the Drizzle schema.
 */
export function initTestDb(
  options: { strictProjects?: boolean } = {}
): BetterSQLite3Database<typeof schema> {
  _allowLegacyProjectWritesForTests = options.strictProjects !== true;
  if (_sqlite) {
    try {
      _sqlite.close();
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
  _sqlite = sqlite;
  const db = drizzleSqlite(sqlite, { schema });
  _connection = { dialect: "sqlite", db, schema };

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

/** Install an isolated test driver without adding it to production dependencies. */
export function setTestDatabaseConnection(
  connection: DatabaseConnection,
  close: () => Promise<void>,
  executeRaw: (statement: string) => Promise<{ rows: unknown[] }>
): void {
  if (_connection) {
    throw new Error("Call closeDb() before installing a test connection.");
  }
  _allowLegacyProjectWritesForTests = false;
  _connection = connection;
  _closeTestConnection = close;
  _executeTestRaw = executeRaw;
}

/** Compatibility for old fixtures that predate project rows. Never enabled outside initTestDb. */
export function allowLegacyProjectWritesForTests(): boolean {
  return _allowLegacyProjectWritesForTests;
}

/**
 * The transaction a `withTransaction` body runs in. PostgreSQL keeps the
 * transaction's own handle. SQLite has one connection, so the handle is the
 * connection itself and the store only marks the body as inside.
 */
interface AmbientTransaction {
  connection: DatabaseConnection;
  // False once the transaction committed or rolled back. Work the body
  // started keeps this store after that, so every reader checks it.
  active: boolean;
  // Set by `withHeldEffects`: the notifications the body raised.
  held: HeldNotification[] | null;
}

/** A notification that a `withHeldEffects` body raised. */
export interface HeldNotification {
  instance: DBModel;
  event: ModelChangeEvent;
  meta?: ModelChangeMeta;
}

/** The transaction the caller runs in, while it is still open. */
function activeTransaction(): AmbientTransaction | undefined {
  const store = _ambient?.getStore();
  return store?.active ? store : undefined;
}

// Created by the first transaction, so a host without node:async_hooks,
// such as the native runner's guest bundle, can load this module.
let _ambient: AsyncLocalStorage<AmbientTransaction> | null = null;

function ambientStore(): AsyncLocalStorage<AmbientTransaction> {
  _ambient ??= new AsyncLocalStorage<AmbientTransaction>();
  return _ambient;
}
// The SQLite transaction that is open now, if any. Code outside its body
// that reaches the database while it is open would write into it.
let _openSqliteTransaction: AmbientTransaction | null = null;

/** The active driver and its own schema. Narrow the dialect before querying. */
export function getDatabase(): DatabaseConnection {
  if (!_connection) {
    throw new Error("Database not initialized. Call initDb() or initPostgresDb() first.");
  }
  const inside = activeTransaction();
  if (inside) return inside.connection;
  if (_openSqliteTransaction) {
    throw new Error(
      "The database is inside a transaction that another task opened. " +
        "A withTransaction body must not wait on anything but the database."
    );
  }
  return _connection;
}

/** Whether the caller runs inside a `withTransaction` body. */
export function inTransaction(): boolean {
  return activeTransaction() !== undefined;
}

/**
 * Runs `body` in one database transaction. Every query that reaches the
 * database through `getDatabase()` or `getPortableDb()` inside the body,
 * including those of model methods, runs in it. The transaction commits when
 * the body resolves and rolls back when it throws. A call inside a body runs
 * in the outer transaction.
 *
 * PostgreSQL runs the body in a driver transaction, so other requests keep
 * their own connections meanwhile.
 *
 * SQLite has one connection that every request shares. The body starts at a
 * new turn of the event loop, when nothing else is queued, and must await
 * only database calls. Those complete without returning to the event loop,
 * so no other request runs until the transaction ends. A body that waits on
 * anything else, such as a file or the network, lets other requests run
 * while it is open: their queries throw instead of writing into it.
 */
export async function withTransaction<T>(body: () => Promise<T>): Promise<T> {
  if (activeTransaction()) return body();
  return runTransaction(body, null);
}

/**
 * Runs `body` as {@link withTransaction} does, for a save whose caller does
 * the work after the commit itself. Inside it a model writes its row and
 * nothing else: the project file sync does not run, and observer
 * notifications are returned instead of sent. The caller sends them after
 * this resolves. It starts a transaction of its own, so it throws inside one.
 */
export async function withHeldEffects<T>(
  body: () => Promise<T>
): Promise<{ result: T; held: HeldNotification[] }> {
  if (activeTransaction()) {
    throw new Error("withHeldEffects cannot run inside a transaction.");
  }
  const held: HeldNotification[] = [];
  return { result: await runTransaction(body, held), held };
}

/** The notifications held by the caller's `withHeldEffects`, if it runs in one. */
export function heldNotifications(): HeldNotification[] | null {
  return activeTransaction()?.held ?? null;
}

/**
 * Runs `body` in a savepoint of the caller's transaction. When it throws, its
 * writes are rolled back, the error is thrown on, and the transaction can
 * continue. PostgreSQL refuses every statement after a failed one without it.
 */
export async function withSavepoint<T>(body: () => Promise<T>): Promise<T> {
  const outer = activeTransaction();
  if (!outer) throw new Error("withSavepoint needs a transaction.");
  const heldBefore = outer.held?.length ?? 0;
  try {
    if (outer.connection.dialect === "postgres") {
      const connection = outer.connection;
      return await connection.db.transaction(async (tx) => {
        const store: AmbientTransaction = {
          connection: { ...connection, db: tx },
          active: true,
          held: outer.held
        };
        try {
          return await ambientStore().run(store, body);
        } finally {
          store.active = false;
        }
      });
    }
    const sqlite = getRawDb();
    sqlite.exec("SAVEPOINT nodetool_savepoint");
    try {
      const result = await body();
      sqlite.exec("RELEASE nodetool_savepoint");
      return result;
    } catch (error) {
      sqlite.exec("ROLLBACK TO nodetool_savepoint");
      sqlite.exec("RELEASE nodetool_savepoint");
      throw error;
    }
  } catch (error) {
    if (outer.held) outer.held.length = heldBefore;
    throw error;
  }
}

async function runTransaction<T>(
  body: () => Promise<T>,
  held: HeldNotification[] | null
): Promise<T> {
  const ambient = ambientStore();
  const connection = getDatabase();
  if (connection.dialect === "postgres") {
    return connection.db.transaction(async (tx) => {
      const store: AmbientTransaction = {
        connection: { ...connection, db: tx },
        active: true,
        held
      };
      try {
        return await ambient.run(store, body);
      } finally {
        store.active = false;
      }
    });
  }
  const sqlite = _sqlite;
  if (!sqlite) {
    throw new Error("withTransaction needs the SQLite connection that initDb() opened.");
  }
  await new Promise<void>((resolve) => setImmediate(resolve));
  const store: AmbientTransaction = { connection, active: true, held };
  sqlite.exec("BEGIN IMMEDIATE");
  _openSqliteTransaction = store;
  try {
    const result = await ambient.run(store, body);
    sqlite.exec("COMMIT");
    return result;
  } catch (error) {
    if (sqlite.inTransaction) sqlite.exec("ROLLBACK");
    throw error;
  } finally {
    store.active = false;
    _openSqliteTransaction = null;
  }
}

/**
 * The shared asynchronous query-builder surface implemented by both drivers.
 *
 * The SQLite projection types select, insert, update, delete, where, returning,
 * and onConflictDoUpdate builders. Await their execution. Column codecs match
 * the PostgreSQL declarations, so ordinary CRUD shares the SQLite schema.
 * Synchronous get/run/all methods, transactions, and row locks are outside this
 * contract. Use getDatabase() and narrow its dialect for those operations.
 */
export function getPortableDb(): BetterSQLite3Database<typeof schema> {
  return portableDbOf(getDatabase().db);
}

/**
 * The portable surface over `db`, a connection or a PostgreSQL transaction
 * on it, under the contract {@link getPortableDb} describes.
 */
export function portableDbOf(db: NodetoolDatabase): BetterSQLite3Database<typeof schema> {
  return db as BetterSQLite3Database<typeof schema>;
}

/** @deprecated Use getPortableDb(). Retained for one release for public API compatibility. */
export const getDb = getPortableDb;

/**
 * The transaction handle a `db.transaction` callback receives.
 *
 * This type describes synchronous SQLite callbacks. Use the narrowed
 * getDatabase().db.transaction callback for PostgreSQL transaction types.
 */
export type DbTransaction = Parameters<
  Parameters<BetterSQLite3Database<typeof schema>["transaction"]>[0]
>[0];

/**
 * Adds `FOR UPDATE` row locking to a select, on the Postgres branch.
 *
 * Row locks are outside the {@link getPortableDb} contract. Use this helper
 * only after narrowing the active connection to PostgreSQL. It throws when
 * the query builder cannot lock rows.
 */
export function forUpdate<Q>(query: Q): Q {
  const lockable = query as { for?: (mode: "update") => Q };
  if (!lockable.for) {
    throw new Error(
      "forUpdate() requires a Postgres query builder; branch on getDbType()."
    );
  }
  return lockable.for("update");
}

export function getDbType(): DbDialect {
  return _connection?.dialect ?? "sqlite";
}

/**
 * Get the underlying better-sqlite3 Database instance for raw queries.
 * Only available when using SQLite.
 */
export function getRawDb(): Database.Database {
  if (!_sqlite)
    throw new Error(
      "SQLite database not initialized. Raw access is only available for SQLite."
    );
  return _sqlite;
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

/** Execute dynamic SQL against the active database connection. */
export async function executeRaw(sql: string): Promise<{ rows: unknown[] }> {
  if (_connection?.dialect === "postgres") {
    if (_executeTestRaw) {
      return _executeTestRaw(sql);
    }
    if (!_pgClient) throw new Error("PostgreSQL database not initialized.");
    return { rows: await _pgClient.unsafe(sql) };
  }
  if (!_sqlite) throw new Error("SQLite database not initialized.");
  return { rows: _sqlite.prepare(sql).all() as unknown[] };
}

/**
 * Verify the database connection is alive with a lightweight query.
 * Dialect-aware: runs `select 1` over the active client. Throws if the
 * database is not initialized or the query fails.
 *
 * This is called by the process watchdog every 30 seconds. Do not use an
 * SQLite integrity pragma here: `quick_check` scans the database and can hold
 * the synchronous connection for several seconds on a large local database.
 */
export async function pingDb(): Promise<void> {
  if (!_connection)
    throw new Error(
      "Database not initialized. Call initDb() or initPostgresDb() first."
    );
  if (_connection?.dialect === "postgres") {
    if (_executeTestRaw) {
      await _executeTestRaw("select 1");
      return;
    }
    if (!_pgClient) throw new Error("PostgreSQL client not initialized.");
    await _pgClient`select 1`;
    return;
  }
  if (!_sqlite) throw new Error("SQLite database not initialized.");
  _sqlite.prepare("select 1").get();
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

/**
 * Close the database connection and reset state.
 * For PostgreSQL, returns a Promise that resolves once the connection pool is drained.
 */
export async function closeDb(): Promise<void> {
  if (_sqlite) {
    try {
      _sqlite.close();
    } catch {
      /* ignore */
    }
    _sqlite = null;
  }
  if (_pgClient) {
    try {
      await _pgClient.end();
    } catch {
      /* ignore */
    }
    _pgClient = null;
  }
  const closeTestConnection = _closeTestConnection;
  _closeTestConnection = null;
  _executeTestRaw = null;
  _connection = null;
  if (closeTestConnection) {
    await closeTestConnection();
  }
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

/** The normal application pool, for PostgreSQL-specific transports. */
export function getPostgresClient(): Sql {
  if (!_pgClient) { throw new Error("PostgreSQL database not initialized."); }
  return _pgClient;
}
