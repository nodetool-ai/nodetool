/**
 * Storyboards router — tRPC.
 *
 * Procedures:
 *   list    (query)    — StoryboardListItem[]
 *   get     (query)    — StoryboardResponse
 *   create  (mutation) — StoryboardResponse
 *   update  (mutation) — StoryboardResponse (CAS via baseUpdatedAt)
 *   delete  (mutation) — { ok: true }
 *   examples       (query)    — ExampleStoryboardSummary[] (shipped boards)
 *   installExample (mutation) — StoryboardResponse
 *   stylePresets   (mutation) — StylePresetEntity[] (seeds, then lists)
 */

import { z } from "zod";
import {
  createStoryboardInput,
  exampleStoryboardSummary,
  installExampleStoryboardInput,
  patchStoryboardInput,
  storyboardListItem,
  storyboardResponse
} from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import { storyboardRecastFilter } from "@nodetool-ai/protocol/api-schemas/host.js";
import { GAME_STYLE_PRESETS, STYLE_PRESETS } from "@nodetool-ai/protocol";
import {
  installExampleStoryboard,
  listExampleStoryboards
} from "../../lib/example-storyboards.js";
import { seedStylePresets } from "../../lib/style-presets.js";
import * as sync from "@nodetool-ai/protocol/api-schemas/sync.js";
import { createDocument, removeDocument } from "@nodetool-ai/document-services/lifecycle";
import { saveDocument } from "@nodetool-ai/document-services/save";
import {
  getStoryboard,
  listStoryboards
} from "@nodetool-ai/document-services/reads/storyboards";
import { documentSaveHost } from "../../lib/document-save-host.js";
import { ApiErrorCode } from "../../error-codes.js";
import { router } from "../index.js";
import { protectedProcedure } from "../middleware.js";
import { throwApiError, withDocumentRefusal } from "../error-formatter.js";

const listInput = z.object({
  projectId: z.string().optional(),
  recastOf: storyboardRecastFilter.optional()
});

const idInput = z.object({ id: z.string() });

const updateInput = patchStoryboardInput.and(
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
const updateOutput = storyboardResponse.extend({
  replayed: z.literal(true).optional()
});

const okOutput = z.object({ ok: z.literal(true) });

/** One seeded preset, as the style step needs it: an id to apply, art to show. */
const stylePresetEntity = z.object({
  /** The library entity id `setStylePreset` writes onto the board. */
  entityId: z.string(),
  presetId: z.string(),
  name: z.string(),
  descriptor: z.string(),
  /** `package://` path of the tile art. */
  thumbnail: z.string()
});

export const storyboardsRouter = router({
  list: protectedProcedure
    .input(listInput)
    .output(z.array(storyboardListItem))
    .query(async ({ ctx, input }) => {
      return listStoryboards(ctx.userId, input);
    }),

  get: protectedProcedure
    .input(idInput)
    .output(storyboardResponse)
    .query(async ({ ctx, input }) => {
      const board = await getStoryboard(ctx.userId, input.id);
      if (!board) throwApiError(ApiErrorCode.NOT_FOUND, "Storyboard not found");
      return board;
    }),

  create: protectedProcedure
    .input(createStoryboardInput)
    .output(storyboardResponse)
    .mutation(async ({ ctx, input }) => {
      const board = await withDocumentRefusal(() =>
        createDocument({ kind: "storyboard", userId: ctx.userId, body: input })
      );
      return storyboardResponse.parse(board.toResponse());
    }),

  update: protectedProcedure
    .input(updateInput)
    .output(updateOutput)
    .mutation(async ({ ctx, input }) => {
      const saved = await withDocumentRefusal(() =>
        saveDocument({
          kind: "storyboard",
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
        ...storyboardResponse.parse(saved.row.toResponse()),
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
        removeDocument({ kind: "storyboard", id: input.id, userId: ctx.userId })
      );
      return { ok: true as const };
    }),

  // ── shipped examples ──────────────────────────────────────────────────────
  // Files on disk, not rows: the listing reads them without a user, and an
  // install writes one board carrying the bundle's document verbatim.

  examples: protectedProcedure
    .output(z.array(exampleStoryboardSummary))
    .query(({ ctx }) => listExampleStoryboards(ctx.apiOptions)),

  installExample: protectedProcedure
    .input(installExampleStoryboardInput)
    .output(storyboardResponse)
    .mutation(async ({ ctx, input }) => {
      const board = await installExampleStoryboard(
        ctx.userId,
        ctx.apiOptions,
        input
      );
      return storyboardResponse.parse(board);
    }),

  // ── shipped style presets ─────────────────────────────────────────────────
  // Rows, not files: the style step applies one by entity id, so the row has to
  // exist before a board can reference it. A mutation because it writes on
  // first call; idempotent, so the step can call it every time it opens.
  // `set: "game"` seeds the game look step's presets instead.

  stylePresets: protectedProcedure
    .input(
      z.object({ set: z.enum(["storyboard", "game"]).optional() }).optional()
    )
    .output(z.array(stylePresetEntity))
    .mutation(async ({ ctx, input }) => {
      const presets =
        input?.set === "game" ? GAME_STYLE_PRESETS : STYLE_PRESETS;
      const assets = await seedStylePresets(ctx.userId, presets);
      return presets.map((preset, index) => ({
        entityId: assets[index].id,
        presetId: preset.id,
        name: preset.name,
        descriptor: preset.descriptor,
        thumbnail: preset.thumbnail
      }));
    })
});
