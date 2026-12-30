/**
 * Motion-design animation types (pure, no DOM/GPU/store access).
 *
 * A `ClipAnimation` is a named preset attached to a clip. The timeline
 * engine compiles each preset to keyframe curves and samples them at playback.
 */

export type LinkChannel = "positionX" | "positionY" | "scale" | "rotation" | "opacity";

export type AnimationLink = {
  target: LinkChannel;
  sourceClipId: string;
  source: LinkChannel;
  /** Shift the source animation clock before sampling. */
  timeOffsetMs?: number;
  /** Repeat the source animation over its clip duration. */
  loop?: boolean;
  scale?: number;
  offset?: number;
} | {
  target: LinkChannel;
  kind: "wiggle";
  amplitude: number;
  /** Clip-local amplitude envelope. Values interpolate linearly. */
  amplitudeKeyframes?: { timeMs: number; value: number }[];
  frequencyHz: number;
  seed?: number;
};

export type LinkedChannels = Partial<Record<LinkChannel, number>>;

/** What phase of the clip an animation drives. */
export type AnimationRole = "in" | "out" | "emphasis" | "loop";

export type EasingId =
  | "linear"
  | "easeIn"
  | "easeOut"
  | "easeInOut" // cubic
  | "easeOutBack" // overshoot (pop)
  | "easeOutElastic"
  | "easeOutBounce"
  | "easeInExpo"
  | "easeOutExpo"
  | "easeInOutExpo"
  | "easeInQuint"
  | "easeOutQuint"
  | "easeInOutQuint"
  | "easeInCirc"
  | "easeOutCirc"
  | "easeInOutCirc"
  | "hold"; // step: the previous value until the segment's own keyframe

/** Which unit of a staggered animation starts first. */
export type StaggerFrom = "start" | "end" | "center";

/**
 * What a staggered animation splits a text clip into. `"word"` is the
 * whitespace-separated word, `"character"` the grapheme cluster (an emoji or a
 * base letter plus its combining marks counts once, and the whitespace between
 * words is a unit that is timed but draws nothing), `"line"` the wrapped line.
 */
export const STAGGER_UNITS = ["word", "character", "line"] as const;

export type StaggerUnit = (typeof STAGGER_UNITS)[number];

/**
 * Narrow a document's `stagger.unit` string to a unit this build implements,
 * or `null` for one it does not — which compiles un-staggered rather than
 * failing the document (I2).
 */
export function parseStaggerUnit(unit: string): StaggerUnit | null {
  return (STAGGER_UNITS as readonly string[]).includes(unit)
    ? (unit as StaggerUnit)
    : null;
}

/**
 * Per-unit stagger config: the animation's window applies once per unit, each
 * unit's window delayed from the previous by `offsetMs`. Only meaningful on
 * text clips — the text rasterizer draws each unit with its own sample. On
 * other clips (and for unknown `unit`s) the animation falls back to the
 * whole-block behavior.
 */
export interface AnimationStagger {
  /**
   * Unit the animation splits into — a {@link StaggerUnit}. Typed `string`
   * for the same forward compat `preset` has: a unit a newer client wrote
   * compiles as an un-staggered block animation rather than failing the
   * document. A clip draws in one unit, so when its animations disagree the
   * first enabled one wins and the rest compile un-staggered.
   */
  unit: string;
  /** Delay between successive units in ms. Must be > 0 to take effect. */
  offsetMs: number;
  /** Which unit animates first. Default `"start"` (first unit first). */
  from?: StaggerFrom;
}

/**
 * A baked custom-animation payload as it sits in the document. Strings are
 * loose here for the same forward compat `preset` has: a curve naming a
 * property or easing this build does not know parses fine and is rejected (or
 * ignored) at compile time rather than failing the whole document. The one
 * gate is `normalizeCustomCurves` in `custom.ts`.
 */
export interface CustomClipAnimation {
  /** JS script document the curves were baked from. */
  scriptId?: string;
  /** Inline body the curves were baked from. */
  code?: string;
  /** ISO timestamp of the bake that produced `curves`. */
  bakedAt?: string;
  /**
   * Clock the curves' keyframes are placed on. Absent or `"clip"`: `t` runs
   * 0..1 over the animation's window, so trimming the clip stretches the
   * motion with it. `"source"`: every keyframe names an absolute time in the
   * source media through `sourceMs`, and the sampler evaluates the curve at
   * the clip's current source time — so speed, in-point and time remap move
   * the motion the way they move the footage, and a trim or split re-slices
   * the curve instead of stretching it.
   *
   * **`sourceMs` is the stored truth for a `"source"` curve.** `t` is kept on
   * the keyframe (every reader already walks it, and it is what a clip-based
   * curve is placed by), but the gate `normalizeCustomCurves` recomputes it
   * from `sourceMs` — as the keyframe's normalized position over the curve's
   * own source span — and the sampler never reads it for a source curve.
   */
  timeBase?: "clip" | "source";
  curves: {
    property: string;
    keyframes: {
      t: number;
      value: number;
      easing?: string;
      /**
       * Absolute source-media time in ms. Required on every keyframe of a
       * `timeBase: "source"` curve (non-negative, non-decreasing along the
       * curve); ignored on a clip-based one.
       */
      sourceMs?: number;
    }[];
  }[];
  /** Required when a curve drives `wipeProgress`. */
  mask?: { direction: string; softness: number };
  /**
   * What produced these curves, when something other than a hand edit did — an
   * audio bake, a tracker. Typed loosely for the same forward compat `preset`
   * has: a `kind` this build does not know is provenance to show and re-bake
   * from, never something to execute.
   */
  bakedFrom?: {
    kind: string;
    clipId?: string;
    assetId?: string;
    settings?: Record<string, number | string | boolean>;
  };
}

export interface ClipAnimation {
  /** `crypto.randomUUID()` at creation. */
  id: string;
  role: AnimationRole;
  /**
   * An {@link AnimationPresetId}. Typed `string` on purpose: documents saved by
   * a newer client may carry ids this build doesn't know — they parse fine and
   * are skipped at compile time (forward compat). Tool inputs and the UI
   * constrain to the catalog union.
   */
  preset: string;
  /** Animation length in ms. For `"loop"`, the period of one cycle. */
  durationMs: number;
  /**
   * `"in" | "emphasis" | "loop"`: offset from clip start to window start.
   * `"out"`: offset from clip END back to window end (0 = ends exactly at clip
   * end). Default 0. For `"loop"` a negative value is a phase offset: the
   * window opens at clip start and the cycle is counted from `delayMs`, which
   * is how a split keeps a loop mid-cycle on its right half.
   */
  delayMs?: number;
  /** One-based beat within the clip or sequence; sampled against live tempo. */
  beat?: { index: number; scope: "clip" | "sequence"; offsetMs?: number };
  /**
   * Overrides the preset default and every per-segment easing when set.
   * Typed `string` for the same reason `preset` is: it carries the easing
   * grammar (`cubic-bezier(...)`, `spring(...)`) as well as an
   * {@link EasingId}, and an id this build cannot parse eases linearly rather
   * than failing the document. `parseEasing` is the gate.
   */
  easing?: string;
  /** Default true. Disabled animations are kept but not evaluated. */
  enabled?: boolean;
  /** Preset-specific knobs; unknown keys ignored. See the preset catalog. */
  params?: Record<string, number | string | boolean>;
  /**
   * Baked curves for a `"custom"` preset animation — motion written as
   * JavaScript rather than picked from the catalog. See `custom.ts`.
   */
  custom?: CustomClipAnimation;
  /** Typed visual style curves evaluated in the same window as this animation. */
  styleTracks?: AnimationStyleTrack[];
  /** Text content effect evaluated on the animation window. */
  textAnimator?:
    | { kind: "ticker"; from: number; to: number; decimals?: number; padTo?: number; groupSeparator?: string; prefix?: string; suffix?: string }
    | { kind: "scramble"; charset?: string; seed?: number };
  /**
   * Per-unit stagger. When set on a text clip, this animation's
   * transform/opacity curves run once per word, character or line with a
   * per-unit time offset (see `sampleStaggeredAnimations`); effect/mask
   * curves stay block-level. Ignored (block animation) on non-text clips and
   * full-clip presets.
   */
  stagger?: AnimationStagger;
  /** Optional caret drawn after the last revealed typewriter character. */
  caret?: { color: string; widthPx: number; blinkPeriodMs: number };
}

/** A visual property on the clip or one of its identified effects. */
export interface AnimationStyleTrack {
  target: string;
  keyframes: { t: number; value: number | string; easing?: string }[];
}

/**
 * Edge a wipe reveal starts from, in the layer's own (pre-rotation) space:
 * `"up"` is the layer's top edge, `"down"` its bottom edge. The wipe edge
 * rotates with the layer when the clip is rotated.
 */
export type WipeDirection = "left" | "right" | "up" | "down";

/**
 * Union of every preset id in the catalog. Kept in sync with
 * `ANIMATION_PRESETS` in `presets.ts`.
 */
export type AnimationPresetId =
  | "fade"
  | "typewriter"
  | "slide"
  | "pop"
  | "spin"
  | "wipe"
  | "blur"
  | "pulse"
  | "flash"
  | "shake"
  | "bounce"
  | "colorFade"
  | "kenBurns"
  | "float"
  | "breathe"
  | "rotate"
  | "squash"
  | "hueShift"
  | "orbit"
  | "followPath";

/**
 * Every property a curve can drive, as a runtime list so a custom animation's
 * curves can be checked against it (see `custom.ts`).
 *
 * - `offsetX` / `offsetY` — canvas px, added to `transform.position`
 * - `scale` — uniform multiplier on `ClipTransform.scale`
 * - `rotation` — radians, added to `ClipTransform.rotation`
 * - `opacity` — multiplier on the layer's resolved opacity
 * - `wipeProgress` — 0 = fully hidden, 1 = fully revealed (needs a mask)
 *
 * The last three are effect params applied through the compositor's per-layer
 * effect pre-pass. The engine stays pure: they compose into synthesized
 * `ClipEffect`s at the render site (see `resolveAnimatedLayerProps`), matching
 * what the `color.grade` / Gaussian-blur pipeline already applies.
 *
 * - `blur` — added to the layer's blur radius, in source px (identity 0)
 * - `brightness` — added to the grade shader's brightness term, -1..1 (identity 0)
 * - `saturation` — multiplies the grade shader's saturation, 0..4 (identity 1)
 * - `contrast` — multiplies the grade shader's contrast, 0..4 (identity 1)
 * - `hue` — added to the grade shader's hue rotation, degrees (identity 0)
 * - `temperature` — added to the grade's cool→warm term, -1..1 (identity 0)
 * - `tint` — added to the grade's green→magenta term, -1..1 (identity 0)
 *
 * Four channels set an absolute value rather than composing with the clip's:
 *
 * - `positionX` / `positionY` — replace `transform.position`, canvas px
 * - `anchorX` / `anchorY` — replace `transform.anchor`, normalized 0..1
 * - `trimStart` / `trimEnd` — replace the shape's stroked sub-range, 0..1
 *
 * Four drive a `model3d` clip's camera, composing with `model3dStyle.camera`
 * the way the grade channels compose with the clip's effects (D4). They are
 * ignored on every other kind of layer, the way `wipeProgress` is ignored
 * without a mask:
 *
 * - `cameraAzimuth` — added to the orbit azimuth, degrees (identity 0)
 * - `cameraElevation` — added to the orbit elevation, degrees (identity 0)
 * - `cameraZoom` — multiplies the framing distance multiplier (identity 1)
 * - `cameraFov` — added to the camera's field of view, degrees (identity 0)
 *
 * Seven more drive a `free` camera. Each adds onto the authored `position`,
 * `target` or `rollDeg` (identity 0), and `cameraFov` is its lens:
 *
 * - `cameraPosX` / `cameraPosY` / `cameraPosZ` — camera eye, world units
 * - `cameraTargetX` / `cameraTargetY` / `cameraTargetZ` — look-at point, world units
 * - `cameraRoll` — roll around the view axis, degrees
 */
export const ANIMATED_PROPERTIES = [
  "offsetX",
  "offsetY",
  "scale",
  "scaleX",
  "scaleY",
  "rotation",
  "rotationX",
  "rotationY",
  "opacity",
  "wipeProgress",
  "blur",
  "brightness",
  "saturation",
  "contrast",
  "hue",
  "temperature",
  "tint",
  "positionX",
  "positionY",
  "anchorX",
  "anchorY",
  "trimStart",
  "trimEnd",
  "cameraAzimuth",
  "cameraElevation",
  "cameraZoom",
  "cameraFov",
  "cameraPosX",
  "cameraPosY",
  "cameraPosZ",
  "cameraTargetX",
  "cameraTargetY",
  "cameraTargetZ",
  "cameraRoll"
] as const;

export type AnimatedProperty = (typeof ANIMATED_PROPERTIES)[number];

/**
 * How several animations driving one channel combine. The sampler folds by
 * this table rather than by a switch, so a new channel declares its fold here
 * and nowhere else (I3).
 *
 * - `add` — offsets and additive grade terms sum
 * - `multiply` — scale, opacity and multiplicative grade terms multiply
 * - `min` — overlapping wipes keep the smaller progress: more hidden wins
 * - `replace` — the last enabled animation in document order wins; the
 *   validator warns when two replace curves overlap in time
 */
export const ANIMATED_PROPERTY_FOLD: Record<
  AnimatedProperty,
  "add" | "multiply" | "replace" | "min"
> = {
  offsetX: "add",
  offsetY: "add",
  scale: "multiply",
  scaleX: "multiply",
  scaleY: "multiply",
  rotation: "add",
  rotationX: "add",
  rotationY: "add",
  opacity: "multiply",
  wipeProgress: "min",
  blur: "add",
  brightness: "add",
  saturation: "multiply",
  contrast: "multiply",
  hue: "add",
  temperature: "add",
  tint: "add",
  positionX: "replace",
  positionY: "replace",
  anchorX: "replace",
  anchorY: "replace",
  trimStart: "replace",
  trimEnd: "replace",
  cameraAzimuth: "add",
  cameraElevation: "add",
  cameraZoom: "multiply",
  cameraFov: "add",
  cameraPosX: "add",
  cameraPosY: "add",
  cameraPosZ: "add",
  cameraTargetX: "add",
  cameraTargetY: "add",
  cameraTargetZ: "add",
  cameraRoll: "add"
};

/**
 * Which fold pass a channel belongs to when its animation is staggered. A
 * staggered animation's transform and opacity channels run once per unit at
 * that unit's own time; the effect, mask and shape channels stay
 * block-level over the full stagger span, because the compositor applies them
 * to the whole layer. The sampler classifies by this table rather than by a
 * list of its own, so a new channel picks its pass here.
 */
export const ANIMATED_PROPERTY_PASS: Record<
  AnimatedProperty,
  "motion" | "effects"
> = {
  offsetX: "motion",
  offsetY: "motion",
  scale: "motion",
  scaleX: "motion",
  scaleY: "motion",
  rotation: "motion",
  rotationX: "motion",
  rotationY: "motion",
  opacity: "motion",
  wipeProgress: "effects",
  blur: "effects",
  brightness: "effects",
  saturation: "effects",
  contrast: "effects",
  hue: "effects",
  temperature: "effects",
  tint: "effects",
  positionX: "motion",
  positionY: "motion",
  anchorX: "motion",
  anchorY: "motion",
  trimStart: "effects",
  trimEnd: "effects",
  // A camera move applies to the whole 3D layer, never per word, so it folds
  // in the block-level pass with the effect channels.
  cameraAzimuth: "effects",
  cameraElevation: "effects",
  cameraZoom: "effects",
  cameraFov: "effects",
  cameraPosX: "effects",
  cameraPosY: "effects",
  cameraPosZ: "effects",
  cameraTargetX: "effects",
  cameraTargetY: "effects",
  cameraTargetZ: "effects",
  cameraRoll: "effects"
};
