import type {
  OneTakeDirection,
  SceneClipDirection,
  Screenplay,
  Shot,
  ShotModelRef
} from "@nodetool-ai/protocol";

const isCleanShotModelRef = (model: ShotModelRef): boolean => {
  for (const key of Object.keys(model)) {
    if (key !== "id" && key !== "provider" && key !== "name") {
      return false;
    }
  }
  return (
    !("name" in model) ||
    (typeof model.name === "string" && model.name.length > 0)
  );
};

/**
 * Project a model selection (such as `ImageModelValue` or `VideoModelValue`)
 * down to the strict `shotModelRef` wire shape `{ id, provider, name? }`.
 *
 * `storyboards.update` validates the document with `strictSchema`, which
 * rejects picker-only keys such as `type`, `path`, or `supported_tasks`.
 */
export const toShotModelRef = (model: ShotModelRef): ShotModelRef => {
  const ref: ShotModelRef = { id: model.id, provider: model.provider };
  if (model.name) {
    ref.name = model.name;
  }
  return ref;
};

/** True when two model refs have identical wire fields and no extra keys. */
export const sameCleanShotModelRef = (
  a: ShotModelRef | undefined,
  b: ShotModelRef | undefined
): boolean => {
  if (a === undefined && b === undefined) {
    return true;
  }
  if (a === undefined || b === undefined) {
    return false;
  }
  return (
    isCleanShotModelRef(a) &&
    isCleanShotModelRef(b) &&
    a.id === b.id &&
    a.provider === b.provider &&
    a.name === b.name
  );
};

/** Strip extra keys from `still_model` and `clip_model` on one shot, keeping identity when clean. */
export const sanitizeShotModelRefs = (shot: Shot): Shot => {
  const dirtyStill =
    shot.still_model !== undefined && !isCleanShotModelRef(shot.still_model);
  const dirtyClip =
    shot.clip_model !== undefined && !isCleanShotModelRef(shot.clip_model);
  if (!dirtyStill && !dirtyClip) {
    return shot;
  }
  const clean: Shot = { ...shot };
  if (dirtyStill && shot.still_model) {
    clean.still_model = toShotModelRef(shot.still_model);
  }
  if (dirtyClip && shot.clip_model) {
    clean.clip_model = toShotModelRef(shot.clip_model);
  }
  return clean;
};

/** Strip extra keys from `still_model` and `clip_model` in a partial shot patch. */
export const sanitizeShotModelPatch = (patch: Partial<Shot>): Partial<Shot> => {
  const dirtyStill =
    patch.still_model !== undefined && !isCleanShotModelRef(patch.still_model);
  const dirtyClip =
    patch.clip_model !== undefined && !isCleanShotModelRef(patch.clip_model);
  if (!dirtyStill && !dirtyClip) {
    return patch;
  }
  const clean: Partial<Shot> = { ...patch };
  if (dirtyStill && patch.still_model) {
    clean.still_model = toShotModelRef(patch.still_model);
  }
  if (dirtyClip && patch.clip_model) {
    clean.clip_model = toShotModelRef(patch.clip_model);
  }
  return clean;
};

/** Strip extra keys from every shot in a list, keeping array identity when all shots are clean. */
export const sanitizeShotsModelRefs = (shots: Shot[]): Shot[] => {
  let changed = false;
  const next = shots.map((shot) => {
    const cleaned = sanitizeShotModelRefs(shot);
    if (cleaned !== shot) {
      changed = true;
    }
    return cleaned;
  });
  return changed ? next : shots;
};

/** Strip extra keys from `screenplay.shots`, keeping identity when clean. */
export const sanitizeScreenplayModelRefs = (
  screenplay: Screenplay
): Screenplay => {
  const shots = sanitizeShotsModelRefs(screenplay.shots);
  return shots === screenplay.shots ? screenplay : { ...screenplay, shots };
};

/**
 * Sanitize a board-level one-take direction for strict wire persistence:
 * project `model` to `ShotModelRef` and strip scene-clip-only keys
 * (`reference_shot_ids`, `reference_entity_ids`) that `OneTakeDirection` allows
 * in TypeScript for transient scene-clip compilation but `oneTakeDirection`
 * rejects under `strictSchema`.
 */
export const sanitizeOneTakeDirection = (
  direction: OneTakeDirection
): OneTakeDirection => {
  const dirtyModel =
    direction.model != null && !isCleanShotModelRef(direction.model);
  const hasSceneClipOnlyKeys =
    "reference_shot_ids" in direction || "reference_entity_ids" in direction;
  if (!dirtyModel && !hasSceneClipOnlyKeys) {
    return direction;
  }
  const next: OneTakeDirection = { ...direction };
  delete next.reference_shot_ids;
  delete next.reference_entity_ids;
  if (dirtyModel && direction.model) {
    next.model = toShotModelRef(direction.model);
  }
  return next;
};

/** Strip extra keys from `model` on a scene-clip direction. */
export const sanitizeSceneClipDirection = (
  direction: SceneClipDirection
): SceneClipDirection => {
  if (!direction.model || isCleanShotModelRef(direction.model)) {
    return direction;
  }
  return {
    ...direction,
    model: toShotModelRef(direction.model)
  };
};
