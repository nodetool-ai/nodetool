/**
 * @nodetool-ai/protocol — Screenplay authoring rules
 *
 * What a Director asks a model for, and how its answer becomes a typed
 * {@link Screenplay}: the system prompt, the brief-to-prompt shaping, the JSON
 * schema the structured call is forced into, the parse that assigns ids and
 * clamps the shot list, and the deterministic fallback.
 *
 * Pure, and shared: the `nodetool.creative.Director` node and the storyboard's
 * own direct `generate_text` request both author through this, so a screenplay
 * does not depend on which surface asked for it.
 */

import {
  DEFAULT_BEAT_DURATION_SECONDS,
  cameraPresetIdsSchema
} from "./creative.js";
import type {
  CameraDirection,
  Scene,
  Screenplay,
  Shot,
  StoryboardBeat
} from "./creative.js";
import {
  isNonBlankString,
  isNumber,
  isRecord,
  isString
} from "./predicates.js";

export const DIRECTOR_SYSTEM_PROMPT = [
  "You are a film director. Turn the user's brief into a structured screenplay.",
  "Break the piece into scenes. Give each a slugline in screenplay form",
  "(INT./EXT. LOCATION — TIME) and a lighting note that holds for every shot in",
  "it. Then write the shots, each with a concrete visual action, camera",
  "direction, and the scene_id of exactly one scene you returned. Shots of the",
  "same scene must be consecutive. Apply one consistent style across every",
  "shot. Call the screenplay tool exactly once with the result."
].join(" ");

/** The tool a structured screenplay call is forced into. */
export const SCREENPLAY_TOOL_NAME = "screenplay";
export const SCREENPLAY_TOOL_DESCRIPTION =
  "Submit the finished screenplay with exactly the requested number of shots.";

const str = (value: unknown): string => (isString(value) ? value : "");

const optionalStr = (value: unknown): string | undefined => {
  const s = str(value).trim();
  return s.length > 0 ? s : undefined;
};

const ASPECT_RATIO = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/;

/**
 * Whether `value` is a "W:H" aspect ratio with both sides above zero, such as
 * "16:9" or "2.39:1". Surrounding whitespace is allowed.
 */
export function isAspectRatio(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = ASPECT_RATIO.exec(value.trim());
  return match !== null && Number(match[1]) > 0 && Number(match[2]) > 0;
}

const optionalNumber = (value: unknown): number | undefined => {
  const n = isNumber(value) ? value : Number(value);
  return Number.isFinite(n) ? n : undefined;
};

/** Strip a leading/trailing ```json … ``` fence, if present. */
function stripFences(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(/^```(?:json)?([\s\S]*?)```$/i);
  return match ? match[1].trim() : trimmed;
}

/** Coerce a parsed object, a JSON string, or a fenced JSON block to a record. */
function coerceObject(raw: unknown): Record<string, unknown> {
  if (isRecord(raw)) {
    return raw;
  }
  if (isString(raw)) {
    try {
      const parsed: unknown = JSON.parse(stripFences(raw));
      if (isRecord(parsed)) {
        return parsed;
      }
    } catch {
      // Not valid JSON — fall through to an empty record.
    }
  }
  return {};
}

function coerceCamera(raw: unknown): CameraDirection | undefined {
  if (!isRecord(raw)) return undefined;
  const camera: CameraDirection = {};
  const framing = optionalStr(raw.framing);
  const lens = optionalStr(raw.lens);
  const angle = optionalStr(raw.angle);
  const movement = optionalStr(raw.movement);
  const equipment = optionalStr(raw.equipment);
  if (framing) camera.framing = framing;
  if (lens) camera.lens = lens;
  if (angle) camera.angle = angle;
  if (movement) camera.movement = movement;
  if (equipment) camera.equipment = equipment;
  if (raw.preset_ids !== undefined) {
    camera.preset_ids = cameraPresetIdsSchema.parse(raw.preset_ids);
  }
  return Object.keys(camera).length > 0 ? camera : undefined;
}

function coerceShot(raw: unknown, index: number): Shot {
  const obj = isRecord(raw) ? raw : {};
  const shot: Shot = {
    type: "shot",
    id: `shot-${index}`,
    index,
    action: str(obj.action),
    status: "planned"
  };
  const slug = optionalStr(obj.slug);
  if (slug) shot.slug = slug;
  // The model's own scene id. parseScreenplay rewrites it to the assigned
  // `scene-N`; nothing else calls coerceShot with a foreign id.
  const sceneId = optionalStr(obj.scene_id);
  if (sceneId) shot.scene_id = sceneId;
  if (obj.look_preset_ids !== undefined) {
    shot.look_preset_ids = cameraPresetIdsSchema.parse(obj.look_preset_ids);
  }
  const camera = coerceCamera(obj.camera);
  if (camera) shot.camera = camera;
  const motion = optionalStr(obj.motion);
  if (motion) shot.motion = motion;
  const dialogue = optionalStr(obj.dialogue);
  if (dialogue) shot.dialogue = dialogue;
  const narration = optionalStr(obj.narration);
  if (narration) shot.narration = narration;
  const duration = optionalNumber(obj.duration_seconds);
  if (duration !== undefined) shot.duration_seconds = duration;
  return shot;
}

/**
 * Coerce the returned scene list, assigning `scene-N` ids the way shots get
 * `shot-N`, and report where each model-supplied id landed so the shots can be
 * remapped onto it. Model ids never reach a stored document.
 */
function coerceScenes(raw: unknown): {
  scenes: Scene[];
  assigned: Map<string, string>;
} {
  const assigned = new Map<string, string>();
  if (!Array.isArray(raw)) return { scenes: [], assigned };
  const scenes = raw.map((entry, index) => {
    const obj = isRecord(entry) ? entry : {};
    const id = `scene-${index}`;
    const modelId = optionalStr(obj.id);
    // First writer wins, so two scenes sharing one id cannot steal each
    // other's shots.
    if (modelId && !assigned.has(modelId)) assigned.set(modelId, id);
    const scene: Scene = { type: "scene", id, slugline: str(obj.slugline) };
    const lighting = optionalStr(obj.lighting);
    if (lighting) scene.lighting = lighting;
    return scene;
  });
  return { scenes, assigned };
}

/**
 * Rewrite each shot's model-supplied `scene_id` to the assigned `scene-N`.
 *
 * A shot naming a scene that was not returned inherits the scene of the shot
 * before it (the first shot falls to the first returned scene) instead of
 * losing its id. § 7.7.3 requires the shots of a scene to be contiguous in
 * `index`: extending the run above keeps that, where an unscened shot in the
 * middle would split its scene in two. With no scenes returned at all there is
 * nothing to name, so the id is dropped and the shots read as legacy.
 */
function resolveSceneIds(
  shots: Shot[],
  scenes: Scene[],
  assigned: Map<string, string>
): void {
  let previous: string | undefined = scenes[0]?.id;
  for (const shot of shots) {
    const mapped = shot.scene_id ? assigned.get(shot.scene_id) : undefined;
    const resolved: string | undefined = mapped ?? previous;
    if (resolved) {
      shot.scene_id = resolved;
      previous = resolved;
    } else {
      delete shot.scene_id;
    }
  }
}

/** Clamp a requested shot count to what the Director accepts (1–20). */
export function clampShotCount(value: unknown): number {
  const isRequest = isNumber(value) || isNonBlankString(value);
  const n = isRequest ? Math.floor(Number(value)) : Number.NaN;
  if (!Number.isFinite(n)) return 5;
  return Math.max(1, Math.min(20, n));
}

/**
 * Coerce raw model output (a parsed object, a JSON string, or a fenced ```json
 * block) into a validated {@link Screenplay}: assign ids, default missing
 * fields, clamp the shot list to `shotCount`, and stamp every shot with
 * `status: "planned"` and a sequential `index`.
 */
export function parseScreenplay(
  raw: unknown,
  opts: {
    shotCount: number;
    title?: string;
    aspectRatio?: string;
    genre?: string;
  }
): Screenplay {
  const obj = coerceObject(raw);
  const shotCount = Math.max(0, Math.floor(opts.shotCount));
  const rawShots = Array.isArray(obj.shots) ? obj.shots : [];
  const shots = rawShots
    .slice(0, shotCount)
    .map((rawShot, i) => coerceShot(rawShot, i));
  const { scenes, assigned } = coerceScenes(obj.scenes);
  resolveSceneIds(shots, scenes, assigned);

  const screenplay: Screenplay = {
    type: "screenplay",
    id: "screenplay-1",
    title: optionalStr(obj.title) ?? opts.title ?? "Untitled Screenplay",
    // A model is told the ratio and may echo it, but a value that is not one
    // (the fake provider's "fake") must not replace the one it was given.
    aspect_ratio: isAspectRatio(obj.aspect_ratio)
      ? obj.aspect_ratio.trim()
      : (opts.aspectRatio ?? "16:9"),
    shots
  };
  const logline = optionalStr(obj.logline);
  if (logline) screenplay.logline = logline;
  const styleBible = optionalStr(obj.style_bible);
  if (styleBible) screenplay.style_bible = styleBible;
  const narration = optionalStr(obj.narration);
  if (narration) screenplay.narration = narration;
  const musicPrompt = optionalStr(obj.music_prompt);
  if (musicPrompt) screenplay.music_prompt = musicPrompt;
  // Genre is an input, so the caller's value stands unless the payload already
  // carries one — which is the round-trip case (toScreenplay on a stored
  // screenplay), not a Director answer.
  const genre = optionalStr(obj.genre) ?? optionalStr(opts.genre);
  if (genre) screenplay.genre = genre;
  if (scenes.length > 0) screenplay.scenes = scenes;
  return screenplay;
}

const FALLBACK_FRAMINGS = ["establishing wide", "medium", "close-up"];
const FALLBACK_SCENE_ID = "scene-0";

/**
 * Deterministic screenplay used when the model returns no usable screenplay
 * tool call (e.g. providers without tool support and the fake e2e provider).
 * Mirrors DataGenerator's synthetic-rows fallback: the pipeline keeps flowing
 * with placeholder shots derived from the brief instead of failing the run.
 * Real provider errors still throw — this only covers an empty/unusable result.
 */
export function fallbackScreenplay(opts: {
  brief: string;
  style: string;
  shotCount: number;
  aspectRatio: string;
}): Screenplay {
  const brief = opts.brief.trim() || "Untitled film";
  const style = opts.style.trim();
  const shotCount = Math.max(1, Math.floor(opts.shotCount));
  const shots = Array.from({ length: shotCount }, (_, i) =>
    coerceShot(
      {
        slug: `Shot ${i + 1}`,
        action: `${brief} — beat ${i + 1} of ${shotCount}`,
        camera: { framing: FALLBACK_FRAMINGS[i % FALLBACK_FRAMINGS.length] },
        motion: "slow push in",
        scene_id: FALLBACK_SCENE_ID
      },
      i
    )
  );
  const title = brief.length > 60 ? `${brief.slice(0, 60)}…` : brief;
  const screenplay: Screenplay = {
    type: "screenplay",
    id: "screenplay-1",
    title,
    aspect_ratio: opts.aspectRatio,
    shots,
    // One scene holding every shot, so the deterministic path satisfies the
    // same contract as a parsed answer. The brief names no location, so the
    // slugline names the piece rather than inventing an INT./EXT. line.
    scenes: [{ type: "scene", id: FALLBACK_SCENE_ID, slugline: title }],
    narration: brief
  };
  if (style) {
    screenplay.style_bible = style;
    screenplay.music_prompt = `instrumental score to match: ${style}`;
  }
  return screenplay;
}

/** Coerce any screenplay-shaped input to a {@link Screenplay}, keeping its shots. */
export function toScreenplay(raw: unknown): Screenplay {
  const obj = coerceObject(raw);
  const shotCount = Array.isArray(obj.shots) ? obj.shots.length : 0;
  return parseScreenplay(obj, { shotCount });
}

/**
 * The JSON schema the screenplay tool call is validated against.
 *
 * The shot count is contracted, so `shots` is pinned to it. No scene count is,
 * so `scenes` only has to be non-empty — how many scenes a brief wants is the
 * director's call.
 *
 * One rule this cannot carry: that every `shot.scene_id` names a returned
 * scene. JSON Schema has no cross-reference between sibling arrays, and the
 * `$data` extension that would come closest is not accepted by the providers'
 * structured-output validators. {@link parseScreenplay} enforces it instead.
 */
export function buildScreenplaySchema(
  shotCount: number
): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    required: ["title", "scenes", "shots"],
    properties: {
      title: { type: "string" },
      logline: { type: "string" },
      style_bible: { type: "string" },
      aspect_ratio: { type: "string" },
      narration: { type: "string" },
      music_prompt: { type: "string" },
      scenes: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "slugline"],
          properties: {
            id: { type: "string" },
            slugline: { type: "string" },
            lighting: { type: "string" }
          }
        }
      },
      shots: {
        type: "array",
        minItems: shotCount,
        maxItems: shotCount,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["scene_id", "action"],
          properties: {
            scene_id: { type: "string" },
            slug: { type: "string" },
            action: { type: "string" },
            motion: { type: "string" },
            dialogue: { type: "string" },
            narration: { type: "string" },
            duration_seconds: { type: "number" },
            look_preset_ids: {
              type: "array",
              items: { type: "string" },
              maxItems: 3
            },
            camera: {
              type: "object",
              additionalProperties: false,
              properties: {
                framing: { type: "string" },
                lens: { type: "string" },
                angle: { type: "string" },
                movement: { type: "string" },
                preset_ids: { type: "array", items: { type: "string" }, maxItems: 3 },
                equipment: { type: "string" }
              }
            }
          }
        }
      }
    }
  };
}

/**
 * The user turn: the brief, the genre, the style, and what the shot list must
 * contain.
 *
 * `genre` is a trailing optional argument rather than an options object because
 * both call sites — the Director node and the storyboard's direct
 * `generate_text` request — pass positionally and are owned elsewhere.
 */
export function buildDirectorPrompt(
  brief: string,
  style: string,
  shotCount: number,
  aspectRatio: string,
  genre?: string
): string {
  const lines = [
    `Brief:\n${brief}`,
    genre?.trim()
      ? `Genre:\n${genre.trim()} — let its tone, pacing and framing carry the piece.`
      : "",
    style.trim() ? `Style:\n${style}` : "",
    `Produce exactly ${shotCount} shots for a ${aspectRatio} piece.`,
    "Group them into scenes. Give each scene an id, a slugline and a lighting note, and give every shot the scene_id of the one scene it belongs to.",
    "Give each shot a concrete visual action and camera direction, and set a style_bible describing the palette, light, lens, and texture applied to all shots."
  ];
  return lines.filter((line) => line.length > 0).join("\n\n");
}

// ---------------------------------------------------------------------------
// Beat sheet authoring (Idea -> Beat Sheet -> Storyboard)
// ---------------------------------------------------------------------------

export const BEAT_SHEET_SYSTEM_PROMPT = [
  "You are a film director outlining a concise beat sheet from the user's brief.",
  "Return a short title and exactly the requested number of beats in chronological order.",
  "Give each beat a 1-2 word structural label (such as Hook, Setup, Turn, Break, Spill, Flood, Climax, Resolution, Loop),",
  "one concrete visual sentence naming any listed cast, location, prop or style references verbatim,",
  "and a target duration_seconds.",
  "Call the beat_sheet tool exactly once with the result."
].join(" ");

/** The tool a structured beat sheet call is forced into. */
export const BEAT_SHEET_TOOL_NAME = "beat_sheet";
export const BEAT_SHEET_TOOL_DESCRIPTION =
  "Submit the beat sheet with a title and exactly the requested number of beats.";

const FALLBACK_BEAT_LABELS = [
  "Hook",
  "Setup",
  "Turn",
  "Build",
  "Climax",
  "Resolution"
];

export interface ParsedBeatSheet {
  title: string;
  beats: StoryboardBeat[];
}

export function buildBeatSheetSchema(
  beatCount: number
): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    required: ["title", "beats"],
    properties: {
      title: { type: "string" },
      beats: {
        type: "array",
        minItems: beatCount,
        maxItems: beatCount,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["label", "line"],
          properties: {
            label: { type: "string" },
            line: { type: "string" },
            duration_seconds: { type: "number" }
          }
        }
      }
    }
  };
}

export function buildBeatSheetPrompt(
  brief: string,
  style: string,
  beatCount: number,
  aspectRatio: string,
  genre?: string
): string {
  const lines = [
    `Brief:\n${brief}`,
    genre?.trim()
      ? `Genre:\n${genre.trim()} — let its pacing and structure guide the beats.`
      : "",
    style.trim() ? `Style:\n${style}` : "",
    `Outline exactly ${beatCount} beats for a ${aspectRatio} piece.`,
    "Keep each beat to one concrete visual sentence and a short structural label (Hook, Setup, Break, Reveal, Loop, etc.)."
  ];
  return lines.filter((line) => line.length > 0).join("\n\n");
}

export function parseBeatSheet(
  raw: unknown,
  opts: { beatCount: number; title?: string }
): ParsedBeatSheet {
  const obj = coerceObject(raw);
  const beatCount = Math.max(0, Math.floor(opts.beatCount));
  const rawBeats = Array.isArray(obj.beats) ? obj.beats : [];
  const beats: StoryboardBeat[] = [];
  for (let i = 0; i < Math.min(rawBeats.length, beatCount); i++) {
    const entry = isRecord(rawBeats[i]) ? rawBeats[i] : {};
    const line = str(entry.line).trim();
    if (!line) {
      continue;
    }
    const label =
      optionalStr(entry.label) ??
      FALLBACK_BEAT_LABELS[i % FALLBACK_BEAT_LABELS.length];
    const duration = optionalNumber(entry.duration_seconds);
    beats.push({
      id: `beat-${i}`,
      label,
      line,
      duration_seconds:
        duration !== undefined && duration > 0
          ? Math.round(duration * 10) / 10
          : DEFAULT_BEAT_DURATION_SECONDS
    });
  }
  return {
    title: optionalStr(obj.title) ?? opts.title ?? "Untitled Beat Sheet",
    beats
  };
}

export function fallbackBeatSheet(opts: {
  brief: string;
  beatCount: number;
}): ParsedBeatSheet {
  const brief = opts.brief.trim() || "Untitled film";
  const beatCount = Math.max(1, Math.floor(opts.beatCount));
  const title = brief.length > 60 ? `${brief.slice(0, 60)}…` : brief;
  const beats: StoryboardBeat[] = Array.from({ length: beatCount }, (_, i) => ({
    id: `beat-${i}`,
    label: FALLBACK_BEAT_LABELS[i % FALLBACK_BEAT_LABELS.length],
    line: `${brief} — beat ${i + 1} of ${beatCount}`,
    duration_seconds: DEFAULT_BEAT_DURATION_SECONDS
  }));
  return { title, beats };
}

/**
 * Link beats to generated shots after turning a beat sheet into a storyboard.
 * Preserves any existing `shot_id` that still exists in `shots`, and pairs the
 * rest by order so every beat stays connected to its shot on the board.
 */
export function linkBeatsToShots(
  beats: readonly StoryboardBeat[],
  shots: readonly Pick<Shot, "id">[]
): StoryboardBeat[] {
  if (beats.length === 0 || shots.length === 0) {
    return [...beats];
  }
  const shotIds = new Set(shots.map((shot) => shot.id));
  let changed = false;
  const next = beats.map((beat, index) => {
    if (beat.shot_id && shotIds.has(beat.shot_id)) {
      return beat;
    }
    const paired = shots[index]?.id ?? null;
    if (paired === (beat.shot_id ?? null)) {
      return beat;
    }
    changed = true;
    return { ...beat, shot_id: paired };
  });
  return changed ? next : [...beats];
}
