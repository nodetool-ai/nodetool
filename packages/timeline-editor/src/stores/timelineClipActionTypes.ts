import type {
  AnimatedProperty,
  DropMode,
  ShotTakeMedia,
  TimelineClip,
  TimelineMarker,
  ClipAnimation,
  TranscriptLine,
  ReframeMode
} from "@nodetool-ai/timeline";
import type { Asset } from "@nodetool-ai/protocol";
import type {
  BakeAudioAnimationBody,
  BakeAudioAnimationResult,
  IsolateSubjectResult
} from "../services.js";
import type { PasteAttributeGroup } from "./pasteAttributes.js";
import type {
  IsolateSubjectOptions,
  PendingUserResolution,
  TimelineMarkerInput
} from "./timelineTypes.js";

export interface TimelineClipActions {
  // ── Clip mutations ───────────────────────────────────────────────────────

  /**
   * Move one clip by `deltaMs` and optionally reassign to a different track.
   * Snap candidates are computed from all clip boundaries + playhead + 1-s ticks.
   */
  moveClip: (
    clipId: string,
    deltaMs: number,
    toTrackId?: string,
    snapCandidates?: number[],
    msPerPx?: number,
    disableSnap?: boolean
  ) => void;

  /**
   * Move all currently-selected clips together by `deltaMs`.
   * Individual clips are snapped independently; toTrackId only applies to the
   * primary (pointer) clip — others maintain relative track positions.
   */
  moveSelectedClips: (
    primaryClipId: string,
    selectedIds: Set<string>,
    deltaMs: number,
    toTrackId?: string,
    snapCandidates?: number[],
    msPerPx?: number,
    disableSnap?: boolean
  ) => void;

  /**
   * Trim the start or end of a clip.
   * Throws (and no-ops) if the result would produce a non-positive duration.
   */
  trimClipStart: (clipId: string, deltaMs: number) => void;
  trimClipEnd: (
    clipId: string,
    deltaMs: number,
    maxSourceDurationMs?: number
  ) => void;

  /**
   * Region loop (CE3): extend a midi or audio clip to end at `endMs` and
   * repeat its window until then. The window is the clip's current loop
   * length, or its whole length when it does not loop yet. An end at or
   * before the window's end removes the loop. A drag passes `windowMs`, the
   * window it started with, so shrinking and growing again keeps it. Invalid
   * input no-ops.
   */
  loopClipToEnd: (clipId: string, endMs: number, windowMs?: number) => void;

  /**
   * Trim an edge and ripple: every clip on an unlocked track that started at
   * or after the clip's old end moves by the change in duration. Same delta
   * convention as trimClipStart/trimClipEnd. A start-edge ripple keeps the
   * clip parked at its startMs. Invalid trims no-op.
   */
  rippleTrimClipStart: (clipId: string, deltaMs: number) => void;
  rippleTrimClipEnd: (
    clipId: string,
    deltaMs: number,
    maxSourceDurationMs?: number
  ) => void;

  /**
   * Roll the cut on one edge of a clip: the neighbour across the cut gives up
   * what this clip gains. Positive delta moves the cut later. No-ops when the
   * edge has no neighbour or either side runs out of source.
   */
  rollClipEdge: (
    clipId: string,
    edge: "start" | "end",
    deltaMs: number,
    /**
     * Source length of the clip left of the cut, whose end grows when the
     * cut rolls later: `clipId` for "end", its neighbour for "start".
     */
    sourceDurationMs?: number
  ) => void;

  /** Delete the selection and close the time it covered on unlocked tracks. */
  rippleDeleteSelected: (selectedIds: Set<string>) => void;

  /**
   * Remove the span [startMs, endMs) from every targeted track: clips across
   * either edge are cut there and the pieces inside are deleted. Premiere's
   * Lift leaves the gap (`ripple` false); Extract closes it, pulling every
   * later clip on a sync-locked track left by the span (`ripple` true).
   * Linked partners are cut with their clip. One undo entry.
   */
  removeRange: (startMs: number, endMs: number, ripple: boolean) => void;

  /**
   * Cut every clip that crosses any of `atMs`, linked partners included, in
   * one write and so one undo entry. A locked clip, or one that cannot be cut,
   * stays whole.
   */
  splitClipsAtTimes: (atMs: number[]) => {
    skipped: Array<{ id: string; name: string }>;
  };

  /** Close the empty stretch on `trackId` containing `timeMs`. */
  closeGapAt: (trackId: string, timeMs: number) => void;

  /**
   * Settle a finished drop: overwrite what the moved clips cover, insert and
   * push everything right, or leave the overlap for the renderer.
   */
  resolveDrop: (movedIds: ReadonlySet<string>, mode: DropMode) => void;

  /**
   * Transient drag preview helpers (never committed to live session or undo
   * stack until `commitClipDragPreview` runs on pointer-up).
   */
  updateClipDragPreview: (
    primaryClipId: string,
    selectedIds: ReadonlySet<string>,
    deltaMs: number,
    toTrackId?: string,
    copiedClips?: readonly TimelineClip[]
  ) => void;
  commitClipDragPreview: (
    primaryClipId: string,
    selectedIds: ReadonlySet<string>,
    deltaMs: number,
    toTrackId: string | undefined,
    dropMode: DropMode,
    copiedClips?: readonly TimelineClip[]
  ) => void;
  cancelClipDragPreview: () => void;

  /**
   * Cross-fade into each clip: its abutting predecessor is extended under it
   * by the transition length so the dissolve has two pictures. A clip that
   * already carries a transition keeps its type. One undo step.
   */
  applyDefaultTransition: (
    clipIds: ReadonlySet<string>,
    durationMs?: number
  ) => void;
  /** Ramps both ends of every audible clip in `clipIds` in and out. */
  applyFades: (clipIds: ReadonlySet<string>, durationMs?: number) => void;
  /** Remove both fades from the unlocked clips among `clipIds`. */
  clearFades: (clipIds: ReadonlySet<string>) => void;
  /**
   * Premiere's default audio transition: a constant power cross-fade at each
   * edit of the unlocked audio clips among `clipIds`. See
   * `applyAudioCrossfades`. One undo step.
   */
  applyDefaultAudioTransition: (
    clipIds: ReadonlySet<string>,
    durationMs?: number
  ) => void;
  /**
   * Premiere's Audio Gain (G): set each audible clip's volume to `db`
   * (`mode: "set"`) or move it by `db` (`mode: "adjust"`), clamped to the
   * fader range. Locked clips keep theirs. One undo step.
   */
  setClipsGain: (
    clipIds: ReadonlySet<string>,
    db: number,
    mode: "set" | "adjust"
  ) => void;
  /**
   * Paste Attributes: give the unlocked clips among `clipIds` the chosen
   * groups of `source`'s settings (see `pasteAttributes.ts`). Speed is not a
   * field patch: the caller runs `setClipSpeed` for it. One undo step.
   */
  pasteClipAttributes: (
    clipIds: ReadonlySet<string>,
    source: TimelineClip,
    groups: ReadonlySet<PasteAttributeGroup>
  ) => void;
  /** Resize a clip's incoming transition, growing the predecessor as needed. */
  setTransitionDuration: (clipId: string, durationMs: number) => void;
  removeTransition: (clipId: string) => void;

  /** Keyframe `property` at a clip-relative time (see `keyframes.ts`). */
  setClipKeyframe: (
    clipId: string,
    property: AnimatedProperty,
    atMs: number,
    value: number
  ) => void;
  removeClipKeyframe: (
    clipId: string,
    property: AnimatedProperty,
    atMs: number
  ) => void;
  /**
   * One keyframe edit as one undo step: `edit` returns the patch to apply
   * (new `animations`, and the authored value it bakes into, such as
   * `transform` when a stopwatch turns off), or null to leave the clip alone.
   * Refused on a locked clip, like the single-keyframe actions.
   */
  editClipKeyframes: (
    clipId: string,
    edit: (clip: TimelineClip) => Partial<TimelineClip> | null
  ) => void;

  /**
   * Add the marked range of an asset as a clip (three-point editing from the
   * source viewer). Returns the new clip's id.
   */
  addSourceRange: (
    asset: Asset,
    trackId: string,
    startMs: number,
    inMs: number,
    outMs: number
  ) => string;

  /** Split the clip at the given time. The clip must contain that time. */
  splitClipAtTime: (
    clipId: string,
    atMs: number,
    /** A midi note crossing the cut: end it at the cut (default) or also continue it on the right. */
    crossing?: "shorten" | "split"
  ) => void;

  /**
   * Split all selected clips at the current playhead (passed as argument).
   * Returns the ids of the right halves on the tracks of the selected clips,
   * so the caller can keep a selection: both halves get new ids, which drops
   * the old selection, and an empty selection means every clip on
   * `trackIds` (every track when omitted).
   */
  splitSelectedAtPlayhead: (
    currentTimeMs: number,
    selectedIds: Set<string>,
    trackIds?: ReadonlySet<string>
  ) => string[];

  /**
   * Duplicate selected clips. Each duplicate is placed immediately after its
   * source clip (startMs = source.startMs + source.durationMs + offsetMs).
   * Default `offsetMs` of 0 means "right after"; pass a positive value to add
   * a gap between source and duplicate.
   *
   * Returns the IDs of the newly created clips so callers can update selection.
   */
  duplicateSelected: (
    selectedIds: Set<string>,
    offsetMs?: number,
    /** Copies, 1..64. Each starts where the previous copy ends (D51). */
    count?: number
  ) => string[];

  /** Delete selected clips. */
  deleteSelected: (selectedIds: Set<string>) => void;

  /** Delete a single clip by ID. Pass `{ linked: false }` to delete only that clip and unlink survivors. */
  deleteClip: (clipId: string, options?: { linked?: boolean }) => void;

  /** Ungroup one or more group clips, releasing descendants without deleting them. */
  ungroupClips: (groupIds: Iterable<string>) => boolean;

  /** Add a pre-built clip object directly (used by NOD-304 import). */
  addClip: (clip: TimelineClip) => void;

  /** Add several pre-built clips in one update (one undo entry) — paste. */
  addClips: (clips: TimelineClip[]) => void;

  /**
   * Return the id of an audio track to drop an audio clip onto, creating one
   * named "Audio" (appended after existing tracks) when needed.
   *
   * Without `range`, returns the first audio track (or creates one).
   *
   * With `range` ([startMs, startMs+durationMs)), returns the first audio track
   * that is free across that span; if every audio track already has a clip
   * overlapping it (or none exist), a fresh audio track is created so the new
   * clip never overlaps an existing one.
   */
  getOrCreateAudioTrack: (range?: {
    startMs: number;
    durationMs: number;
  }) => string;

  /**
   * Remove the `linkId` from every clip in the acted clip's link group,
   * detaching them so they edit independently. No-op if the clip is unlinked.
   */
  unlinkClip: (clipId: string) => void;

  /**
   * Link the clips in `clipIds` into one new link group, so they select,
   * move and trim together (Premiere's Link). Locked clips and groups are
   * left out; fewer than two clips is a no-op. A former group left with one
   * member drops its link.
   */
  linkClips: (clipIds: ReadonlySet<string>) => void;

  /**
   * Create an imported clip from an Asset and insert it into the store.
   * The clip geometry is derived from the asset's content type and duration.
   * Use this action to add clips created by asset drag-and-drop.
   */
  addImportedClip: (asset: Asset, trackId: string, startMs: number) => string;

  /** Update an arbitrary subset of fields on a clip. */
  patchClip: (clipId: string, patch: Partial<TimelineClip>) => void;

  /**
   * Set a clip's playback speed, and its linked partners' with linked
   * selection on. The source window stays put: the duration scales by
   * old rate / new rate. A clip that would grow into the next clip on its
   * track is capped there and its out point pulled in to match, by the same
   * amount for every partner so the link stays in sync. Refused for a locked
   * edit unit. With `ripple` (Premiere's "Ripple edit, shifting trailing
   * clips") later clips on sync-locked tracks move by the change in length
   * instead, so nothing is capped. One undo entry.
   */
  setClipSpeed: (
    clipId: string,
    speedMultiplier: number,
    options?: { ripple?: boolean }
  ) => void;

  /**
   * Rate stretch (Premiere's R tool): give a clip a new length by changing
   * its speed, keeping its source window and the opposite edge. Linked
   * partners stretch with it under linked selection. Refused for a locked
   * edit unit. See `rateStretchClips`.
   */
  rateStretchClip: (
    clipId: string,
    edge: "start" | "end",
    durationMs: number
  ) => void;

  /**
   * Slide (Premiere's U tool): move a clip and its linked partners by
   * `deltaMs` with their source unchanged, trimming the clips against them
   * so the cuts on both sides move together. Clamped to what the neighbours
   * allow. Refused when the clip or a neighbour is locked. See `slideClips`.
   */
  slideClip: (
    clipId: string,
    deltaMs: number,
    sourceDurationMsFor?: (clip: TimelineClip) => number | undefined
  ) => void;

  /**
   * Wrap clips in a new group clip (D4) spanning them, placed on the topmost
   * member's track. Members in a locked edit unit are left out. Returns the
   * group id, or null when fewer than two members remain. One undo entry.
   */
  groupClips: (clipIds: ReadonlySet<string>) => string | null;

  /** Replace a clip's motion-design animations. One patch per call so undo
   *  granularity stays per-edit. */
  setClipAnimations: (clipId: string, animations: ClipAnimation[]) => void;

  /**
   * Drive a clip's motion from an audio clip. The measuring and the write both
   * happen on the server, which reads the STORED document — so this saves the
   * open document first, posts the bake, and takes back the document the
   * server wrote in one `applyAgentEdit`, i.e. one undo entry. What comes back
   * is merged against the document that was saved, so an edit made while the
   * bake ran survives instead of being overwritten by the server's copy.
   *
   * A draft that edited or deleted this same baked curve while the bake ran
   * contests it: the draft stands, the server's clip goes to the conflict
   * banner, and the answer carries `pendingUserResolution`.
   */
  bakeAudioAnimation: (
    body: BakeAudioAnimationBody
  ) => Promise<BakeAudioAnimationResult & PendingUserResolution>;

  /**
   * The look knobs on a clip's generated matte (D2): how hard it cuts, which
   * side it keeps, how soft the edge is. One history entry per call, and a
   * no-op on a clip with no generated matte.
   */
  setGeneratedMatteKnobs: (
    clipId: string,
    knobs: { invert?: boolean; strength?: number; featherPx?: number }
  ) => void;
  /**
   * Make a stored matte version current, the displaced one taking its place in
   * the list. An asset no version carries is a no-op.
   */
  selectGeneratedMatteVersion: (clipId: string, assetId: string) => void;
  /** Drop a clip's generated matte, versions and all. */
  clearGeneratedMatte: (clipId: string) => void;
  /**
   * Set a clip's `trackBinding` (P0 AI Video, Phase 2) — plain `set()`, so
   * undo/redo comes for free the way every other clip-field action here gets
   * it. Refuses (leaves the store untouched) a `mode` other than `"position"`/
   * `"position_scale"`, the only ones the scene model resolves today.
   */
  bindToTrack: (
    clipId: string,
    trackId: string,
    mode: "position" | "position_scale",
    opts?: {
      offset?: { x: number; y: number };
      scale?: number;
      rotationOffset?: number;
      smoothing?: number;
    }
  ) => void;
  /** Clear a clip's `trackBinding`. A no-op on an already-unbound clip. */
  unbindTrack: (clipId: string) => void;

  /** Choose the signal that drives a visual clip's nondestructive crop. */
  setClipReframeSubject: (
    clipId: string,
    mode: ReframeMode,
    trackId?: string,
    options?: { safeMargin?: number; smoothing?: number }
  ) => void;
  /** Pin the desired framing at a source-media time. */
  addClipReframeKeyframe: (
    clipId: string,
    sourceMs: number,
    x: number,
    y: number,
    zoom?: number
  ) => void;
  /** Remove automatic and manual framing without changing the clip transform. */
  clearClipReframe: (clipId: string) => void;
  /**
   * Cut a matte from the clip's own source on the server.
   *
   * The segmentation reads the STORED document and writes the result onto the
   * clip, so this saves the open document first, marks the clip generating for
   * the editor to show, waits for the run to settle, and takes back the
   * document the server wrote — merged against the document that was saved, so
   * an edit made while the run was in flight survives. Each round of the wait
   * is one undo entry. Resolves null when the run failed — the error
   * reaches the user as a notification rather than an unhandled rejection.
   *
   * A draft that changed the matte itself while the run was in flight
   * contests it: the draft stands, the server's clip goes to the conflict
   * banner, and the answer carries `pendingUserResolution`.
   */
  isolateSubject: (
    clipId: string,
    options: IsolateSubjectOptions
  ) => Promise<(IsolateSubjectResult & PendingUserResolution) | null>;

  /** Restore a clip to a previously generated version (purely local; autosave persists on next save cycle). */
  restoreVersion: (clipId: string, versionId: string) => void;

  /** Apply a successful take as one undoable editorial operation. */
  applyTake: (clipId: string, versionId: string) => string | null;

  /** Set a take's display label (purely local; autosave persists on next save cycle). */
  renameTake: (clipId: string, versionId: string, label: string) => void;

  /**
   * Remove a take from a clip's history. Refuses (see `deleteTake` in
   * `@nodetool-ai/timeline`) when `versionId` is the active take — select a
   * different take first. Returns an error message on refusal, `null` on
   * success.
   */
  deleteTake: (clipId: string, versionId: string) => string | null;

  /**
   * Duplicate a clip. Both the source and the duplicate reference the same
   * source workflow id; their `paramOverrides` are independent. Tweak the
   * duplicate's overrides to get a variation.
   *
   * The duplicate is placed immediately after the source clip
   * (startMs = source.startMs + source.durationMs + deltaMs). Default
   * `deltaMs` of 0 means "right after"; pass a positive value for a gap.
   */
  duplicateClip: (clipId: string, deltaMs?: number) => Promise<string>;

  setClipLocked: (clipId: string, locked: boolean) => void;

  replaceClipOutput: (clipId: string, assetId: string) => void;

  /**
   * Put a storyboard shot's selected take on every unlocked clip that follows
   * the shot (`applyShotTakeToClip`). One undo entry; a no-op when no clip
   * changes. Returns the ids of the clips that changed.
   */
  applyShotTake: (
    boardId: string,
    shotId: string,
    take: ShotTakeMedia
  ) => string[];

  /** Mark all clips referencing the given workflowId as stale. */
  markClipsStaleForWorkflow: (workflowId: string) => void;

  /**
   * Update a single Input* node override for a generated clip.
   *
   * Steps:
   *  1. Sets `paramOverrides[inputNodeName] = value`.
   *  2. Marks the clip as "stale" when it has already been generated
   *     (i.e. `lastGeneratedHash` is set), because the new param value means
   *     the current asset no longer matches the current inputs.
   */
  setParamOverride: (
    clipId: string,
    inputNodeName: string,
    value: unknown
  ) => void;

  /**
   * Apply Input* node drift: seed added inputs with defaults, drop removed ones.
   * No status change — caller is responsible for marking stale if needed.
   */
  applyInputDrift: (
    workflowId: string,
    added: Array<{ name: string; defaultValue: unknown }>,
    removed: string[]
  ) => void;

  /**
   * Set `selectedOutputNodeId` for every clip with the given workflowId.
   * Also marks those clips as stale so they will be regenerated.
   */
  setClipsOutputNode: (
    workflowId: string,
    selectedOutputNodeId: string
  ) => void;

  /**
   * Create a generated clip bound to `sourceWorkflowId` (no clone) and
   * insert it into the current sequence document. Returns the id of the
   * newly created clip.
   */
  addGeneratedClip: (
    sourceWorkflowId: string,
    trackId: string,
    startMs: number,
    opts?: { selectedOutputNodeId?: string; mediaTypeOverride?: "overlay" }
  ) => Promise<string>;

  /**
   * Create a direct-generation clip (text-to-image / image-to-image) bound
   * to a provider+model+prompt directly — no workflow. The clip is added
   * locally; autosave persists it. Returns the id of the new clip.
   */
  addDirectGenClip: (opts: {
    trackId: string;
    startMs: number;
    durationMs?: number;
    mediaType?: "image" | "video" | "audio" | "overlay";
    bindingKind?:
      | "text-to-image"
      | "image-to-image"
      | "text-to-video"
      | "image-to-video"
      | "text-to-audio"
      | "text-to-music";
    prompt: string;
    provider?: string;
    model?: string;
    voice?: string;
    sourceClipId?: string | null;
    width?: number;
    height?: number;
    aspectRatio?: string;
    resolution?: string;
    /** Video: image assets and entities the clip renders with. */
    referenceImageIds?: string[];
    referenceEntityIds?: string[];
    strength?: number;
    numInferenceSteps?: number;
    name?: string;
  }) => string;

  /** Update a direct-gen clip's prompt. Marks the clip stale if already generated. */
  setClipPrompt: (clipId: string, prompt: string) => void;

  /** Update a direct-gen clip's provider + model. Marks stale if already generated. */
  setClipDirectGenModel: (
    clipId: string,
    provider: string,
    model: string
  ) => void;

  /** Update arbitrary direct-gen binding fields on a clip. Marks stale when applicable. */
  patchClipBinding: (
    clipId: string,
    patch: Partial<
      Pick<
        TimelineClip,
        | "bindingKind"
        | "prompt"
        | "negativePrompt"
        | "provider"
        | "model"
        | "voice"
        | "sourceClipId"
        | "width"
        | "height"
        | "aspectRatio"
        | "resolution"
        | "strength"
        | "numInferenceSteps"
        | "seed"
      >
    >
  ) => void;

  /**
   * "Regenerate as a new clip" — duplicates the clip immediately to the
   * right, preserving its full binding (workflow + paramOverrides, OR
   * direct-gen prompt + model). The new clip starts in `draft` so the
   * caller can immediately kick off `useGenerateClip(newClipId)`.
   *
   * The original clip is left untouched — useful when a clip has been
   * split and you want a fresh roll without losing the existing render.
   */
  regenerateAsCopy: (clipId: string, deltaMs?: number) => string;

  /**
   * Atomically replace any of the transcript / clips / duration document
   * slices in a single store update (one undo entry). Studio transcript ops
   * compute the next document with pure helpers and commit it here so a
   * delete-line + clip-removal + re-flow lands as one coherent edit.
   */
  setTranscriptAndClips: (patch: {
    transcript?: TranscriptLine[];
    clips?: TimelineClip[];
    durationMs?: number;
  }) => void;

  /**
   * Append a timeline marker (e.g. a scene boundary) and return it, so a
   * caller that has to report what it placed does not have to go looking.
   */
  addMarker: (input: TimelineMarkerInput) => TimelineMarker;

  /** Remove one marker by id. Unknown ids are a no-op. */
  deleteMarker: (markerId: string) => void;

  /**
   * Merge clip halves that were split at `timeMs` back into single clips — the
   * inverse of {@link splitClipAtTime}. Per track, a left clip ending at `timeMs`
   * and a right clip starting at `timeMs` that are contiguous in the same source
   * (`right.inPointMs === left.outPointMs`, same asset) collapse into one.
   */
  mergeClipsAt: (timeMs: number) => void;

  /**
   * Drop a scene boundary at `timeMs`: add a marker AND split every clip there,
   * as a SINGLE undo step. Inverse of {@link removeScene}.
   */
  addScene: (timeMs: number, label?: string) => void;

  /**
   * Remove a scene's marker AND merge back the clip it split, as a SINGLE undo
   * step. A no-op merge is harmless for non-scene markers.
   */
  removeScene: (markerId: string) => void;
}
