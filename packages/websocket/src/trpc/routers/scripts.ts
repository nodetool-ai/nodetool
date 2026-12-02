/**
 * Scripts router — tRPC.
 *
 * A script is a first-class resource whose text owns its derived audio takes.
 * Mirrors the storyboards router shape.
 *
 * Procedures:
 *   list    (query)    — ScriptListItem[]
 *   get     (query)    — ScriptResponse
 *   create  (mutation) — ScriptResponse
 *   update  (mutation) — ScriptResponse (CAS via baseUpdatedAt)
 *   delete  (mutation) — { ok: true }
 */

import { z } from "zod";
import { Script, countScriptLines } from "@nodetool-ai/models";
import {
  createScriptInput,
  patchScriptInput,
  scriptListItem,
  scriptResponse
} from "@nodetool-ai/protocol/api-schemas/scripts.js";
import * as sync from "@nodetool-ai/protocol/api-schemas/sync.js";
import { createDocument, removeDocument } from "@nodetool-ai/document-services/lifecycle";
import { saveDocument } from "@nodetool-ai/document-services/save";
import { documentSaveHost } from "../../lib/document-save-host.js";
import { ApiErrorCode } from "../../error-codes.js";
import { router } from "../index.js";
import { protectedProcedure } from "../middleware.js";
import { throwApiError, withDocumentRefusal } from "../error-formatter.js";
import {
  hasDocumentRole,
  type DocumentRole
} from "../../lib/document-access.js";

const listInput = z.object({
  projectId: z.string().optional(),
  /** Only the scripts linked to this timeline sequence. */
  timelineId: z.string().optional()
});

const idInput = z.object({ id: z.string() });

const updateInput = patchScriptInput.and(
  z.object({
    id: z.string(),
    baseUpdatedAt: z.string().optional(),
    /** See `editingInstanceId` in the protocol's sync.ts. */
    editingInstance: sync.editingInstanceId.optional(),
    /** See `documentMutationId` in the protocol's sync.ts. */
    mutationId: sync.documentMutationId.optional()
  })
);

/** The stored row, and whether the save was committed before. */
const updateOutput = scriptResponse.extend({
  replayed: z.literal(true).optional()
});

const okOutput = z.object({ ok: z.literal(true) });

function toListItem(script: Script) {
  return {
    id: script.id,
    projectId: script.project_id,
    name: script.name,
    lineCount: countScriptLines(script.toDocument()),
    updatedAt: script.updated_at
  };
}

/**
 * Load a script the caller holds at least `minimum` on: reads take "viewer",
 * saves "editor", and delete stays with the owner. See lib/document-access.ts.
 */
async function loadOwned(
  ctxUserId: string | null,
  id: string,
  minimum: DocumentRole = "owner"
): Promise<Script> {
  if (!ctxUserId) throwApiError(ApiErrorCode.UNAUTHORIZED, "Unauthorized");
  const script = await Script.findById(id);
  if (
    !script ||
    !(await hasDocumentRole("script", script, ctxUserId, minimum))
  ) {
    throwApiError(ApiErrorCode.NOT_FOUND, "Script not found");
  }
  return script;
}

export const scriptsRouter = router({
  list: protectedProcedure
    .input(listInput)
    .output(z.array(scriptListItem))
    .query(async ({ ctx, input }) => {
      const items = input.projectId
        ? await Script.listByProject(input.projectId, ctx.userId)
        : await Script.listByUser(ctx.userId);
      return items
        .filter(
          (script) =>
            input.timelineId === undefined ||
            script.timeline_id === input.timelineId
        )
        .map(toListItem);
    }),

  get: protectedProcedure
    .input(idInput)
    .output(scriptResponse)
    .query(async ({ ctx, input }) => {
      const script = await loadOwned(ctx.userId, input.id, "viewer");
      return scriptResponse.parse(script.toResponse());
    }),

  create: protectedProcedure
    .input(createScriptInput)
    .output(scriptResponse)
    .mutation(async ({ ctx, input }) => {
      const script = await withDocumentRefusal(() =>
        createDocument({ kind: "script", userId: ctx.userId, body: input })
      );
      return scriptResponse.parse(script.toResponse());
    }),

  update: protectedProcedure
    .input(updateInput)
    .output(updateOutput)
    .mutation(async ({ ctx, input }) => {
      const saved = await withDocumentRefusal(() =>
        saveDocument({
          kind: "script",
          id: input.id,
          userId: ctx.userId,
          body: input,
          baseUpdatedAt: input.baseUpdatedAt,
          mutationId: input.mutationId,
          editingInstance: input.editingInstance,
          host: documentSaveHost
        })
      );
      return {
        ...scriptResponse.parse(saved.row.toResponse()),
        ...(saved.replayed && {
          updatedAt: saved.revision.updatedAt,
          replayed: saved.replayed
        })
      };
    }),

  delete: protectedProcedure
    .input(idInput)
    .output(okOutput)
    .mutation(async ({ ctx, input }) => {
      await withDocumentRefusal(() =>
        removeDocument({ kind: "script", id: input.id, userId: ctx.userId })
      );
      return { ok: true as const };
    })
});
