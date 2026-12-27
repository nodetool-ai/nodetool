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
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { sql as drizzleSql } from "drizzle-orm";
import type { ExtractTablesWithRelations } from "drizzle-orm/relations";
import type { NodeSqliteDatabase } from "@nodetool-ai/models-core/node-sqlite";
import type {
  DaemonSqlClient,
  DaemonSqlDatabase,
  DaemonSqlSavepointAction,
  DaemonSqliteDatabase,
  DaemonSqliteError,
  DaemonSqliteTransaction
} from "@nodetool-ai/models-core/daemon-sqlite";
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
  | DaemonSqliteDatabase<typeof schema>
  | DaemonSqliteTransaction<typeof schema, ExtractTablesWithRelations<typeof schema>>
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

export interface RawWriteResult {
  rows: Record<string, unknown>[];
  changes: number;
  lastInsertRowid?: number | bigint;
}

export interface DaemonWriteEventRevision {
  updatedAt: string;
  schemaVersion?: number | null;
}

/** Write-event envelope attached to daemon `sql.tx.commit` / `sql.exec` / `sql.batch`. */
export interface DaemonWriteEvent {
  kind: string;
  id: string;
  projectId?: string | null;
  change: "created" | "updated" | "deleted" | "resync" | "revoked";
  revision?: DaemonWriteEventRevision | null;
  ops?: unknown[];
}

/**
 * Runtime operations installed by `initDaemonDb()` in `db-daemon.ts` so
 * `db-runtime.ts` stays free of driver runtime imports for guest bundles.
 */
export interface DaemonRuntimeAdapter {
  readonly client: DaemonSqlClient;
  readonly database?: DaemonSqlDatabase;
  readonly ownsClient: boolean;
  call?(
    method: string,
    params?: Record<string, unknown>
  ): Promise<{ result: unknown; payload?: Uint8Array }>;
  runTransaction<T>(
    body: (tx: {
      connection: DatabaseConnection;
      txId: string;
      markClosed: () => void;
      isClosed: () => boolean;
      pendingEvents: DaemonWriteEvent[];
    }) => Promise<T>
  ): Promise<T>;
  savepoint(
    txId: string,
    action: DaemonSqlSavepointAction,
    name: string,
    onClosed: () => void
  ): Promise<void>;
  isTransactionClosedError(error: unknown): boolean;
  mapSqlError?(error: unknown): DaemonSqliteError | null;
  executeQuery(
    statement: string,
    params?: readonly unknown[],
    txId?: string,
    onClosed?: () => void
  ): Promise<{ rows: Record<string, unknown>[] }>;
  executeWrite(
    statement: string,
    params?: readonly unknown[],
    txId?: string,
    onClosed?: () => void
  ): Promise<RawWriteResult>;
  close(): Promise<void>;
}

/**
 * Shared singleton connection state mutated by `db-sqlite.ts`,
 * `db-daemon.ts`, `db-postgres.ts`, and `db.ts`. Internal to `@nodetool-ai/models`.
 */
export interface DbRuntimeState {
  connection: DatabaseConnection | null;
  sqlite: DatabaseSync | null;
  activeSqlitePath: string | null;
  pendingSqliteInit: PendingSqliteInitReservation | null;
  daemon: DaemonRuntimeAdapter | null;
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
  daemon: null,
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

/** Options for {@link withTransaction}. */
export interface TransactionOptions {
  /**
   * On direct local SQLite, raise `PRAGMA synchronous = FULL` immediately
   * before `BEGIN IMMEDIATE` and restore `PRAGMA synchronous = NORMAL` after
   * `COMMIT`/`ROLLBACK` within the exclusive transaction turn.
   */
  readonly fullSync?: boolean;
}

const MODEL_RESOURCE_TYPE_TO_DAEMON_KIND: Readonly<Record<string, string>> = {
  workflow: "workflow",
  timelinesequence: "timeline",
  imagedocument: "image_document",
  storyboard: "storyboard",
  script: "script",
  jsscript: "jsscript",
  application: "application",
  game: "game",
  project: "project",
  asset: "asset",
  entity: "entity",
  setting: "setting",
  thread: "thread",
  message: "message"
};

function cloneOpsForWire(ops: unknown[]): unknown[] {
  if (typeof structuredClone === "function") {
    return structuredClone(ops);
  }
  return JSON.parse(JSON.stringify(ops)) as unknown[];
}

/**
 * Translate a `ModelObserver` notification into a daemon `DaemonWriteEvent`,
 * or `null` when the model is not one of the daemon-watched resource kinds.
 */
export function modelChangeToDaemonWriteEvent(
  instance: DBModel,
  event: ModelChangeEvent,
  meta?: ModelChangeMeta
): DaemonWriteEvent | null {
  const resourceType = instance.constructor.name.toLowerCase();
  const kind = MODEL_RESOURCE_TYPE_TO_DAEMON_KIND[resourceType];
  if (!kind) {
    return null;
  }
  const rawId = instance.partitionValue();
  const id =
    typeof rawId === "string" || typeof rawId === "number" ? String(rawId) : "";
  if (!id) {
    return null;
  }
  const writeEvent: DaemonWriteEvent = {
    kind,
    id,
    change: event
  };
  const projectId = instance["project_id"];
  if (typeof projectId === "string" && projectId.length > 0) {
    writeEvent.projectId = projectId;
  }
  const updatedAt = instance["updated_at"];
  if (
    event !== "deleted" &&
    typeof updatedAt === "string" &&
    updatedAt.length > 0
  ) {
    const schemaVersion = meta?.schemaVersion ?? instance["schema_version"];
    writeEvent.revision =
      typeof schemaVersion === "number"
        ? { updatedAt, schemaVersion }
        : { updatedAt };
  }
  if (meta?.ops?.length) {
    writeEvent.ops = cloneOpsForWire(meta.ops);
  }
  return writeEvent;
}

const MAX_COMMITTED_DAEMON_TX_EVENTS = 2048;
const committedHeldNotifications = new WeakSet<HeldNotification>();
const committedDaemonTxEvents = new Map<string, number>();

function daemonEventDedupKey(event: DaemonWriteEvent): string {
  return `${event.kind}\0${event.id}\0${event.change}\0${event.revision?.updatedAt ?? ""}`;
}

function recordCommittedDaemonTxEvents(
  entries: readonly { item: HeldNotification; event: DaemonWriteEvent }[]
): void {
  for (const { item, event } of entries) {
    committedHeldNotifications.add(item);
    const key = daemonEventDedupKey(event);
    const prev = committedDaemonTxEvents.get(key) ?? 0;
    if (prev === 0 && committedDaemonTxEvents.size >= MAX_COMMITTED_DAEMON_TX_EVENTS) {
      const oldest = committedDaemonTxEvents.keys().next().value;
      if (oldest !== undefined) {
        committedDaemonTxEvents.delete(oldest);
      }
    }
    committedDaemonTxEvents.set(key, prev + 1);
  }
}

/**
 * Consume one matching event that was already committed atomically on
 * `sql.tx.commit` by a `withHeldEffects` transaction. Returns `true` if a
 * matching committed event was consumed (so a post-commit observer bridge can
 * skip sending a duplicate `sql.batch`), or `false` otherwise.
 */
export function consumeCommittedDaemonTxEvent(event: DaemonWriteEvent): boolean {
  const key = daemonEventDedupKey(event);
  const count = committedDaemonTxEvents.get(key);
  if (!count) {
    return false;
  }
  if (count <= 1) {
    committedDaemonTxEvents.delete(key);
  } else {
    committedDaemonTxEvents.set(key, count - 1);
  }
  return true;
}

/**
 * Whether a specific `HeldNotification` object from `withHeldEffects` was
 * already committed atomically on `sql.tx.commit`.
 */
export function isHeldNotificationCommittedOnDaemon(item: HeldNotification): boolean {
  return committedHeldNotifications.has(item);
}

interface AmbientDaemonTx {
  readonly adapter: DaemonRuntimeAdapter;
  readonly txId: string;
  readonly markClosed: () => void;
  readonly isClosed: () => boolean;
  readonly pendingEvents: DaemonWriteEvent[];
  readonly heldEvents: Array<{ item: HeldNotification; event: DaemonWriteEvent }>;
  nextSavepoint: number;
}

/**
 * The transaction a `withTransaction` body runs in. PostgreSQL and daemon
 * SQLite keep the transaction's own handle. Local SQLite has one connection,
 * so the handle is the connection itself and the store only marks the body
 * as inside.
 */
interface AmbientTransaction {
  connection: DatabaseConnection;
  // False once the transaction committed or rolled back. Work the body
  // started keeps this store after that, so every reader checks it.
  active: boolean;
  // Set by `withHeldEffects`: the notifications the body raised.
  held: HeldNotification[] | null;
  // Set when running on a daemon-backed SQLite transaction lease.
  daemonTx?: AmbientDaemonTx;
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

// Capture the real macrotask scheduler at module load time so tests using
// `vi.useFakeTimers()` do not stall local SQLite `withTransaction()` calls.
const scheduleImmediate =
  typeof setImmediate === "function" ? setImmediate.bind(globalThis) : undefined;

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
export async function withTransaction<T>(
  body: () => Promise<T>,
  options?: TransactionOptions
): Promise<T> {
  if (activeTransaction()) return body();
  return runTransaction(body, null, options);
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
 * Record a model notification inside an active `withHeldEffects` transaction.
 * Returns `true` if captured (meaning local `ModelObserver` callbacks must be
 * withheld until after commit). When running on a daemon-backed transaction,
 * also attaches the translated `DaemonWriteEvent` to `sql.tx.commit` so it
 * commits atomically with the rows and rolls back cleanly with savepoints or
 * transaction aborts.
 */
export function recordHeldNotification(item: HeldNotification): boolean {
  const tx = activeTransaction();
  if (!tx || !tx.held) {
    return false;
  }
  tx.held.push(item);
  if (tx.daemonTx) {
    const writeEvent = modelChangeToDaemonWriteEvent(
      item.instance,
      item.event,
      item.meta
    );
    if (writeEvent) {
      tx.daemonTx.pendingEvents.push(writeEvent);
      tx.daemonTx.heldEvents.push({ item, event: writeEvent });
    }
  }
  return true;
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
  const daemonEventsBefore = outer.daemonTx?.pendingEvents.length ?? 0;
  const heldEventsBefore = outer.daemonTx?.heldEvents.length ?? 0;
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
    if (outer.daemonTx) {
      const daemonTx = outer.daemonTx;
      const name = `nt_sp_${daemonTx.nextSavepoint++}`;
      await daemonTx.adapter.savepoint(daemonTx.txId, "create", name, daemonTx.markClosed);
      try {
        const result = await body();
        if (!daemonTx.isClosed()) {
          await daemonTx.adapter.savepoint(daemonTx.txId, "release", name, daemonTx.markClosed);
        }
        return result;
      } catch (error) {
        if (!daemonTx.isClosed() && !daemonTx.adapter.isTransactionClosedError(error)) {
          try {
            await daemonTx.adapter.savepoint(daemonTx.txId, "rollback", name, daemonTx.markClosed);
          } catch {
            // Preserve the original failure from the savepoint body.
          }
          if (!daemonTx.isClosed()) {
            try {
              await daemonTx.adapter.savepoint(daemonTx.txId, "release", name, daemonTx.markClosed);
            } catch {
              // Some engines release the savepoint during rollback; ignore cleanup failure.
            }
          }
        }
        throw error;
      }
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
    if (outer.daemonTx) {
      outer.daemonTx.pendingEvents.length = daemonEventsBefore;
      outer.daemonTx.heldEvents.length = heldEventsBefore;
    }
    throw error;
  }
}

async function runTransaction<T>(
  body: () => Promise<T>,
  held: HeldNotification[] | null,
  options?: TransactionOptions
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
  const daemon = dbState.daemon;
  if (daemon) {
    const heldEvents: Array<{ item: HeldNotification; event: DaemonWriteEvent }> = [];
    const result = await daemon.runTransaction(async (txHandle) => {
      const store: AmbientTransaction = {
        connection: txHandle.connection,
        active: true,
        held,
        daemonTx: {
          adapter: daemon,
          txId: txHandle.txId,
          markClosed: txHandle.markClosed,
          isClosed: txHandle.isClosed,
          pendingEvents: txHandle.pendingEvents,
          heldEvents,
          nextSavepoint: 1
        }
      };
      try {
        return await ambient.run(store, body);
      } finally {
        store.active = false;
      }
    });
    if (heldEvents.length > 0) {
      recordCommittedDaemonTxEvents(heldEvents);
    }
    return result;
  }
  const sqlite = dbState.sqlite;
  if (!sqlite) {
    throw new Error("withTransaction needs the SQLite connection that initDb() opened.");
  }
  await new Promise<void>((resolve) => {
    if (scheduleImmediate) {
      scheduleImmediate(resolve);
    } else {
      queueMicrotask(resolve);
    }
  });
  if (_openSqliteTransaction) {
    throw new Error(
      "The database is inside a transaction that another task opened. " +
        "A withTransaction body must not wait on anything but the database."
    );
  }
  const fullSync = options?.fullSync === true;
  if (fullSync) {
    sqlite.exec("PRAGMA synchronous = FULL");
  }
  const store: AmbientTransaction = { connection, active: true, held };
  try {
    sqlite.exec("BEGIN IMMEDIATE");
  } catch (error) {
    if (fullSync && sqlite.isOpen) {
      sqlite.exec("PRAGMA synchronous = NORMAL");
    }
    throw error;
  }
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
    if (fullSync && sqlite.isOpen) {
      sqlite.exec("PRAGMA synchronous = NORMAL");
    }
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
 * The portable transaction handle passed to transactional helpers.
 * Matches the query-builder surface returned by {@link getPortableDb}.
 */
export type DbTransaction = NodeSqliteDatabase<typeof schema>;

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

/** Whether the active SQLite connection is backed by `nodetool-daemon`'s `sql.v1`. */
export function isDaemonDb(): boolean {
  return dbState.daemon !== null;
}

/**
 * Invoke an RPC method on the active `nodetool-daemon` client (e.g. `secrets.*`).
 * Throws when the active database is not daemon-backed or the client does not
 * expose `call()`.
 */
export async function callDaemon(
  method: string,
  params?: Record<string, unknown>
): Promise<{ result: unknown; payload?: Uint8Array }> {
  const daemon = dbState.daemon;
  if (!daemon) {
    throw new Error(`Daemon RPC "${method}" requires an active daemon database connection.`);
  }
  if (!daemon.call) {
    throw new Error(
      `Daemon RPC "${method}" is unavailable because the daemon client does not expose call().`
    );
  }
  return daemon.call(method, params);
}

/**
 * Invoke a transaction-aware daemon RPC (such as `mutations.*`), automatically
 * attaching the active daemon SQL transaction's `txId` when called inside
 * `withTransaction` / `withHeldEffects`, mapping `sql_error` to
 * `DaemonSqliteError`, and marking the transaction closed if SQLite rolled it
 * back.
 */
export async function callDaemonInTx(
  method: string,
  params?: Record<string, unknown>
): Promise<{ result: unknown; payload?: Uint8Array }> {
  const daemon = dbState.daemon;
  if (!daemon) {
    throw new Error(`Daemon RPC "${method}" requires an active daemon database connection.`);
  }
  if (!daemon.call) {
    throw new Error(
      `Daemon RPC "${method}" is unavailable because the daemon client does not expose call().`
    );
  }
  const daemonTx = activeTransaction()?.daemonTx;
  const effectiveParams =
    daemonTx !== undefined
      ? { ...(params ?? {}), txId: daemonTx.txId }
      : params;
  try {
    return await daemon.call(method, effectiveParams);
  } catch (error) {
    const mapped = daemon.mapSqlError?.(error) ?? error;
    if (daemonTx !== undefined && daemon.isTransactionClosedError(mapped)) {
      daemonTx.markClosed();
    }
    throw mapped;
  }
}

/**
 * Queue a daemon change-feed `WriteEvent` onto the active daemon SQL transaction
 * lease so it is published atomically on `sql.tx.commit` (and dropped if a
 * savepoint or the transaction rolls back). Returns `true` when captured by an
 * active daemon transaction, or `false` when no daemon transaction is open.
 */
export function enqueueDaemonTxEvent(event: DaemonWriteEvent): boolean {
  const daemonTx = activeTransaction()?.daemonTx;
  if (!daemonTx) {
    return false;
  }
  daemonTx.pendingEvents.push(event);
  return true;
}

/**
 * Get the underlying `node:sqlite` DatabaseSync instance for raw queries.
 * Only available when using direct local SQLite.
 */
export function getRawDb(): DatabaseSync {
  if (!dbState.sqlite) {
    throw new Error(
      "SQLite database not initialized. Raw access is only available for SQLite."
    );
  }
  return dbState.sqlite;
}

function normalizeLocalSqliteParams(params: readonly unknown[]): SQLInputValue[] {
  return params.map((value) => {
    if (value === undefined || value === null) {
      return null;
    }
    if (typeof value === "boolean") {
      return value ? 1 : 0;
    }
    if (
      typeof value === "number" ||
      typeof value === "string" ||
      typeof value === "bigint" ||
      value instanceof Uint8Array
    ) {
      return value;
    }
    throw new TypeError(`Unsupported SQL parameter type: ${typeof value}`);
  });
}

function stripLeadingSqlComments(source: string): string {
  let i = 0;
  const len = source.length;
  while (i < len) {
    while (i < len && /\s/.test(source[i]!)) {
      i += 1;
    }
    if (source[i] === "-" && source[i + 1] === "-") {
      i += 2;
      while (i < len && source[i] !== "\n") {
        i += 1;
      }
      continue;
    }
    if (source[i] === "/" && source[i + 1] === "*") {
      i += 2;
      while (i + 1 < len && !(source[i] === "*" && source[i + 1] === "/")) {
        i += 1;
      }
      i = Math.min(len, i + 2);
      continue;
    }
    break;
  }
  return source.slice(i);
}

function isReadSqlStatement(sqlText: string): boolean {
  const stripped = stripLeadingSqlComments(sqlText);
  const match = /^([a-zA-Z]+)/.exec(stripped);
  if (!match) {
    return false;
  }
  const keyword = match[1]!.toUpperCase();
  if (keyword === "SELECT" || keyword === "VALUES" || keyword === "EXPLAIN") {
    return true;
  }
  if (keyword === "WITH") {
    return !/\b(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(stripped);
  }
  return false;
}

function extractPgExecuteRows(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) {
    return result as Record<string, unknown>[];
  }
  if (
    result !== null &&
    typeof result === "object" &&
    "rows" in result &&
    Array.isArray((result as { rows: unknown }).rows)
  ) {
    return (result as { rows: Record<string, unknown>[] }).rows;
  }
  if (
    result !== null &&
    typeof result === "object" &&
    Symbol.iterator in result
  ) {
    return Array.from(result as Iterable<Record<string, unknown>>);
  }
  return [];
}

function buildParameterizedPgSql(
  statement: string,
  params: readonly unknown[]
): ReturnType<typeof drizzleSql.raw> {
  const chunks: Array<ReturnType<typeof drizzleSql.raw>> = [];
  let textStart = 0;
  let i = 0;
  let inSingleQuote = false;
  while (i < statement.length) {
    const ch = statement[i];
    if (inSingleQuote) {
      if (ch === "'") {
        if (statement[i + 1] === "'") {
          i += 2;
          continue;
        }
        inSingleQuote = false;
      }
      i += 1;
      continue;
    }
    if (ch === "'") {
      inSingleQuote = true;
      i += 1;
      continue;
    }
    if (ch === "$") {
      let j = i + 1;
      while (j < statement.length && statement[j]! >= "0" && statement[j]! <= "9") {
        j += 1;
      }
      if (j > i + 1) {
        const index = Number(statement.slice(i + 1, j));
        if (index >= 1 && index <= params.length) {
          if (i > textStart) {
            chunks.push(drizzleSql.raw(statement.slice(textStart, i)));
          }
          chunks.push(drizzleSql`${params[index - 1]}`);
          textStart = j;
          i = j;
          continue;
        }
      }
    }
    i += 1;
  }
  if (textStart < statement.length) {
    chunks.push(drizzleSql.raw(statement.slice(textStart)));
  }
  if (chunks.length === 0) {
    return drizzleSql.raw(statement);
  }
  return drizzleSql.join(chunks, drizzleSql.raw(""));
}

/**
 * Execute a read-only SQL query against the active database connection.
 * Routes to `sql.query` (forwarding the active `txId` when inside a
 * transaction) on daemon SQLite, `sqlite.prepare().all()` on local SQLite,
 * and PostgreSQL on cloud deployments.
 */
export async function executeRawQuery(
  statement: string,
  params?: readonly unknown[]
): Promise<{ rows: Record<string, unknown>[] }> {
  if (!dbState.connection) {
    throw new Error("SQLite database not initialized.");
  }
  const connection = getDatabase();
  if (connection.dialect === "postgres") {
    const inside = activeTransaction();
    if (inside) {
      const query =
        params && params.length > 0
          ? buildParameterizedPgSql(statement, params)
          : drizzleSql.raw(statement);
      const result = await connection.db.execute(query);
      return { rows: extractPgExecuteRows(result) };
    }
    if (dbState.executeTestRaw) {
      if (params && params.length > 0) {
        const result = await connection.db.execute(
          buildParameterizedPgSql(statement, params)
        );
        return { rows: extractPgExecuteRows(result) };
      }
      const result = await dbState.executeTestRaw(statement);
      return { rows: result.rows as Record<string, unknown>[] };
    }
    if (!dbState.pgClient) throw new Error("PostgreSQL database not initialized.");
    const rows =
      params && params.length > 0
        ? await dbState.pgClient.unsafe(statement, params as never[])
        : await dbState.pgClient.unsafe(statement);
    return { rows: Array.from(rows) as Record<string, unknown>[] };
  }
  if (dbState.daemon) {
    const daemonTx = activeTransaction()?.daemonTx;
    return dbState.daemon.executeQuery(
      statement,
      params,
      daemonTx?.txId,
      daemonTx?.markClosed
    );
  }
  if (!dbState.sqlite) throw new Error("SQLite database not initialized.");
  const stmt = dbState.sqlite.prepare(statement);
  const rows =
    params && params.length > 0
      ? stmt.all(...normalizeLocalSqliteParams(params))
      : stmt.all();
  return { rows: rows as Record<string, unknown>[] };
}

/**
 * Execute a mutating SQL statement (including statements with `RETURNING`)
 * against the active database connection. Routes to `sql.exec` (forwarding
 * the active `txId` when inside a transaction) on daemon SQLite.
 */
export async function executeRawWrite(
  statement: string,
  params?: readonly unknown[]
): Promise<RawWriteResult> {
  if (!dbState.connection) {
    throw new Error("SQLite database not initialized.");
  }
  const connection = getDatabase();
  if (connection.dialect === "postgres") {
    const inside = activeTransaction();
    if (inside) {
      const query =
        params && params.length > 0
          ? buildParameterizedPgSql(statement, params)
          : drizzleSql.raw(statement);
      const result = await connection.db.execute(query);
      const rows = extractPgExecuteRows(result);
      const count = (result as { count?: unknown; affectedRows?: unknown }).count
        ?? (result as { affectedRows?: unknown }).affectedRows;
      return {
        rows,
        changes: typeof count === "number" ? count : rows.length
      };
    }
    if (dbState.executeTestRaw) {
      if (params && params.length > 0) {
        const result = await connection.db.execute(
          buildParameterizedPgSql(statement, params)
        );
        const rows = extractPgExecuteRows(result);
        const count = (result as { affectedRows?: unknown }).affectedRows;
        return { rows, changes: typeof count === "number" ? count : rows.length };
      }
      const result = await dbState.executeTestRaw(statement);
      const rows = result.rows as Record<string, unknown>[];
      return { rows, changes: rows.length };
    }
    if (!dbState.pgClient) throw new Error("PostgreSQL database not initialized.");
    const result =
      params && params.length > 0
        ? await dbState.pgClient.unsafe(statement, params as never[])
        : await dbState.pgClient.unsafe(statement);
    const rows = Array.from(result) as Record<string, unknown>[];
    const count = (result as { count?: unknown }).count;
    return {
      rows,
      changes: typeof count === "number" ? count : rows.length
    };
  }
  if (dbState.daemon) {
    const daemonTx = activeTransaction()?.daemonTx;
    return dbState.daemon.executeWrite(
      statement,
      params,
      daemonTx?.txId,
      daemonTx?.markClosed
    );
  }
  if (!dbState.sqlite) throw new Error("SQLite database not initialized.");
  const stmt = dbState.sqlite.prepare(statement);
  const normalized = params && params.length > 0 ? normalizeLocalSqliteParams(params) : [];
  if (stmt.columns().length > 0) {
    const rows = (
      normalized.length > 0 ? stmt.all(...normalized) : stmt.all()
    ) as Record<string, unknown>[];
    return { rows, changes: rows.length };
  }
  const info = normalized.length > 0 ? stmt.run(...normalized) : stmt.run();
  return {
    rows: [],
    changes: Number(info.changes),
    lastInsertRowid: Number(info.lastInsertRowid)
  };
}

/**
 * Execute dynamic SQL against the active database connection.
 * Prefer {@link executeRawQuery} for reads and {@link executeRawWrite} for
 * writes so callers classify statements explicitly.
 */
export async function executeRaw(sql: string): Promise<{ rows: unknown[] }> {
  if (isReadSqlStatement(sql)) {
    return executeRawQuery(sql);
  }
  const result = await executeRawWrite(sql);
  return { rows: result.rows };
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
  if (dbState.daemon) {
    await dbState.daemon.executeQuery("select 1");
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
  committedDaemonTxEvents.clear();
  const daemon = dbState.daemon;
  dbState.daemon = null;
  if (daemon) {
    try {
      await daemon.close();
    } catch {
      /* ignore */
    }
  }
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
