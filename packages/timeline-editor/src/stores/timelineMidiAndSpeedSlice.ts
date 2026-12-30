import {
  automationModeOf,
  isGroupClip,
  rateStretchClips,
  slideClips,
  retimeCaption,
  planShift,
  makeClip,
  makeMarker,
  createTimeOrderedUuid,
  createMidiNote,
  hasTimeRemap,
  validateControllerLanes,
  quantizeNotes,
  msToTicks,
  QUANTIZE_DIVISIONS,
  rescaleClipsForTempo,
  resolveTempo,
  scaleVelocity,
  sortNotes,
  sortChords,
  transposeNotes,
  sourceRate,
  paramCurvesForEffects,
  type TimelineClip
} from "@nodetool-ai/timeline";
import { assetToClip } from "../components/dnd/assetToClipAdapter.js";
import type { TimelineStoreState, TimelineSliceContext } from "./timelineStateTypes.js";
import {
  patchById,
  editMidiNotes,
  notifyControllerLimit,
  sameControllers,
  rippleFrozenTrackIds,
  editableUserTargets,
  lockedUserTargetIds,
  clipLockError
} from "./timelineStoreHelpers.js";

type SliceKeys =
  | "setTempo"
  | "applyDetectedBeats"
  | "setTrackInstrument"
  | "setTrackAutomation"
  | "setTrackAutomationMode"
  | "setTrackChords"
  | "setClipHarmony"
  | "addMidiClip"
  | "setClipNotes"
  | "setClipControllers"
  | "setMidiRegionParams"
  | "transposeClip"
  | "quantizeClip"
  | "scaleClipVelocity"
  | "addClip"
  | "addClips"
  | "addImportedClip"
  | "unlinkClip"
  | "linkClips"
  | "setClipSpeed"
  | "rateStretchClip"
  | "slideClip"
  | "groupClips"
  | "patchClip";

export function createTimelineMidiAndSpeedSlice(
  ctx: TimelineSliceContext
): Pick<TimelineStoreState, SliceKeys> {
  const { set, get, services, getMatchingLiveSession, notifyLiveFailure } = ctx;
  return {
  setTempo: (tempo) => {
    const live = getMatchingLiveSession();
    if (live) {
      const state = get();
      const previous = resolveTempo(state);
      if (
        state.tempo !== undefined &&
        previous.bpm === tempo.bpm &&
        previous.offsetMs === tempo.offsetMs &&
        previous.timeSignature.beatsPerBar ===
          tempo.timeSignature.beatsPerBar &&
        previous.timeSignature.beatUnit === tempo.timeSignature.beatUnit &&
        previous.key?.tonic === tempo.key?.tonic &&
        previous.key?.mode === tempo.key?.mode
      ) {
        return;
      }
      live.applyOp(
        { op: "setTempo", tempo, rescaleMidi: true },
        { label: "Set tempo" }
      );
      return;
    }
    set((state) => {
      const previous = resolveTempo(state);
      // A repeat of the stored tempo is a no-op. A document that stores
      // none is NOT: setting it to 120 changes nothing about playback but
      // does record the tempo the part was written at, which is what a
      // later change rescales from.
      if (
        state.tempo !== undefined &&
        previous.bpm === tempo.bpm &&
        previous.offsetMs === tempo.offsetMs &&
        previous.timeSignature.beatsPerBar ===
          tempo.timeSignature.beatsPerBar &&
        previous.timeSignature.beatUnit === tempo.timeSignature.beatUnit &&
        previous.key?.tonic === tempo.key?.tonic &&
        previous.key?.mode === tempo.key?.mode
      ) {
        return state;
      }
      return {
        tempo,
        clips: rescaleClipsForTempo(
          state.clips,
          state.tracks,
          previous,
          tempo
        )
      };
    });
  },

  applyDetectedBeats: (tempo, barTimesMs) =>
    set((state) => {
      const taken = new Set(
        state.markers.map((m) => Math.round(m.timeMs))
      );
      const added = barTimesMs
        .map((timeMs, index) => ({
          timeMs: Math.max(0, Math.round(timeMs)),
          label: `Bar ${index + 1}`
        }))
        .filter((bar) => !taken.has(bar.timeMs))
        .map((bar) => makeMarker(bar));
      return {
        tempo,
        clips: rescaleClipsForTempo(
          state.clips,
          state.tracks,
          resolveTempo(state),
          tempo
        ),
        markers: added.length
          ? [...state.markers, ...added]
          : state.markers
      };
    }),

  setTrackInstrument: (trackId, instrument) => {
    const live = getMatchingLiveSession();
    if (live) {
      if (get().tracks.find((t) => t.id === trackId)?.locked) {
        return;
      }
      live.applyOp(
        { op: "setTrackInstrument", trackId, instrument },
        { label: "Set track instrument" }
      );
      return;
    }
    set((state) => {
      if (state.tracks.find((t) => t.id === trackId)?.locked) {
        return state;
      }
      const tracks = patchById(state.tracks, trackId, { instrument });
      return tracks === state.tracks ? state : { tracks };
    });
  },

  setTrackAutomation: (trackId, automation) =>
    set((state) => {
      const track = state.tracks.find((t) => t.id === trackId);
      if (!track || track.locked) {
        return state;
      }
      return {
        tracks: patchById(state.tracks, trackId, {
          automation: automation.length > 0 ? automation : undefined
        })
      };
    }),

  setTrackAutomationMode: (trackId, mode) =>
    set((state) => {
      const track = state.tracks.find((t) => t.id === trackId);
      if (!track || track.locked || automationModeOf(track) === mode) {
        return state;
      }
      return {
        tracks: patchById(state.tracks, trackId, {
          automationMode: mode === "read" ? undefined : mode
        })
      };
    }),

  setTrackChords: (trackId, chords) =>
    set((state) => {
      const track = state.tracks.find((t) => t.id === trackId);
      if (!track || track.locked || track.type !== "chord") {
        return state;
      }
      return {
        tracks: patchById(state.tracks, trackId, {
          chords: sortChords(chords)
        })
      };
    }),

  setClipHarmony: (clipId, harmony) =>
    set((state) => {
      const clip = state.clips.find((c) => c.id === clipId);
      if (!clip || clip.locked || clip.mediaType !== "midi") {
        return state;
      }
      const next: TimelineClip = { ...clip, harmony };
      if (!harmony) {
        delete next.harmony;
      }
      return {
        clips: state.clips.map((c) => (c.id === clipId ? next : c))
      };
    }),

  addMidiClip: (opts) => {
    const clip = makeClip({
      id: createTimeOrderedUuid(),
      trackId: opts.trackId,
      name: opts.name ?? "MIDI",
      startMs: Math.max(0, opts.startMs),
      durationMs: Math.max(1, opts.durationMs),
      mediaType: "midi",
      // The notes ARE the clip's content — nothing generates it and
      // there is no asset to wait for — so it is imported+generated,
      // exactly as an authored text clip is, and no generation path
      // picks it up.
      sourceType: "imported",
      status: "generated",
      locked: false,
      versions: [],
      notes: sortNotes((opts.notes ?? []).map(createMidiNote))
    });
    set((state) => ({ clips: [...state.clips, clip] }));
    return clip.id;
  },

  setClipNotes: (clipId, notes) =>
    editMidiNotes(services, set, clipId, () => notes.map(createMidiNote)),

  setClipControllers: (clipId, lanes) =>
    set((state) => {
      const clip = state.clips.find((c) => c.id === clipId);
      if (
        !clip ||
        clip.mediaType !== "midi" ||
        clipLockError(state, clipId) !== null
      ) {
        return state;
      }
      if (sameControllers(clip.controllers ?? [], lanes)) {
        return state;
      }
      const problems = validateControllerLanes(lanes);
      if (problems.length > 0) {
        notifyControllerLimit(services, problems[0].message);
        return state;
      }
      return {
        clips: state.clips.map((c) => {
          if (c.id !== clipId) {
            return c;
          }
          const { controllers: _previous, ...rest } = c;
          void _previous;
          return lanes.length > 0
            ? { ...rest, controllers: lanes }
            : rest;
        })
      };
    }),

  setMidiRegionParams: (clipId, patch) =>
    set((state) => {
      const clip = state.clips.find((c) => c.id === clipId);
      if (
        !clip ||
        clip.mediaType !== "midi" ||
        clipLockError(state, clipId) !== null
      ) {
        return state;
      }
      // A value the document cannot store (NaN, Infinity, a grid that
      // is not a division) refuses the whole patch: a NaN written to
      // the clip serializes as null and fails every later save.
      const finite = (v: number | null | undefined): boolean =>
        v === undefined || v === null || Number.isFinite(v);
      if (
        !finite(patch.transpose) ||
        !finite(patch.velocityOffset) ||
        (patch.quantize != null &&
          (!Number.isFinite(patch.quantize.strength) ||
            !(QUANTIZE_DIVISIONS as readonly string[]).includes(
              patch.quantize.grid
            )))
      ) {
        return state;
      }
      const next = { ...clip };
      if (patch.transpose !== undefined) {
        const v = Math.max(-48, Math.min(48, Math.round(patch.transpose ?? 0)));
        if (v === 0) delete next.transpose;
        else next.transpose = v;
      }
      if (patch.velocityOffset !== undefined) {
        const v = Math.max(-127, Math.min(127, Math.round(patch.velocityOffset ?? 0)));
        if (v === 0) delete next.velocityOffset;
        else next.velocityOffset = v;
      }
      if (patch.quantize !== undefined) {
        if (patch.quantize === null) delete next.quantize;
        else {
          next.quantize = {
            grid: patch.quantize.grid,
            strength: Math.max(0, Math.min(100, patch.quantize.strength))
          };
        }
      }
      return {
        clips: state.clips.map((c) => (c.id === clipId ? next : c))
      };
    }),

  transposeClip: (clipId, semitones) =>
    editMidiNotes(services, set, clipId, (notes) =>
      transposeNotes(notes, Math.trunc(semitones))
    ),

  // The grid is anchored at `tempo.offsetMs` on the timeline, the same
  // phase the piano roll draws and snaps to.
  quantizeClip: (clipId, options) =>
    editMidiNotes(services, set, clipId, (notes, clip, state) => {
      const tempo = resolveTempo(state);
      const phaseTick = msToTicks(
        tempo.offsetMs - clip.startMs + (clip.inPointMs ?? 0),
        tempo.bpm
      );
      return quantizeNotes(notes, { phaseTick, ...options });
    }),

  scaleClipVelocity: (clipId, factor) =>
    editMidiNotes(services, set, clipId, (notes) => scaleVelocity(notes, factor)),

  addClip: (clip) => {
    const live = getMatchingLiveSession();
    if (live) {
      live.applyOp(
        {
          op: "addClip",
          clip: {
            ...(clip as unknown as Record<string, unknown>),
            trackId: clip.trackId,
            startMs: clip.startMs,
            durationMs: clip.durationMs
          }
        },
        { label: "Add clip" }
      );
      return;
    }
    set((state) => ({
      clips: [...state.clips, clip]
    }));
  },

  addClips: (clips) => {
    const live = getMatchingLiveSession();
    if (live) {
      if (clips.length > 0) {
        live.applyOp(
          {
            op: "addClips",
            clips: clips.map((clip) => ({
              ...(clip as unknown as Record<string, unknown>),
              trackId: clip.trackId,
              startMs: clip.startMs,
              durationMs: clip.durationMs
            }))
          },
          { label: "Add clips" }
        );
      }
      return;
    }
    set((state) =>
      clips.length === 0 ? state : { clips: [...state.clips, ...clips] }
    );
  },

  addImportedClip: (asset, trackId, startMs) => {
    const clip = assetToClip(asset, trackId, startMs);
    set((state) => ({ clips: [...state.clips, clip] }));
    return clip.id;
  },

  unlinkClip: (clipId) =>
    set((state) => {
      const linkId = state.clips.find((c) => c.id === clipId)?.linkId;
      if (
        !linkId ||
        state.clips.some(
          (c) => c.linkId === linkId && clipLockError(state, c.id)
        )
      ) {
        return state;
      }
      return {
        clips: state.clips.map((c) =>
          c.linkId === linkId ? { ...c, linkId: undefined } : c
        )
      };
    }),

  linkClips: (clipIds) =>
    set((state) => {
      const ids = new Set(
        state.clips
          .filter(
            (c) =>
              clipIds.has(c.id) &&
              !isGroupClip(c) &&
              !clipLockError(state, c.id)
          )
          .map((c) => c.id)
      );
      if (ids.size < 2) return state;
      const linkId = createTimeOrderedUuid();
      const relinked = state.clips.map((c) =>
        ids.has(c.id) ? { ...c, linkId } : c
      );
      const counts = new Map<string, number>();
      for (const c of relinked) {
        if (c.linkId !== undefined) {
          counts.set(c.linkId, (counts.get(c.linkId) ?? 0) + 1);
        }
      }
      return {
        clips: relinked.map((c) =>
          c.linkId !== undefined && counts.get(c.linkId) === 1
            ? { ...c, linkId: undefined }
            : c
        )
      };
    }),

  setClipSpeed: (clipId, speedMultiplier, options) =>
    set((state) => {
      const clip = state.clips.find((c) => c.id === clipId);
      if (
        !clip ||
        isGroupClip(clip) ||
        !Number.isFinite(speedMultiplier) ||
        speedMultiplier <= 0 ||
        !editableUserTargets(
          state.clips,
          state.tracks,
          new Set([clipId]),
          {
            followLinks: state.linkedSelection,
            includeGroupDescendants: false
          }
        ).has(clipId)
      ) {
        return state;
      }
      const members =
        state.linkedSelection && clip.linkId !== undefined
          ? state.clips.filter((c) => c.linkId === clip.linkId)
          : [clip];
      // A time remap names absolute source times over the clip's window,
      // so a speed change would retime it. Trim refuses the same clip.
      if (members.some((m) => hasTimeRemap(m))) return state;
      const memberIds = new Set(members.map((m) => m.id));
      let base: readonly TimelineClip[] = state.clips;
      if (options?.ripple) {
        const growthMs = Math.max(
          ...members.map(
            (m) =>
              (m.durationMs * sourceRate(m)) /
                sourceRate({ ...m, speedMultiplier }) -
              m.durationMs
          )
        );
        const shifted = planShift(
          state.clips,
          Math.max(...members.map((m) => m.startMs + m.durationMs)),
          growthMs,
          memberIds,
          {
            lockedTrackIds: rippleFrozenTrackIds(
              state,
              members.map((m) => m.trackId)
            ),
            lockedClipIds: lockedUserTargetIds(state.clips, state.tracks)
          }
        );
        if (!shifted) return state;
        base = shifted;
      }
      const planned = members.map((m) => {
        const newRate = sourceRate({ ...m, speedMultiplier });
        const targetMs = (m.durationMs * sourceRate(m)) / newRate;
        const nextStartMs = base.reduce(
          (min, c) =>
            c.trackId === m.trackId &&
            !memberIds.has(c.id) &&
            c.startMs > m.startMs
              ? Math.min(min, c.startMs)
              : min,
          Number.POSITIVE_INFINITY
        );
        const allowedMs = Math.max(m.durationMs, nextStartMs - m.startMs);
        return { m, newRate, targetMs, overflowMs: targetMs - allowedMs };
      });
      const overflowMs = Math.max(0, ...planned.map((p) => p.overflowMs));
      const next = new Map<string, TimelineClip>();
      for (const { m, newRate, targetMs } of planned) {
        const durationMs = Math.max(1, targetMs - overflowMs);
        const retimed: TimelineClip = {
          ...m,
          speedMultiplier,
          durationMs
        };
        // The loop window keeps its source length, so it scales too.
        if (m.loopLengthMs !== undefined) {
          retimed.loopLengthMs =
            (m.loopLengthMs * sourceRate(m)) / newRate;
        }
        if (overflowMs > 0 && m.outPointMs !== undefined) {
          retimed.outPointMs = (m.inPointMs ?? 0) + durationMs * newRate;
        }
        // Words are timed on the clip's clock, which the new speed
        // stretches by the same factor as the clip.
        if (m.caption) {
          retimed.caption = retimeCaption(
            m.caption,
            0,
            sourceRate(m) / newRate
          );
        }
        next.set(m.id, retimed);
      }
      return { clips: base.map((c) => next.get(c.id) ?? c) };
    }),

  rateStretchClip: (clipId, edge, durationMs) =>
    set((state) => {
      const clip = state.clips.find((c) => c.id === clipId);
      if (
        !clip ||
        !editableUserTargets(
          state.clips,
          state.tracks,
          new Set([clipId]),
          {
            followLinks: state.linkedSelection,
            includeGroupDescendants: false
          }
        ).has(clipId)
      ) {
        return state;
      }
      const memberIds = new Set(
        state.linkedSelection && clip.linkId !== undefined
          ? state.clips
              .filter((c) => c.linkId === clip.linkId)
              .map((c) => c.id)
          : [clip.id]
      );
      const clips = rateStretchClips(
        state.clips,
        memberIds,
        clipId,
        edge,
        durationMs
      );
      return clips.every((c, i) => c === state.clips[i])
        ? state
        : { clips };
    }),

  slideClip: (clipId, deltaMs, sourceDurationMsFor) =>
    set((state) => {
      const clip = state.clips.find((c) => c.id === clipId);
      if (!clip) return state;
      const memberIds = new Set(
        state.linkedSelection && clip.linkId !== undefined
          ? state.clips
              .filter((c) => c.linkId === clip.linkId)
              .map((c) => c.id)
          : [clip.id]
      );
      let clips: readonly TimelineClip[];
      try {
        clips = slideClips(
          state.clips,
          memberIds,
          deltaMs,
          sourceDurationMsFor
        );
      } catch {
        return state;
      }
      if (clips === state.clips) return state;
      // The members and every neighbour the slide trims must be
      // writable.
      const touched = new Set(
        clips.filter((c, i) => c !== state.clips[i]).map((c) => c.id)
      );
      const editable = editableUserTargets(
        state.clips,
        state.tracks,
        touched,
        { followLinks: false, includeGroupDescendants: false }
      );
      return [...touched].every((id) => editable.has(id))
        ? { clips: [...clips] }
        : state;
    }),

  groupClips: (clipIds) => {
    const state = get();
    const editable = editableUserTargets(
      state.clips,
      state.tracks,
      new Set(clipIds),
      {
        followLinks: state.linkedSelection,
        includeGroupDescendants: true
      }
    );
    const members = state.clips.filter((c) => editable.has(c.id));
    if (members.length < 2) return null;
    const startMs = Math.min(...members.map((m) => m.startMs));
    const endMs = Math.max(
      ...members.map((m) => m.startMs + m.durationMs)
    );
    const trackIndexOf = (trackId: string) => {
      const index = state.tracks.findIndex((t) => t.id === trackId);
      return index < 0 ? Number.MAX_SAFE_INTEGER : index;
    };
    // The group sits on the topmost member's track so its bracket
    // renders above what it holds; children keep their tracks (I9).
    const topTrackId = members.reduce((top, m) =>
      trackIndexOf(m.trackId) < trackIndexOf(top.trackId) ? m : top
    ).trackId;
    const group = makeClip({
      trackId: topTrackId,
      name: "Group",
      mediaType: "group",
      sourceType: "imported",
      status: "generated",
      startMs,
      durationMs: Math.max(1, endMs - startMs)
    });
    set({
      clips: [
        ...state.clips.map((c) =>
          editable.has(c.id) ? { ...c, parentId: group.id } : c
        ),
        group
      ]
    });
    return group.id;
  },

  patchClip: (clipId, patch) => {
    const live = getMatchingLiveSession();
    if (live) {
      const keys = Object.keys(patch);
      if (keys.length === 0) return;
      // Translate explicit `undefined` removals to `null` because JSON
      // serialization strips `undefined` keys, while the timeline core
      // erases fields whose patch value is `null`.
      const wirePatch: Record<string, unknown> = {};
      for (const key of keys) {
        const value = (patch as Record<string, unknown>)[key];
        wirePatch[key] = value === undefined ? null : value;
      }
      const groupId =
        keys.length === 1 ? `clip:${clipId}:${keys[0]}` : undefined;
      const res = live.applyOp(
        {
          op: "patchClip",
          clipId,
          patch: wirePatch
        },
        {
          label: "Edit clip",
          ...(groupId !== undefined && { groupId })
        }
      );
      if (res !== null && !res.ok) {
        notifyLiveFailure(
          res.message || "Could not update clip.",
          "timeline-patch-failed"
        );
      }
      return;
    }
    set((state) => {
      const clip = state.clips.find((c) => c.id === clipId);
      // Clip gone → nothing to patch. Return the SAME state so no
      // subscriber re-renders and no undo entry is pushed.
      if (!clip) {
        return state;
      }
      // Shallow-equal patch → the result would be value-identical, so
      // skip the array allocation entirely.
      const keys = Object.keys(patch) as Array<keyof TimelineClip>;
      const unchanged = keys.every((k) => Object.is(clip[k], patch[k]));
      if (unchanged) {
        return state;
      }
      return {
        clips: state.clips.map((c) => {
          if (c.id !== clipId) return c;
          const next = { ...c, ...patch };
          // An effect's keys go when the effect goes.
          if ("effects" in patch && next.paramCurves) {
            const curves = paramCurvesForEffects(
              next.paramCurves,
              next.effects
            );
            if (curves) next.paramCurves = curves;
            else delete next.paramCurves;
          }
          return next;
        })
      };
    });
  }
  };
}
