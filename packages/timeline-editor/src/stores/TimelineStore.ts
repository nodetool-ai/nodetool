/**
 * TimelineStore
 *
 * Central Zustand store (with temporal undo/redo middleware) for the timeline sequence document.
 * Composes domain slices over shared temporal/live-session runtime state.
 */
import { create } from "zustand";
import { createConflictStore } from "@nodetool-ai/editor-kit/conflicts";
import { createEditingInstance } from "@nodetool-ai/editor-kit/liveSession";
import { temporal, type TemporalState } from "@nodetool-ai/editor-kit/temporal";
import type { TimelineServices } from "../services.js";
import { writeTimelineEdit } from "./liveEdits.js";
import type { TimelineLiveSession } from "./timelineLiveSession.js";
import type {
  PartializedState,
  TimelinePersistence,
  TimelineSliceContext,
  TimelineSliceRuntime,
  TimelineStoreState
} from "./timelineStateTypes.js";
import { partializedEqual } from "./timelineStoreHelpers.js";
import { emptyState } from "./timelinePersistenceHelpers.js";
import { createTimelineLiveAndDocSlice } from "./timelineLiveAndDocSlice.js";
import { createTimelineTrackAndMixerSlice } from "./timelineTrackAndMixerSlice.js";
import { createTimelineClipTrimSlice } from "./timelineClipTrimSlice.js";
import { createTimelineClipEditSlice } from "./timelineClipEditSlice.js";
import { createTimelineMidiAndSpeedSlice } from "./timelineMidiAndSpeedSlice.js";
import { createTimelineClipMediaSlice } from "./timelineClipMediaSlice.js";
import { createTimelineClipGenAndMarkersSlice } from "./timelineClipGenAndMarkersSlice.js";

export {
  bakedAudioAnimationField,
  type IsolateSubjectOptions,
  type PendingUserResolution,
  type TimelineMarkerInput
} from "./timelineTypes.js";
export type {
  PartializedState as TimelinePartializedState,
  TimelineStoreState
} from "./timelineStateTypes.js";
export {
  lockedUserTargetIds,
  targetedTrackIds
} from "./timelineStoreHelpers.js";
export { isOlderUpdatedAt } from "./timelinePersistenceHelpers.js";

export const createTimelineStore = (
  initial: Partial<
    Pick<
      TimelineStoreState,
      "tracks" | "clips" | "markers" | "mediaTracks" | "durationMs"
    >
  > = {},
  options: TimelineServices = {}
) => {
  const sync: TimelinePersistence = {
    transcriptMigrated: false,
    conflicts: options.conflicts ?? createConflictStore(),
    isDirty: () => false
  };
  const defaultFlush: NonNullable<TimelineServices["flush"]> = (id) =>
    sync.save?.(id) ?? null;
  const defaultReportConflicts: NonNullable<
    TimelineServices["reportConflicts"]
  > = (key, conflicts, handlers) => {
    sync.conflicts.getState().addConflicts(key, conflicts, handlers);
  };
  const editingInstance = options.editingInstance ?? createEditingInstance();
  const readOnly = Boolean(options.readOnly);
  const services: TimelineServices = {
    ...options,
    editingInstance,
    rememberModel: readOnly ? undefined : options.rememberModel,
    flush: options.flush ?? defaultFlush,
    reportConflicts: options.reportConflicts ?? defaultReportConflicts
  };
  const updateServices = (next: TimelineServices): void => {
    const record = services as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      delete record[key];
    }
    Object.assign(record, next, {
      editingInstance,
      readOnly: options.readOnly,
      rememberModel: readOnly ? undefined : next.rememberModel,
      flush: next.flush ?? defaultFlush,
      reportConflicts: next.reportConflicts ?? defaultReportConflicts
    });
  };

  const runtime: TimelineSliceRuntime = {
    temporalApiRef: null,
    dragBaseClips: null,
    savedTemporalMethods: null
  };

  const getMatchingLiveSession = (): TimelineLiveSession | null => {
    const { liveSession, sequenceId } = store.getState();
    if (!liveSession || liveSession.isDisposed()) {
      return null;
    }
    if (sequenceId === null || liveSession.sequenceId !== sequenceId) {
      return null;
    }
    return liveSession;
  };

  const notifyLiveFailure = (message: string, dedupeKey: string): void => {
    services.notify?.notify({
      message,
      severity: "error",
      dedupeKey,
      replaceExisting: true
    });
  };

  const withoutHistory = (fn: () => void): void => {
    const api = runtime.temporalApiRef;
    if (!api) {
      fn();
      return;
    }
    const wasTracking = api.getState().isTracking;
    if (wasTracking) {
      api.getState().pause();
    }
    try {
      fn();
    } finally {
      if (wasTracking) {
        api.getState().resume();
      }
    }
  };

  const store = create<TimelineStoreState>()(
    temporal(
      (write, get, api) => {
        const refuse = (): void => services.onReadOnlyAttempt?.();
        const preview = services.readOnly ? refuse : write;
        const set: typeof write = services.readOnly
          ? refuse
          : (change, replace) => {
              const state = get();
              const patch = typeof change === "function" ? change(state) : change;
              if (patch === state) {
                return;
              }
              const live = getMatchingLiveSession();
              if (
                !live ||
                (patch.sequenceId !== undefined &&
                  patch.sequenceId !== state.sequenceId)
              ) {
                if (replace) {
                  write({ ...state, ...patch }, true);
                } else {
                  write(patch);
                }
                return;
              }
              const local = writeTimelineEdit(live, state, patch, (message) =>
                notifyLiveFailure(message, "timeline-edit-failed")
              );
              if (Object.keys(local).length) {
                write(local);
              }
            };
        api.setState = set;
        // Only the loader and confirmed host changes may hydrate a viewer.
        const hydrate = (data: Partial<TimelineStoreState>): void => {
          if (services.readOnly) {
            withoutHistory(() => write(data));
          } else {
            write(data);
          }
        };

        const ctx: TimelineSliceContext = {
          set,
          preview,
          get,
          hydrate,
          services,
          sync,
          runtime,
          getMatchingLiveSession,
          notifyLiveFailure,
          withoutHistory
        };

        return {
          ...emptyState,
          ...initial,
          ...createTimelineLiveAndDocSlice(ctx),
          ...createTimelineTrackAndMixerSlice(ctx),
          ...createTimelineClipTrimSlice(ctx),
          ...createTimelineClipEditSlice(ctx),
          ...createTimelineMidiAndSpeedSlice(ctx),
          ...createTimelineClipMediaSlice(ctx),
          ...createTimelineClipGenAndMarkersSlice(ctx)
        };
      },
      {
        limit: 100,
        equality: partializedEqual,
        partialize: (state): PartializedState => ({
          tracks: state.tracks,
          trackFolders: state.trackFolders,
          clips: state.clips,
          markers: state.markers,
          mediaTracks: state.mediaTracks,
          durationMs: state.durationMs,
          transcript: state.transcript,
          scriptEnabled: state.scriptEnabled,
          tempo: state.tempo,
          music: state.music,
          master: state.master,
          storyboardMaterializations: state.storyboardMaterializations,
          setup: state.setup,
          camera2d: state.camera2d ?? null
        })
      }
    )
  );
  runtime.temporalApiRef = store.temporal;
  return Object.assign(store, { sync, services, updateServices });
};

// ── Store handle type ───────────────────────────────────────────────────────

/** A single timeline-document store instance (with its `temporal` sub-store). */
export type TimelineStoreApi = ReturnType<typeof createTimelineStore>;

/** Read the temporal (undo/redo) state of a given store instance. */
export const timelineTemporalOf = (
  store: TimelineStoreApi
): TemporalState<PartializedState> => store.temporal.getState();

/** Live-aware history availability and depths for a timeline store instance. */
export interface TimelineHistoryState {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoDepth: number;
  readonly redoDepth: number;
}

export function getTimelineHistoryState(
  store: TimelineStoreApi
): TimelineHistoryState {
  const state = store.getState();
  const live = state.liveSession;
  if (
    live &&
    !live.isDisposed() &&
    state.sequenceId !== null &&
    live.sequenceId === state.sequenceId
  ) {
    const undoDepth = state.liveHistory.undoDepth;
    const redoDepth = state.liveHistory.redoDepth;
    return {
      canUndo: undoDepth > 0,
      canRedo: redoDepth > 0,
      undoDepth,
      redoDepth
    };
  }
  const temporalState = timelineTemporalOf(store);
  const undoDepth = temporalState.pastStates.length;
  const redoDepth = temporalState.futureStates.length;
  return {
    canUndo: undoDepth > 0,
    canRedo: redoDepth > 0,
    undoDepth,
    redoDepth
  };
}

export { useTimelineStore, useTimelineStoreApi } from "./TimelineInstance.js";
