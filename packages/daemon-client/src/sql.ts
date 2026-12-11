// Typed wire codecs and shapes for the daemon's guarded `sql.v1` capability
// (docs/plans/native-apps/daemon-generic-store.md section 3.8).

import { ClientErrorCode, DaemonError } from "./errors.js";
import { parseJsonLossless } from "./frame.js";
import type { WriteEvent } from "./messages.js";
import type { RowsWriteFileOp } from "./rows.js";

export type SqlValue = null | boolean | number | bigint | string | Uint8Array;
export type SqlDatabase = "main" | "vectors";
export type SqlSavepointAction = "create" | "release" | "rollback";

const INT64_MIN = -9223372036854775808n;
const INT64_MAX = 9223372036854775807n;
const SAFE_INT_MIN = BigInt(Number.MIN_SAFE_INTEGER);
const SAFE_INT_MAX = BigInt(Number.MAX_SAFE_INTEGER);
const INTEGER_LITERAL = /^-?\d+$/;

interface JsonRawSupport {
  parse: typeof JSON.parse;
  rawJSON?: (text: string) => { rawJSON: string };
  isRawJSON?: (value: unknown) => value is { rawJSON: string };
}

const jsonRaw: JsonRawSupport = JSON;

export interface SqlStatement {
  sql: string;
  params?: readonly SqlValue[];
}

export interface SqlQueryResult {
  columns: string[];
  rows: SqlValue[][];
}

export interface SqlExecResult {
  changes: number;
  lastInsertRowid: number | bigint;
  columns?: string[];
  rows?: SqlValue[][];
}

export interface SqlBatchResult {
  results: SqlExecResult[];
}

export interface SqlTxLease {
  txId: string;
  idleTimeoutMs: number;
  maxDurationMs: number;
}

export interface SqlWriteOptions {
  files?: readonly RowsWriteFileOp[];
  events?: readonly WriteEvent[];
  database?: SqlDatabase;
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function isInt64Value(value: unknown): value is number | bigint {
  if (typeof value === "number") {
    return Number.isSafeInteger(value);
  }
  if (typeof value === "bigint") {
    return value >= INT64_MIN && value <= INT64_MAX;
  }
  return false;
}

/** Encode one SQL parameter value for the wire JSON envelope (`Uint8Array` -> `{$blob}`, `bigint` -> raw int64 literal). */
export function encodeSqlValue(value: SqlValue): unknown {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new DaemonError(ClientErrorCode.validation, "SQL parameter numbers must be finite");
    }
    return value;
  }
  if (typeof value === "bigint") {
    if (value < INT64_MIN || value > INT64_MAX) {
      throw new DaemonError(ClientErrorCode.validation, `SQL parameter bigint ${value.toString()} exceeds signed int64 range`);
    }
    if (value >= SAFE_INT_MIN && value <= SAFE_INT_MAX) {
      return Number(value);
    }
    if (typeof jsonRaw.rawJSON !== "function") {
      throw new DaemonError(ClientErrorCode.unsupported, "runtime lacks JSON.rawJSON required to encode out-of-range int64 parameters");
    }
    return jsonRaw.rawJSON(value.toString());
  }
  if (value instanceof Uint8Array) {
    return {
      $blob: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("base64")
    };
  }
  throw new DaemonError(ClientErrorCode.validation, `unsupported SQL parameter type: ${typeof value}`);
}

/** Encode an array of SQL parameters for `sql.query`, `sql.exec`, or `sql.batch`. */
export function encodeSqlParams(params: readonly SqlValue[]): unknown[] {
  return params.map((value) => encodeSqlValue(value));
}

/** Decode one wire SQL value (`{$blob}` -> `Uint8Array`, out-of-range int64 -> `bigint`). */
export function decodeSqlValue(value: unknown): SqlValue {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "string"
  ) {
    return value;
  }
  if (typeof jsonRaw.isRawJSON === "function" && jsonRaw.isRawJSON(value) && INTEGER_LITERAL.test(value.rawJSON)) {
    const parsed = BigInt(value.rawJSON);
    if (parsed < INT64_MIN || parsed > INT64_MAX) {
      throw new DaemonError(ClientErrorCode.protocol, "SQL integer cell exceeds signed int64 range");
    }
    return parsed >= SAFE_INT_MIN && parsed <= SAFE_INT_MAX ? Number(parsed) : parsed;
  }
  if (isPlainObject(value) && typeof value.$blob === "string" && Object.keys(value).length === 1) {
    return new Uint8Array(Buffer.from(value.$blob, "base64"));
  }
  throw new DaemonError(ClientErrorCode.protocol, "invalid SQL cell value from daemon");
}

/** Decode a 2D array of wire SQL rows. */
export function decodeSqlRows(value: unknown): SqlValue[][] {
  if (!Array.isArray(value)) {
    throw new DaemonError(ClientErrorCode.protocol, "SQL rows payload must be an array");
  }
  return value.map((row) => {
    if (!Array.isArray(row)) {
      throw new DaemonError(ClientErrorCode.protocol, "SQL row must be an array");
    }
    return row.map((cell) => decodeSqlValue(cell));
  });
}

function parseJsonPayload(payload: Uint8Array | undefined): unknown {
  if (payload === undefined || payload.length === 0) {
    return undefined;
  }
  try {
    return parseJsonLossless(utf8Decoder.decode(payload));
  } catch (error) {
    throw new DaemonError(ClientErrorCode.protocol, `SQL response payload is not valid JSON: ${(error as Error).message}`);
  }
}

export function parseSqlQueryResult(result: unknown, payload: Uint8Array | undefined): SqlQueryResult {
  if (!isPlainObject(result) || !isStringArray(result.columns)) {
    throw new DaemonError(ClientErrorCode.protocol, "sql.query response must include a columns string array");
  }
  const parsedPayload = parseJsonPayload(payload);
  let rows: SqlValue[][];
  if (parsedPayload !== undefined) {
    rows = decodeSqlRows(parsedPayload);
  } else if ("rows" in result && result.rows !== undefined && result.rows !== null) {
    rows = decodeSqlRows(result.rows);
  } else {
    rows = [];
  }
  return { columns: result.columns, rows };
}

function parseExecEntry(entry: unknown, payloadRows: unknown): SqlExecResult {
  if (!isPlainObject(entry) || !isSafeInt(entry.changes) || !isInt64Value(entry.lastInsertRowid)) {
    throw new DaemonError(ClientErrorCode.protocol, "sql.exec response must include integer changes and lastInsertRowid");
  }
  const out: SqlExecResult = {
    changes: entry.changes,
    lastInsertRowid: entry.lastInsertRowid
  };
  if ("columns" in entry && entry.columns !== undefined && entry.columns !== null) {
    if (!isStringArray(entry.columns)) {
      throw new DaemonError(ClientErrorCode.protocol, "sql.exec columns must be a string array");
    }
    out.columns = entry.columns;
  }
  if (payloadRows !== undefined && payloadRows !== null) {
    out.rows = decodeSqlRows(payloadRows);
  } else if ("rows" in entry && entry.rows !== undefined && entry.rows !== null) {
    out.rows = decodeSqlRows(entry.rows);
  } else if (out.columns !== undefined) {
    out.rows = [];
  }
  return out;
}

export function parseSqlExecResult(result: unknown, payload: Uint8Array | undefined): SqlExecResult {
  return parseExecEntry(result, parseJsonPayload(payload));
}

export function parseSqlBatchResult(result: unknown, payload: Uint8Array | undefined): SqlBatchResult {
  if (!isPlainObject(result) || !Array.isArray(result.results)) {
    throw new DaemonError(ClientErrorCode.protocol, "sql.batch response must include a results array");
  }
  const parsedPayload = parseJsonPayload(payload);
  let perStatementRows: unknown[] | undefined;
  if (parsedPayload !== undefined) {
    if (Array.isArray(parsedPayload)) {
      perStatementRows = parsedPayload;
    } else if (isPlainObject(parsedPayload) && Array.isArray(parsedPayload.rows)) {
      perStatementRows = parsedPayload.rows;
    } else {
      throw new DaemonError(ClientErrorCode.protocol, "sql.batch payload must be a JSON array of per-statement rows");
    }
  }
  const results = result.results.map((entry, index) => parseExecEntry(entry, perStatementRows?.[index]));
  return { results };
}

export function parseSqlTxBeginResult(result: unknown): SqlTxLease {
  if (
    !isPlainObject(result) ||
    typeof result.txId !== "string" ||
    result.txId.length === 0 ||
    !isSafeInt(result.idleTimeoutMs) ||
    result.idleTimeoutMs < 0 ||
    !isSafeInt(result.maxDurationMs) ||
    result.maxDurationMs < 0
  ) {
    throw new DaemonError(ClientErrorCode.protocol, "sql.tx.begin response must include txId, idleTimeoutMs and maxDurationMs");
  }
  return {
    txId: result.txId,
    idleTimeoutMs: result.idleTimeoutMs,
    maxDurationMs: result.maxDurationMs
  };
}

/** Whether `error` indicates that SQLite already closed the interactive transaction lease. */
export function isSqlTransactionClosedError(error: unknown): boolean {
  if (!(error instanceof DaemonError)) {
    return false;
  }
  return isPlainObject(error.details) && error.details.transactionClosed === true;
}
