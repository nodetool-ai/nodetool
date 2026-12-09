/**
 * Drizzle ORM driver and small SQLite helpers for Node's built-in `node:sqlite`
 * (`DatabaseSync`).
 *
 * Mirrors `drizzle-orm/better-sqlite3` on top of `drizzle-orm/sqlite-core` so
 * `@nodetool-ai/models` and `@nodetool-ai/database-sqlite` share one driver
 * without requiring the `better-sqlite3` native addon.
 */

import {
  DatabaseSync,
  type DatabaseSyncOptions,
  type SQLInputValue,
  type StatementResultingChanges,
  type StatementSync
} from "node:sqlite";
import { NoopCache, type Cache } from "drizzle-orm/cache/core";
import type { WithCacheConfig } from "drizzle-orm/cache/core/types";
import { entityKind } from "drizzle-orm/entity";
import { DefaultLogger, NoopLogger, type Logger } from "drizzle-orm/logger";
import {
  createTableRelationsHelpers,
  extractTablesRelationalConfig,
  type ExtractTablesWithRelations,
  type RelationalSchemaConfig,
  type TablesRelationalConfig
} from "drizzle-orm/relations";
import { fillPlaceholders, sql, type Query } from "drizzle-orm/sql/sql";
import { SQLiteTransaction } from "drizzle-orm/sqlite-core";
import { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core/db";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core/dialect";
import type { SelectedFieldsOrdered } from "drizzle-orm/sqlite-core/query-builders/select.types";
import {
  SQLitePreparedQuery as PreparedQueryBase,
  SQLiteSession,
  type PreparedQueryConfig as PreparedQueryConfigBase,
  type SQLiteExecuteMethod,
  type SQLiteTransactionConfig
} from "drizzle-orm/sqlite-core/session";
import { isConfig, mapResultRow, type DrizzleConfig } from "drizzle-orm/utils";

declare module "drizzle-orm/utils" {
  export function mapResultRow(
    columns: SelectedFieldsOrdered,
    row: unknown[],
    joinsNotNullableMap: Record<string, boolean> | undefined
  ): Record<string, unknown>;
}

function isString(cause: unknown): cause is string {
  return typeof cause === "string";
}

function isNumber(cause: unknown): cause is number {
  return typeof cause === "number";
}

function isFunction(cause: unknown): cause is (...args: never[]) => void {
  return typeof cause === "function";
}

function isRecord(cause: unknown): cause is Record<string, unknown> {
  return cause !== null && typeof cause === "object";
}

function isThenable(cause: unknown): cause is PromiseLike<unknown> {
  if (!isRecord(cause) && !isFunction(cause)) return false;
  return "then" in cause && isFunction(cause.then);
}

type CustomResultMapper = NonNullable<
  Parameters<
    SQLiteSession<
      "sync",
      StatementResultingChanges,
      Record<string, unknown>,
      TablesRelationalConfig
    >["prepareQuery"]
  >[4]
>;

/** SQLite numeric result codes returned on `node:sqlite` `ERR_SQLITE_ERROR.errcode`. */
export const SQLITE_ERRCODE_BUSY = 5;
export const SQLITE_ERRCODE_CONSTRAINT = 19;
export const SQLITE_ERRCODE_CONSTRAINT_PRIMARYKEY = 1555;
export const SQLITE_ERRCODE_CONSTRAINT_UNIQUE = 2067;

export interface NodeSqliteSessionOptions {
  logger?: Logger;
  cache?: Cache;
}

export type SqliteTransactionBehavior = "deferred" | "immediate" | "exclusive";

/** Normalize query parameters for `node:sqlite`, which rejects `undefined`. */
export function normalizeSqliteParams(params: readonly unknown[]): SQLInputValue[] {
  return params.map((value) => (value === undefined ? null : (value as SQLInputValue)));
}

/** Run a SQLite `PRAGMA` statement and return all result rows. */
export function sqlitePragma<T = Record<string, unknown>>(
  db: DatabaseSync,
  source: string
): T[] {
  return db.prepare(`PRAGMA ${source}`).all() as T[];
}

/** Run a SQLite `PRAGMA` statement and return the first column of the first row. */
export function sqlitePragmaSimple<T = unknown>(
  db: DatabaseSync,
  source: string
): T | undefined {
  const row = db.prepare(`PRAGMA ${source}`).get() as
    | Record<string, unknown>
    | undefined;
  if (!row) return undefined;
  const keys = Object.keys(row);
  return keys.length > 0 ? (row[keys[0]] as T) : undefined;
}

let savepointCounter = 0;

/**
 * Run a synchronous function inside a SQLite transaction (or nested savepoint
 * when `db.isTransaction` is already true). Rejects async callbacks.
 */
export function runSqliteTransaction<T>(
  db: DatabaseSync,
  fn: () => T,
  behavior: SqliteTransactionBehavior = "deferred"
): T {
  const nested = db.isTransaction;
  const savepointName = nested ? `nt_sp_${++savepointCounter}` : null;
  if (nested) {
    db.exec(`SAVEPOINT ${savepointName}`);
  } else {
    const keyword =
      behavior === "immediate"
        ? "BEGIN IMMEDIATE"
        : behavior === "exclusive"
          ? "BEGIN EXCLUSIVE"
          : "BEGIN DEFERRED";
    db.exec(keyword);
  }
  try {
    const result = fn();
    if (isThenable(result)) {
      throw new TypeError("Transaction function cannot return a promise");
    }
    if (nested) {
      db.exec(`RELEASE SAVEPOINT ${savepointName}`);
    } else {
      db.exec("COMMIT");
    }
    return result;
  } catch (error) {
    if (db.isOpen && db.isTransaction) {
      if (nested) {
        db.exec(`ROLLBACK TO SAVEPOINT ${savepointName}`);
        db.exec(`RELEASE SAVEPOINT ${savepointName}`);
      } else {
        db.exec("ROLLBACK");
      }
    }
    throw error;
  }
}

/** Walk an error and its `.cause` chain to inspect SQLite error fields. */
function* walkErrorChain(cause: unknown): Generator<Record<string, unknown>> {
  let current: unknown = cause;
  for (let depth = 0; depth < 8 && isRecord(current); depth++) {
    yield current;
    if (current.cause === current) break;
    current = current.cause;
  }
}

/** Whether `cause` (or its nested cause) is a SQLite `SQLITE_BUSY` error. */
export function isSqliteBusyError(cause: unknown): boolean {
  for (const candidate of walkErrorChain(cause)) {
    const code = candidate.code;
    if (code === "SQLITE_BUSY") return true;
    const errcode = candidate.errcode;
    if (
      code === "ERR_SQLITE_ERROR" &&
      isNumber(errcode) &&
      (errcode === SQLITE_ERRCODE_BUSY || (errcode & 0xff) === SQLITE_ERRCODE_BUSY)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Whether `cause` (or its nested cause) is a SQLite `UNIQUE` or `PRIMARY KEY`
 * constraint violation.
 */
export function isSqliteUniqueError(cause: unknown): boolean {
  for (const candidate of walkErrorChain(cause)) {
    const code = candidate.code;
    if (
      code === "SQLITE_CONSTRAINT_UNIQUE" ||
      code === "SQLITE_CONSTRAINT_PRIMARYKEY"
    ) {
      return true;
    }
    const errcode = candidate.errcode;
    if (
      code === "ERR_SQLITE_ERROR" &&
      isNumber(errcode) &&
      (errcode === SQLITE_ERRCODE_CONSTRAINT_UNIQUE ||
        errcode === SQLITE_ERRCODE_CONSTRAINT_PRIMARYKEY)
    ) {
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Drizzle ORM session / driver for `node:sqlite`
// ---------------------------------------------------------------------------

type PreparedQueryConfig = Omit<PreparedQueryConfigBase, "statement" | "run">;

export class NodeSqlitePreparedQuery<
  T extends PreparedQueryConfig = PreparedQueryConfig
> extends PreparedQueryBase<{
  type: "sync";
  run: StatementResultingChanges;
  all: T["all"];
  get: T["get"];
  values: T["values"];
  execute: T["execute"];
}> {
  static override readonly [entityKind]: string = "NodeSqlitePreparedQuery";

  private readonly stmt: StatementSync;
  private readonly logger: Logger;
  private readonly fields: SelectedFieldsOrdered | undefined;
  private readonly _isResponseInArrayMode: boolean;
  private readonly customResultMapper: CustomResultMapper | undefined;
  /** @internal */
  joinsNotNullableMap?: Record<string, boolean>;

  constructor(
    stmt: StatementSync,
    query: Query,
    logger: Logger,
    cache: Cache,
    queryMetadata:
      | {
          type: "select" | "update" | "delete" | "insert";
          tables: string[];
        }
      | undefined,
    cacheConfig: WithCacheConfig | undefined,
    fields: SelectedFieldsOrdered | undefined,
    executeMethod: SQLiteExecuteMethod,
    isResponseInArrayMode: boolean,
    customResultMapper?: CustomResultMapper
  ) {
    super("sync", executeMethod, query, cache, queryMetadata, cacheConfig);
    this.stmt = stmt;
    this.logger = logger;
    this.fields = fields;
    this._isResponseInArrayMode = isResponseInArrayMode;
    this.customResultMapper = customResultMapper;
  }

  override run(
    placeholderValues?: Record<string, unknown>
  ): StatementResultingChanges {
    const params = fillPlaceholders(this.query.params, placeholderValues ?? {});
    this.logger.logQuery(this.query.sql, params);
    return this.stmt.run(...normalizeSqliteParams(params));
  }

  override all(placeholderValues?: Record<string, unknown>): T["all"] {
    const { fields, query, logger, stmt, customResultMapper } = this;
    if (!fields && !customResultMapper) {
      const params = fillPlaceholders(query.params, placeholderValues ?? {});
      logger.logQuery(query.sql, params);
      stmt.setReturnArrays(false);
      return stmt.all(...normalizeSqliteParams(params));
    }
    const rows = this.values(placeholderValues) as unknown[][];
    if (customResultMapper) {
      return customResultMapper(rows);
    }
    return rows.map((row) => mapResultRow(fields!, row, this.joinsNotNullableMap));
  }

  override get(placeholderValues?: Record<string, unknown>): T["get"] {
    const params = fillPlaceholders(this.query.params, placeholderValues ?? {});
    this.logger.logQuery(this.query.sql, params);
    const { fields, stmt, customResultMapper } = this;
    const normalized = normalizeSqliteParams(params);
    if (!fields && !customResultMapper) {
      stmt.setReturnArrays(false);
      return stmt.get(...normalized);
    }
    stmt.setReturnArrays(true);
    const row = stmt.get(...normalized) as unknown[] | undefined;
    if (!row) {
      return undefined;
    }
    if (customResultMapper) {
      return customResultMapper([row]);
    }
    return mapResultRow(fields!, row, this.joinsNotNullableMap);
  }

  override values(placeholderValues?: Record<string, unknown>): T["values"] {
    const params = fillPlaceholders(this.query.params, placeholderValues ?? {});
    this.logger.logQuery(this.query.sql, params);
    this.stmt.setReturnArrays(true);
    return this.stmt.all(...normalizeSqliteParams(params));
  }

  /** @internal */
  isResponseInArrayMode(): boolean {
    return this._isResponseInArrayMode;
  }
}

export class NodeSqliteTransaction<
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig
> extends SQLiteTransaction<
  "sync",
  StatementResultingChanges,
  TFullSchema,
  TSchema
> {
  static override readonly [entityKind]: string = "NodeSqliteTransaction";

  private readonly txDialect: SQLiteSyncDialect;
  private readonly txSession: SQLiteSession<
    "sync",
    StatementResultingChanges,
    TFullSchema,
    TSchema
  >;

  constructor(
    resultType: "sync",
    dialect: SQLiteSyncDialect,
    session: SQLiteSession<
      "sync",
      StatementResultingChanges,
      TFullSchema,
      TSchema
    >,
    schema: RelationalSchemaConfig<TSchema> | undefined,
    nestedIndex?: number
  ) {
    super(resultType, dialect, session, schema, nestedIndex);
    this.txDialect = dialect;
    this.txSession = session;
  }

  override transaction<T>(
    transaction: (tx: NodeSqliteTransaction<TFullSchema, TSchema>) => T
  ): T {
    const savepointName = `sp${this.nestedIndex}`;
    const tx = new NodeSqliteTransaction<TFullSchema, TSchema>(
      "sync",
      this.txDialect,
      this.txSession,
      this.schema,
      this.nestedIndex + 1
    );
    this.txSession.run(sql.raw(`savepoint ${savepointName}`));
    try {
      const result = transaction(tx);
      this.txSession.run(sql.raw(`release savepoint ${savepointName}`));
      return result;
    } catch (err) {
      this.txSession.run(sql.raw(`rollback to savepoint ${savepointName}`));
      throw err;
    }
  }
}

export class NodeSqliteSession<
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig
> extends SQLiteSession<
  "sync",
  StatementResultingChanges,
  TFullSchema,
  TSchema
> {
  static override readonly [entityKind]: string = "NodeSqliteSession";

  private readonly client: DatabaseSync;
  private readonly sessionDialect: SQLiteSyncDialect;
  private readonly schema: RelationalSchemaConfig<TSchema> | undefined;
  private readonly logger: Logger;
  private readonly cache: Cache;

  constructor(
    client: DatabaseSync,
    dialect: SQLiteSyncDialect,
    schema: RelationalSchemaConfig<TSchema> | undefined,
    options: NodeSqliteSessionOptions = {}
  ) {
    super(dialect);
    this.client = client;
    this.sessionDialect = dialect;
    this.schema = schema;
    this.logger = options.logger ?? new NoopLogger();
    this.cache = options.cache ?? new NoopCache();
  }

  override prepareQuery<T extends Omit<PreparedQueryConfig, "run">>(
    query: Query,
    fields: SelectedFieldsOrdered | undefined,
    executeMethod: SQLiteExecuteMethod,
    isResponseInArrayMode: boolean,
    customResultMapper?: CustomResultMapper,
    queryMetadata?: {
      type: "select" | "update" | "delete" | "insert";
      tables: string[];
    },
    cacheConfig?: WithCacheConfig
  ): NodeSqlitePreparedQuery<T> {
    const stmt = this.client.prepare(query.sql);
    return new NodeSqlitePreparedQuery<T>(
      stmt,
      query,
      this.logger,
      this.cache,
      queryMetadata,
      cacheConfig,
      fields,
      executeMethod,
      isResponseInArrayMode,
      customResultMapper
    );
  }

  override transaction<T>(
    transaction: (tx: NodeSqliteTransaction<TFullSchema, TSchema>) => T,
    config: SQLiteTransactionConfig = {}
  ): T {
    const tx = new NodeSqliteTransaction<TFullSchema, TSchema>(
      "sync",
      this.sessionDialect,
      this,
      this.schema
    );
    return runSqliteTransaction(
      this.client,
      () => transaction(tx),
      config.behavior ?? "deferred"
    );
  }
}

export class NodeSqliteDatabase<
  TSchema extends Record<string, unknown> = Record<string, never>
> extends BaseSQLiteDatabase<"sync", StatementResultingChanges, TSchema> {
  static override readonly [entityKind]: string = "NodeSqliteDatabase";
}

function construct<TSchema extends Record<string, unknown>>(
  client: DatabaseSync,
  config: DrizzleConfig<TSchema> = {}
): NodeSqliteDatabase<TSchema> & { $client: DatabaseSync } {
  const dialect = new SQLiteSyncDialect({ casing: config.casing });
  let logger: Logger | undefined;
  if (config.logger === true) {
    logger = new DefaultLogger();
  } else if (config.logger !== false) {
    logger = config.logger;
  }
  type TTables = ExtractTablesWithRelations<TSchema>;
  let schema: RelationalSchemaConfig<TTables> | undefined;
  if (config.schema) {
    const tablesConfig = extractTablesRelationalConfig(
      config.schema,
      createTableRelationsHelpers
    );
    schema = {
      fullSchema: config.schema,
      schema: tablesConfig.tables as TTables,
      tableNamesMap: tablesConfig.tableNamesMap
    };
  }
  const session = new NodeSqliteSession<TSchema, TTables>(
    client,
    dialect,
    schema,
    {
      logger,
      cache: config.cache
    }
  );
  const db = new NodeSqliteDatabase<TSchema>(
    "sync",
    dialect,
    session,
    schema
  ) as NodeSqliteDatabase<TSchema> & { $client: DatabaseSync };
  db.$client = client;
  return db;
}

export type DrizzleNodeSqliteConfig =
  | ({ source?: string } & DatabaseSyncOptions)
  | string
  | undefined;

export function drizzle<
  TSchema extends Record<string, unknown> = Record<string, never>
>(
  client: DatabaseSync | string,
  config?: DrizzleConfig<TSchema>
): NodeSqliteDatabase<TSchema> & { $client: DatabaseSync };
export function drizzle<
  TSchema extends Record<string, unknown> = Record<string, never>
>(
  config: DrizzleConfig<TSchema> &
    ({ connection?: DrizzleNodeSqliteConfig } | { client: DatabaseSync })
): NodeSqliteDatabase<TSchema> & { $client: DatabaseSync };
export function drizzle<
  TSchema extends Record<string, unknown> = Record<string, never>
>(
  ...params: unknown[]
): NodeSqliteDatabase<TSchema> & { $client: DatabaseSync } {
  if (params[0] === undefined || isString(params[0])) {
    const instance = new DatabaseSync(params[0] ?? ":memory:");
    return construct(instance, params[1] as DrizzleConfig<TSchema> | undefined);
  }
  if (isConfig(params[0])) {
    const { connection, client, ...drizzleConfig } = params[0] as DrizzleConfig<TSchema> & {
      connection?: DrizzleNodeSqliteConfig;
      client?: DatabaseSync;
    };
    if (client) return construct(client, drizzleConfig);
    if (connection !== undefined && !isString(connection)) {
      const { source, ...options } = connection;
      const instance = new DatabaseSync(source ?? ":memory:", options);
      return construct(instance, drizzleConfig);
    }
    const instance = new DatabaseSync(connection ?? ":memory:");
    return construct(instance, drizzleConfig);
  }
  return construct(
    params[0] as DatabaseSync,
    params[1] as DrizzleConfig<TSchema> | undefined
  );
}
