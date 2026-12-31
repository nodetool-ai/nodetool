/**
 * sceneClipRunEdits — changing a scene clip's run from its bracket.
 *
 * A run stays 2 to 5 consecutive shots of one scene that a scene clip may draw
 * on. Splitting down to one shot leaves a one-shot entry, which keeps that
 * shot out of automatic groups.
 */

import {
  SCENE_CLIP_MAX_SHOTS,
  SCENE_CLIP_MIN_SHOTS,
  sceneClipShotAllowed
} from "@nodetool-ai/protocol";
import type { SceneClipDirection, Shot } from "@nodetool-ai/protocol";

export type SceneClipEdge = "start" | "end";

const byIndex = (shots: readonly Shot[]): Shot[] =>
  [...shots].sort((a, b) => a.index - b.index);

const sameScene = (a: Shot, b: Shot): boolean =>
  (a.scene_id ?? null) === (b.scene_id ?? null);

/**
 * The run after one end is dragged onto `targetShotId`, clamped to the allowed
 * run: the same scene, 2 to 5 shots, and no shot a scene clip may not use.
 */
export const resizeSceneClipRun = (
  shots: readonly Shot[],
  shotIds: readonly string[],
  edge: SceneClipEdge,
  targetShotId: string
): string[] => {
  const ordered = byIndex(shots);
  const positions = shotIds
    .map((id) => ordered.findIndex((shot) => shot.id === id))
    .filter((position) => position >= 0);
  const target = ordered.findIndex((shot) => shot.id === targetShotId);
  if (positions.length === 0 || target < 0) {
    return [...shotIds];
  }
  let first = Math.min(...positions);
  let last = Math.max(...positions);
  const anchor = ordered[first];
  const usable = (index: number): boolean =>
    Boolean(ordered[index]) &&
    sameScene(ordered[index], anchor) &&
    sceneClipShotAllowed(ordered[index]);
  if (edge === "end") {
    const wanted = Math.max(
      first + SCENE_CLIP_MIN_SHOTS - 1,
      Math.min(target, first + SCENE_CLIP_MAX_SHOTS - 1)
    );
    if (wanted < last) {
      last = wanted;
    }
    while (last < wanted && usable(last + 1)) {
      last += 1;
    }
  } else {
    const wanted = Math.min(
      last - SCENE_CLIP_MIN_SHOTS + 1,
      Math.max(target, last - SCENE_CLIP_MAX_SHOTS + 1)
    );
    if (wanted > first) {
      first = wanted;
    }
    while (first > wanted && usable(first - 1)) {
      first -= 1;
    }
  }
  return ordered.slice(first, last + 1).map((shot) => shot.id);
};

/** The shot one step outward or inward from an end, for keyboard resizing. */
export const sceneClipStepTarget = (
  shots: readonly Shot[],
  shotIds: readonly string[],
  edge: SceneClipEdge,
  delta: number
): string | null => {
  const ordered = byIndex(shots);
  const id = edge === "start" ? shotIds[0] : shotIds.at(-1);
  const index = ordered.findIndex((shot) => shot.id === id);
  return index < 0 ? null : (ordered[index + delta]?.id ?? null);
};

/**
 * `clip` over a new run. A shot that joins starts with its still on, as every
 * shot does by default.
 */
export const sceneClipWithRun = (
  clip: SceneClipDirection,
  shotIds: string[]
): SceneClipDirection => ({
  ...clip,
  shot_ids: shotIds,
  reference_shot_ids: clip.reference_shot_ids
    ? shotIds.filter(
        (id) =>
          !clip.shot_ids.includes(id) || clip.reference_shot_ids?.includes(id)
      )
    : clip.reference_shot_ids
});

/**
 * The two entries a split after `after` shots saves. The first keeps the
 * clip's id.
 */
export const splitSceneClip = (
  clip: SceneClipDirection,
  after: number,
  newId: () => string
): [SceneClipDirection, SceneClipDirection] => [
  sceneClipWithRun(clip, clip.shot_ids.slice(0, after)),
  { ...sceneClipWithRun(clip, clip.shot_ids.slice(after)), id: newId() }
];

/** The run a join makes, or null when the two cannot be one clip. */
export const joinedSceneClipRun = (
  shots: readonly Shot[],
  left: readonly string[],
  right: readonly string[]
): string[] | null => {
  const ids = [...left, ...right];
  if (ids.length > SCENE_CLIP_MAX_SHOTS) {
    return null;
  }
  const ordered = byIndex(shots);
  const found = ids.map((id) => ordered.findIndex((shot) => shot.id === id));
  const adjacent = found.every(
    (position, i) =>
      position >= 0 &&
      (i === 0 || position === found[i - 1] + 1) &&
      sameScene(ordered[position], ordered[found[0]]) &&
      sceneClipShotAllowed(ordered[position])
  );
  return adjacent ? ids : null;
};
