/**
 * Daemon-backed SQLite database entry point (`@nodetool-ai/models/db-daemon`).
 *
 * Connects `@nodetool-ai/models` to `nodetool-daemon`'s guarded `sql.v1`
 * capability via `@nodetool-ai/models-core/daemon-sqlite`, keeping
 * `dialect: "sqlite"` so existing SQLite schemas, codecs, and portable
 * queries work transparently without pulling in `node:sqlite`, PostgreSQL,
 * or offline migrations.
 */

import type { Logger } from "drizzle-orm/logger";
import type { NodeSqliteDatabase } from "@nodetool-ai/models-core/node-sqlite";
import {
  drizzleDaemon,
  isDaemonTransactionClosedError,
  mapDaemonSqlError,
  normalizeDaemonSqlParams,
  type DaemonSqlClient,
  type DaemonSqlDatabase,
  type DaemonSqlSavepointAction,
  type DaemonSqlValue,
  type DaemonSqliteDatabase,
  type DaemonSqliteError
} from "@nodetool-ai/models-core/daemon-sqlite";
import * as schema from "./schema/index.js";
import {
  dbState,
  portableDbOf,
  type DaemonRuntimeAdapter,
  type DaemonWriteEvent,
  type RawWriteResult
} from "./db-runtime.js";

export {
  allowLegacyProjectWritesForTests,
  callDaemon,
  callDaemonInTx,
  closeDb,
  consumeCommittedDaemonTxEvent,
  enqueueDaemonTxEvent,
  executeRaw,
  executeRawQuery,
  executeRawWrite,
  forUpdate,
  getDatabase,
  getDb,
  getDbType,
  getPortableDb,
  heldNotifications,
  inTransaction,
  isDaemonDb,
  isHeldNotificationCommittedOnDaemon,
  modelChangeToDaemonWriteEvent,
  pingDb,
  portableDbOf,
  setTestDatabaseConnection,
  withHeldEffects,
  withSavepoint,
  withTransaction
} from "./db-runtime.js";
export type {
  DaemonWriteEvent,
  DaemonWriteEventRevision,
  DatabaseConnection,
  DbDialect,
  DbTransaction,
  HeldNotification,
  NodetoolDatabase,
  RawWriteResult,
  TransactionOptions
} from "./db-runtime.js";
export type {
  DaemonSqlClient,
  DaemonSqlDatabase,
  DaemonSqlSavepointAction,
  DaemonSqlValue,
  DaemonSqliteDatabase
} from "@nodetool-ai/models-core/daemon-sqlite";

export interface DaemonCloseableSqlClient extends DaemonSqlClient {
  sqlTxCommit(
    txId: string,
    options?: { events?: readonly DaemonWriteEvent[] }
  ): Promise<void>;
  call?(
    method: string,
    params?: Record<string, unknown>
  ): Promise<{ result: unknown; payload?: Uint8Array }>;
  close?(): Promise<void> | void;
}

export interface InitDaemonDbOptions {
  /** Target daemon database (`"main"` by default, or `"vectors"`). */
  readonly database?: DaemonSqlDatabase;
  /** Whether `closeDb()` should also close the provided client. Defaults to `false`. */
  readonly ownsClient?: boolean;
  /** Optional Drizzle query logger. */
  readonly logger?: boolean | Logger;
}

function rowsToObjects(
  columns: readonly string[],
  rows: readonly DaemonSqlValue[][]
): Record<string, unknown>[] {
  return rows.map((row) => {
    const out: Record<string, unknown> = {};
    for (let i = 0; i < columns.length; i += 1) {
      out[columns[i]!] = row[i];
    }
    return out;
  });
}

function createDaemonRuntimeAdapter(
  client: DaemonCloseableSqlClient,
  options: InitDaemonDbOptions
): DaemonRuntimeAdapter {
  const database = options.database;
  const ownsClient = options.ownsClient === true;

  const callOptions = (
    txId: string | undefined
  ): { txId?: string; database?: DaemonSqlDatabase } | undefined => {
    if (txId !== undefined) {
      return { txId };
    }
    if (database !== undefined) {
      return { database };
    }
    return undefined;
  };

  const adapter: DaemonRuntimeAdapter = {
    client,
    database,
    ownsClient,

    async runTransaction<T>(
      body: (tx: {
        connection: {
          dialect: "sqlite";
          db: NodeSqliteDatabase<typeof schema>;
          schema: typeof schema;
        };
        txId: string;
        markClosed: () => void;
        isClosed: () => boolean;
        pendingEvents: DaemonWriteEvent[];
      }) => Promise<T>
    ): Promise<T> {
      let capturedTxId: string | null = null;
      let closed = false;
      const pendingEvents: DaemonWriteEvent[] = [];
      const markClosed = (): void => {
        closed = true;
      };
      const isClosed = (): boolean => closed;

      const txClient: DaemonSqlClient = {
        sqlQuery: async (statement, params, opts) => {
          try {
            return await client.sqlQuery(statement, params, opts);
          } catch (error) {
            if (isDaemonTransactionClosedError(error)) {
              closed = true;
            }
            throw error;
          }
        },
        sqlExec: async (statement, params, opts) => {
          try {
            return await client.sqlExec(statement, params, opts);
          } catch (error) {
            if (isDaemonTransactionClosedError(error)) {
              closed = true;
            }
            throw error;
          }
        },
        sqlTxBegin: async (opts) => {
          const lease = await client.sqlTxBegin(opts);
          capturedTxId = lease.txId;
          return lease;
        },
        sqlTxSavepoint: async (txId, action, name) => {
          try {
            await client.sqlTxSavepoint(txId, action, name);
          } catch (error) {
            if (isDaemonTransactionClosedError(error)) {
              closed = true;
            }
            throw error;
          }
        },
        sqlTxCommit: async (txId) => {
          if (pendingEvents.length > 0) {
            await client.sqlTxCommit(txId, { events: pendingEvents });
          } else {
            await client.sqlTxCommit(txId);
          }
        },
        sqlTxRollback: async (txId) => {
          if (closed) {
            return;
          }
          await client.sqlTxRollback(txId);
        }
      };

      const perTxDb = drizzleDaemon(txClient, {
        schema,
        database,
        logger: options.logger
      });

      return perTxDb.transaction(async (tx) => {
        if (capturedTxId === null) {
          throw new Error("Daemon SQL transaction began without a lease ID.");
        }
        return body({
          connection: {
            dialect: "sqlite",
            db: portableDbOf(tx),
            schema
          },
          txId: capturedTxId,
          markClosed,
          isClosed,
          pendingEvents
        });
      });
    },

    async savepoint(
      txId: string,
      action: DaemonSqlSavepointAction,
      name: string,
      onClosed: () => void
    ): Promise<void> {
      try {
        await client.sqlTxSavepoint(txId, action, name);
      } catch (error) {
        const mapped = mapDaemonSqlError(error) ?? error;
        if (isDaemonTransactionClosedError(mapped)) {
          onClosed();
        }
        throw mapped;
      }
    },

    isTransactionClosedError(error: unknown): boolean {
      return isDaemonTransactionClosedError(error);
    },

    mapSqlError(error: unknown): DaemonSqliteError | null {
      return mapDaemonSqlError(error);
    },

    async executeQuery(
      statement: string,
      params?: readonly unknown[],
      txId?: string,
      onClosed?: () => void
    ): Promise<{ rows: Record<string, unknown>[] }> {
      const normalized = params && params.length > 0 ? normalizeDaemonSqlParams(params) : [];
      try {
        const res = await client.sqlQuery(statement, normalized, callOptions(txId));
        return { rows: rowsToObjects(res.columns, res.rows) };
      } catch (error) {
        const mapped = mapDaemonSqlError(error) ?? error;
        if (isDaemonTransactionClosedError(mapped)) {
          onClosed?.();
        }
        throw mapped;
      }
    },

    async executeWrite(
      statement: string,
      params?: readonly unknown[],
      txId?: string,
      onClosed?: () => void
    ): Promise<RawWriteResult> {
      const normalized = params && params.length > 0 ? normalizeDaemonSqlParams(params) : [];
      try {
        const res = await client.sqlExec(statement, normalized, callOptions(txId));
        return {
          rows: res.columns && res.rows ? rowsToObjects(res.columns, res.rows) : [],
          changes: res.changes,
          lastInsertRowid: res.lastInsertRowid
        };
      } catch (error) {
        const mapped = mapDaemonSqlError(error) ?? error;
        if (isDaemonTransactionClosedError(mapped)) {
          onClosed?.();
        }
        throw mapped;
      }
    },

    async close(): Promise<void> {
      if (ownsClient) {
        await client.close?.();
      }
    }
  };
  if (typeof client.call === "function") {
    const invoke = client.call.bind(client);
    adapter.call = (method: string, params?: Record<string, unknown>) =>
      invoke(method, params);
  }
  return adapter;
}

/**
 * Initialize a daemon-backed SQLite database connection over `sql.v1`.
 * Keeps `dialect: "sqlite"` so existing SQLite schemas, codecs, and portable
 * queries work transparently.
 */
export function initDaemonDb<
  TClient extends DaemonCloseableSqlClient = DaemonCloseableSqlClient
>(
  client: TClient,
  options: InitDaemonDbOptions = {}
): DaemonSqliteDatabase<typeof schema> & { $client: TClient } {
  if (dbState.pendingSqliteInit) {
    throw new Error(
      `A SQLite database ("${dbState.pendingSqliteInit.targetPath}") is currently initializing. Call closeDb() before opening a daemon connection.`
    );
  }
  if (dbState.connection) {
    throw new Error("Call closeDb() before opening another connection.");
  }
  dbState.allowLegacyProjectWritesForTests = false;
  const db = drizzleDaemon(client, {
    schema,
    database: options.database,
    logger: options.logger
  });
  dbState.daemon = createDaemonRuntimeAdapter(client, options);
  dbState.connection = {
    dialect: "sqlite",
    db: portableDbOf(db),
    schema
  };
  return db;
}
