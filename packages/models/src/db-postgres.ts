/**
 * PostgreSQL database entry point (`@nodetool-ai/models/db-postgres`).
 *
 * Exposes PostgreSQL connection initialization, pool option resolution,
 * the PostgreSQL Drizzle schema, and the portable query/transaction helpers
 * without importing `better-sqlite3` or SQLite migrations.
 */

import type { Sql } from "postgres";
import * as pgSchema from "./schema-pg/index.js";
import { dbState } from "./db-runtime.js";

export { pgSchema };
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
  heldNotifications,
  inTransaction,
  isDaemonDb,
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
  NodetoolDatabase,
  RawWriteResult
} from "./db-runtime.js";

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
  dbState.allowLegacyProjectWritesForTests = false;
  if (dbState.connection?.dialect === "postgres") return;
  if (dbState.connection?.dialect === "sqlite") {
    throw new Error(
      "A SQLite connection is already active. Call closeDb() before switching to PostgreSQL."
    );
  }

  // Dynamic import so that the `postgres` package is only loaded when needed.
  const { default: postgres } = await import("postgres");
  const { drizzle: drizzlePg } = await import("drizzle-orm/postgres-js");

  const client = postgres(
    connectionString,
    resolvePostgresClientOptions(connectionString)
  );

  dbState.pgClient = client;
  dbState.connection = {
    dialect: "postgres",
    db: drizzlePg(client, { schema: pgSchema }),
    schema: pgSchema
  };
}

/** The normal application pool, for PostgreSQL-specific transports. */
export function getPostgresClient(): Sql {
  if (!dbState.pgClient) {
    throw new Error("PostgreSQL database not initialized.");
  }
  return dbState.pgClient;
}
