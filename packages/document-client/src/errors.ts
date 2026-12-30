/**
 * Typed error hierarchy for `DocumentBackend` implementations (D2 §1, D2 §4).
 *
 * Maps uniformly onto HTTP / tRPC status codes:
 * - `conflict`          -> 409 (`revision_conflict`, `mutation_id_reused`, `dependency_failed`,
 *                                `cross_user_undo_confirmation_required`, `undo_target_changed`)
 * - `validation`        -> 400 (including `missing_node_type_contract` and `failedIndex`)
 * - `forbidden`         -> 403 (`FILE_NOT_READABLE`, owner mismatch, grant denied)
 * - `not_found`         -> 404 (missing or unauthorized document, non-probeable)
 * - `payload_too_large` -> 413
 * - `unsupported`       -> 501 (missing daemon capability or unregistered document kind)
 * - `unavailable`       -> 503 (transient network/daemon outage; safe to retry same mutationId)
 */
import type { DocumentConflictCode } from "@nodetool-ai/protocol";

export type DocumentBackendErrorCode =
  | "conflict"
  | "validation"
  | "not_found"
  | "forbidden"
  | "unsupported"
  | "payload_too_large"
  | "unavailable";

export type DocumentErrorDetailValue =
  | string
  | number
  | boolean
  | null
  | readonly DocumentErrorDetailValue[]
  | { readonly [key: string]: DocumentErrorDetailValue | undefined };

export interface DocumentErrorDetails {
  readonly missingCapabilities?: readonly string[];
  readonly mutationId?: string;
  readonly code?: string;
  readonly apiCode?: string;
  readonly conflictCode?: DocumentConflictCode;
  readonly actorUserId?: string;
  readonly topUndoSeq?: number;
  readonly topUndoMutationId?: string;
  readonly currentRevision?: number;
  readonly currentUpdatedAt?: string;
  readonly failedIndex?: number;
  readonly [key: string]: DocumentErrorDetailValue | undefined;
}

export interface DocumentBackendErrorOptions {
  readonly status?: number;
  readonly conflictCode?: DocumentConflictCode;
  readonly currentRevision?: number;
  readonly currentUpdatedAt?: string;
  readonly failedIndex?: number;
  readonly details?: DocumentErrorDetails;
  readonly cause?: unknown;
}

const DEFAULT_STATUS_BY_CODE = {
  conflict: 409,
  validation: 400,
  not_found: 404,
  forbidden: 403,
  payload_too_large: 413,
  unsupported: 501,
  unavailable: 503
} as const satisfies Record<DocumentBackendErrorCode, number>;

/** Base error for typed failures across every `DocumentBackend` implementation. */
export class DocumentBackendError extends Error {
  readonly code: DocumentBackendErrorCode;
  readonly status: number;
  readonly conflictCode?: DocumentConflictCode;
  readonly currentRevision?: number;
  readonly currentUpdatedAt?: string;
  readonly failedIndex?: number;
  readonly details?: DocumentErrorDetails;

  constructor(
    code: DocumentBackendErrorCode,
    message: string,
    options: DocumentBackendErrorOptions = {}
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "DocumentBackendError";
    this.code = code;
    this.status = options.status ?? DEFAULT_STATUS_BY_CODE[code];
    if (options.conflictCode !== undefined) {
      this.conflictCode = options.conflictCode;
    }
    if (options.currentRevision !== undefined) {
      this.currentRevision = options.currentRevision;
    }
    if (options.currentUpdatedAt !== undefined) {
      this.currentUpdatedAt = options.currentUpdatedAt;
    }
    if (options.failedIndex !== undefined) {
      this.failedIndex = options.failedIndex;
    }
    if (options.details !== undefined) {
      this.details = options.details;
    }
  }
}

/** Raised on HTTP 409 conflicts (`revision_conflict`, `mutation_id_reused`, `dependency_failed`, `cross_user_undo_confirmation_required`, `undo_target_changed`). */
export class DocumentConflictError extends DocumentBackendError {
  declare readonly conflictCode: DocumentConflictCode;

  constructor(
    conflictCode: DocumentConflictCode,
    message: string,
    options: Omit<DocumentBackendErrorOptions, "conflictCode" | "status"> = {}
  ) {
    super("conflict", message, { ...options, conflictCode, status: 409 });
    this.name = "DocumentConflictError";
  }
}

/** Raised on HTTP 400 validation errors (including `missing_node_type_contract` and batch `failedIndex`). */
export class DocumentValidationError extends DocumentBackendError {
  constructor(
    message: string,
    options: Omit<DocumentBackendErrorOptions, "status"> = {}
  ) {
    super("validation", message, { ...options, status: 400 });
    this.name = "DocumentValidationError";
  }
}

/** Raised when the requested document does not exist or is invisible to the caller (HTTP 404). */
export class DocumentNotFoundError extends DocumentBackendError {
  constructor(
    message: string,
    options: Omit<DocumentBackendErrorOptions, "status"> = {}
  ) {
    super("not_found", message, { ...options, status: 404 });
    this.name = "DocumentNotFoundError";
  }
}

/** Raised when authorization or asset-attach policy refuses the operation (HTTP 403). */
export class DocumentForbiddenError extends DocumentBackendError {
  constructor(
    message: string,
    options: Omit<DocumentBackendErrorOptions, "status"> = {}
  ) {
    super("forbidden", message, { ...options, status: 403 });
    this.name = "DocumentForbiddenError";
  }
}

/** Raised when a backend lacks required capability or no core/reducer supports the kind. */
export class DocumentUnsupportedError extends DocumentBackendError {
  constructor(
    message: string,
    options: Omit<DocumentBackendErrorOptions, "status"> = {}
  ) {
    super("unsupported", message, { ...options, status: 501 });
    this.name = "DocumentUnsupportedError";
  }
}

/** Raised when a request or delta payload exceeds hard transport limits (HTTP 413). */
export class DocumentPayloadTooLargeError extends DocumentBackendError {
  constructor(
    message: string,
    options: Omit<DocumentBackendErrorOptions, "status"> = {}
  ) {
    super("payload_too_large", message, { ...options, status: 413 });
    this.name = "DocumentPayloadTooLargeError";
  }
}

/** Raised on transient backend/network outages where retrying the same `mutationId` is safe (HTTP 503). */
export class DocumentUnavailableError extends DocumentBackendError {
  constructor(
    message: string,
    options: Omit<DocumentBackendErrorOptions, "status"> = {}
  ) {
    super("unavailable", message, { ...options, status: 503 });
    this.name = "DocumentUnavailableError";
  }
}

export function isDocumentBackendError(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- Type guards narrow caught unknown errors.
  error: unknown
): error is DocumentBackendError {
  return error instanceof DocumentBackendError;
}

export function isDocumentConflictError(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- Type guards narrow caught unknown errors.
  error: unknown
): error is DocumentConflictError {
  return error instanceof DocumentConflictError;
}
