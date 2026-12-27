/**
 * Storyboards router — tRPC.
 *
 * Procedures:
 *   list    (query)    — StoryboardListItem[]
 *   get     (query)    — StoryboardResponse
 *   create  (mutation) — StoryboardResponse
 *   update  (mutation) — StoryboardResponse (CAS via baseUpdatedAt)
 *   delete  (mutation) — { ok: true }
 *   composeClip    (mutation) — the base clip with the kept range edits
 *   fitClipEdit    (mutation) — a model's answer cut to its edit range
 *   examples       (query)    — ExampleStoryboardSummary[] (shipped boards)
 *   installExample (mutation) — StoryboardResponse
 *   stylePresets   (mutation) — StylePresetEntity[] (seeds, then lists)
 */

import { z } from "zod";
import {
  clipMediaOutput,
  composeClipInput,
  fitClipEditInput,
  createStoryboardInput,
  exampleStoryboardSummary,
  installExampleStoryboardInput
} from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import {
  storyboardResponse,
  storyboardListOutput,
  storyboardUpdateInput,
  storyboardUpdateOutput
} from "@nodetool-ai/protocol/schema-checks/storyboards.js";
import { storyboardRecastFilter } from "@nodetool-ai/protocol/api-schemas/host.js";
import { GAME_STYLE_PRESETS, STYLE_PRESETS } from "@nodetool-ai/protocol";
import {
  installExampleStoryboard,
  listExampleStoryboards
} from "../../lib/example-storyboards.js";
import { seedStylePresets } from "../../lib/style-presets.js";
import {
  composeBoardClip,
  fitBoardClipEdit
} from "../../lib/clip-edit-media.js";
import { createDocument, removeDocument } from "@nodetool-ai/document-services/lifecycle";
import {
  getStoryboard,
  listStoryboards
} from "@nodetool-ai/document-services/reads/storyboards";
import { saveDocumentOf } from "../../lib/document-save-host.js";
import { ApiErrorCode } from "../../error-codes.js";
import { router } from "../index.js";
import { protectedProcedure } from "../middleware.js";
import { throwApiError, withDocumentRefusal } from "../error-formatter.js";

const listInput = z.object({
  projectId: z.string().optional(),
  recastOf: storyboardRecastFilter.optional()
});

const idInput = z.object({ id: z.string() });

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
    .output(storyboardListOutput)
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
    .input(storyboardUpdateInput)
    .output(storyboardUpdateOutput)
    .mutation(({ ctx, input }) =>
      withDocumentRefusal(() =>
        saveDocumentOf({ kind: "storyboard", ...input }, { userId: ctx.userId })
      )
    ),

  delete: protectedProcedure
    .input(idInput)
    .output(okOutput)
    .mutation(async ({ ctx, input }) => {
      await withDocumentRefusal(() =>
        removeDocument({ kind: "storyboard", id: input.id, userId: ctx.userId })
      );
      return { ok: true as const };
    }),

  // ── range edits ───────────────────────────────────────────────────────────
  // Media work only: the edit list itself is saved with the board document.

  composeClip: protectedProcedure
    .input(composeClipInput)
    .output(clipMediaOutput)
    .mutation(({ ctx, input, signal }) =>
      composeBoardClip(ctx.userId, input, signal)
    ),

  fitClipEdit: protectedProcedure
    .input(fitClipEditInput)
    .output(clipMediaOutput)
    .mutation(({ ctx, input, signal }) =>
      fitBoardClipEdit(ctx.userId, input, signal)
    ),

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
