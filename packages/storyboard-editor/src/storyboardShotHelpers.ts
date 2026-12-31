import type {
  ClipEdit,
  ClipVersion,
  OneTakeStep,
  Scene,
  Shot,
  StoryboardBeat
} from "@nodetool-ai/protocol";
import { clipBaseAssetId } from "@nodetool-ai/protocol";
import { createEditingInstance } from "@nodetool-ai/editor-kit/liveSession";
import type { HistoryMap } from "@nodetool-ai/editor-kit/documentHistory";
import { structuralEqual as isEqual } from "@nodetool-ai/editor-kit/documentMerge";
import { sceneOrder } from "./sceneOrder.js";
import {
  sameCleanShotModelRef,
  sanitizeShotModelPatch,
  sanitizeShotModelRefs
} from "./shotModelRef.js";
import { sameMediaRef, type StoryboardBoard } from "./storyboardTypes.js";

export const DIRECT_SHOT_PATCH_FIELDS = new Set<string>([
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

export function normalizeUndefinedToNull(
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
export const pruneIncompatibleClipEditFuture = (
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
export const withoutWaitsForPick = <T extends ClipVersion>(clip: T): T => {
  if (!clip.waits_for_pick) {
    return clip;
  }
  const { waits_for_pick: _waits, ...picked } = clip;
  return picked as T;
};

/** Clear `waits_for_pick` on any version matching `selected`, avoiding copies on no-op. */
export const clearWaitsForPickInVersions = (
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
export const isLegacyUnselectedClip = (version: ClipVersion | undefined): boolean =>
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
export const inferLegacyCovers = (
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
export const withLiveTransient = (
  restored: StoryboardBoard,
  current: StoryboardBoard,
  direction: "undo" | "redo"
): StoryboardBoard => ({
  ...restored,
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

export const renumberShots = (shots: Shot[]): Shot[] =>
  shots.map((shot, i) => (shot.index === i ? shot : { ...shot, index: i }));

/** The board's scenes. They live on the screenplay; the board reads them. */
export const boardScenes = (board: StoryboardBoard): Scene[] =>
  board.screenplay?.scenes ?? [];

/**
 * Write `scenes` back onto the board. A hand-built board (shots added without
 * a Director run) has no screenplay to hang them off, so the first scene
 * materializes a minimal one.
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
      id: createEditingInstance(),
      title: board.title,
      shots: [],
      scenes
    }
  };
};

/** Put a shot in a scene, or out of every scene when `sceneId` is null. */
export const withScene = (shot: Shot, sceneId: string | null): Shot => {
  if ((shot.scene_id ?? null) === sceneId) {
    return shot;
  }
  if (sceneId === null) {
    const next = { ...shot };
    delete next.scene_id;
    return next;
  }
  return { ...shot, scene_id: sceneId };
};

/** Same shots in the same order — identity survives an unchanged renumber. */
export const sameShots = (a: readonly Shot[], b: readonly Shot[]): boolean =>
  a.length === b.length && a.every((shot, i) => shot === b[i]);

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

export const hasShotRenderedMedia = (shot: Shot): boolean =>
  Boolean(
    shot.keyframe ||
      shot.clip ||
      (shot.keyframe_versions && shot.keyframe_versions.length > 0) ||
      (shot.clip_versions && shot.clip_versions.length > 0)
  );

export const structural = (
  board: StoryboardBoard,
  shots: readonly Shot[],
  scenes?: Scene[]
): StoryboardBoard | null => {
  const current = boardScenes(board);
  const source = scenes ?? current;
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
 * shot in one new scene, in index order (PRD § 7.7.3).
 */
export const materializeLegacyScene = (
  board: StoryboardBoard
): { shots: readonly Shot[]; scenes: Scene[]; sceneId: string | null } => {
  const scenes = boardScenes(board);
  if (!board.shots.some((shot) => !shot.scene_id)) {
    return { shots: board.shots, scenes, sceneId: null };
  }
  const scene: Scene = {
    type: "scene",
    id: createEditingInstance(),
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
export const blankShot = (id: string, sceneId: string | null): Shot => {
  const shot: Shot = {
    type: "shot",
    id,
    index: 0,
    action: "",
    status: "planned"
  };
  return sceneId === null ? shot : withScene(shot, sceneId);
};

export const patchShot = (
  board: StoryboardBoard,
  shotId: string,
  rawPatch: Partial<Shot>
): StoryboardBoard => {
  const target = board.shots.find((s) => s.id === shotId);
  if (!target) {
    return board;
  }
  const patch = sanitizeShotModelPatch(rawPatch);
  const clearsFailure =
    patch.status !== undefined &&
    patch.status !== "failed" &&
    target.failure_reason !== undefined;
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
