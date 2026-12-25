/**
 * Database adapter interface for migrations.
 *
 * Port of Python's `nodetool.migrations.db_adapter`.
 * Async interface to support both synchronous (node:sqlite)
 * and asynchronous (pg for PostgreSQL/Supabase) backends.
 */

import type { DatabaseSync } from "node:sqlite";
import {
  normalizeSqliteParams,
  sqlitePragma,
  sqlitePragmaSimple
} from "@nodetool-ai/models-core/node-sqlite";

export type SqlParams = any[];

export type Row = Record<string, any>;

/**
 * Abstract interface for migration database operations.
 * All methods are async to support both sync and async backends.
 */
export interface MigrationDBAdapter {
  execute(sql: string, params?: SqlParams): Promise<void>;
  /**
   * Optional cleanup write used by `MigrationRunner.releaseLock()` so
   * cooperatively cancelled adapters (e.g. SIGTERM while writer.lock is still
   * held) can release `_nodetool_migration_lock` without being rejected by the
   * normal cancellation guard.
   */
  executeCleanup?(sql: string, params?: SqlParams): Promise<void>;
  fetchone(sql: string, params?: SqlParams): Promise<Row | null>;
  fetchall(sql: string, params?: SqlParams): Promise<Row[]>;
  /**
   * Optional explicit transaction boundary for adapters that default to
   * autocommit (such as SQLite). Adapters that maintain an open transaction
   * session (PostgreSQL) omit this and commit/rollback their session directly.
   */
  beginTransaction?(): Promise<void>;
  /**
   * Optional read-only consistent snapshot wrapper (e.g. SQLite `BEGIN DEFERRED`
   * followed by `ROLLBACK`) so multi-query read checks observe one point in time
   * with zero writes and without disturbing any caller transaction.
   */
  withReadSnapshot?<T>(fn: () => Promise<T>): Promise<T>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  tableExists(tableName: string): Promise<boolean>;
  columnExists(tableName: string, columnName: string): Promise<boolean>;
  getColumns(tableName: string): Promise<string[]>;
  indexExists(indexName: string): Promise<boolean>;
  getRowcount(): number;
  readonly dbType: string;
}

// ── SQLite Implementation ────────────────────────────────────────────

interface SqliteTxFrame {
  savepoint: string | null;
  restoreForeignKeys: boolean;
}

function stripTrailingSqlCommentsAndSemicolons(tail: string): string {
  let i = 0;
  const len = tail.length;
  while (i < len) {
    const ch = tail[i];
    if (
      ch === " " ||
      ch === "\t" ||
      ch === "\n" ||
      ch === "\r" ||
      ch === ";"
    ) {
      i += 1;
      continue;
    }
    if (ch === "-" && tail[i + 1] === "-") {
      const nl = tail.indexOf("\n", i + 2);
      if (nl === -1) return "";
      i = nl + 1;
      continue;
    }
    if (ch === "/" && tail[i + 1] === "*") {
      const end = tail.indexOf("*/", i + 2);
      if (end === -1) return tail.slice(i);
      i = end + 2;
      continue;
    }
    return tail.slice(i);
  }
  return "";
}

function isMultiStatementOrEmptyPrepareError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return /contains more than one statement|contains no statements|multiple statements/i.test(
    err.message
  );
}

export class SQLiteMigrationAdapter implements MigrationDBAdapter {
  private db: DatabaseSync;
  private lastChanges = 0;
  private txStack: SqliteTxFrame[] = [];
  private savepointSeq = 0;
  private poisonedReason: string | null = null;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  get dbType(): string {
    return "sqlite";
  }

  get rawDatabase(): DatabaseSync {
    return this.db;
  }

  private restorePendingForeignKeysIfPossible(): void {
    let restoreFk = false;
    for (const frame of this.txStack) {
      if (frame.restoreForeignKeys) {
        restoreFk = true;
        frame.restoreForeignKeys = false;
      }
    }
    if (restoreFk && this.db.isOpen && !this.db.isTransaction) {
      try {
        this.db.exec("PRAGMA foreign_keys = ON");
      } catch {
        // Best-effort restore if connection was closed or interrupted.
      }
    }
  }

  private assertOwnedTransactionActive(): void {
    if (
      this.txStack.length > 0 &&
      (!this.db.isOpen || !this.db.isTransaction)
    ) {
      this.restorePendingForeignKeysIfPossible();
      throw new Error(
        "SQLite migration transaction is no longer active (rolled back or closed unexpectedly)."
      );
    }
  }

  private assertConnectionUsable(): void {
    if (this.poisonedReason !== null) {
      throw new Error(this.poisonedReason);
    }
    this.assertOwnedTransactionActive();
  }

  /**
   * Synchronous ownership/liveness check invoked inside synchronous SQLite
   * helpers such as `applySqliteBaseline`. No-op on the unguarded base adapter;
   * overridden by `AbortableSQLiteMigrationAdapter`.
   */
  assertAliveSync(): void {
    // no-op for unguarded adapter
  }

  async execute(sql: string, params?: SqlParams): Promise<void> {
    this.assertConnectionUsable();
    if (params && params.length > 0) {
      const result = this.db.prepare(sql).run(...normalizeSqliteParams(params));
      this.lastChanges = Number(result.changes);
      return;
    }

    // Only catch prepare-time multi-statement/empty-SQL rejections. Execution
    // failures from `stmt.run()` (e.g. `OR ROLLBACK` constraint violations)
    // must propagate immediately and NEVER replay through `db.exec(sql)`.
    let stmt: ReturnType<DatabaseSync["prepare"]>;
    try {
      stmt = this.db.prepare(sql);
    } catch (prepareErr) {
      if (!isMultiStatementOrEmptyPrepareError(prepareErr)) {
        throw prepareErr;
      }
      this.db.exec(sql);
      this.lastChanges = 0;
      return;
    }

    const remainder = stripTrailingSqlCommentsAndSemicolons(
      sql.slice(stmt.sourceSQL.length)
    );
    if (remainder.length > 0) {
      this.db.exec(sql);
      this.lastChanges = 0;
      return;
    }

    const result = stmt.run();
    this.lastChanges = Number(result.changes);
  }

  async fetchone(sql: string, params?: SqlParams): Promise<Row | null> {
    this.assertConnectionUsable();
    const stmt = this.db.prepare(sql);
    const row =
      params && params.length > 0
        ? (stmt.get(...normalizeSqliteParams(params)) as Row | undefined)
        : (stmt.get() as Row | undefined);
    return row ?? null;
  }

  async fetchall(sql: string, params?: SqlParams): Promise<Row[]> {
    this.assertConnectionUsable();
    const stmt = this.db.prepare(sql);
    return (
      params && params.length > 0
        ? stmt.all(...normalizeSqliteParams(params))
        : stmt.all()
    ) as Row[];
  }

  async withReadSnapshot<T>(fn: () => Promise<T>): Promise<T> {
    this.assertConnectionUsable();
    if (this.db.isTransaction) {
      return fn();
    }
    this.db.exec("BEGIN DEFERRED");
    let primaryError: unknown;
    let hasPrimaryError = false;
    let result!: T;
    try {
      result = await fn();
    } catch (err) {
      hasPrimaryError = true;
      primaryError = err;
    }

    let cleanupError: unknown;
    let hasCleanupError = false;
    if (this.db.isOpen && this.db.isTransaction) {
      try {
        this.db.exec("ROLLBACK");
      } catch (err) {
        hasCleanupError = true;
        cleanupError = err;
      }
    }

    if (this.db.isOpen && this.db.isTransaction) {
      // Snapshot rollback failed or left the connection in a transaction.
      // Poison this adapter so no subsequent migration treats the leaked
      // snapshot transaction as caller-owned and silently runs in savepoints.
      this.poisonedReason =
        "SQLite read snapshot rollback failed and left an active transaction; connection transaction state is invalid.";
      if (!hasCleanupError) {
        hasCleanupError = true;
        cleanupError = new Error(this.poisonedReason);
      }
    }

    if (hasPrimaryError) {
      throw primaryError;
    }
    if (hasCleanupError) {
      throw cleanupError;
    }
    return result;
  }

  async beginTransaction(): Promise<void> {
    this.assertConnectionUsable();
    if (!this.db.isTransaction) {
      // PRAGMA foreign_keys cannot be toggled inside a transaction (SQLite
      // silently ignores it there), so disable it before BEGIN IMMEDIATE when
      // currently enabled and restore it after COMMIT/ROLLBACK so table-rebuild
      // migrations (CREATE __new / INSERT / DROP / RENAME) stay atomic and safe.
      const fkOn = sqlitePragmaSimple<number>(this.db, "foreign_keys") === 1;
      if (fkOn) {
        this.db.exec("PRAGMA foreign_keys = OFF");
      }
      try {
        this.db.exec("BEGIN IMMEDIATE");
      } catch (err) {
        if (fkOn && this.db.isOpen && !this.db.isTransaction) {
          try {
            this.db.exec("PRAGMA foreign_keys = ON");
          } catch {
            // Best-effort restore if connection was closed or interrupted.
          }
        }
        throw err;
      }
      this.txStack.push({ savepoint: null, restoreForeignKeys: fkOn });
      return;
    }

    const savepoint = `nt_mig_sp_${++this.savepointSeq}`;
    this.db.exec(`SAVEPOINT ${savepoint}`);
    this.txStack.push({ savepoint, restoreForeignKeys: false });
  }

  async commit(): Promise<void> {
    if (this.poisonedReason !== null) {
      throw new Error(this.poisonedReason);
    }
    if (this.txStack.length === 0) {
      return;
    }
    const frame = this.txStack[this.txStack.length - 1]!;
    if (!this.db.isOpen || !this.db.isTransaction) {
      this.restorePendingForeignKeysIfPossible();
      if (frame.savepoint === null) {
        this.txStack.length = 0;
      } else {
        this.txStack.pop();
      }
      throw new Error(
        "Cannot commit SQLite migration transaction: transaction is no longer active."
      );
    }
    if (frame.savepoint !== null) {
      this.db.exec(`RELEASE SAVEPOINT ${frame.savepoint}`);
      this.txStack.pop();
      return;
    }
    this.db.exec("COMMIT");
    this.txStack.pop();
    if (frame.restoreForeignKeys && this.db.isOpen && !this.db.isTransaction) {
      this.db.exec("PRAGMA foreign_keys = ON");
    }
  }

  async rollback(): Promise<void> {
    if (this.txStack.length === 0) {
      return;
    }
    const frame = this.txStack.pop()!;
    try {
      if (this.db.isOpen && this.db.isTransaction) {
        if (frame.savepoint !== null) {
          this.db.exec(`ROLLBACK TO SAVEPOINT ${frame.savepoint}`);
          this.db.exec(`RELEASE SAVEPOINT ${frame.savepoint}`);
        } else {
          this.db.exec("ROLLBACK");
        }
      } else if (frame.savepoint === null) {
        // SQLite already auto-rolled back or closed the outer transaction.
        this.txStack.length = 0;
      }
    } catch (err) {
      if (frame.savepoint === null && this.db.isOpen && this.db.isTransaction) {
        this.poisonedReason =
          "SQLite outer transaction rollback failed and left an active transaction; connection transaction state is invalid.";
      }
      throw err;
    } finally {
      if (frame.restoreForeignKeys && this.db.isOpen && !this.db.isTransaction) {
        try {
          this.db.exec("PRAGMA foreign_keys = ON");
        } catch {
          // Best-effort restore if connection was closed or interrupted.
        }
      } else if (!this.db.isTransaction) {
        this.restorePendingForeignKeysIfPossible();
      }
    }
  }

  async tableExists(tableName: string): Promise<boolean> {
    const row = await this.fetchone(
      "SELECT name FROM sqlite_master WHERE type='table' AND name=?",
      [tableName]
    );
    return row !== null;
  }

  async columnExists(tableName: string, columnName: string): Promise<boolean> {
    const columns = await this.getColumns(tableName);
    return columns.includes(columnName);
  }

  async getColumns(tableName: string): Promise<string[]> {
    this.assertConnectionUsable();
    const rows = sqlitePragma<{ name: string }>(
      this.db,
      `table_info(${tableName})`
    );
    return rows.map((r) => r.name);
  }

  async indexExists(indexName: string): Promise<boolean> {
    const row = await this.fetchone(
      "SELECT name FROM sqlite_master WHERE type='index' AND name=?",
      [indexName]
    );
    return row !== null;
  }

  getRowcount(): number {
    return this.lastChanges;
  }
}

// ── PostgreSQL Implementation ────────────────────────────────────────

/**
 * PostgreSQL adapter for migrations.
 * Works with Supabase, Neon, or any standard PostgreSQL database.
 *
 * Accepts a `pg.Pool` instance. The `pg` package is an optional
 * peer dependency — only required when using PostgreSQL.
 *
 * SQL uses `?` placeholders which are converted to `$1, $2, ...`
 * for PostgreSQL compatibility with the SQLite-style migrations.
 */
/**
 * The `pg` surface these adapters use. `pg` and `postgres` are optional peer
 * dependencies — only installed for PostgreSQL — so they are described by the
 * members called here rather than imported for their types.
 */
interface PgQueryResult {
  rows: Row[];
  rowCount?: number | null;
}

interface PgClient {
  query(sql: string, params?: unknown[]): Promise<PgQueryResult>;
  release(): void;
}

interface PgPool {
  connect(): Promise<PgClient>;
}

/** The `postgres` (postgres.js) surface these adapters use. */
interface PostgresReservedConnection {
  /** postgres.js resolves to the rows, carrying the affected count alongside. */
  unsafe(sql: string, params?: unknown[]): Promise<Row[] & { count?: number }>;
  release(): void;
}

interface PostgresSql {
  reserve(): Promise<PostgresReservedConnection>;
}

export class PostgresMigrationAdapter implements MigrationDBAdapter {
  private pool: PgPool;

  private client: PgClient | null = null;
  private lastRowCount = 0;

  /**
   * @param pool - A `pg.Pool` instance.
   */

  constructor(pool: PgPool) {
    this.pool = pool;
  }

  get dbType(): string {
    return "postgres";
  }

  /**
   * Acquire a dedicated client for the migration session.
   * All operations run on a single client for transaction safety.
   */
  private async ensureClient(): Promise<PgClient> {
    if (!this.client) {
      this.client = await this.pool.connect();
    }
    return this.client;
  }

  /** Convert `?` placeholders to PostgreSQL `$1, $2, ...` style. */
  private pgSql(sql: string): string {
    let idx = 0;
    return sql.replace(/\?/g, () => `$${++idx}`);
  }

  async execute(sql: string, params?: SqlParams): Promise<void> {
    const client = await this.ensureClient();
    const result = await client.query(this.pgSql(sql), params ?? []);
    this.lastRowCount = result.rowCount ?? 0;
  }

  async fetchone(sql: string, params?: SqlParams): Promise<Row | null> {
    const client = await this.ensureClient();
    const result = await client.query(this.pgSql(sql), params ?? []);
    return result.rows[0] ?? null;
  }

  async fetchall(sql: string, params?: SqlParams): Promise<Row[]> {
    const client = await this.ensureClient();
    const result = await client.query(this.pgSql(sql), params ?? []);
    return result.rows;
  }

  async commit(): Promise<void> {
    if (this.client) {
      await this.client.query("COMMIT");
      await this.client.query("BEGIN");
    }
  }

  async rollback(): Promise<void> {
    if (this.client) {
      await this.client.query("ROLLBACK");
      await this.client.query("BEGIN");
    }
  }

  async tableExists(tableName: string): Promise<boolean> {
    const row = await this.fetchone(
      "SELECT EXISTS (SELECT FROM information_schema.tables WHERE table_name = ?) AS exists",
      [tableName]
    );
    return row?.exists ?? false;
  }

  async columnExists(tableName: string, columnName: string): Promise<boolean> {
    const row = await this.fetchone(
      `SELECT EXISTS (
        SELECT FROM information_schema.columns
        WHERE table_name = ? AND column_name = ?
      ) AS exists`,
      [tableName, columnName]
    );
    return row?.exists ?? false;
  }

  async getColumns(tableName: string): Promise<string[]> {
    const rows = await this.fetchall(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_name = ?
       ORDER BY ordinal_position`,
      [tableName]
    );
    return rows.map((r) => r.column_name);
  }

  async indexExists(indexName: string): Promise<boolean> {
    const row = await this.fetchone(
      "SELECT EXISTS (SELECT FROM pg_indexes WHERE indexname = ?) AS exists",
      [indexName]
    );
    return row?.exists ?? false;
  }

  getRowcount(): number {
    return this.lastRowCount;
  }

  /**
   * Begin a transaction on the dedicated client.
   * Called by the runner before migration execution.
   */
  async begin(): Promise<void> {
    const client = await this.ensureClient();
    await client.query("BEGIN");
  }

  /**
   * Release the dedicated client back to the pool.
   * Must be called when done with migrations.
   */
  async release(): Promise<void> {
    if (this.client) {
      try {
        await this.client.query("ROLLBACK");
      } catch {
        // Ignore rollback errors during cleanup.
      }
      this.client.release();
      this.client = null;
    }
  }
}

// ── postgres.js Implementation ───────────────────────────────────────

/**
 * Migration adapter for the `postgres` (postgres.js) package.
 * Works with Supabase, Neon, or any standard PostgreSQL database.
 *
 * This is the recommended adapter when using `initPostgresDb()` since
 * both the Drizzle ORM connection and the migration system use postgres.js.
 *
 * SQL uses `?` placeholders which are converted to `$1, $2, ...`
 * for PostgreSQL compatibility with the SQLite-style migration SQL.
 *
 * Usage:
 * ```typescript
 * import postgres from 'postgres';
 * import { PostgresJsMigrationAdapter, MigrationRunner } from '@nodetool-ai/models';
 *
 * const sql = postgres(process.env.DATABASE_URL);
 * const adapter = new PostgresJsMigrationAdapter(sql);
 * await adapter.begin();
 * try {
 *   const runner = new MigrationRunner(adapter);
 *   await runner.migrate();
 * } finally {
 *   await adapter.release();
 * }
 * ```
 */
export class PostgresJsMigrationAdapter implements MigrationDBAdapter {
  private sql: PostgresSql;
  private reserved: PostgresReservedConnection | null = null;
  private lastRowCount = 0;

  constructor(sql: PostgresSql) {
    this.sql = sql;
  }

  get dbType(): string {
    return "postgres";
  }

  /** Convert `?` placeholders to PostgreSQL `$1, $2, ...` style. */
  private pgSql(sql: string): string {
    let idx = 0;
    return sql.replace(/\?/g, () => `$${++idx}`);
  }

  /** Acquire a reserved connection for the migration session. */
  async begin(): Promise<void> {
    if (!this.reserved) {
      this.reserved = await this.sql.reserve();
      await this.reserved.unsafe("BEGIN");
    }
  }

  private async getConn(): Promise<PostgresReservedConnection> {
    if (!this.reserved) {
      await this.begin();
    }
    if (!this.reserved) {
      throw new Error("Failed to reserve a postgres connection for migrations.");
    }
    return this.reserved;
  }

  async execute(sql: string, params?: SqlParams): Promise<void> {
    const conn = await this.getConn();
    const result = await conn.unsafe(this.pgSql(sql), params ?? []);
    this.lastRowCount = result.count ?? 0;
  }

  async fetchone(sql: string, params?: SqlParams): Promise<Row | null> {
    const conn = await this.getConn();
    const rows = await conn.unsafe(this.pgSql(sql), params ?? []);
    return rows[0] ?? null;
  }

  async fetchall(sql: string, params?: SqlParams): Promise<Row[]> {
    const conn = await this.getConn();
    return conn.unsafe(this.pgSql(sql), params ?? []);
  }

  async commit(): Promise<void> {
    if (this.reserved) {
      await this.reserved.unsafe("COMMIT");
      await this.reserved.unsafe("BEGIN");
    }
  }

  async rollback(): Promise<void> {
    if (this.reserved) {
      await this.reserved.unsafe("ROLLBACK");
      await this.reserved.unsafe("BEGIN");
    }
  }

  async tableExists(tableName: string): Promise<boolean> {
    const row = await this.fetchone(
      "SELECT EXISTS (SELECT FROM information_schema.tables WHERE table_schema = 'public' AND table_name = ?) AS exists",
      [tableName]
    );
    return row?.exists === true;
  }

  async columnExists(tableName: string, columnName: string): Promise<boolean> {
    const row = await this.fetchone(
      `SELECT EXISTS (
        SELECT FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ? AND column_name = ?
      ) AS exists`,
      [tableName, columnName]
    );
    return row?.exists === true;
  }

  async getColumns(tableName: string): Promise<string[]> {
    const rows = await this.fetchall(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = ?
       ORDER BY ordinal_position`,
      [tableName]
    );
    return rows.map((r) => r.column_name);
  }

  async indexExists(indexName: string): Promise<boolean> {
    const row = await this.fetchone(
      "SELECT EXISTS (SELECT FROM pg_indexes WHERE schemaname = 'public' AND indexname = ?) AS exists",
      [indexName]
    );
    return row?.exists === true;
  }

  getRowcount(): number {
    return this.lastRowCount;
  }

  /** Release the reserved connection back to the pool. */
  async release(): Promise<void> {
    if (this.reserved) {
      try {
        await this.reserved.unsafe("ROLLBACK");
      } catch {
        // Ignore rollback errors during cleanup.
      }
      this.reserved.release();
      this.reserved = null;
    }
  }
}
