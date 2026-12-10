/**
 * Shared database connection state and dialect-agnostic query/transaction
 * helpers.
 *
 * Kept free of driver initializers (`node:sqlite`, `postgres`,
 * `drizzle-orm/postgres-js`), `schema-pg` runtime imports, and migrations so
 * domain models and guest-safe subpath exports (`./db-sqlite`, `./reads`,
 * `./documents`) never pull in PostgreSQL or migration code.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import type { DatabaseSync } from "node:sqlite";
import type { NodeSqliteDatabase } from "@nodetool-ai/models-core/node-sqlite";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { Sql } from "postgres";
import type * as schema from "./schema/index.js";
import type * as pgSchema from "./schema-pg/index.js";
import type { DBModel, ModelChangeEvent, ModelChangeMeta } from "./base-model.js";

export type DbDialect = "sqlite" | "postgres";

/**
 * A Drizzle database instance backed by either SQLite (`node:sqlite`) or
 * PostgreSQL (postgres.js). The two dialects expose the same query-builder
 * surface (`select`/`insert`/`update`/`delete`), so callers can work with
 * either transparently.
 */
export type NodetoolDatabase =
  | NodeSqliteDatabase<typeof schema>
  | PgDatabase<PgQueryResultHKT, typeof pgSchema>;

export type DatabaseConnection =
  | {
      dialect: "sqlite";
      db: NodeSqliteDatabase<typeof schema>;
      schema: typeof schema;
    }
  | {
      dialect: "postgres";
      db: PgDatabase<PgQueryResultHKT, typeof pgSchema>;
      schema: typeof pgSchema;
    };

export interface PendingSqliteInitReservation {
  readonly targetPath: string;
  promise: Promise<void>;
  aborted: boolean;
}

/**
 * Shared singleton connection state mutated by `db-sqlite.ts`,
 * `db-postgres.ts`, and `db.ts`. Internal to `@nodetool-ai/models`.
 */
export interface DbRuntimeState {
  connection: DatabaseConnection | null;
  sqlite: DatabaseSync | null;
  activeSqlitePath: string | null;
  pendingSqliteInit: PendingSqliteInitReservation | null;
  pgClient: Sql | null;
  closeTestConnection: (() => Promise<void>) | null;
  executeTestRaw: ((statement: string) => Promise<{ rows: unknown[] }>) | null;
  allowLegacyProjectWritesForTests: boolean;
}

export const dbState: DbRuntimeState = {
  connection: null,
  sqlite: null,
  activeSqlitePath: null,
  pendingSqliteInit: null,
  pgClient: null,
  closeTestConnection: null,
  executeTestRaw: null,
  allowLegacyProjectWritesForTests: false
};

/** Install an isolated test driver without adding it to production dependencies. */
export function setTestDatabaseConnection(
  connection: DatabaseConnection,
  close: () => Promise<void>,
  executeRawFn: (statement: string) => Promise<{ rows: unknown[] }>
): void {
  if (dbState.pendingSqliteInit) {
    throw new Error(
      `A SQLite database ("${dbState.pendingSqliteInit.targetPath}") is currently initializing. Call closeDb() before installing a test connection.`
    );
  }
  if (dbState.connection) {
    throw new Error("Call closeDb() before installing a test connection.");
  }
  dbState.allowLegacyProjectWritesForTests = false;
  dbState.connection = connection;
  dbState.closeTestConnection = close;
  dbState.executeTestRaw = executeRawFn;
}

/** Compatibility for old fixtures that predate project rows. Never enabled outside initTestDb. */
export function allowLegacyProjectWritesForTests(): boolean {
  return dbState.allowLegacyProjectWritesForTests;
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
  if (!dbState.connection) {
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
  return dbState.connection;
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
  const sqlite = dbState.sqlite;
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
    if (sqlite.isOpen && sqlite.isTransaction) sqlite.exec("ROLLBACK");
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
export function getPortableDb(): NodeSqliteDatabase<typeof schema> {
  return portableDbOf(getDatabase().db);
}

/**
 * The portable surface over `db`, a connection or a PostgreSQL transaction
 * on it, under the contract {@link getPortableDb} describes.
 */
export function portableDbOf(db: NodetoolDatabase): NodeSqliteDatabase<typeof schema> {
  return db as NodeSqliteDatabase<typeof schema>;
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
  Parameters<NodeSqliteDatabase<typeof schema>["transaction"]>[0]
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
  return dbState.connection?.dialect ?? "sqlite";
}

/**
 * Get the underlying `node:sqlite` DatabaseSync instance for raw queries.
 * Only available when using SQLite.
 */
export function getRawDb(): DatabaseSync {
  if (!dbState.sqlite) {
    throw new Error(
      "SQLite database not initialized. Raw access is only available for SQLite."
    );
  }
  return dbState.sqlite;
}

/** Execute dynamic SQL against the active database connection. */
export async function executeRaw(sql: string): Promise<{ rows: unknown[] }> {
  if (dbState.connection?.dialect === "postgres") {
    if (dbState.executeTestRaw) {
      return dbState.executeTestRaw(sql);
    }
    if (!dbState.pgClient) throw new Error("PostgreSQL database not initialized.");
    return { rows: await dbState.pgClient.unsafe(sql) };
  }
  if (!dbState.sqlite) throw new Error("SQLite database not initialized.");
  return { rows: dbState.sqlite.prepare(sql).all() as unknown[] };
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
  if (!dbState.connection) {
    throw new Error(
      "Database not initialized. Call initDb() or initPostgresDb() first."
    );
  }
  if (dbState.connection.dialect === "postgres") {
    if (dbState.executeTestRaw) {
      await dbState.executeTestRaw("select 1");
      return;
    }
    if (!dbState.pgClient) throw new Error("PostgreSQL client not initialized.");
    await dbState.pgClient`select 1`;
    return;
  }
  if (!dbState.sqlite) throw new Error("SQLite database not initialized.");
  dbState.sqlite.prepare("select 1").get();
}

/**
 * Close only the active database connection without awaiting `pendingSqliteInit`.
 * Used internally by `initMigratedDb()` when its own reservation is cancelled.
 */
export async function closeActiveConnectionOnly(): Promise<void> {
  if (dbState.sqlite) {
    // A1R8-1: Never clear `dbState.sqlite`, `dbState.connection`, or
    // `dbState.activeSqlitePath` when native `sqlite.close()` throws (e.g. a
    // live statement iterator keeps the connection open and writable). Rethrow
    // so callers keep `writer.lock` held and retry until native close succeeds.
    dbState.sqlite.close();
    dbState.sqlite = null;
  }
  dbState.activeSqlitePath = null;
  if (dbState.pgClient) {
    try {
      await dbState.pgClient.end();
    } catch {
      /* ignore */
    }
    dbState.pgClient = null;
  }
  const closeTestConnection = dbState.closeTestConnection;
  dbState.closeTestConnection = null;
  dbState.executeTestRaw = null;
  dbState.connection = null;
  if (closeTestConnection) {
    await closeTestConnection();
  }
}

/**
 * Close the database connection and reset state, cancelling and awaiting any
 * in-flight SQLite initialization reservation (`A1R6-6`, `A1R7-10`).
 * For PostgreSQL, returns a Promise that resolves once the connection pool is drained.
 */
export async function closeDb(): Promise<void> {
  while (dbState.pendingSqliteInit) {
    const pending = dbState.pendingSqliteInit;
    pending.aborted = true;
    try {
      await pending.promise;
    } catch {
      // Ignore errors from the cancelled initialization.
    }
    if (dbState.pendingSqliteInit === pending) {
      dbState.pendingSqliteInit = null;
    }
  }
  await closeActiveConnectionOnly();
}
