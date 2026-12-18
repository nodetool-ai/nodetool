/**
 * shotDraft
 *
 * The Edit Shot dialog's draft: every field of the § 7.7.2 table row plus the
 * header row, held as editable values while the creator types and turned back
 * into one `updateShot` patch on Save (PRD D11).
 *
 * Pure and side-effect free, so the save contract — which fields move, which
 * are dropped when cleared, when a linked shot pins its own duration — is
 * decided in one testable place rather than inside the dialog's callbacks.
 */

import type {
  Scene,
  Shot,
  ShotDurationSource,
  ShotRenderMode
} from "@nodetool-ai/protocol";

/** The dialog's editable state. Text fields use empty strings for unset values. */
export interface ShotDraft {
  /** Header row: the shot's own label. */
  slug: string;
  /** Header row: the scene the shot sits in; `null` is the implicit header. */
  sceneId: string | null;
  /** Header row: the scene's lighting note, pasted into every still prompt. */
  lighting: string;
  /** Description → `action`. */
  action: string;
  /** Dialogue → `dialogue`. */
  dialogue: string;
  /** ERT → `duration_seconds`, as typed. */
  durationSeconds: string;
  /** ERT → `duration_source`. */
  durationSource: ShotDurationSource | undefined;
  /** Size → `camera.framing`. */
  framing: string;
  /** Perspective → `camera.angle`. */
  angle: string;
  /** Movement → `camera.movement`. */
  movement: string;
  /** Preset selection, separate from free-text movement. */
  presetIds: string[];
  lookPresetIds: string[];
  /** Equipment → `camera.equipment`. */
  equipment: string;
  /** Focal length → `camera.lens`. */
  lens: string;
  /** Notes → `notes`. */
  notes: string;
  renderMode: ShotRenderMode;
  graphics: Shot["graphics"];
  motion: string;
  /** End → `end_state`, the picture the shot ends on. */
  endState: string;
  /** Sound → `sound`, what is heard. */
  sound: string;
}

export type ShotDraftKey = keyof ShotDraft;

const DRAFT_KEYS = [
  "slug",
  "sceneId",
  "lighting",
  "action",
  "dialogue",
  "durationSeconds",
  "durationSource",
  "framing",
  "angle",
  "movement",
  "presetIds",
  "lookPresetIds",
  "equipment",
  "lens",
  "notes",
  "renderMode",
  "graphics",
  "motion",
  "endState",
  "sound"
] as const satisfies readonly ShotDraftKey[];

/** The draft a freshly opened dialog starts from. */
export const draftFromShot = (shot: Shot, scene: Scene | null): ShotDraft => ({
  slug: shot.slug ?? "",
  sceneId: shot.scene_id ?? null,
  lighting: scene?.lighting ?? "",
  action: shot.action ?? "",
  dialogue: shot.dialogue ?? "",
  durationSeconds:
    shot.duration_seconds != null ? String(shot.duration_seconds) : "",
  durationSource: shot.duration_source,
  framing: shot.camera?.framing ?? "",
  angle: shot.camera?.angle ?? "",
  movement: shot.camera?.movement ?? "",
  presetIds: [...(shot.camera?.preset_ids ?? [])],
  lookPresetIds: [...(shot.look_preset_ids ?? [])],
  equipment: shot.camera?.equipment ?? "",
  lens: shot.camera?.lens ?? "",
  notes: shot.notes ?? "",
  renderMode: shot.render_mode ?? "keyframe",
  graphics: shot.graphics,
  motion: shot.motion ?? "",
  endState: shot.end_state ?? "",
  sound: shot.sound ?? ""
});

const TRIMMED_TEXT_KEYS = new Set<ShotDraftKey>([
  "slug",
  "lighting",
  "action",
  "dialogue",
  "framing",
  "angle",
  "movement",
  "equipment",
  "lens",
  "notes",
  "motion",
  "endState",
  "sound"
]);

/**
 * Normalize a field to the canonical value persistence writes back via
 * `draftFromShot`. Comparing normalized values keeps trailing whitespace or
 * equivalent numeric strings (e.g. `"5.0"` vs `"5"`) from looking like an
 * external edit after autosave.
 */
const normalizedDraftValue = (draft: ShotDraft, key: ShotDraftKey): unknown => {
  const value = draft[key];
  if (typeof value === "string") {
    if (key === "durationSeconds") {
      const parsed = parseDuration(value);
      return parsed != null ? String(parsed) : value.trim();
    }
    if (TRIMMED_TEXT_KEYS.has(key)) {
      return value.trim();
    }
  }
  return value;
};

const draftFieldEquals = (
  a: ShotDraft,
  b: ShotDraft,
  key: ShotDraftKey
): boolean =>
  JSON.stringify(normalizedDraftValue(a, key)) ===
  JSON.stringify(normalizedDraftValue(b, key));

/** Whether the creator has changed anything since the dialog opened. */
export const isDraftDirty = (draft: ShotDraft, original: ShotDraft): boolean =>
  changedDraftKeys(draft, original).length > 0;

/** Fields changed by the creator since the editor opened. */
export const changedDraftKeys = (
  draft: ShotDraft,
  original: ShotDraft
): ShotDraftKey[] =>
  DRAFT_KEYS.filter((key) => !draftFieldEquals(draft, original, key));

/** Locally changed fields whose stored value also changed after open. */
export const conflictingDraftKeys = (
  draft: ShotDraft,
  original: ShotDraft,
  current: ShotDraft
): ShotDraftKey[] =>
  changedDraftKeys(draft, original).filter(
    (key) => !draftFieldEquals(current, original, key)
  );

/** The header row's two fields; everything else belongs to the shot itself. */
const HEADER_KEYS: readonly (keyof ShotDraft)[] = ["sceneId", "lighting"];

/**
 * Whether the § 7.7.2 fields changed. `shotPatchFromDraft` builds a fresh
 * `camera` object every time, so a store write with an unchanged draft would
 * still read as a change and leave a phantom undo step behind `Regenerate`.
 */
export const hasShotFieldChanges = (
  draft: ShotDraft,
  original: ShotDraft
): boolean =>
  DRAFT_KEYS.some(
    (key) => !HEADER_KEYS.includes(key) && !draftFieldEquals(draft, original, key)
  );

/** A typed length, or null when the field is empty or not a positive number. */
export const parseDuration = (raw: string): number | null => {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return null;
  }
  const seconds = Number(trimmed);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
};

/** True when the ERT cell holds text that is not a usable length. */
export const isDurationInvalid = (raw: string): boolean =>
  raw.trim() !== "" && parseDuration(raw) == null;

/** An empty select or text field means "unset", not "the empty string". */
const orUndefined = (value: string): string | undefined => {
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
};

/**
 * The draft after the ERT cell is typed into.
 *
 * On a board whose script owns the words (PRD D9) a typed length pins the shot
 * to it, and clearing the cell hands timing back to the takes — the same pair
 * of writes the docked inspector made, kept together so the chip and the cell
 * cannot disagree.
 */
export const withDuration = (
  draft: ShotDraft,
  durationSeconds: string,
  linksLines: boolean
): ShotDraft => {
  // A half-typed or invalid number leaves the source alone: Save is blocked
  // until it parses, and clearing the cell is what hands timing back.
  if (!linksLines || isDurationInvalid(durationSeconds)) {
    return { ...draft, durationSeconds };
  }
  return {
    ...draft,
    durationSeconds,
    durationSource: parseDuration(durationSeconds) != null ? "manual" : "audio"
  };
};

/**
 * The draft after the `from takes` / `pinned` chip is clicked. Unpinning leaves
 * the typed value in place but stops it being read: `effectiveShotDuration`
 * takes an `audio` shot's length from the takes under it, so the takes'
 * duration comes back and the creator's number is still there to pin again.
 */
export const withDurationSourceToggled = (draft: ShotDraft): ShotDraft => ({
  ...draft,
  durationSource: draft.durationSource === "manual" ? "audio" : "manual"
});

/**
 * The one patch Save writes.
 *
 * `camera` is replaced wholesale rather than merged: direction fields and
 * preset ids form the draft camera, so a cleared field must not survive in
 * the stored object. A camera with nothing left in it
 * is dropped entirely.
 */
export const shotPatchFromDraft = (draft: ShotDraft): Partial<Shot> => {
  const camera = {
    framing: orUndefined(draft.framing),
    angle: orUndefined(draft.angle),
    movement: orUndefined(draft.movement),
    ...(draft.presetIds.length > 0 && { preset_ids: [...draft.presetIds] }),
    equipment: orUndefined(draft.equipment),
    lens: orUndefined(draft.lens)
  };
  const hasCamera = Object.values(camera).some((v) => v !== undefined);
  const seconds = parseDuration(draft.durationSeconds);

  return {
    slug: orUndefined(draft.slug),
    action: draft.action.trim(),
    dialogue: orUndefined(draft.dialogue),
    notes: orUndefined(draft.notes),
    duration_seconds: seconds ?? undefined,
    duration_source: draft.durationSource,
    camera: hasCamera ? camera : undefined,
    look_preset_ids:
      draft.lookPresetIds.length > 0 ? [...draft.lookPresetIds] : undefined,
    render_mode: draft.renderMode,
    graphics: draft.graphics,
    motion: orUndefined(draft.motion),
    end_state: orUndefined(draft.endState),
    sound: orUndefined(draft.sound)
  };
};

const CAMERA_KEYS = [
  "framing",
  "angle",
  "movement",
  "equipment",
  "lens"
] as const satisfies readonly ShotDraftKey[];

/**
 * Build the minimal shot patch for a draft save.
 *
 * Camera fields are stored as one object, so changed camera values are merged
 * into the current shot's camera rather than rebuilding it from the opening
 * snapshot. That preserves non-overlapping assistant edits.
 */
export const shotPatchFromChangedDraft = (
  draft: ShotDraft,
  original: ShotDraft,
  current: Shot
): Partial<Shot> => {
  const changed = new Set(changedDraftKeys(draft, original));
  const patch: Partial<Shot> = {};
  if (changed.has("slug")) patch.slug = orUndefined(draft.slug);
  if (changed.has("action")) patch.action = draft.action.trim();
  if (changed.has("dialogue")) patch.dialogue = orUndefined(draft.dialogue);
  if (changed.has("notes")) patch.notes = orUndefined(draft.notes);
  if (changed.has("durationSeconds")) {
    patch.duration_seconds = parseDuration(draft.durationSeconds) ?? undefined;
  }
  if (changed.has("durationSource")) {
    patch.duration_source = draft.durationSource;
  }
  if (changed.has("renderMode")) patch.render_mode = draft.renderMode;
  if (changed.has("graphics")) patch.graphics = draft.graphics;
  if (changed.has("motion")) patch.motion = orUndefined(draft.motion);
  if (changed.has("endState")) patch.end_state = orUndefined(draft.endState);
  if (changed.has("sound")) patch.sound = orUndefined(draft.sound);
  if (changed.has("lookPresetIds")) {
    patch.look_preset_ids =
      draft.lookPresetIds.length > 0 ? [...draft.lookPresetIds] : undefined;
  }

  if (changed.has("presetIds") || CAMERA_KEYS.some((key) => changed.has(key))) {
    const camera = { ...current.camera };
    for (const key of CAMERA_KEYS) {
      if (changed.has(key)) {
        camera[key] = orUndefined(draft[key]);
      }
    }
    if (changed.has("presetIds")) {
      camera.preset_ids = draft.presetIds.length > 0 ? [...draft.presetIds] : undefined;
    }
    patch.camera = Object.values(camera).some((value) => value !== undefined)
      ? camera
      : undefined;
  }
  return patch;
};

/** Replace selected local fields with the latest stored values. */
export const withCurrentDraftFields = (
  draft: ShotDraft,
  current: ShotDraft,
  keys: readonly ShotDraftKey[]
): ShotDraft => {
  const next = { ...draft };
  for (const key of keys) {
    // Each key indexes the same ShotDraft shape on both sides.
    // SAFETY: key is one ShotDraftKey, so draft[key] and current[key] have the same type, which a union-keyed write cannot express.
    next[key] = current[key] as never;
  }
  return next;
};

/** The shot as Save leaves it, for a `Regenerate` that renders saved values. */
export const savedShot = (shot: Shot, patch: Partial<Shot>): Shot => ({
  ...shot,
  ...patch
});
