/**
 * Automatic scene clip grouping: which shots of a board render together.
 *
 * The editor's brackets, the batch render and the agent tool all read
 * {@link sceneClipGroups}, so they agree on what one render covers.
 *
 * Saved scene clips win. The remaining neighboring shots of one scene are
 * grouped up to {@link SCENE_CLIP_MAX_SHOTS} shots and `maxSeconds` seconds. A
 * saved entry with one shot keeps that shot out of every automatic group: it
 * is how a creator splits a run down to a single shot.
 *
 * The result depends only on the board and the options.
 */

import type { Shot } from "./creative.js";
import {
  ONE_TAKE_DEFAULT_SHOT_SECONDS,
  SCENE_CLIP_MAX_SHOTS,
  SCENE_CLIP_MIN_SHOTS,
  oneTakeReferences,
  sceneClipRun
} from "./one-take.js";
import type {
  OneTakeDirection,
  OneTakeReferenceSource,
  OneTakeStep,
  SceneClipDirection
} from "./one-take.js";
import type { Entity } from "./creative.js";
import { assertProductionGenerationAllowed } from "./production-authoring.js";

/** The longest group assumed when the video model declares no durations. */
export const SCENE_CLIP_DEFAULT_MAX_SECONDS = 30;

export const SCENE_CLIP_PROTECTED_ISSUE =
  "A shot in this scene clip protects its source assets.";

/** Leads the id of a group no saved scene clip backs. */
export const AUTO_SCENE_CLIP_ID_PREFIX = "auto:";

export interface SceneClipGroup {
  /** The saved clip's id, or `auto:<first shot id>`. */
  id: string;
  /** The group's shots in board order. */
  shot_ids: string[];
  /** The saved scene clip, or null for an automatic group. */
  clip: SceneClipDirection | null;
  /** Why a saved group cannot render as it stands, or null. */
  issue: string | null;
}

export interface SceneClipGroupOptions {
  /** The longest clip the video model renders. */
  maxSeconds?: number | null;
  /** Shots whose own clip the creator asked to replace. */
  replaceShotIds?: ReadonlySet<string>;
  /** When set, only these shots are grouped; every other shot is a boundary. */
  onlyShotIds?: ReadonlySet<string>;
}

/** A shot's length as a scene clip counts it. */
export const sceneClipShotSeconds = (
  shot: Pick<Shot, "duration_seconds">
): number =>
  shot.duration_seconds && shot.duration_seconds > 0
    ? shot.duration_seconds
    : ONE_TAKE_DEFAULT_SHOT_SECONDS;

/** Whether a scene clip may draw on the shot at all. */
export const sceneClipShotAllowed = (
  shot: Pick<Shot, "production">
): boolean => {
  try {
    assertProductionGenerationAllowed(shot.production, "reference_to_video");
    return true;
  } catch {
    return false;
  }
};

/** Whether automatic grouping leaves the shot alone. */
const leftAlone = (shot: Shot, replace: ReadonlySet<string>): boolean =>
  !sceneClipShotAllowed(shot) ||
  shot.render_mode === "direct" ||
  shot.render_mode === "keyframe" ||
  shot.status === "keyframe_generating" ||
  shot.status === "clip_generating" ||
  (Boolean(shot.clip || shot.covered_by) && !replace.has(shot.id));

/** Split a stretch of eligible neighbors into runs, greedily. */
function pack(segment: readonly Shot[], maxSeconds: number): Shot[][] {
  const runs: Shot[][] = [];
  let run: Shot[] = [];
  let total = 0;
  for (const shot of segment) {
    const length = sceneClipShotSeconds(shot);
    if (
      run.length > 0 &&
      (run.length === SCENE_CLIP_MAX_SHOTS || total + length > maxSeconds)
    ) {
      runs.push(run);
      run = [];
      total = 0;
    }
    run.push(shot);
    total += length;
  }
  if (run.length > 0) {
    runs.push(run);
  }
  // A trailing lone shot takes one from the run before it, when that leaves
  // both with at least two.
  const last = runs.at(-1);
  const previous = runs.at(-2);
  const moved = previous?.at(-1);
  if (
    last?.length === 1 &&
    previous &&
    moved &&
    previous.length > SCENE_CLIP_MIN_SHOTS &&
    sceneClipShotSeconds(moved) + sceneClipShotSeconds(last[0]) <= maxSeconds
  ) {
    previous.pop();
    last.unshift(moved);
  }
  return runs.filter((entry) => entry.length >= SCENE_CLIP_MIN_SHOTS);
}

/**
 * The board's scene clip groups in board order. A shot in none of them renders
 * alone.
 */
export function sceneClipGroups(
  shots: readonly Shot[],
  sceneClips: readonly SceneClipDirection[] = [],
  options: SceneClipGroupOptions = {}
): SceneClipGroup[] {
  const maxSeconds =
    options.maxSeconds && options.maxSeconds > 0
      ? options.maxSeconds
      : SCENE_CLIP_DEFAULT_MAX_SECONDS;
  const replace = options.replaceShotIds ?? new Set<string>();
  const only = options.onlyShotIds;
  const ordered = [...shots].sort((a, b) => a.index - b.index);
  const byId = new Map(ordered.map((shot) => [shot.id, shot]));
  const claimed = new Set<string>();
  const groups: SceneClipGroup[] = [];

  for (const clip of sceneClips) {
    const present = ordered
      .filter((shot) => clip.shot_ids.includes(shot.id))
      .map((shot) => shot.id);
    if (present.length === 0 || present.some((id) => claimed.has(id))) {
      continue;
    }
    if (clip.shot_ids.length >= SCENE_CLIP_MIN_SHOTS) {
      if (only && !present.every((id) => only.has(id))) {
        continue;
      }
      const run = sceneClipRun(ordered, clip.shot_ids);
      const issue =
        run.issue ??
        (run.shots.every(sceneClipShotAllowed)
          ? null
          : SCENE_CLIP_PROTECTED_ISSUE);
      groups.push({ id: clip.id, shot_ids: present, clip, issue });
    }
    for (const id of present) {
      claimed.add(id);
    }
  }

  let segment: Shot[] = [];
  const flush = (): void => {
    for (const run of pack(segment, maxSeconds)) {
      groups.push({
        id: `${AUTO_SCENE_CLIP_ID_PREFIX}${run[0].id}`,
        shot_ids: run.map((shot) => shot.id),
        clip: null,
        issue: null
      });
    }
    segment = [];
  };
  for (const shot of ordered) {
    const free =
      !claimed.has(shot.id) &&
      !leftAlone(shot, replace) &&
      (!only || only.has(shot.id));
    const sameScene =
      segment.length === 0 ||
      (segment[0].scene_id ?? null) === (shot.scene_id ?? null);
    if (!free || !sameScene) {
      flush();
    }
    if (free) {
      segment.push(shot);
    }
  }
  flush();

  const position = (group: SceneClipGroup): number =>
    byId.get(group.shot_ids[0])?.index ?? 0;
  return groups.sort((a, b) => position(a) - position(b));
}

/**
 * The duration to ask for when the model does not offer the run's shot total:
 * the shortest offered one that holds it. Null keeps the total, which either
 * is offered or is too long for the model.
 */
export function sceneClipDurationFor(
  totalSeconds: number,
  durations: readonly number[] | null | undefined
): number | null {
  if (!durations?.length || durations.includes(totalSeconds)) {
    return null;
  }
  const longer = durations.filter((value) => value > totalSeconds);
  return longer.length > 0 ? Math.min(...longer) : null;
}

/**
 * The shot patches that split a landed one take or scene clip back onto the
 * board. The owning shot keeps the clip and drops any coverage of its own.
 * Every other shot in `steps` names the owner with its window and gives up its
 * selected clip, because a shot with a clip of its own never plays its
 * coverage. Its takes stay in `clip_versions`.
 *
 * A shot outside `steps` that was covered by one of the run's shots loses that
 * coverage: the clip it was cut from was replaced.
 */
export function clipCoveragePatches(
  shots: readonly Shot[],
  ownerShotId: string,
  steps: readonly OneTakeStep[]
): Array<{ shotId: string; patch: Partial<Shot> }> {
  const runIds = new Set([ownerShotId, ...steps.map((step) => step.shot_id)]);
  const patches: Array<{ shotId: string; patch: Partial<Shot> }> = [];
  if (shots.find((shot) => shot.id === ownerShotId)?.covered_by) {
    patches.push({ shotId: ownerShotId, patch: { covered_by: null } });
  }
  for (const step of steps) {
    const shot = shots.find((candidate) => candidate.id === step.shot_id);
    if (!shot || shot.id === ownerShotId) {
      continue;
    }
    const patch: Partial<Shot> = {
      covered_by: {
        shot_id: ownerShotId,
        start_seconds: step.start_seconds,
        end_seconds: step.end_seconds
      }
    };
    if (shot.clip) {
      patch.clip = null;
      patch.clip_versions = shot.clip_versions ?? [shot.clip];
    }
    patches.push({ shotId: shot.id, patch });
  }
  for (const shot of shots) {
    const coveringId = shot.covered_by?.shot_id;
    if (coveringId && !runIds.has(shot.id) && runIds.has(coveringId)) {
      patches.push({ shotId: shot.id, patch: { covered_by: null } });
    }
  }
  return patches;
}

/**
 * - `planned`: saved, not rendered yet (or a shot's clip replaced it);
 * - `rendering`: the run's first shot is rendering its clip;
 * - `rendered`: the first shot holds a clip and every other shot is covered
 *   by it;
 * - `broken`: the run no longer resolves (a shot was deleted or moved).
 */
export type SceneClipStatus = "planned" | "rendering" | "rendered" | "broken";

export const sceneClipStatus = (
  shots: readonly Shot[],
  clip: SceneClipDirection
): SceneClipStatus => {
  const run = sceneClipRun(shots, clip.shot_ids);
  if (run.issue) {
    return "broken";
  }
  const [owner, ...rest] = run.shots;
  if (owner.status === "clip_generating") {
    return "rendering";
  }
  const inRun = new Set(clip.shot_ids);
  return owner.clip &&
    !owner.covered_by &&
    rest.every((shot) => shot.covered_by?.shot_id === owner.id) &&
    // A shot outside the run still cut from this clip means the run changed.
    !shots.some(
      (shot) => shot.covered_by?.shot_id === owner.id && !inRun.has(shot.id)
    )
    ? "rendered"
    : "planned";
};

/** Said when a run has neither entity images nor stills to send. */
export const SCENE_CLIP_NO_IMAGE_BLOCKER =
  "Render stills for these shots, or give a cast or location entity a reference image.";

type ReferenceChoice = Pick<
  OneTakeDirection,
  "reference_source" | "reference_shot_ids" | "reference_entity_ids"
>;

/** Whether the creator picked a reference source or the images themselves. */
export const sceneClipReferenceChosen = (choice: ReferenceChoice): boolean =>
  Boolean(
    choice.reference_source ||
      choice.reference_shot_ids ||
      choice.reference_entity_ids
  );

/**
 * The reference source a scene clip sends. With nothing chosen, the run's
 * stills step in when its entities give no image; otherwise the choice (or the
 * default, as null) stands.
 */
export const sceneClipReferenceSource = (
  runShots: readonly Shot[],
  choice: ReferenceChoice,
  entities: readonly Entity[]
): OneTakeReferenceSource | null => {
  if (sceneClipReferenceChosen(choice)) {
    return choice.reference_source ?? null;
  }
  const fromEntities = oneTakeReferences({
    shots: [...runShots],
    oneTake: { prompt: "", reference_source: "entities" },
    entities
  });
  return fromEntities.length > 0 ? null : "stills";
};
