/**
 * Canonical `script` live document operation schemas, discriminated union,
 * and `ScriptDocumentDelta` for `documents.live.v1` and `nodetool_script_core`
 * (D3 §2, D7 Phase 3).
 *
 * Covers every authoring operation from `native/script/src/ScriptAuthoring.cpp`,
 * `native/timeline/src/documentservice/Script.h`, `StoryDrafts::patchSpeaker`,
 * and `web/src/stores/script/ScriptStore.ts`.
 */
import { z } from "zod";
import {
  scriptDocument,
  scriptLine,
  scriptPace,
  scriptSetupStage,
  scriptWriterModel,
  take,
  voiceBinding
} from "../api-schemas/scripts.js";
import { creativeContext } from "../production-authoring.js";

// ── Shared Value Schemas ────────────────────────────────────────────────────

export const scriptLinePlacementSchema = z.enum(["above", "below"]);
export type ScriptLinePlacement = z.infer<typeof scriptLinePlacementSchema>;

export const scriptStepDeltaSchema = z.union([z.literal(-1), z.literal(1)]);
export type ScriptStepDelta = z.infer<typeof scriptStepDeltaSchema>;

export const scriptSpeakerPatchSchema = z.object({
  name: z.string().optional(),
  color: z.string().nullable().optional(),
  voice: voiceBinding.nullable().optional(),
  entityId: z.string().nullable().optional()
});
export type ScriptSpeakerPatch = z.infer<typeof scriptSpeakerPatchSchema>;

export const scriptLinePatchSchema = z.object({
  speakerId: z.string().nullable().optional(),
  text: z.string().optional(),
  direction: z.string().nullable().optional(),
  pauseAfterMs: z.number().finite().nonnegative().nullable().optional(),
  targetDurationMs: z.number().finite().nonnegative().nullable().optional(),
  voiceOverride: voiceBinding.nullable().optional(),
  currentTakeId: z.string().nullable().optional()
});
export type ScriptLinePatch = z.infer<typeof scriptLinePatchSchema>;

export const scriptSectionPatchSchema = z.looseObject({
  title: z.string().nullable().optional()
});
export type ScriptSectionPatch = z.infer<typeof scriptSectionPatchSchema>;

export const scriptSetupPatchSchema = z.looseObject({
  stage: scriptSetupStage.optional(),
  brief: z.string().optional(),
  format: z.string().nullable().optional(),
  length_seconds: z.number().finite().positive().nullable().optional(),
  pace: scriptPace.nullable().optional(),
  language: z.string().nullable().optional(),
  writer_model: scriptWriterModel.nullable().optional(),
  creative_context: creativeContext.nullable().optional()
});
export type ScriptSetupPatch = z.infer<typeof scriptSetupPatchSchema>;

export const scriptWrittenSpeakerSchema = z.object({
  id: z.string().min(1),
  name: z.string()
});
export type ScriptWrittenSpeaker = z.infer<typeof scriptWrittenSpeakerSchema>;

export const scriptWrittenLineSchema = z.object({
  id: z.string().min(1),
  speakerId: z.string().nullable(),
  text: z.string(),
  direction: z.string().optional(),
  targetDurationMs: z.number().finite().nonnegative().optional()
});
export type ScriptWrittenLine = z.infer<typeof scriptWrittenLineSchema>;

export const scriptWrittenSectionSchema = z.object({
  id: z.string().min(1),
  title: z.string().optional(),
  lines: z.array(scriptWrittenLineSchema)
});
export type ScriptWrittenSection = z.infer<typeof scriptWrittenSectionSchema>;

// ── Line Ops (11) ───────────────────────────────────────────────────────────

export const scriptAddLineOpSchema = z.object({
  op: z.literal("addScriptLine"),
  lineId: z.string().min(1).optional(),
  sectionId: z.string().min(1).optional(),
  newSectionId: z.string().min(1).optional()
});
export type ScriptAddLineOp = z.infer<typeof scriptAddLineOpSchema>;

export const scriptPatchLineTextOpSchema = z.object({
  op: z.literal("patchScriptLineText"),
  lineId: z.string().min(1),
  text: z.string()
});
export type ScriptPatchLineTextOp = z.infer<typeof scriptPatchLineTextOpSchema>;

export const scriptPatchLineOpSchema = z.object({
  op: z.literal("patchScriptLine"),
  lineId: z.string().min(1),
  patch: scriptLinePatchSchema
});
export type ScriptPatchLineOp = z.infer<typeof scriptPatchLineOpSchema>;

export const scriptRemoveEmptyLineOpSchema = z.object({
  op: z.literal("removeEmptyScriptLine"),
  lineId: z.string().min(1)
});
export type ScriptRemoveEmptyLineOp = z.infer<
  typeof scriptRemoveEmptyLineOpSchema
>;

export const scriptRemoveLineOpSchema = z.object({
  op: z.literal("removeScriptLine"),
  lineId: z.string().min(1)
});
export type ScriptRemoveLineOp = z.infer<typeof scriptRemoveLineOpSchema>;

export const scriptInsertLineOpSchema = z
  .object({
    op: z.literal("insertScriptLine"),
    sectionId: z.string().min(1).optional(),
    index: z.number().int().nonnegative().optional(),
    anchorLineId: z.string().min(1).optional(),
    placement: scriptLinePlacementSchema.optional(),
    lineId: z.string().min(1).optional(),
    speakerId: z.string().min(1).nullable().optional()
  })
  .superRefine((value, ctx) => {
    const hasAnchor = value.anchorLineId !== undefined;
    const hasPlacement = value.placement !== undefined;
    const hasSection = value.sectionId !== undefined;
    const hasIndex = value.index !== undefined;

    if (hasAnchor) {
      if (!hasPlacement || hasSection || hasIndex) {
        ctx.addIssue({
          code: "custom",
          message:
            "insertScriptLine with anchorLineId requires placement and forbids sectionId/index"
        });
      }
      return;
    }

    if (!hasSection || !hasIndex || hasPlacement) {
      ctx.addIssue({
        code: "custom",
        message:
          "insertScriptLine requires either (anchorLineId + placement) or (sectionId + index)"
      });
    }
  });
export type ScriptInsertLineOp = z.infer<typeof scriptInsertLineOpSchema>;

export const scriptDuplicateLineOpSchema = z.object({
  op: z.literal("duplicateScriptLine"),
  lineId: z.string().min(1),
  newLineId: z.string().min(1).optional()
});
export type ScriptDuplicateLineOp = z.infer<typeof scriptDuplicateLineOpSchema>;

export const scriptSplitLineOpSchema = z.object({
  op: z.literal("splitScriptLine"),
  lineId: z.string().min(1),
  before: z.string(),
  after: z.string(),
  newLineId: z.string().min(1).optional()
});
export type ScriptSplitLineOp = z.infer<typeof scriptSplitLineOpSchema>;

export const scriptMoveLineOpSchema = z.object({
  op: z.literal("moveScriptLine"),
  lineId: z.string().min(1),
  targetSectionId: z.string().min(1),
  beforeLineId: z.string().min(1).nullable()
});
export type ScriptMoveLineOp = z.infer<typeof scriptMoveLineOpSchema>;

export const scriptStepLineOpSchema = z.object({
  op: z.literal("stepScriptLine"),
  lineId: z.string().min(1),
  delta: scriptStepDeltaSchema
});
export type ScriptStepLineOp = z.infer<typeof scriptStepLineOpSchema>;

export const scriptReorderLinesOpSchema = z.object({
  op: z.literal("reorderScriptLines"),
  sectionId: z.string().min(1),
  orderedLineIds: z.array(z.string().min(1))
});
export type ScriptReorderLinesOp = z.infer<typeof scriptReorderLinesOpSchema>;

// ── Section Ops (5) ─────────────────────────────────────────────────────────

export const scriptAddSectionOpSchema = z.object({
  op: z.literal("addScriptSection"),
  sectionId: z.string().min(1).optional(),
  title: z.string().optional(),
  afterSectionId: z.string().min(1).optional(),
  lineId: z.string().min(1).optional(),
  lines: z.array(scriptLine).optional()
});
export type ScriptAddSectionOp = z.infer<typeof scriptAddSectionOpSchema>;

export const scriptSetSectionTitleOpSchema = z.object({
  op: z.literal("setScriptSectionTitle"),
  sectionId: z.string().min(1),
  title: z.string()
});
export type ScriptSetSectionTitleOp = z.infer<
  typeof scriptSetSectionTitleOpSchema
>;

export const scriptPatchSectionOpSchema = z.object({
  op: z.literal("patchScriptSection"),
  sectionId: z.string().min(1),
  patch: scriptSectionPatchSchema
});
export type ScriptPatchSectionOp = z.infer<typeof scriptPatchSectionOpSchema>;

export const scriptSetSectionLinesOpSchema = z.object({
  op: z.literal("setScriptSectionLines"),
  sectionId: z.string().min(1),
  lines: z.array(scriptLine)
});
export type ScriptSetSectionLinesOp = z.infer<
  typeof scriptSetSectionLinesOpSchema
>;

export const scriptRemoveSectionOpSchema = z.object({
  op: z.literal("removeScriptSection"),
  sectionId: z.string().min(1)
});
export type ScriptRemoveSectionOp = z.infer<typeof scriptRemoveSectionOpSchema>;

// ── Speaker / Cast Ops (3) ──────────────────────────────────────────────────

export const scriptAddSpeakerOpSchema = z.object({
  op: z.literal("addScriptSpeaker"),
  speakerId: z.string().min(1).optional(),
  name: z.string(),
  color: z.string().optional(),
  voice: voiceBinding.nullable().optional(),
  entityId: z.string().nullable().optional(),
  lineId: z.string().min(1).optional()
});
export type ScriptAddSpeakerOp = z.infer<typeof scriptAddSpeakerOpSchema>;

export const scriptUpdateSpeakerOpSchema = z.object({
  op: z.literal("updateScriptSpeaker"),
  speakerId: z.string().min(1),
  patch: scriptSpeakerPatchSchema
});
export type ScriptUpdateSpeakerOp = z.infer<typeof scriptUpdateSpeakerOpSchema>;

export const scriptRemoveSpeakerOpSchema = z.object({
  op: z.literal("removeScriptSpeaker"),
  speakerId: z.string().min(1)
});
export type ScriptRemoveSpeakerOp = z.infer<typeof scriptRemoveSpeakerOpSchema>;

// ── Take Ops (4) ────────────────────────────────────────────────────────────

export const scriptAppendTakeOpSchema = z.object({
  op: z.literal("appendScriptTake"),
  lineId: z.string().min(1),
  take
});
export type ScriptAppendTakeOp = z.infer<typeof scriptAppendTakeOpSchema>;

export const scriptSetCurrentTakeOpSchema = z.object({
  op: z.literal("setScriptCurrentTake"),
  lineId: z.string().min(1),
  takeId: z.string().min(1).nullable()
});
export type ScriptSetCurrentTakeOp = z.infer<
  typeof scriptSetCurrentTakeOpSchema
>;

export const scriptToggleTakeFavoriteOpSchema = z.object({
  op: z.literal("toggleScriptTakeFavorite"),
  lineId: z.string().min(1),
  takeId: z.string().min(1)
});
export type ScriptToggleTakeFavoriteOp = z.infer<
  typeof scriptToggleTakeFavoriteOpSchema
>;

export const scriptRemoveTakeOpSchema = z.object({
  op: z.literal("removeScriptTake"),
  lineId: z.string().min(1),
  takeId: z.string().min(1)
});
export type ScriptRemoveTakeOp = z.infer<typeof scriptRemoveTakeOpSchema>;

// ── Metadata, Setup, Written Rewrite & Escape-Hatch Ops (4) ─────────────────

export const scriptSetMetaOpSchema = z.object({
  op: z.literal("setScriptMeta"),
  name: z.string().optional(),
  timelineId: z.string().nullable().optional(),
  storyboardId: z.string().nullable().optional(),
  templateId: z.string().nullable().optional(),
  creative_context: creativeContext.nullable().optional()
});
export type ScriptSetMetaOp = z.infer<typeof scriptSetMetaOpSchema>;

export const scriptSetSetupOpSchema = z.object({
  op: z.literal("setScriptSetup"),
  patch: scriptSetupPatchSchema.nullable()
});
export type ScriptSetSetupOp = z.infer<typeof scriptSetSetupOpSchema>;

export const scriptApplyWrittenOpSchema = z.object({
  op: z.literal("applyWrittenScript"),
  cast: z.array(scriptWrittenSpeakerSchema),
  sections: z.array(scriptWrittenSectionSchema)
});
export type ScriptApplyWrittenOp = z.infer<typeof scriptApplyWrittenOpSchema>;

export const scriptReplaceOpSchema = z.object({
  op: z.literal("replaceScript"),
  document: scriptDocument,
  name: z.string().optional(),
  timelineId: z.string().nullable().optional(),
  storyboardId: z.string().nullable().optional()
});
export type ScriptReplaceOp = z.infer<typeof scriptReplaceOpSchema>;

// ── Canonical Discriminated Union (27 ops) ──────────────────────────────────

export const SCRIPT_OP_NAMES = [
  "addScriptLine",
  "patchScriptLineText",
  "patchScriptLine",
  "removeEmptyScriptLine",
  "removeScriptLine",
  "insertScriptLine",
  "duplicateScriptLine",
  "splitScriptLine",
  "moveScriptLine",
  "stepScriptLine",
  "reorderScriptLines",
  "addScriptSection",
  "setScriptSectionTitle",
  "patchScriptSection",
  "setScriptSectionLines",
  "removeScriptSection",
  "addScriptSpeaker",
  "updateScriptSpeaker",
  "removeScriptSpeaker",
  "appendScriptTake",
  "setScriptCurrentTake",
  "toggleScriptTakeFavorite",
  "removeScriptTake",
  "setScriptMeta",
  "setScriptSetup",
  "applyWrittenScript",
  "replaceScript"
] as const;

export type ScriptOpName = (typeof SCRIPT_OP_NAMES)[number];

export const scriptOperationSchema = z.discriminatedUnion("op", [
  scriptAddLineOpSchema,
  scriptPatchLineTextOpSchema,
  scriptPatchLineOpSchema,
  scriptRemoveEmptyLineOpSchema,
  scriptRemoveLineOpSchema,
  scriptInsertLineOpSchema,
  scriptDuplicateLineOpSchema,
  scriptSplitLineOpSchema,
  scriptMoveLineOpSchema,
  scriptStepLineOpSchema,
  scriptReorderLinesOpSchema,
  scriptAddSectionOpSchema,
  scriptSetSectionTitleOpSchema,
  scriptPatchSectionOpSchema,
  scriptSetSectionLinesOpSchema,
  scriptRemoveSectionOpSchema,
  scriptAddSpeakerOpSchema,
  scriptUpdateSpeakerOpSchema,
  scriptRemoveSpeakerOpSchema,
  scriptAppendTakeOpSchema,
  scriptSetCurrentTakeOpSchema,
  scriptToggleTakeFavoriteOpSchema,
  scriptRemoveTakeOpSchema,
  scriptSetMetaOpSchema,
  scriptSetSetupOpSchema,
  scriptApplyWrittenOpSchema,
  scriptReplaceOpSchema
]);

export type ScriptOperation = z.infer<typeof scriptOperationSchema>;

// ── ScriptDocumentDelta ─────────────────────────────────────────────────────

export const scriptRowFieldDeltaSchema = z.object({
  id: z.string().min(1),
  set: z.record(z.string(), z.unknown()),
  unset: z.array(z.string())
});
export type ScriptRowFieldDelta = z.infer<typeof scriptRowFieldDeltaSchema>;

export const scriptRowCollectionDeltaSchema = z.object({
  removed: z.array(z.string()).optional(),
  fields: z.array(scriptRowFieldDeltaSchema).optional(),
  order: z.array(z.string()).optional(),
  present: z.boolean().optional()
});
export type ScriptRowCollectionDelta = z.infer<
  typeof scriptRowCollectionDeltaSchema
>;

export const scriptLineOrderDeltaSchema = z.object({
  sectionId: z.string().min(1),
  ids: z.array(z.string())
});
export type ScriptLineOrderDelta = z.infer<typeof scriptLineOrderDeltaSchema>;

export const scriptMetaDeltaSchema = z.object({
  set: z.record(z.string(), z.unknown()),
  unset: z.array(z.string())
});
export type ScriptMetaDelta = z.infer<typeof scriptMetaDeltaSchema>;

/**
 * Structured incremental delta emitted for `script` live mutations.
 * Compatible with `documentservice/Script.h::deltaTo` plus `meta` for
 * root/setup/creative_context/envelope changes.
 */
export const scriptDocumentDeltaSchema = z.object({
  kind: z.literal("script"),
  sections: scriptRowCollectionDeltaSchema.optional(),
  lines: scriptRowCollectionDeltaSchema.optional(),
  cast: scriptRowCollectionDeltaSchema.optional(),
  lineOrder: z.array(scriptLineOrderDeltaSchema).optional(),
  meta: scriptMetaDeltaSchema.optional()
});
export type ScriptDocumentDelta = z.infer<typeof scriptDocumentDeltaSchema>;
