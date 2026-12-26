/**
 * Canonical `storyboard` live document operation schemas, discriminated union,
 * and `StoryboardDocumentDelta` for `documents.live.v1` and
 * `nodetool_storyboard_core` (D3 §2, D7 Phase 3).
 *
 * Covers every authoring operation from `native/storyboard/src/StoryDrafts.cpp`,
 * `native/timeline/src/documentservice/Storyboard.h`, and
 * `web/src/stores/storyboard/StoryboardStore.ts`.
 */
import { z } from "zod";
import {
  clipEdit,
  oneTakeDirection,
  sceneClipDirection,
  storyboardBeat,
  storyboardDocument,
  storyboardImportSource,
  storyboardScreenplay,
  storyboardSetupStage,
  storyboardShot,
  takeNote
} from "../api-schemas/storyboards.js";
import { cameraPresetIdsSchema } from "../creative.js";
import {
  creativeContext,
  productionTakeMetadata
} from "../production-authoring.js";

// ── Shared Value Schemas ────────────────────────────────────────────────────

export const storyboardShotStatusSchema = z.enum([
  "planned",
  "keyframe_generating",
  "keyframe_ready",
  "approved",
  "clip_generating",
  "rendered",
  "failed"
]);
export type StoryboardShotStatus = z.infer<typeof storyboardShotStatusSchema>;

export const storyboardNudgeDirectionSchema = z.union([
  z.literal(-1),
  z.literal(1)
]);
export type StoryboardNudgeDirection = z.infer<
  typeof storyboardNudgeDirectionSchema
>;

export const storyboardMediaKindSchema = z.enum(["image", "video"]);
export type StoryboardMediaKind = z.infer<typeof storyboardMediaKindSchema>;

export const storyboardMediaRefSchema = z.looseObject({
  ...productionTakeMetadata.shape,
  type: z.string(),
  uri: z.string().optional(),
  asset_id: z.string().nullable().optional()
});
export type StoryboardMediaRef = z.infer<typeof storyboardMediaRefSchema>;

export const storyboardClipVersionRefSchema = storyboardMediaRefSchema.extend({
  composed_from: z
    .object({
      base_asset_id: z.string().min(1),
      edit_ids: z.array(z.string().min(1))
    })
    .optional(),
  take: z
    .looseObject({
      id: z.string(),
      from_asset_id: z.string(),
      note_ids: z.array(z.string()),
      still_asset_id: z.string().optional(),
      direction: z.string()
    })
    .optional(),
  covers: z
    .array(
      z.object({
        shot_id: z.string(),
        start_seconds: z.number(),
        end_seconds: z.number()
      })
    )
    .optional(),
  waits_for_pick: z.boolean().optional()
});
export type StoryboardClipVersionRef = z.infer<
  typeof storyboardClipVersionRefSchema
>;

export const storyboardModelSelectionSchema = z.looseObject({
  type: z.string(),
  id: z.string(),
  provider: z.string(),
  name: z.string().optional()
});
export type StoryboardModelSelection = z.infer<
  typeof storyboardModelSelectionSchema
>;

/** Supported dot-path fields for `StoryDrafts::patchShot`. */
export const storyboardShotFieldNameSchema = z.enum([
  "action",
  "dialogue",
  "narration",
  "motion",
  "sound",
  "notes",
  "end_state",
  "slug",
  "camera.framing",
  "camera.angle",
  "camera.movement",
  "camera.lens",
  "camera.equipment",
  "duration_seconds",
  "entity_ids",
  "location_id",
  "render_mode",
  "production.references",
  "production.reference_bindings"
]);
export type StoryboardShotFieldName = z.infer<
  typeof storyboardShotFieldNameSchema
>;

export const storyboardScenePatchSchema = z.object({
  slugline: z.string().optional(),
  lighting: z.string().nullable().optional(),
  act_id: z.string().nullable().optional()
});
export type StoryboardScenePatch = z.infer<typeof storyboardScenePatchSchema>;

export const storyboardBeatPatchSchema = z.object({
  label: z.string().optional(),
  line: z.string().optional(),
  duration_seconds: z.number().finite().positive().nullable().optional(),
  entity_ids: z.array(z.string()).nullable().optional(),
  shot_id: z.string().nullable().optional()
});
export type StoryboardBeatPatch = z.infer<typeof storyboardBeatPatchSchema>;

export const storyboardScriptShotReprojectionSchema = z.object({
  shotId: z.string().min(1),
  dialogue: z.string().nullable().optional(),
  narration: z.string().nullable().optional(),
  script_text_snapshot: z.string().nullable().optional(),
  duration_seconds: z.number().finite().positive().nullable().optional(),
  duration_source: z.enum(["audio", "manual"]).nullable().optional()
});
export type StoryboardScriptShotReprojection = z.infer<
  typeof storyboardScriptShotReprojectionSchema
>;

// ── Shot Structure & Authoring Ops (13) ─────────────────────────────────────

export const storyboardAddShotOpSchema = z.object({
  op: z.literal("addShot"),
  shotId: z.string().min(1).optional(),
  sceneId: z.string().min(1).nullable().optional()
});
export type StoryboardAddShotOp = z.infer<typeof storyboardAddShotOpSchema>;

export const storyboardInsertShotOpSchema = z.object({
  op: z.literal("insertShot"),
  afterShotId: z.string().min(1).nullable().optional(),
  newShotId: z.string().min(1).optional()
});
export type StoryboardInsertShotOp = z.infer<
  typeof storyboardInsertShotOpSchema
>;

export const storyboardDuplicateShotOpSchema = z.object({
  op: z.literal("duplicateShot"),
  shotId: z.string().min(1),
  newShotId: z.string().min(1).optional()
});
export type StoryboardDuplicateShotOp = z.infer<
  typeof storyboardDuplicateShotOpSchema
>;

export const storyboardRemoveShotOpSchema = z.object({
  op: z.literal("removeShot"),
  shotId: z.string().min(1)
});
export type StoryboardRemoveShotOp = z.infer<
  typeof storyboardRemoveShotOpSchema
>;

export const storyboardRemoveShotsOpSchema = z.object({
  op: z.literal("removeShots"),
  shotIds: z.array(z.string().min(1)).min(1)
});
export type StoryboardRemoveShotsOp = z.infer<
  typeof storyboardRemoveShotsOpSchema
>;

export const storyboardMoveShotOpSchema = z.object({
  op: z.literal("moveShot"),
  shotId: z.string().min(1),
  /** Target scene id (`null` or `""` for unscened / legacy header). */
  sceneId: z.string().nullable(),
  position: z.number().int(),
  /** Optional deterministic id for the scene created when materializing legacy unscened shots. */
  legacySceneId: z.string().min(1).optional()
});
export type StoryboardMoveShotOp = z.infer<typeof storyboardMoveShotOpSchema>;

export const storyboardNudgeShotOpSchema = z.object({
  op: z.literal("nudgeShot"),
  shotId: z.string().min(1),
  direction: storyboardNudgeDirectionSchema
});
export type StoryboardNudgeShotOp = z.infer<typeof storyboardNudgeShotOpSchema>;

export const storyboardReorderShotsOpSchema = z.object({
  op: z.literal("reorderShots"),
  orderedIds: z.array(z.string().min(1))
});
export type StoryboardReorderShotsOp = z.infer<
  typeof storyboardReorderShotsOpSchema
>;

export const storyboardUpsertShotOpSchema = z.object({
  op: z.literal("upsertShot"),
  shot: storyboardShot
});
export type StoryboardUpsertShotOp = z.infer<
  typeof storyboardUpsertShotOpSchema
>;

export const storyboardPatchShotFieldOpSchema = z.object({
  op: z.literal("patchShotField"),
  shotId: z.string().min(1),
  field: storyboardShotFieldNameSchema,
  value: z.unknown()
});
export type StoryboardPatchShotFieldOp = z.infer<
  typeof storyboardPatchShotFieldOpSchema
>;

export const storyboardUpdateShotOpSchema = z.object({
  op: z.literal("updateShot"),
  shotId: z.string().min(1),
  patch: z.record(z.string(), z.unknown())
});
export type StoryboardUpdateShotOp = z.infer<
  typeof storyboardUpdateShotOpSchema
>;

export const storyboardApplyShotDraftOpSchema = z.object({
  op: z.literal("applyShotDraft"),
  shotId: z.string().min(1),
  /** Shot field updates; `null` removes nullable/optional fields (matching `StoryDrafts::applyShotDraft`). */
  patch: z.record(z.string(), z.unknown()),
  /** Optional target scene placement applied atomically with the draft. */
  sceneId: z.string().min(1).nullable().optional(),
  /** Optional scene lighting update when `sceneId` is set. */
  lighting: z.string().optional(),
  /** Optional deterministic id for legacy scene materialization. */
  legacySceneId: z.string().min(1).optional()
});
export type StoryboardApplyShotDraftOp = z.infer<
  typeof storyboardApplyShotDraftOpSchema
>;

export const storyboardSetShotStatusOpSchema = z.object({
  op: z.literal("setShotStatus"),
  shotId: z.string().min(1),
  status: storyboardShotStatusSchema,
  failureReason: z.string().optional()
});
export type StoryboardSetShotStatusOp = z.infer<
  typeof storyboardSetShotStatusOpSchema
>;

// ── Media, Keyframes, Clips & Edits Ops (10) ────────────────────────────────

export const storyboardAssignShotMediaOpSchema = z
  .object({
    op: z.literal("assignShotMedia"),
    shotId: z.string().min(1),
    mediaKind: storyboardMediaKindSchema,
    assetId: z.string().min(1).optional(),
    uri: z.string().min(1).optional()
  })
  .superRefine((value, ctx) => {
    if (value.assetId === undefined && value.uri === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "assignShotMedia requires assetId or uri"
      });
    }
  });
export type StoryboardAssignShotMediaOp = z.infer<
  typeof storyboardAssignShotMediaOpSchema
>;

export const storyboardSetShotKeyframeOpSchema = z.object({
  op: z.literal("setShotKeyframe"),
  shotId: z.string().min(1),
  keyframe: storyboardMediaRefSchema
});
export type StoryboardSetShotKeyframeOp = z.infer<
  typeof storyboardSetShotKeyframeOpSchema
>;

export const storyboardSetShotClipOpSchema = z.object({
  op: z.literal("setShotClip"),
  shotId: z.string().min(1),
  clip: storyboardClipVersionRefSchema,
  clipEdits: z.array(clipEdit).optional()
});
export type StoryboardSetShotClipOp = z.infer<
  typeof storyboardSetShotClipOpSchema
>;

export const storyboardAppendShotKeyframeVersionOpSchema = z.object({
  op: z.literal("appendShotKeyframeVersion"),
  shotId: z.string().min(1),
  keyframe: storyboardMediaRefSchema
});
export type StoryboardAppendShotKeyframeVersionOp = z.infer<
  typeof storyboardAppendShotKeyframeVersionOpSchema
>;

export const storyboardAppendShotClipVersionOpSchema = z.object({
  op: z.literal("appendShotClipVersion"),
  shotId: z.string().min(1),
  clip: storyboardClipVersionRefSchema
});
export type StoryboardAppendShotClipVersionOp = z.infer<
  typeof storyboardAppendShotClipVersionOpSchema
>;

export const storyboardAcceptShotKeyframeVersionOpSchema = z.object({
  op: z.literal("acceptShotKeyframeVersion"),
  shotId: z.string().min(1),
  versionIndex: z.number().int().nonnegative()
});
export type StoryboardAcceptShotKeyframeVersionOp = z.infer<
  typeof storyboardAcceptShotKeyframeVersionOpSchema
>;

export const storyboardAcceptShotClipVersionOpSchema = z.object({
  op: z.literal("acceptShotClipVersion"),
  shotId: z.string().min(1),
  versionIndex: z.number().int().nonnegative()
});
export type StoryboardAcceptShotClipVersionOp = z.infer<
  typeof storyboardAcceptShotClipVersionOpSchema
>;

export const storyboardRemoveShotVersionOpSchema = z.object({
  op: z.literal("removeShotVersion"),
  shotId: z.string().min(1),
  mediaKind: storyboardMediaKindSchema,
  index: z.number().int().nonnegative()
});
export type StoryboardRemoveShotVersionOp = z.infer<
  typeof storyboardRemoveShotVersionOpSchema
>;

export const storyboardSetShotClipEditsOpSchema = z.object({
  op: z.literal("setShotClipEdits"),
  shotId: z.string().min(1),
  clipEdits: z.array(clipEdit)
});
export type StoryboardSetShotClipEditsOp = z.infer<
  typeof storyboardSetShotClipEditsOpSchema
>;

export const storyboardSetShotTakeNotesOpSchema = z.object({
  op: z.literal("setShotTakeNotes"),
  shotId: z.string().min(1),
  takeNotes: z.array(takeNote)
});
export type StoryboardSetShotTakeNotesOp = z.infer<
  typeof storyboardSetShotTakeNotesOpSchema
>;

// ── Scene Ops (3) ───────────────────────────────────────────────────────────

export const storyboardCreateSceneOpSchema = z.object({
  op: z.literal("createScene"),
  afterSceneId: z.string().min(1).nullable().optional(),
  sceneId: z.string().min(1).optional(),
  shotId: z.string().min(1).optional(),
  legacySceneId: z.string().min(1).optional(),
  slugline: z.string().optional(),
  lighting: z.string().optional()
});
export type StoryboardCreateSceneOp = z.infer<
  typeof storyboardCreateSceneOpSchema
>;

export const storyboardUpdateSceneOpSchema = z.object({
  op: z.literal("updateScene"),
  sceneId: z.string().min(1),
  patch: storyboardScenePatchSchema
});
export type StoryboardUpdateSceneOp = z.infer<
  typeof storyboardUpdateSceneOpSchema
>;

export const storyboardMergeSceneIntoPreviousOpSchema = z.object({
  op: z.literal("mergeSceneIntoPrevious"),
  sceneId: z.string().min(1)
});
export type StoryboardMergeSceneIntoPreviousOp = z.infer<
  typeof storyboardMergeSceneIntoPreviousOpSchema
>;

// ── Beat Ops (5) ────────────────────────────────────────────────────────────

export const storyboardSetBeatsOpSchema = z.object({
  op: z.literal("setBeats"),
  beats: z.array(storyboardBeat)
});
export type StoryboardSetBeatsOp = z.infer<typeof storyboardSetBeatsOpSchema>;

export const storyboardAddBeatOpSchema = z.object({
  op: z.literal("addBeat"),
  beat: storyboardBeat,
  index: z.number().int().nonnegative().optional()
});
export type StoryboardAddBeatOp = z.infer<typeof storyboardAddBeatOpSchema>;

export const storyboardUpdateBeatOpSchema = z.object({
  op: z.literal("updateBeat"),
  beatId: z.string().min(1),
  patch: storyboardBeatPatchSchema
});
export type StoryboardUpdateBeatOp = z.infer<
  typeof storyboardUpdateBeatOpSchema
>;

export const storyboardRemoveBeatOpSchema = z.object({
  op: z.literal("removeBeat"),
  beatId: z.string().min(1)
});
export type StoryboardRemoveBeatOp = z.infer<
  typeof storyboardRemoveBeatOpSchema
>;

export const storyboardMoveBeatOpSchema = z.object({
  op: z.literal("moveBeat"),
  beatId: z.string().min(1),
  toIndex: z.number().int().nonnegative()
});
export type StoryboardMoveBeatOp = z.infer<typeof storyboardMoveBeatOpSchema>;

// ── Entity / Character / Prop / Style Preset Ops (3) ────────────────────────

export const storyboardSetEntityIdsOpSchema = z.object({
  op: z.literal("setEntityIds"),
  entityIds: z.array(z.string().min(1))
});
export type StoryboardSetEntityIdsOp = z.infer<
  typeof storyboardSetEntityIdsOpSchema
>;

export const storyboardToggleShotEntityOpSchema = z.object({
  op: z.literal("toggleShotEntity"),
  shotId: z.string().min(1),
  entityId: z.string().min(1),
  currentIds: z.array(z.string().min(1)).optional()
});
export type StoryboardToggleShotEntityOp = z.infer<
  typeof storyboardToggleShotEntityOpSchema
>;

export const storyboardSetStylePresetOpSchema = z.object({
  op: z.literal("setStylePreset"),
  entityId: z.string().min(1),
  styleDescriptor: z.string(),
  replacedStyleEntityIds: z.array(z.string().min(1))
});
export type StoryboardSetStylePresetOp = z.infer<
  typeof storyboardSetStylePresetOpSchema
>;

// ── One-Take & Scene-Clip Ops (4) ───────────────────────────────────────────

export const storyboardSetOneTakeOpSchema = z.object({
  op: z.literal("setOneTake"),
  oneTake: oneTakeDirection.nullable()
});
export type StoryboardSetOneTakeOp = z.infer<
  typeof storyboardSetOneTakeOpSchema
>;

export const storyboardSetSceneClipOpSchema = z.object({
  op: z.literal("setSceneClip"),
  sceneClip: sceneClipDirection
});
export type StoryboardSetSceneClipOp = z.infer<
  typeof storyboardSetSceneClipOpSchema
>;

export const storyboardRemoveSceneClipOpSchema = z.object({
  op: z.literal("removeSceneClip"),
  sceneClipId: z.string().min(1)
});
export type StoryboardRemoveSceneClipOp = z.infer<
  typeof storyboardRemoveSceneClipOpSchema
>;

export const storyboardSetSceneClipsOpSchema = z.object({
  op: z.literal("setSceneClips"),
  sceneClips: z.array(sceneClipDirection)
});
export type StoryboardSetSceneClipsOp = z.infer<
  typeof storyboardSetSceneClipsOpSchema
>;

// ── Screenplay & Script-Link Ops (4) ────────────────────────────────────────

export const storyboardSetScreenplayOpSchema = z.object({
  op: z.literal("setScreenplay"),
  screenplay: storyboardScreenplay
});
export type StoryboardSetScreenplayOp = z.infer<
  typeof storyboardSetScreenplayOpSchema
>;

export const storyboardSetScriptLinkOpSchema = z.object({
  op: z.literal("setScriptLink"),
  scriptId: z.string().min(1),
  lineIdsByShotId: z.record(z.string().min(1), z.array(z.string().min(1))),
  textByLineId: z.record(z.string().min(1), z.string())
});
export type StoryboardSetScriptLinkOp = z.infer<
  typeof storyboardSetScriptLinkOpSchema
>;

export const storyboardReprojectScriptShotsOpSchema = z.object({
  op: z.literal("reprojectScriptShots"),
  shotPatches: z.array(storyboardScriptShotReprojectionSchema)
});
export type StoryboardReprojectScriptShotsOp = z.infer<
  typeof storyboardReprojectScriptShotsOpSchema
>;

export const storyboardClearScriptLinkOpSchema = z.object({
  op: z.literal("clearScriptLink")
});
export type StoryboardClearScriptLinkOp = z.infer<
  typeof storyboardClearScriptLinkOpSchema
>;

// ── Metadata, Text Edit & Escape-Hatch Ops (3) ──────────────────────────────

export const storyboardSetBoardMetaOpSchema = z.object({
  op: z.literal("setBoardMeta"),
  name: z.string().optional(),
  brief: z.string().optional(),
  style: z.string().optional(),
  aspectRatio: z.string().min(1).optional(),
  genre: z.string().optional(),
  look_preset_ids: cameraPresetIdsSchema.optional(),
  creative_context: creativeContext.nullable().optional(),
  directorModel: storyboardModelSelectionSchema.nullable().optional(),
  imageModel: storyboardModelSelectionSchema.nullable().optional(),
  videoModel: storyboardModelSelectionSchema.nullable().optional(),
  timelineId: z.string().nullable().optional(),
  setupStage: storyboardSetupStage.optional(),
  setupShotCount: z.number().int().positive().nullable().optional(),
  setupDirectedFrom: z.string().nullable().optional(),
  importSource: storyboardImportSource.nullable().optional(),
  production_review_fingerprint: z.string().nullable().optional()
});
export type StoryboardSetBoardMetaOp = z.infer<
  typeof storyboardSetBoardMetaOpSchema
>;

export const storyboardApplyTextEditOpSchema = z.object({
  op: z.literal("applyTextEdit"),
  screenplay: storyboardScreenplay.nullable(),
  shots: z.array(storyboardShot),
  brief: z.string(),
  style: z.string(),
  entityIds: z.array(z.string()),
  aspectRatio: z.string().min(1),
  genre: z.string(),
  look_preset_ids: cameraPresetIdsSchema.optional()
});
export type StoryboardApplyTextEditOp = z.infer<
  typeof storyboardApplyTextEditOpSchema
>;

export const storyboardReplaceOpSchema = z.object({
  op: z.literal("replaceStoryboard"),
  document: storyboardDocument,
  name: z.string().optional(),
  timelineId: z.string().nullable().optional()
});
export type StoryboardReplaceOp = z.infer<typeof storyboardReplaceOpSchema>;

// ── Canonical Discriminated Union (45 ops) ──────────────────────────────────

export const STORYBOARD_OP_NAMES = [
  "addShot",
  "insertShot",
  "duplicateShot",
  "removeShot",
  "removeShots",
  "moveShot",
  "nudgeShot",
  "reorderShots",
  "upsertShot",
  "patchShotField",
  "updateShot",
  "applyShotDraft",
  "setShotStatus",
  "assignShotMedia",
  "setShotKeyframe",
  "setShotClip",
  "appendShotKeyframeVersion",
  "appendShotClipVersion",
  "acceptShotKeyframeVersion",
  "acceptShotClipVersion",
  "removeShotVersion",
  "setShotClipEdits",
  "setShotTakeNotes",
  "createScene",
  "updateScene",
  "mergeSceneIntoPrevious",
  "setBeats",
  "addBeat",
  "updateBeat",
  "removeBeat",
  "moveBeat",
  "setEntityIds",
  "toggleShotEntity",
  "setStylePreset",
  "setOneTake",
  "setSceneClip",
  "removeSceneClip",
  "setSceneClips",
  "setScreenplay",
  "setScriptLink",
  "reprojectScriptShots",
  "clearScriptLink",
  "setBoardMeta",
  "applyTextEdit",
  "replaceStoryboard"
] as const;

export type StoryboardOpName = (typeof STORYBOARD_OP_NAMES)[number];

export const storyboardOperationSchema = z.discriminatedUnion("op", [
  storyboardAddShotOpSchema,
  storyboardInsertShotOpSchema,
  storyboardDuplicateShotOpSchema,
  storyboardRemoveShotOpSchema,
  storyboardRemoveShotsOpSchema,
  storyboardMoveShotOpSchema,
  storyboardNudgeShotOpSchema,
  storyboardReorderShotsOpSchema,
  storyboardUpsertShotOpSchema,
  storyboardPatchShotFieldOpSchema,
  storyboardUpdateShotOpSchema,
  storyboardApplyShotDraftOpSchema,
  storyboardSetShotStatusOpSchema,
  storyboardAssignShotMediaOpSchema,
  storyboardSetShotKeyframeOpSchema,
  storyboardSetShotClipOpSchema,
  storyboardAppendShotKeyframeVersionOpSchema,
  storyboardAppendShotClipVersionOpSchema,
  storyboardAcceptShotKeyframeVersionOpSchema,
  storyboardAcceptShotClipVersionOpSchema,
  storyboardRemoveShotVersionOpSchema,
  storyboardSetShotClipEditsOpSchema,
  storyboardSetShotTakeNotesOpSchema,
  storyboardCreateSceneOpSchema,
  storyboardUpdateSceneOpSchema,
  storyboardMergeSceneIntoPreviousOpSchema,
  storyboardSetBeatsOpSchema,
  storyboardAddBeatOpSchema,
  storyboardUpdateBeatOpSchema,
  storyboardRemoveBeatOpSchema,
  storyboardMoveBeatOpSchema,
  storyboardSetEntityIdsOpSchema,
  storyboardToggleShotEntityOpSchema,
  storyboardSetStylePresetOpSchema,
  storyboardSetOneTakeOpSchema,
  storyboardSetSceneClipOpSchema,
  storyboardRemoveSceneClipOpSchema,
  storyboardSetSceneClipsOpSchema,
  storyboardSetScreenplayOpSchema,
  storyboardSetScriptLinkOpSchema,
  storyboardReprojectScriptShotsOpSchema,
  storyboardClearScriptLinkOpSchema,
  storyboardSetBoardMetaOpSchema,
  storyboardApplyTextEditOpSchema,
  storyboardReplaceOpSchema
]);

export type StoryboardOperation = z.infer<typeof storyboardOperationSchema>;

// ── StoryboardDocumentDelta ─────────────────────────────────────────────────

export const storyboardRowFieldDeltaSchema = z.object({
  id: z.string().min(1),
  set: z.record(z.string(), z.unknown()),
  unset: z.array(z.string())
});
export type StoryboardRowFieldDelta = z.infer<
  typeof storyboardRowFieldDeltaSchema
>;

export const storyboardShotOrderEntrySchema = z.object({
  at: z.number().int().nonnegative(),
  id: z.string().min(1)
});
export type StoryboardShotOrderEntry = z.infer<
  typeof storyboardShotOrderEntrySchema
>;

export const storyboardShotsDeltaSchema = z.object({
  removed: z.array(z.string()).optional(),
  /** Displaced shot indices (compatible with `documentservice/Storyboard.h::deltaTo`). */
  order: z.array(storyboardShotOrderEntrySchema).optional(),
  /** Full shot ID sequence when membership or order changes. */
  orderIds: z.array(z.string()).optional(),
  fields: z.array(storyboardRowFieldDeltaSchema).optional()
});
export type StoryboardShotsDelta = z.infer<typeof storyboardShotsDeltaSchema>;

export const storyboardRowCollectionDeltaSchema = z.object({
  removed: z.array(z.string()).optional(),
  fields: z.array(storyboardRowFieldDeltaSchema).optional(),
  order: z.array(z.string()).optional(),
  present: z.boolean().optional()
});
export type StoryboardRowCollectionDelta = z.infer<
  typeof storyboardRowCollectionDeltaSchema
>;

export const storyboardObjectDeltaSchema = z.object({
  set: z.record(z.string(), z.unknown()),
  unset: z.array(z.string()),
  present: z.boolean().optional()
});
export type StoryboardObjectDelta = z.infer<typeof storyboardObjectDeltaSchema>;

/**
 * Structured incremental delta emitted for `storyboard` live mutations.
 * Compatible with `documentservice/Storyboard.h::deltaTo` and extended to cover
 * scenes, beats, sceneClips, screenplay metadata, and root board metadata.
 */
export const storyboardDocumentDeltaSchema = z.object({
  kind: z.literal("storyboard"),
  shots: storyboardShotsDeltaSchema.optional(),
  scenes: storyboardRowCollectionDeltaSchema.optional(),
  beats: storyboardRowCollectionDeltaSchema.optional(),
  sceneClips: storyboardRowCollectionDeltaSchema.optional(),
  screenplay: storyboardObjectDeltaSchema.optional(),
  meta: storyboardObjectDeltaSchema.optional()
});
export type StoryboardDocumentDelta = z.infer<
  typeof storyboardDocumentDeltaSchema
>;
