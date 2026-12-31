import { TRPCClientError } from "@trpc/client";
import { z } from "zod";
import {
  DocumentConflictError,
  DocumentForbiddenError,
  DocumentNotFoundError,
  DocumentPayloadTooLargeError,
  DocumentUnavailableError,
  DocumentUnsupportedError,
  DocumentValidationError,
  isDocumentBackendError,
  type DocumentBackendErrorOptions
} from "@nodetool-ai/document-client";
import { documentConflictCodeSchema, isRecord } from "@nodetool-ai/protocol";
import { ApiErrorCode } from "@nodetool-ai/protocol/api-schemas/api-error-code.js";

const detailsSchema = z
  .object({
    missingCapabilities: z.array(z.string()).optional(),
    mutationId: z.string().optional(),
    code: z.string().optional(),
    apiCode: z.string().optional(),
    conflictCode: documentConflictCodeSchema.optional(),
    actorUserId: z.string().optional(),
    topUndoSeq: z.number().optional(),
    topUndoMutationId: z.string().optional(),
    currentRevision: z.number().optional(),
    currentUpdatedAt: z.string().optional(),
    failedIndex: z.number().optional()
  })
  .catchall(z.json());

const errorData = z.object({
  code: z.string().optional().catch(undefined),
  apiCode: z.string().optional().catch(undefined),
  conflictCode: documentConflictCodeSchema.optional().catch(undefined),
  currentRevision: z.number().optional().catch(undefined),
  currentUpdatedAt: z.string().optional().catch(undefined),
  failedIndex: z.number().optional().catch(undefined),
  details: detailsSchema.optional().catch(undefined)
});

export type TrpcErrorMapper = (error: unknown) => Error;

export function extractTrpcLiveErrorMeta(
  error: unknown
): DocumentBackendErrorOptions & {
  readonly message: string;
  readonly trpcCode?: string;
  readonly apiCode?: string;
} {
  const message = error instanceof Error ? error.message : String(error);
  const parsed = errorData.safeParse(isRecord(error) ? error.data : undefined);
  if (!parsed.success) {
    return { message };
  }
  const { code, ...fields } = parsed.data;
  return { message, trpcCode: code, ...fields };
}

/** Preserve the conflict and retry metadata consumed by OptimisticDocumentSession. */
export function mapTrpcLiveError(error: unknown): Error {
  if (isDocumentBackendError(error)) {
    return error;
  }
  const { message, trpcCode, apiCode, ...fields } =
    extractTrpcLiveErrorMeta(error);
  const options = { ...fields, cause: error };
  const { conflictCode } = fields;
  if (trpcCode === "CONFLICT" || (!trpcCode && conflictCode)) {
    return new DocumentConflictError(
      conflictCode ?? "revision_conflict",
      message,
      options
    );
  }
  if (apiCode === ApiErrorCode.CLIENT_TOO_OLD) {
    return new DocumentUnsupportedError(message, options);
  }
  if (apiCode === ApiErrorCode.SERVICE_UNAVAILABLE) {
    return new DocumentUnavailableError(message, options);
  }
  switch (trpcCode) {
    case "BAD_REQUEST":
      return new DocumentValidationError(message, options);
    case "FORBIDDEN":
    case "UNAUTHORIZED":
      return new DocumentForbiddenError(message, options);
    case "NOT_FOUND":
      return new DocumentNotFoundError(message, options);
    case "PAYLOAD_TOO_LARGE":
      return new DocumentPayloadTooLargeError(message, options);
    case "NOT_IMPLEMENTED":
      return new DocumentUnsupportedError(message, options);
    case "SERVICE_UNAVAILABLE":
    case "TIMEOUT":
    case "INTERNAL_SERVER_ERROR":
      return new DocumentUnavailableError(message, options);
    default:
      if (
        error instanceof TRPCClientError &&
        error.cause?.name === "AbortError"
      ) {
        return error.cause;
      }
      if (
        (!trpcCode && error instanceof TRPCClientError) ||
        error instanceof TypeError ||
        !(error instanceof Error)
      ) {
        return new DocumentUnavailableError(message, options);
      }
      return error;
  }
}
