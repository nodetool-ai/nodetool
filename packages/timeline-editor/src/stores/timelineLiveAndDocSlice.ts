import {
  assertTimelineColorSpaceSupported,
  makeTrack,
  type TranscriptLine
} from "@nodetool-ai/timeline";
import {
  migrateTranscriptToClips,
  reflowGenerated,
  isTranscriptClip
} from "./transcriptOps.js";
import { normalizeClipAssetRefs } from "./clipAssetRefs.js";
import { EMPTY_DOCUMENT_HISTORY_SUMMARY, type TimelineOperation } from "@nodetool-ai/protocol";
import { applyTimelineDeltaToState, liveDocumentToTimelineStatePatch } from "./timelineDocument.js";
import type {
  TimelineStoreState,
  PartializedState,
  TimelineSliceContext
} from "./timelineStateTypes.js";
import {
  impliedTempo,
  partializedEqual,
  toggledIn
} from "./timelineStoreHelpers.js";
import { emptyState, syncedSnapshotOf } from "./timelinePersistenceHelpers.js";

type SliceKeys =
  | "attachLiveSession"
  | "detachLiveSession"
  | "applyLiveDelta"
  | "applyLiveSnapshot"
  | "setLiveHistory"
  | "setLiveRevision"
  | "applyLiveOp"
  | "applyLiveBatch"
  | "checkpoint"
  | "undo"
  | "redo"
  | "loadSequence"
  | "setCamera2D"
  | "reset"
  | "applyExternalMerge"
  | "applyAgentEdit"
  | "setBaseUpdatedAt"
  | "setScriptEnabled"
  | "setSetup"
  | "updateBeat"
  | "removeBeat"
  | "setLinkedSelection"
  | "setTrackTargeted"
  | "setTrackSyncLocked"
  | "setProjectSettings";

export function createTimelineLiveAndDocSlice(
  ctx: TimelineSliceContext
): Pick<TimelineStoreState, SliceKeys> {
  const { set, get, hydrate, services, sync, runtime, getMatchingLiveSession, withoutHistory } = ctx;
  return {
  attachLiveSession: (session) => {
    const currentSequenceId = get().sequenceId;
    if (
      currentSequenceId !== null &&
      session.sequenceId !== currentSequenceId
    ) {
      console.warn(
        `[TimelineStore] Refusing to attach live session for sequence ${session.sequenceId} while ${currentSequenceId} is loaded.`
      );
      return;
    }
    const prev = get().liveSession;
    if (prev && prev !== session) {
      prev.dispose();
    }
    if (runtime.temporalApiRef) {
      const tState = runtime.temporalApiRef.getState();
      if (!runtime.savedTemporalMethods) {
        runtime.savedTemporalMethods = {
          undo: tState.undo,
          redo: tState.redo,
          pause: tState.pause,
          resume: tState.resume,
          beginGroup: tState.beginGroup,
          endGroup: tState.endGroup
        };
      }
      tState.pause();
      tState.clear();
      const noop = (): void => {};
      runtime.temporalApiRef.setState({
        isTracking: false,
        pastStates: [],
        futureStates: [],
        undo: () => {
          const active = getMatchingLiveSession();
          if (active) {
            active.undo();
          }
        },
        redo: () => {
          const active = getMatchingLiveSession();
          if (active) {
            active.redo();
          }
        },
        pause: noop,
        resume: noop,
        beginGroup: noop,
        endGroup: noop
      });
    }
    hydrate({
      liveSession: session,
      liveHistory: session.getHistorySummary(),
      liveRevision: session.getConfirmedRevision()
    });
    // Recover cleanly if lazy WASM loading or snapshot init rejects.
    void session.ready.catch((error) => {
      if (get().liveSession === session) {
        console.error(
          "[TimelineStore] Live session initialization failed; falling back to offline editing:",
          error
        );
        get().detachLiveSession();
      }
    });
  },

  detachLiveSession: () => {
    const current = get().liveSession;
    if (current && !current.isDisposed()) {
      if (current.hasPendingMutations()) {
        void current.flush().catch((error: unknown) => {
          services.notify?.reportError(
            error instanceof Error ? error : new Error(String(error)), "timeline-close"
          );
        }).finally(() => current.dispose());
      } else {
        current.dispose();
      }
    }
    if (runtime.temporalApiRef && runtime.savedTemporalMethods) {
      runtime.temporalApiRef.setState({
        ...runtime.savedTemporalMethods,
        isTracking: true
      });
      runtime.savedTemporalMethods = null;
    }
    if (current !== null) {
      hydrate({
        liveSession: null,
        liveHistory: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY },
        liveRevision: null
      });
    }
  },

  applyLiveDelta: (delta) => {
    if (!getMatchingLiveSession()) {
      return;
    }
    if (runtime.dragBaseClips !== null) {
      // Re-apply incoming delta against the pre-drag baseline so cancel
      // never wipes remote changes that arrived mid-drag.
      const basePatch = applyTimelineDeltaToState(
        { ...get(), clips: runtime.dragBaseClips },
        delta
      );
      if (basePatch.clips) {
        runtime.dragBaseClips = basePatch.clips;
      }
    }
    const patch = applyTimelineDeltaToState(get(), delta);
    if (Object.keys(patch).length === 0) {
      return;
    }
    withoutHistory(() => {
      hydrate(patch);
    });
  },

  applyLiveSnapshot: (doc, revision) => {
    if (!getMatchingLiveSession()) {
      return;
    }
    runtime.dragBaseClips = null;
    const patch = liveDocumentToTimelineStatePatch(doc, get());
    withoutHistory(() => {
      hydrate({
        ...patch,
        liveRevision: revision
      });
    });
  },

  setLiveHistory: (history) => {
    if (!getMatchingLiveSession()) {
      return;
    }
    hydrate({ liveHistory: history });
  },

  setLiveRevision: (revision) => {
    if (!getMatchingLiveSession()) {
      return;
    }
    hydrate({ liveRevision: revision });
  },

  applyLiveOp: (op, options) => {
    const live = getMatchingLiveSession();
    if (!live) {
      return null;
    }
    return live.applyOp(op, options);
  },

  applyLiveBatch: (ops, options) => {
    const live = getMatchingLiveSession();
    if (!live) {
      return null;
    }
    return live.applyBatch(ops, options);
  },

  checkpoint: async (options) => {
    const live = getMatchingLiveSession();
    if (!live) {
      return null;
    }
    return live.checkpoint(options);
  },

  undo: (options) => {
    const live = getMatchingLiveSession();
    if (live) {
      live.undo(options);
      return;
    }
    runtime.temporalApiRef?.getState().undo();
  },

  redo: () => {
    const live = getMatchingLiveSession();
    if (live) {
      live.redo();
      return;
    }
    runtime.temporalApiRef?.getState().redo();
  },

  // ── Init ────────────────────────────────────────────────────────────

  loadSequence: (loaded) => {
    assertTimelineColorSpaceSupported(loaded);
    const seq = {
      ...loaded,
      clips: normalizeClipAssetRefs(loaded.clips)
    };
    const activeLive = get().liveSession;
    if (activeLive && activeLive.sequenceId !== seq.id) {
      get().detachLiveSession();
    }
    runtime.dragBaseClips = null;
    const transcript = seq.transcript ?? [];

    // Legacy sequences stored the transcript as `TranscriptLine[]` binding
    // a voiceover clip + a separate caption clip. Fold those words onto
    // the voiceover clips so clips become the single source of truth; the
    // transcript field is then cleared (and stays empty going forward).
    if (transcript.length > 0) {
      let tracks = seq.tracks;
      let audioTrack = tracks.find((t) => t.type === "audio");
      if (!audioTrack) {
        audioTrack = makeTrack({
          type: "audio",
          name: "Voiceover",
          index: tracks.length
        });
        tracks = [...tracks, audioTrack];
      }
      const migrated = migrateTranscriptToClips(
        transcript,
        seq.clips,
        audioTrack.id
      );
      const { clips, durationMs } = reflowGenerated(migrated);
      // A caption track the migration emptied would sit in the editor
      // as an empty "Captions" lane while the preview still shows the
      // captions, which now ride on the voiceover clips (UX study 3).
      const emptied = new Set(
        tracks
          .filter(
            (t) =>
              t.type === "subtitle" &&
              seq.clips.some((c) => c.trackId === t.id) &&
              !clips.some((c) => c.trackId === t.id)
          )
          .map((t) => t.id)
      );
      if (emptied.size > 0) {
        tracks = tracks.filter((t) => !emptied.has(t.id));
      }
      const next = {
        sequenceId: seq.id,
        sequenceProjectId: seq.projectId ?? null,
        baseUpdatedAt: seq.updatedAt,
        fps: seq.fps,
        width: seq.width,
        height: seq.height,
        durationMs: Math.max(seq.durationMs, durationMs),
        tracks,
        trackFolders: seq.trackFolders ?? [],
        clips,
        markers: seq.markers,
        mediaTracks: seq.mediaTracks ?? [],
        transcript: [] as TranscriptLine[],
        scriptEnabled: seq.scriptEnabled ?? clips.some(isTranscriptClip),
        tempo: seq.tempo ?? impliedTempo(seq.tracks),
        music: seq.music,
        master: seq.master,
        storyboardMaterializations: seq.storyboardMaterializations,
        camera2d: seq.camera2d ?? null,
        setup: seq.setup ?? null
      };
      // Only a completed migration can schedule a write. A rejected
      // document must leave the current writer untouched.
      sync.transcriptMigrated = true;
      hydrate({
        ...next,
        syncedDocument: syncedSnapshotOf(next)
      });
      return;
    }

    const next = {
      sequenceId: seq.id,
      sequenceProjectId: seq.projectId ?? null,
      baseUpdatedAt: seq.updatedAt,
      fps: seq.fps,
      width: seq.width,
      height: seq.height,
      durationMs: seq.durationMs,
      tracks: seq.tracks,
      trackFolders: seq.trackFolders ?? [],
      clips: seq.clips,
      markers: seq.markers,
      mediaTracks: seq.mediaTracks ?? [],
      transcript: [],
      scriptEnabled:
        seq.scriptEnabled ?? seq.clips.some(isTranscriptClip),
      tempo: seq.tempo ?? impliedTempo(seq.tracks),
      music: seq.music,
      master: seq.master,
      storyboardMaterializations: seq.storyboardMaterializations,
      camera2d: seq.camera2d ?? null,
      setup: seq.setup ?? null
    };
    sync.transcriptMigrated = false;
    hydrate({
      ...next,
      syncedDocument: syncedSnapshotOf(next)
    });
  },

  setCamera2D: (camera2d) => set({ camera2d: camera2d ?? null }),

  reset: () => {
    runtime.dragBaseClips = null;
    get().detachLiveSession();
    sync.transcriptMigrated = false;
    hydrate({ ...emptyState });
  },

  applyExternalMerge: (patch) => {
    set((state) => {
      const clips = patch.clips ?? state.clips;
      const next: Partial<TimelineStoreState> = { ...patch, clips };
      if (patch.clips !== undefined || patch.tracks !== undefined) {
        const reflowed = reflowGenerated(clips);
        next.clips = reflowed.clips;
        // Recomputed from the merged clips, not raised to fit them: a
        // merge that drops or shortens clips must shorten the sequence
        // too, or the timeline keeps empty tail the document no longer
        // has. A patch that leaves the clips alone leaves it alone.
        if (patch.clips !== undefined) {
          next.durationMs = reflowed.durationMs;
        }
      }
      return next;
    });
  },

  applyAgentEdit: (next, options) => {
    set((state) => {
      const reflowed = options?.preserveTiming
        ? {
            clips: next.clips,
            durationMs: next.clips.reduce(
              (end, clip) =>
                Math.max(end, clip.startMs + clip.durationMs),
              0
            )
          }
        : reflowGenerated(next.clips);
      const candidate: PartializedState = {
        storyboardMaterializations:
          next.storyboardMaterializations ??
          state.storyboardMaterializations,
        tempo: next.tempo ?? state.tempo,
        music: next.music ?? state.music,
        master: next.master ?? state.master,
        setup: next.setup === undefined ? state.setup : next.setup,
        transcript: next.transcript ?? state.transcript,
        scriptEnabled: next.scriptEnabled ?? state.scriptEnabled,
        camera2d:
          next.camera2d === undefined ? state.camera2d : next.camera2d,
        tracks: next.tracks,
        trackFolders: next.trackFolders ?? state.trackFolders,
        clips: reflowed.clips,
        markers: next.markers,
        mediaTracks: next.mediaTracks,
        durationMs: reflowed.durationMs
      };
      const current: PartializedState = {
        storyboardMaterializations: state.storyboardMaterializations,
        tempo: state.tempo,
        music: state.music,
        master: state.master,
        setup: state.setup,
        transcript: state.transcript,
        scriptEnabled: state.scriptEnabled,
        camera2d: state.camera2d ?? null,
        tracks: state.tracks,
        trackFolders: state.trackFolders,
        clips: state.clips,
        markers: state.markers,
        mediaTracks: state.mediaTracks,
        durationMs: state.durationMs
      };
      if (
        partializedEqual(current, {
          ...candidate,
          camera2d: candidate.camera2d ?? null
        })
      ) {
        return state;
      }
      return candidate;
    });
  },

  setBaseUpdatedAt: (updatedAt, synced) =>
    set((state) => {
      if (synced !== undefined) {
        return { baseUpdatedAt: updatedAt, syncedDocument: synced };
      }
      return {
        baseUpdatedAt: updatedAt,
        // A landed save is the server accepting this document: it
        // becomes the merge base for the next external change.
        syncedDocument:
          state.sequenceId != null ? syncedSnapshotOf(state) : null
      };
    }),

  setScriptEnabled: (enabled) => set({ scriptEnabled: enabled }),

  setSetup: (patch) =>
    set((state) => ({
      setup: {
        stage: "idea",
        brief: "",
        ...(state.setup ?? {}),
        ...patch
      }
    })),

  updateBeat: (beatId, patch) =>
    set((state) => {
      const beats = state.setup?.beats;
      if (!beats?.some((beat) => beat.id === beatId)) {
        return {};
      }
      const { transition, ...rest } = patch;
      return {
        setup: {
          ...state.setup,
          stage: state.setup?.stage ?? "review",
          brief: state.setup?.brief ?? "",
          beats: beats.map((beat) =>
            beat.id === beatId
              ? {
                  ...beat,
                  ...rest,
                  transition:
                    transition === undefined
                      ? beat.transition
                      : (transition ?? undefined)
                }
              : beat
          )
        }
      };
    }),

  removeBeat: (beatId) =>
    set((state) => {
      const beats = state.setup?.beats;
      if (!beats?.some((beat) => beat.id === beatId)) {
        return {};
      }
      return {
        setup: {
          ...state.setup,
          stage: state.setup?.stage ?? "review",
          brief: state.setup?.brief ?? "",
          beats: beats.filter((beat) => beat.id !== beatId)
        }
      };
    }),

  setLinkedSelection: (on) => set({ linkedSelection: on }),
  setTrackTargeted: (trackId, targeted) =>
    set((state) => ({
      untargetedTrackIds: toggledIn(
        state.untargetedTrackIds,
        trackId,
        !targeted
      )
    })),
  setTrackSyncLocked: (trackId, syncLocked) =>
    set((state) => ({
      syncLockOffTrackIds: toggledIn(
        state.syncLockOffTrackIds,
        trackId,
        !syncLocked
      )
    })),

  setProjectSettings: (patch) => {
    const live = getMatchingLiveSession();
    if (live) {
      const state = get();
      const op: TimelineOperation = {
        op: "setTimelineMeta",
        ...(patch.fps != null &&
          patch.fps !== state.fps && { fps: patch.fps }),
        ...(patch.width != null &&
          patch.width !== state.width && { width: patch.width }),
        ...(patch.height != null &&
          patch.height !== state.height && { height: patch.height })
      };
      if (
        op.fps !== undefined ||
        op.width !== undefined ||
        op.height !== undefined
      ) {
        live.applyOp(op, { label: "Update timeline settings" });
      }
      return;
    }
    set((state) => {
      const next: Partial<TimelineStoreState> = {};
      if (patch.fps != null && patch.fps !== state.fps) {
        next.fps = patch.fps;
      }
      if (patch.width != null && patch.width !== state.width) {
        next.width = patch.width;
      }
      if (patch.height != null && patch.height !== state.height) {
        next.height = patch.height;
      }
      return next;
    });
  }
  };
}
