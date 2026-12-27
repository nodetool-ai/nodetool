/**
 * Shared REST handler for `/api/documents/live/:kind/:id/{snapshot,deltas,op,batch,patch,undo,redo,checkpoint,ui-hint}`.
 *
 * Mounted by both Fastify (`routes/documents.ts` via `bridge`) and the
 * standalone Node HTTP handler (`http-api.ts`) so Web clients and native
 * `nodetool_documents_server` (`ServerSession`) share the exact same live-document
 * contract, Zod validation, and structured error envelope as `documents.live.*`.
 */
import { z } from "zod";
import {
  documentProjectScopeSchema,
  liveDocumentKindInputSchema,
  normalizeLiveDocumentKind
} from "@nodetool-ai/protocol";
import { ApiErrorCode, apiError } from "../error-codes.js";
import {
  documentBackendErrorToHttpResponse,
  getServerDocumentBackend
} from "./document-backend.js";
import {
  applyLiveDocumentBatch,
  applyLiveDocumentOp,
  getLiveDocumentSnapshot
} from "./model3d-live-sync.js";
import { getUserId } from "./http-user-id.js";
import { isJsonContentType } from "./json-body.js";
import {
  decodeBase64Bytes,
  liveApplyBatchInputSchema,
  liveApplyOpInputSchema,
  liveCheckpointInputSchema,
  liveCommitPatchInputSchema,
  liveUiHintInputSchema,
  liveUndoInputSchema
} from "../trpc/routers/documents-live.js";

export type DocumentsLiveAction =
  | "snapshot"
  | "deltas"
  | "op"
  | "batch"
  | "patch"
  | "undo"
  | "redo"
  | "checkpoint"
  | "ui-hint";

const restApplyOpBodySchema = liveApplyOpInputSchema.omit({
  kind: true,
  id: true
});
const restApplyBatchBodySchema = liveApplyBatchInputSchema.omit({
  kind: true,
  id: true
});
const restCommitPatchBodySchema = liveCommitPatchInputSchema.omit({
  kind: true,
  id: true
});
const restUndoBodySchema = liveUndoInputSchema.omit({
  kind: true,
  id: true
});
const restCheckpointBodySchema = liveCheckpointInputSchema.omit({
  kind: true,
  id: true
});
const restUiHintBodySchema = liveUiHintInputSchema.omit({
  kind: true,
  id: true
});

const DOCUMENTS_LIVE_ACTIONS = new Set<string>([
  "snapshot",
  "deltas",
  "op",
  "batch",
  "patch",
  "undo",
  "redo",
  "checkpoint",
  "ui-hint"
]);

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" }
  });
}

function restError(status: number, code: ApiErrorCode, detail: string): Response {
  return jsonResponse(apiError(code, detail), status);
}

async function readJsonObject(
  request: Request
): Promise<Record<string, unknown> | null> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!isJsonContentType(contentType)) {
    return null;
  }
  try {
    const raw: unknown = await request.json();
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return null;
    }
    return raw as Record<string, unknown>;
  } catch {
    return null;
  }
}

function parseScopeQuery(
  url: URL
): { ok: true; scope?: z.output<typeof documentProjectScopeSchema> } | { ok: false } {
  const raw = url.searchParams.get("scope");
  if (raw === null) {
    return { ok: true };
  }
  try {
    const parsed = documentProjectScopeSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      return { ok: false };
    }
    return { ok: true, scope: parsed.data };
  } catch {
    return { ok: false };
  }
}

function validationError(error: z.ZodError): Response {
  const detail = error.issues
    .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
    .join("; ");
  return restError(400, ApiErrorCode.INVALID_INPUT, detail || "Invalid request body");
}

export function isDocumentsLiveAction(
  value: string
): value is DocumentsLiveAction {
  return DOCUMENTS_LIVE_ACTIONS.has(value);
}

export async function handleDocumentsLiveRequest(
  request: Request,
  rawKind: string,
  id: string,
  action: DocumentsLiveAction,
  options: { userIdHeader?: string } = {}
): Promise<Response> {
  const parsedKind = liveDocumentKindInputSchema.safeParse(rawKind);
  if (!parsedKind.success) {
    return restError(
      400,
      ApiErrorCode.INVALID_INPUT,
      `Unknown live document kind: ${rawKind}`
    );
  }
  if (!id) {
    return restError(400, ApiErrorCode.INVALID_INPUT, "Document id is required");
  }
  const kind = normalizeLiveDocumentKind(parsedKind.data);
  const userId = getUserId(request, options.userIdHeader ?? "x-user-id");
  const backend = getServerDocumentBackend(userId);
  const url = new URL(request.url);

  try {
    if (action === "snapshot") {
      if (request.method !== "GET") {
        return restError(405, ApiErrorCode.INVALID_INPUT, "Method not allowed");
      }
      const scope = parseScopeQuery(url);
      if (!scope.ok) {
        return restError(400, ApiErrorCode.INVALID_INPUT, "Invalid scope query parameter");
      }
      const result = await getLiveDocumentSnapshot(backend, {
        userId,
        kind,
        id,
        ...(scope.scope !== undefined && { scope: scope.scope })
      });
      return jsonResponse(result);
    }

    if (action === "deltas") {
      if (request.method !== "GET") {
        return restError(405, ApiErrorCode.INVALID_INPUT, "Method not allowed");
      }
      const rawFrom = url.searchParams.get("fromRevision");
      const fromRevision = rawFrom === null ? Number.NaN : Number(rawFrom);
      if (!Number.isInteger(fromRevision) || fromRevision < 0) {
        return restError(
          400,
          ApiErrorCode.INVALID_INPUT,
          "fromRevision query parameter must be a non-negative integer"
        );
      }
      const scope = parseScopeQuery(url);
      if (!scope.ok) {
        return restError(400, ApiErrorCode.INVALID_INPUT, "Invalid scope query parameter");
      }
      const result = await backend.getDeltasSince({
        userId,
        kind,
        id,
        fromRevision,
        ...(scope.scope !== undefined && { scope: scope.scope })
      });
      return jsonResponse(result);
    }

    if (request.method !== "POST") {
      return restError(405, ApiErrorCode.INVALID_INPUT, "Method not allowed");
    }
    const body = await readJsonObject(request);
    if (!body) {
      return restError(400, ApiErrorCode.INVALID_INPUT, "Expected a JSON object body");
    }

    switch (action) {
      case "op": {
        const parsed = restApplyOpBodySchema.safeParse(body);
        if (!parsed.success) return validationError(parsed.error);
        return jsonResponse(
          await applyLiveDocumentOp(backend, { ...parsed.data, userId, kind, id })
        );
      }
      case "batch": {
        const parsed = restApplyBatchBodySchema.safeParse(body);
        if (!parsed.success) return validationError(parsed.error);
        return jsonResponse(
          await applyLiveDocumentBatch(backend, { ...parsed.data, userId, kind, id })
        );
      }
      case "patch": {
        const parsed = restCommitPatchBodySchema.safeParse(body);
        if (!parsed.success) return validationError(parsed.error);
        const { fileBytesBase64, fileBytes, ...rest } = parsed.data;
        const resolvedBytes =
          fileBytes ??
          (fileBytesBase64 !== undefined
            ? decodeBase64Bytes(fileBytesBase64)
            : undefined);
        return jsonResponse(
          await backend.commitPatch({
            ...rest,
            userId,
            kind,
            id,
            ...(resolvedBytes !== undefined && { fileBytes: resolvedBytes })
          })
        );
      }
      case "undo": {
        const parsed = restUndoBodySchema.safeParse(body);
        if (!parsed.success) return validationError(parsed.error);
        return jsonResponse(
          await backend.undo({ ...parsed.data, userId, kind, id })
        );
      }
      case "redo": {
        const parsed = restUndoBodySchema.safeParse(body);
        if (!parsed.success) return validationError(parsed.error);
        return jsonResponse(
          await backend.redo({ ...parsed.data, userId, kind, id })
        );
      }
      case "checkpoint": {
        const parsed = restCheckpointBodySchema.safeParse(body);
        if (!parsed.success) return validationError(parsed.error);
        const { materializedFileBytesBase64, materializedFileBytes, ...rest } =
          parsed.data;
        const resolvedBytes =
          materializedFileBytes ??
          (materializedFileBytesBase64 !== undefined
            ? decodeBase64Bytes(materializedFileBytesBase64)
            : undefined);
        return jsonResponse(
          await backend.checkpoint({
            ...rest,
            userId,
            kind,
            id,
            ...(resolvedBytes !== undefined && {
              materializedFileBytes: resolvedBytes
            })
          })
        );
      }
      case "ui-hint": {
        const parsed = restUiHintBodySchema.safeParse(body);
        if (!parsed.success) return validationError(parsed.error);
        await backend.emitUiHint({ ...parsed.data, userId, kind, id });
        return jsonResponse({ ok: true });
      }
    }
  } catch (error) {
    const mapped = documentBackendErrorToHttpResponse(error);
    if (mapped) {
      return mapped;
    }
    throw error;
  }
}
