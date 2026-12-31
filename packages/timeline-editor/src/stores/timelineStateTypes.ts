import type { StoreApi } from "zustand";
import type { createConflictStore } from "@nodetool-ai/editor-kit/conflicts";
import type { TemporalState } from "@nodetool-ai/editor-kit/temporal";
import type { TimelineClip } from "@nodetool-ai/timeline";
import type { TimelineSaveResult, TimelineServices } from "../services.js";
import type { TimelineLiveSession } from "./timelineLiveSession.js";
import type { TimelineBaseState } from "./timelineTypes.js";
import type { TimelineClipActions } from "./timelineClipActionTypes.js";

export interface TimelineStoreState
  extends TimelineBaseState,
    TimelineClipActions {}

// ── Partialized type for the temporal middleware (only document state is undo-able)

export type PartializedState = Pick<
  TimelineStoreState,
  | "tracks"
  | "trackFolders"
  | "clips"
  | "markers"
  | "mediaTracks"
  | "durationMs"
  | "transcript"
  | "scriptEnabled"
  | "tempo"
  | "music"
  | "master"
  | "storyboardMaterializations"
  | "camera2d"
  | "setup"
>;

export interface TimelinePersistence {
  transcriptMigrated: boolean;
  readonly conflicts: ReturnType<typeof createConflictStore>;
  isDirty: (sequenceId: string) => boolean;
  save?: (sequenceId: string) => Promise<TimelineSaveResult> | null;
}

export interface TemporalApi {
  getState: () => TemporalState<PartializedState>;
  setState: (partial: Partial<TemporalState<PartializedState>>) => void;
}

export interface SavedTemporalMethods {
  undo: TemporalState<PartializedState>["undo"];
  redo: TemporalState<PartializedState>["redo"];
  pause: TemporalState<PartializedState>["pause"];
  resume: TemporalState<PartializedState>["resume"];
  beginGroup: TemporalState<PartializedState>["beginGroup"];
  endGroup: TemporalState<PartializedState>["endGroup"];
}

export interface TimelineSliceRuntime {
  temporalApiRef: TemporalApi | null;
  dragBaseClips: TimelineClip[] | null;
  savedTemporalMethods: SavedTemporalMethods | null;
}

export interface TimelineSliceContext {
  readonly set: StoreApi<TimelineStoreState>["setState"];
  readonly preview: StoreApi<TimelineStoreState>["setState"];
  readonly get: StoreApi<TimelineStoreState>["getState"];
  readonly hydrate: (data: Partial<TimelineStoreState>) => void;
  readonly services: TimelineServices;
  readonly sync: TimelinePersistence;
  readonly runtime: TimelineSliceRuntime;
  readonly getMatchingLiveSession: () => TimelineLiveSession | null;
  readonly notifyLiveFailure: (message: string, dedupeKey: string) => void;
  readonly withoutHistory: (fn: () => void) => void;
}
