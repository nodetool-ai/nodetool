import type { StoreApi, UseBoundStore } from "zustand";
import type {
  ClipEdit,
  ClipVersion,
  CreativeContext,
  DocumentCheckpointOutcome,
  DocumentHistorySummary,
  Entity,
  ImageRef,
  OneTakeDirection,
  SceneClipDirection,
  Screenplay,
  Shot,
  ShotStatus,
  StoryboardBeat,
  StoryboardDocumentDelta,
  StoryboardOperation,
  TakeNote
} from "@nodetool-ai/protocol";
import type { OptimisticApplyResult } from "@nodetool-ai/document-client";
import {
  pushHistory,
  type HistoryMap
} from "@nodetool-ai/editor-kit/documentHistory";
import type {
  ImageModelValue,
  LanguageModelValue,
  VideoModelValue
} from "./modelTypes.js";
import type { ScriptProjectionSource } from "./scriptStoryboardLink.js";
import type {
  StoryboardLiveDocument,
  StoryboardLiveOpOptions,
  StoryboardLiveSession
} from "./storyboardLiveSession.js";
import type {
  ScenePatch,
  ShotDraftCommit,
  StoryboardBoard,
  StoryboardSetupPatch,
  StoryboardSnapshotCache,
  StoryboardTextEdit
} from "./storyboardTypes.js";

export interface StoryboardStoreState {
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
  setServerRevision: (
    boardId: string,
    revision: string | null,
    acknowledgedBoard?: StoryboardBoard
  ) => void;
  undo: (boardId: string) => void;
  redo: (boardId: string) => void;
  ensureBoard: (id: string) => void;
  removeBoard: (id: string) => void;
  loadBoard: (
    id: string,
    board: Omit<StoryboardBoard, "id" | "updatedAt">,
    options?: { checkpoint?: boolean }
  ) => void;
  applyMerged: (id: string, board: StoryboardBoard) => void;
  setScreenplay: (boardId: string, screenplay: Screenplay) => void;
  applyTextEdit: (boardId: string, edit: StoryboardTextEdit) => void;
  setBrief: (boardId: string, brief: string) => void;
  setStyle: (boardId: string, style: string) => void;
  setLookPresetIds: (boardId: string, ids: string[]) => void;
  setCreativeContext: (
    boardId: string,
    creativeContext: CreativeContext | undefined
  ) => void;
  setSetup: (boardId: string, patch: StoryboardSetupPatch) => void;
  setOneTake: (boardId: string, oneTake: OneTakeDirection) => void;
  setSceneClip: (boardId: string, sceneClip: SceneClipDirection) => void;
  removeSceneClip: (boardId: string, sceneClipId: string) => void;
  setSceneClips: (boardId: string, sceneClips: SceneClipDirection[]) => void;
  setBeats: (boardId: string, beats: StoryboardBeat[]) => void;
  addBeat: (boardId: string, beat: StoryboardBeat, index?: number) => void;
  updateBeat: (
    boardId: string,
    beatId: string,
    patch: Partial<Omit<StoryboardBeat, "id">>
  ) => void;
  removeBeat: (boardId: string, beatId: string) => void;
  moveBeat: (boardId: string, beatId: string, toIndex: number) => void;
  setEntityIds: (boardId: string, entityIds: string[]) => void;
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
  setTimelineLink: (boardId: string, timelineId: string | null) => void;
  setScriptLink: (
    boardId: string,
    scriptId: string,
    lineIdsByShotId: Record<string, string[]>,
    textByLineId: Map<string, string>
  ) => void;
  reprojectShots: (
    boardId: string,
    source: ScriptProjectionSource,
    shotIds?: string[]
  ) => void;
  clearScriptLink: (boardId: string) => void;
  upsertShot: (boardId: string, shot: Shot) => void;
  updateShot: (boardId: string, shotId: string, patch: Partial<Shot>) => void;
  applyShotDraft: (
    boardId: string,
    shotId: string,
    commit: ShotDraftCommit
  ) => void;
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
  setShotClipEdits: (
    boardId: string,
    shotId: string,
    update: (edits: readonly ClipEdit[]) => ClipEdit[]
  ) => void;
  setShotTakeNotes: (
    boardId: string,
    shotId: string,
    update: (notes: readonly TakeNote[]) => TakeNote[]
  ) => void;
  setShotClip: (boardId: string, shotId: string, clip: ClipVersion) => void;
  setShotClipWithEdits: (
    boardId: string,
    shotId: string,
    clip: ClipVersion,
    updateEdits: (edits: readonly ClipEdit[]) => ClipEdit[]
  ) => void;
  appendShotKeyframeVersion: (
    boardId: string,
    shotId: string,
    keyframe: ImageRef
  ) => void;
  appendShotClipVersion: (
    boardId: string,
    shotId: string,
    clip: ClipVersion
  ) => void;
  acceptKeyframeVersion: (
    boardId: string,
    shotId: string,
    versionIndex: number
  ) => void;
  removeKeyframeVersion: (
    boardId: string,
    shotId: string,
    versionIndex: number
  ) => void;
  acceptClipVersion: (
    boardId: string,
    shotId: string,
    versionIndex: number
  ) => void;
  removeClipVersion: (
    boardId: string,
    shotId: string,
    versionIndex: number
  ) => void;
  removeShot: (boardId: string, shotId: string) => void;
  removeShots: (boardId: string, shotIds: readonly string[]) => void;
  addShot: (boardId: string) => string | null;
  insertShot: (boardId: string, afterShotId?: string | null) => string | null;
  duplicateShot: (boardId: string, shotId: string) => string | null;
  reorderShots: (boardId: string, orderedIds: string[]) => void;
  moveShot: (
    boardId: string,
    shotId: string,
    sceneId: string | null,
    position: number
  ) => void;
  nudgeShot: (
    boardId: string,
    shotId: string,
    direction: "up" | "down"
  ) => void;
  updateScene: (boardId: string, sceneId: string, patch: ScenePatch) => void;
  createScene: (boardId: string, afterSceneId?: string | null) => string | null;
  mergeSceneIntoPrevious: (boardId: string, sceneId: string) => void;
  setStylePreset: (
    boardId: string,
    entityId: string,
    entities: readonly Entity[]
  ) => void;
  selectShot: (boardId: string, shotId: string | null) => void;
  getBoard: (id: string) => StoryboardBoard | undefined;
}

export type StoryboardStore = UseBoundStore<StoreApi<StoryboardStoreState>>;

export type StoryboardStoreSet = StoreApi<StoryboardStoreState>["setState"];
export type StoryboardStoreGet = StoreApi<StoryboardStoreState>["getState"];

export interface StoryboardLiveDispatch {
  getActiveSession: (boardId: string) => StoryboardLiveSession | null;
  dispatchLiveOp: (
    boardId: string,
    op: StoryboardOperation,
    options?: StoryboardLiveOpOptions
  ) => { handled: boolean; result: OptimisticApplyResult | null };
}

export interface StoryboardSliceContext extends StoryboardLiveDispatch {
  set: StoryboardStoreSet;
  get: StoryboardStoreGet;
  snapshots?: StoryboardSnapshotCache;
}

/**
 * How a mutation records undo history: `false` skips the checkpoint (for
 * selection, generation status, and the timeline handoff); an object records
 * one, optionally folding rapid same-field edits under `coalesceKey`.
 */
export type Track = false | { coalesceKey?: string };

/**
 * Apply `mutate` to the board with `boardId`. Returns the SAME state when the
 * board is absent or `mutate` returns `null`, so no-op edits don't churn
 * subscribers. Stamps `updatedAt` and records an undo checkpoint (unless
 * `track` is false) on every real mutation.
 */
export const withBoard = (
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
