import {
  isGroupClip,
  groupDescendantIds,
  moveUnitIds,
  applyTransitionAtCut,
  removeTransitionAtCut,
  applyAudioCrossfades,
  canClipFade,
  DEFAULT_CLIP_FADE_MS,
  DEFAULT_TRANSITION_MS,
  setKeyframe,
  removeKeyframe,
  ungroup,
  resolveTempo,
  type TimelineClip
} from "@nodetool-ai/timeline";
import { assetToClip } from "../components/dnd/assetToClipAdapter.js";
import { cloneClips } from "./clipboardOps.js";
import { attributePatch } from "./pasteAttributes.js";
import type { TimelineOperation } from "@nodetool-ai/protocol";
import type { TimelineStoreState, TimelineSliceContext } from "./timelineStateTypes.js";
import {
  canMoveClipToTrack,
  clampMixerDb,
  editableUserTargets,
  lockedUserTargetIds,
  clipLockError,
  editableTransitionTargets,
  transitionGrowthOptions
} from "./timelineStoreHelpers.js";
import { removeClipsLinkAware, splitClipsLinkAware } from "./timelineLinkHelpers.js";

type SliceKeys =
  | "updateClipDragPreview"
  | "cancelClipDragPreview"
  | "commitClipDragPreview"
  | "applyDefaultTransition"
  | "applyFades"
  | "applyDefaultAudioTransition"
  | "setClipsGain"
  | "pasteClipAttributes"
  | "clearFades"
  | "setTransitionDuration"
  | "removeTransition"
  | "setClipKeyframe"
  | "removeClipKeyframe"
  | "editClipKeyframes"
  | "addSourceRange"
  | "splitClipAtTime"
  | "splitClipsAtTimes"
  | "splitSelectedAtPlayhead"
  | "duplicateSelected"
  | "deleteSelected"
  | "deleteClip"
  | "ungroupClips";

export function createTimelineClipEditSlice(
  ctx: TimelineSliceContext
): Pick<TimelineStoreState, SliceKeys> {
  const { set, preview, get, services, runtime, getMatchingLiveSession, notifyLiveFailure, withoutHistory } = ctx;
  return {
  updateClipDragPreview: (
    primaryClipId,
    selectedIds,
    deltaMs,
    toTrackId,
    copiedClips
  ) => {
    const state = get();
    if (runtime.dragBaseClips === null) {
      runtime.dragBaseClips = state.clips;
    }
    const baseClips = runtime.dragBaseClips;
    const editableSelectedIds = editableUserTargets(
      baseClips,
      state.tracks,
      new Set(selectedIds),
      {
        followLinks: state.linkedSelection,
        includeGroupDescendants: true
      }
    );
    const effectivePrimaryId = editableSelectedIds.has(primaryClipId)
      ? primaryClipId
      : toTrackId === undefined
        ? editableSelectedIds.values().next().value
        : undefined;
    const primary = baseClips.find((c) => c.id === effectivePrimaryId);
    if (
      !primary ||
      !canMoveClipToTrack(state.tracks, primary, toTrackId)
    ) {
      return;
    }
    const moving = moveUnitIds(baseClips, editableSelectedIds, {
      followLinks: state.linkedSelection
    });
    const minStartMs = baseClips.reduce(
      (min, c) => (moving.has(c.id) ? Math.min(min, c.startMs) : min),
      primary.startMs
    );
    const effectiveDelta = Math.max(deltaMs, -minStartMs);
    const previewClips = baseClips.map((c) => {
      if (!moving.has(c.id)) return c;
      return {
        ...c,
        startMs: c.startMs + effectiveDelta,
        trackId:
          c.id === effectivePrimaryId
            ? (toTrackId ?? c.trackId)
            : c.trackId
      };
    });
    const combined =
      copiedClips && copiedClips.length > 0
        ? [...previewClips, ...copiedClips]
        : previewClips;
    withoutHistory(() => {
      preview({ clips: combined });
    });
  },

  cancelClipDragPreview: () => {
    if (runtime.dragBaseClips === null) {
      return;
    }
    const restored = runtime.dragBaseClips;
    runtime.dragBaseClips = null;
    withoutHistory(() => {
      preview({ clips: restored });
    });
  },

  commitClipDragPreview: (
    primaryClipId,
    selectedIds,
    deltaMs,
    toTrackId,
    dropMode,
    copiedClips
  ) => {
    const baseClips = runtime.dragBaseClips ?? get().clips;
    if (runtime.dragBaseClips !== null) {
      runtime.dragBaseClips = null;
      withoutHistory(() => {
        preview({ clips: baseClips });
      });
    }
    const state = get();
    const hasCopies = Boolean(copiedClips && copiedClips.length > 0);
    const uniqueIds = [...new Set([primaryClipId, ...selectedIds])];
    const live = getMatchingLiveSession();
    if (live) {
      const ops: TimelineOperation[] = [];
      if (hasCopies && copiedClips) {
        ops.push({
          op: "addClips",
          clips: copiedClips.map((clip) => ({
            ...(clip as unknown as Record<string, unknown>),
            trackId: clip.trackId,
            startMs: clip.startMs,
            durationMs: clip.durationMs
          }))
        });
      }
      const primary = state.clips.find((c) => c.id === primaryClipId);
      if (!primary) return;
      const movedTrackChanged =
        toTrackId !== undefined && toTrackId !== primary.trackId;
      if (deltaMs !== 0 || movedTrackChanged || hasCopies) {
        ops.push({
          op: "moveClips",
          clipId: primaryClipId,
          selectedIds: uniqueIds,
          deltaMs,
          ...(toTrackId !== undefined && { toTrackId }),
          linked: state.linkedSelection
        });
      }
      if (dropMode !== "overlap") {
        const lockedClipIds = lockedUserTargetIds(
          state.clips,
          state.tracks
        );
        const moved = uniqueIds.filter((id) => !lockedClipIds.has(id));
        if (moved.length > 0) {
          const untargetedTrackIds = [...state.untargetedTrackIds];
          const syncLockOffTrackIds = [...state.syncLockOffTrackIds];
          ops.push({
            op: "resolveDropAction",
            selectedIds: moved,
            mode: dropMode,
            linked: state.linkedSelection,
            ...(untargetedTrackIds.length > 0 && { untargetedTrackIds }),
            ...(syncLockOffTrackIds.length > 0 && { syncLockOffTrackIds })
          });
        }
      }
      if (ops.length === 0) return;
      const res =
        ops.length === 1
          ? live.applyOp(ops[0], { label: "Move clip" })
          : live.applyBatch(ops, { label: "Move clip" });
      if (res !== null && !res.ok) {
        notifyLiveFailure(
          res.message || "Could not move clip.",
          "timeline-move-failed"
        );
      }
      return;
    }
    // Offline fallback: apply copies + move + drop resolution as one undo entry.
    const run = () => {
      if (hasCopies && copiedClips) {
        get().addClips([...copiedClips]);
      }
      if (selectedIds.size > 1 && selectedIds.has(primaryClipId)) {
        get().moveSelectedClips(
          primaryClipId,
          new Set(selectedIds),
          deltaMs,
          toTrackId,
          undefined,
          undefined,
          true
        );
      } else {
        get().moveClip(
          primaryClipId,
          deltaMs,
          toTrackId,
          undefined,
          undefined,
          true
        );
      }
      if (dropMode !== "overlap") {
        get().resolveDrop(new Set(uniqueIds), dropMode);
      }
    };
    if (runtime.temporalApiRef) {
      const temporal = runtime.temporalApiRef.getState();
      temporal.beginGroup();
      try {
        run();
      } finally {
        temporal.endGroup();
      }
    } else {
      run();
    }
  },

  applyDefaultTransition: (clipIds, durationMs = DEFAULT_TRANSITION_MS) =>
    set((state) => {
      const editable = editableTransitionTargets(state, clipIds);
      let clips: TimelineClip[] = state.clips;
      for (const id of editable) {
        if (!clips.some((c) => c.id === id)) continue;
        clips = applyTransitionAtCut(
          clips,
          id,
          durationMs,
          undefined,
          transitionGrowthOptions(services, state)
        );
      }
      return clips === state.clips ? state : { clips };
    }),

  applyFades: (clipIds, durationMs = DEFAULT_CLIP_FADE_MS) =>
    set((state) => {
      const editable = editableTransitionTargets(state, clipIds);
      let changed = false;
      const clips = state.clips.map((clip) => {
        if (!editable.has(clip.id) || !canClipFade(clip.mediaType)) {
          return clip;
        }
        // Half the clip is the most each end can take without the two
        // fades crossing, so a clip shorter than two fades gets what
        // fits rather than nothing.
        const span = Math.floor(
          Math.min(durationMs, clip.durationMs / 2)
        );
        if (span <= 0) return clip;
        if (clip.fadeInMs === span && clip.fadeOutMs === span)
          return clip;
        changed = true;
        return { ...clip, fadeInMs: span, fadeOutMs: span };
      });
      return changed ? { clips } : state;
    }),

  applyDefaultAudioTransition: (
    clipIds,
    durationMs = DEFAULT_TRANSITION_MS
  ) =>
    set((state) => {
      const editable = editableTransitionTargets(state, clipIds);
      const editableNeighbours = editableTransitionTargets(
        state,
        new Set(state.clips.map((clip) => clip.id))
      );
      const growth = transitionGrowthOptions(services, state);
      const clips = applyAudioCrossfades(
        state.clips,
        editable,
        durationMs,
        {
          canEdit: (clip) => editableNeighbours.has(clip.id),
          canExtend: growth.canExtend,
          sourceDurationMs: growth.sourceDurationMs
        }
      );
      return clips === state.clips ? state : { clips: [...clips] };
    }),

  setClipsGain: (clipIds, db, mode) =>
    set((state) => {
      if (!Number.isFinite(db)) return state;
      const editable = editableTransitionTargets(state, clipIds);
      let changed = false;
      const clips = state.clips.map((clip) => {
        if (!editable.has(clip.id) || !canClipFade(clip.mediaType)) {
          return clip;
        }
        const volumeDb = clampMixerDb(
          mode === "set" ? db : (clip.volumeDb ?? 0) + db
        );
        if ((clip.volumeDb ?? 0) === volumeDb) return clip;
        changed = true;
        return { ...clip, volumeDb };
      });
      return changed ? { clips } : state;
    }),

  pasteClipAttributes: (clipIds, source, groups) =>
    set((state) => {
      const editable = editableTransitionTargets(state, clipIds);
      let changed = false;
      const clips = state.clips.map((clip) => {
        if (!editable.has(clip.id) || clip.id === source.id) {
          return clip;
        }
        const patch = attributePatch(source, clip, groups);
        if (Object.keys(patch).length === 0) return clip;
        changed = true;
        return { ...clip, ...patch };
      });
      return changed ? { clips } : state;
    }),

  clearFades: (clipIds) =>
    set((state) => {
      const editable = editableTransitionTargets(state, clipIds);
      let changed = false;
      const clips = state.clips.map((clip) => {
        if (
          !editable.has(clip.id) ||
          (!clip.fadeInMs && !clip.fadeOutMs)
        ) {
          return clip;
        }
        changed = true;
        return { ...clip, fadeInMs: 0, fadeOutMs: 0 };
      });
      return changed ? { clips } : state;
    }),

  setTransitionDuration: (clipId, durationMs) =>
    set((state) => {
      if (
        !state.clips.some((c) => c.id === clipId) ||
        !editableTransitionTargets(state, new Set([clipId])).has(clipId)
      ) {
        return state;
      }
      return {
        clips: applyTransitionAtCut(
          state.clips,
          clipId,
          durationMs,
          undefined,
          transitionGrowthOptions(services, state)
        )
      };
    }),

  removeTransition: (clipId) =>
    set((state) => {
      if (
        !editableTransitionTargets(state, new Set([clipId])).has(clipId)
      ) {
        return state;
      }
      return { clips: removeTransitionAtCut(state.clips, clipId) };
    }),

  setClipKeyframe: (clipId, property, atMs, value) =>
    set((state) => {
      const clip = state.clips.find((c) => c.id === clipId);
      if (!clip || clipLockError(state, clipId)) return state;
      const animations = setKeyframe(clip, property, atMs, value);
      return {
        clips: state.clips.map((c) =>
          c.id === clipId ? { ...c, animations } : c
        )
      };
    }),

  removeClipKeyframe: (clipId, property, atMs) =>
    set((state) => {
      const clip = state.clips.find((c) => c.id === clipId);
      if (!clip || clipLockError(state, clipId)) return state;
      const animations = removeKeyframe(clip, property, atMs);
      return {
        clips: state.clips.map((c) =>
          c.id === clipId ? { ...c, animations } : c
        )
      };
    }),

  editClipKeyframes: (clipId, edit) =>
    set((state) => {
      const clip = state.clips.find((c) => c.id === clipId);
      if (!clip || clipLockError(state, clipId)) return state;
      const patch = edit(clip);
      if (!patch) return state;
      return {
        clips: state.clips.map((c) =>
          c.id === clipId ? { ...c, ...patch } : c
        )
      };
    }),

  addSourceRange: (asset, trackId, startMs, inMs, outMs) => {
    const base = assetToClip(asset, trackId, startMs);
    const ranged: TimelineClip =
      base.mediaType === "image"
        ? {
            ...base,
            durationMs: Math.max(1, outMs - inMs) || base.durationMs
          }
        : {
            ...base,
            inPointMs: inMs,
            outPointMs: outMs,
            durationMs: Math.max(1, outMs - inMs)
          };
    set((state) => ({ clips: [...state.clips, ranged] }));
    return ranged.id;
  },

  splitClipAtTime: (clipId, atMs, crossing) => {
    const live = getMatchingLiveSession();
    if (live) {
      live.applyOp(
        {
          op: "splitClips",
          scope: "clip",
          clipId,
          atMs,
          ...(crossing !== undefined && { crossing }),
          linked: true
        },
        { label: "Split clip" }
      );
      return;
    }
    set((state) => {
      if (
        !editableUserTargets(
          state.clips,
          state.tracks,
          new Set([clipId]),
          {
            followLinks: true,
            includeGroupDescendants: false
          }
        ).has(clipId)
      ) {
        return state;
      }
      const next = splitClipsLinkAware(
        state.clips,
        state.mediaTracks,
        atMs,
        [clipId],
        {
          bpm: resolveTempo(state).bpm,
          gridOffsetMs: resolveTempo(state).offsetMs,
          crossing
        }
      );
      return next.clips === state.clips ? state : next;
    });
  },

  splitClipsAtTimes: (times) => {
    const live = getMatchingLiveSession();
    if (live) {
      if (times.length === 1) {
        live.applyOp(
          {
            op: "splitClips",
            scope: "all",
            atMs: times[0],
            linked: true
          },
          { label: "Split clips" }
        );
      } else if (times.length > 1) {
        live.applyBatch(
          times.map((atMs) => ({
            op: "splitClips" as const,
            scope: "all" as const,
            atMs,
            linked: true
          })),
          { label: "Split clips" }
        );
      }
      return { skipped: [] };
    }
    const skipped = new Map<string, { id: string; name: string }>();
    set((state) => {
      let clips = state.clips;
      let mediaTracks = state.mediaTracks;
      for (const atMs of times) {
        const crossing = new Set(
          clips
            .filter(
              (c) =>
                !isGroupClip(c) &&
                atMs > c.startMs &&
                atMs < c.startMs + c.durationMs
            )
            .map((c) => c.id)
        );
        const targets = editableUserTargets(
          clips,
          state.tracks,
          crossing,
          { followLinks: true, includeGroupDescendants: false }
        );
        const next = splitClipsLinkAware(
          clips,
          mediaTracks,
          atMs,
          [...targets],
          {
            bpm: resolveTempo(state).bpm,
            gridOffsetMs: resolveTempo(state).offsetMs
          }
        );
        clips = next.clips;
        mediaTracks = next.mediaTracks;
        for (const k of next.skipped) skipped.set(k.id, k);
      }
      return clips === state.clips ? state : { clips, mediaTracks };
    });
    return { skipped: [...skipped.values()] };
  },

  splitSelectedAtPlayhead: (currentTimeMs, selectedIds, trackIds) => {
    const rightHalfIds: string[] = [];
    set((state) => {
      // Target every selected clip containing the playhead (or all clips
      // when nothing is selected). splitClipsLinkAware dedupes so a
      // sibling that is also selected is split only once.
      const requestedTargetIds = new Set(
        state.clips
          .filter(
            (c) =>
              (selectedIds.size > 0
                ? selectedIds.has(c.id)
                : trackIds === undefined || trackIds.has(c.trackId)) &&
              currentTimeMs > c.startMs &&
              currentTimeMs < c.startMs + c.durationMs
          )
          .map((c) => c.id)
      );
      const targetIds = editableUserTargets(
        state.clips,
        state.tracks,
        requestedTargetIds,
        { followLinks: true, includeGroupDescendants: false }
      );
      const next = splitClipsLinkAware(
        state.clips,
        state.mediaTracks,
        currentTimeMs,
        [...targetIds],
        {
          bpm: resolveTempo(state).bpm,
          gridOffsetMs: resolveTempo(state).offsetMs
        }
      );
      if (next.clips === state.clips) return state;
      const oldIds = new Set(state.clips.map((c) => c.id));
      const targetTracks = new Set(
        state.clips
          .filter((c) => targetIds.has(c.id))
          .map((c) => c.trackId)
      );
      for (const c of next.clips) {
        if (
          !oldIds.has(c.id) &&
          targetTracks.has(c.trackId) &&
          c.startMs === currentTimeMs
        ) {
          rightHalfIds.push(c.id);
        }
      }
      return next;
    });
    return rightHalfIds;
  },

  duplicateSelected: (selectedIds, offsetMs = 0, count = 1) => {
    const newIds: string[] = [];
    set((state) => {
      // A selected group brings its children, or the copy is empty.
      const requested = new Set(selectedIds);
      for (const c of state.clips) {
        if (selectedIds.has(c.id) && isGroupClip(c)) {
          for (const id of groupDescendantIds(state.clips, c.id)) {
            requested.add(id);
          }
        }
      }
      const editable = editableUserTargets(
        state.clips,
        state.tracks,
        requested,
        { followLinks: false, includeGroupDescendants: false }
      );
      const sources = state.clips.filter((c) => editable.has(c.id));
      if (sources.length === 0) return state;
      // Copies land after the whole selection, so adjacent selected
      // clips keep their spacing and never overlap each other's copy.
      const spanMs =
        Math.max(...sources.map((c) => c.startMs + c.durationMs)) -
        Math.min(...sources.map((c) => c.startMs));
      // cloneClips remaps parentId to the copied parent (or drops it)
      // and gives fully-duplicated link groups a fresh shared linkId.
      const copies = Math.min(64, Math.max(1, Math.floor(count)));
      const newClips: TimelineClip[] = [];
      for (let n = 1; n <= copies; n++) {
        newClips.push(
          ...cloneClips(sources).map((c) => ({
            ...c,
            startMs: c.startMs + n * (spanMs + offsetMs)
          }))
        );
      }
      newIds.push(...newClips.map((c) => c.id));
      return { clips: [...state.clips, ...newClips] };
    });
    return newIds;
  },

  deleteSelected: (selectedIds) => {
    const live = getMatchingLiveSession();
    if (live) {
      const ids = [...selectedIds];
      if (ids.length > 0) {
        live.applyOp(
          { op: "deleteClips", selectedIds: ids, linked: true },
          { label: "Delete clips" }
        );
      }
      return;
    }
    set((state) => {
      const editableIds = editableUserTargets(
        state.clips,
        state.tracks,
        selectedIds,
        { followLinks: true, includeGroupDescendants: true }
      );
      if (editableIds.size === 0) return state;
      return { clips: removeClipsLinkAware(state.clips, editableIds) };
    });
  },

  deleteClip: (clipId, options) => {
    const linked = options?.linked ?? true;
    const live = getMatchingLiveSession();
    if (live) {
      live.applyOp(
        { op: "deleteClips", clipId, linked },
        { label: "Delete clip" }
      );
      return;
    }
    set((state) => {
      if (
        !editableUserTargets(
          state.clips,
          state.tracks,
          new Set([clipId]),
          { followLinks: linked, includeGroupDescendants: true }
        ).has(clipId)
      ) {
        return state;
      }
      const target = state.clips.find((c) => c.id === clipId);
      const linkId = target?.linkId;
      // Deleting a group deletes the parent, not the picture: its
      // children stay where they are and stop inheriting (D4).
      const remaining =
        target && isGroupClip(target)
          ? ungroup(state.clips, clipId)
          : state.clips;
      const clips = remaining.filter((c) => c.id !== clipId);
      if (linkId !== undefined) {
        let linkedClipCount = 0;
        let lastLinkedClipIndex = -1;
        for (let j = 0; j < clips.length; j++) {
          if (clips[j].linkId === linkId) {
            linkedClipCount++;
            lastLinkedClipIndex = j;
            if (linkedClipCount >= 2) break;
          }
        }
        if (linkedClipCount < 2 && lastLinkedClipIndex !== -1) {
          clips[lastLinkedClipIndex] = {
            ...clips[lastLinkedClipIndex],
            linkId: undefined
          };
        }
      }
      return { clips };
    });
  },

  ungroupClips: (groupIds) => {
    const state = get();
    const lockedTracks = new Set(
      state.tracks.filter((t) => t.locked).map((t) => t.id)
    );
    const targetGroupIds = [...new Set(groupIds)].filter((id) => {
      const clip = state.clips.find((c) => c.id === id);
      return clip !== undefined && isGroupClip(clip);
    });
    if (targetGroupIds.length === 0) {
      return false;
    }
    // Refuse ungrouping if any target group or any descendant (direct or
    // nested) is locked or sits on a locked track so locked clips are
    // never mutated or left pointing at a deleted parent.
    for (const gid of targetGroupIds) {
      const groupClip = state.clips.find((c) => c.id === gid);
      if (
        !groupClip ||
        groupClip.locked ||
        lockedTracks.has(groupClip.trackId)
      ) {
        return false;
      }
      const descendants = groupDescendantIds(state.clips, gid);
      for (const descendantId of descendants) {
        const descendant = state.clips.find((c) => c.id === descendantId);
        if (
          descendant &&
          (descendant.locked || lockedTracks.has(descendant.trackId))
        ) {
          return false;
        }
      }
    }
    const live = getMatchingLiveSession();
    if (live) {
      const res = live.applyOp(
        { op: "ungroupClips", selectedIds: targetGroupIds },
        { label: "Ungroup clips" }
      );
      if (res !== null && !res.ok) {
        notifyLiveFailure(
          res.message || "Could not ungroup clips.",
          "timeline-ungroup-failed"
        );
        return false;
      }
      return true;
    }
    const removeSet = new Set(targetGroupIds);
    let remaining = state.clips;
    for (const gid of targetGroupIds) {
      remaining = ungroup(remaining, gid);
    }
    set({ clips: remaining.filter((c) => !removeSet.has(c.id)) });
    return true;
  }
  };
}
