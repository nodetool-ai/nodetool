import { DEFAULT_TIMELINE_INSTRUMENT } from "./instrumentPresets.js";
import {
  makeTrack,
  makeTrackEffect,
  createTimeOrderedUuid,
  DEFAULT_TEMPO,
  type TimelineTrack,
  type TrackEffect
} from "@nodetool-ai/timeline";
import { cloneClipsToTrack } from "./clipboardOps.js";
import type { TimelineOperation } from "@nodetool-ai/protocol";
import type { TimelineStoreState, TimelineSliceContext } from "./timelineStateTypes.js";
import {
  clampMixerDb,
  insertTrackAt,
  patchById,
  editableUserTargets
} from "./timelineStoreHelpers.js";
import { removeClipsLinkAware } from "./timelineLinkHelpers.js";

type SliceKeys =
  | "addTrack"
  | "addTrackFolder"
  | "createTrackFolderForTrack"
  | "renameTrackFolder"
  | "removeTrackFolder"
  | "setTrackFolder"
  | "insertTrack"
  | "duplicateTrack"
  | "getOrCreateAudioTrack"
  | "removeTrack"
  | "reorderTracks"
  | "setTrackHeight"
  | "setTrackVisible"
  | "setTrackLocked"
  | "setTrackMuted"
  | "setTrackSolo"
  | "setTrackName"
  | "addTrackEffect"
  | "updateTrackEffect"
  | "removeTrackEffect"
  | "moveTrackEffect"
  | "setTrackVolume"
  | "setTrackPan"
  | "setMasterVolume"
  | "setMasterPan"
  | "addMasterEffect"
  | "updateMasterEffect"
  | "removeMasterEffect"
  | "moveMasterEffect";

export function createTimelineTrackAndMixerSlice(
  ctx: TimelineSliceContext
): Pick<TimelineStoreState, SliceKeys> {
  const { set, get, getMatchingLiveSession } = ctx;
  return {
  addTrack: (type, name) => {
    get().insertTrack(type, get().tracks.length, name);
  },

  addTrackFolder: (name) => {
    const id = createTimeOrderedUuid();
    set((state) => ({
      trackFolders: [
        ...state.trackFolders,
        {
          id,
          name: name?.trim() || `Folder ${state.trackFolders.length + 1}`
        }
      ]
    }));
    return id;
  },

  createTrackFolderForTrack: (trackId) => {
    if (!get().tracks.some((track) => track.id === trackId)) {
      return null;
    }
    const id = createTimeOrderedUuid();
    set((state) => ({
      trackFolders: [
        ...state.trackFolders,
        { id, name: `Folder ${state.trackFolders.length + 1}` }
      ],
      tracks: patchById(state.tracks, trackId, { folderId: id })
    }));
    return id;
  },

  renameTrackFolder: (folderId, name) =>
    set((state) => {
      const trimmed = name.trim();
      if (!trimmed) {
        return state;
      }
      const trackFolders = patchById(state.trackFolders, folderId, {
        name: trimmed
      });
      return trackFolders === state.trackFolders
        ? state
        : { trackFolders };
    }),

  removeTrackFolder: (folderId) =>
    set((state) => {
      if (!state.trackFolders.some((folder) => folder.id === folderId)) {
        return state;
      }
      return {
        trackFolders: state.trackFolders.filter(
          (folder) => folder.id !== folderId
        ),
        tracks: state.tracks.map((track) =>
          track.folderId === folderId
            ? { ...track, folderId: undefined }
            : track
        )
      };
    }),

  setTrackFolder: (trackId, folderId) =>
    set((state) => {
      if (
        folderId &&
        !state.trackFolders.some((folder) => folder.id === folderId)
      ) {
        return state;
      }
      const tracks = patchById(state.tracks, trackId, {
        folderId: folderId ?? undefined
      });
      return tracks === state.tracks ? state : { tracks };
    }),

  insertTrack: (type, atIndex, name) => {
    const live = getMatchingLiveSession();
    if (live) {
      const state = get();
      const trackId = createTimeOrderedUuid();
      const clampedIndex = Math.max(
        0,
        Math.min(atIndex, state.tracks.length)
      );
      const trackName = name ?? `${type} ${state.tracks.length + 1}`;
      const ops: TimelineOperation[] = [
        {
          op: "createTrack",
          type,
          name: trackName,
          atIndex: clampedIndex,
          trackId
        }
      ];
      if (type === "midi") {
        // Match offline defaults atomically so MIDI clips have a voice
        // and the first MIDI track establishes the initial tempo.
        ops.push({
          op: "setTrackInstrument",
          trackId,
          instrument: DEFAULT_TIMELINE_INSTRUMENT
        });
        if (state.tempo === undefined) {
          ops.push({
            op: "setTempo",
            tempo: DEFAULT_TEMPO,
            rescaleMidi: false
          });
        }
      }
      if (ops.length === 1) {
        live.applyOp(ops[0], { label: "Add track" });
      } else {
        live.applyBatch(ops, { label: "Add MIDI track" });
      }
      return trackId;
    }
    const track = makeTrack({
      type,
      name: name ?? `${type} ${get().tracks.length + 1}`
    });
    // A midi track is nothing without a voice: a clip on an
    // instrument-less track would render silence. `makeTrack` in
    // `@nodetool-ai/timeline` does not fill it in, so the store does.
    if (type === "midi") {
      track.instrument = DEFAULT_TIMELINE_INSTRUMENT;
    }
    set((state) => {
      const next: Partial<TimelineStoreState> = {
        tracks: insertTrackAt(state.tracks, track, atIndex)
      };
      // The first midi track fixes the tempo the part is written at.
      if (type === "midi" && state.tempo === undefined) {
        next.tempo = DEFAULT_TEMPO;
      }
      return next;
    });
    return track.id;
  },

  duplicateTrack: (trackId) => {
    const state = get();
    const sourceIndex = state.tracks.findIndex((t) => t.id === trackId);
    if (sourceIndex === -1) {
      return null;
    }
    const source = state.tracks[sourceIndex];
    const copy = makeTrack({
      ...structuredClone(source),
      id: createTimeOrderedUuid(),
      name: `${source.name} copy`,
      effects: source.effects?.map((e) => ({
        ...structuredClone(e),
        id: createTimeOrderedUuid()
      }))
    });
    const copiedClips = cloneClipsToTrack(
      state.clips.filter((c) => c.trackId === trackId),
      copy.id
    );
    set((s) => ({
      tracks: insertTrackAt(s.tracks, copy, sourceIndex + 1),
      clips: [...s.clips, ...copiedClips]
    }));
    return copy.id;
  },

  getOrCreateAudioTrack: (range) => {
    const audioTracks = get().tracks.filter((t) => t.type === "audio");

    // With a range, reuse an audio track only when it has room across the
    // whole span; otherwise (all spans occupied, or no audio track yet)
    // fall through and create a fresh one. Without a range, reuse the
    // first audio track if any exists.
    const reusable = range
      ? audioTracks.find((track) => {
          const endMs = range.startMs + range.durationMs;
          return !get().clips.some(
            (c) =>
              c.trackId === track.id &&
              c.startMs < endMs &&
              c.startMs + c.durationMs > range.startMs
          );
        })
      : audioTracks[0];

    if (reusable) {
      return reusable.id;
    }

    const live = getMatchingLiveSession();
    if (live) {
      const trackId = createTimeOrderedUuid();
      live.applyOp(
        {
          op: "createTrack",
          type: "audio",
          name: "Audio",
          atIndex: get().tracks.length,
          trackId
        },
        { label: "Add audio track" }
      );
      return trackId;
    }
    const track = makeTrack({
      type: "audio",
      name: "Audio",
      index: get().tracks.length
    });
    set((state) => ({ tracks: [...state.tracks, track] }));
    return track.id;
  },

  removeTrack: (trackId) => {
    const live = getMatchingLiveSession();
    if (live) {
      const res = live.applyOp(
        { op: "removeTrack", trackId },
        { label: "Remove track" }
      );
      return res === null ? true : res.ok;
    }
    const state = get();
    const track = state.tracks.find((t) => t.id === trackId);
    if (!track || track.locked) return false;
    const removed = new Set(
      state.clips.filter((c) => c.trackId === trackId).map((c) => c.id)
    );
    const editable = editableUserTargets(
      state.clips,
      state.tracks,
      removed,
      { followLinks: true, includeGroupDescendants: true }
    );
    if (editable.size !== removed.size) return false;

    // Subject tracks belong to a clip; they go with it, and a clip bound
    // to one of them is released (the rule delete_track applies).
    const droppedMediaTracks = new Set(
      state.mediaTracks
        .filter((t) => removed.has(t.clipId))
        .map((t) => t.id)
    );
    const clips = removeClipsLinkAware(state.clips, removed).map((c) => {
      if (
        c.trackBinding === undefined ||
        !droppedMediaTracks.has(c.trackBinding.trackId)
      ) {
        return c;
      }
      const { trackBinding: _dropped, ...rest } = c;
      return rest;
    });
    set({
      tracks: state.tracks
        .filter((t) => t.id !== trackId)
        .map((t, index) => (t.index === index ? t : { ...t, index })),
      clips,
      mediaTracks:
        droppedMediaTracks.size === 0
          ? state.mediaTracks
          : state.mediaTracks.filter((t) => !droppedMediaTracks.has(t.id))
    });
    return true;
  },

  reorderTracks: (orderedIds) => {
    const live = getMatchingLiveSession();
    if (live) {
      if (orderedIds.length > 0) {
        live.applyOp(
          { op: "reorderTracks", orderedIds },
          { label: "Reorder tracks" }
        );
      }
      return;
    }
    set((state) => {
      const byId = new Map(state.tracks.map((t) => [t.id, t]));
      const orderedIdSet = new Set(orderedIds);
      // Unknown ids are skipped before numbering, so indexes stay dense.
      const reordered = orderedIds
        .map((id) => byId.get(id))
        .filter((t): t is TimelineTrack => t !== undefined)
        .map((t, index) => ({ ...t, index }));
      // Tracks missing from `orderedIds` (e.g. a caller passed a stale
      // subset) are appended in their original relative order rather
      // than dropped, so their clips are never orphaned.
      let nextIndex = reordered.length;
      for (const t of state.tracks) {
        if (!orderedIdSet.has(t.id)) {
          reordered.push({ ...t, index: nextIndex });
          nextIndex += 1;
        }
      }
      return { tracks: reordered };
    });
  },

  setTrackHeight: (trackId, heightPx) => {
    const live = getMatchingLiveSession();
    if (live) {
      live.applyOp(
        { op: "setTrack", trackId, property: "heightPx", value: heightPx },
        { label: "Resize track", groupId: `track:${trackId}:heightPx` }
      );
      return;
    }
    set((state) => {
      const tracks = patchById(state.tracks, trackId, { heightPx });
      return tracks === state.tracks ? state : { tracks };
    });
  },

  setTrackVisible: (trackId, visible) => {
    const live = getMatchingLiveSession();
    if (live) {
      live.applyOp(
        { op: "setTrack", trackId, property: "visible", value: visible },
        { label: "Toggle track visibility" }
      );
      return;
    }
    set((state) => {
      const tracks = patchById(state.tracks, trackId, { visible });
      return tracks === state.tracks ? state : { tracks };
    });
  },

  setTrackLocked: (trackId, locked) => {
    const live = getMatchingLiveSession();
    if (live) {
      live.applyOp(
        { op: "setTrack", trackId, property: "locked", value: locked },
        { label: "Toggle track lock" }
      );
      return;
    }
    set((state) => {
      const tracks = patchById(state.tracks, trackId, { locked });
      return tracks === state.tracks ? state : { tracks };
    });
  },

  setTrackMuted: (trackId, muted) => {
    const live = getMatchingLiveSession();
    if (live) {
      live.applyOp(
        { op: "setTrack", trackId, property: "muted", value: muted },
        { label: "Toggle track mute" }
      );
      return;
    }
    set((state) => {
      const tracks = patchById(state.tracks, trackId, { muted });
      return tracks === state.tracks ? state : { tracks };
    });
  },

  setTrackSolo: (trackId, solo) => {
    const live = getMatchingLiveSession();
    if (live) {
      live.applyOp(
        { op: "setTrack", trackId, property: "solo", value: solo },
        { label: "Toggle track solo" }
      );
      return;
    }
    set((state) => {
      const tracks = patchById(state.tracks, trackId, { solo });
      return tracks === state.tracks ? state : { tracks };
    });
  },

  setTrackName: (trackId, name) => {
    const live = getMatchingLiveSession();
    if (live) {
      live.applyOp(
        { op: "setTrack", trackId, property: "name", value: name },
        { label: "Rename track", groupId: `track:${trackId}:name` }
      );
      return;
    }
    set((state) => {
      const tracks = patchById(state.tracks, trackId, { name });
      return tracks === state.tracks ? state : { tracks };
    });
  },

  // ── Track DSP effects ─────────────────────────────────────────────

  addTrackEffect: (trackId, effect) => {
    const live = getMatchingLiveSession();
    if (live) {
      const track = get().tracks.find((t) => t.id === trackId);
      if (!track) return;
      const nextEffect =
        typeof effect === "string" ? makeTrackEffect(effect) : effect;
      const effects = [...(track.effects ?? []), nextEffect];
      live.applyOp(
        { op: "setTrackEffects", trackId, effects },
        { label: "Add track effect" }
      );
      return;
    }
    set((state) => ({
      tracks: state.tracks.map((t) => {
        if (t.id !== trackId) return t;
        const effects = [
          ...(t.effects ?? []),
          typeof effect === "string" ? makeTrackEffect(effect) : effect
        ];
        return { ...t, effects };
      })
    }));
  },

  updateTrackEffect: (trackId, effectId, patch) => {
    const live = getMatchingLiveSession();
    if (live) {
      const track = get().tracks.find((t) => t.id === trackId);
      const effect = track?.effects?.find((e) => e.id === effectId);
      if (!track || !effect) return;
      const current = new Map<string, unknown>(Object.entries(effect));
      const unchanged = Object.entries(patch).every(([key, value]) =>
        Object.is(current.get(key), value)
      );
      if (unchanged) return;
      const effects = (track.effects ?? []).map((e) =>
        e.id === effectId ? ({ ...e, ...patch } as TrackEffect) : e
      );
      live.applyOp(
        { op: "setTrackEffects", trackId, effects },
        {
          label: "Update track effect",
          groupId: `track:${trackId}:effect:${effectId}`
        }
      );
      return;
    }
    set((state) => {
      const track = state.tracks.find((t) => t.id === trackId);
      const effect = track?.effects?.find((e) => e.id === effectId);
      if (!effect) {
        return state;
      }
      const current = new Map<string, unknown>(Object.entries(effect));
      const unchanged = Object.entries(patch).every(([key, value]) =>
        Object.is(current.get(key), value)
      );
      if (unchanged) {
        return state;
      }
      return {
        tracks: state.tracks.map((t) => {
          if (t.id !== trackId) return t;
          const effects = (t.effects ?? []).map((e) =>
            e.id === effectId ? ({ ...e, ...patch } as TrackEffect) : e
          );
          return { ...t, effects };
        })
      };
    });
  },

  removeTrackEffect: (trackId, effectId) => {
    const live = getMatchingLiveSession();
    if (live) {
      const track = get().tracks.find((t) => t.id === trackId);
      if (!track?.effects?.some((e) => e.id === effectId)) return;
      const effects = track.effects.filter((e) => e.id !== effectId);
      live.applyOp(
        { op: "setTrackEffects", trackId, effects },
        { label: "Remove track effect" }
      );
      return;
    }
    set((state) => ({
      tracks: state.tracks.map((t) => {
        if (t.id !== trackId) return t;
        const effects = (t.effects ?? []).filter(
          (e) => e.id !== effectId
        );
        return { ...t, effects };
      })
    }));
  },

  moveTrackEffect: (trackId, oldIndex, newIndex) => {
    const live = getMatchingLiveSession();
    if (live) {
      const track = get().tracks.find((t) => t.id === trackId);
      const effects = [...(track?.effects ?? [])];
      if (
        !track ||
        oldIndex < 0 ||
        oldIndex >= effects.length ||
        newIndex < 0 ||
        newIndex >= effects.length ||
        oldIndex === newIndex
      ) {
        return;
      }
      const [moved] = effects.splice(oldIndex, 1);
      effects.splice(newIndex, 0, moved);
      live.applyOp(
        { op: "setTrackEffects", trackId, effects },
        { label: "Reorder track effects" }
      );
      return;
    }
    set((state) => ({
      tracks: state.tracks.map((t) => {
        if (t.id !== trackId) return t;
        const effects = [...(t.effects ?? [])];
        if (
          oldIndex < 0 ||
          oldIndex >= effects.length ||
          newIndex < 0 ||
          newIndex >= effects.length ||
          oldIndex === newIndex
        ) {
          return t;
        }
        const [moved] = effects.splice(oldIndex, 1);
        effects.splice(newIndex, 0, moved);
        return { ...t, effects };
      })
    }));
  },

  // ── Mixer ───────────────────────────────────────────────────────────

  setTrackVolume: (trackId, db) => {
    const live = getMatchingLiveSession();
    if (live) {
      const track = get().tracks.find((t) => t.id === trackId);
      if (!track) return;
      const volumeDb = clampMixerDb(db);
      if (track.volumeDb === volumeDb) return;
      live.applyOp(
        { op: "setTrackMixer", trackId, volumeDb },
        { label: "Adjust track volume", groupId: `track:${trackId}:volumeDb` }
      );
      return;
    }
    set((state) => {
      const tracks = patchById(state.tracks, trackId, {
        volumeDb: clampMixerDb(db)
      });
      return tracks === state.tracks ? state : { tracks };
    });
  },

  setTrackPan: (trackId, pan) => {
    const live = getMatchingLiveSession();
    if (live) {
      const track = get().tracks.find((t) => t.id === trackId);
      if (!track) return;
      const clamped = Number.isFinite(pan)
        ? Math.min(1, Math.max(-1, pan))
        : 0;
      if (track.pan === clamped) return;
      live.applyOp(
        { op: "setTrackMixer", trackId, pan: clamped },
        { label: "Adjust track pan", groupId: `track:${trackId}:pan` }
      );
      return;
    }
    set((state) => {
      const tracks = patchById(state.tracks, trackId, {
        pan: Number.isFinite(pan) ? Math.min(1, Math.max(-1, pan)) : 0
      });
      return tracks === state.tracks ? state : { tracks };
    });
  },

  setMasterVolume: (db) => {
    const live = getMatchingLiveSession();
    if (live) {
      const volumeDb = clampMixerDb(db);
      const state = get();
      if (state.master?.volumeDb === volumeDb) return;
      live.applyOp(
        {
          op: "setMasterChannel",
          master: { ...(state.master ?? {}), volumeDb }
        },
        { label: "Adjust master volume", groupId: "master:volumeDb" }
      );
      return;
    }
    set((state) => {
      const volumeDb = clampMixerDb(db);
      if (state.master?.volumeDb === volumeDb) return state;
      return { master: { ...(state.master ?? {}), volumeDb } };
    });
  },

  setMasterPan: (pan) => {
    const live = getMatchingLiveSession();
    if (live) {
      const clamped = Number.isFinite(pan)
        ? Math.min(1, Math.max(-1, pan))
        : 0;
      const state = get();
      if (state.master !== undefined && (state.master.pan ?? 0) === clamped) {
        return;
      }
      live.applyOp(
        {
          op: "setMasterChannel",
          master: {
            ...(state.master ?? {}),
            volumeDb: state.master?.volumeDb ?? 0,
            pan: clamped
          }
        },
        { label: "Adjust master pan", groupId: "master:pan" }
      );
      return;
    }
    set((state) => {
      const clamped = Number.isFinite(pan) ? Math.min(1, Math.max(-1, pan)) : 0;
      if (state.master !== undefined && (state.master.pan ?? 0) === clamped) {
        return state;
      }
      return {
        master: {
          ...(state.master ?? {}),
          volumeDb: state.master?.volumeDb ?? 0,
          pan: clamped
        }
      };
    });
  },

  addMasterEffect: (effect) => {
    const live = getMatchingLiveSession();
    if (live) {
      const state = get();
      const nextEffect =
        typeof effect === "string" ? makeTrackEffect(effect) : effect;
      live.applyOp(
        {
          op: "setMasterChannel",
          master: {
            ...(state.master ?? {}),
            volumeDb: state.master?.volumeDb ?? 0,
            effects: [...(state.master?.effects ?? []), nextEffect]
          }
        },
        { label: "Add master effect" }
      );
      return;
    }
    set((state) => ({
      master: {
        ...(state.master ?? {}),
        volumeDb: state.master?.volumeDb ?? 0,
        effects: [
          ...(state.master?.effects ?? []),
          typeof effect === "string" ? makeTrackEffect(effect) : effect
        ]
      }
    }));
  },

  updateMasterEffect: (effectId, patch) => {
    const live = getMatchingLiveSession();
    if (live) {
      const master = get().master;
      const effect = master?.effects?.find((e) => e.id === effectId);
      if (!master || !effect) return;
      const current = new Map<string, unknown>(Object.entries(effect));
      const unchanged = Object.entries(patch).every(([key, value]) =>
        Object.is(current.get(key), value)
      );
      if (unchanged) return;
      live.applyOp(
        {
          op: "setMasterChannel",
          master: {
            ...master,
            effects: (master.effects ?? []).map((e) =>
              e.id === effectId ? ({ ...e, ...patch } as TrackEffect) : e
            )
          }
        },
        {
          label: "Update master effect",
          groupId: `master:effect:${effectId}`
        }
      );
      return;
    }
    set((state) => {
      const master = state.master;
      const effect = master?.effects?.find((e) => e.id === effectId);
      if (!master || !effect) return state;
      const current = new Map<string, unknown>(Object.entries(effect));
      const unchanged = Object.entries(patch).every(([key, value]) =>
        Object.is(current.get(key), value)
      );
      if (unchanged) return state;
      return {
        master: {
          ...master,
          effects: (master.effects ?? []).map((e) =>
            e.id === effectId ? ({ ...e, ...patch } as TrackEffect) : e
          )
        }
      };
    });
  },

  removeMasterEffect: (effectId) => {
    const live = getMatchingLiveSession();
    if (live) {
      const master = get().master;
      if (!master?.effects?.some((e) => e.id === effectId)) return;
      live.applyOp(
        {
          op: "setMasterChannel",
          master: {
            ...master,
            effects: master.effects.filter((e) => e.id !== effectId)
          }
        },
        { label: "Remove master effect" }
      );
      return;
    }
    set((state) => {
      const master = state.master;
      if (!master?.effects?.some((e) => e.id === effectId)) return state;
      return {
        master: {
          ...master,
          effects: master.effects.filter((e) => e.id !== effectId)
        }
      };
    });
  },

  moveMasterEffect: (oldIndex, newIndex) => {
    const live = getMatchingLiveSession();
    if (live) {
      const master = get().master;
      const effects = [...(master?.effects ?? [])];
      if (
        !master ||
        oldIndex < 0 ||
        oldIndex >= effects.length ||
        newIndex < 0 ||
        newIndex >= effects.length ||
        oldIndex === newIndex
      ) {
        return;
      }
      const [moved] = effects.splice(oldIndex, 1);
      effects.splice(newIndex, 0, moved);
      live.applyOp(
        { op: "setMasterChannel", master: { ...master, effects } },
        { label: "Reorder master effects" }
      );
      return;
    }
    set((state) => {
      const master = state.master;
      const effects = [...(master?.effects ?? [])];
      if (
        !master ||
        oldIndex < 0 ||
        oldIndex >= effects.length ||
        newIndex < 0 ||
        newIndex >= effects.length ||
        oldIndex === newIndex
      ) {
        return state;
      }
      const [moved] = effects.splice(oldIndex, 1);
      effects.splice(newIndex, 0, moved);
      return { master: { ...master, effects } };
    });
  }
  };
}
