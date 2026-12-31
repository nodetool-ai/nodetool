import {
  unrollLoopedClips,
  isGroupClip,
  moveGroup,
  moveUnitIds,
  trimClip,
  rippleTrim,
  rollEdit,
  findRollNeighbour,
  rippleDelete,
  planShift,
  closeGap,
  resolveDrop,
  trimGroup,
  snap,
  createTimeOrderedUuid,
  hasTimeRemap,
  resolveTempo,
  sourceRate,
  type TimelineClip
} from "@nodetool-ai/timeline";
import type { TimelineStoreState, TimelineSliceContext } from "./timelineStateTypes.js";
import { SNAP_THRESHOLD_PX } from "./timelineTypes.js";
import {
  canMoveClipToTrack,
  rippleFrozenTrackIds,
  linkedTrackIds,
  targetedTrackIds,
  editableUserTargets,
  lockedUserTargetIds,
  clampEndTrimDeltaToSource
} from "./timelineStoreHelpers.js";
import { removeClipsLinkAware, splitClipsLinkAware } from "./timelineLinkHelpers.js";

type SliceKeys =
  | "moveClip"
  | "moveSelectedClips"
  | "trimClipStart"
  | "loopClipToEnd"
  | "trimClipEnd"
  | "rippleTrimClipStart"
  | "rippleTrimClipEnd"
  | "rollClipEdge"
  | "rippleDeleteSelected"
  | "removeRange"
  | "closeGapAt"
  | "resolveDrop";

export function createTimelineClipTrimSlice(
  ctx: TimelineSliceContext
): Pick<TimelineStoreState, SliceKeys> {
  const { set, get, getMatchingLiveSession } = ctx;
  return {
  moveClip: (
    clipId,
    deltaMs,
    toTrackId,
    snapCandidates,
    msPerPx,
    disableSnap
  ) => {
    const live = getMatchingLiveSession();
    if (live) {
      const state = get();
      const clip = state.clips.find((c) => c.id === clipId);
      if (!clip) return;
      let appliedDelta = deltaMs;
      if (!disableSnap && snapCandidates && msPerPx !== undefined) {
        let newStartMs = Math.max(0, clip.startMs + deltaMs);
        newStartMs = snap(
          newStartMs,
          snapCandidates,
          SNAP_THRESHOLD_PX,
          msPerPx
        );
        const endSnap = snap(
          newStartMs + clip.durationMs,
          snapCandidates,
          SNAP_THRESHOLD_PX,
          msPerPx
        );
        if (endSnap !== newStartMs + clip.durationMs) {
          newStartMs = endSnap - clip.durationMs;
        }
        appliedDelta = Math.max(0, newStartMs) - clip.startMs;
      }
      live.applyOp(
        {
          op: "moveClips",
          clipId,
          deltaMs: appliedDelta,
          ...(toTrackId !== undefined && { toTrackId }),
          linked: state.linkedSelection
        },
        { label: "Move clip" }
      );
      return;
    }
    set((state) => {
      const clip = state.clips.find((c) => c.id === clipId);
      if (
        !clip ||
        !canMoveClipToTrack(state.tracks, clip, toTrackId) ||
        !editableUserTargets(
          state.clips,
          state.tracks,
          new Set([clipId]),
          {
            followLinks: state.linkedSelection,
            includeGroupDescendants: true
          }
        ).has(clipId)
      ) {
        return state;
      }

      let newStartMs = Math.max(0, clip.startMs + deltaMs);

      if (!disableSnap && snapCandidates && msPerPx !== undefined) {
        newStartMs = snap(
          newStartMs,
          snapCandidates,
          SNAP_THRESHOLD_PX,
          msPerPx
        );
        const endSnap = snap(
          newStartMs + clip.durationMs,
          snapCandidates,
          SNAP_THRESHOLD_PX,
          msPerPx
        );
        if (endSnap !== newStartMs + clip.durationMs) {
          newStartMs = endSnap - clip.durationMs;
        }
      }

      newStartMs = Math.max(0, newStartMs);
      let appliedDelta = newStartMs - clip.startMs;

      // Clamp the delta once for the whole link set (or group with its
      // children and their partners) so offsets survive a drag against
      // t=0 (same rule as moveSelectedClips).
      if (
        isGroupClip(clip) ||
        (clip.linkId !== undefined && state.linkedSelection)
      ) {
        const moving = moveUnitIds(state.clips, [clipId], {
          followLinks: state.linkedSelection
        });
        const minStartMs = state.clips.reduce(
          (min, c) => (moving.has(c.id) ? Math.min(min, c.startMs) : min),
          clip.startMs
        );
        appliedDelta = Math.max(appliedDelta, -minStartMs);
        newStartMs = clip.startMs + appliedDelta;
      }

      // A group carries what it holds (D4): the children follow the same
      // delta and keep their own tracks, so their z-order is untouched.
      if (isGroupClip(clip)) {
        const moved = moveGroup(state.clips, clipId, appliedDelta, {
          followLinks: state.linkedSelection
        });
        return {
          clips: toTrackId
            ? moved.map((c) =>
                c.id === clipId ? { ...c, trackId: toTrackId } : c
              )
            : moved
        };
      }

      const linkedIds =
        state.linkedSelection && clip.linkId !== undefined
          ? new Set(
              state.clips
                .filter(
                  (c) => c.linkId === clip.linkId && c.id !== clipId
                )
                .map((c) => c.id)
            )
          : null;

      return {
        clips: state.clips.map((c) => {
          if (c.id === clipId) {
            return {
              ...c,
              startMs: newStartMs,
              trackId: toTrackId ?? c.trackId
            };
          }
          // Linked siblings follow the same start delta but keep their
          // own track — audio stays on the audio track.
          if (linkedIds?.has(c.id)) {
            return {
              ...c,
              startMs: Math.max(0, c.startMs + appliedDelta)
            };
          }
          return c;
        })
      };
    });
  },

  moveSelectedClips: (
    primaryClipId,
    selectedIds,
    deltaMs,
    toTrackId,
    snapCandidates,
    msPerPx,
    disableSnap
  ) => {
    const live = getMatchingLiveSession();
    if (live) {
      const state = get();
      const primary = state.clips.find((c) => c.id === primaryClipId);
      let snappedDelta = deltaMs;
      if (
        primary &&
        !disableSnap &&
        snapCandidates &&
        msPerPx !== undefined
      ) {
        const rawStart = Math.max(0, primary.startMs + deltaMs);
        const snappedStart = snap(
          rawStart,
          snapCandidates,
          SNAP_THRESHOLD_PX,
          msPerPx
        );
        snappedDelta = snappedStart - primary.startMs;
      }
      const uniqueIds = [...new Set([primaryClipId, ...selectedIds])];
      live.applyOp(
        {
          op: "moveClips",
          clipId: primaryClipId,
          selectedIds: uniqueIds,
          deltaMs: snappedDelta,
          ...(toTrackId !== undefined && { toTrackId }),
          linked: state.linkedSelection
        },
        { label: "Move clips" }
      );
      return;
    }
    set((state) => {
      const editableSelectedIds = editableUserTargets(
        state.clips,
        state.tracks,
        selectedIds,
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
      const primary = state.clips.find(
        (c) => c.id === effectivePrimaryId
      );
      if (
        !primary ||
        !canMoveClipToTrack(state.tracks, primary, toTrackId)
      ) {
        return state;
      }

      // Compute snapped delta based on primary clip
      let snappedDelta = deltaMs;
      if (!disableSnap && snapCandidates && msPerPx !== undefined) {
        const rawStart = Math.max(0, primary.startMs + deltaMs);
        const snappedStart = snap(
          rawStart,
          snapCandidates,
          SNAP_THRESHOLD_PX,
          msPerPx
        );
        snappedDelta = snappedStart - primary.startMs;
      }

      // Linked siblings of the selection, a selected group's descendants
      // (D4) and their linked partners all shift by the same delta and
      // keep their own tracks, so a move can't desync a link.
      const moving = moveUnitIds(state.clips, editableSelectedIds, {
        followLinks: state.linkedSelection
      });
      // Clamp the delta ONCE for everything that moves so relative
      // spacing (J-cut offsets included) survives a drag against t=0.
      const minStartMs = state.clips.reduce(
        (min, c) => (moving.has(c.id) ? Math.min(min, c.startMs) : min),
        primary.startMs
      );
      const effectiveDelta = Math.max(snappedDelta, -minStartMs);

      return {
        clips: state.clips.map((c) => {
          if (!moving.has(c.id)) return c;
          return {
            ...c,
            startMs: c.startMs + effectiveDelta,
            trackId:
              c.id === effectivePrimaryId
                ? (toTrackId ?? c.trackId)
                : c.trackId
          };
        })
      };
    });
  },

  // Trims change only duration/in-out points. Animations need no rewrite:
  // `compileClipAnimations` clamps windows to the clip's current duration
  // and drops windows that fall off the end at sample time.
  trimClipStart: (clipId, deltaMs) => {
    const live = getMatchingLiveSession();
    if (live) {
      live.applyOp(
        {
          op: "trimClip",
          clipId,
          edge: "start",
          deltaMs,
          linked: get().linkedSelection
        },
        { label: "Trim clip" }
      );
      return;
    }
    set((state) => {
      const original = state;
      let clip = state.clips.find((c) => c.id === clipId);
      if (!clip) {
        return original;
      }
      if (
        !editableUserTargets(
          state.clips,
          state.tracks,
          new Set([clipId]),
          {
            followLinks: state.linkedSelection,
            includeGroupDescendants: true
          }
        ).has(clipId)
      ) {
        return original;
      }
      // A start trim of a looped clip writes it out as plain copies
      // first (CE3): the first copy keeps the id and takes the trim. The
      // unroll is kept only when the trim succeeds, so a refused trim
      // leaves the loop alone.
      const bpm = resolveTempo(state).bpm;
      let unrolled = state.clips;
      const unrollSet = new Set([clipId]);
      if (state.linkedSelection && clip.linkId !== undefined) {
        for (const c of state.clips) {
          if (c.linkId === clip.linkId) unrollSet.add(c.id);
        }
      }
      if (!isGroupClip(clip)) {
        unrolled = unrollLoopedClips(
          state.clips,
          unrollSet,
          bpm,
          createTimeOrderedUuid,
          resolveTempo(state).offsetMs
        );
        clip = unrolled.find((c) => c.id === clipId)!;
      }
      // Trimming a group pulls its children inside the new window; an
      // invalid trim throws and leaves the document alone (D4).
      if (isGroupClip(clip)) {
        try {
          return {
            clips: trimGroup(state.clips, clipId, "start", deltaMs)
          };
        } catch {
          return original;
        }
      }
      const linkId = state.linkedSelection ? clip.linkId : undefined;
      // All-or-nothing: compute the primary AND every linked sibling
      // first. If any trim is invalid, abort so the link never desyncs.
      const trimmed = new Map<string, TimelineClip>();
      try {
        trimmed.set(clip.id, trimClip(clip, "start", deltaMs, undefined, bpm));
        if (linkId !== undefined) {
          for (const c of unrolled) {
            if (c.id !== clipId && c.linkId === linkId) {
              trimmed.set(c.id, trimClip(c, "start", deltaMs, undefined, bpm));
            }
          }
        }
      } catch {
        return original;
      }
      return {
        clips: unrolled.map((c) => trimmed.get(c.id) ?? c)
      };
    });
  },

  loopClipToEnd: (clipId, endMs, windowArg) =>
    set((state) => {
      const clip = state.clips.find((c) => c.id === clipId);
      if (
        !clip ||
        (clip.mediaType !== "midi" && clip.mediaType !== "audio") ||
        !Number.isFinite(endMs) ||
        !editableUserTargets(
          state.clips,
          state.tracks,
          new Set([clipId]),
          { followLinks: false, includeGroupDescendants: false }
        ).has(clipId)
      ) {
        return state;
      }
      // A time remap plays no loop, so the grip does nothing there.
      if (hasTimeRemap(clip)) {
        return state;
      }
      const windowMs = windowArg ?? clip.loopLengthMs ?? clip.durationMs;
      const durationMs = Math.max(1, endMs - clip.startMs);
      if (durationMs === clip.durationMs) {
        return state;
      }
      const next: TimelineClip = { ...clip, durationMs };
      if (durationMs > windowMs) {
        next.loopLengthMs = windowMs;
      } else {
        delete next.loopLengthMs;
      }
      if (clip.mediaType === "audio" && clip.outPointMs !== undefined) {
        next.outPointMs =
          (clip.inPointMs ?? 0) +
          Math.min(windowMs, durationMs) * sourceRate(clip);
      }
      return {
        clips: state.clips.map((c) => (c.id === clipId ? next : c))
      };
    }),

  trimClipEnd: (clipId, deltaMs, maxSourceDurationMs) => {
    const live = getMatchingLiveSession();
    if (live) {
      live.applyOp(
        {
          op: "trimClip",
          clipId,
          edge: "end",
          deltaMs,
          ...(maxSourceDurationMs !== undefined && {
            maxSourceDurationMs
          }),
          linked: get().linkedSelection
        },
        { label: "Trim clip" }
      );
      return;
    }
    set((state) => {
      const clip = state.clips.find((c) => c.id === clipId);
      if (!clip) {
        return state;
      }
      if (
        !editableUserTargets(
          state.clips,
          state.tracks,
          new Set([clipId]),
          {
            followLinks: state.linkedSelection,
            includeGroupDescendants: true
          }
        ).has(clipId)
      ) {
        return state;
      }
      // The gesture delta is timeline time. Source bounds are source
      // time, so convert the remaining window by the clip's effective
      // playback rate before clamping.
      const clampedDelta = clampEndTrimDeltaToSource(
        clip,
        deltaMs,
        maxSourceDurationMs
      );
      if (isGroupClip(clip)) {
        try {
          return {
            clips: trimGroup(state.clips, clipId, "end", clampedDelta)
          };
        } catch {
          return state;
        }
      }
      const linkId = state.linkedSelection ? clip.linkId : undefined;
      // All-or-nothing: compute the primary AND every linked sibling
      // first. If any trim is invalid, abort so the link never desyncs.
      const trimmed = new Map<string, TimelineClip>();
      try {
        trimmed.set(
          clip.id,
          trimClip(clip, "end", clampedDelta, maxSourceDurationMs)
        );
        if (linkId !== undefined) {
          for (const c of state.clips) {
            if (c.id !== clipId && c.linkId === linkId) {
              trimmed.set(c.id, trimClip(c, "end", clampedDelta));
            }
          }
        }
      } catch {
        return state;
      }
      return {
        clips: state.clips.map((c) => trimmed.get(c.id) ?? c)
      };
    });
  },

  rippleTrimClipStart: (clipId, deltaMs) =>
    set((state) => {
      if (
        !editableUserTargets(
          state.clips,
          state.tracks,
          new Set([clipId]),
          {
            followLinks: state.linkedSelection,
            includeGroupDescendants: true
          }
        ).has(clipId)
      ) {
        return state;
      }
      try {
        return {
          clips: rippleTrim(state.clips, clipId, "start", deltaMs, {
            bpm: resolveTempo(state).bpm,
            gridOffsetMs: resolveTempo(state).offsetMs,
            lockedTrackIds: rippleFrozenTrackIds(
              state,
              linkedTrackIds(state.clips, clipId, state.linkedSelection)
            ),
            lockedClipIds: lockedUserTargetIds(state.clips, state.tracks),
            followLinks: state.linkedSelection
          })
        };
      } catch {
        return state;
      }
    }),

  rippleTrimClipEnd: (clipId, deltaMs, maxSourceDurationMs) =>
    set((state) => {
      const clip = state.clips.find(
        (candidate) => candidate.id === clipId
      );
      if (!clip) return state;
      if (
        !editableUserTargets(
          state.clips,
          state.tracks,
          new Set([clipId]),
          {
            followLinks: state.linkedSelection,
            includeGroupDescendants: true
          }
        ).has(clipId)
      ) {
        return state;
      }
      try {
        return {
          clips: rippleTrim(
            state.clips,
            clipId,
            "end",
            clampEndTrimDeltaToSource(clip, deltaMs, maxSourceDurationMs),
            {
              lockedTrackIds: rippleFrozenTrackIds(
                state,
                linkedTrackIds(state.clips, clipId, state.linkedSelection)
              ),
              lockedClipIds: lockedUserTargetIds(
                state.clips,
                state.tracks
              ),
              followLinks: state.linkedSelection,
              maxSourceDurationMs
            }
          )
        };
      } catch {
        return state;
      }
    }),

  rollClipEdge: (clipId, edge, deltaMs, sourceDurationMs) =>
    set((state) => {
      try {
        const clip = state.clips.find((c) => c.id === clipId);
        const neighbour = clip
          ? findRollNeighbour(state.clips, clip, edge)
          : undefined;
        if (!clip || !neighbour) return state;
        // Both sides of the cut (and their links) must be writable.
        const editable = editableUserTargets(
          state.clips,
          state.tracks,
          new Set([clip.id, neighbour.id]),
          {
            followLinks: state.linkedSelection,
            includeGroupDescendants: false
          }
        );
        if (!editable.has(clip.id) || !editable.has(neighbour.id)) {
          return state;
        }
        deltaMs = clampEndTrimDeltaToSource(
          edge === "end" ? clip : neighbour,
          deltaMs,
          sourceDurationMs
        );
        return {
          clips: rollEdit(state.clips, clipId, edge, deltaMs, {
            bpm: resolveTempo(state).bpm,
            gridOffsetMs: resolveTempo(state).offsetMs,
            followLinks: state.linkedSelection
          })
        };
      } catch {
        return state;
      }
    }),

  rippleDeleteSelected: (selectedIds) =>
    set((state) => {
      const editableIds = editableUserTargets(
        state.clips,
        state.tracks,
        selectedIds,
        { followLinks: true, includeGroupDescendants: true }
      );
      // Which clips left and the spans they covered come from the
      // pre-delete array; the shift runs over the survivors.
      const removed = state.clips.filter((c) => editableIds.has(c.id));
      if (removed.length === 0) return state;
      const survivors = removeClipsLinkAware(state.clips, editableIds);
      return {
        clips: rippleDelete([...removed, ...survivors], editableIds, {
          lockedTrackIds: rippleFrozenTrackIds(
            state,
            removed.map((c) => c.trackId)
          ),
          lockedClipIds: lockedUserTargetIds(state.clips, state.tracks)
        })
      };
    }),

  removeRange: (startMs, endMs, ripple) =>
    set((state) => {
      if (!(endMs > startMs)) return state;
      const targeted = targetedTrackIds(state);
      let cut = { clips: state.clips, mediaTracks: state.mediaTracks };
      for (const atMs of [startMs, endMs]) {
        const across = new Set(
          cut.clips
            .filter(
              (c) =>
                targeted.has(c.trackId) &&
                atMs > c.startMs &&
                atMs < c.startMs + c.durationMs
            )
            .map((c) => c.id)
        );
        cut = splitClipsLinkAware(
          cut.clips,
          cut.mediaTracks,
          atMs,
          [
            ...editableUserTargets(cut.clips, state.tracks, across, {
              followLinks: true,
              includeGroupDescendants: false
            })
          ],
          {
            bpm: resolveTempo(state).bpm,
            gridOffsetMs: resolveTempo(state).offsetMs
          }
        );
      }
      const inside = new Set(
        cut.clips
          .filter(
            (c) =>
              targeted.has(c.trackId) &&
              !isGroupClip(c) &&
              c.startMs >= startMs &&
              c.startMs + c.durationMs <= endMs
          )
          .map((c) => c.id)
      );
      const editable = editableUserTargets(
        cut.clips,
        state.tracks,
        inside,
        { followLinks: true, includeGroupDescendants: false }
      );
      const removeIds = new Set(
        [...editable].filter((id) => inside.has(id))
      );
      if (removeIds.size === 0 && !ripple) return state;
      let clips = removeClipsLinkAware(cut.clips, removeIds);
      if (ripple) {
        clips =
          planShift(clips, endMs, startMs - endMs, new Set(), {
            lockedTrackIds: rippleFrozenTrackIds(state, targeted),
            lockedClipIds: lockedUserTargetIds(clips, state.tracks)
          }) ?? clips;
      }
      return clips.length === state.clips.length &&
        clips.every((c, i) => c === state.clips[i])
        ? state
        : { clips, mediaTracks: cut.mediaTracks };
    }),

  closeGapAt: (trackId, timeMs) =>
    set((state) => {
      const next = closeGap(state.clips, trackId, timeMs, {
        lockedTrackIds: rippleFrozenTrackIds(state, [trackId]),
        lockedClipIds: lockedUserTargetIds(state.clips, state.tracks)
      });
      return next.length === state.clips.length &&
        next.every((c, i) => c === state.clips[i])
        ? state
        : { clips: next };
    }),

  resolveDrop: (movedIds, mode) => {
    const live = getMatchingLiveSession();
    if (live) {
      if (mode === "overlap") return;
      const state = get();
      const lockedClipIds = lockedUserTargetIds(
        state.clips,
        state.tracks
      );
      const moved = [...movedIds].filter((id) => !lockedClipIds.has(id));
      if (moved.length === 0) return;
      const untargetedTrackIds = [...state.untargetedTrackIds];
      const syncLockOffTrackIds = [...state.syncLockOffTrackIds];
      live.applyOp(
        {
          op: "resolveDropAction",
          selectedIds: moved,
          mode,
          linked: state.linkedSelection,
          ...(untargetedTrackIds.length > 0 && { untargetedTrackIds }),
          ...(syncLockOffTrackIds.length > 0 && { syncLockOffTrackIds })
        },
        { label: "Resolve drop" }
      );
      return;
    }
    set((state) => {
      if (mode === "overlap") return state;
      const lockedClipIds = lockedUserTargetIds(
        state.clips,
        state.tracks
      );
      // A locked clip in the selection did not move with the drag, so
      // it neither clears what is under it nor sets the insert point.
      const moved = new Set(
        [...movedIds].filter((id) => !lockedClipIds.has(id))
      );
      if (moved.size === 0) return state;
      return {
        clips: resolveDrop(state.clips, moved, mode, {
          bpm: resolveTempo(state).bpm,
          gridOffsetMs: resolveTempo(state).offsetMs,
          lockedTrackIds: rippleFrozenTrackIds(
            state,
            state.clips
              .filter((c) => moved.has(c.id))
              .map((c) => c.trackId)
          ),
          lockedClipIds
        })
      };
    });
  }
  };
}
