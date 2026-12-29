import { TRPCError } from "@trpc/server";
import type { TRPCDefaultErrorShape as DefaultErrorShape } from "@trpc/server";
import { ZodError } from "zod";
import { isDocumentSaveRefusal } from "@nodetool-ai/document-services/save-rules";
import { isSchemaCheckError } from "@nodetool-ai/protocol/schema-checks/runtime.js";
import { unknownFieldPaths } from "@nodetool-ai/protocol/api-schemas/strict-schema.js";
import { ApiErrorCode } from "../error-codes.js";

export interface TRPCErrorCause {
  apiCode?: ApiErrorCode;
  /** On a save or live-document conflict, the revision timestamp stored now. */
  currentUpdatedAt?: string;
  /** On a live-document conflict/validation error, the canonical conflict code. */
  conflictCode?: string;
  /** On a live-document conflict, the integer revision stored now. */
  currentRevision?: number;
  /** On a failed batch op, the zero-based index that failed. */
  failedIndex?: number;
  /** Structured backend details attached to the error. */
  details?: Record<string, unknown>;
}

export interface ApiErrorShape extends DefaultErrorShape {
  data: DefaultErrorShape["data"] & {
    apiCode: ApiErrorCode | null;
    zodError: Record<string, string[]> | null;
    /** Only on a save conflict: the revision stored now. */
    currentUpdatedAt?: string;
    /** Only on a live-document conflict/validation error. */
    conflictCode?: string;
    /** Only on a live-document conflict: the integer revision stored now. */
    currentRevision?: number;
    /** Only on a failed live-document batch op. */
    failedIndex?: number;
    /** Optional structured details from the backend. */
    details?: Record<string, unknown>;
    /** Only on UNKNOWN_FIELDS: every path the schema does not declare. */
    unknownFields?: string[];
  };
}

/** How many unknown paths the message of an UNKNOWN_FIELDS error names. */
export const UNKNOWN_FIELDS_IN_MESSAGE = 5;

/**
 * The paths of an input refused only for keys its strict schema does not
 * declare, or null for any other error.
 */
export function unknownFieldsOf(error: TRPCError): string[] | null {
  if (error.code !== "BAD_REQUEST") return null;
  const cause = error.cause;
  if (!(cause instanceof ZodError) && !isSchemaCheckError(cause)) return null;
  return unknownFieldPaths(cause.issues as Parameters<typeof unknownFieldPaths>[0]);
}

export function unknownFieldsMessage(paths: readonly string[]): string {
  const named = paths.slice(0, UNKNOWN_FIELDS_IN_MESSAGE).join(", ");
  const more = paths.length - UNKNOWN_FIELDS_IN_MESSAGE;
  return `The document has fields the schema does not declare: ${named}${more > 0 ? ` and ${more} more` : ""}. Nothing was saved.`;
}

/**
 * Best-effort reverse mapping so errors thrown as raw TRPCError (without an
 * explicit apiCode cause) still get a consistent apiCode in the response shape.
 * Routers that use throwApiError() provide an exact code; this is the fallback.
 */
const API_CODE_BY_TRPC_CODE: Partial<Record<TRPCError["code"], ApiErrorCode>> = {
  NOT_FOUND: ApiErrorCode.NOT_FOUND,
  CONFLICT: ApiErrorCode.ALREADY_EXISTS,
  BAD_REQUEST: ApiErrorCode.INVALID_INPUT,
  UNAUTHORIZED: ApiErrorCode.UNAUTHORIZED,
  FORBIDDEN: ApiErrorCode.FORBIDDEN,
  INTERNAL_SERVER_ERROR: ApiErrorCode.INTERNAL_ERROR
};

export function errorFormatter({
  shape,
  error
}: {
  shape: DefaultErrorShape;
  error: TRPCError;
}): ApiErrorShape {
  const cause = error.cause as TRPCErrorCause | undefined;
  const unknownFields = unknownFieldsOf(error);
  if (unknownFields) {
    return {
      ...shape,
      message: unknownFieldsMessage(unknownFields),
      data: { ...shape.data, apiCode: ApiErrorCode.UNKNOWN_FIELDS, zodError: null, unknownFields }
    };
  }
  const zodError =
    error.cause instanceof ZodError || isSchemaCheckError(error.cause)
      ? error.cause.flatten().fieldErrors
      : null;
  return {
    ...shape,
    data: {
      ...shape.data,
      apiCode: cause?.apiCode ?? API_CODE_BY_TRPC_CODE[error.code] ?? null,
      zodError,
      ...(cause?.currentUpdatedAt !== undefined && {
        currentUpdatedAt: cause.currentUpdatedAt
      }),
      ...(cause?.conflictCode !== undefined && {
        conflictCode: cause.conflictCode
      }),
      ...(cause?.currentRevision !== undefined && {
        currentRevision: cause.currentRevision
      }),
      ...(cause?.failedIndex !== undefined && {
        failedIndex: cause.failedIndex
      }),
      ...(cause?.details !== undefined && {
        details: cause.details
      })
    }
  };
}

export interface ThrowApiErrorData {
  currentUpdatedAt?: string;
  conflictCode?: string;
  currentRevision?: number;
  failedIndex?: number;
  details?: Record<string, unknown>;
}

interface ThrowApiErrorCause extends Error, ThrowApiErrorData {
  apiCode: ApiErrorCode;
}

const TRPC_CODE_BY_API_CODE = {
  [ApiErrorCode.NOT_FOUND]: "NOT_FOUND",
  [ApiErrorCode.WORKFLOW_NOT_FOUND]: "NOT_FOUND",
  [ApiErrorCode.ASSET_NOT_FOUND]: "NOT_FOUND",
  [ApiErrorCode.ALREADY_EXISTS]: "CONFLICT",
  [ApiErrorCode.INVALID_INPUT]: "BAD_REQUEST",
  [ApiErrorCode.MISSING_REQUIRED_FIELD]: "BAD_REQUEST",
  [ApiErrorCode.UNAUTHORIZED]: "UNAUTHORIZED",
  [ApiErrorCode.FORBIDDEN]: "FORBIDDEN",
  [ApiErrorCode.INTERNAL_ERROR]: "INTERNAL_SERVER_ERROR",
  [ApiErrorCode.SERVICE_UNAVAILABLE]: "INTERNAL_SERVER_ERROR",
  [ApiErrorCode.WORKFLOW_EXECUTION_FAILED]: "INTERNAL_SERVER_ERROR",
  [ApiErrorCode.ASSET_UPLOAD_FAILED]: "INTERNAL_SERVER_ERROR",
  [ApiErrorCode.PYTHON_BRIDGE_UNAVAILABLE]: "INTERNAL_SERVER_ERROR",
  [ApiErrorCode.TIMELINE_NO_MEDIA_OUTPUT]: "BAD_REQUEST",
  [ApiErrorCode.SKETCH_NO_IMAGE_OUTPUT]: "BAD_REQUEST",
  // A budget refusal is the caller asking for more than the app is allowed to
  // spend, not a server fault.
  [ApiErrorCode.BUDGET_EXCEEDED]: "FORBIDDEN",
  // The operator does not sell this managed model here — a refusal, not a
  // malformed request.
  [ApiErrorCode.MODEL_NOT_AVAILABLE]: "FORBIDDEN",
  [ApiErrorCode.MISSING_RUNTIME_PACKAGE]: "PRECONDITION_FAILED",
  [ApiErrorCode.SCHEMA_DOWNGRADE]: "CONFLICT",
  [ApiErrorCode.UNKNOWN_FIELDS]: "BAD_REQUEST",
  [ApiErrorCode.CLIENT_TOO_OLD]: "PRECONDITION_FAILED",
  // The attach rule: the save names a file the writer may not read.
  [ApiErrorCode.FILE_NOT_READABLE]: "FORBIDDEN",
  [ApiErrorCode.ATTEMPT_CONTENT_MISMATCH]: "CONFLICT",
  [ApiErrorCode.REVISION_SET_EXPIRED]: "CONFLICT",
  // The local server reached the cloud on the app's behalf. These describe
  // the cloud's answer, not a fault of the local request.
  [ApiErrorCode.CLOUD_SIGNED_OUT]: "PRECONDITION_FAILED",
  [ApiErrorCode.CLOUD_UNREACHABLE]: "BAD_GATEWAY",
  [ApiErrorCode.CLOUD_REFUSED]: "BAD_GATEWAY"
} satisfies Record<ApiErrorCode, TRPCError["code"]>;

/**
 * Run a check that throws a refusal carrying an API code, and rethrow the
 * refusal as the tRPC error for that code.
 */
export function withApiRefusal<T>(
  check: () => T,
  isRefusal: (error: unknown) => error is Error & { code: ApiErrorCode }
): T {
  try {
    return check();
  } catch (error) {
    if (isRefusal(error)) {
      throwApiError(error.code, error.message);
    }
    throw error;
  }
}

/** Run a document save, and answer its refusal as the tRPC error for its code. */
export async function withDocumentRefusal<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isDocumentSaveRefusal(error)) {
      throwApiError(error.code, error.message, undefined, {
        currentUpdatedAt: error.currentUpdatedAt
      });
    }
    throw error;
  }
}

export function throwApiError(
  apiCode: ApiErrorCode,
  message: string,
  trpcCode?: TRPCError["code"],
  data: ThrowApiErrorData = {}
): never {
  const resolvedCode = trpcCode ?? TRPC_CODE_BY_API_CODE[apiCode] ?? "INTERNAL_SERVER_ERROR";
  const cause: ThrowApiErrorCause = Object.assign(new Error(message), {
    apiCode,
    name: "ApiError",
    ...(data.currentUpdatedAt !== undefined && {
      currentUpdatedAt: data.currentUpdatedAt
    }),
    ...(data.conflictCode !== undefined && {
      conflictCode: data.conflictCode
    }),
    ...(data.currentRevision !== undefined && {
      currentRevision: data.currentRevision
    }),
    ...(data.failedIndex !== undefined && {
      failedIndex: data.failedIndex
    }),
    ...(data.details !== undefined && {
      details: data.details
    })
  });
  throw new TRPCError({ code: resolvedCode, message, cause });
}
