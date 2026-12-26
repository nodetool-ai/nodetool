/**
 * Canonical `timeline` live document operation schemas, discriminated union,
 * `TimelineMutationDomain`, and `TimelineDocumentDelta` for `documents.live.v1`
 * and `nodetool_timeline_core` (D3 §2, D7 Phase 4).
 *
 * Covers every canonical operation from `native/timeline/src/documentservice/CommandCatalogue.h`
 * (61 commands) plus extended `TimelineStore.ts` document ops (clip CRUD/linking,
 * fades/crossfades, speed/time-remap, crop/transform/mask, audio/music/mixer/step-patterns,
 * subtitles/transcripts, metadata, and `replaceTimeline`).
 */
import { z } from "zod";
import {
  automationLane,
  clipCaption,
  clipCrop,
  clipFadeShapeEnum,
  clipMask,
  clipTimeRemap,
  clipTransform,
  midiInstrument,
  stepPattern,
  timelineChord,
  timelineDocument,
  timelineMasterChannel,
  timelineMusic,
  timelineSetup,
  timelineTempo,
  timelineTrackFolder,
  trackEffect,
  transcriptLine
} from "../api-schemas/timeline.js";

// ── Shared Primitives & Validation Helpers ──────────────────────────────────

const nonEmptyId = z.string().min(1);
const finiteNumber = z.number().finite();
const nonNegativeNumber = z.number().finite().nonnegative();
const positiveNumber = z.number().finite().positive();

function hasUniqueStrings(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}

const uniqueIdsSchema = z
  .array(nonEmptyId)
  .refine(hasUniqueStrings, { message: "IDs must be unique" });

const nonEmptyUniqueIdsSchema = z
  .array(nonEmptyId)
  .min(1)
  .refine(hasUniqueStrings, { message: "IDs must be unique" });

export const timelineClipEdgeSchema = z.enum(["start", "end"]);
export type TimelineClipEdge = z.infer<typeof timelineClipEdgeSchema>;

export const timelineDropModeSchema = z.enum([
  "overwrite",
  "insert",
  "overlap"
]);
export type TimelineDropMode = z.infer<typeof timelineDropModeSchema>;

export const timelineSplitScopeSchema = z.enum(["clip", "selection", "all"]);
export type TimelineSplitScope = z.infer<typeof timelineSplitScopeSchema>;

export const timelineMidiCrossingSchema = z.enum(["shorten", "split"]);
export type TimelineMidiCrossing = z.infer<typeof timelineMidiCrossingSchema>;

export const timelineTrackTypeSchema = z.enum([
  "video",
  "audio",
  "overlay",
  "subtitle",
  "midi",
  "chord"
]);
export type TimelineTrackType = z.infer<typeof timelineTrackTypeSchema>;

export const timelineTrackSettingPropertySchema = z.enum([
  "name",
  "heightPx",
  "visible",
  "locked",
  "muted",
  "solo"
]);
export type TimelineTrackSettingProperty = z.infer<
  typeof timelineTrackSettingPropertySchema
>;

export const timelineTransitionModeSchema = z.enum([
  "auto",
  "none",
  "crossfade",
  "dipToColor",
  "wipe",
  "push",
  "slide",
  "zoom"
]);
export type TimelineTransitionMode = z.infer<
  typeof timelineTransitionModeSchema
>;

export const timelineTransitionPatchSchema = z
  .object({
    direction: z.string().optional(),
    color: z.string().optional(),
    easing: z.string().nullable().optional(),
    map: z.string().optional(),
    softness: finiteNumber.optional(),
    scale: finiteNumber.optional(),
    blur: finiteNumber.optional(),
    amount: finiteNumber.optional(),
    seed: finiteNumber.optional()
  })
  .strict()
  .refine((patch) => Object.keys(patch).length > 0, {
    message: "Transition patch must set at least one field"
  });
export type TimelineTransitionPatch = z.infer<
  typeof timelineTransitionPatchSchema
>;

export const timelineSourceCapsSchema = z.record(
  nonEmptyId,
  nonNegativeNumber
);
export type TimelineSourceCaps = z.infer<typeof timelineSourceCapsSchema>;

export const timelineFrameHoldOnSchema = z.enum([
  "in",
  "out",
  "playhead",
  "sequenceTime",
  "sourceTime"
]);
export type TimelineFrameHoldOn = z.infer<typeof timelineFrameHoldOnSchema>;

export const timelineMarkerPatchSchema = z
  .object({
    timeMs: nonNegativeNumber.optional(),
    durationMs: nonNegativeNumber.optional(),
    label: z.string().optional(),
    color: z.string().optional(),
    note: z.string().optional(),
    author: z.string().optional()
  })
  .strict()
  .refine((patch) => Object.keys(patch).length > 0, {
    message: "Marker patch must set at least one field"
  });
export type TimelineMarkerPatch = z.infer<typeof timelineMarkerPatchSchema>;

export const timelineAutomationModeSchema = z.enum([
  "off",
  "read",
  "touch",
  "latch",
  "write"
]);
export type TimelineAutomationMode = z.infer<
  typeof timelineAutomationModeSchema
>;

export const timelineAutomationSampleSchema = z
  .object({
    timeMs: nonNegativeNumber,
    value: finiteNumber
  })
  .strict();
export type TimelineAutomationSample = z.infer<
  typeof timelineAutomationSampleSchema
>;

export const timelineAutomationPassSchema = z
  .object({
    startMs: nonNegativeNumber,
    endMs: nonNegativeNumber,
    samples: z.array(timelineAutomationSampleSchema).min(1)
  })
  .strict()
  .superRefine((pass, ctx) => {
    let prev = -1;
    for (const sample of pass.samples) {
      if (sample.timeMs <= prev) {
        ctx.addIssue({
          code: "custom",
          message: "Automation pass samples must have strictly increasing timeMs"
        });
        return;
      }
      prev = sample.timeMs;
    }
    const first = pass.samples[0];
    if (!first || first.timeMs !== pass.startMs || prev !== pass.endMs) {
      ctx.addIssue({
        code: "custom",
        message: "Automation pass samples must span [startMs, endMs]"
      });
    }
  });
export type TimelineAutomationPass = z.infer<
  typeof timelineAutomationPassSchema
>;

export const timelineAutomationTargetSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("mixer"),
      param: z.enum(["pan", "volumeDb"])
    })
    .strict(),
  z
    .object({
      kind: z.literal("device"),
      deviceId: nonEmptyId,
      param: nonEmptyId
    })
    .strict()
]);
export type TimelineAutomationTarget = z.infer<
  typeof timelineAutomationTargetSchema
>;

export const timelineClipboardClipSchema = z.looseObject({
  id: nonEmptyId,
  trackId: nonEmptyId,
  startMs: nonNegativeNumber,
  durationMs: nonNegativeNumber
});
export type TimelineClipboardClip = z.infer<typeof timelineClipboardClipSchema>;

export const timelineTranscriptionWordSchema = z
  .object({
    word: z.string(),
    startMs: nonNegativeNumber,
    endMs: nonNegativeNumber
  })
  .refine((w) => w.endMs >= w.startMs, {
    message: "Transcription word endMs must be >= startMs"
  });
export type TimelineTranscriptionWord = z.infer<
  typeof timelineTranscriptionWordSchema
>;

const targetingFieldsShape = {
  linked: z.boolean().optional(),
  untargetedTrackIds: uniqueIdsSchema.optional(),
  syncLockOffTrackIds: uniqueIdsSchema.optional()
};

function validateSelection(
  value: { clipId?: string; selectedIds?: readonly string[] },
  ctx: z.RefinementCtx,
  opName: string
): void {
  if (value.selectedIds === undefined) {
    if (!value.clipId) {
      ctx.addIssue({
        code: "custom",
        message: `${opName} requires clipId or selectedIds`
      });
    }
    return;
  }
  if (value.clipId !== undefined && !value.selectedIds.includes(value.clipId)) {
    ctx.addIssue({
      code: "custom",
      message: `${opName} clipId must be included in selectedIds when both are provided`
    });
  }
}

// ── 1. Clip Timing, Trim, Split, Ripple, Slide, Slip, Drop & Range Ops (13) ─

export const timelineMoveClipsOpSchema = z
  .object({
    op: z.literal("moveClips"),
    clipId: nonEmptyId.optional(),
    selectedIds: nonEmptyUniqueIdsSchema.optional(),
    deltaMs: finiteNumber.optional(),
    frames: z.number().int().optional(),
    toTrackId: z.string().optional(),
    ...targetingFieldsShape
  })
  .superRefine((value, ctx) => {
    validateSelection(value, ctx, "moveClips");
    const hasDelta = value.deltaMs !== undefined;
    const hasFrames = value.frames !== undefined;
    if (hasDelta === hasFrames) {
      ctx.addIssue({
        code: "custom",
        message: "moveClips requires exactly one of deltaMs or frames"
      });
    }
    if (hasFrames && value.toTrackId !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: "moveClips forbids toTrackId when frames is set"
      });
    }
  });
export type TimelineMoveClipsOp = z.infer<typeof timelineMoveClipsOpSchema>;

export const timelineTrimClipOpSchema = z.object({
  op: z.literal("trimClip"),
  clipId: nonEmptyId,
  edge: timelineClipEdgeSchema,
  deltaMs: finiteNumber,
  maxSourceDurationMs: nonNegativeNumber.optional(),
  ...targetingFieldsShape
});
export type TimelineTrimClipOp = z.infer<typeof timelineTrimClipOpSchema>;

export const timelineRippleTrimClipOpSchema = z.object({
  op: z.literal("rippleTrimClip"),
  clipId: nonEmptyId,
  edge: timelineClipEdgeSchema,
  deltaMs: finiteNumber,
  maxSourceDurationMs: nonNegativeNumber.optional(),
  ...targetingFieldsShape
});
export type TimelineRippleTrimClipOp = z.infer<
  typeof timelineRippleTrimClipOpSchema
>;

export const timelineSplitClipsOpSchema = z
  .object({
    op: z.literal("splitClips"),
    scope: timelineSplitScopeSchema,
    atMs: nonNegativeNumber,
    clipId: nonEmptyId.optional(),
    selectedIds: nonEmptyUniqueIdsSchema.optional(),
    crossing: timelineMidiCrossingSchema.optional(),
    ...targetingFieldsShape
  })
  .superRefine((value, ctx) => {
    if (value.scope === "clip") {
      if (!value.clipId || value.selectedIds !== undefined) {
        ctx.addIssue({
          code: "custom",
          message:
            'splitClips with scope="clip" requires clipId and forbids selectedIds'
        });
      }
    } else if (value.scope === "selection") {
      if (value.clipId !== undefined || !value.selectedIds) {
        ctx.addIssue({
          code: "custom",
          message:
            'splitClips with scope="selection" requires selectedIds and forbids clipId'
        });
      }
    } else if (value.clipId !== undefined || value.selectedIds !== undefined) {
      ctx.addIssue({
        code: "custom",
        message:
          'splitClips with scope="all" forbids both clipId and selectedIds'
      });
    }
  });
export type TimelineSplitClipsOp = z.infer<typeof timelineSplitClipsOpSchema>;

export const timelineDeleteClipsOpSchema = z
  .object({
    op: z.literal("deleteClips"),
    clipId: nonEmptyId.optional(),
    selectedIds: nonEmptyUniqueIdsSchema.optional(),
    ...targetingFieldsShape
  })
  .superRefine((v, ctx) => validateSelection(v, ctx, "deleteClips"));
export type TimelineDeleteClipsOp = z.infer<typeof timelineDeleteClipsOpSchema>;

export const timelineRippleDeleteClipsOpSchema = z
  .object({
    op: z.literal("rippleDeleteClips"),
    clipId: nonEmptyId.optional(),
    selectedIds: nonEmptyUniqueIdsSchema.optional(),
    ...targetingFieldsShape
  })
  .superRefine((v, ctx) => validateSelection(v, ctx, "rippleDeleteClips"));
export type TimelineRippleDeleteClipsOp = z.infer<
  typeof timelineRippleDeleteClipsOpSchema
>;

export const timelineResolveDropActionOpSchema = z
  .object({
    op: z.literal("resolveDropAction"),
    clipId: nonEmptyId.optional(),
    selectedIds: nonEmptyUniqueIdsSchema.optional(),
    mode: timelineDropModeSchema,
    ...targetingFieldsShape
  })
  .superRefine((v, ctx) => validateSelection(v, ctx, "resolveDropAction"));
export type TimelineResolveDropActionOp = z.infer<
  typeof timelineResolveDropActionOpSchema
>;

export const timelineRollClipEdgeOpSchema = z.object({
  op: z.literal("rollClipEdge"),
  clipId: nonEmptyId,
  edge: timelineClipEdgeSchema,
  deltaMs: finiteNumber,
  maxSourceDurationMs: nonNegativeNumber.optional(),
  ...targetingFieldsShape
});
export type TimelineRollClipEdgeOp = z.infer<
  typeof timelineRollClipEdgeOpSchema
>;

export const timelineRateStretchClipOpSchema = z.object({
  op: z.literal("rateStretchClip"),
  clipId: nonEmptyId,
  edge: timelineClipEdgeSchema,
  durationMs: positiveNumber,
  ...targetingFieldsShape
});
export type TimelineRateStretchClipOp = z.infer<
  typeof timelineRateStretchClipOpSchema
>;

export const timelineSlideClipOpSchema = z.object({
  op: z.literal("slideClip"),
  clipId: nonEmptyId,
  deltaMs: finiteNumber,
  ...targetingFieldsShape
});
export type TimelineSlideClipOp = z.infer<typeof timelineSlideClipOpSchema>;

export const timelineSlipClipOpSchema = z.object({
  op: z.literal("slipClip"),
  clipId: nonEmptyId,
  sourceDeltaMs: finiteNumber,
  maxSourceDurationMs: nonNegativeNumber.optional(),
  ...targetingFieldsShape
});
export type TimelineSlipClipOp = z.infer<typeof timelineSlipClipOpSchema>;

export const timelineCloseGapAtOpSchema = z.object({
  op: z.literal("closeGapAt"),
  trackId: nonEmptyId,
  timeMs: nonNegativeNumber,
  untargetedTrackIds: uniqueIdsSchema.optional(),
  syncLockOffTrackIds: uniqueIdsSchema.optional()
});
export type TimelineCloseGapAtOp = z.infer<typeof timelineCloseGapAtOpSchema>;

export const timelineRemoveRangeOpSchema = z
  .object({
    op: z.literal("removeRange"),
    startMs: nonNegativeNumber,
    endMs: nonNegativeNumber,
    ripple: z.boolean().optional(),
    untargetedTrackIds: uniqueIdsSchema.optional(),
    syncLockOffTrackIds: uniqueIdsSchema.optional(),
    joinFadeMs: nonNegativeNumber.optional(),
    joinFadeTrackIds: uniqueIdsSchema.optional()
  })
  .refine((v) => v.endMs > v.startMs, {
    message: "removeRange requires endMs > startMs"
  });
export type TimelineRemoveRangeOp = z.infer<typeof timelineRemoveRangeOpSchema>;

// ── 2. Groups & Linked Clips Ops (4) ────────────────────────────────────────

export const timelineGroupClipsOpSchema = z
  .object({
    op: z.literal("groupClips"),
    clipId: nonEmptyId.optional(),
    selectedIds: nonEmptyUniqueIdsSchema.optional(),
    ...targetingFieldsShape
  })
  .superRefine((v, ctx) => validateSelection(v, ctx, "groupClips"));
export type TimelineGroupClipsOp = z.infer<typeof timelineGroupClipsOpSchema>;

export const timelineUngroupClipsOpSchema = z
  .object({
    op: z.literal("ungroupClips"),
    clipId: nonEmptyId.optional(),
    selectedIds: nonEmptyUniqueIdsSchema.optional(),
    ...targetingFieldsShape
  })
  .superRefine((v, ctx) => validateSelection(v, ctx, "ungroupClips"));
export type TimelineUngroupClipsOp = z.infer<
  typeof timelineUngroupClipsOpSchema
>;

export const timelineLinkClipsOpSchema = z.object({
  op: z.literal("linkClips"),
  clipIds: nonEmptyUniqueIdsSchema,
  linkId: nonEmptyId.optional()
});
export type TimelineLinkClipsOp = z.infer<typeof timelineLinkClipsOpSchema>;

export const timelineUnlinkClipsOpSchema = z
  .object({
    op: z.literal("unlinkClips"),
    clipId: nonEmptyId.optional(),
    clipIds: nonEmptyUniqueIdsSchema.optional()
  })
  .refine((v) => v.clipId !== undefined || v.clipIds !== undefined, {
    message: "unlinkClips requires clipId or clipIds"
  });
export type TimelineUnlinkClipsOp = z.infer<typeof timelineUnlinkClipsOpSchema>;

// ── 3. Track Ops (6) ────────────────────────────────────────────────────────

export const timelineCreateTrackOpSchema = z.object({
  op: z.literal("createTrack"),
  type: timelineTrackTypeSchema,
  name: z.string().optional(),
  atIndex: z.number().int().nonnegative().optional(),
  trackId: nonEmptyId.optional()
});
export type TimelineCreateTrackOp = z.infer<typeof timelineCreateTrackOpSchema>;

export const timelineSetTrackOpSchema = z
  .object({
    op: z.literal("setTrack"),
    trackId: nonEmptyId,
    property: timelineTrackSettingPropertySchema,
    value: z.union([z.string(), finiteNumber, z.boolean()])
  })
  .superRefine((v, ctx) => {
    if (v.property === "name" && typeof v.value !== "string") {
      ctx.addIssue({
        code: "custom",
        message: 'setTrack with property="name" requires a string value'
      });
    } else if (v.property === "heightPx" && typeof v.value !== "number") {
      ctx.addIssue({
        code: "custom",
        message: 'setTrack with property="heightPx" requires a finite number'
      });
    } else if (
      v.property !== "name" &&
      v.property !== "heightPx" &&
      typeof v.value !== "boolean"
    ) {
      ctx.addIssue({
        code: "custom",
        message: `setTrack with property="${v.property}" requires a boolean value`
      });
    }
  });
export type TimelineSetTrackOp = z.infer<typeof timelineSetTrackOpSchema>;

export const timelineDuplicateTrackOpSchema = z.object({
  op: z.literal("duplicateTrack"),
  trackId: nonEmptyId
});
export type TimelineDuplicateTrackOp = z.infer<
  typeof timelineDuplicateTrackOpSchema
>;

export const timelineRemoveTrackOpSchema = z.object({
  op: z.literal("removeTrack"),
  trackId: nonEmptyId
});
export type TimelineRemoveTrackOp = z.infer<typeof timelineRemoveTrackOpSchema>;

export const timelineAddTextOnTopOpSchema = z.object({
  op: z.literal("addTextOnTop"),
  atMs: nonNegativeNumber,
  text: z.string().optional(),
  durationMs: positiveNumber.optional()
});
export type TimelineAddTextOnTopOp = z.infer<
  typeof timelineAddTextOnTopOpSchema
>;

export const timelineReorderTracksOpSchema = z.object({
  op: z.literal("reorderTracks"),
  orderedIds: nonEmptyUniqueIdsSchema
});
export type TimelineReorderTracksOp = z.infer<
  typeof timelineReorderTracksOpSchema
>;

// ── 4. Transitions, Fades & Crossfades Ops (6) ──────────────────────────────

export const timelineSetClipTransitionOpSchema = z
  .object({
    op: z.literal("setClipTransition"),
    clipId: nonEmptyId,
    mode: timelineTransitionModeSchema.optional(),
    patch: timelineTransitionPatchSchema.optional(),
    sourceCaps: timelineSourceCapsSchema.optional()
  })
  .refine((v) => (v.mode !== undefined) !== (v.patch !== undefined), {
    message: "setClipTransition requires exactly one of mode or patch"
  });
export type TimelineSetClipTransitionOp = z.infer<
  typeof timelineSetClipTransitionOpSchema
>;

export const timelineSetTransitionDurationOpSchema = z.object({
  op: z.literal("setTransitionDuration"),
  clipId: nonEmptyId,
  durationMs: nonNegativeNumber,
  sourceCaps: timelineSourceCapsSchema.optional()
});
export type TimelineSetTransitionDurationOp = z.infer<
  typeof timelineSetTransitionDurationOpSchema
>;

export const timelineRemoveTransitionOpSchema = z.object({
  op: z.literal("removeTransition"),
  clipId: nonEmptyId
});
export type TimelineRemoveTransitionOp = z.infer<
  typeof timelineRemoveTransitionOpSchema
>;

export const timelineApplyFadesOpSchema = z.object({
  op: z.literal("applyFades"),
  clipIds: nonEmptyUniqueIdsSchema,
  durationMs: nonNegativeNumber.optional(),
  fadeInMs: nonNegativeNumber.optional(),
  fadeOutMs: nonNegativeNumber.optional(),
  fadeInShape: clipFadeShapeEnum.optional(),
  fadeOutShape: clipFadeShapeEnum.optional()
});
export type TimelineApplyFadesOp = z.infer<typeof timelineApplyFadesOpSchema>;

export const timelineClearFadesOpSchema = z.object({
  op: z.literal("clearFades"),
  clipIds: nonEmptyUniqueIdsSchema
});
export type TimelineClearFadesOp = z.infer<typeof timelineClearFadesOpSchema>;

export const timelineApplyAudioCrossfadesOpSchema = z.object({
  op: z.literal("applyAudioCrossfades"),
  clipIds: nonEmptyUniqueIdsSchema,
  durationMs: nonNegativeNumber.optional()
});
export type TimelineApplyAudioCrossfadesOp = z.infer<
  typeof timelineApplyAudioCrossfadesOpSchema
>;

// ── 5. Frame Hold Ops (3) ───────────────────────────────────────────────────

export const timelineFrameHoldAddOpSchema = z.object({
  op: z.literal("frameHold.add"),
  clipIds: nonEmptyUniqueIdsSchema,
  atMs: nonNegativeNumber
});
export type TimelineFrameHoldAddOp = z.infer<
  typeof timelineFrameHoldAddOpSchema
>;

export const timelineFrameHoldInsertSegmentOpSchema = z.object({
  op: z.literal("frameHold.insertSegment"),
  clipId: nonEmptyId,
  atMs: nonNegativeNumber,
  durationMs: positiveNumber,
  untargetedTrackIds: uniqueIdsSchema.optional(),
  syncLockOffTrackIds: uniqueIdsSchema.optional()
});
export type TimelineFrameHoldInsertSegmentOp = z.infer<
  typeof timelineFrameHoldInsertSegmentOpSchema
>;

export const timelineFrameHoldOptionsOpSchema = z
  .object({
    op: z.literal("frameHold.options"),
    clipIds: nonEmptyUniqueIdsSchema,
    enabled: z.boolean().optional(),
    holdOn: timelineFrameHoldOnSchema.optional(),
    playheadMs: finiteNumber.optional(),
    timeMs: finiteNumber.optional()
  })
  .superRefine((v, ctx) => {
    if (v.enabled !== false) {
      if (v.holdOn === "playhead" && v.playheadMs === undefined) {
        ctx.addIssue({
          code: "custom",
          message:
            'frameHold.options with holdOn="playhead" requires playheadMs'
        });
      }
      if (
        (v.holdOn === "sequenceTime" || v.holdOn === "sourceTime") &&
        v.timeMs === undefined
      ) {
        ctx.addIssue({
          code: "custom",
          message: `frameHold.options with holdOn="${v.holdOn}" requires timeMs`
        });
      }
    }
  });
export type TimelineFrameHoldOptionsOp = z.infer<
  typeof timelineFrameHoldOptionsOpSchema
>;

// ── 6. Marker Ops (3) — Disjoint `"markers"` Domain ─────────────────────────

export const timelineMarkersAddOpSchema = z.object({
  op: z.literal("markers.add"),
  timeMs: nonNegativeNumber,
  id: nonEmptyId.optional(),
  label: z.string().optional(),
  durationMs: nonNegativeNumber.optional(),
  color: z.string().optional(),
  note: z.string().optional(),
  author: z.string().optional()
});
export type TimelineMarkersAddOp = z.infer<typeof timelineMarkersAddOpSchema>;

export const timelineMarkersUpdateOpSchema = z
  .object({
    op: z.literal("markers.update"),
    ids: nonEmptyUniqueIdsSchema,
    patch: timelineMarkerPatchSchema
  })
  .superRefine((v, ctx) => {
    if (
      (v.patch.timeMs !== undefined || v.patch.durationMs !== undefined) &&
      v.ids.length !== 1
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "markers.update timeMs/durationMs changes require exactly one marker ID"
      });
    }
  });
export type TimelineMarkersUpdateOp = z.infer<
  typeof timelineMarkersUpdateOpSchema
>;

export const timelineMarkersRemoveOpSchema = z
  .object({
    op: z.literal("markers.remove"),
    ids: nonEmptyUniqueIdsSchema.optional(),
    id: nonEmptyId.optional()
  })
  .refine((v) => (v.id !== undefined) !== (v.ids !== undefined), {
    message: "markers.remove requires exactly one of id or ids"
  });
export type TimelineMarkersRemoveOp = z.infer<
  typeof timelineMarkersRemoveOpSchema
>;

// ── 7. Track Automation Ops (3) ─────────────────────────────────────────────

export const timelineSetTrackAutomationModeOpSchema = z.object({
  op: z.literal("setTrackAutomationMode"),
  trackId: nonEmptyId,
  mode: timelineAutomationModeSchema
});
export type TimelineSetTrackAutomationModeOp = z.infer<
  typeof timelineSetTrackAutomationModeOpSchema
>;

export const timelineWriteTrackAutomationPassOpSchema = z
  .object({
    op: z.literal("writeTrackAutomationPass"),
    trackId: nonEmptyId,
    param: nonEmptyId,
    target: timelineAutomationTargetSchema.optional(),
    pass: timelineAutomationPassSchema,
    base: finiteNumber.optional(),
    wasWrite: z.boolean().optional()
  })
  .superRefine((v, ctx) => {
    if (v.target?.kind === "device") {
      const qualified = `${v.target.deviceId}\u001f${v.target.param}`;
      if (v.param !== v.target.param && v.param !== qualified) {
        ctx.addIssue({
          code: "custom",
          message:
            "writeTrackAutomationPass device target param must match op param"
        });
      }
      return;
    }
    if (v.param !== "pan" && v.param !== "volumeDb") {
      ctx.addIssue({
        code: "custom",
        message:
          'writeTrackAutomationPass mixer target requires param "pan" or "volumeDb"'
      });
      return;
    }
    if (v.target && v.target.param !== v.param) {
      ctx.addIssue({
        code: "custom",
        message:
          "writeTrackAutomationPass mixer target param must match op param"
      });
    }
  });
export type TimelineWriteTrackAutomationPassOp = z.infer<
  typeof timelineWriteTrackAutomationPassOpSchema
>;

export const timelineSetTrackAutomationOpSchema = z.object({
  op: z.literal("setTrackAutomation"),
  trackId: nonEmptyId,
  automation: z.array(automationLane)
});
export type TimelineSetTrackAutomationOp = z.infer<
  typeof timelineSetTrackAutomationOpSchema
>;

// ── 8. Keyframe Ops (13) ────────────────────────────────────────────────────

const optionalKeyframeAtMs = nonNegativeNumber.nullable().optional();

export const timelineKeyframesInputOpSchema = z.object({
  op: z.literal("keyframes.input"),
  clipId: nonEmptyId,
  row: nonEmptyId,
  input: z.number().int(),
  value: finiteNumber,
  atMs: optionalKeyframeAtMs
});
export type TimelineKeyframesInputOp = z.infer<
  typeof timelineKeyframesInputOpSchema
>;

export const timelineKeyframesFieldOpSchema = z.object({
  op: z.literal("keyframes.field"),
  clipId: nonEmptyId,
  field: nonEmptyId,
  value: finiteNumber,
  atMs: optionalKeyframeAtMs
});
export type TimelineKeyframesFieldOp = z.infer<
  typeof timelineKeyframesFieldOpSchema
>;

export const timelineKeyframesStopwatchOpSchema = z.object({
  op: z.literal("keyframes.stopwatch"),
  clipId: nonEmptyId,
  row: nonEmptyId,
  atMs: optionalKeyframeAtMs
});
export type TimelineKeyframesStopwatchOp = z.infer<
  typeof timelineKeyframesStopwatchOpSchema
>;

export const timelineKeyframesToggleOpSchema = z.object({
  op: z.literal("keyframes.toggle"),
  clipId: nonEmptyId,
  row: nonEmptyId,
  atMs: optionalKeyframeAtMs
});
export type TimelineKeyframesToggleOp = z.infer<
  typeof timelineKeyframesToggleOpSchema
>;

export const timelineKeyframesDeleteOpSchema = z.object({
  op: z.literal("keyframes.delete"),
  clipId: nonEmptyId,
  row: nonEmptyId,
  atMs: optionalKeyframeAtMs
});
export type TimelineKeyframesDeleteOp = z.infer<
  typeof timelineKeyframesDeleteOpSchema
>;

export const timelineKeyframesKeyOpSchema = z.object({
  op: z.literal("keyframes.key"),
  clipId: nonEmptyId,
  rows: nonEmptyUniqueIdsSchema,
  atMs: nonNegativeNumber
});
export type TimelineKeyframesKeyOp = z.infer<
  typeof timelineKeyframesKeyOpSchema
>;

export const timelineKeyframesMoveOpSchema = z.object({
  op: z.literal("keyframes.move"),
  clipId: nonEmptyId,
  row: z.string().optional(),
  fromMs: nonNegativeNumber,
  toMs: nonNegativeNumber,
  atMs: optionalKeyframeAtMs
});
export type TimelineKeyframesMoveOp = z.infer<
  typeof timelineKeyframesMoveOpSchema
>;

export const timelineKeyframesEasingOpSchema = z.object({
  op: z.literal("keyframes.easing"),
  clipId: nonEmptyId,
  row: z.string().optional(),
  easing: nonEmptyId,
  atMs: nonNegativeNumber
});
export type TimelineKeyframesEasingOp = z.infer<
  typeof timelineKeyframesEasingOpSchema
>;

export const timelineKeyframesAnimationsOpSchema = z.object({
  op: z.literal("keyframes.animations"),
  clipId: nonEmptyId,
  animations: z.array(z.unknown()).nullable(),
  atMs: optionalKeyframeAtMs
});
export type TimelineKeyframesAnimationsOp = z.infer<
  typeof timelineKeyframesAnimationsOpSchema
>;

export const timelineKeyframesMoveManyOpSchema = z.object({
  op: z.literal("keyframes.moveMany"),
  clipId: nonEmptyId,
  keys: z.array(z.unknown()).min(1),
  deltaMs: finiteNumber,
  atMs: optionalKeyframeAtMs
});
export type TimelineKeyframesMoveManyOp = z.infer<
  typeof timelineKeyframesMoveManyOpSchema
>;

export const timelineKeyframesEasingManyOpSchema = z.object({
  op: z.literal("keyframes.easingMany"),
  clipId: nonEmptyId,
  keys: z.array(z.unknown()).min(1),
  easing: nonEmptyId,
  atMs: optionalKeyframeAtMs
});
export type TimelineKeyframesEasingManyOp = z.infer<
  typeof timelineKeyframesEasingManyOpSchema
>;

export const timelineKeyframesDeleteManyOpSchema = z.object({
  op: z.literal("keyframes.deleteMany"),
  clipId: nonEmptyId,
  keys: z.array(z.unknown()).min(1),
  atMs: optionalKeyframeAtMs
});
export type TimelineKeyframesDeleteManyOp = z.infer<
  typeof timelineKeyframesDeleteManyOpSchema
>;

export const timelineKeyframesBypassOpSchema = z.object({
  op: z.literal("keyframes.bypass"),
  clipId: nonEmptyId,
  group: nonEmptyId,
  enabled: z.boolean(),
  atMs: optionalKeyframeAtMs
});
export type TimelineKeyframesBypassOp = z.infer<
  typeof timelineKeyframesBypassOpSchema
>;

// ── 9. MIDI Ops (9) ─────────────────────────────────────────────────────────

export const timelineMidiSetNotesOpSchema = z.object({
  op: z.literal("midi.setNotes"),
  clipId: nonEmptyId,
  notes: z.array(z.unknown())
});
export type TimelineMidiSetNotesOp = z.infer<
  typeof timelineMidiSetNotesOpSchema
>;

export const timelineMidiSetControllersOpSchema = z.object({
  op: z.literal("midi.setControllers"),
  clipId: nonEmptyId,
  controllers: z.array(z.unknown())
});
export type TimelineMidiSetControllersOp = z.infer<
  typeof timelineMidiSetControllersOpSchema
>;

export const timelineMidiSetEventsOpSchema = z.object({
  op: z.literal("midi.setEvents"),
  clipId: nonEmptyId,
  notes: z.array(z.unknown()),
  controllers: z.array(z.unknown())
});
export type TimelineMidiSetEventsOp = z.infer<
  typeof timelineMidiSetEventsOpSchema
>;

export const timelineMidiMoveNotesOpSchema = z
  .object({
    op: z.literal("midi.moveNotes"),
    clipId: nonEmptyId,
    notes: z.array(z.unknown()).optional(),
    noteIds: nonEmptyUniqueIdsSchema.optional(),
    deltaTick: finiteNumber.optional(),
    deltaPitch: finiteNumber.optional()
  })
  .superRefine((v, ctx) => {
    if (v.notes !== undefined) {
      if (
        v.noteIds !== undefined ||
        v.deltaTick !== undefined ||
        v.deltaPitch !== undefined
      ) {
        ctx.addIssue({
          code: "custom",
          message:
            "midi.moveNotes with notes forbids noteIds, deltaTick, and deltaPitch"
        });
      }
      return;
    }
    if (
      !v.noteIds ||
      v.deltaTick === undefined ||
      v.deltaPitch === undefined
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "midi.moveNotes requires either notes or (noteIds, deltaTick, deltaPitch)"
      });
    }
  });
export type TimelineMidiMoveNotesOp = z.infer<
  typeof timelineMidiMoveNotesOpSchema
>;

export const timelineMidiResizeNotesOpSchema = z
  .object({
    op: z.literal("midi.resizeNotes"),
    clipId: nonEmptyId,
    notes: z.array(z.unknown()).optional(),
    noteIds: nonEmptyUniqueIdsSchema.optional(),
    deltaTick: finiteNumber.optional(),
    minTick: positiveNumber.optional()
  })
  .superRefine((v, ctx) => {
    if (v.notes !== undefined) {
      if (
        v.noteIds !== undefined ||
        v.deltaTick !== undefined ||
        v.minTick !== undefined
      ) {
        ctx.addIssue({
          code: "custom",
          message:
            "midi.resizeNotes with notes forbids noteIds, deltaTick, and minTick"
        });
      }
      return;
    }
    if (!v.noteIds || v.deltaTick === undefined || v.minTick === undefined) {
      ctx.addIssue({
        code: "custom",
        message:
          "midi.resizeNotes requires either notes or (noteIds, deltaTick, minTick)"
      });
    }
  });
export type TimelineMidiResizeNotesOp = z.infer<
  typeof timelineMidiResizeNotesOpSchema
>;

export const timelineMidiSetNoteVelocitiesOpSchema = z.object({
  op: z.literal("midi.setNoteVelocities"),
  clipId: nonEmptyId,
  notes: z.array(z.unknown())
});
export type TimelineMidiSetNoteVelocitiesOp = z.infer<
  typeof timelineMidiSetNoteVelocitiesOpSchema
>;

export const timelineMidiAddNotesOpSchema = z.object({
  op: z.literal("midi.addNotes"),
  clipId: nonEmptyId,
  notes: z.array(z.unknown())
});
export type TimelineMidiAddNotesOp = z.infer<
  typeof timelineMidiAddNotesOpSchema
>;

export const timelineMidiRemoveNotesOpSchema = z.object({
  op: z.literal("midi.removeNotes"),
  clipId: nonEmptyId,
  noteIds: nonEmptyUniqueIdsSchema
});
export type TimelineMidiRemoveNotesOp = z.infer<
  typeof timelineMidiRemoveNotesOpSchema
>;

export const timelineMidiPatchNotesOpSchema = z.object({
  op: z.literal("midi.patchNotes"),
  clipId: nonEmptyId,
  notes: z.array(z.unknown()),
  noteIds: uniqueIdsSchema.optional(),
  addedNotes: z.array(z.unknown()).optional()
});
export type TimelineMidiPatchNotesOp = z.infer<
  typeof timelineMidiPatchNotesOpSchema
>;

// ── 10. Clipboard Ops (6) ───────────────────────────────────────────────────

function hasUniqueClipIds(clips: readonly { id: string }[]): boolean {
  return hasUniqueStrings(clips.map((c) => c.id));
}

export const timelinePasteOpSchema = z.object({
  op: z.literal("paste"),
  clips: z
    .array(timelineClipboardClipSchema)
    .min(1)
    .refine(hasUniqueClipIds, { message: "Clipboard clip IDs must be unique" }),
  atMs: nonNegativeNumber,
  mode: timelineDropModeSchema.optional(),
  untargetedTrackIds: uniqueIdsSchema.optional(),
  syncLockOffTrackIds: uniqueIdsSchema.optional()
});
export type TimelinePasteOp = z.infer<typeof timelinePasteOpSchema>;

export const timelinePasteInsertOpSchema = z.object({
  op: z.literal("pasteInsert"),
  clips: z
    .array(timelineClipboardClipSchema)
    .min(1)
    .refine(hasUniqueClipIds, { message: "Clipboard clip IDs must be unique" }),
  atMs: nonNegativeNumber,
  mode: timelineDropModeSchema.optional(),
  untargetedTrackIds: uniqueIdsSchema.optional(),
  syncLockOffTrackIds: uniqueIdsSchema.optional()
});
export type TimelinePasteInsertOp = z.infer<typeof timelinePasteInsertOpSchema>;

export const timelinePasteAttributesOpSchema = z.object({
  op: z.literal("pasteAttributes"),
  selectedIds: nonEmptyUniqueIdsSchema,
  source: z
    .record(z.string(), z.unknown())
    .refine((obj) => Object.keys(obj).length > 0, {
      message: "pasteAttributes source must not be empty"
    }),
  groups: nonEmptyUniqueIdsSchema
});
export type TimelinePasteAttributesOp = z.infer<
  typeof timelinePasteAttributesOpSchema
>;

export const timelineDuplicateOpSchema = z
  .object({
    op: z.literal("duplicate"),
    clipId: nonEmptyId.optional(),
    selectedIds: nonEmptyUniqueIdsSchema.optional(),
    mode: timelineDropModeSchema.optional(),
    offsetMs: finiteNumber.optional(),
    ...targetingFieldsShape
  })
  .superRefine((v, ctx) => validateSelection(v, ctx, "duplicate"));
export type TimelineDuplicateOp = z.infer<typeof timelineDuplicateOpSchema>;

export const timelineDuplicateWithGapOpSchema = z
  .object({
    op: z.literal("duplicateWithGap"),
    clipId: nonEmptyId.optional(),
    selectedIds: nonEmptyUniqueIdsSchema.optional(),
    mode: timelineDropModeSchema.optional(),
    ...targetingFieldsShape
  })
  .superRefine((v, ctx) => validateSelection(v, ctx, "duplicateWithGap"));
export type TimelineDuplicateWithGapOp = z.infer<
  typeof timelineDuplicateWithGapOpSchema
>;

export const timelineAltDragCopyOpSchema = z
  .object({
    op: z.literal("altDragCopy"),
    clipId: nonEmptyId,
    selectedIds: nonEmptyUniqueIdsSchema.optional(),
    mode: timelineDropModeSchema.optional(),
    deltaMs: finiteNumber,
    toTrackId: z.string().optional(),
    ...targetingFieldsShape
  })
  .superRefine((v, ctx) => validateSelection(v, ctx, "altDragCopy"));
export type TimelineAltDragCopyOp = z.infer<typeof timelineAltDragCopyOpSchema>;

// ── 11. Transcription, Subtitles & Transcript Ops (3) ───────────────────────

export const timelineApplyTranscriptionOpSchema = z
  .object({
    op: z.literal("assist.applyTranscription"),
    clipId: nonEmptyId,
    expectedClip: z.looseObject({
      id: nonEmptyId,
      currentAssetId: nonEmptyId
    }),
    words: z.array(timelineTranscriptionWordSchema)
  })
  .refine((v) => v.expectedClip.id === v.clipId, {
    message: "assist.applyTranscription expectedClip.id must equal clipId"
  });
export type TimelineApplyTranscriptionOp = z.infer<
  typeof timelineApplyTranscriptionOpSchema
>;

export const timelineSetTranscriptOpSchema = z.object({
  op: z.literal("setTranscript"),
  transcript: z.array(transcriptLine),
  scriptEnabled: z.boolean().optional()
});
export type TimelineSetTranscriptOp = z.infer<
  typeof timelineSetTranscriptOpSchema
>;

export const timelineSetClipCaptionOpSchema = z.object({
  op: z.literal("setClipCaption"),
  clipId: nonEmptyId,
  caption: clipCaption.nullable()
});
export type TimelineSetClipCaptionOp = z.infer<
  typeof timelineSetClipCaptionOpSchema
>;

// ── 12. Clip CRUD, Speed, Time-Remap, Transform, Crop, Mask & Merge Ops (9) ─

export const timelineAddClipOpSchema = z.object({
  op: z.literal("addClip"),
  clip: z.looseObject({
    id: nonEmptyId.optional(),
    trackId: nonEmptyId,
    startMs: nonNegativeNumber,
    durationMs: nonNegativeNumber
  })
});
export type TimelineAddClipOp = z.infer<typeof timelineAddClipOpSchema>;

export const timelineAddClipsOpSchema = z.object({
  op: z.literal("addClips"),
  clips: z
    .array(
      z.looseObject({
        id: nonEmptyId.optional(),
        trackId: nonEmptyId,
        startMs: nonNegativeNumber,
        durationMs: nonNegativeNumber
      })
    )
    .min(1)
});
export type TimelineAddClipsOp = z.infer<typeof timelineAddClipsOpSchema>;

export const timelinePatchClipOpSchema = z.object({
  op: z.literal("patchClip"),
  clipId: nonEmptyId,
  patch: z
    .record(z.string(), z.unknown())
    .refine((obj) => Object.keys(obj).length > 0, {
      message: "patchClip patch must not be empty"
    })
});
export type TimelinePatchClipOp = z.infer<typeof timelinePatchClipOpSchema>;

export const timelineMergeClipsAtOpSchema = z.object({
  op: z.literal("mergeClipsAt"),
  timeMs: nonNegativeNumber
});
export type TimelineMergeClipsAtOp = z.infer<
  typeof timelineMergeClipsAtOpSchema
>;

export const timelineSetClipSpeedOpSchema = z.object({
  op: z.literal("setClipSpeed"),
  clipId: nonEmptyId,
  speedMultiplier: positiveNumber,
  ripple: z.boolean().optional(),
  linked: z.boolean().optional(),
  syncLockOffTrackIds: uniqueIdsSchema.optional()
});
export type TimelineSetClipSpeedOp = z.infer<
  typeof timelineSetClipSpeedOpSchema
>;

export const timelineSetClipTimeRemapOpSchema = z.object({
  op: z.literal("setClipTimeRemap"),
  clipId: nonEmptyId,
  timeRemap: clipTimeRemap.nullable()
});
export type TimelineSetClipTimeRemapOp = z.infer<
  typeof timelineSetClipTimeRemapOpSchema
>;

export const timelineSetClipTransformOpSchema = z.object({
  op: z.literal("setClipTransform"),
  clipId: nonEmptyId,
  transform: clipTransform.nullable()
});
export type TimelineSetClipTransformOp = z.infer<
  typeof timelineSetClipTransformOpSchema
>;

export const timelineSetClipCropOpSchema = z.object({
  op: z.literal("setClipCrop"),
  clipId: nonEmptyId,
  crop: clipCrop.nullable()
});
export type TimelineSetClipCropOp = z.infer<typeof timelineSetClipCropOpSchema>;

export const timelineSetClipMaskOpSchema = z.object({
  op: z.literal("setClipMask"),
  clipId: nonEmptyId,
  mask: clipMask.nullable()
});
export type TimelineSetClipMaskOp = z.infer<typeof timelineSetClipMaskOpSchema>;

// ── 13. Audio, Mixer, Music, Tempo, Step-Patterns & Chords Ops (10) ─────────

export const timelineSetClipsGainOpSchema = z.object({
  op: z.literal("setClipsGain"),
  clipIds: nonEmptyUniqueIdsSchema,
  db: finiteNumber,
  mode: z.enum(["set", "adjust"])
});
export type TimelineSetClipsGainOp = z.infer<
  typeof timelineSetClipsGainOpSchema
>;

export const timelineSetTrackMixerOpSchema = z
  .object({
    op: z.literal("setTrackMixer"),
    trackId: nonEmptyId,
    volumeDb: finiteNumber.optional(),
    pan: finiteNumber.optional()
  })
  .refine((v) => v.volumeDb !== undefined || v.pan !== undefined, {
    message: "setTrackMixer requires volumeDb or pan"
  });
export type TimelineSetTrackMixerOp = z.infer<
  typeof timelineSetTrackMixerOpSchema
>;

export const timelineSetTrackEffectsOpSchema = z.object({
  op: z.literal("setTrackEffects"),
  trackId: nonEmptyId,
  effects: z.array(trackEffect)
});
export type TimelineSetTrackEffectsOp = z.infer<
  typeof timelineSetTrackEffectsOpSchema
>;

export const timelineSetTrackInstrumentOpSchema = z.object({
  op: z.literal("setTrackInstrument"),
  trackId: nonEmptyId,
  instrument: midiInstrument
});
export type TimelineSetTrackInstrumentOp = z.infer<
  typeof timelineSetTrackInstrumentOpSchema
>;

export const timelineSetTrackChordsOpSchema = z.object({
  op: z.literal("setTrackChords"),
  trackId: nonEmptyId,
  chords: z.array(timelineChord)
});
export type TimelineSetTrackChordsOp = z.infer<
  typeof timelineSetTrackChordsOpSchema
>;

export const timelineSetTrackFoldersOpSchema = z.object({
  op: z.literal("setTrackFolders"),
  trackFolders: z.array(timelineTrackFolder)
});
export type TimelineSetTrackFoldersOp = z.infer<
  typeof timelineSetTrackFoldersOpSchema
>;

export const timelineSetClipStepPatternOpSchema = z.object({
  op: z.literal("setClipStepPattern"),
  clipId: nonEmptyId,
  stepPattern: stepPattern.nullable()
});
export type TimelineSetClipStepPatternOp = z.infer<
  typeof timelineSetClipStepPatternOpSchema
>;

export const timelineSetMasterChannelOpSchema = z.object({
  op: z.literal("setMasterChannel"),
  master: timelineMasterChannel.nullable()
});
export type TimelineSetMasterChannelOp = z.infer<
  typeof timelineSetMasterChannelOpSchema
>;

export const timelineSetTempoOpSchema = z.object({
  op: z.literal("setTempo"),
  tempo: timelineTempo,
  rescaleMidi: z.boolean().optional()
});
export type TimelineSetTempoOp = z.infer<typeof timelineSetTempoOpSchema>;

export const timelineSetMusicOpSchema = z.object({
  op: z.literal("setMusic"),
  music: timelineMusic.nullable()
});
export type TimelineSetMusicOp = z.infer<typeof timelineSetMusicOpSchema>;

// ── 14. Metadata & Escape-Hatch Ops (2) ─────────────────────────────────────

export const timelineSetTimelineMetaOpSchema = z.object({
  op: z.literal("setTimelineMeta"),
  name: z.string().optional(),
  fps: positiveNumber.optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  durationMs: nonNegativeNumber.optional(),
  dropFrame: z.boolean().optional(),
  scriptEnabled: z.boolean().optional(),
  workingColorSpaceVersion: z.number().int().positive().optional(),
  templateId: z.string().nullable().optional(),
  setup: timelineSetup.nullable().optional(),
  camera2d: z.record(z.string(), z.unknown()).nullable().optional()
});
export type TimelineSetTimelineMetaOp = z.infer<
  typeof timelineSetTimelineMetaOpSchema
>;

export const timelineReplaceOpSchema = z.object({
  op: z.literal("replaceTimeline"),
  document: timelineDocument,
  name: z.string().optional()
});
export type TimelineReplaceOp = z.infer<typeof timelineReplaceOpSchema>;

// ── Canonical Discriminated Union (90 ops) ──────────────────────────────────

export const TIMELINE_OP_NAMES = [
  // CommandCatalogue.h (61 canonical commands)
  "moveClips",
  "trimClip",
  "rippleTrimClip",
  "splitClips",
  "deleteClips",
  "rippleDeleteClips",
  "resolveDropAction",
  "rollClipEdge",
  "rateStretchClip",
  "slideClip",
  "slipClip",
  "closeGapAt",
  "removeRange",
  "groupClips",
  "ungroupClips",
  "createTrack",
  "setTrack",
  "duplicateTrack",
  "removeTrack",
  "addTextOnTop",
  "reorderTracks",
  "setClipTransition",
  "setTransitionDuration",
  "removeTransition",
  "frameHold.add",
  "frameHold.insertSegment",
  "frameHold.options",
  "markers.add",
  "markers.update",
  "markers.remove",
  "setTrackAutomationMode",
  "writeTrackAutomationPass",
  "keyframes.input",
  "keyframes.field",
  "keyframes.stopwatch",
  "keyframes.toggle",
  "keyframes.delete",
  "keyframes.key",
  "keyframes.move",
  "keyframes.easing",
  "keyframes.animations",
  "keyframes.moveMany",
  "keyframes.easingMany",
  "keyframes.deleteMany",
  "keyframes.bypass",
  "midi.setNotes",
  "midi.setControllers",
  "midi.setEvents",
  "midi.moveNotes",
  "midi.resizeNotes",
  "midi.setNoteVelocities",
  "midi.addNotes",
  "midi.removeNotes",
  "midi.patchNotes",
  "paste",
  "pasteInsert",
  "pasteAttributes",
  "duplicate",
  "duplicateWithGap",
  "altDragCopy",
  "assist.applyTranscription",
  // Extended TimelineStore & document authoring ops (29)
  "addClip",
  "addClips",
  "patchClip",
  "linkClips",
  "unlinkClips",
  "mergeClipsAt",
  "applyFades",
  "clearFades",
  "applyAudioCrossfades",
  "setClipSpeed",
  "setClipTimeRemap",
  "setClipTransform",
  "setClipCrop",
  "setClipMask",
  "setClipsGain",
  "setTrackMixer",
  "setTrackEffects",
  "setTrackInstrument",
  "setTrackAutomation",
  "setTrackChords",
  "setTrackFolders",
  "setClipStepPattern",
  "setMasterChannel",
  "setTempo",
  "setMusic",
  "setTranscript",
  "setClipCaption",
  "setTimelineMeta",
  "replaceTimeline"
] as const;

export type TimelineOpName = (typeof TIMELINE_OP_NAMES)[number];

export const timelineOperationSchema = z.discriminatedUnion("op", [
  timelineMoveClipsOpSchema,
  timelineTrimClipOpSchema,
  timelineRippleTrimClipOpSchema,
  timelineSplitClipsOpSchema,
  timelineDeleteClipsOpSchema,
  timelineRippleDeleteClipsOpSchema,
  timelineResolveDropActionOpSchema,
  timelineRollClipEdgeOpSchema,
  timelineRateStretchClipOpSchema,
  timelineSlideClipOpSchema,
  timelineSlipClipOpSchema,
  timelineCloseGapAtOpSchema,
  timelineRemoveRangeOpSchema,
  timelineGroupClipsOpSchema,
  timelineUngroupClipsOpSchema,
  timelineCreateTrackOpSchema,
  timelineSetTrackOpSchema,
  timelineDuplicateTrackOpSchema,
  timelineRemoveTrackOpSchema,
  timelineAddTextOnTopOpSchema,
  timelineReorderTracksOpSchema,
  timelineSetClipTransitionOpSchema,
  timelineSetTransitionDurationOpSchema,
  timelineRemoveTransitionOpSchema,
  timelineFrameHoldAddOpSchema,
  timelineFrameHoldInsertSegmentOpSchema,
  timelineFrameHoldOptionsOpSchema,
  timelineMarkersAddOpSchema,
  timelineMarkersUpdateOpSchema,
  timelineMarkersRemoveOpSchema,
  timelineSetTrackAutomationModeOpSchema,
  timelineWriteTrackAutomationPassOpSchema,
  timelineKeyframesInputOpSchema,
  timelineKeyframesFieldOpSchema,
  timelineKeyframesStopwatchOpSchema,
  timelineKeyframesToggleOpSchema,
  timelineKeyframesDeleteOpSchema,
  timelineKeyframesKeyOpSchema,
  timelineKeyframesMoveOpSchema,
  timelineKeyframesEasingOpSchema,
  timelineKeyframesAnimationsOpSchema,
  timelineKeyframesMoveManyOpSchema,
  timelineKeyframesEasingManyOpSchema,
  timelineKeyframesDeleteManyOpSchema,
  timelineKeyframesBypassOpSchema,
  timelineMidiSetNotesOpSchema,
  timelineMidiSetControllersOpSchema,
  timelineMidiSetEventsOpSchema,
  timelineMidiMoveNotesOpSchema,
  timelineMidiResizeNotesOpSchema,
  timelineMidiSetNoteVelocitiesOpSchema,
  timelineMidiAddNotesOpSchema,
  timelineMidiRemoveNotesOpSchema,
  timelineMidiPatchNotesOpSchema,
  timelinePasteOpSchema,
  timelinePasteInsertOpSchema,
  timelinePasteAttributesOpSchema,
  timelineDuplicateOpSchema,
  timelineDuplicateWithGapOpSchema,
  timelineAltDragCopyOpSchema,
  timelineApplyTranscriptionOpSchema,
  timelineAddClipOpSchema,
  timelineAddClipsOpSchema,
  timelinePatchClipOpSchema,
  timelineLinkClipsOpSchema,
  timelineUnlinkClipsOpSchema,
  timelineMergeClipsAtOpSchema,
  timelineApplyFadesOpSchema,
  timelineClearFadesOpSchema,
  timelineApplyAudioCrossfadesOpSchema,
  timelineSetClipSpeedOpSchema,
  timelineSetClipTimeRemapOpSchema,
  timelineSetClipTransformOpSchema,
  timelineSetClipCropOpSchema,
  timelineSetClipMaskOpSchema,
  timelineSetClipsGainOpSchema,
  timelineSetTrackMixerOpSchema,
  timelineSetTrackEffectsOpSchema,
  timelineSetTrackInstrumentOpSchema,
  timelineSetTrackAutomationOpSchema,
  timelineSetTrackChordsOpSchema,
  timelineSetTrackFoldersOpSchema,
  timelineSetClipStepPatternOpSchema,
  timelineSetMasterChannelOpSchema,
  timelineSetTempoOpSchema,
  timelineSetMusicOpSchema,
  timelineSetTranscriptOpSchema,
  timelineSetClipCaptionOpSchema,
  timelineSetTimelineMetaOpSchema,
  timelineReplaceOpSchema
]);

export type TimelineOperation = z.infer<typeof timelineOperationSchema>;

// ── TimelineMutationDomain & Disjoint-Domain Rebase Classification ──────────

export const TIMELINE_MUTATION_DOMAINS = [
  "markers",
  "clips",
  "tracks",
  "meta",
  "global"
] as const;

export const timelineMutationDomainSchema = z.enum(TIMELINE_MUTATION_DOMAINS);
export type TimelineMutationDomain = z.infer<
  typeof timelineMutationDomainSchema
>;

export const TIMELINE_OP_DOMAINS: Readonly<
  Record<TimelineOpName, TimelineMutationDomain>
> = {
  // Markers domain
  "markers.add": "markers",
  "markers.update": "markers",
  "markers.remove": "markers",
  // Clips domain
  moveClips: "clips",
  trimClip: "clips",
  rippleTrimClip: "clips",
  splitClips: "clips",
  deleteClips: "clips",
  rippleDeleteClips: "clips",
  resolveDropAction: "clips",
  rollClipEdge: "clips",
  rateStretchClip: "clips",
  slideClip: "clips",
  slipClip: "clips",
  closeGapAt: "clips",
  removeRange: "clips",
  groupClips: "clips",
  ungroupClips: "clips",
  setClipTransition: "clips",
  setTransitionDuration: "clips",
  removeTransition: "clips",
  "frameHold.add": "clips",
  "frameHold.insertSegment": "clips",
  "frameHold.options": "clips",
  "keyframes.input": "clips",
  "keyframes.field": "clips",
  "keyframes.stopwatch": "clips",
  "keyframes.toggle": "clips",
  "keyframes.delete": "clips",
  "keyframes.key": "clips",
  "keyframes.move": "clips",
  "keyframes.easing": "clips",
  "keyframes.animations": "clips",
  "keyframes.moveMany": "clips",
  "keyframes.easingMany": "clips",
  "keyframes.deleteMany": "clips",
  "keyframes.bypass": "clips",
  "midi.setNotes": "clips",
  "midi.setControllers": "clips",
  "midi.setEvents": "clips",
  "midi.moveNotes": "clips",
  "midi.resizeNotes": "clips",
  "midi.setNoteVelocities": "clips",
  "midi.addNotes": "clips",
  "midi.removeNotes": "clips",
  "midi.patchNotes": "clips",
  paste: "clips",
  pasteInsert: "clips",
  pasteAttributes: "clips",
  duplicate: "clips",
  duplicateWithGap: "clips",
  altDragCopy: "clips",
  "assist.applyTranscription": "clips",
  addClip: "clips",
  addClips: "clips",
  patchClip: "clips",
  linkClips: "clips",
  unlinkClips: "clips",
  mergeClipsAt: "clips",
  applyFades: "clips",
  clearFades: "clips",
  applyAudioCrossfades: "clips",
  setClipSpeed: "clips",
  setClipTimeRemap: "clips",
  setClipTransform: "clips",
  setClipCrop: "clips",
  setClipMask: "clips",
  setClipsGain: "clips",
  setClipStepPattern: "clips",
  setClipCaption: "clips",
  // Tracks domain
  createTrack: "tracks",
  setTrack: "tracks",
  reorderTracks: "tracks",
  setTrackAutomationMode: "tracks",
  writeTrackAutomationPass: "tracks",
  setTrackMixer: "tracks",
  setTrackEffects: "tracks",
  setTrackInstrument: "tracks",
  setTrackAutomation: "tracks",
  setTrackChords: "tracks",
  setTrackFolders: "tracks",
  // Meta domain
  setMasterChannel: "meta",
  setMusic: "meta",
  setTranscript: "meta",
  setTimelineMeta: "meta",
  // Global domain (spans tracks + clips, or replaces whole document)
  duplicateTrack: "global",
  removeTrack: "global",
  addTextOnTop: "global",
  setTempo: "global",
  replaceTimeline: "global"
};

/** Classify a timeline operation name into its `TimelineMutationDomain`. */
export function classifyTimelineOpDomain(opName: string): TimelineMutationDomain {
  if (opName in TIMELINE_OP_DOMAINS) {
    return TIMELINE_OP_DOMAINS[opName as TimelineOpName];
  }
  return "global";
}

/**
 * Whether two timeline mutation domains are proven disjoint for
 * `allowIndependent: true` rebase (D3 §2, Testing Decisions §1:
 * disjoint `markers` vs `clips` rebase cleanly; overlapping or wider
 * domains reject with `revision_conflict`).
 */
export function areTimelineDomainsIndependent(
  a: TimelineMutationDomain,
  b: TimelineMutationDomain
): boolean {
  return (
    (a === "markers" && b === "clips") || (a === "clips" && b === "markers")
  );
}

// ── TimelineDocumentDelta (matches `native/timeline/src/documentservice/Delta.h`) ─

export const timelineInsertedClipSchema = z.object({
  index: z.number().int().nonnegative(),
  clip: z.record(z.string(), z.unknown())
});
export type TimelineInsertedClip = z.infer<typeof timelineInsertedClipSchema>;

export const timelineInsertedTrackSchema = z.object({
  index: z.number().int().nonnegative(),
  track: z.record(z.string(), z.unknown())
});
export type TimelineInsertedTrack = z.infer<typeof timelineInsertedTrackSchema>;

export const timelineInsertedMarkerSchema = z.object({
  index: z.number().int().nonnegative(),
  marker: z.record(z.string(), z.unknown())
});
export type TimelineInsertedMarker = z.infer<
  typeof timelineInsertedMarkerSchema
>;

export const timelineInsertedMediaTrackSchema = z.object({
  index: z.number().int().nonnegative(),
  mediaTrack: z.record(z.string(), z.unknown())
});
export type TimelineInsertedMediaTrack = z.infer<
  typeof timelineInsertedMediaTrackSchema
>;

export const timelineTrackRowDeltaSchema = z.object({
  removed: z.array(z.string()),
  inserted: z.array(timelineInsertedTrackSchema),
  order: z.array(z.string()).optional(),
  present: z.boolean().optional()
});
export type TimelineTrackRowDelta = z.infer<typeof timelineTrackRowDeltaSchema>;

export const timelineMarkerRowDeltaSchema = z.object({
  removed: z.array(z.string()),
  inserted: z.array(timelineInsertedMarkerSchema),
  order: z.array(z.string()).optional(),
  present: z.boolean().optional()
});
export type TimelineMarkerRowDelta = z.infer<
  typeof timelineMarkerRowDeltaSchema
>;

export const timelineMediaTrackRowDeltaSchema = z.object({
  removed: z.array(z.string()),
  inserted: z.array(timelineInsertedMediaTrackSchema),
  order: z.array(z.string()).optional(),
  present: z.boolean().optional()
});
export type TimelineMediaTrackRowDelta = z.infer<
  typeof timelineMediaTrackRowDeltaSchema
>;

export const timelineMetadataDeltaSchema = z.object({
  set: z.record(z.string(), z.unknown()),
  unset: z.array(z.string())
});
export type TimelineMetadataDelta = z.infer<typeof timelineMetadataDeltaSchema>;

/**
 * Structured incremental delta emitted for `timeline` live mutations.
 * Mirrors `native/timeline/src/documentservice/Delta.h` (`documentDelta`)
 * with the canonical `kind: "timeline"` discriminator.
 */
export const timelineDocumentDeltaSchema = z.object({
  kind: z.literal("timeline"),
  removed: z.array(z.string()).optional(),
  inserted: z.array(timelineInsertedClipSchema).optional(),
  clipOrder: z.array(z.string()).optional(),
  clipsPresent: z.boolean().optional(),
  tracks: timelineTrackRowDeltaSchema.optional(),
  markers: timelineMarkerRowDeltaSchema.optional(),
  mediaTracks: timelineMediaTrackRowDeltaSchema.optional(),
  metadata: timelineMetadataDeltaSchema.optional()
});
export type TimelineDocumentDelta = z.infer<typeof timelineDocumentDeltaSchema>;

/** Classify an emitted `TimelineDocumentDelta` into its `TimelineMutationDomain`. */
export function classifyTimelineDeltaDomain(
  delta: TimelineDocumentDelta
): TimelineMutationDomain {
  const hasClips =
    (delta.removed !== undefined && delta.removed.length > 0) ||
    (delta.inserted !== undefined && delta.inserted.length > 0) ||
    (delta.clipOrder !== undefined && delta.clipOrder.length > 0) ||
    delta.clipsPresent !== undefined;
  const hasTracks = delta.tracks !== undefined;
  const hasMarkers = delta.markers !== undefined;
  const hasMeta =
    delta.metadata !== undefined || delta.mediaTracks !== undefined;

  const touchedCount =
    Number(hasClips) + Number(hasTracks) + Number(hasMarkers) + Number(hasMeta);
  if (touchedCount === 0) {
    return "meta";
  }
  if (touchedCount > 1) {
    return "global";
  }
  if (hasMarkers) return "markers";
  if (hasClips) return "clips";
  if (hasTracks) return "tracks";
  return "meta";
}
