/**
 * StoryboardStore
 *
 * Singleton Zustand store for the Storyboard workspace surface. Unlike the
 * timeline (one document store per open editor instance), the storyboard keeps
 * every open board in a single `boards` map keyed by ref id, so a board's
 * screenplay + shots survive tab switches without a provider wrapper.
 *
 * A board is the editable spine the Director produces and the shot cards render:
 * a {@link Screenplay} plus a flat `shots` array (the direction the surface
 * mutates as stills/clips are generated and selected).
 *
 * Usage:
 *   const board = useBoard(boardId);           // reactive board view
 *   useStoryboardStore.getState().acceptKeyframeVersion(boardId, shotId, 0);
 */

import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type {
  ClipEdit,
  ClipVersion,
  CreativeContext,
  DocumentCheckpointOutcome,
  DocumentHistorySummary,
  Entity,
  ImageRef,
  OneTakeDirection,
  OneTakeStep,
  SceneClipDirection,
  Scene,
  Screenplay,
  Shot,
  ShotStatus,
  StoryboardBeat,
  StoryboardBeatPatch,
  StoryboardDocumentDelta,
  StoryboardOperation,
  StoryboardScenePatch,
  StoryboardShotFieldName,
  TakeNote,
  VideoRef
} from "@nodetool-ai/protocol";
import {
  EMPTY_DOCUMENT_HISTORY_SUMMARY,
  boardEntityIdsWithShots,
  clipBaseAssetId,
  clipCoveragePatches,
  SCENE_CLIP_MIN_SHOTS
} from "@nodetool-ai/protocol";
import type { OptimisticApplyResult } from "@nodetool-ai/document-services/optimistic";
import {
  clearAcknowledgedStoryboardSnapshot,
  setAcknowledgedStoryboardSnapshot
} from "../../serverState/storyboardAcknowledgedSnapshot";
import {
  pushHistory,
  undoHistory,
  redoHistory,
  clearHistory,
  canUndo,
  canRedo,
  rebaseHistoryForMerge,
  type HistoryMap
} from "../documentHistory";
import isEqual from "../../utils/isEqual";
import { rebaseDocumentSnapshots } from "../documentMerge";
import { storyboardMergeAdapter } from "./merge";
import {
  applyStoryboardDeltaToBoard,
  liveDocumentToStoryboardBoard,
  type StoryboardLiveDocument,
  type StoryboardLiveOpOptions,
  type StoryboardLiveSession
} from "./storyboardLiveSession";
import type {
  ImageModelValue,
  LanguageModelValue,
  VideoModelValue
} from "../ApiTypes";
import type {
  StoryboardImportSource,
  StoryboardSetupStage
} from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import {
  sameCleanShotModelRef,
  sanitizeOneTakeDirection,
  sanitizeSceneClipDirection,
  sanitizeScreenplayModelRefs,
  sanitizeShotModelPatch,
  sanitizeShotModelRefs,
  sanitizeShotsModelRefs
} from "../../lib/storyboard/shotModelRef";
import {
  sceneOrder,
  scenesAreContiguous
} from "../../lib/storyboard/sceneOrder";
import {
  linkedShots,
  reprojectedShots,
  unlinkedScreenplay,
  unlinkedShots,
  type ScriptProjectionSource
} from "../../lib/scriptStoryboardLink";

// ── Types ────────────────────────────────────────────────────────────────────

export interface StoryboardBoard {
  id: string;
  screenplay: Screenplay | null;
  shots: Shot[];
  title: string;
  brief: string;
  style: string;
  /** Shared product and reference direction persisted at the board root. */
  creativeContext?: CreativeContext;
  /**
   * Library entity (asset) ids applied to this board. Each shot's still/clip
   * prompt picks up the applicable entities' descriptors for consistency.
   */
  entityIds: string[];
  look_preset_ids?: string[];
  aspectRatio: string;
  /**
   * Where the board sits in the guided setup. A board built before the flow
   * existed, and one the flow has finished, both read "done".
   */
  setupStage: StoryboardSetupStage;
  /** Genre sits on the board, not the screenplay: it is picked before one exists. */
  genre: string;
  /** Language model the Director run uses. Null until the user picks one. */
  directorModel: LanguageModelValue | null;
  /** Image model every keyframe still is generated with. Null = node default. */
  imageModel: ImageModelValue | null;
  /** Video model every clip is generated with. Null = node default. */
  videoModel: VideoModelValue | null;
  activeShotId: string | null;
  /** Persisted timeline sequence this board was assembled into, if any. */
  timelineId: string | null;
  /**
   * The file this board's words were imported from (PRD § 7.6, § 7.7). It is
   * a contract, not a browser detail: `preserveWords` says the Director may
   * only add camera work, and every surface — the setup step, the Director
   * run, a headless caller — reads the same rule off the document.
   */
  importSource?: StoryboardImportSource | null;
  /** How many shots the Director is asked for. Missing reads as the default. */
  setupShotCount?: number;
  /** The inputs the current screenplay was directed from (PRD § 7.2). */
  setupDirectedFrom?: string | null;
  /** Ordered beat sheet planning pacing and entity continuity. */
  beats?: StoryboardBeat[];
  /**
   * The parts of the one-take prompt, when the board renders as one
   * continuous clip. `compileOneTake` builds the prompt from them.
   */
  oneTake?: OneTakeDirection;
  /**
   * Runs of 2 to 5 consecutive shots, each rendered as one clip. Settings a
   * scene clip leaves unset fall back to {@link oneTake}.
   */
  sceneClips?: SceneClipDirection[];
  /** Epoch ms of the last mutation; drives the sidebar's recency sort. */
  updatedAt: number;
}

/** The guided-setup fields one step writes. Omitted keys are left alone. */
export interface StoryboardSetupPatch {
  creative_context?: CreativeContext;
  production_review_fingerprint?: string;
  brief?: string;
  genre?: string;
  stage?: StoryboardSetupStage;
  /** The Director's length, in shots. */
  shotCount?: number;
  /** What the current screenplay was directed from, or null to forget it. */
  directedFrom?: string | null;
  /** The file the words came from, or null when there is no import left. */
  importSource?: StoryboardImportSource | null;
}

/**
 * The parts of a board its Markdown text writes. Everything else on the board
 * (models, setup state, one-take direction) stays as it is.
 */
export type StoryboardTextEdit = Pick<
  StoryboardBoard,
  "screenplay" | "shots" | "brief" | "style" | "entityIds" | "aspectRatio" | "genre" | "look_preset_ids"
>;

/** The scene fields the surface edits; a scene carries no order of its own. */
export type ScenePatch = Partial<Pick<Scene, "slugline" | "lighting">>;

export interface ShotDraftCommit {
  shot: Partial<Shot>;
  sceneId: string | null;
  lighting?: string;
}

interface StoryboardStoreState {
  boards: Record<string, StoryboardBoard>;
  /** Server `updated_at` token per board — the CAS base for the next save. */
  serverRevisions: Record<string, string>;
  /** Per-board undo/redo checkpoints of the {@link StoryboardBoard} document (offline fallback). */
  history: HistoryMap<StoryboardBoard>;
  /** Attached live WASM + OptimisticDocumentSession controllers per board id. */
  liveSessions: Record<string, StoryboardLiveSession>;
  liveHistories: Record<string, DocumentHistorySummary>;
  liveRevisions: Record<string, number>;

  attachLiveSession: (boardId: string, session: StoryboardLiveSession) => void;
  detachLiveSession: (boardId: string) => void;
  applyLiveDelta: (boardId: string, delta: StoryboardDocumentDelta) => void;
  applyLiveSnapshot: (
    boardId: string,
    doc: StoryboardLiveDocument,
    revision: number
  ) => void;
  setLiveHistory: (boardId: string, history: DocumentHistorySummary) => void;
  setLiveRevision: (boardId: string, revision: number) => void;
  applyLiveOp: (
    boardId: string,
    op: StoryboardOperation,
    options?: StoryboardLiveOpOptions
  ) => OptimisticApplyResult | null;
  applyLiveBatch: (
    boardId: string,
    ops: readonly StoryboardOperation[],
    options?: StoryboardLiveOpOptions
  ) => OptimisticApplyResult | null;
  checkpoint: (
    boardId: string,
    options?: {
      readonly name?: string;
      readonly saveType?: "autosave" | "manual" | "checkpoint";
    }
  ) => Promise<DocumentCheckpointOutcome | null>;
  /**
   * Record the server CAS revision token. When `acknowledgedBoard` is supplied,
   * stores that exact server-acknowledged snapshot in TanStack Query; omitting
   * it invalidates any cached baseline rather than assuming the live draft
   * matches the server.
   */
  setServerRevision: (
    boardId: string,
    revision: string | null,
    acknowledgedBoard?: StoryboardBoard
  ) => void;

  /** Restore the previous document checkpoint for a board. */
  undo: (boardId: string) => void;
  /** Reapply the next document checkpoint for a board. */
  redo: (boardId: string) => void;

  /** Create an empty board for `id` if one does not already exist. */
  ensureBoard: (id: string) => void;
  /** Delete a board outright (its generated assets stay in the asset library). */
  removeBoard: (id: string) => void;
  /**
   * Hydrate a board from its server document. Overwrites local state for that
   * board and records the server revision for CAS autosaves.
   */
  loadBoard: (
    id: string,
    board: Omit<StoryboardBoard, "id" | "updatedAt">,
    options?: { checkpoint?: boolean }
  ) => void;

  /**
   * Apply a document merged with an external change. Stamps `updatedAt` so
   * autosave picks the result up, and records no undo checkpoint: an external
   * change never enters the undo stack (ADR 0001). Accepting one conflicted
   * value later goes through the normal actions and is undoable.
   */
  applyMerged: (id: string, board: StoryboardBoard) => void;

  /** Load a screenplay, keeping generated media for shots with existing ids. */
  setScreenplay: (boardId: string, screenplay: Screenplay) => void;

  /**
   * Apply an edit of the board's Markdown text. Typing coalesces into one undo
   * step, like typing in the brief.
   */
  applyTextEdit: (boardId: string, edit: StoryboardTextEdit) => void;
  setBrief: (boardId: string, brief: string) => void;
  setStyle: (boardId: string, style: string) => void;
  setLookPresetIds: (boardId: string, ids: string[]) => void;
  setCreativeContext: (
    boardId: string,
    creativeContext: CreativeContext | undefined
  ) => void;
  /**
   * Write the guided-setup fields in one edit. The three move together — a
   * step writes its answer and advances — so they are one undo entry, not
   * three (PRD § 7.7.1).
   */
  setSetup: (boardId: string, patch: StoryboardSetupPatch) => void;
  /** Replace the board's one-take direction. Rapid edits merge into one undo step. */
  setOneTake: (boardId: string, oneTake: OneTakeDirection) => void;
  /**
   * Add a scene clip, or replace the one with its id. A scene clip that
   * overlaps it loses the overlapping shots, and drops when fewer than two
   * remain, so a shot belongs to one scene clip at most.
   */
  setSceneClip: (boardId: string, sceneClip: SceneClipDirection) => void;
  /** Remove a scene clip. A rendered clip stays on its shots. */
  removeSceneClip: (boardId: string, sceneClipId: string) => void;
  /** Replace the board's scene clips, as a server merge does. */
  setSceneClips: (boardId: string, sceneClips: SceneClipDirection[]) => void;
  /** Replace the board's beat sheet. */
  setBeats: (boardId: string, beats: StoryboardBeat[]) => void;
  /** Append or insert one beat onto the board's beat sheet. */
  addBeat: (boardId: string, beat: StoryboardBeat, index?: number) => void;
  /** Patch one beat on the board's beat sheet. */
  updateBeat: (
    boardId: string,
    beatId: string,
    patch: Partial<Omit<StoryboardBeat, "id">>
  ) => void;
  /** Remove one beat from the board's beat sheet. */
  removeBeat: (boardId: string, beatId: string) => void;
  /** Move one beat to a new 0-based position in the beat sheet. */
  moveBeat: (boardId: string, beatId: string, toIndex: number) => void;
  /** Replace the board's entity selection. */
  setEntityIds: (boardId: string, entityIds: string[]) => void;
  /**
   * Toggle one entity for one shot. Writes the shot's explicit
   * `entity_ids` override, seeding it from `currentIds` (the applicable set
   * shown in the UI) so the first toggle removes/adds exactly one entity.
   */
  toggleShotEntity: (
    boardId: string,
    shotId: string,
    entityId: string,
    currentIds: string[]
  ) => void;
  setTitle: (boardId: string, title: string) => void;
  setAspectRatio: (boardId: string, aspectRatio: string) => void;
  setDirectorModel: (boardId: string, model: LanguageModelValue | null) => void;
  setImageModel: (boardId: string, model: ImageModelValue | null) => void;
  setVideoModel: (boardId: string, model: VideoModelValue | null) => void;
  /** Record the persisted timeline sequence this board assembles into. */
  setTimelineLink: (boardId: string, timelineId: string | null) => void;
  /**
   * Link the board to a script: the screenplay references it, and each shot
   * named in `lineIdsByShotId` records the lines it covers plus the text as
   * projected. No-op on a board with no screenplay — there is nothing to link.
   */
  setScriptLink: (
    boardId: string,
    scriptId: string,
    lineIdsByShotId: Record<string, string[]>,
    textByLineId: Map<string, string>
  ) => void;
  /**
   * Re-project the linked script's words onto the board: every drifted shot's
   * `dialogue`/`narration` and `script_text_snapshot` are re-read from the
   * lines it covers, in one document update. `shotIds` names the shots to pass
   * over instead of the drifted ones. The script text wins — this is the
   * direction that carries a writer's edit onto the board.
   */
  reprojectShots: (
    boardId: string,
    source: ScriptProjectionSource,
    shotIds?: string[]
  ) => void;
  /**
   * Drop the script link, keeping the projected words: with the script gone
   * the shot's dialogue and narration are ordinary shot text.
   */
  clearScriptLink: (boardId: string) => void;

  /** Insert a shot, or replace the one with the same id. */
  upsertShot: (boardId: string, shot: Shot) => void;
  /** Patch fields on a single shot. No-op when the shot is gone. */
  updateShot: (boardId: string, shotId: string, patch: Partial<Shot>) => void;
  /** Save shot fields, scene placement, and scene lighting as one undo step. */
  applyShotDraft: (
    boardId: string,
    shotId: string,
    commit: ShotDraftCommit
  ) => void;
  /**
   * Set a shot's generation status. `failureReason` is saved on the shot with a
   * `"failed"` status so the card can explain it after a reload.
   */
  setShotStatus: (
    boardId: string,
    shotId: string,
    status: ShotStatus,
    failureReason?: string
  ) => void;
  setShotKeyframe: (
    boardId: string,
    shotId: string,
    keyframe: ImageRef
  ) => void;
  /**
   * Change a shot's range edits. Run results land through this, so it stays
   * out of undo history like other generation state.
   */
  setShotClipEdits: (
    boardId: string,
    shotId: string,
    update: (edits: readonly ClipEdit[]) => ClipEdit[]
  ) => void;
  /** Change the notes on a shot's takes. Outside undo history, like edits. */
  setShotTakeNotes: (
    boardId: string,
    shotId: string,
    update: (notes: readonly TakeNote[]) => TakeNote[]
  ) => void;
  setShotClip: (boardId: string, shotId: string, clip: ClipVersion) => void;
  /**
   * Select a clip and update `clip_edits` in one tracked undo step so keeping
   * or discarding a repair never separates the selected video from the kept
   * edit list across undo and redo.
   */
  setShotClipWithEdits: (
    boardId: string,
    shotId: string,
    clip: ClipVersion,
    updateEdits: (edits: readonly ClipEdit[]) => ClipEdit[]
  ) => void;
  /** Append an inactive still candidate without changing the current still. */
  appendShotKeyframeVersion: (
    boardId: string,
    shotId: string,
    keyframe: ImageRef
  ) => void;
  /** Append an inactive clip candidate without changing the selected clip. */
  appendShotClipVersion: (
    boardId: string,
    shotId: string,
    clip: ClipVersion
  ) => void;
  /** Explicitly accept one preserved still as the shot's current keyframe. */
  acceptKeyframeVersion: (
    boardId: string,
    shotId: string,
    versionIndex: number
  ) => void;
  /**
   * Remove one preserved still from a shot. When the removed still is the
   * selected keyframe, the next still at the same index becomes selected (or
   * the last one when the removed still was at the end). Removing the last
   * still clears the selection and reverts a `keyframe_ready` shot to `planned`.
   */
  removeKeyframeVersion: (
    boardId: string,
    shotId: string,
    versionIndex: number
  ) => void;
  /** Explicitly accept one preserved take as the shot's current/export clip. */
  acceptClipVersion: (
    boardId: string,
    shotId: string,
    versionIndex: number
  ) => void;
  /**
   * Remove one preserved clip from a shot. When the removed clip is the
   * selected clip, the next clip at the same index becomes selected (or the
   * last one when the removed clip was at the end). Removing the last clip
   * clears the selection and reverts a `rendered` shot to `keyframe_ready`
   * (or `planned` when no still remains).
   */
  removeClipVersion: (
    boardId: string,
    shotId: string,
    versionIndex: number
  ) => void;
  removeShot: (boardId: string, shotId: string) => void;
  /** Remove multiple shots in one atomic undo step, clearing stale coverage links. */
  removeShots: (boardId: string, shotIds: readonly string[]) => void;
  /**
   * Append a blank planned shot and select it, so the inspector opens on it.
   * Returns the new shot's id, or null when the board is not in the store.
   */
  addShot: (boardId: string) => string | null;
  /**
   * Insert a blank planned shot directly after `afterShotId`, in that shot's
   * scene, and select it. An unknown or omitted `afterShotId` appends to the
   * board. Returns the new shot's id, or null when the board is absent.
   */
  insertShot: (boardId: string, afterShotId?: string | null) => string | null;
  /**
   * Copy a shot directly after itself in the same scene (PRD § 7.7.6). The
   * copy keeps the direction, media versions and selections; it drops the
   * script link (`script_line_ids`, `script_text_snapshot`, `covered_by`) —
   * the copy covers no script line — and reads `duration_source: "manual"`.
   * Returns the copy's id, or null when the shot is absent.
   */
  duplicateShot: (boardId: string, shotId: string) => string | null;
  /**
   * Reorder shots to match `orderedIds`; re-stamps each shot's `index`. An
   * order that splits a scene is refused outright (PRD § 7.7.3).
   */
  reorderShots: (boardId: string, orderedIds: string[]) => void;
  /**
   * Move one shot to `position` within `sceneId` (`null` is the implicit
   * header), clamped to that scene's length. Scene-creating: on a legacy board
   * every unscened shot joins one new scene before the move lands.
   */
  moveShot: (
    boardId: string,
    shotId: string,
    sceneId: string | null,
    position: number
  ) => void;
  /**
   * Move one shot a single position earlier ("up") or later ("down") within
   * its own scene, re-stamping every shot's `index`. No-op at the scene's
   * ends — crossing a header is a {@link moveShot}, which names the scene.
   */
  nudgeShot: (
    boardId: string,
    shotId: string,
    direction: "up" | "down"
  ) => void;
  /** Patch a scene's slugline/lighting. No-op when the scene is gone. */
  updateScene: (boardId: string, sceneId: string, patch: ScenePatch) => void;
  /**
   * Add a scene after `afterSceneId` (or at the end), holding one blank shot.
   * A scene with no shots has no position — the order is derived from its
   * first shot — so it would neither render nor survive the next operation.
   * Scene-creating: a legacy board's unscened shots join one new scene first.
   * Returns the new scene's id, or null when the board is absent.
   */
  createScene: (boardId: string, afterSceneId?: string | null) => string | null;
  /**
   * Fold a scene's shots into the scene before it, dropping the empty scene.
   * No-op on the first scene, which has nothing to merge into.
   */
  mergeSceneIntoPrevious: (boardId: string, sceneId: string) => void;
  /**
   * Apply a style preset (PRD § 7.7.5): the chosen entity replaces every other
   * `style` entity on the board and its descriptor becomes `style`. Character,
   * location and prop selections are untouched; a per-shot exclusion of a
   * style entity is dropped, since a style applies board-wide. Renders nothing.
   *
   * `entities` is the resolved library the ids are read against — the store
   * holds ids, and the kinds and descriptors live in a server query the
   * caller already has.
   */
  setStylePreset: (
    boardId: string,
    entityId: string,
    entities: readonly Entity[]
  ) => void;
  selectShot: (boardId: string, shotId: string | null) => void;

  getBoard: (id: string) => StoryboardBoard | undefined;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/** A board with nothing on it: the defaults every way of making a board starts from. */
export const blankStoryboardFields = (): Omit<
  StoryboardBoard,
  "id" | "updatedAt" | "look_preset_ids"
> => ({
  screenplay: null,
  shots: [],
  title: "",
  brief: "",
  style: "",
  entityIds: [],
  aspectRatio: "16:9",
  setupStage: "done",
  genre: "",
  directorModel: null,
  imageModel: null,
  videoModel: null,
  activeShotId: null,
  timelineId: null
});

const emptyBoard = (id: string): StoryboardBoard => ({
  ...blankStoryboardFields(),
  id,
  look_preset_ids: [],
  updatedAt: Date.now()
});

/**
 * How a mutation records undo history: `false` skips the checkpoint (for
 * selection, generation status, and the timeline handoff); an object records
 * one, optionally folding rapid same-field edits under `coalesceKey`.
 */
type Track = false | { coalesceKey?: string };

/**
 * Apply `mutate` to the board with `boardId`. Returns the SAME state when the
 * board is absent or `mutate` returns `null`, so no-op edits don't churn
 * subscribers. Stamps `updatedAt` and records an undo checkpoint (unless
 * `track` is false) on every real mutation.
 */
const withBoard = (
  state: StoryboardStoreState,
  boardId: string,
  mutate: (board: StoryboardBoard) => StoryboardBoard | null,
  track: Track = {}
): Partial<StoryboardStoreState> | StoryboardStoreState => {
  const board = state.boards[boardId];
  if (!board) {
    return state;
  }
  const next = mutate(board);
  if (!next || next === board) {
    return state;
  }
  const now = Date.now();
  const patch: Partial<StoryboardStoreState> = {
    boards: { ...state.boards, [boardId]: { ...next, updatedAt: now } }
  };
  const liveSession = state.liveSessions[boardId];
  if (track !== false && (!liveSession || liveSession.isDisposed())) {
    patch.history = pushHistory(
      state.history,
      boardId,
      board,
      track.coalesceKey ?? null,
      now
    );
  }
  return patch;
};

const DIRECT_SHOT_PATCH_FIELDS = new Set<string>([
  "action",
  "dialogue",
  "narration",
  "motion",
  "sound",
  "notes",
  "end_state",
  "slug",
  "duration_seconds",
  "entity_ids",
  "location_id",
  "render_mode"
]);

function normalizeUndefinedToNull(
  patch: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    out[k] = v === undefined ? null : v;
  }
  return out;
}

/**
 * Keep paid clip versions added after a checkpoint when stepping backward so
 * undo never orphans generated or composed assets, while leaving redo free to
 * reapply explicit removals.
 */
const preserveLiveClipVersions = (
  restored: Shot,
  live: Shot
): ClipVersion[] | undefined => {
  const liveVersions = live.clip_versions;
  if (!liveVersions || liveVersions.length === 0) {
    return restored.clip_versions;
  }
  const baseVersions =
    restored.clip_versions ?? (restored.clip ? [restored.clip] : []);
  const extras = liveVersions.filter(
    (candidate) =>
      !baseVersions.some((existing) => sameMediaRef(existing, candidate))
  );
  if (extras.length === 0) {
    return restored.clip_versions;
  }
  return [...baseVersions, ...extras];
};

/** Whether two snapshots of a range edit match on every input that composes a clip. */
const sameClipEditComposition = (a: ClipEdit, b: ClipEdit): boolean =>
  a.base_asset_id === b.base_asset_id &&
  a.start_seconds === b.start_seconds &&
  a.end_seconds === b.end_seconds &&
  a.frame_seconds === b.frame_seconds &&
  Boolean(a.result_asset_id) &&
  a.result_asset_id === b.result_asset_id &&
  a.comment === b.comment &&
  a.instruction === b.instruction &&
  (a.frame_asset_id ?? null) === (b.frame_asset_id ?? null) &&
  isEqual(a.marks, b.marks);

/**
 * Whether a redo checkpoint holds a composed clip whose kept edit inputs no
 * longer match the live edits on `shotId`.
 */
const futureShotHoldsIncompatibleEdit = (
  snapshot: StoryboardBoard,
  shotId: string,
  liveById: ReadonlyMap<string, ClipEdit>
): boolean => {
  const shot = snapshot.shots.find((candidate) => candidate.id === shotId);
  const base = clipBaseAssetId(shot?.clip);
  const heldIds =
    base && shot?.clip?.composed_from?.base_asset_id === base
      ? shot.clip.composed_from.edit_ids
      : [];
  if (heldIds.length === 0) {
    return false;
  }
  const snapshotById = new Map(
    (shot?.clip_edits ?? []).map((edit) => [edit.id, edit])
  );
  return heldIds.some((id) => {
    const expected = snapshotById.get(id);
    const live = liveById.get(id);
    if (!expected) {
      return !live || live.base_asset_id !== base || !live.result_asset_id;
    }
    return !live || !sameClipEditComposition(live, expected);
  });
};

/**
 * Drop redo checkpoints that depend on a composed clip whose constituent edit
 * was mutated or removed after undoing, so redo can never restore a composed
 * video beside an incompatible kept edit.
 */
const pruneIncompatibleClipEditFuture = (
  history: HistoryMap<StoryboardBoard>,
  boardId: string,
  shotId: string,
  liveEdits: readonly ClipEdit[]
): HistoryMap<StoryboardBoard> => {
  const entry = history[boardId];
  if (!entry || entry.future.length === 0) {
    return history;
  }
  const liveById = new Map(liveEdits.map((edit) => [edit.id, edit]));
  let lastIncompatible = -1;
  for (let i = 0; i < entry.future.length; i++) {
    if (futureShotHoldsIncompatibleEdit(entry.future[i], shotId, liveById)) {
      lastIncompatible = i;
    }
  }
  if (lastIncompatible === -1) {
    return history;
  }
  return {
    ...history,
    [boardId]: {
      ...entry,
      future: entry.future.slice(lastIncompatible + 1)
    }
  };
};

/**
 * Strip `waits_for_pick` once a creator explicitly selects a clip version.
 */
const withoutWaitsForPick = <T extends ClipVersion>(clip: T): T => {
  if (!clip.waits_for_pick) {
    return clip;
  }
  const { waits_for_pick: _waits, ...picked } = clip;
  return picked as T;
};

/** Clear `waits_for_pick` on any version matching `selected`, avoiding copies on no-op. */
const clearWaitsForPickInVersions = (
  versions: readonly ClipVersion[],
  selected: ClipVersion
): ClipVersion[] => {
  let changed = false;
  const next = versions.map((version) => {
    if (sameMediaRef(version, selected) && version.waits_for_pick) {
      changed = true;
      return withoutWaitsForPick(version);
    }
    return version;
  });
  return changed ? next : (versions as ClipVersion[]);
};

/**
 * Whether a sole unselected clip version is a genuine legacy record safe to
 * restore on reload. Candidates carrying `waits_for_pick`, `take`, `covers`,
 * `composed_from`, or `mediaEdit` were stored deliberately inactive or modern
 * and must never be auto-selected.
 */
const isLegacyUnselectedClip = (version: ClipVersion | undefined): boolean =>
  Boolean(
    version?.asset_id &&
      !version.waits_for_pick &&
      !version.take &&
      !version.covers &&
      !version.composed_from &&
      !version.mediaEdit
  );

/**
 * Reconcile range edits across undo/redo: preserve paid candidate edits that
 * landed outside history while keeping every edit's `kept` state and layer
 * order consistent with `restored.clip`.
 */
const reconcileClipEditsOnRestore = (
  restored: Shot,
  live: Shot,
  direction: "undo" | "redo"
): ClipEdit[] | undefined => {
  const restoredEdits = restored.clip_edits;
  const liveEdits = live.clip_edits;
  if (!restoredEdits?.length && !liveEdits?.length) {
    return liveEdits ?? restoredEdits;
  }
  const base = clipBaseAssetId(restored.clip);
  const heldIds =
    base && restored.clip?.composed_from?.base_asset_id === base
      ? restored.clip.composed_from.edit_ids
      : [];
  const heldSet = new Set(heldIds);
  const restoredById = new Map((restoredEdits ?? []).map((e) => [e.id, e]));
  const liveById = new Map((liveEdits ?? []).map((e) => [e.id, e]));

  const nonHeld: ClipEdit[] = [];
  for (const edit of liveEdits ?? []) {
    if (base && edit.base_asset_id === base && heldSet.has(edit.id)) {
      continue;
    }
    if (base && edit.base_asset_id === base && edit.status === "kept") {
      const prior = restoredById.get(edit.id);
      if (direction === "redo" && !prior) {
        // Redoing a discard of a kept repair removes the edit again.
        continue;
      }
      const nextStatus =
        prior && prior.status !== "kept"
          ? prior.status
          : edit.result_asset_id
            ? "ready"
            : "open";
      nonHeld.push({ ...edit, status: nextStatus });
    } else {
      nonHeld.push(edit);
    }
  }

  const held: ClipEdit[] = [];
  for (const id of heldIds) {
    const restoredEdit = restoredById.get(id);
    const liveEdit = liveById.get(id);
    // Prefer the exact snapshot edit when live diverged (range, result, marks,
    // instruction, or active retry run) so a composed clip never pairs with a
    // mismatched kept edit.
    const candidate =
      liveEdit &&
      restoredEdit &&
      sameClipEditComposition(liveEdit, restoredEdit) &&
      !liveEdit.run
        ? liveEdit
        : restoredEdit ??
          (liveEdit &&
          liveEdit.base_asset_id === base &&
          Boolean(liveEdit.result_asset_id)
            ? liveEdit
            : undefined);
    if (!candidate) {
      continue;
    }
    held.push(
      candidate.status === "kept"
        ? candidate
        : { ...candidate, status: "kept" }
    );
  }

  return [...nonHeld, ...held];
};

/**
 * Reconstruct `covers` metadata for a legacy scene clip whose active followers
 * still carry `covered_by` pointing at `ownerShot`.
 */
const inferLegacyCovers = (
  shots: readonly Shot[],
  ownerShot: Shot
): OneTakeStep[] | undefined => {
  const followers = shots
    .filter(
      (shot) =>
        shot.id !== ownerShot.id && shot.covered_by?.shot_id === ownerShot.id
    )
    .map((shot) => ({
      shot_id: shot.id,
      start_seconds: Math.max(0, shot.covered_by?.start_seconds ?? 0),
      end_seconds: shot.covered_by?.end_seconds
    }))
    .sort((a, b) => a.start_seconds - b.start_seconds);
  if (followers.length === 0) {
    return undefined;
  }
  const ownerEnd = followers[0].start_seconds;
  const clipDuration = ownerShot.clip?.duration;
  const steps: OneTakeStep[] = [
    { shot_id: ownerShot.id, start_seconds: 0, end_seconds: ownerEnd }
  ];
  followers.forEach((follower, index) => {
    const nextStart = followers[index + 1]?.start_seconds;
    const followerShot = shots.find((s) => s.id === follower.shot_id);
    const fallbackEnd =
      clipDuration && clipDuration > follower.start_seconds
        ? clipDuration
        : follower.start_seconds + (followerShot?.duration_seconds ?? 4);
    const end = follower.end_seconds ?? nextStart ?? fallbackEnd;
    steps.push({
      shot_id: follower.shot_id,
      start_seconds: follower.start_seconds,
      end_seconds: Math.max(follower.start_seconds, end)
    });
  });
  return steps;
};

/**
 * Restore a checkpoint while keeping the live selection and per-shot generation
 * status, so undo/redo never resurrects a stale spinner or jumps the active
 * shot. Content (screenplay, shot media, order, prompts) comes from the
 * checkpoint; `activeShotId` and each surviving shot's `status` stay live.
 */
const withLiveTransient = (
  restored: StoryboardBoard,
  current: StoryboardBoard,
  direction: "undo" | "redo"
): StoryboardBoard => ({
  ...restored,
  // Keep the live selection, but only if that shot survives in the checkpoint;
  // a selection undone out of existence resets rather than dangling.
  activeShotId: restored.shots.some((s) => s.id === current.activeShotId)
    ? current.activeShotId
    : null,
  updatedAt: Date.now(),
  shots: restored.shots.map((s) => {
    const live = current.shots.find((c) => c.id === s.id);
    if (!live) {
      return s;
    }
    const next: Shot = { ...s };
    let changed = false;
    if (live.status !== s.status) {
      next.status = live.status;
      changed = true;
    }
    if (direction === "undo") {
      const mergedVersions = preserveLiveClipVersions(s, live);
      if (mergedVersions !== s.clip_versions) {
        next.clip_versions = mergedVersions;
        changed = true;
      }
    }
    const mergedEdits = reconcileClipEditsOnRestore(s, live, direction);
    if (mergedEdits !== s.clip_edits) {
      next.clip_edits = mergedEdits;
      changed = true;
    }
    if (live.take_notes !== s.take_notes) {
      next.take_notes = live.take_notes;
      changed = true;
    }
    return changed ? next : s;
  })
});

/** Same generated asset: matched by asset_id when present, else by uri. */
export const sameMediaRef = (
  a: { asset_id?: string | null; uri?: string },
  b: { asset_id?: string | null; uri?: string }
): boolean => (b.asset_id ? a.asset_id === b.asset_id : a.uri === b.uri);

/** Patch the single shot with `shotId`; returns the same board on a no-op. */
/**
 * Re-stamp `index` to the array position. `index` is the field the surface
 * sorts and numbers shots by, so any path that changes the order — a move, a
 * merge that inserted a server shot — must renumber or the board renders out
 * of order. Shots already at their position keep their identity.
 */
/**
 * Put `sceneClip` in the list: replace the one with its id in place, or
 * append it. Every other scene clip gives up the shots it shares with it,
 * keeps the longest unbroken part of its run that is left, and drops when no
 * part holds two shots. Keeping both ends of a run split in the middle would
 * leave a clip whose shots are no longer next to each other.
 */
export const upsertSceneClip = (
  sceneClips: readonly SceneClipDirection[],
  sceneClip: SceneClipDirection
): SceneClipDirection[] => {
  const taken = new Set(sceneClip.shot_ids);
  const others = sceneClips.flatMap((clip): SceneClipDirection[] => {
    if (clip.id === sceneClip.id) {
      return [sceneClip];
    }
    if (!clip.shot_ids.some((id) => taken.has(id))) {
      return [clip];
    }
    let shotIds: string[] = [];
    let part: string[] = [];
    for (const id of [...clip.shot_ids, null]) {
      if (id !== null && !taken.has(id)) {
        part.push(id);
        continue;
      }
      if (part.length > shotIds.length) {
        shotIds = part;
      }
      part = [];
    }
    return shotIds.length >= SCENE_CLIP_MIN_SHOTS
      ? [{ ...clip, shot_ids: shotIds }]
      : [];
  });
  return others.some((clip) => clip.id === sceneClip.id)
    ? others
    : [...others, sceneClip];
};

const renumberShots = (shots: Shot[]): Shot[] =>
  shots.map((shot, i) => (shot.index === i ? shot : { ...shot, index: i }));

/** The board's scenes. They live on the screenplay; the board reads them. */
const boardScenes = (board: StoryboardBoard): Scene[] =>
  board.screenplay?.scenes ?? [];

/**
 * Write `scenes` back onto the board. A hand-built board (shots added without
 * a Director run) has no screenplay to hang them off, so the first scene
 * materializes a minimal one. Its `shots` stays empty, matching the convention
 * that `screenplay.shots` is what the Director wrote and `board.shots` is the
 * live direction.
 */
const withScenes = (
  board: StoryboardBoard,
  scenes: Scene[]
): StoryboardBoard => {
  if (board.screenplay) {
    return scenes === board.screenplay.scenes
      ? board
      : { ...board, screenplay: { ...board.screenplay, scenes } };
  }
  if (scenes.length === 0) {
    return board;
  }
  return {
    ...board,
    screenplay: {
      type: "screenplay",
      id: crypto.randomUUID(),
      title: board.title,
      shots: [],
      scenes
    }
  };
};

/** Put a shot in a scene, or out of every scene when `sceneId` is null. */
const withScene = (shot: Shot, sceneId: string | null): Shot => {
  if ((shot.scene_id ?? null) === sceneId) {
    return shot;
  }
  if (sceneId === null) {
    // Deleted rather than set to undefined: the key must not survive the
    // document's JSON round-trip as an explicit null-ish scene.
    const next = { ...shot };
    delete next.scene_id;
    return next;
  }
  return { ...shot, scene_id: sceneId };
};

/** Same shots in the same order — identity survives an unchanged renumber. */
const sameShots = (a: readonly Shot[], b: readonly Shot[]): boolean =>
  a.length === b.length && a.every((shot, i) => shot === b[i]);

/**
 * Finish a structural edit (PRD § 7.7.3): collect each scene's shots into one
 * run in the order the board already renders them, re-stamp `index` to
 * `0..n-1`, and drop every scene no shot is in. Returns null when neither
 * shots nor scenes moved, so a no-op records no undo entry.
 */
/**
 * Reconcile beat links and order after a structural shot change: drop dangling
 * `shot_id`s when a shot is deleted, and keep linked beats in the same order as
 * their shots while leaving unlinked beats in place.
 */
const syncBeatsAfterStructural = (
  beats: StoryboardBeat[] | undefined,
  nextShots: readonly Shot[]
): StoryboardBeat[] | undefined => {
  if (!beats || beats.length === 0) {
    return beats ? [...beats] : undefined;
  }
  const shotIndexById = new Map(
    nextShots.map((shot, idx) => [shot.id, idx])
  );
  let changed = false;
  const cleaned = beats.map((beat) => {
    if (beat.shot_id && !shotIndexById.has(beat.shot_id)) {
      changed = true;
      return { ...beat, shot_id: null };
    }
    return beat;
  });
  const linkedPositions: number[] = [];
  const linkedBeats: StoryboardBeat[] = [];
  cleaned.forEach((beat, pos) => {
    if (beat.shot_id && shotIndexById.has(beat.shot_id)) {
      linkedPositions.push(pos);
      linkedBeats.push(beat);
    }
  });
  const sortedLinked = [...linkedBeats].sort(
    (a, b) =>
      (shotIndexById.get(a.shot_id!) ?? 0) -
      (shotIndexById.get(b.shot_id!) ?? 0)
  );
  const reordered = [...cleaned];
  linkedPositions.forEach((pos, idx) => {
    if (reordered[pos] !== sortedLinked[idx]) {
      changed = true;
      reordered[pos] = sortedLinked[idx];
    }
  });
  return changed ? reordered : beats;
};

/**
 * Propagate editable shot fields back onto any beat linked to `shotId`.
 */
const syncBeatsAfterShotPatch = (
  beats: StoryboardBeat[] | undefined,
  shotId: string,
  patch: Partial<Shot>
): StoryboardBeat[] | undefined => {
  if (!beats || beats.length === 0) {
    return beats ? [...beats] : undefined;
  }
  if (
    patch.action === undefined &&
    patch.slug === undefined &&
    patch.duration_seconds === undefined &&
    patch.entity_ids === undefined
  ) {
    return beats;
  }
  let changed = false;
  const next = beats.map((beat) => {
    if (beat.shot_id !== shotId) {
      return beat;
    }
    const updated: StoryboardBeat = { ...beat };
    if (patch.action !== undefined && patch.action !== beat.line) {
      updated.line = patch.action;
      changed = true;
    }
    if (
      patch.slug !== undefined &&
      patch.slug.trim().length > 0 &&
      patch.slug.trim() !== beat.label
    ) {
      updated.label = patch.slug.trim();
      changed = true;
    }
    if (
      patch.duration_seconds !== undefined &&
      patch.duration_seconds !== beat.duration_seconds
    ) {
      updated.duration_seconds = patch.duration_seconds;
      changed = true;
    }
    if (
      patch.entity_ids !== undefined &&
      !isEqual(beat.entity_ids ?? [], patch.entity_ids)
    ) {
      updated.entity_ids = [...patch.entity_ids];
      changed = true;
    }
    return updated;
  });
  return changed ? next : beats;
};

const hasShotRenderedMedia = (shot: Shot): boolean =>
  Boolean(
    shot.keyframe ||
      shot.clip ||
      (shot.keyframe_versions && shot.keyframe_versions.length > 0) ||
      (shot.clip_versions && shot.clip_versions.length > 0)
  );

const structural = (
  board: StoryboardBoard,
  shots: readonly Shot[],
  scenes?: Scene[]
): StoryboardBoard | null => {
  const current = boardScenes(board);
  const source = scenes ?? current;
  // The caller's array order is the intent, so stamp it before grouping:
  // `sceneOrder` reads `index`, which is stale until this runs.
  const proposed = renumberShots([...shots]);
  const next = renumberShots(
    sceneOrder(proposed).flatMap((group) => group.shots)
  );
  const used = new Set(
    next.map((shot) => shot.scene_id).filter((id): id is string => !!id)
  );
  const pruned = source.filter((scene) => used.has(scene.id));
  const kept = pruned.length === source.length ? source : pruned;
  const sameScenes =
    kept.length === current.length &&
    kept.every((scene, i) => scene === current[i]);
  if (sameShots(next, board.shots) && sameScenes) {
    return null;
  }
  const syncedBeats = syncBeatsAfterStructural(board.beats, next);
  const nextBoard: StoryboardBoard = { ...board, shots: next };
  if (syncedBeats !== undefined) {
    nextBoard.beats = syncedBeats;
  }
  return withScenes(nextBoard, kept);
};

/**
 * The first scene-creating operation on a legacy board puts every unscened
 * shot in one new scene, in index order (PRD § 7.7.3). Returns the board's own
 * shots and scenes when there is nothing unscened to assign.
 */
const materializeLegacyScene = (
  board: StoryboardBoard
): { shots: readonly Shot[]; scenes: Scene[]; sceneId: string | null } => {
  const scenes = boardScenes(board);
  if (!board.shots.some((shot) => !shot.scene_id)) {
    return { shots: board.shots, scenes, sceneId: null };
  }
  const scene: Scene = {
    type: "scene",
    id: crypto.randomUUID(),
    slugline: ""
  };
  return {
    shots: board.shots.map((shot) =>
      shot.scene_id ? shot : withScene(shot, scene.id)
    ),
    scenes: [...scenes, scene],
    sceneId: scene.id
  };
};

/** A blank planned shot. `index` is stamped by the reindex that follows. */
const blankShot = (id: string, sceneId: string | null): Shot => {
  const shot: Shot = {
    type: "shot",
    id,
    index: 0,
    action: "",
    status: "planned"
  };
  return sceneId === null ? shot : withScene(shot, sceneId);
};

const patchShot = (
  board: StoryboardBoard,
  shotId: string,
  rawPatch: Partial<Shot>
): StoryboardBoard => {
  const target = board.shots.find((s) => s.id === shotId);
  if (!target) {
    return board;
  }
  const patch = sanitizeShotModelPatch(rawPatch);
  // A failure reason describes the failed status only; any other status
  // retires it.
  const clearsFailure =
    patch.status !== undefined &&
    patch.status !== "failed" &&
    target.failure_reason !== undefined;
  // SAFETY: Object.keys types keys as string[]. The keys come from a
  // Partial<Shot>, so each one names a Shot field.
  const keys = Object.keys(patch) as Array<keyof Shot>;
  const unchanged = keys.every((k) =>
    k === "still_model" || k === "clip_model"
      ? sameCleanShotModelRef(target[k], patch[k])
      : Object.is(target[k], patch[k])
  );
  if (unchanged && !clearsFailure) {
    return board;
  }
  const patched = (s: Shot): Shot => {
    const next = sanitizeShotModelRefs({ ...s, ...patch });
    if (clearsFailure) {
      delete next.failure_reason;
    }
    return next;
  };
  const syncedBeats = syncBeatsAfterShotPatch(board.beats, shotId, patch);
  const nextBoard: StoryboardBoard = {
    ...board,
    shots: board.shots.map((s) => (s.id === shotId ? patched(s) : s))
  };
  if (syncedBeats !== undefined) {
    nextBoard.beats = syncedBeats;
  }
  return nextBoard;
};

// ── Store ────────────────────────────────────────────────────────────────────

export const useStoryboardStore = create<StoryboardStoreState>((set, get) => {
  const getActiveSession = (boardId: string): StoryboardLiveSession | null => {
    const session = get().liveSessions[boardId];
    return session && !session.isDisposed() ? session : null;
  };

  const dispatchLiveOp = (
    boardId: string,
    op: StoryboardOperation,
    options?: StoryboardLiveOpOptions
  ): { handled: boolean; result: OptimisticApplyResult | null } => {
    const session = getActiveSession(boardId);
    if (!session) {
      return { handled: false, result: null };
    }
    const wasReady = session.isReady();
    const result = session.applyOp(op, options);
    if (wasReady) {
      return { handled: true, result };
    }
    return { handled: false, result: null };
  };

  return {
    boards: {},
    serverRevisions: {},
    history: {},
    liveSessions: {},
    liveHistories: {},
    liveRevisions: {},

    attachLiveSession: (boardId, session) => {
      const prev = get().liveSessions[boardId];
      if (prev && prev !== session) {
        prev.dispose();
      }
      set((state) => ({
        liveSessions: { ...state.liveSessions, [boardId]: session },
        liveHistories: {
          ...state.liveHistories,
          [boardId]: session.getHistorySummary()
        },
        liveRevisions: {
          ...state.liveRevisions,
          [boardId]: session.getConfirmedRevision()
        },
        history: clearHistory(state.history, boardId)
      }));
      void session.ready.catch(() => {
        if (get().liveSessions[boardId] === session) {
          get().detachLiveSession(boardId);
        }
      });
    },

    detachLiveSession: (boardId) => {
      const current = get().liveSessions[boardId];
      if (current) {
        current.dispose();
      }
      set((state) => {
        if (
          !(boardId in state.liveSessions) &&
          !(boardId in state.liveHistories) &&
          !(boardId in state.liveRevisions)
        ) {
          return state;
        }
        const liveSessions = { ...state.liveSessions };
        delete liveSessions[boardId];
        const liveHistories = { ...state.liveHistories };
        delete liveHistories[boardId];
        const liveRevisions = { ...state.liveRevisions };
        delete liveRevisions[boardId];
        return { liveSessions, liveHistories, liveRevisions };
      });
    },

    applyLiveDelta: (boardId, delta) =>
      set((state) => {
        const current = state.boards[boardId];
        if (!current) {
          return state;
        }
        return {
          boards: {
            ...state.boards,
            [boardId]: applyStoryboardDeltaToBoard(current, delta)
          }
        };
      }),

    applyLiveSnapshot: (boardId, doc, revision) =>
      set((state) => ({
        boards: {
          ...state.boards,
          [boardId]: liveDocumentToStoryboardBoard(
            boardId,
            doc,
            state.boards[boardId]
          )
        },
        liveRevisions: { ...state.liveRevisions, [boardId]: revision }
      })),

    setLiveHistory: (boardId, history) =>
      set((state) => ({
        liveHistories: { ...state.liveHistories, [boardId]: history }
      })),

    setLiveRevision: (boardId, revision) =>
      set((state) =>
        state.liveRevisions[boardId] === revision
          ? state
          : {
              liveRevisions: { ...state.liveRevisions, [boardId]: revision }
            }
      ),

    applyLiveOp: (boardId, op, options) => {
      const session = getActiveSession(boardId);
      if (!session) {
        return null;
      }
      return session.applyOp(op, options);
    },

    applyLiveBatch: (boardId, ops, options) => {
      const session = getActiveSession(boardId);
      if (!session) {
        return null;
      }
      return session.applyBatch(ops, options);
    },

    checkpoint: async (boardId, options) => {
      const session = getActiveSession(boardId);
      if (!session) {
        return null;
      }
      return session.checkpoint(options);
    },

    undo: (boardId) => {
      const session = getActiveSession(boardId);
      if (session) {
        session.undo();
        return;
      }
      set((state) => {
        const current = state.boards[boardId];
        if (!current) return state;
        const result = undoHistory(state.history, boardId, current);
        if (!result) return state;
        return {
          boards: {
            ...state.boards,
            [boardId]: withLiveTransient(result.restored, current, "undo")
          },
          history: result.history
        };
      });
    },

    redo: (boardId) => {
      const session = getActiveSession(boardId);
      if (session) {
        session.redo();
        return;
      }
      set((state) => {
        const current = state.boards[boardId];
        if (!current) return state;
        const result = redoHistory(state.history, boardId, current);
        if (!result) return state;
        return {
          boards: {
            ...state.boards,
            [boardId]: withLiveTransient(result.restored, current, "redo")
          },
          history: result.history
        };
      });
    },

  setServerRevision: (boardId, revision, acknowledgedBoard) => {
    set((state) => {
      const serverRevisions = { ...state.serverRevisions };
      if (revision === null) {
        delete serverRevisions[boardId];
      } else {
        serverRevisions[boardId] = revision;
      }
      return { serverRevisions };
    });
    if (revision !== null && acknowledgedBoard) {
      setAcknowledgedStoryboardSnapshot(boardId, revision, acknowledgedBoard);
    } else {
      clearAcknowledgedStoryboardSnapshot(boardId);
    }
  },

  loadBoard: (id, board, options) => {
    const prev = get().boards[id];
    const merged = { ...emptyBoard(id), ...board };
    const next: StoryboardBoard = {
      ...merged,
      id,
      screenplay: merged.screenplay
        ? sanitizeScreenplayModelRefs(merged.screenplay)
        : null,
      // A shot can carry an entity the board was never cast with — agents
      // write shots one at a time and forget the board. Widen the cast on
      // load so the chips, the pickers and the prompts agree.
      entityIds: [...boardEntityIdsWithShots(merged.entityIds, merged.shots)],
      shots: (() => {
        const restoredShots = board.shots.map((s) => {
          // Older boards stored the first completed still only as a take.
          // A sole take on a finished board has an unambiguous shot match.
          const firstStill =
            merged.setupStage === "done" &&
            !s.keyframe &&
            s.keyframe_versions?.length === 1
              ? s.keyframe_versions[0]
              : undefined;
          // Older boards also left a sole finished clip unselected. Restrict
          // this fallback strictly to legacy records: never auto-select
          // covered shots, inactive takes (`waits_for_pick` / `take`), scene
          // candidates (`covers`), composed clips, or media-edit revisions.
          const firstClip =
            merged.setupStage === "done" &&
            !s.clip &&
            !s.covered_by?.shot_id &&
            s.clip_versions?.length === 1 &&
            isLegacyUnselectedClip(s.clip_versions[0])
              ? s.clip_versions[0]
              : undefined;
          const restored: Shot = {
            ...s,
            status:
              firstClip
                ? ("rendered" as const)
                : s.status === "keyframe_generating"
                  ? firstStill
                    ? ("keyframe_ready" as const)
                    : ("planned" as const)
                  : s.status === "clip_generating"
                    ? ("keyframe_ready" as const)
                    : firstStill && s.status === "planned"
                      ? ("keyframe_ready" as const)
                      : s.status
          };
          if (firstStill) {
            restored.keyframe = firstStill;
          }
          if (firstClip) {
            restored.clip = firstClip;
          }
          return sanitizeShotModelRefs(restored);
        });
        // Backfill `covers` on active legacy scene clips that predate the
        // field so later take switches can restore their coverage windows.
        return restoredShots.map((s) => {
          if (!s.clip || s.clip.covers) {
            return s;
          }
          const inferred = inferLegacyCovers(restoredShots, s);
          if (!inferred) {
            return s;
          }
          const migratedClip: ClipVersion = { ...s.clip, covers: inferred };
          const versions = s.clip_versions?.map((version) =>
            !version.covers && sameMediaRef(version, migratedClip)
              ? { ...version, covers: inferred }
              : version
          );
          return versions
            ? { ...s, clip: migratedClip, clip_versions: versions }
            : { ...s, clip: migratedClip };
        });
      })(),
      updatedAt: Date.now()
    };
    if (merged.oneTake) {
      next.oneTake = sanitizeOneTakeDirection(merged.oneTake);
    }
    if (merged.sceneClips) {
      next.sceneClips = merged.sceneClips.map(sanitizeSceneClipDirection);
    }

    const session = getActiveSession(id);
    if (session) {
      if (options?.checkpoint) {
        const replaceDoc: Record<string, unknown> = {
          screenplay: next.screenplay,
          shots: next.shots,
          brief: next.brief,
          style: next.style,
          entityIds: next.entityIds,
          aspectRatio: next.aspectRatio,
          setupStage: next.setupStage,
          genre: next.genre,
          directorModel: next.directorModel,
          imageModel: next.imageModel,
          videoModel: next.videoModel
        };
        if (next.look_preset_ids !== undefined) {
          replaceDoc["look_preset_ids"] = next.look_preset_ids;
        }
        if (next.creativeContext !== undefined) {
          replaceDoc["creative_context"] = next.creativeContext;
        }
        if (next.importSource !== undefined) {
          replaceDoc["importSource"] = next.importSource;
        }
        if (next.setupShotCount !== undefined) {
          replaceDoc["setupShotCount"] = next.setupShotCount;
        }
        if (next.setupDirectedFrom !== undefined) {
          replaceDoc["setupDirectedFrom"] = next.setupDirectedFrom;
        }
        if (next.beats !== undefined) {
          replaceDoc["beats"] = next.beats;
        }
        if (next.oneTake !== undefined) {
          replaceDoc["one_take"] = next.oneTake;
        }
        if (next.sceneClips !== undefined) {
          replaceDoc["scene_clips"] = next.sceneClips;
        }
        const replaceOp: StoryboardOperation = {
          op: "replaceStoryboard",
          document: replaceDoc as unknown as Extract<
            StoryboardOperation,
            { op: "replaceStoryboard" }
          >["document"],
          ...(next.title.length > 0 && { name: next.title }),
          timelineId: next.timelineId
        };
        if (session.isReady()) {
          const res = session.applyOp(replaceOp, {
            label: "Restore storyboard"
          });
          if (res && !res.ok) {
            return;
          }
          const optDoc = session.getOptimisticDoc();
          if (optDoc) {
            set((state) => ({
              boards: {
                ...state.boards,
                [id]: liveDocumentToStoryboardBoard(id, optDoc, next)
              }
            }));
          }
          return;
        }
        session.applyOp(replaceOp, { label: "Restore storyboard" });
        set((state) => ({
          boards: { ...state.boards, [id]: next }
        }));
        return;
      }
      if (session.isReady()) {
        void session.reconcile();
        return;
      }
    }

    set((state) => {
      const patch: Partial<StoryboardStoreState> = {
        boards: { ...state.boards, [id]: next }
      };
      const liveSession = state.liveSessions[id];
      if (
        options?.checkpoint &&
        prev &&
        (!liveSession || liveSession.isDisposed())
      ) {
        patch.history = pushHistory(state.history, id, prev, null, Date.now());
      }
      return patch;
    });
  },

  ensureBoard: (id) =>
    set((state) =>
      state.boards[id]
        ? state
        : { boards: { ...state.boards, [id]: emptyBoard(id) } }
    ),

  applyMerged: (id, board) =>
    set((state) => {
      const previous = state.boards[id];
      const nextBoard = {
        ...board,
        id,
        screenplay: board.screenplay
          ? sanitizeScreenplayModelRefs(board.screenplay)
          : null,
        updatedAt: Date.now(),
        // Merged shots keep the draft's order but can carry stale or
        // duplicate indices; renumber so shot N is always index N.
        shots: renumberShots(sanitizeShotsModelRefs(board.shots))
      };
      if (board.oneTake) {
        nextBoard.oneTake = sanitizeOneTakeDirection(board.oneTake);
      }
      if (board.sceneClips) {
        nextBoard.sceneClips = board.sceneClips.map(sanitizeSceneClipDirection);
      }
      const liveSession = state.liveSessions[id];
      const rebasedHistory =
        previous && (!liveSession || liveSession.isDisposed())
          ? rebaseHistoryForMerge(state.history, id, (checkpoint) => {
              const [rebased] = rebaseDocumentSnapshots(
                [checkpoint],
                previous,
                nextBoard,
                storyboardMergeAdapter
              );
              return { ...rebased, shots: renumberShots(rebased.shots) };
            })
          : state.history;
      return {
        boards: { ...state.boards, [id]: nextBoard },
        history: rebasedHistory
      };
    }),

  removeBoard: (id) => {
    clearAcknowledgedStoryboardSnapshot(id);
    const liveSession = get().liveSessions[id];
    if (liveSession) {
      liveSession.dispose();
    }
    set((state) => {
      // A board entry can be gone while its revision/history linger — e.g.
      // useStoryboardServerSync sets the CAS token after `create` before any
      // loadBoard. Clear whichever of the maps still holds the id.
      if (
        !(id in state.boards) &&
        !(id in state.serverRevisions) &&
        !(id in state.history) &&
        !(id in state.liveSessions)
      ) {
        return state;
      }
      const boards = { ...state.boards };
      delete boards[id];
      // Drop the CAS token too, so re-creating this id later can't reuse a
      // stale revision (mirrors ScriptStore.removeScript).
      const serverRevisions = { ...state.serverRevisions };
      delete serverRevisions[id];
      const liveSessions = { ...state.liveSessions };
      delete liveSessions[id];
      const liveHistories = { ...state.liveHistories };
      delete liveHistories[id];
      const liveRevisions = { ...state.liveRevisions };
      delete liveRevisions[id];
      return {
        boards,
        serverRevisions,
        liveSessions,
        liveHistories,
        liveRevisions,
        history: clearHistory(state.history, id)
      };
    });
  },

  setScreenplay: (boardId, rawScreenplay) => {
    const screenplay = sanitizeScreenplayModelRefs(rawScreenplay);
    const session = getActiveSession(boardId);
    if (session && session.isReady()) {
      const setScreenplayOp: StoryboardOperation = {
        op: "setScreenplay",
        screenplay: screenplay as unknown as Extract<
          StoryboardOperation,
          { op: "setScreenplay" }
        >["screenplay"]
      };
      if (typeof screenplay.title === "string" && screenplay.title.trim().length > 0) {
        session.applyBatch(
          [setScreenplayOp, { op: "setBoardMeta", name: screenplay.title }],
          { label: "Set screenplay" }
        );
      } else {
        session.applyOp(setScreenplayOp, { label: "Set screenplay" });
      }
      return;
    }
    if (session && !session.isReady()) {
      const setScreenplayOp: StoryboardOperation = {
        op: "setScreenplay",
        screenplay: screenplay as unknown as Extract<
          StoryboardOperation,
          { op: "setScreenplay" }
        >["screenplay"]
      };
      if (typeof screenplay.title === "string" && screenplay.title.trim().length > 0) {
        session.applyBatch(
          [setScreenplayOp, { op: "setBoardMeta", name: screenplay.title }],
          { label: "Set screenplay" }
        );
      } else {
        session.applyOp(setScreenplayOp, { label: "Set screenplay" });
      }
    }
    set((state) => {
      const prev = state.boards[boardId];
      const board = prev ?? emptyBoard(boardId);
      const currentShots = new Map(board.shots.map((shot) => [shot.id, shot]));
      const shots = screenplay.shots.map((shot) => {
        const current = currentShots.get(shot.id);
        if (!current) return sanitizeShotModelRefs(shot);
        // A screenplay describes direction. Its media can predate renders
        // and version selections made on the live board while the agent ran.
        return sanitizeShotModelRefs({
          ...current,
          ...shot,
          keyframe: current.keyframe,
          keyframe_versions: current.keyframe_versions,
          clip: current.clip,
          clip_versions: current.clip_versions,
          covered_by: current.covered_by,
          status: current.status
        });
      });
      const next: StoryboardBoard = {
        ...board,
        screenplay,
        shots,
        title: screenplay.title || board.title,
        aspectRatio: screenplay.aspect_ratio ?? board.aspectRatio,
        style: screenplay.style_bible ?? board.style,
        // The screenplay's cast becomes the board's cast: `entityIds` is what
        // seasons every shot prompt, and a screenplay that names entities the
        // board does not carry would generate them out.
        entityIds: [
          ...boardEntityIdsWithShots(
            screenplay.entity_ids ?? board.entityIds,
            shots
          )
        ],
        // An explicit `brief` wins. A logline fills an empty brief only — the
        // editor directs *from* the brief, so a returned logline must never
        // overwrite what the user wrote.
        brief:
          screenplay.brief ??
          (board.brief.trim() ? board.brief : (screenplay.logline ?? "")),
        // Whatever wrote this screenplay, the record of what the last one was
        // directed from no longer describes the board. A Director run writes
        // its own fingerprint straight after this; every other writer — an
        // import, a restore, `ui_storyboard_set_screenplay` — leaves it clear,
        // so the genre step offers an explicit re-direct rather than claiming
        // the screenplay already answers the current inputs.
        setupDirectedFrom: null,
        updatedAt: Date.now()
      };
      const patch: Partial<StoryboardStoreState> = {
        boards: { ...state.boards, [boardId]: next }
      };
      const liveSession = state.liveSessions[boardId];
      // A (re-)direct that replaces an existing board is undoable; the first
      // screenplay on an empty board has nothing to step back to.
      if (prev && (!liveSession || liveSession.isDisposed())) {
        patch.history = pushHistory(
          state.history,
          boardId,
          prev,
          null,
          Date.now()
        );
      }
      return patch;
    });
  },

  applyTextEdit: (boardId, edit) => {
    if (
      dispatchLiveOp(
        boardId,
        {
          op: "applyTextEdit",
          screenplay: edit.screenplay as unknown as Extract<
            StoryboardOperation,
            { op: "applyTextEdit" }
          >["screenplay"],
          shots: edit.shots as unknown as Extract<
            StoryboardOperation,
            { op: "applyTextEdit" }
          >["shots"],
          brief: edit.brief,
          style: edit.style,
          entityIds: edit.entityIds,
          aspectRatio: edit.aspectRatio,
          genre: edit.genre,
          ...(edit.look_preset_ids !== undefined && {
            look_preset_ids: edit.look_preset_ids
          })
        },
        { groupId: "text", label: "Edit storyboard text" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) => ({ ...b, ...edit }), {
        coalesceKey: "text"
      })
    );
  },

  setBrief: (boardId, brief) => {
    if (
      dispatchLiveOp(
        boardId,
        { op: "setBoardMeta", brief },
        { groupId: "brief", label: "Edit brief" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(
        state,
        boardId,
        (b) => (b.brief === brief ? null : { ...b, brief }),
        { coalesceKey: "brief" }
      )
    );
  },

  setStyle: (boardId, style) => {
    if (
      dispatchLiveOp(
        boardId,
        { op: "setBoardMeta", style },
        { groupId: "style", label: "Edit style" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(
        state,
        boardId,
        (b) => (b.style === style ? null : { ...b, style }),
        { coalesceKey: "style" }
      )
    );
  },

  setLookPresetIds: (boardId, ids) => {
    if (
      dispatchLiveOp(
        boardId,
        { op: "setBoardMeta", look_preset_ids: [...ids] },
        { label: "Update look presets" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (board) =>
        JSON.stringify(board.look_preset_ids ?? []) === JSON.stringify(ids)
          ? null
          : { ...board, look_preset_ids: [...ids] }
      )
    );
  },

  setCreativeContext: (boardId, creativeContext) => {
    if (
      dispatchLiveOp(
        boardId,
        { op: "setBoardMeta", creative_context: creativeContext ?? null },
        { label: "Update creative context" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (board) => {
        if (board.creativeContext === creativeContext) return null;
        if (creativeContext === undefined) {
          const next = { ...board };
          delete next.creativeContext;
          return next;
        }
        return { ...board, creativeContext };
      })
    );
  },

  setSetup: (boardId, patch) => {
    const metaOp: Extract<StoryboardOperation, { op: "setBoardMeta" }> = {
      op: "setBoardMeta",
      ...(patch.brief !== undefined && { brief: patch.brief }),
      ...(patch.genre !== undefined && { genre: patch.genre }),
      ...(patch.stage !== undefined && { setupStage: patch.stage }),
      ...(patch.shotCount !== undefined && { setupShotCount: patch.shotCount }),
      ...(patch.directedFrom !== undefined && {
        setupDirectedFrom: patch.directedFrom
      }),
      ...(patch.importSource !== undefined && {
        importSource: patch.importSource
      }),
      ...(patch.creative_context !== undefined && {
        creative_context: patch.creative_context
      }),
      ...(patch.production_review_fingerprint !== undefined && {
        production_review_fingerprint: patch.production_review_fingerprint
      })
    };
    const groupId = `setup:${Object.keys(patch).sort().join(",")}`;
    if (dispatchLiveOp(boardId, metaOp, { groupId, label: "Update setup" }).handled) {
      return;
    }
    set((state) =>
      withBoard(
        state,
        boardId,
        (b) => {
          const next: StoryboardBoard = { ...b };
          if (
            patch.creative_context !== undefined ||
            patch.production_review_fingerprint !== undefined
          ) {
            const screenplay: Screenplay & {
              creative_context?: CreativeContext;
              production_review_fingerprint?: string;
            } = {
              ...(b.screenplay ?? {
                type: "screenplay" as const,
                id: crypto.randomUUID(),
                title: b.title,
                shots: [...b.shots]
              })
            };
            if (patch.creative_context !== undefined) {
              screenplay.creative_context = patch.creative_context;
            }
            if (patch.production_review_fingerprint !== undefined) {
              screenplay.production_review_fingerprint =
                patch.production_review_fingerprint;
            }
            next.screenplay = screenplay;
            if (patch.creative_context !== undefined) {
              next.creativeContext = patch.creative_context;
            }
          }
          if (patch.brief !== undefined) next.brief = patch.brief;
          if (patch.genre !== undefined) next.genre = patch.genre;
          if (patch.stage !== undefined) next.setupStage = patch.stage;
          if (patch.shotCount !== undefined) {
            next.setupShotCount = patch.shotCount;
          }
          if (patch.directedFrom !== undefined) {
            next.setupDirectedFrom = patch.directedFrom;
          }
          if (patch.importSource !== undefined) {
            next.importSource = patch.importSource;
          }
          return next.brief === b.brief &&
            next.screenplay === b.screenplay &&
            next.genre === b.genre &&
            next.setupStage === b.setupStage &&
            next.setupShotCount === b.setupShotCount &&
            next.setupDirectedFrom === b.setupDirectedFrom &&
            next.importSource === b.importSource
            ? null
            : next;
        },
        // Typing in a setup field coalesces the same way a brief edit does.
        { coalesceKey: groupId }
      )
    );
  },

  setOneTake: (boardId, rawOneTake) => {
    const oneTake = sanitizeOneTakeDirection(rawOneTake);
    if (
      dispatchLiveOp(
        boardId,
        { op: "setOneTake", oneTake },
        { groupId: "oneTake", label: "Update one-take direction" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(
        state,
        boardId,
        (b) => (isEqual(b.oneTake, oneTake) ? null : { ...b, oneTake }),
        // Typing in a section is one undo step, as for the brief.
        { coalesceKey: "oneTake" }
      )
    );
  },

  setSceneClip: (boardId, rawSceneClip) => {
    const sceneClip = sanitizeSceneClipDirection(rawSceneClip);
    if (
      dispatchLiveOp(
        boardId,
        { op: "setSceneClip", sceneClip },
        { label: "Update scene clip" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) => {
        const next = upsertSceneClip(b.sceneClips ?? [], sceneClip);
        return isEqual(b.sceneClips ?? [], next)
          ? null
          : { ...b, sceneClips: next };
      })
    );
  },

  removeSceneClip: (boardId, sceneClipId) => {
    if (
      dispatchLiveOp(
        boardId,
        { op: "removeSceneClip", sceneClipId },
        { label: "Remove scene clip" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) =>
        b.sceneClips?.some((clip) => clip.id === sceneClipId)
          ? {
              ...b,
              sceneClips: b.sceneClips.filter((clip) => clip.id !== sceneClipId)
            }
          : null
      )
    );
  },

  setSceneClips: (boardId, rawSceneClips) => {
    const sceneClips = rawSceneClips.map(sanitizeSceneClipDirection);
    if (
      dispatchLiveOp(
        boardId,
        { op: "setSceneClips", sceneClips },
        { label: "Update scene clips" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) =>
        isEqual(b.sceneClips ?? [], sceneClips) ? null : { ...b, sceneClips }
      )
    );
  },

  setBeats: (boardId, beats) => {
    if (
      dispatchLiveOp(
        boardId,
        {
          op: "setBeats",
          // SAFETY: StoryboardBeat matches the looseObject schema fields at runtime.
          beats: [...beats] as unknown as Extract<
            StoryboardOperation,
            { op: "setBeats" }
          >["beats"]
        },
        { label: "Update beats" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) =>
        isEqual(b.beats ?? [], beats) ? null : { ...b, beats: [...beats] }
      )
    );
  },

  addBeat: (boardId, beat, index) => {
    const addBeatOp: Extract<StoryboardOperation, { op: "addBeat" }> = {
      op: "addBeat",
      // SAFETY: StoryboardBeat matches the looseObject schema fields at runtime.
      beat: beat as unknown as Extract<
        StoryboardOperation,
        { op: "addBeat" }
      >["beat"]
    };
    if (typeof index === "number" && Number.isInteger(index) && index >= 0) {
      addBeatOp.index = index;
    }
    if (dispatchLiveOp(boardId, addBeatOp, { label: "Add beat" }).handled) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) => {
        const next = [...(b.beats ?? [])];
        const at =
          typeof index === "number" && Number.isInteger(index)
            ? Math.max(0, Math.min(next.length, index))
            : next.length;
        next.splice(at, 0, beat);
        return { ...b, beats: next };
      })
    );
  },

  updateBeat: (boardId, beatId, patch) => {
    const livePatch: StoryboardBeatPatch = {};
    if ("label" in patch && patch.label !== undefined) {
      livePatch.label = patch.label;
    }
    if ("line" in patch && patch.line !== undefined) {
      livePatch.line = patch.line;
    }
    if ("duration_seconds" in patch) {
      livePatch.duration_seconds = patch.duration_seconds ?? null;
    }
    if ("entity_ids" in patch) {
      livePatch.entity_ids = patch.entity_ids ?? null;
    }
    if ("shot_id" in patch) {
      livePatch.shot_id = patch.shot_id ?? null;
    }
    const groupId = `beat:${beatId}:${Object.keys(patch).sort().join(",")}`;
    if (
      dispatchLiveOp(
        boardId,
        { op: "updateBeat", beatId, patch: livePatch },
        { groupId, label: "Edit beat" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(
        state,
        boardId,
        (b) => {
          const current = b.beats ?? [];
          const idx = current.findIndex((entry) => entry.id === beatId);
          if (idx === -1) return null;
          const updated: StoryboardBeat = { ...current[idx], ...patch };
          if (isEqual(current[idx], updated)) return null;
          const nextBeats = [...current];
          nextBeats[idx] = updated;

          let nextShots = b.shots;
          const linkedShotId = updated.shot_id ?? null;
          if (linkedShotId) {
            const shotIdx = b.shots.findIndex((s) => s.id === linkedShotId);
            if (shotIdx !== -1) {
              const target = b.shots[shotIdx];
              const shotPatch: Partial<Shot> = {};
              if (patch.line !== undefined && patch.line !== target.action) {
                shotPatch.action = patch.line;
              }
              if (
                patch.label !== undefined &&
                patch.label.trim().length > 0 &&
                patch.label.trim() !== (target.slug ?? "")
              ) {
                shotPatch.slug = patch.label.trim();
              }
              if (
                patch.duration_seconds !== undefined &&
                patch.duration_seconds !== target.duration_seconds
              ) {
                shotPatch.duration_seconds = patch.duration_seconds;
              }
              if (
                patch.entity_ids !== undefined &&
                !isEqual(target.entity_ids ?? [], patch.entity_ids)
              ) {
                shotPatch.entity_ids = [...patch.entity_ids];
              }
              if (Object.keys(shotPatch).length > 0) {
                nextShots = b.shots.map((s) =>
                  s.id === linkedShotId
                    ? sanitizeShotModelRefs({ ...s, ...shotPatch })
                    : s
                );
              }
            }
          }

          return { ...b, beats: nextBeats, shots: nextShots };
        },
        {
          coalesceKey: groupId
        }
      )
    );
  },

  removeBeat: (boardId, beatId) => {
    if (
      dispatchLiveOp(
        boardId,
        { op: "removeBeat", beatId },
        { label: "Remove beat" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) => {
        const current = b.beats ?? [];
        const removed = current.find((entry) => entry.id === beatId);
        if (!removed) return null;
        const nextBeats = current.filter((entry) => entry.id !== beatId);
        const linkedShot = removed.shot_id
          ? b.shots.find((s) => s.id === removed.shot_id)
          : undefined;
        if (linkedShot && !hasShotRenderedMedia(linkedShot)) {
          const nextBoard = structural(
            { ...b, beats: nextBeats },
            b.shots.filter((s) => s.id !== linkedShot.id)
          );
          if (nextBoard) {
            return {
              ...nextBoard,
              activeShotId:
                b.activeShotId === linkedShot.id ? null : b.activeShotId
            };
          }
        }
        return {
          ...b,
          beats: nextBeats
        };
      })
    );
  },

  moveBeat: (boardId, beatId, toIndex) => {
    if (
      dispatchLiveOp(
        boardId,
        { op: "moveBeat", beatId, toIndex: Math.max(0, Math.floor(toIndex)) },
        { label: "Move beat" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) => {
        const current = b.beats ?? [];
        const from = current.findIndex((entry) => entry.id === beatId);
        if (from === -1) return null;
        const clamped = Math.max(0, Math.min(current.length - 1, toIndex));
        if (from === clamped) return null;
        const nextBeats = [...current];
        const [item] = nextBeats.splice(from, 1);
        nextBeats.splice(clamped, 0, item);

        const desiredShotOrder = nextBeats
          .map((beat) => beat.shot_id)
          .filter((id): id is string => Boolean(id));
        if (desiredShotOrder.length > 1) {
          const shotById = new Map(b.shots.map((s) => [s.id, s]));
          const desiredSet = new Set(desiredShotOrder);
          const linkedSlots: number[] = [];
          b.shots.forEach((shot, i) => {
            if (desiredSet.has(shot.id)) {
              linkedSlots.push(i);
            }
          });
          const orderedLinkedShots = desiredShotOrder
            .map((id) => shotById.get(id))
            .filter((s): s is Shot => Boolean(s));
          if (orderedLinkedShots.length === linkedSlots.length) {
            const proposedShots = [...b.shots];
            linkedSlots.forEach((slot, i) => {
              proposedShots[slot] = orderedLinkedShots[i];
            });
            if (scenesAreContiguous(proposedShots)) {
              const moved = structural(
                { ...b, beats: nextBeats },
                proposedShots
              );
              if (moved) {
                return moved;
              }
            }
          }
        }
        return { ...b, beats: nextBeats };
      })
    );
  },

  setEntityIds: (boardId, entityIds) => {
    if (
      dispatchLiveOp(
        boardId,
        { op: "setEntityIds", entityIds: [...entityIds] },
        { label: "Update entities" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) => {
        if (
          b.entityIds.length === entityIds.length &&
          b.entityIds.every((id, i) => id === entityIds[i])
        ) {
          return null;
        }
        // A shot's explicit list widens the cast again on load, so an entity
        // taken off the board also leaves every shot and beat that names it.
        const kept = new Set(entityIds);
        const removed = new Set(b.entityIds.filter((id) => !kept.has(id)));
        const shots =
          removed.size === 0
            ? b.shots
            : b.shots.map((shot) =>
                shot.entity_ids?.some((id) => removed.has(id))
                  ? {
                      ...shot,
                      entity_ids: shot.entity_ids.filter(
                        (id) => !removed.has(id)
                      )
                    }
                  : shot
              );
        const beats =
          removed.size === 0 || !b.beats
            ? b.beats
            : b.beats.map((beat) =>
                beat.entity_ids?.some((id) => removed.has(id))
                  ? {
                      ...beat,
                      entity_ids: beat.entity_ids.filter(
                        (id) => !removed.has(id)
                      )
                    }
                  : beat
              );
        const nextBoard: StoryboardBoard = {
          ...b,
          entityIds,
          shots
        };
        if (beats !== undefined) {
          nextBoard.beats = beats;
        }
        return nextBoard;
      })
    );
  },

  toggleShotEntity: (boardId, shotId, entityId, currentIds) => {
    if (
      dispatchLiveOp(
        boardId,
        { op: "toggleShotEntity", shotId, entityId, currentIds },
        { label: "Toggle shot entity" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) => {
        const target = b.shots.find((s) => s.id === shotId);
        if (!target) {
          return null;
        }
        const base = target.entity_ids ?? currentIds;
        const entity_ids = base.includes(entityId)
          ? base.filter((id) => id !== entityId)
          : [...base, entityId];
        return patchShot(b, shotId, { entity_ids });
      })
    );
  },

  setTitle: (boardId, title) => {
    if (
      dispatchLiveOp(
        boardId,
        { op: "setBoardMeta", name: title },
        { groupId: "title", label: "Rename storyboard" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(
        state,
        boardId,
        (b) => (b.title === title ? null : { ...b, title }),
        { coalesceKey: "title" }
      )
    );
  },

  setAspectRatio: (boardId, aspectRatio) => {
    if (
      dispatchLiveOp(
        boardId,
        { op: "setBoardMeta", aspectRatio },
        { label: "Change aspect ratio" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) =>
        b.aspectRatio === aspectRatio ? null : { ...b, aspectRatio }
      )
    );
  },

  setDirectorModel: (boardId, model) => {
    if (
      dispatchLiveOp(
        boardId,
        {
          op: "setBoardMeta",
          directorModel: model as unknown as Extract<
            StoryboardOperation,
            { op: "setBoardMeta" }
          >["directorModel"]
        },
        { label: "Change director model" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) =>
        b.directorModel?.id === model?.id &&
        b.directorModel?.provider === model?.provider
          ? null
          : { ...b, directorModel: model }
      )
    );
  },

  setImageModel: (boardId, model) => {
    if (
      dispatchLiveOp(
        boardId,
        {
          op: "setBoardMeta",
          imageModel: model as unknown as Extract<
            StoryboardOperation,
            { op: "setBoardMeta" }
          >["imageModel"]
        },
        { label: "Change image model" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) =>
        b.imageModel?.id === model?.id &&
        b.imageModel?.provider === model?.provider
          ? null
          : { ...b, imageModel: model }
      )
    );
  },

  setVideoModel: (boardId, model) => {
    if (
      dispatchLiveOp(
        boardId,
        {
          op: "setBoardMeta",
          videoModel: model as unknown as Extract<
            StoryboardOperation,
            { op: "setBoardMeta" }
          >["videoModel"]
        },
        { label: "Change video model" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) =>
        b.videoModel?.id === model?.id &&
        b.videoModel?.provider === model?.provider
          ? null
          : { ...b, videoModel: model }
      )
    );
  },

  setTimelineLink: (boardId, timelineId) => {
    if (
      dispatchLiveOp(boardId, { op: "setBoardMeta", timelineId }).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(
        state,
        boardId,
        (b) => (b.timelineId === timelineId ? null : { ...b, timelineId }),
        // A timeline handoff isn't an authoring edit — keep it out of undo.
        false
      )
    );
  },

  setScriptLink: (boardId, scriptId, lineIdsByShotId, textByLineId) => {
    if (
      dispatchLiveOp(boardId, {
        op: "setScriptLink",
        scriptId,
        lineIdsByShotId,
        textByLineId: Object.fromEntries(textByLineId)
      }).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(
        state,
        boardId,
        (b) => {
          if (!b.screenplay) {
            return null;
          }
          const shots = linkedShots(b.shots, lineIdsByShotId, textByLineId);
          return {
            ...b,
            screenplay: { ...b.screenplay, script_id: scriptId, shots },
            shots
          };
        },
        // A link is a handoff between two documents, not an authoring edit.
        false
      )
    );
  },

  reprojectShots: (boardId, source, shotIds) => {
    const currentBoard = get().boards[boardId];
    if (currentBoard && getActiveSession(boardId)) {
      const nextShots = reprojectedShots(currentBoard.shots, source, shotIds);
      if (nextShots === currentBoard.shots) {
        return;
      }
      const prevById = new Map(currentBoard.shots.map((s) => [s.id, s]));
      const shotPatches = nextShots
        .filter((s) => prevById.get(s.id) !== s)
        .map((s) => ({
          shotId: s.id,
          dialogue: s.dialogue ?? null,
          narration: s.narration ?? null,
          script_text_snapshot: s.script_text_snapshot ?? null,
          ...(s.duration_seconds !== undefined && {
            duration_seconds: s.duration_seconds
          }),
          ...(s.duration_source !== undefined && {
            duration_source: s.duration_source
          })
        }));
      if (
        dispatchLiveOp(
          boardId,
          { op: "reprojectScriptShots", shotPatches },
          { label: "Reproject script shots" }
        ).handled
      ) {
        return;
      }
    }
    set((state) =>
      withBoard(state, boardId, (b) => {
        const shots = reprojectedShots(b.shots, source, shotIds);
        if (shots === b.shots) {
          return null;
        }
        // Both fields land in one board write, so the autosave sends one CAS
        // update — never a snapshot without the text it snapshots.
        return {
          ...b,
          screenplay: b.screenplay ? { ...b.screenplay, shots } : b.screenplay,
          shots
        };
      })
    );
  },

  clearScriptLink: (boardId) => {
    if (dispatchLiveOp(boardId, { op: "clearScriptLink" }).handled) {
      return;
    }
    set((state) =>
      withBoard(
        state,
        boardId,
        (b) => {
          const shots = unlinkedShots(b.shots);
          const screenplay = unlinkedScreenplay(b.screenplay);
          if (shots === b.shots && screenplay === b.screenplay) {
            return null;
          }
          return {
            ...b,
            screenplay: screenplay ? { ...screenplay, shots } : screenplay,
            shots
          };
        },
        false
      )
    );
  },

  upsertShot: (boardId, rawShot) => {
    const shot = sanitizeShotModelRefs(rawShot);
    if (
      dispatchLiveOp(
        boardId,
        {
          op: "upsertShot",
          shot: shot as unknown as Extract<
            StoryboardOperation,
            { op: "upsertShot" }
          >["shot"]
        },
        { label: "Upsert shot" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) => {
        const existing = b.shots.find((s) => s.id === shot.id);
        if (existing && isEqual(existing, shot)) {
          return null;
        }
        return {
          ...b,
          shots: existing
            ? b.shots.map((s) => (s.id === shot.id ? shot : s))
            : [...b.shots, shot]
        };
      })
    );
  },

  updateShot: (boardId, shotId, patch) => {
    const cleanPatch = sanitizeShotModelPatch(patch);
    const keys = Object.keys(cleanPatch).sort();
    const groupId = `shot:${shotId}:${keys.join(",")}`;
    const hasUndefinedRemoval = keys.some(
      (k) => (cleanPatch as Record<string, unknown>)[k] === undefined
    );
    const existingShot = get().boards[boardId]?.shots.find(
      (s) => s.id === shotId
    );
    let liveOp: StoryboardOperation;
    if (hasUndefinedRemoval && existingShot) {
      // Encode explicit field removals by replacing the shot with undefined
      // keys deleted rather than coercing optional non-nullable fields to null.
      const nextShotRecord: Record<string, unknown> = { ...existingShot };
      for (const k of keys) {
        const val = (cleanPatch as Record<string, unknown>)[k];
        if (val === undefined) {
          delete nextShotRecord[k];
        } else {
          nextShotRecord[k] = val;
        }
      }
      if (
        cleanPatch.status !== undefined &&
        cleanPatch.status !== "failed" &&
        "failure_reason" in nextShotRecord
      ) {
        delete nextShotRecord["failure_reason"];
      }
      const nextShot = sanitizeShotModelRefs(nextShotRecord as unknown as Shot);
      liveOp = {
        op: "upsertShot",
        shot: nextShot as unknown as Extract<
          StoryboardOperation,
          { op: "upsertShot" }
        >["shot"]
      };
    } else {
      const definedPatch: Record<string, unknown> = {};
      for (const k of keys) {
        const val = (cleanPatch as Record<string, unknown>)[k];
        if (val !== undefined) {
          definedPatch[k] = val;
        }
      }
      if (Object.keys(definedPatch).length === 0) {
        return;
      }
      const singleKey =
        Object.keys(definedPatch).length === 1
          ? Object.keys(definedPatch)[0]!
          : null;
      liveOp =
        singleKey !== null && DIRECT_SHOT_PATCH_FIELDS.has(singleKey)
          ? {
              op: "patchShotField",
              shotId,
              field: singleKey as StoryboardShotFieldName,
              value: definedPatch[singleKey]
            }
          : {
              op: "updateShot",
              shotId,
              patch: definedPatch
            };
    }
    if (
      dispatchLiveOp(boardId, liveOp, {
        groupId,
        label: "Edit shot"
      }).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) => patchShot(b, shotId, patch), {
        // Fold a run of edits to the same field(s) of one shot (typing a
        // prompt) into a single undo step.
        coalesceKey: groupId
      })
    );
  },

  applyShotDraft: (boardId, shotId, commit) => {
    const cleanDraftPatch = sanitizeShotModelPatch(commit.shot) as Record<
      string,
      unknown
    >;
    const hasUndefinedDraftRemoval = Object.values(cleanDraftPatch).some(
      (v) => v === undefined
    );
    const definedDraftPatch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(cleanDraftPatch)) {
      if (v !== undefined) {
        definedDraftPatch[k] = v;
      }
    }
    if (
      dispatchLiveOp(
        boardId,
        {
          op: "applyShotDraft",
          shotId,
          patch: hasUndefinedDraftRemoval
            ? definedDraftPatch
            : normalizeUndefinedToNull(cleanDraftPatch),
          sceneId: commit.sceneId,
          ...(commit.lighting !== undefined && { lighting: commit.lighting })
        },
        { label: "Update shot" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (board) => {
        const target = board.shots.find((shot) => shot.id === shotId);
        if (!target) {
          return null;
        }
        let next = patchShot(board, shotId, commit.shot);
        if ((target.scene_id ?? null) !== commit.sceneId) {
          const seeded = materializeLegacyScene(next);
          const targetSceneId = commit.sceneId ?? seeded.sceneId;
          const ordered = sceneOrder(seeded.shots).flatMap(
            (group) => group.shots
          );
          const from = ordered.findIndex((shot) => shot.id === shotId);
          const moved = withScene(ordered[from], targetSceneId);
          const rest = ordered.filter((shot) => shot.id !== shotId);
          const run = rest.flatMap((shot, index) =>
            (shot.scene_id ?? null) === targetSceneId ? [index] : []
          );
          const at =
            run.length > 0
              ? run[0] + run.length
              : Math.min(Math.max(from, 0), rest.length);
          next =
            structural(
              next,
              [...rest.slice(0, at), moved, ...rest.slice(at)],
              seeded.scenes
            ) ?? next;
        }
        if (commit.sceneId && commit.lighting !== undefined) {
          const scenes = boardScenes(next);
          const scene = scenes.find(
            (candidate) => candidate.id === commit.sceneId
          );
          if (scene && scene.lighting !== commit.lighting) {
            next =
              structural(
                next,
                next.shots,
                scenes.map((candidate) =>
                  candidate.id === commit.sceneId
                    ? { ...candidate, lighting: commit.lighting }
                    : candidate
                )
              ) ?? next;
          }
        }
        return next === board ? null : next;
      })
    );
  },

  setShotStatus: (boardId, shotId, status, failureReason) => {
    const reason = failureReason?.trim();
    const setShotStatusOp: Extract<
      StoryboardOperation,
      { op: "setShotStatus" }
    > = {
      op: "setShotStatus",
      shotId,
      status
    };
    if (status === "failed" && reason) {
      setShotStatusOp.failureReason = reason;
    }
    if (dispatchLiveOp(boardId, setShotStatusOp).handled) {
      return;
    }
    set((state) => {
      const patch: Partial<Shot> =
        status === "failed" && reason
          ? { status, failure_reason: reason }
          : { status };
      // Generation lifecycle, not an authoring edit — keep it out of undo.
      return withBoard(state, boardId, (b) => patchShot(b, shotId, patch), false);
    });
  },

  setShotKeyframe: (boardId, shotId, keyframe) => {
    if (
      dispatchLiveOp(
        boardId,
        {
          op: "setShotKeyframe",
          shotId,
          keyframe: keyframe as unknown as Extract<
            StoryboardOperation,
            { op: "setShotKeyframe" }
          >["keyframe"]
        },
        { label: "Set keyframe" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) => {
        const target = b.shots.find((s) => s.id === shotId);
        if (!target) {
          return b;
        }
        // Preserve every still; the new render becomes the selected keyframe.
        const versions =
          target.keyframe_versions ??
          (target.keyframe ? [target.keyframe] : []);
        const exists = versions.some((v) => sameMediaRef(v, keyframe));
        return patchShot(b, shotId, {
          keyframe,
          keyframe_versions: exists ? versions : [...versions, keyframe]
        });
      })
    );
  },

  setShotClipEdits: (boardId, shotId, update) => {
    const currentBoard = get().boards[boardId];
    const currentTarget = currentBoard?.shots.find((s) => s.id === shotId);
    if (currentTarget && getActiveSession(boardId)) {
      const nextEdits = update(currentTarget.clip_edits ?? []);
      if (
        dispatchLiveOp(boardId, {
          op: "setShotClipEdits",
          shotId,
          // SAFETY: ClipEdit matches the looseObject schema fields at runtime.
          clipEdits: nextEdits as unknown as Extract<
            StoryboardOperation,
            { op: "setShotClipEdits" }
          >["clipEdits"]
        }).handled
      ) {
        return;
      }
    }
    set((state) => {
      const board = state.boards[boardId];
      if (!board) {
        return state;
      }
      const target = board.shots.find((s) => s.id === shotId);
      if (!target) {
        return state;
      }
      const nextEdits = update(target.clip_edits ?? []);
      const nextBoard = patchShot(board, shotId, { clip_edits: nextEdits });
      if (nextBoard === board) {
        return state;
      }
      const now = Date.now();
      const history = pruneIncompatibleClipEditFuture(
        state.history,
        boardId,
        shotId,
        nextEdits
      );
      return {
        boards: { ...state.boards, [boardId]: { ...nextBoard, updatedAt: now } },
        ...(history !== state.history && { history })
      };
    });
  },

  setShotTakeNotes: (boardId, shotId, update) => {
    const currentBoard = get().boards[boardId];
    const currentTarget = currentBoard?.shots.find((s) => s.id === shotId);
    if (currentTarget && getActiveSession(boardId)) {
      const nextNotes = update(currentTarget.take_notes ?? []);
      if (
        dispatchLiveOp(boardId, {
          op: "setShotTakeNotes",
          shotId,
          // SAFETY: TakeNote matches the looseObject schema fields at runtime.
          takeNotes: nextNotes as unknown as Extract<
            StoryboardOperation,
            { op: "setShotTakeNotes" }
          >["takeNotes"]
        }).handled
      ) {
        return;
      }
    }
    set((state) =>
      withBoard(
        state,
        boardId,
        (b) => {
          const target = b.shots.find((s) => s.id === shotId);
          return target
            ? patchShot(b, shotId, {
                take_notes: update(target.take_notes ?? [])
              })
            : null;
        },
        false
      )
    );
  },

  setShotClip: (boardId, shotId, clip) => {
    if (
      dispatchLiveOp(
        boardId,
        {
          op: "setShotClip",
          shotId,
          clip: clip as unknown as Extract<
            StoryboardOperation,
            { op: "setShotClip" }
          >["clip"]
        },
        { label: "Set clip" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) => {
        const target = b.shots.find((s) => s.id === shotId);
        if (!target) {
          return b;
        }
        const selected = withoutWaitsForPick(clip);
        // Preserve every take; the new render becomes the selected clip.
        const versions =
          target.clip_versions ?? (target.clip ? [target.clip] : []);
        const exists = versions.some((v) => sameMediaRef(v, selected));
        const nextVersions = exists
          ? clearWaitsForPickInVersions(versions, selected)
          : [...versions, selected];
        return patchShot(b, shotId, {
          clip: selected,
          clip_versions: nextVersions
        });
      })
    );
  },

  setShotClipWithEdits: (boardId, shotId, clip, updateEdits) => {
    const currentTarget = get().boards[boardId]?.shots.find(
      (s) => s.id === shotId
    );
    if (currentTarget && getActiveSession(boardId)) {
      const nextEdits = updateEdits(currentTarget.clip_edits ?? []);
      if (
        dispatchLiveOp(
          boardId,
          {
            op: "setShotClip",
            shotId,
            clip: clip as unknown as Extract<
              StoryboardOperation,
              { op: "setShotClip" }
            >["clip"],
            // SAFETY: ClipEdit matches the looseObject schema fields at runtime.
            clipEdits: nextEdits as unknown as Extract<
              StoryboardOperation,
              { op: "setShotClip" }
            >["clipEdits"]
          },
          { label: "Set clip with edits" }
        ).handled
      ) {
        return;
      }
    }
    set((state) =>
      withBoard(state, boardId, (b) => {
        const target = b.shots.find((s) => s.id === shotId);
        if (!target) {
          return b;
        }
        const selected = withoutWaitsForPick(clip);
        const versions =
          target.clip_versions ?? (target.clip ? [target.clip] : []);
        const exists = versions.some((v) => sameMediaRef(v, selected));
        const nextVersions = exists
          ? clearWaitsForPickInVersions(versions, selected)
          : [...versions, selected];
        return patchShot(b, shotId, {
          clip: selected,
          clip_versions: nextVersions,
          clip_edits: updateEdits(target.clip_edits ?? [])
        });
      })
    );
  },

  appendShotKeyframeVersion: (boardId, shotId, keyframe) => {
    if (
      dispatchLiveOp(
        boardId,
        {
          op: "appendShotKeyframeVersion",
          shotId,
          keyframe: keyframe as unknown as Extract<
            StoryboardOperation,
            { op: "appendShotKeyframeVersion" }
          >["keyframe"]
        },
        { label: "Add keyframe version" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) => {
        const target = b.shots.find((s) => s.id === shotId);
        if (!target) {
          return null;
        }
        const versions =
          target.keyframe_versions ??
          (target.keyframe ? [target.keyframe] : []);
        if (versions.some((version) => sameMediaRef(version, keyframe))) {
          return null;
        }
        return patchShot(b, shotId, {
          keyframe_versions: [...versions, keyframe]
        });
      })
    );
  },

  appendShotClipVersion: (boardId, shotId, clip) => {
    if (
      dispatchLiveOp(
        boardId,
        {
          op: "appendShotClipVersion",
          shotId,
          clip: clip as unknown as Extract<
            StoryboardOperation,
            { op: "appendShotClipVersion" }
          >["clip"]
        },
        { label: "Add clip version" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) => {
        const target = b.shots.find((s) => s.id === shotId);
        if (!target || !clip.asset_id) {
          return null;
        }
        const versions =
          target.clip_versions ?? (target.clip ? [target.clip] : []);
        if (versions.some((version) => sameMediaRef(version, clip))) {
          return null;
        }
        return patchShot(b, shotId, {
          clip_versions: [...versions, clip]
        });
      })
    );
  },

  acceptKeyframeVersion: (boardId, shotId, versionIndex) => {
    if (
      dispatchLiveOp(boardId, {
        op: "acceptShotKeyframeVersion",
        shotId,
        versionIndex
      }).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(
        state,
        boardId,
        (b) => {
          const target = b.shots.find((s) => s.id === shotId);
          const versions =
            target?.keyframe_versions ??
            (target?.keyframe ? [target.keyframe] : []);
          const keyframe = versions[versionIndex];
          if (!keyframe || !target) {
            return null;
          }
          // Picking a still does not end a render in flight.
          const status =
            target.status === "keyframe_generating" ||
            target.status === "clip_generating"
              ? target.status
              : target.clip
                ? "rendered"
                : "keyframe_ready";
          if (
            target.keyframe &&
            sameMediaRef(keyframe, target.keyframe) &&
            target.status === status
          ) {
            return null;
          }
          return patchShot(b, shotId, {
            keyframe,
            status
          });
        },
        false
      )
    );
  },

  removeKeyframeVersion: (boardId, shotId, versionIndex) => {
    if (
      dispatchLiveOp(
        boardId,
        {
          op: "removeShotVersion",
          shotId,
          mediaKind: "image",
          index: versionIndex
        },
        { label: "Remove keyframe version" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) => {
        const target = b.shots.find((s) => s.id === shotId);
        if (!target) {
          return null;
        }
        const versions =
          target.keyframe_versions ??
          (target.keyframe ? [target.keyframe] : []);
        if (
          versionIndex < 0 ||
          versionIndex >= versions.length ||
          versions.length === 0
        ) {
          return null;
        }
        const remaining = versions.filter((_, i) => i !== versionIndex);
        const selectedKeyframe = target.keyframe;
        const selectedIndex = selectedKeyframe
          ? versions.findIndex((v) => sameMediaRef(v, selectedKeyframe))
          : -1;
        const removedSelected = selectedIndex === versionIndex;
        let nextKeyframe: ImageRef | null | undefined;
        if (remaining.length === 0) {
          nextKeyframe = null;
        } else if (removedSelected) {
          const nextIndex = Math.min(versionIndex, remaining.length - 1);
          nextKeyframe = remaining[nextIndex];
        } else {
          nextKeyframe = target.keyframe;
        }
        const patch: Partial<Shot> = {
          keyframe: nextKeyframe ?? null,
          keyframe_versions: remaining
        };
        if (
          remaining.length === 0 &&
          (target.status === "keyframe_ready" || target.status === "approved")
        ) {
          patch.status = "planned";
        } else if (
          remaining.length === 0 &&
          target.status === "failed" &&
          !target.clip
        ) {
          patch.status = "planned";
        }
        return patchShot(b, shotId, patch);
      })
    );
  },

  acceptClipVersion: (boardId, shotId, versionIndex) => {
    if (
      dispatchLiveOp(boardId, {
        op: "acceptShotClipVersion",
        shotId,
        versionIndex
      }).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(
        state,
        boardId,
        (b) => {
          const target = b.shots.find((s) => s.id === shotId);
          const versions =
            target?.clip_versions ?? (target?.clip ? [target.clip] : []);
          const rawClip = versions[versionIndex];
          if (!rawClip || !target) {
            return null;
          }
          const clip = withoutWaitsForPick(rawClip);
          const hadWaitsForPick = Boolean(rawClip.waits_for_pick);
          if (
            target.clip &&
            sameMediaRef(clip, target.clip) &&
            target.status === "rendered" &&
            !target.clip.waits_for_pick &&
            !hadWaitsForPick
          ) {
            return null;
          }
          // Before leaving an active legacy scene clip that lacks `covers`,
          // backfill its windows from live followers so switching back later
          // restores them cleanly.
          let nextVersions = clearWaitsForPickInVersions(versions, clip);
          let versionsUpdated = nextVersions !== versions;
          if (
            target.clip &&
            !target.clip.covers &&
            !sameMediaRef(clip, target.clip)
          ) {
            const inferred = inferLegacyCovers(b.shots, target);
            if (inferred) {
              nextVersions = nextVersions.map((version) =>
                !version.covers &&
                target.clip &&
                sameMediaRef(version, target.clip)
                  ? { ...version, covers: inferred }
                  : version
              );
              versionsUpdated = true;
            }
          }
          // Resolve coverage from the clip itself, or from its base/origin
          // version for composed edits and legacy scene takes.
          const effectiveCovers =
            clip.covers && clip.covers.length > 0
              ? clip.covers
              : clip.composed_from?.base_asset_id
                ? nextVersions.find(
                    (version) =>
                      version.asset_id === clip.composed_from?.base_asset_id
                  )?.covers
                : clip.take?.from_asset_id
                  ? nextVersions.find(
                      (version) =>
                        version.asset_id === clip.take?.from_asset_id
                    )?.covers
                  : undefined;

          const ownerPatch: Partial<Shot> = { clip, status: "rendered" };
          if (versionsUpdated) {
            ownerPatch.clip_versions = nextVersions;
          }
          if (target.covered_by) {
            ownerPatch.covered_by = null;
          }

          const patches: Array<{ shotId: string; patch: Partial<Shot> }> = [];
          if (effectiveCovers && effectiveCovers.length > 0) {
            for (const entry of clipCoveragePatches(
              b.shots,
              shotId,
              effectiveCovers
            )) {
              if (entry.shotId === shotId) {
                continue;
              }
              const candidate = b.shots.find((s) => s.id === entry.shotId);
              if (!candidate) {
                continue;
              }
              const followerPatch: Partial<Shot> = { ...entry.patch };
              if (followerPatch.covered_by) {
                followerPatch.status = "rendered";
              } else if (
                followerPatch.covered_by === null &&
                candidate.status === "rendered" &&
                !candidate.clip &&
                !followerPatch.clip
              ) {
                followerPatch.status = candidate.keyframe
                  ? "keyframe_ready"
                  : "planned";
              }
              patches.push({ shotId: entry.shotId, patch: followerPatch });
            }
          } else {
            // Standalone clip: clear obsolete coverage on former followers.
            for (const candidate of b.shots) {
              if (
                candidate.id === shotId ||
                candidate.covered_by?.shot_id !== shotId
              ) {
                continue;
              }
              const followerPatch: Partial<Shot> = { covered_by: null };
              if (candidate.status === "rendered" && !candidate.clip) {
                followerPatch.status = candidate.keyframe
                  ? "keyframe_ready"
                  : "planned";
              }
              patches.push({ shotId: candidate.id, patch: followerPatch });
            }
          }

          return patches.reduce(
            (next, { shotId: id, patch }) => patchShot(next, id, patch),
            patchShot(b, shotId, ownerPatch)
          );
        },
        false
      )
    );
  },

  removeClipVersion: (boardId, shotId, versionIndex) => {
    if (
      dispatchLiveOp(
        boardId,
        {
          op: "removeShotVersion",
          shotId,
          mediaKind: "video",
          index: versionIndex
        },
        { label: "Remove clip version" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) => {
        const target = b.shots.find((s) => s.id === shotId);
        if (!target) {
          return null;
        }
        const versions =
          target.clip_versions ?? (target.clip ? [target.clip] : []);
        if (
          versionIndex < 0 ||
          versionIndex >= versions.length ||
          versions.length === 0
        ) {
          return null;
        }
        const remaining = versions.filter((_, i) => i !== versionIndex);
        const selectedClip = target.clip;
        const selectedIndex = selectedClip
          ? versions.findIndex((v) => sameMediaRef(v, selectedClip))
          : -1;
        const removedSelected = selectedIndex === versionIndex;
        let nextClip: VideoRef | null | undefined;
        if (remaining.length === 0) {
          nextClip = null;
        } else if (removedSelected) {
          const nextIndex = Math.min(versionIndex, remaining.length - 1);
          nextClip = remaining[nextIndex];
        } else {
          nextClip = target.clip;
        }
        const patch: Partial<Shot> = {
          clip: nextClip ?? null,
          clip_versions: remaining
        };
        if (remaining.length === 0) {
          if (target.status === "rendered") {
            patch.status = target.keyframe ? "keyframe_ready" : "planned";
          } else if (target.status === "failed") {
            patch.status = target.keyframe ? "keyframe_ready" : "planned";
          } else if (target.status === "clip_generating") {
            patch.status = target.keyframe ? "keyframe_ready" : "planned";
          }
        }
        return patchShot(b, shotId, patch);
      })
    );
  },

  removeShot: (boardId, shotId) => {
    if (
      dispatchLiveOp(
        boardId,
        { op: "removeShot", shotId },
        { label: "Remove shot" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) => {
        if (!b.shots.some((s) => s.id === shotId)) {
          return null;
        }
        // Coverage pointing at a shot that is gone has no picture behind it
        // and keeps the shot out of the clip render, so the dependents go
        // back to needing their own render, as `remove_shot` does.
        const next = structural(
          b,
          b.shots
            .filter((s) => s.id !== shotId)
            .map(
              (s): Shot =>
                s.covered_by?.shot_id === shotId
                  ? {
                      ...s,
                      covered_by: null,
                      status:
                        s.status === "rendered" && !s.clip
                          ? s.keyframe
                            ? "keyframe_ready"
                            : "planned"
                          : s.status
                    }
                  : s
            )
        );
        return (
          next && {
            ...next,
            activeShotId: b.activeShotId === shotId ? null : b.activeShotId
          }
        );
      })
    );
  },

  removeShots: (boardId, shotIds) => {
    if (shotIds.length > 0) {
      if (
        dispatchLiveOp(
          boardId,
          { op: "removeShots", shotIds: [...shotIds] },
          { label: "Remove shots" }
        ).handled
      ) {
        return;
      }
    }
    set((state) =>
      withBoard(state, boardId, (b) => {
        const removed = new Set(shotIds);
        if (removed.size === 0 || !b.shots.some((s) => removed.has(s.id))) {
          return null;
        }
        const next = structural(
          b,
          b.shots
            .filter((s) => !removed.has(s.id))
            .map(
              (s): Shot =>
                s.covered_by && removed.has(s.covered_by.shot_id)
                  ? {
                      ...s,
                      covered_by: null,
                      status:
                        s.status === "rendered" && !s.clip
                          ? s.keyframe
                            ? "keyframe_ready"
                            : "planned"
                          : s.status
                    }
                  : s
            )
        );
        return (
          next && {
            ...next,
            activeShotId:
              b.activeShotId && removed.has(b.activeShotId)
                ? null
                : b.activeShotId
          }
        );
      })
    );
  },

  addShot: (boardId) => {
    if (!get().boards[boardId]) {
      return null;
    }
    const id = crypto.randomUUID();
    const live = dispatchLiveOp(
      boardId,
      { op: "addShot", shotId: id },
      { label: "Add shot" }
    );
    if (live.handled) {
      if (live.result?.ok) {
        get().selectShot(boardId, id);
        return id;
      }
      return null;
    }
    set((state) =>
      withBoard(state, boardId, (b) => {
        // The new shot ends the last scene. Without a scene of its own it
        // opened a second, nameless "Scene 2" header under a scened board.
        const last = b.shots.reduce<Shot | null>(
          (latest, shot) =>
            latest === null || shot.index >= latest.index ? shot : latest,
          null
        );
        const shot: Shot = {
          type: "shot",
          id,
          index: b.shots.length,
          action: "",
          status: "planned"
        };
        if (last?.scene_id) {
          shot.scene_id = last.scene_id;
        }
        return { ...b, shots: [...b.shots, shot], activeShotId: id };
      })
    );
    return id;
  },

  reorderShots: (boardId, orderedIds) => {
    if (
      dispatchLiveOp(
        boardId,
        { op: "reorderShots", orderedIds },
        { label: "Reorder shots" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) => {
        const byId = new Map(b.shots.map((s) => [s.id, s]));
        const reordered = orderedIds
          .map((id) => byId.get(id) ?? null)
          .filter((s): s is Shot => s !== null);
        // Keep any shots not named in orderedIds, appended in their order.
        const named = new Set(orderedIds);
        for (const s of b.shots) {
          if (!named.has(s.id)) {
            reordered.push(s);
          }
        }
        if (!scenesAreContiguous(reordered)) {
          // An order that splits a scene is not a board (PRD § 7.7.3). Refuse
          // it rather than silently regrouping what the caller asked for.
          return null;
        }
        return structural(b, reordered);
      })
    );
  },

  insertShot: (boardId, afterShotId) => {
    const board = get().boards[boardId];
    if (!board) {
      return null;
    }
    const id = crypto.randomUUID();
    const live = dispatchLiveOp(
      boardId,
      {
        op: "insertShot",
        afterShotId: afterShotId ?? null,
        newShotId: id
      },
      { label: "Insert shot" }
    );
    if (live.handled) {
      if (live.result?.ok) {
        get().selectShot(boardId, id);
        return id;
      }
      return null;
    }
    const after = board.shots.find((s) => s.id === afterShotId);
    set((state) =>
      withBoard(state, boardId, (b) => {
        const at = after
          ? b.shots.findIndex((s) => s.id === after.id) + 1
          : b.shots.length;
        const shots = [...b.shots];
        shots.splice(at, 0, blankShot(id, after?.scene_id ?? null));
        const next = structural(b, shots);
        return next && { ...next, activeShotId: id };
      })
    );
    return id;
  },

  duplicateShot: (boardId, shotId) => {
    const source = get().boards[boardId]?.shots.find((s) => s.id === shotId);
    if (!source) {
      return null;
    }
    const id = crypto.randomUUID();
    const live = dispatchLiveOp(
      boardId,
      { op: "duplicateShot", shotId, newShotId: id },
      { label: "Duplicate shot" }
    );
    if (live.handled) {
      if (live.result?.ok) {
        get().selectShot(boardId, id);
        return id;
      }
      return null;
    }
    set((state) =>
      withBoard(state, boardId, (b) => {
        const at = b.shots.findIndex((s) => s.id === shotId);
        if (at === -1) {
          return null;
        }
        const copy: Shot = sanitizeShotModelRefs({
          ...b.shots[at],
          id,
          // The copy covers no script line, so the link fields go with the
          // original; an ERT read off a script line is now the user's own.
          duration_source: "manual"
        });
        delete copy.script_line_ids;
        delete copy.script_text_snapshot;
        delete copy.covered_by;
        const shots = [...b.shots];
        shots.splice(at + 1, 0, copy);
        const next = structural(b, shots);
        return next && { ...next, activeShotId: id };
      })
    );
    return id;
  },

  moveShot: (boardId, shotId, sceneId, position) => {
    if (
      dispatchLiveOp(
        boardId,
        { op: "moveShot", shotId, sceneId, position },
        { label: "Move shot" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) => {
        if (!b.shots.some((s) => s.id === shotId)) {
          return null;
        }
        const seeded = materializeLegacyScene(b);
        const targetSceneId = sceneId ?? seeded.sceneId;
        const ordered = sceneOrder(seeded.shots).flatMap((g) => g.shots);
        const from = ordered.findIndex((s) => s.id === shotId);
        const moved = withScene(ordered[from], targetSceneId);
        const rest = ordered.filter((s) => s.id !== shotId);
        const run: number[] = [];
        rest.forEach((s, i) => {
          if ((s.scene_id ?? null) === targetSceneId) {
            run.push(i);
          }
        });
        // A target scene the move empties has no run to count from, so the
        // shot holds its place and only changes scene.
        const at =
          run.length > 0
            ? run[0] + Math.max(0, Math.min(position, run.length))
            : Math.min(Math.max(from, 0), rest.length);
        const shots = [...rest.slice(0, at), moved, ...rest.slice(at)];
        return structural(b, shots, seeded.scenes);
      })
    );
  },

  nudgeShot: (boardId, shotId, direction) => {
    if (
      dispatchLiveOp(
        boardId,
        { op: "nudgeShot", shotId, direction: direction === "up" ? -1 : 1 },
        { label: "Nudge shot" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) => {
        const groups = sceneOrder(b.shots);
        const group = groups.find((g) => g.shots.some((s) => s.id === shotId));
        if (!group) {
          return null;
        }
        const from = group.shots.findIndex((s) => s.id === shotId);
        const to = direction === "up" ? from - 1 : from + 1;
        if (to < 0 || to >= group.shots.length) {
          return null;
        }
        const swapped = [...group.shots];
        swapped[from] = group.shots[to];
        swapped[to] = group.shots[from];
        return structural(
          b,
          groups.flatMap((g) => (g === group ? swapped : g.shots))
        );
      })
    );
  },

  updateScene: (boardId, sceneId, patch) => {
    const livePatch: StoryboardScenePatch = {};
    if ("slugline" in patch && patch.slugline !== undefined) {
      livePatch.slugline = patch.slugline;
    }
    if ("lighting" in patch) {
      livePatch.lighting = patch.lighting ?? null;
    }
    const groupId = `scene:${sceneId}:${Object.keys(patch).sort().join(",")}`;
    if (
      dispatchLiveOp(
        boardId,
        { op: "updateScene", sceneId, patch: livePatch },
        { groupId, label: "Edit scene" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(
        state,
        boardId,
        (b) => {
          const scenes = boardScenes(b);
          const target = scenes.find((scene) => scene.id === sceneId);
          if (!target) {
            return null;
          }
          // SAFETY: Object.keys types keys as string[]. The keys come from a
          // ScenePatch, so each one names a ScenePatch field.
          const keys = Object.keys(patch) as Array<keyof ScenePatch>;
          if (keys.every((k) => Object.is(target[k], patch[k]))) {
            return null;
          }
          return structural(
            b,
            b.shots,
            scenes.map((scene) =>
              scene.id === sceneId ? { ...scene, ...patch } : scene
            )
          );
        },
        // Fold a run of edits to one scene field (typing a slugline) into a
        // single undo step, as updateShot does.
        {
          coalesceKey: groupId
        }
      )
    );
  },

  createScene: (boardId, afterSceneId) => {
    if (!get().boards[boardId]) {
      return null;
    }
    const sceneId = crypto.randomUUID();
    const shotId = crypto.randomUUID();
    const live = dispatchLiveOp(
      boardId,
      {
        op: "createScene",
        afterSceneId: afterSceneId ?? null,
        sceneId,
        shotId
      },
      { label: "Create scene" }
    );
    if (live.handled) {
      if (live.result?.ok) {
        get().selectShot(boardId, shotId);
        return sceneId;
      }
      return null;
    }
    set((state) =>
      withBoard(state, boardId, (b) => {
        const seeded = materializeLegacyScene(b);
        const groups = sceneOrder(seeded.shots, seeded.scenes);
        const after = groups.findIndex((g) => g.sceneId === afterSceneId);
        const ordered = groups.flatMap((g) => g.shots);
        // Right after the last shot of `afterSceneId`, so the new scene lands
        // in the position its first shot's index gives it.
        const at =
          after === -1
            ? ordered.length
            : groups
                .slice(0, after + 1)
                .reduce((n, g) => n + g.shots.length, 0);
        const shots = [...ordered];
        shots.splice(at, 0, blankShot(shotId, sceneId));
        const scene: Scene = { type: "scene", id: sceneId, slugline: "" };
        const next = structural(b, shots, [...seeded.scenes, scene]);
        return next && { ...next, activeShotId: shotId };
      })
    );
    return sceneId;
  },

  mergeSceneIntoPrevious: (boardId, sceneId) => {
    if (
      dispatchLiveOp(
        boardId,
        { op: "mergeSceneIntoPrevious", sceneId },
        { label: "Merge scene" }
      ).handled
    ) {
      return;
    }
    set((state) =>
      withBoard(state, boardId, (b) => {
        const groups = sceneOrder(b.shots, boardScenes(b));
        const at = groups.findIndex((g) => g.sceneId === sceneId);
        if (at <= 0) {
          return null;
        }
        const into = groups[at - 1].sceneId;
        // The emptied scene is dropped by the reindex that follows.
        return structural(
          b,
          groups.flatMap((g) =>
            g === groups[at] ? g.shots.map((s) => withScene(s, into)) : g.shots
          )
        );
      })
    );
  },

  setStylePreset: (boardId, entityId, entities) => {
    const chosen = entities.find((e) => e.id === entityId);
    if (chosen && chosen.kind === "style") {
      const replacedStyleEntityIds = entities
        .filter((e) => e.kind === "style")
        .map((e) => e.id);
      if (
        dispatchLiveOp(
          boardId,
          {
            op: "setStylePreset",
            entityId,
            styleDescriptor: chosen.descriptor,
            replacedStyleEntityIds
          },
          { label: "Apply style preset" }
        ).handled
      ) {
        return;
      }
    }
    set((state) =>
      withBoard(state, boardId, (b) => {
        if (!chosen || chosen.kind !== "style") {
          return null;
        }
        const styleIds = new Set(
          entities.filter((e) => e.kind === "style").map((e) => e.id)
        );
        const entityIds = [
          ...b.entityIds.filter((id) => !styleIds.has(id)),
          entityId
        ];
        // A shot's explicit list is its whole selection, so a style missing
        // from it reads as an exclusion. Styles are board-wide: put the chosen
        // one back and drop the ones the board no longer carries.
        const shots = b.shots.map((shot) => {
          if (!shot.entity_ids) {
            return shot;
          }
          const entity_ids = [
            ...shot.entity_ids.filter((id) => !styleIds.has(id)),
            entityId
          ];
          return entity_ids.length === shot.entity_ids.length &&
            entity_ids.every((id, i) => id === shot.entity_ids?.[i])
            ? shot
            : { ...shot, entity_ids };
        });
        const unchanged =
          b.style === chosen.descriptor &&
          entityIds.length === b.entityIds.length &&
          entityIds.every((id, i) => id === b.entityIds[i]) &&
          sameShots(shots, b.shots);
        return unchanged
          ? null
          : { ...b, style: chosen.descriptor, entityIds, shots };
      })
    );
  },

  selectShot: (boardId, shotId) =>
    set((state) =>
      withBoard(
        state,
        boardId,
        // Idempotent: a repeat select stays selected. The card's
        // click-to-deselect toggle lives in the click handler, so
        // programmatic callers (focus jumps, the agent bridge) can
        // re-select safely.
        (b) =>
          b.activeShotId === shotId ? null : { ...b, activeShotId: shotId },
        // Selection is transient UI state, not an authoring edit.
        false
      )
    ),

  getBoard: (id) => get().boards[id]
  };
});

/**
 * One-time migration: boards saved by the short-lived localStorage
 * persistence land in the in-memory store, and the server-sync upsert
 * publishes them the next time their tab is opened.
 */
try {
  const legacy = localStorage.getItem("storyboard-boards");
  if (legacy) {
    // SAFETY: JSON.parse returns any. The blob was written by this store's
    // earlier persist middleware, and the surrounding try/catch handles a
    // corrupt or differently shaped one.
    const parsed = JSON.parse(legacy) as {
      state?: { boards?: Record<string, StoryboardBoard> };
    };
    const boards = parsed.state?.boards ?? {};
    for (const [id, b] of Object.entries(boards)) {
      useStoryboardStore.getState().loadBoard(id, { ...emptyBoard(id), ...b });
    }
    localStorage.removeItem("storyboard-boards");
  }
} catch {
  // Corrupt legacy blob — nothing worth keeping.
}

// ── Selector hooks ───────────────────────────────────────────────────────────

const EMPTY_SHOTS: Shot[] = [];
const EMPTY_ENTITY_IDS: string[] = [];

/**
 * Reactive multi-value view of a board. Uses `useShallow` so the returned
 * object's identity churn (a fresh object every render) doesn't force a
 * re-render — only a changed field value does.
 */
export const useBoard = (
  id: string
): {
  screenplay: Screenplay | null;
  shots: Shot[];
  title: string;
  brief: string;
  style: string;
  entityIds: string[];
  aspectRatio: string;
  setupStage: StoryboardSetupStage;
  genre: string;
  directorModel: LanguageModelValue | null;
  imageModel: ImageModelValue | null;
  videoModel: VideoModelValue | null;
  activeShotId: string | null;
  timelineId: string | null;
} =>
  useStoryboardStore(
    useShallow((state) => {
      const b = state.boards[id];
      return {
        screenplay: b?.screenplay ?? null,
        shots: b?.shots ?? EMPTY_SHOTS,
        title: b?.title ?? "",
        brief: b?.brief ?? "",
        style: b?.style ?? "",
        entityIds: b?.entityIds ?? EMPTY_ENTITY_IDS,
        aspectRatio: b?.aspectRatio ?? "16:9",
        setupStage: b?.setupStage ?? "done",
        genre: b?.genre ?? "",
        directorModel: b?.directorModel ?? null,
        imageModel: b?.imageModel ?? null,
        videoModel: b?.videoModel ?? null,
        activeShotId: b?.activeShotId ?? null,
        timelineId: b?.timelineId ?? null
      };
    })
  );

/** Reactive "an undo step is available" flag for a board. */
export const useStoryboardCanUndo = (boardId: string): boolean =>
  useStoryboardStore((state) => {
    const session = state.liveSessions[boardId];
    if (session && !session.isDisposed()) {
      return state.liveHistories[boardId]?.canUndo ?? false;
    }
    return canUndo(state.history, boardId);
  });

/** Reactive "a redo step is available" flag for a board. */
export const useStoryboardCanRedo = (boardId: string): boolean =>
  useStoryboardStore((state) => {
    const session = state.liveSessions[boardId];
    if (session && !session.isDisposed()) {
      return state.liveHistories[boardId]?.canRedo ?? false;
    }
    return canRedo(state.history, boardId);
  });

/** Reactive live history summary for a board (falls back to empty when unattached). */
export const useStoryboardLiveHistory = (
  boardId: string
): DocumentHistorySummary =>
  useStoryboardStore(
    (state) => state.liveHistories[boardId] ?? EMPTY_DOCUMENT_HISTORY_SUMMARY
  );
