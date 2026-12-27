/**
 * Unified `documents.live.*` tRPC router (D2 §1, D4 §3, D7 Phase 2).
 *
 * Exposes the nine live-document procedures over `getServerDocumentBackend(ctx.userId)`,
 * validating inputs with the canonical Zod schemas from `@nodetool-ai/protocol`,
 * normalizing the `"sketch"` alias to `"image_document"`, and preserving
 * structured conflict/validation metadata (`conflictCode`, `currentRevision`,
 * `currentUpdatedAt`, `failedIndex`, `details`) on errors.
 */
import { z } from "zod";
import {
  applyDocumentBatchRequestSchema,
  applyDocumentOpRequestSchema,
  commitDocumentPatchRequestSchema,
  documentCheckpointOutcomeSchema,
  documentCheckpointRequestSchema,
  documentDeltasSinceResultSchema,
  documentMutationOutcomeSchema,
  documentProjectScopeSchema,
  documentSnapshotResultSchema,
  documentUiHintRequestSchema,
  documentUndoRequestSchema,
  liveDocumentKindInputSchema,
  normalizeLiveDocumentKind
} from "@nodetool-ai/protocol";
import {
  getServerDocumentBackend,
  rethrowDocumentBackendTrpcError
} from "../../lib/document-backend.js";
import {
  applyLiveDocumentBatch,
  applyLiveDocumentOp,
  getLiveDocumentSnapshot
} from "../../lib/model3d-live-sync.js";
import { router } from "../index.js";
import { protectedProcedure } from "../middleware.js";

const base64BytesSchema = z
  .string()
  .regex(/^[A-Za-z0-9+/]*={0,2}$/, "Expected valid base64 bytes");

export function decodeBase64Bytes(encoded: string): Uint8Array {
  return new Uint8Array(Buffer.from(encoded, "base64"));
}

export const liveGetSnapshotInputSchema = z.object({
  kind: liveDocumentKindInputSchema,
  id: z.string().min(1),
  scope: documentProjectScopeSchema.optional()
});

export const liveGetDeltasSinceInputSchema = z.object({
  kind: liveDocumentKindInputSchema,
  id: z.string().min(1),
  fromRevision: z.number().int().nonnegative(),
  scope: documentProjectScopeSchema.optional()
});

export const liveApplyOpInputSchema = applyDocumentOpRequestSchema
  .omit({ userId: true, kind: true })
  .extend({ kind: liveDocumentKindInputSchema });

export const liveApplyBatchInputSchema = applyDocumentBatchRequestSchema
  .omit({ userId: true, kind: true })
  .extend({ kind: liveDocumentKindInputSchema });

export const liveCommitPatchInputSchema = commitDocumentPatchRequestSchema
  .omit({ userId: true, kind: true })
  .extend({
    kind: liveDocumentKindInputSchema,
    fileBytesBase64: base64BytesSchema.optional()
  });

export const liveUndoInputSchema = documentUndoRequestSchema
  .omit({ userId: true, kind: true })
  .extend({ kind: liveDocumentKindInputSchema });

export const liveCheckpointInputSchema = documentCheckpointRequestSchema
  .omit({ userId: true, kind: true })
  .extend({
    kind: liveDocumentKindInputSchema,
    materializedFileBytesBase64: base64BytesSchema.optional()
  });

export const liveUiHintInputSchema = documentUiHintRequestSchema
  .omit({ userId: true, kind: true })
  .extend({ kind: liveDocumentKindInputSchema });

const liveUiHintOutputSchema = z.object({ ok: z.literal(true) });

export const documentsLiveRouter = router({
  getSnapshot: protectedProcedure
    .input(liveGetSnapshotInputSchema)
    .output(documentSnapshotResultSchema)
    .query(async ({ ctx, input }) => {
      try {
        const backend = getServerDocumentBackend(ctx.userId);
        return await getLiveDocumentSnapshot(backend, {
          userId: ctx.userId,
          kind: normalizeLiveDocumentKind(input.kind),
          id: input.id,
          ...(input.scope !== undefined && { scope: input.scope })
        });
      } catch (error) {
        rethrowDocumentBackendTrpcError(error);
      }
    }),

  getDeltasSince: protectedProcedure
    .input(liveGetDeltasSinceInputSchema)
    .output(documentDeltasSinceResultSchema)
    .query(async ({ ctx, input }) => {
      try {
        const backend = getServerDocumentBackend(ctx.userId);
        const result = await backend.getDeltasSince({
          userId: ctx.userId,
          kind: normalizeLiveDocumentKind(input.kind),
          id: input.id,
          fromRevision: input.fromRevision,
          ...(input.scope !== undefined && { scope: input.scope })
        });
        return { ...result, deltas: [...result.deltas] };
      } catch (error) {
        rethrowDocumentBackendTrpcError(error);
      }
    }),

  applyOp: protectedProcedure
    .input(liveApplyOpInputSchema)
    .output(documentMutationOutcomeSchema)
    .mutation(async ({ ctx, input }) => {
      try {
        const backend = getServerDocumentBackend(ctx.userId);
        return await applyLiveDocumentOp(backend, {
          ...input,
          userId: ctx.userId,
          kind: normalizeLiveDocumentKind(input.kind)
        });
      } catch (error) {
        rethrowDocumentBackendTrpcError(error);
      }
    }),

  applyBatch: protectedProcedure
    .input(liveApplyBatchInputSchema)
    .output(documentMutationOutcomeSchema)
    .mutation(async ({ ctx, input }) => {
      try {
        const backend = getServerDocumentBackend(ctx.userId);
        return await applyLiveDocumentBatch(backend, {
          ...input,
          userId: ctx.userId,
          kind: normalizeLiveDocumentKind(input.kind)
        });
      } catch (error) {
        rethrowDocumentBackendTrpcError(error);
      }
    }),

  commitPatch: protectedProcedure
    .input(liveCommitPatchInputSchema)
    .output(documentMutationOutcomeSchema)
    .mutation(async ({ ctx, input }) => {
      try {
        const { fileBytesBase64, fileBytes, ...rest } = input;
        const resolvedBytes =
          fileBytes ??
          (fileBytesBase64 !== undefined
            ? decodeBase64Bytes(fileBytesBase64)
            : undefined);
        const backend = getServerDocumentBackend(ctx.userId);
        return await backend.commitPatch({
          ...rest,
          userId: ctx.userId,
          kind: normalizeLiveDocumentKind(input.kind),
          ...(resolvedBytes !== undefined && { fileBytes: resolvedBytes })
        });
      } catch (error) {
        rethrowDocumentBackendTrpcError(error);
      }
    }),

  undo: protectedProcedure
    .input(liveUndoInputSchema)
    .output(documentMutationOutcomeSchema)
    .mutation(async ({ ctx, input }) => {
      try {
        const backend = getServerDocumentBackend(ctx.userId);
        return await backend.undo({
          ...input,
          userId: ctx.userId,
          kind: normalizeLiveDocumentKind(input.kind)
        });
      } catch (error) {
        rethrowDocumentBackendTrpcError(error);
      }
    }),

  redo: protectedProcedure
    .input(liveUndoInputSchema)
    .output(documentMutationOutcomeSchema)
    .mutation(async ({ ctx, input }) => {
      try {
        const backend = getServerDocumentBackend(ctx.userId);
        return await backend.redo({
          ...input,
          userId: ctx.userId,
          kind: normalizeLiveDocumentKind(input.kind)
        });
      } catch (error) {
        rethrowDocumentBackendTrpcError(error);
      }
    }),

  checkpoint: protectedProcedure
    .input(liveCheckpointInputSchema)
    .output(documentCheckpointOutcomeSchema)
    .mutation(async ({ ctx, input }) => {
      try {
        const { materializedFileBytesBase64, materializedFileBytes, ...rest } =
          input;
        const resolvedBytes =
          materializedFileBytes ??
          (materializedFileBytesBase64 !== undefined
            ? decodeBase64Bytes(materializedFileBytesBase64)
            : undefined);
        const backend = getServerDocumentBackend(ctx.userId);
        return await backend.checkpoint({
          ...rest,
          userId: ctx.userId,
          kind: normalizeLiveDocumentKind(input.kind),
          ...(resolvedBytes !== undefined && {
            materializedFileBytes: resolvedBytes
          })
        });
      } catch (error) {
        rethrowDocumentBackendTrpcError(error);
      }
    }),

  uiHint: protectedProcedure
    .input(liveUiHintInputSchema)
    .output(liveUiHintOutputSchema)
    .mutation(async ({ ctx, input }) => {
      try {
        const backend = getServerDocumentBackend(ctx.userId);
        await backend.emitUiHint({
          ...input,
          userId: ctx.userId,
          kind: normalizeLiveDocumentKind(input.kind)
        });
        return { ok: true as const };
      } catch (error) {
        rethrowDocumentBackendTrpcError(error);
      }
    })
});
