// Typed wire shapes and parsers for the daemon's generic `rows.write` method
// (docs/plans/native-apps/daemon-generic-store.md sections 3.3 to 3.5).

import { ClientErrorCode, DaemonError } from "./errors.js";
import type { WriteEvent } from "./messages.js";

export type RowsWriteFilterOp = "=" | "in" | "<" | ">" | "is null";

export interface RowsWriteFilter {
  column: string;
  op: RowsWriteFilterOp;
  value?: unknown;
}

export type RowsWriteKeepPrevious = "other_writer" | "auto" | { label: string } | false | null;

export interface RowsWritePutOp {
  put: string;
  values: Record<string, unknown>;
}

export interface RowsWritePatchOp {
  patch: string;
  id: string;
  expect?: Record<string, unknown>;
  set: Record<string, unknown>;
  keepPrevious?: RowsWriteKeepPrevious;
}

export interface RowsWriteDeleteByIdOp {
  delete: string;
  id: string;
  expect?: Record<string, unknown>;
}

export interface RowsWriteDeleteWhereOp {
  delete: string;
  where: readonly RowsWriteFilter[];
}

export type RowsWriteDeleteOp = RowsWriteDeleteByIdOp | RowsWriteDeleteWhereOp;

export interface RowsWriteCheckOp {
  check: string;
  id: string;
  expect: Record<string, unknown>;
}

export type RowsWriteOp = RowsWritePutOp | RowsWritePatchOp | RowsWriteDeleteOp | RowsWriteCheckOp;

export interface RowsWritePublishFileOp {
  publish: string;
  staged: string;
  expectHash?: string | null;
}

export interface RowsWriteMoveFileOp {
  move: string;
  to: string;
  expectHash?: string | null;
  expectDestHash?: string | null;
}

export interface RowsWriteRemoveFileOp {
  remove: string;
  expectHash?: string | null;
}

export type RowsWriteFileOp = RowsWritePublishFileOp | RowsWriteMoveFileOp | RowsWriteRemoveFileOp;

export interface RowsWriteParams {
  mutationId?: string;
  writerId?: string;
  ops?: readonly RowsWriteOp[];
  files?: readonly RowsWriteFileOp[];
  events?: readonly WriteEvent[];
}

export interface RowsWriteResult {
  replayed: boolean;
  results: unknown[];
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validate and build the wire JSON parameter object for `rows.write`. */
export function buildRowsWriteParams(params: RowsWriteParams): Record<string, unknown> {
  if (!isPlainObject(params)) {
    throw new DaemonError(ClientErrorCode.validation, "rows.write params must be an object");
  }
  const out: Record<string, unknown> = {};
  if (params.mutationId !== undefined) {
    if (typeof params.mutationId !== "string" || params.mutationId.length === 0) {
      throw new DaemonError(ClientErrorCode.validation, "rows.write mutationId must be a non-empty string");
    }
    out.mutationId = params.mutationId;
  }
  if (params.writerId !== undefined) {
    if (typeof params.writerId !== "string" || params.writerId.length === 0) {
      throw new DaemonError(ClientErrorCode.validation, "rows.write writerId must be a non-empty string");
    }
    out.writerId = params.writerId;
  }
  let opCount = 0;
  if (params.ops !== undefined) {
    if (!Array.isArray(params.ops)) {
      throw new DaemonError(ClientErrorCode.validation, "rows.write ops must be an array");
    }
    out.ops = [...params.ops];
    opCount += params.ops.length;
  }
  if (params.files !== undefined) {
    if (!Array.isArray(params.files)) {
      throw new DaemonError(ClientErrorCode.validation, "rows.write files must be an array");
    }
    out.files = [...params.files];
    opCount += params.files.length;
  }
  if (opCount === 0) {
    throw new DaemonError(ClientErrorCode.validation, "rows.write requires at least one op or file operation");
  }
  if (params.events !== undefined) {
    if (!Array.isArray(params.events)) {
      throw new DaemonError(ClientErrorCode.validation, "rows.write events must be an array");
    }
    out.events = [...params.events];
  }
  return out;
}

/** Parse a `rows.write` reply header and JSON payload (`{results: [...]}`). */
export function parseRowsWriteResult(result: unknown, payload: Uint8Array | undefined): RowsWriteResult {
  if (!isPlainObject(result) || typeof result.replayed !== "boolean") {
    throw new DaemonError(ClientErrorCode.protocol, "rows.write response must include a boolean replayed flag");
  }
  if (payload !== undefined && payload.length > 0) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(utf8Decoder.decode(payload));
    } catch (error) {
      throw new DaemonError(ClientErrorCode.protocol, `rows.write response payload is not valid JSON: ${(error as Error).message}`);
    }
    if (!isPlainObject(parsed) || !Array.isArray(parsed.results)) {
      throw new DaemonError(ClientErrorCode.protocol, "rows.write payload must be an object with a results array");
    }
    return { replayed: result.replayed, results: parsed.results };
  }
  if ("results" in result && Array.isArray(result.results)) {
    return { replayed: result.replayed, results: result.results };
  }
  throw new DaemonError(ClientErrorCode.protocol, "rows.write response must include a results array");
}
