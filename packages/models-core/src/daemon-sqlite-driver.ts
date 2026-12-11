/**
 * Async Drizzle ORM driver for `nodetool-daemon`'s guarded `sql.v1` capability.
 *
 * Uses a minimal structural `DaemonSqlClient` interface so `@nodetool-ai/models-core`
 * does not depend on `@nodetool-ai/daemon-client` (any `DaemonClient` satisfies it
 * directly). Mirrors `packages/models-core/src/node-sqlite.ts` parameter normalization,
 * row mapping and SQLite error code fidelity (`isSqliteBusyError`, `isSqliteUniqueError`).
 */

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
import { fillPlaceholders, type Query } from "drizzle-orm/sql/sql";
import { SQLiteTransaction } from "drizzle-orm/sqlite-core";
import { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core/db";
import { SQLiteAsyncDialect } from "drizzle-orm/sqlite-core/dialect";
import type { SelectedFieldsOrdered } from "drizzle-orm/sqlite-core/query-builders/select.types";
import {
  SQLitePreparedQuery as PreparedQueryBase,
  SQLiteSession,
  type PreparedQueryConfig as PreparedQueryConfigBase,
  type SQLiteExecuteMethod,
  type SQLiteTransactionConfig
} from "drizzle-orm/sqlite-core/session";
import { mapResultRow, type DrizzleConfig } from "drizzle-orm/utils";

const SQLITE_ERRCODE_BUSY = 5;

declare module "drizzle-orm/utils" {
  export function mapResultRow(
    columns: SelectedFieldsOrdered,
    row: unknown[],
    joinsNotNullableMap: Record<string, boolean> | undefined
  ): Record<string, unknown>;
}

export type DaemonSqlValue = null | boolean | number | bigint | string | Uint8Array;
export type DaemonSqlDatabase = "main" | "vectors";
export type DaemonSqlSavepointAction = "create" | "release" | "rollback";

const INT64_MIN = -9223372036854775808n;
const INT64_MAX = 9223372036854775807n;
const SAFE_INT_MIN = BigInt(Number.MIN_SAFE_INTEGER);
const SAFE_INT_MAX = BigInt(Number.MAX_SAFE_INTEGER);

export interface DaemonSqlQueryResult {
  columns: string[];
  rows: DaemonSqlValue[][];
}

export interface DaemonSqlExecResult {
  changes: number;
  lastInsertRowid: number | bigint;
  columns?: string[];
  rows?: DaemonSqlValue[][];
}

export interface DaemonSqlRunResult {
  changes: number;
  lastInsertRowid: number | bigint;
}

export interface DaemonSqlWriteEvent {
  kind: string;
  id: string;
  projectId?: string | null;
  change: "created" | "updated" | "deleted" | "resync" | "revoked";
  revision?: { updatedAt: string; schemaVersion?: number | null } | null;
  ops?: unknown[];
}

export interface DaemonSqlTxLease {
  txId: string;
  idleTimeoutMs: number;
  maxDurationMs: number;
}

/**
 * Structural subset of `DaemonClient` required by `drizzleDaemon`.
 * Defined here to keep `@nodetool-ai/models-core` free of a dependency on
 * `@nodetool-ai/daemon-client`.
 */
export interface DaemonSqlClient {
  sqlQuery(
    sql: string,
    params?: readonly DaemonSqlValue[],
    options?: { txId?: string; database?: DaemonSqlDatabase }
  ): Promise<DaemonSqlQueryResult>;
  sqlExec(
    sql: string,
    params?: readonly DaemonSqlValue[],
    options?: {
      txId?: string;
      database?: DaemonSqlDatabase;
      events?: readonly DaemonSqlWriteEvent[];
    }
  ): Promise<DaemonSqlExecResult>;
  sqlTxBegin(options?: { database?: DaemonSqlDatabase }): Promise<DaemonSqlTxLease>;
  sqlTxSavepoint(
    txId: string,
    action: DaemonSqlSavepointAction,
    name: string
  ): Promise<void>;
  sqlTxCommit(
    txId: string,
    options?: { events?: readonly DaemonSqlWriteEvent[] }
  ): Promise<void>;
  sqlTxRollback(txId: string): Promise<void>;
}

export interface DaemonSqliteSessionOptions {
  logger?: Logger;
  cache?: Cache;
  database?: DaemonSqlDatabase;
}

export interface DrizzleDaemonConfig<
  TSchema extends Record<string, unknown> = Record<string, never>
> extends DrizzleConfig<TSchema> {
  database?: DaemonSqlDatabase;
}

interface ActiveTxState {
  readonly txId: string;
  closed: boolean;
  closedError: unknown;
}

function isString(cause: unknown): cause is string {
  return typeof cause === "string";
}

function isNumber(cause: unknown): cause is number {
  return typeof cause === "number";
}

function isBoolean(cause: unknown): cause is boolean {
  return typeof cause === "boolean";
}

function isBigInt(cause: unknown): cause is bigint {
  return typeof cause === "bigint";
}

function isRecord(cause: unknown): cause is Record<string, unknown> {
  return cause !== null && typeof cause === "object";
}

/**
 * Error thrown when `nodetool-daemon` reports a `sql_error` (or `busy`).
 * Exposes `code = "ERR_SQLITE_ERROR"` and `errcode` matching `node:sqlite`
 * so `isSqliteBusyError` and `isSqliteUniqueError` work identically.
 */
export class DaemonSqliteError extends Error {
  readonly code = "ERR_SQLITE_ERROR";
  readonly errcode: number;
  readonly primaryErrcode: number;
  readonly extendedErrcode: number | undefined;
  readonly transactionClosed: boolean;

  constructor(
    message: string,
    errcode: number,
    primaryErrcode: number,
    extendedErrcode: number | undefined,
    transactionClosed: boolean,
    cause: unknown
  ) {
    super(message, { cause });
    this.name = "DaemonSqliteError";
    this.errcode = errcode;
    this.primaryErrcode = primaryErrcode;
    this.extendedErrcode = extendedErrcode;
    this.transactionClosed = transactionClosed;
  }
}

/** Whether `cause` (or its `.cause` chain) indicates SQLite already closed the transaction. */
export function isDaemonTransactionClosedError(cause: unknown): boolean {
  let current: unknown = cause;
  for (let depth = 0; depth < 8 && isRecord(current); depth += 1) {
    if (current instanceof DaemonSqliteError && current.transactionClosed) {
      return true;
    }
    if (current.transactionClosed === true) {
      return true;
    }
    if (isRecord(current.details) && current.details.transactionClosed === true) {
      return true;
    }
    if (current.cause === current) {
      break;
    }
    current = current.cause;
  }
  return false;
}

/**
 * Map a daemon `sql_error` or `busy` error to `DaemonSqliteError` preserving
 * SQLite errcodes, or return `null` when `cause` is not a daemon SQL error.
 */
export function mapDaemonSqlError(cause: unknown): DaemonSqliteError | null {
  if (!isRecord(cause)) {
    return null;
  }
  if (cause.code === "sql_error") {
    const details = isRecord(cause.details) ? cause.details : undefined;
    const primaryErrcode =
      isNumber(details?.errcode) && Number.isFinite(details.errcode)
        ? details.errcode
        : 1;
    const extendedErrcode =
      isNumber(details?.extendedErrcode) && Number.isFinite(details.extendedErrcode)
        ? details.extendedErrcode
        : undefined;
    const effectiveErrcode = extendedErrcode ?? primaryErrcode;
    const transactionClosed = details?.transactionClosed === true;
    const message =
      isString(details?.message) && details.message.length > 0
        ? details.message
        : cause instanceof Error
          ? cause.message
          : "SQLite error";
    return new DaemonSqliteError(
      message,
      effectiveErrcode,
      primaryErrcode,
      extendedErrcode,
      transactionClosed,
      cause
    );
  }
  if (cause.code === "busy") {
    const message = cause instanceof Error ? cause.message : "SQLite database is busy";
    return new DaemonSqliteError(
      message,
      SQLITE_ERRCODE_BUSY,
      SQLITE_ERRCODE_BUSY,
      undefined,
      false,
      cause
    );
  }
  return null;
}

/** Normalize Drizzle query parameters for `sql.v1`, mapping `undefined` to `null`. */
export function normalizeDaemonSqlParams(params: readonly unknown[]): DaemonSqlValue[] {
  return params.map((value) => {
    if (value === undefined || value === null) {
      return null;
    }
    if (isBoolean(value) || isNumber(value) || isString(value)) {
      return value;
    }
    if (value instanceof Uint8Array) {
      return value;
    }
    if (isBigInt(value)) {
      if (value < INT64_MIN || value > INT64_MAX) {
        throw new RangeError(`SQL parameter bigint ${value.toString()} exceeds signed int64 range`);
      }
      if (value >= SAFE_INT_MIN && value <= SAFE_INT_MAX) {
        return Number(value);
      }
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

function isReadSql(
  sqlText: string,
  queryMetadata?: { type: "select" | "update" | "delete" | "insert"; tables: string[] }
): boolean {
  if (queryMetadata?.type === "select") {
    return true;
  }
  if (
    queryMetadata?.type === "insert" ||
    queryMetadata?.type === "update" ||
    queryMetadata?.type === "delete"
  ) {
    return false;
  }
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

type CustomResultMapper = NonNullable<
  Parameters<
    SQLiteSession<
      "async",
      DaemonSqlRunResult,
      Record<string, unknown>,
      TablesRelationalConfig
    >["prepareQuery"]
  >[4]
>;

type PreparedQueryConfig = Omit<PreparedQueryConfigBase, "statement" | "run">;

export class DaemonSqlitePreparedQuery<
  T extends PreparedQueryConfig = PreparedQueryConfig
> extends PreparedQueryBase<{
  type: "async";
  run: DaemonSqlRunResult;
  all: T["all"];
  get: T["get"];
  values: T["values"];
  execute: T["execute"];
}> {
  static override readonly [entityKind]: string = "DaemonSqlitePreparedQuery";

  private readonly client: DaemonSqlClient;
  private readonly logger: Logger;
  private readonly fields: SelectedFieldsOrdered | undefined;
  private readonly _isResponseInArrayMode: boolean;
  private readonly customResultMapper: CustomResultMapper | undefined;
  private readonly metadata:
    | { type: "select" | "update" | "delete" | "insert"; tables: string[] }
    | undefined;
  private readonly txState: ActiveTxState | undefined;
  private readonly database: DaemonSqlDatabase | undefined;
  /** @internal */
  joinsNotNullableMap?: Record<string, boolean>;

  constructor(
    client: DaemonSqlClient,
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
    customResultMapper: CustomResultMapper | undefined,
    txState: ActiveTxState | undefined,
    database: DaemonSqlDatabase | undefined
  ) {
    super("async", executeMethod, query, cache, queryMetadata, cacheConfig);
    this.client = client;
    this.logger = logger;
    this.fields = fields;
    this._isResponseInArrayMode = isResponseInArrayMode;
    this.customResultMapper = customResultMapper;
    this.metadata = queryMetadata;
    this.txState = txState;
    this.database = database;
  }

  private callOptions(): { txId?: string; database?: DaemonSqlDatabase } | undefined {
    if (this.txState !== undefined) {
      return { txId: this.txState.txId };
    }
    if (this.database !== undefined) {
      return { database: this.database };
    }
    return undefined;
  }

  private async guarded<R>(fn: () => Promise<R>): Promise<R> {
    try {
      return await fn();
    } catch (error) {
      const mapped = mapDaemonSqlError(error) ?? error;
      if (this.txState !== undefined && isDaemonTransactionClosedError(mapped)) {
        if (!this.txState.closed) {
          this.txState.closed = true;
          this.txState.closedError = mapped;
        }
      }
      throw mapped;
    }
  }

  private async fetchRows(
    placeholderValues?: Record<string, unknown>
  ): Promise<{ columns: string[]; rows: DaemonSqlValue[][] }> {
    const params = fillPlaceholders(this.query.params, placeholderValues ?? {});
    this.logger.logQuery(this.query.sql, params);
    const normalized = normalizeDaemonSqlParams(params);
    const options = this.callOptions();
    if (isReadSql(this.query.sql, this.metadata)) {
      return this.guarded(() => this.client.sqlQuery(this.query.sql, normalized, options));
    }
    const execResult = await this.guarded(() =>
      this.client.sqlExec(this.query.sql, normalized, options)
    );
    return {
      columns: execResult.columns ?? [],
      rows: execResult.rows ?? []
    };
  }

  override async run(
    placeholderValues?: Record<string, unknown>
  ): Promise<DaemonSqlRunResult> {
    const params = fillPlaceholders(this.query.params, placeholderValues ?? {});
    this.logger.logQuery(this.query.sql, params);
    const normalized = normalizeDaemonSqlParams(params);
    const result = await this.guarded(() =>
      this.client.sqlExec(this.query.sql, normalized, this.callOptions())
    );
    return {
      changes: result.changes,
      lastInsertRowid: result.lastInsertRowid
    };
  }

  override async all(placeholderValues?: Record<string, unknown>): Promise<T["all"]> {
    const { fields, customResultMapper } = this;
    const { columns, rows } = await this.fetchRows(placeholderValues);
    if (!fields && !customResultMapper) {
      return rowsToObjects(columns, rows) as T["all"];
    }
    if (customResultMapper) {
      return customResultMapper(rows) as T["all"];
    }
    return rows.map((row) =>
      mapResultRow(fields!, row, this.joinsNotNullableMap)
    ) as T["all"];
  }

  override async get(placeholderValues?: Record<string, unknown>): Promise<T["get"]> {
    const { fields, customResultMapper } = this;
    const { columns, rows } = await this.fetchRows(placeholderValues);
    const row = rows[0];
    if (!row) {
      return undefined as T["get"];
    }
    if (!fields && !customResultMapper) {
      return rowsToObjects(columns, [row])[0] as T["get"];
    }
    if (customResultMapper) {
      return customResultMapper([row]) as T["get"];
    }
    return mapResultRow(fields!, row, this.joinsNotNullableMap) as T["get"];
  }

  override async values(placeholderValues?: Record<string, unknown>): Promise<T["values"]> {
    const { rows } = await this.fetchRows(placeholderValues);
    return rows as T["values"];
  }

  /** @internal */
  isResponseInArrayMode(): boolean {
    return this._isResponseInArrayMode;
  }
}

export class DaemonSqliteTransaction<
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig
> extends SQLiteTransaction<
  "async",
  DaemonSqlRunResult,
  TFullSchema,
  TSchema
> {
  static override readonly [entityKind]: string = "DaemonSqliteTransaction";

  private readonly txDialect: SQLiteAsyncDialect;
  private readonly txSession: DaemonSqliteSession<TFullSchema, TSchema>;
  private readonly txState: ActiveTxState;

  constructor(
    resultType: "async",
    dialect: SQLiteAsyncDialect,
    session: DaemonSqliteSession<TFullSchema, TSchema>,
    schema: RelationalSchemaConfig<TSchema> | undefined,
    nestedIndex: number,
    txState: ActiveTxState
  ) {
    super(resultType, dialect, session, schema, nestedIndex);
    this.txDialect = dialect;
    this.txSession = session;
    this.txState = txState;
  }

  override async transaction<T>(
    transaction: (tx: DaemonSqliteTransaction<TFullSchema, TSchema>) => Promise<T>
  ): Promise<T> {
    const savepointName = `sp${this.nestedIndex}`;
    const nestedTx = new DaemonSqliteTransaction<TFullSchema, TSchema>(
      "async",
      this.txDialect,
      this.txSession,
      this.schema,
      this.nestedIndex + 1,
      this.txState
    );
    await this.txSession.savepoint("create", savepointName);
    try {
      const result = await transaction(nestedTx);
      if (this.txState.closed) {
        throw this.txState.closedError ?? new Error("Daemon SQLite transaction was closed by SQLite");
      }
      await this.txSession.savepoint("release", savepointName);
      return result;
    } catch (error) {
      if (!this.txState.closed && !isDaemonTransactionClosedError(error)) {
        try {
          await this.txSession.savepoint("rollback", savepointName);
        } catch {
          // Preserve the original failure from the nested transaction callback.
        }
        if (!this.txState.closed) {
          try {
            await this.txSession.savepoint("release", savepointName);
          } catch {
            // Some engines release the savepoint during rollback; ignore cleanup failure.
          }
        }
      }
      throw error;
    }
  }
}

export class DaemonSqliteSession<
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig
> extends SQLiteSession<
  "async",
  DaemonSqlRunResult,
  TFullSchema,
  TSchema
> {
  static override readonly [entityKind]: string = "DaemonSqliteSession";

  private readonly client: DaemonSqlClient;
  private readonly sessionDialect: SQLiteAsyncDialect;
  private readonly schema: RelationalSchemaConfig<TSchema> | undefined;
  private readonly options: DaemonSqliteSessionOptions;
  private readonly logger: Logger;
  private readonly cache: Cache;
  private readonly txState: ActiveTxState | undefined;

  constructor(
    client: DaemonSqlClient,
    dialect: SQLiteAsyncDialect,
    schema: RelationalSchemaConfig<TSchema> | undefined,
    options: DaemonSqliteSessionOptions = {},
    txState?: ActiveTxState
  ) {
    super(dialect);
    this.client = client;
    this.sessionDialect = dialect;
    this.schema = schema;
    this.options = options;
    this.logger = options.logger ?? new NoopLogger();
    this.cache = options.cache ?? new NoopCache();
    this.txState = txState;
  }

  /** @internal */
  async savepoint(action: DaemonSqlSavepointAction, name: string): Promise<void> {
    if (this.txState === undefined) {
      throw new Error("savepoint called outside of an active daemon transaction");
    }
    try {
      await this.client.sqlTxSavepoint(this.txState.txId, action, name);
    } catch (error) {
      const mapped = mapDaemonSqlError(error) ?? error;
      if (isDaemonTransactionClosedError(mapped)) {
        if (!this.txState.closed) {
          this.txState.closed = true;
          this.txState.closedError = mapped;
        }
      }
      throw mapped;
    }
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
  ): DaemonSqlitePreparedQuery<T> {
    return new DaemonSqlitePreparedQuery<T>(
      this.client,
      query,
      this.logger,
      this.cache,
      queryMetadata,
      cacheConfig,
      fields,
      executeMethod,
      isResponseInArrayMode,
      customResultMapper,
      this.txState,
      this.options.database
    );
  }

  override async transaction<T>(
    transaction: (tx: DaemonSqliteTransaction<TFullSchema, TSchema>) => Promise<T>,
    _config?: SQLiteTransactionConfig
  ): Promise<T> {
    if (this.txState !== undefined) {
      const nested = new DaemonSqliteTransaction<TFullSchema, TSchema>(
        "async",
        this.sessionDialect,
        this,
        this.schema,
        0,
        this.txState
      );
      return nested.transaction(transaction);
    }
    let lease: DaemonSqlTxLease;
    try {
      lease = await this.client.sqlTxBegin(
        this.options.database !== undefined ? { database: this.options.database } : undefined
      );
    } catch (error) {
      throw mapDaemonSqlError(error) ?? error;
    }
    const txState: ActiveTxState = { txId: lease.txId, closed: false, closedError: undefined };
    const txSession = new DaemonSqliteSession<TFullSchema, TSchema>(
      this.client,
      this.sessionDialect,
      this.schema,
      this.options,
      txState
    );
    const tx = new DaemonSqliteTransaction<TFullSchema, TSchema>(
      "async",
      this.sessionDialect,
      txSession,
      this.schema,
      0,
      txState
    );
    try {
      const result = await transaction(tx);
      if (txState.closed) {
        throw txState.closedError ?? new Error("Daemon SQLite transaction was closed by SQLite");
      }
      try {
        await this.client.sqlTxCommit(lease.txId);
      } catch (error) {
        throw mapDaemonSqlError(error) ?? error;
      }
      return result;
    } catch (error) {
      if (!txState.closed && !isDaemonTransactionClosedError(error)) {
        try {
          await this.client.sqlTxRollback(lease.txId);
        } catch {
          // Preserve the original error from the transaction callback.
        }
      }
      throw error;
    }
  }
}

export class DaemonSqliteDatabase<
  TSchema extends Record<string, unknown> = Record<string, never>
> extends BaseSQLiteDatabase<"async", DaemonSqlRunResult, TSchema> {
  static override readonly [entityKind]: string = "DaemonSqliteDatabase";
}

/**
 * Create an async Drizzle SQLite database backed by `nodetool-daemon`'s `sql.v1`
 * capability. Any `DaemonClient` satisfies `DaemonSqlClient`.
 */
export function drizzleDaemon<
  TSchema extends Record<string, unknown> = Record<string, never>,
  TClient extends DaemonSqlClient = DaemonSqlClient
>(
  client: TClient,
  config: DrizzleDaemonConfig<TSchema> = {}
): DaemonSqliteDatabase<TSchema> & { $client: TClient } {
  const dialect = new SQLiteAsyncDialect({ casing: config.casing });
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
  const session = new DaemonSqliteSession<TSchema, TTables>(
    client,
    dialect,
    schema,
    {
      logger,
      cache: config.cache,
      database: config.database
    }
  );
  const db = new DaemonSqliteDatabase<TSchema>(
    "async",
    dialect,
    session,
    schema
  ) as DaemonSqliteDatabase<TSchema> & { $client: TClient };
  db.$client = client;
  return db;
}
