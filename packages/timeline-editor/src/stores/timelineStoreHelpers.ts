import {
  activeLoopMs,
  clipFitsTrack,
  isGroupClip,
  isHoldRemap,
  MIDI_MAX_NOTES_PER_CLIP,
  validateNotes,
  DEFAULT_TEMPO,
  sortNotes,
  sourceRate,
  type TransitionGrowthOptions,
  type TimelineTrack,
  type TimelineClip,
  type MidiControllerLane,
  type MidiNote,
  type TimelineTempo
} from "@nodetool-ai/timeline";
import type { TimelineServices } from "../services.js";
import type { TimelineStoreState, PartializedState } from "./timelineStateTypes.js";

/**
 * The tempo a document with midi tracks and no stored tempo plays at. Stored
 * explicitly rather than left implicit: the PATCH merge keeps the server's
 * tempo when the payload carries none, so an undo that restored `undefined`
 * after the first tempo change would leave the row at the new BPM while the
 * clips went back to their old positions.
 */
/** Fader range the document schema accepts. */
export const MIXER_MIN_DB = -120;
export const MIXER_MAX_DB = 24;

/**
 * A clip may change track only to an unlocked track of a kind that holds its
 * media (`clipFitsTrack`), as the native editor and `ops/apply` require.
 */
export function canMoveClipToTrack(
  tracks: readonly TimelineTrack[],
  clip: TimelineClip,
  toTrackId: string | undefined
): boolean {
  if (toTrackId === undefined || toTrackId === clip.trackId) {
    return true;
  }
  const track = tracks.find((t) => t.id === toTrackId);
  return (
    track !== undefined &&
    !track.locked &&
    clipFitsTrack(clip.mediaType, track.type)
  );
}

export function clampMixerDb(db: number): number {
  if (Number.isNaN(db)) return 0;
  return Math.min(MIXER_MAX_DB, Math.max(MIXER_MIN_DB, db));
}

export function impliedTempo(
  tracks: readonly TimelineTrack[]
): TimelineTempo | undefined {
  return tracks.some((t) => t.type === "midi") ? DEFAULT_TEMPO : undefined;
}


// ── Temporal equality (dedupe no-op sets) ───────────────────────────────────

/** Structural equality with O(1) reference fast path for plain document values. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (
    typeof a !== "object" ||
    typeof b !== "object" ||
    a === null ||
    b === null
  ) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((item, i) => deepEqual(item, b[i]));
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysA = Object.keys(recA).filter((k) => recA[k] !== undefined);
  const keysB = Object.keys(recB).filter((k) => recB[k] !== undefined);
  return (
    keysA.length === keysB.length &&
    keysA.every((k) => deepEqual(recA[k], recB[k]))
  );
}

/**
 * temporal `equality`: returns true when two partialized snapshots are
 * equivalent, so no-op sets (guard-returns, `{}` patches, value-identical
 * remaps, and cloned agent-op no-ops) don't push duplicate undo entries.
 */
export function partializedEqual(
  pastState: PartializedState,
  currentState: PartializedState
): boolean {
  // Fast path: when every array slice is the same reference (the common case
  // for a scalar-only change or a guard-returned no-op), skip the O(n)
  // element-wise comparisons entirely and only check the scalars.
  if (
    pastState.tracks === currentState.tracks &&
    pastState.trackFolders === currentState.trackFolders &&
    pastState.clips === currentState.clips &&
    pastState.storyboardMaterializations ===
      currentState.storyboardMaterializations &&
    pastState.markers === currentState.markers &&
    pastState.mediaTracks === currentState.mediaTracks &&
    pastState.transcript === currentState.transcript
  ) {
    return (
      pastState.durationMs === currentState.durationMs &&
      pastState.scriptEnabled === currentState.scriptEnabled &&
      deepEqual(pastState.tempo, currentState.tempo) &&
      deepEqual(pastState.music, currentState.music) &&
      deepEqual(pastState.master, currentState.master) &&
      deepEqual(pastState.camera2d, currentState.camera2d) &&
      deepEqual(pastState.setup, currentState.setup)
    );
  }
  // `&&` short-circuits, so a diverging earlier slice avoids scanning later
  // ones; `deepEqual` itself returns immediately on reference equality.
  return (
    pastState.durationMs === currentState.durationMs &&
    deepEqual(pastState.tracks, currentState.tracks) &&
    deepEqual(pastState.trackFolders, currentState.trackFolders) &&
    deepEqual(pastState.clips, currentState.clips) &&
    deepEqual(
      pastState.storyboardMaterializations,
      currentState.storyboardMaterializations
    ) &&
    deepEqual(pastState.markers, currentState.markers) &&
    deepEqual(pastState.mediaTracks, currentState.mediaTracks) &&
    deepEqual(pastState.transcript, currentState.transcript) &&
    pastState.scriptEnabled === currentState.scriptEnabled &&
    deepEqual(pastState.tempo, currentState.tempo) &&
    deepEqual(pastState.music, currentState.music) &&
    deepEqual(pastState.master, currentState.master) &&
    deepEqual(pastState.camera2d, currentState.camera2d) &&
    deepEqual(pastState.setup, currentState.setup)
  );
}

// ── Single-item field-patch helper (pure) ───────────────────────────────────

/**
 * Map `items`, applying `patch` to the element whose `id` matches. Returns the
 * SAME array reference when the target is absent or the patch is shallow-equal
 * to the current field values, so callers can `return state` on a no-op and
 * avoid a needless allocation + subscriber re-render. Unchanged elements keep
 * their object identity (only the matched element is re-created).
 */
/**
 * Insert `track` at `atIndex` (clamped) and renumber `index` on every track so
 * it always matches array position, as `reorderTracks` does.
 */
export function insertTrackAt(
  tracks: readonly TimelineTrack[],
  track: TimelineTrack,
  atIndex: number
): TimelineTrack[] {
  const at = Math.max(0, Math.min(atIndex, tracks.length));
  const next = [...tracks.slice(0, at), track, ...tracks.slice(at)];
  return next.map((t, index) => (t.index === index ? t : { ...t, index }));
}

export function patchById<T extends { id: string }>(
  items: T[],
  id: string,
  patch: Partial<T>
): T[] {
  const target = items.find((it) => it.id === id);
  if (!target) {
    return items;
  }
  const keys = Object.keys(patch) as Array<keyof T>;
  const unchanged = keys.every((k) => Object.is(target[k], patch[k]));
  if (unchanged) {
    return items;
  }
  return items.map((it) => (it.id === id ? { ...it, ...patch } : it));
}

/**
 * Rewrite one midi clip's note list through `edit`, as one undo entry.
 *
 * The clip's other fields do not move: a note edit changes what is played
 * inside the window, never where the window sits. A clip that is not midi, or
 * an edit that returns the notes unchanged, writes nothing.
 */
export function editMidiNotes(
  services: TimelineServices,
  set: (
    updater: (state: TimelineStoreState) => Partial<TimelineStoreState>
  ) => void,
  clipId: string,
  edit: (
    notes: readonly MidiNote[],
    clip: TimelineClip,
    state: TimelineStoreState
  ) => MidiNote[]
): void {
  set((state) => {
    const clip = state.clips.find((c) => c.id === clipId);
    if (
      !clip ||
      clip.mediaType !== "midi" ||
      clipLockError(state, clipId) !== null
    ) {
      return state;
    }
    const notes = sortNotes(edit(clip.notes ?? [], clip, state));
    if (sameNotes(clip.notes ?? [], notes)) {
      return state;
    }
    if (notes.length > MIDI_MAX_NOTES_PER_CLIP) {
      notifyNoteLimit(services, notes.length);
      return state;
    }
    // A list that fails the save schema fails every autosave after it.
    const problems = validateNotes(notes);
    if (problems.length > 0) {
      notifyControllerLimit(services, problems[0].message);
      return state;
    }
    return {
      clips: state.clips.map((c) => (c.id === clipId ? { ...c, notes } : c))
    };
  });
}

/**
 * A clip over the note cap fails the save schema, and every autosave after it
 * with it, so the edit is refused here with a notice instead.
 */
export function notifyNoteLimit(services: TimelineServices, count: number): void {
  services.notify?.notify({
    severity: "warning",
    message: `A MIDI clip holds at most ${MIDI_MAX_NOTES_PER_CLIP} notes. This edit would make ${count}.`
  });
}

/** Tell the user a controller edit was refused. */
export function notifyControllerLimit(services: TimelineServices, message: string): void {
  services.notify?.notify({
    severity: "warning",
    message: message
  });
}

/** Whether two lane lists are equal, field for field. */
export function sameControllers(
  a: readonly MidiControllerLane[],
  b: readonly MidiControllerLane[]
): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/** Whether two note lists carry the same notes, field for field. */
export function sameNotes(a: readonly MidiNote[], b: readonly MidiNote[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((note, index) => {
    const other = b[index];
    return (
      note.id === other.id &&
      note.pitch === other.pitch &&
      note.velocity === other.velocity &&
      note.startTick === other.startTick &&
      note.durationTick === other.durationTick &&
      Boolean(note.muted) === Boolean(other.muted) &&
      (note.channel ?? 0) === (other.channel ?? 0) &&
      note.releaseVelocity === other.releaseVelocity &&
      JSON.stringify(note.expression ?? null) ===
        JSON.stringify(other.expression ?? null)
    );
  });
}

/** Ids of the tracks a ripple must leave alone. */
export function lockedTrackIds(tracks: readonly TimelineTrack[]): Set<string> {
  return new Set(tracks.filter((t) => t.locked).map((t) => t.id));
}

/**
 * The tracks a ripple leaves alone: locked tracks, and tracks with sync lock
 * off unless the edit itself happens on them.
 */
export function rippleFrozenTrackIds(
  state: Pick<TimelineStoreState, "tracks" | "syncLockOffTrackIds">,
  editedTrackIds: Iterable<string>
): Set<string> {
  const edited = new Set(editedTrackIds);
  return new Set(
    state.tracks
      .filter(
        (t) =>
          t.locked || (state.syncLockOffTrackIds.has(t.id) && !edited.has(t.id))
      )
      .map((t) => t.id)
  );
}

/** Tracks of `clipId` and, when `followLinks`, of its link group. */
export function linkedTrackIds(
  clips: readonly TimelineClip[],
  clipId: string,
  followLinks: boolean
): Set<string> {
  const clip = clips.find((c) => c.id === clipId);
  if (!clip) return new Set();
  return new Set(
    clips
      .filter(
        (c) =>
          c.id === clipId ||
          (followLinks && clip.linkId !== undefined && c.linkId === clip.linkId)
      )
      .map((c) => c.trackId)
  );
}

/** Ids of the unlocked tracks the edits at the playhead act on. */
export function targetedTrackIds(
  state: Pick<TimelineStoreState, "tracks" | "untargetedTrackIds">
): Set<string> {
  return new Set(
    state.tracks
      .filter((t) => !t.locked && !state.untargetedTrackIds.has(t.id))
      .map((t) => t.id)
  );
}

/** `ids` with `id` added (`on`) or removed, the same set when unchanged. */
export function toggledIn(
  ids: ReadonlySet<string>,
  id: string,
  on: boolean
): ReadonlySet<string> {
  if (ids.has(id) === on) return ids;
  const next = new Set(ids);
  if (on) next.add(id);
  else next.delete(id);
  return next;
}

/**
 * Keep user edits away from locked clips and tracks, including clips the
 * action would touch indirectly through a link or group. The returned ids are
 * the requested roots whose complete edit unit is writable. Synchronization
 * and generation paths do not use this helper, so locks remain a user-edit
 * policy rather than a document-update policy.
 */
export function editableUserTargets(
  clips: readonly TimelineClip[],
  tracks: readonly TimelineTrack[],
  targetIds: ReadonlySet<string>,
  options: {
    followLinks: boolean;
    includeGroupDescendants: boolean;
  }
): Set<string> {
  const byId = new Map(clips.map((clip) => [clip.id, clip]));
  const lockedTracks = lockedTrackIds(tracks);
  const byLink = new Map<string, TimelineClip[]>();
  const childrenByParent = new Map<string, TimelineClip[]>();

  for (const clip of clips) {
    if (clip.linkId !== undefined) {
      const linked = byLink.get(clip.linkId) ?? [];
      linked.push(clip);
      byLink.set(clip.linkId, linked);
    }
    if (clip.parentId !== undefined) {
      const children = childrenByParent.get(clip.parentId) ?? [];
      children.push(clip);
      childrenByParent.set(clip.parentId, children);
    }
  }

  const editable = new Set<string>();
  for (const targetId of targetIds) {
    const target = byId.get(targetId);
    if (!target) continue;

    const pending = [target];
    const unit = new Set<string>();
    let blocked = false;
    while (pending.length > 0) {
      const clip = pending.pop();
      if (!clip || unit.has(clip.id)) continue;
      unit.add(clip.id);
      if (clip.locked || lockedTracks.has(clip.trackId)) {
        blocked = true;
      }
      if (options.followLinks && clip.linkId !== undefined) {
        pending.push(...(byLink.get(clip.linkId) ?? []));
      }
      if (options.includeGroupDescendants && isGroupClip(clip)) {
        pending.push(...(childrenByParent.get(clip.id) ?? []));
      }
    }
    if (!blocked) editable.add(targetId);
  }
  return editable;
}

/** Ids of every clip whose complete link/group edit unit is writable. */
export function editableAllClips(state: {
  clips: readonly TimelineClip[];
  tracks: readonly TimelineTrack[];
}): Set<string> {
  return editableUserTargets(
    state.clips,
    state.tracks,
    new Set(state.clips.map((c) => c.id)),
    { followLinks: true, includeGroupDescendants: true }
  );
}

/** Clips whose complete linked/grouped edit unit contains a lock. */
export function lockedUserTargetIds(
  clips: readonly TimelineClip[],
  tracks: readonly TimelineTrack[]
): Set<string> {
  const allIds = new Set(clips.map((clip) => clip.id));
  const editable = editableUserTargets(clips, tracks, allIds, {
    followLinks: true,
    includeGroupDescendants: true
  });
  return new Set([...allIds].filter((id) => !editable.has(id)));
}

/**
 * Why a user edit of one clip's own content is refused: the clip or its track
 * is locked. Null when the edit may go ahead.
 */
export function clipLockError(
  state: { clips: readonly TimelineClip[]; tracks: readonly TimelineTrack[] },
  clipId: string
): string | null {
  const clip = state.clips.find((c) => c.id === clipId);
  if (!clip) return null;
  if (clip.locked) return `Unlock "${clip.name}" to change it.`;
  if (state.tracks.find((t) => t.id === clip.trackId)?.locked) {
    return `Unlock the track to change "${clip.name}".`;
  }
  return null;
}

/** The clips a transition or fade shortcut may change: those not locked. */
export function editableTransitionTargets(
  state: { clips: readonly TimelineClip[]; tracks: readonly TimelineTrack[] },
  clipIds: ReadonlySet<string>
): Set<string> {
  return editableUserTargets(state.clips, state.tracks, clipIds, {
    followLinks: false,
    includeGroupDescendants: false
  });
}

/**
 * How a transition may grow the clip before the cut: only when that clip's
 * edit unit is unlocked, and never past its probed source length. A source
 * that has not been probed yet is not capped.
 */
export function transitionGrowthOptions(services: TimelineServices, state: {
  clips: readonly TimelineClip[];
  tracks: readonly TimelineTrack[];
}): TransitionGrowthOptions {
  return {
    canExtend: (clip) =>
      editableUserTargets(state.clips, state.tracks, new Set([clip.id]), {
        followLinks: true,
        includeGroupDescendants: false
      }).has(clip.id),
    sourceDurationMs: (clip) =>
      clip.mediaType === "audio" || clip.mediaType === "video"
        ? services.getSourceDurationMs?.(clip.currentAssetId)
        : undefined
  };
}

/** Clamp a timeline-space end trim to the remaining source-space window. */
export function clampEndTrimDeltaToSource(
  clip: TimelineClip,
  deltaMs: number,
  maxSourceDurationMs: number | undefined
): number {
  // An end trim of a looped clip repeats the window and reads no more source.
  if (
    isHoldRemap(clip) ||
    activeLoopMs(clip) !== undefined ||
    maxSourceDurationMs === undefined ||
    deltaMs <= 0
  ) {
    return deltaMs;
  }
  const rate = sourceRate(clip);
  const inPointMs = clip.inPointMs ?? 0;
  const currentOutPointMs =
    clip.outPointMs ?? inPointMs + clip.durationMs * rate;
  const maxTimelineGrowMs = Math.max(
    0,
    (maxSourceDurationMs - currentOutPointMs) / rate
  );
  return Math.min(deltaMs, maxTimelineGrowMs);
}
