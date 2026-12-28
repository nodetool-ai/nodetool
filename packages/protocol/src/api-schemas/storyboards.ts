import { z } from "zod";
import { strictSchema } from "./strict-schema.js";
import { documentMutationId, editingInstanceId } from "./sync.js";
import { superRefineRule } from "./schema-rule.js";
import { rule } from "../schema-rules/registry.js";
import { hasAnyField, someFieldSet } from "../schema-rules/common.js";
import { cameraFromSentence, screenplayReferences, shotGraphicsElements } from "../schema-rules/storyboards.js";
import { cameraPresetIdsSchema } from "../creative.js";
import type { Screenplay, Shot, StoryboardBeat } from "../creative.js";
import { SCENE_CLIP_MAX_SHOTS } from "../one-take.js";
import {
  creativeContext,
  productionRequirement,
  productionTakeMetadata
} from "../production-authoring.js";
import {
  isNonEmptyString,
  isNumber,
  isRecord,
  isString
} from "../predicates.js";

// ── Shot / screenplay ───────────────────────────────────────────────────────
// Mirrors the interfaces in `creative.ts`. Loose objects: the shapes evolve
// with the Director agent, and the storyboard document is a client-owned
// payload — the schema pins the structural keys and lets the rest travel.

const mediaRef = z
  .object({
    ...productionTakeMetadata.shape,
    type: z.string(),
    uri: z.string().optional(),
    asset_id: z.string().nullable().optional()
  })
  .passthrough();

// Mirrors `ClipComposition` in `clip-edits.ts`: what a composed clip was built from.
export const clipComposition = z.object({
  base_asset_id: z.string().min(1),
  edit_ids: z.array(z.string().min(1))
});

// Mirrors `ClipVersion`: a rendered clip that can say which take it came from.
const clipVersionRef = mediaRef.extend({
  composed_from: clipComposition.optional(),
  take: z
    .object({
      id: z.string(),
      from_asset_id: z.string(),
      note_ids: z.array(z.string()),
      still_asset_id: z.string().optional(),
      direction: z.string()
    })
    .passthrough()
    .optional(),
  covers: z
    .array(
      z.object({
        shot_id: z.string(),
        start_seconds: z.number(),
        end_seconds: z.number()
      })
    )
    .optional(),
  waits_for_pick: z.boolean().optional()
});

const shotModelRef = z.object({
  id: z.string(),
  provider: z.string(),
  name: z.string().optional()
});

// Mirrors `ClipEdit` in `clip-edits.ts`: a repair of a time range in a clip.
export const clipEditMark = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("stroke"),
    points: z.array(z.tuple([z.number(), z.number()])),
    text: z.string().optional()
  }),
  z.object({
    kind: z.literal("note"),
    x: z.number(),
    y: z.number(),
    text: z.string()
  })
]);
// Mirrors `TakeNote` in `clip-takes.ts`.
export const takeNote = z
  .object({
    id: z.string(),
    take_asset_id: z.string(),
    seconds: z.number().min(0),
    text: z.string(),
    marks: z.array(clipEditMark),
    created_by: z.enum(["user", "agent"])
  })
  .passthrough();
export const clipEdit = z
  .object({
    id: z.string(),
    base_asset_id: z.string(),
    start_seconds: z.number().min(0),
    end_seconds: z.number().positive(),
    frame_seconds: z.number().min(0),
    comment: z.string(),
    marks: z.array(clipEditMark),
    instruction: z.string().optional(),
    frame_asset_id: z.string().nullable().optional(),
    send_frame: z.boolean().optional(),
    model: shotModelRef.optional(),
    source_asset_id: z.string().optional(),
    result_asset_id: z.string().nullable().optional(),
    status: z.enum(["open", "rendering", "ready", "kept", "failed"]),
    failure_reason: z.string().optional(),
    source_edit_ids: z.array(z.string()).optional(),
    run: z
      .object({
        request_id: z.string(),
        started_at: z.string(),
        source_asset_id: z.string().optional(),
        source_edit_ids: z.array(z.string()),
        slice_seconds: z.number().positive(),
        offset_seconds: z.number().min(0),
        range_seconds: z.number().positive(),
        raw_asset_id: z.string().optional()
      })
      .passthrough()
      .optional(),
    created_by: z.enum(["user", "agent"])
  })
  .passthrough();

/** Authored box of an element, normalized to the canvas (top-left origin). Values may leave 0..1 to bleed off an edge. */
export const graphicsFrame = z.object({
  box: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  fit: z.enum(["contain", "cover"]).optional(),
  align: z.object({
    x: z.enum(["start", "center", "end"]).optional(),
    y: z.enum(["start", "center", "end"]).optional()
  }).optional(),
  clip: z.boolean().optional()
});
/** Default type style of a text element. `size` is a fraction of the canvas width. */
export const graphicsTypography = z.object({
  size: z.number().positive().optional(),
  weight: z.union([z.literal(400), z.literal(500), z.literal(600), z.literal(700)]).optional(),
  align: z.enum(["left", "center", "right"]).optional(),
  maxLines: z.number().int().positive().optional()
});
/** Properties agents may not change from the authored placement. */
export const graphicsLock = z.array(z.enum(["position", "scale", "crop"]));
/** Maximum deviation from the scaffold baseline: x, y as canvas fractions, scale as a ratio. */
export const graphicsLimits = z.object({
  x: z.number().nonnegative().optional(),
  y: z.number().nonnegative().optional(),
  scale: z.number().nonnegative().optional()
});

/** Template-owned shape style. A brand-color binding still decides the fill. `strokeWidth` is a fraction of the canvas width, `cornerRadius` is in normalized shape units. */
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const graphicsShapeStyle = z.object({
  fill: hexColor.optional(),
  stroke: hexColor.optional(),
  strokeWidth: z.number().positive().optional(),
  cornerRadius: z.number().nonnegative().optional()
});

/**
 * How a template fills an asset element when its optional input is empty: an
 * image generated from `prompt`. `{inputId}` placeholders take the text of that
 * input, or the hex value of a color input.
 */
export const graphicsFallback = z.object({
  prompt: z.string().trim().min(1)
});

export const storyboardShotGraphicsElement = z
  .object({
    id: z.string(),
    kind: z.enum(["text", "asset", "shape"]),
    role: z
      .enum([
        "headline",
        "subhead",
        "price",
        "badge",
        "cta",
        "logo",
        "product",
        "decorative"
      ])
      .optional(),
    text: z.string().optional(),
    asset_id: z.string().optional(),
    entity_id: z.string().optional(),
    protected_input_id: z.string().optional(),
    direction: z.string().optional(),
    frame: graphicsFrame.optional(),
    typography: graphicsTypography.optional(),
    lock: graphicsLock.optional(),
    limits: graphicsLimits.optional(),
    style: graphicsShapeStyle.optional()
  })
  .passthrough();

export const storyboardShotGraphics = z
  .object({
    mode: z
      .enum(["none", "overlay", "graphics_first", "hybrid"])
      .optional(),
    direction: z.string().optional(),
    elements: z.array(storyboardShotGraphicsElement).optional(),
    review_rules: z.array(z.string()).optional()
  })
  .passthrough()
  .check(superRefineRule(shotGraphicsElements));

const storyboardTransitionIntent = z
  .object({
    from_shot_id: z.string(),
    to_shot_id: z.string(),
    direction: z.string().optional()
  })
  .passthrough();

const storyboardContinuityIntent = z
  .object({
    id: z.string(),
    shot_ids: z.array(z.string()),
    direction: z.string()
  })
  .passthrough();

export const storyboardMotionDesign = z
  .object({
    direction: z.string().optional(),
    transitions: z.array(storyboardTransitionIntent).optional(),
    continuities: z.array(storyboardContinuityIntent).optional()
  })
  .passthrough();

export const storyboardShot = z
  .object({
    type: z.literal("shot"),
    id: z.string(),
    index: z.number(),
    action: z.string(),
    look_preset_ids: cameraPresetIdsSchema.optional(),
    status: z.string(),
    /** Why the last render failed, while `status` is "failed". */
    failure_reason: z.string().optional(),
    slug: z.string().optional(),
    motion: z.string().optional(),
    /** The picture the shot ends on; a one-take step's "End:". */
    end_state: z.string().optional(),
    /** What is heard in the shot; a one-take audio cue. */
    sound: z.string().optional(),
    // A one-sentence camera string (written by agents and older imports) is
    // read as the structured direction instead of failing the whole board.
    // Explicit null is preserved to stay aligned with native Markdown and cores.
    camera: z.preprocess(
      rule(cameraFromSentence),
      z.object({
        framing: z.string().optional(),
        lens: z.string().optional(),
        angle: z.string().optional(),
        movement: z.string().optional(),
        equipment: z.string().optional(),
        preset_ids: cameraPresetIdsSchema.optional()
      }).passthrough().nullable().optional()
    ),
    graphics: storyboardShotGraphics.optional(),
    duration_seconds: z.number().optional(),
    keyframe: mediaRef.nullable().optional(),
    clip: clipVersionRef.nullable().optional(),
    keyframe_versions: z.array(mediaRef).optional(),
    clip_versions: z.array(clipVersionRef).optional(),
    /** Repairs of time ranges in this shot's rendered clips. */
    clip_edits: z.array(clipEdit).optional(),
    /** What to change in a next take, on moments of this shot's takes. */
    take_notes: z.array(takeNote).optional(),
    still_model: shotModelRef.optional(),
    clip_model: shotModelRef.optional(),
    /** Ordered ids of the linked script's lines this shot covers. */
    script_line_ids: z.array(z.string()).optional(),
    /** Linked line texts as last projected, joined "\n" — drift only. */
    script_text_snapshot: z.string().optional(),
    duration_source: z.enum(["audio", "manual"]).optional(),
    /** Animate a still, generate from text, or use entity reference images. */
    render_mode: z.enum(["keyframe", "direct", "reference"]).optional(),
    /** The scene this shot belongs to. Absent on legacy, unscened shots. */
    scene_id: z.string().optional(),
    /** Optional production requirements reviewed before generation. */
    production: productionRequirement.optional()
  })
  .passthrough();
export type StoryboardShot = z.infer<typeof storyboardShot>;

export const storyboardScene = z
  .object({
    type: z.literal("scene"),
    id: z.string(),
    /** "INT. SOPHIA'S FLAT - HALLWAY - EARLY MORNING". */
    slugline: z.string(),
    lighting: z.string().optional(),
    /** The act this scene belongs to. Absent on a board without acts. */
    act_id: z.string().optional()
  })
  .passthrough();
export type StoryboardScene = z.infer<typeof storyboardScene>;

export const storyboardAct = z
  .object({
    type: z.literal("act"),
    id: z.string(),
    /** "Act I (Exposition)". */
    title: z.string(),
    objective: z.string().optional()
  })
  .passthrough();
export type StoryboardActSchema = z.infer<typeof storyboardAct>;

export const storyboardScreenplay = z
  .object({
    type: z.literal("screenplay"),
    id: z.string(),
    title: z.string(),
    shots: z.array(storyboardShot),
    /** The linked script resource, when this board's words come from one. */
    script_id: z.string().nullable().optional(),
    /** The board's genre as it stood when this screenplay was directed. */
    genre: z.string().optional(),
    /** Whole-board motion-design direction, including cross-shot intent. */
    motion_design: storyboardMotionDesign.optional(),
    /** The authoritative scene list. Order is derived from `shot.index`. */
    scenes: z.array(storyboardScene).optional(),
    /** The acts. Order is derived from each act's first scene. */
    acts: z.array(storyboardAct).optional()
  })
  .passthrough()
  .check(superRefineRule(screenplayReferences));
export type StoryboardScreenplay = z.infer<typeof storyboardScreenplay>;

// ── Normalization ───────────────────────────────────────────────────────────
// The agent tool surface speaks camelCase (`durationSeconds`), the persisted
// wire shape speaks snake_case (`duration_seconds`), and an agent supplies
// neither ids nor indexes. This is the one place that converts between them and
// fills in what the save requires, so a screenplay that reaches the store is a
// screenplay the server accepts. Every `ui_storyboard_*` write path and the
// headless eval bridge call it.

/** Tool-surface shot key → wire key. */
const SHOT_KEY_ALIASES: Readonly<Record<string, string>> = {
  durationSeconds: "duration_seconds",
  entityIds: "entity_ids",
  locationId: "location_id",
  keyframeVersions: "keyframe_versions",
  clipVersions: "clip_versions",
  costEstimate: "cost_estimate",
  scriptLineIds: "script_line_ids",
  scriptTextSnapshot: "script_text_snapshot",
  durationSource: "duration_source",
  renderMode: "render_mode",
  sceneId: "scene_id",
  endState: "end_state"
};

/** Tool-surface scene key → wire key. */
const SCENE_KEY_ALIASES: Readonly<Record<string, string>> = {
  actId: "act_id"
};

/** Tool-surface screenplay key → wire key. `style` is the Director's alias. */
const SCREENPLAY_KEY_ALIASES: Readonly<Record<string, string>> = {
  styleBible: "style_bible",
  style: "style_bible",
  aspectRatio: "aspect_ratio",
  musicPrompt: "music_prompt",
  entityIds: "entity_ids",
  scriptId: "script_id",
  motionDesign: "motion_design",
  createdAt: "created_at",
  updatedAt: "updated_at"
};

const DEFAULT_SHOT_STATUS = "planned";

/** Move each alias onto its wire key. An explicit wire key always wins. */
function applyAliases(
  source: Record<string, unknown>,
  aliases: Readonly<Record<string, string>>
) {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    const wireKey = aliases[key] ?? key;
    if (wireKey !== key && source[wireKey] !== undefined) {
      continue;
    }
    if (value !== undefined) {
      out[wireKey] = value;
    }
  }
  return out;
}

/** Options every normalizer takes. */
interface StoryboardNormalizeOptions {
  /** Mints an id for a screenplay or shot that arrives without one. */
  generateId?: () => string;
}

let idCounter = 0;
const fallbackId = (): string => {
  idCounter += 1;
  return `sb_${Date.now().toString(36)}_${idCounter.toString(36)}`;
};

/**
 * Normalize one agent-supplied shot into the wire shape: camelCase keys become
 * snake_case, `type`/`id`/`index`/`status` are filled in. `action` is the one
 * field nothing can derive — a shot without it throws, naming its position.
 */
export function normalizeStoryboardShot(
  input: unknown,
  index: number,
  options: StoryboardNormalizeOptions = {}
): Shot {
  const newId = options.generateId ?? fallbackId;
  if (!isRecord(input)) {
    throw new Error(`Shot at position ${index} must be an object.`);
  }
  const shot = applyAliases(input, SHOT_KEY_ALIASES);
  const slug = isString(shot.slug) ? shot.slug : undefined;
  const label = slug ? `${index} ("${slug}")` : `${index}`;
  if (!isString(shot.action) || shot.action.trim() === "") {
    throw new Error(
      `Shot at position ${label} needs a non-empty \`action\` — the concrete visual to render.`
    );
  }
  // SAFETY: `status` comes off the wire as a bare string, and the spread
  // carries the record's untyped extras; typing this honestly means giving
  // `storyboardShot` a `ShotStatus` enum and dropping the passthrough, which
  // changes what the save accepts.
  return {
    ...shot,
    type: "shot",
    id: isNonEmptyString(shot.id) ? shot.id : newId(),
    index: isNumber(shot.index) ? shot.index : index,
    status: isString(shot.status) ? shot.status : DEFAULT_SHOT_STATUS
  } as unknown as Shot;
}

/**
 * Normalize one agent-supplied scene into the wire shape: `type` and `id` are
 * filled in. Unlike a shot's `action`, a missing `slugline` does not throw — the
 * CSV import path names an unrecognised scene value `Scene N`, and a scene the
 * agent under-specified is still a usable grouping, so the same fallback applies
 * here.
 */
export function normalizeStoryboardScene(
  input: unknown,
  index: number,
  options: StoryboardNormalizeOptions = {}
): StoryboardScene {
  const newId = options.generateId ?? fallbackId;
  if (!isRecord(input)) {
    throw new Error(`Scene at position ${index} must be an object.`);
  }
  const scene = applyAliases(input, SCENE_KEY_ALIASES);
  const slugline =
    isString(scene.slugline) && scene.slugline.trim() !== ""
      ? scene.slugline
      : `Scene ${index + 1}`;
  return {
    ...scene,
    type: "scene",
    id: isNonEmptyString(scene.id) ? scene.id : newId(),
    slugline
  };
}

/**
 * Normalize one agent-supplied act into the wire shape: `type` and `id` are
 * filled in, and a missing title reads as `Act N`.
 */
export function normalizeStoryboardAct(
  input: unknown,
  index: number,
  options: StoryboardNormalizeOptions = {}
): StoryboardActSchema {
  const newId = options.generateId ?? fallbackId;
  if (!isRecord(input)) {
    throw new Error(`Act at position ${index} must be an object.`);
  }
  const title =
    isString(input.title) && input.title.trim() !== ""
      ? input.title
      : `Act ${index + 1}`;
  return {
    ...input,
    type: "act",
    id: isNonEmptyString(input.id) ? input.id : newId(),
    title
  };
}

/**
 * Normalize an agent-supplied screenplay into the exact shape the storyboard
 * save accepts, then validate it against {@link storyboardScreenplay} — the
 * schema `storyboards.update` uses. Throws with the failing paths when the
 * result still does not validate, so an unsavable screenplay never reaches the
 * store.
 */
export function normalizeStoryboardScreenplay(
  input: unknown,
  options: StoryboardNormalizeOptions = {}
): Screenplay {
  const newId = options.generateId ?? fallbackId;
  if (!isRecord(input)) {
    throw new Error(
      "`screenplay` must be a Screenplay object ({ type: 'screenplay', title, shots: [...] })."
    );
  }
  if (!Array.isArray(input.shots)) {
    throw new Error(
      "`screenplay.shots` must be an array of shots, each with an `action`."
    );
  }
  const play = applyAliases(input, SCREENPLAY_KEY_ALIASES);
  const candidate: Record<string, unknown> = {
    ...play,
    type: "screenplay",
    id: isNonEmptyString(play.id) ? play.id : newId(),
    title: isString(play.title) ? play.title : "",
    shots: (play.shots as unknown[]).map((shot, index) =>
      normalizeStoryboardShot(shot, index, options)
    )
  };
  // Only overwrite `scenes` when the payload carried one, so a screenplay
  // without scenes stays without the key rather than gaining an empty one.
  if (Array.isArray(play.scenes)) {
    candidate.scenes = (play.scenes as unknown[]).map((scene, index) =>
      normalizeStoryboardScene(scene, index, options)
    );
  }
  if (Array.isArray(play.acts)) {
    candidate.acts = (play.acts as unknown[]).map((act, index) =>
      normalizeStoryboardAct(act, index, options)
    );
  }
  const parsed = storyboardScreenplay.safeParse(candidate);
  if (!parsed.success) {
    const paths = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "screenplay"}: ${issue.message}`)
      .join("; ");
    throw new Error(`\`screenplay\` is not savable — ${paths}`);
  }
  // SAFETY: the schema's passthrough output types `shots` as `StoryboardShot`
  // (whose `status` is a bare string), not `Shot` — same gap as
  // `normalizeStoryboardShot`.
  return parsed.data as unknown as Screenplay;
}

/** A model selection (language/image/video) as the pickers emit it. */
const modelSelection = z
  .object({
    type: z.string(),
    id: z.string(),
    provider: z.string(),
    name: z.string().optional()
  })
  .passthrough();

// ── Document ────────────────────────────────────────────────────────────────

export const storyboardBeat = z
  .object({
    id: z.string().min(1),
    label: z.string(),
    line: z.string(),
    duration_seconds: z.number().positive().optional(),
    entity_ids: z.array(z.string()).optional(),
    shot_id: z.string().nullable().optional()
  })
  .passthrough();
export type StoryboardBeatSchema = z.infer<typeof storyboardBeat>;

const BEAT_KEY_ALIASES: Readonly<Record<string, string>> = {
  durationSeconds: "duration_seconds",
  entityIds: "entity_ids",
  shotId: "shot_id"
};

/**
 * Normalize one agent- or UI-supplied beat into the wire shape: camelCase keys
 * become snake_case and missing `id` / `label` values are filled in.
 */
export function normalizeStoryboardBeat(
  input: unknown,
  index: number,
  options: StoryboardNormalizeOptions = {}
): StoryboardBeat {
  const newId = options.generateId ?? fallbackId;
  if (!isRecord(input)) {
    throw new Error(`Beat at position ${index} must be an object.`);
  }
  const beat = applyAliases(input, BEAT_KEY_ALIASES);
  const line = isString(beat.line) ? beat.line.trim() : "";
  if (!line) {
    throw new Error(
      `Beat at position ${index} needs a non-empty \`line\` describing what happens.`
    );
  }
  const label =
    isString(beat.label) && beat.label.trim() !== ""
      ? beat.label.trim()
      : `Beat ${index + 1}`;
  const out: StoryboardBeat = {
    id: isNonEmptyString(beat.id) ? beat.id.trim() : newId(),
    label,
    line
  };
  if (
    isNumber(beat.duration_seconds) &&
    Number.isFinite(beat.duration_seconds) &&
    beat.duration_seconds > 0
  ) {
    out.duration_seconds = beat.duration_seconds;
  }
  if (Array.isArray(beat.entity_ids)) {
    const ids = beat.entity_ids
      .filter((v): v is string => isNonEmptyString(v))
      .map((v) => v.trim());
    if (ids.length > 0) {
      out.entity_ids = ids;
    }
  }
  if (beat.shot_id === null || isNonEmptyString(beat.shot_id)) {
    out.shot_id = beat.shot_id === null ? null : beat.shot_id.trim();
  }
  return out;
}

/** Where a board sits in the guided setup. A board built before it reads "done". */
export const storyboardSetupStage = z.enum([
  "idea",
  "beats",
  "genre",
  "review",
  "entities",
  "look",
  "done"
]);
export type StoryboardSetupStage = z.infer<typeof storyboardSetupStage>;

/**
 * Where a board's words came from, when they came from a file (PRD § 7.1,
 * § 7.6, § 7.7).
 *
 * It belongs to the document because it is a contract about the board's
 * content, not a browser detail: `preserveWords` says the Director may not
 * rewrite the dialogue or the scene order (D10), the setup step holds the
 * brief while it is true, and a `ui_storyboard_*` caller driving the same
 * board headlessly has to read the same rule. The words themselves are not
 * duplicated here — they are the board's brief and screenplay.
 */
export const storyboardImportSource = z
  .object({
    /** `fdx` carries typed scenes and dialogue; `text` is a PDF or DOCX. */
    kind: z.enum(["fdx", "text"]),
    /** The file the words came from — the import's attribution. */
    fileName: z.string(),
    /** ISO timestamp of the import. */
    importedAt: z.string(),
    /**
     * The creator's words and scene order are used verbatim, and the Director
     * is asked for camera work only. False once the creator chooses to edit
     * the script as text.
     */
    preserveWords: z.boolean()
  })
  .passthrough();
export type StoryboardImportSource = z.infer<typeof storyboardImportSource>;

// ── One take ────────────────────────────────────────────────────────────────
// Mirrors `OneTakeDirection` in `one-take.ts`: the creator's own prompt. The
// rest of the one-take prompt is compiled from the board by `compileOneTake`.
// A missing prompt reads as empty, so a direction saved in an earlier shape
// still loads.

export const oneTakeDirection = z.object({
  prompt: z.string().default(""),
  duration_seconds: z.number().positive().nullable().optional(),
  aspect_ratio: z.string().nullable().optional(),
  resolution: z.string().nullable().optional(),
  model: z
    .object({ id: z.string(), provider: z.string(), name: z.string().optional() })
    .nullable()
    .optional(),
  reference_source: z.enum(["stills", "entities"]).nullable().optional()
});
export type OneTakeDirectionSchema = z.infer<typeof oneTakeDirection>;

// Mirrors `SceneClipDirection` in `one-take.ts`: a run of 2 to 5 consecutive
// shots rendered as one clip. A one-shot entry renders nothing: it keeps that
// shot out of automatic groups (`scene-clip-groups.ts`).
export const sceneClipDirection = oneTakeDirection.extend({
  id: z.string(),
  shot_ids: z
    .array(z.string())
    .min(1)
    .max(SCENE_CLIP_MAX_SHOTS),
  reference_shot_ids: z.array(z.string()).nullable().optional(),
  reference_entity_ids: z.array(z.string()).nullable().optional()
});
export type SceneClipDirectionSchema = z.infer<typeof sceneClipDirection>;

// Mirrors `SceneClipClaim` in `creative.ts`: durable per-group lease held while
// a worker renders a scene clip, renewed while the provider call is in flight.
export const sceneClipClaim = z.object({
  claim_id: z.string().min(1),
  owner_shot_id: z.string().min(1),
  shot_ids: z.array(z.string().min(1)).min(1),
  claimed_at: z.number().finite(),
  lease_until: z.number().finite()
});
export type SceneClipClaimSchema = z.infer<typeof sceneClipClaim>;

/** What the Director is asked for when the flow does not say otherwise. */
export const DEFAULT_SETUP_SHOT_COUNT = 6;

export const storyboardDocument = z.object({
  screenplay: storyboardScreenplay.nullable(),
  shots: z.array(storyboardShot),
  brief: z.string(),
  style: z.string(),
  /** Library entity (asset) ids whose descriptors season every shot prompt. */
  entityIds: z.array(z.string()).default([]),
  look_preset_ids: cameraPresetIdsSchema.optional(),
  aspectRatio: z.string(),
  setupStage: storyboardSetupStage.default("done"),
  /** Genre sits on the board, not the screenplay: it is picked before one exists. */
  genre: z.string().default(""),
  directorModel: modelSelection.nullable(),
  imageModel: modelSelection.nullable(),
  videoModel: modelSelection.nullable(),
  /** Board this one was recast from. Absent on a board authored directly. */
  templateId: z.string().nullable().optional(),
  /** Canonical substitution mapping, so a re-run finds the copy it made. */
  recastKey: z.string().nullable().optional(),
  /**
   * The file this board's words were imported from, if any. Optional and
   * additive: a board without it was typed, and opens exactly as it always
   * did (PRD § 6.4).
   */
  importSource: storyboardImportSource.nullable().optional(),
  /**
   * How many shots the Director is asked for. It decides what the run writes
   * and what it costs, so it is a document value, not component state.
   * Missing reads as {@link DEFAULT_SETUP_SHOT_COUNT}.
   */
  setupShotCount: z.number().optional(),
  /**
   * The inputs the screenplay on this board was directed from, as one
   * comparable string. The genre step compares it against the current inputs
   * so returning to that step and pressing its button continues to the
   * screenplay rather than paying for the same one twice. A missing or stale
   * value only offers an explicit re-direct; it never spends on its own.
   */
  setupDirectedFrom: z.string().nullable().optional(),
  /** Optional shared product, audience, and reference context. */
  creative_context: creativeContext.optional(),
  /**
   * Ordered beat sheet planning the board's pacing and entity continuity before
   * or alongside shot generation. Optional and additive.
   */
  beats: z.array(storyboardBeat).optional(),
  /**
   * The board's one-take direction, when it renders as one continuous clip.
   * Optional and additive: a board without it renders shot by shot.
   */
  one_take: oneTakeDirection.optional(),
  /**
   * Runs of consecutive shots rendered as one clip each. Optional and
   * additive: a board without it renders shot by shot.
   */
  scene_clips: z.array(sceneClipDirection).optional(),
  /**
   * Durable per-group leases held while scene clips are actively rendering.
   * Optional and additive: cleared on landing or release, expired per lease.
   */
  scene_clip_claims: z.array(sceneClipClaim).optional()
});
export type StoryboardDocumentSchema = z.infer<typeof storyboardDocument>;

// ── API shapes ──────────────────────────────────────────────────────────────

export const storyboardResponse = z.object({
  id: z.string(),
  projectId: z.string(),
  name: z.string(),
  document: storyboardDocument,
  timelineId: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string()
});
export type StoryboardResponse = z.infer<typeof storyboardResponse>;

export const storyboardListItem = z.object({
  id: z.string(),
  projectId: z.string(),
  name: z.string(),
  shotCount: z.number(),
  updatedAt: z.string()
});
export type StoryboardListItem = z.infer<typeof storyboardListItem>;

export const createStoryboardInput = z.object({
  /** Client-supplied id: lets a tab-ref'd local board upsert itself. */
  id: z.string().optional(),
  name: z.string().min(1).default("Untitled storyboard"),
  projectId: z.string().default("default"),
  document: storyboardDocument.optional()
});
export type CreateStoryboardInput = z.infer<typeof createStoryboardInput>;

export const patchStoryboardInput = z
  .object({
    name: z.string().min(1).optional(),
    document: strictSchema(storyboardDocument).optional(),
    timelineId: z.string().nullable().optional()
  })
  .refine(rule(hasAnyField), {
    message: "At least one field must be provided"
  });
export type PatchStoryboardInput = z.infer<typeof patchStoryboardInput>;

/** The save input of `storyboards.update`. */
export const storyboardUpdateInput = z
  .object({
    ...patchStoryboardInput.shape,
  id: z.string(),
  baseUpdatedAt: z.string().optional(),
  /** See `editingInstanceId` in sync.ts. */
  editingInstance: editingInstanceId.optional(),
  /** See `documentMutationId` in sync.ts. */
  mutationId: documentMutationId.optional()
  })
  // An intersection would hide the unknown keys of the strict document.
  .refine(rule(someFieldSet, Object.keys(patchStoryboardInput.shape)), {
    message: "At least one field must be provided"
  });
export type StoryboardUpdateInput = z.infer<typeof storyboardUpdateInput>;

/** The answer of `storyboards.update`: the stored row, and whether the save was committed before. */
export const storyboardUpdateOutput = storyboardResponse.extend({
  replayed: z.literal(true).optional()
});
export type StoryboardUpdateOutput = z.infer<typeof storyboardUpdateOutput>;

/** The answer of `storyboards.list`. */
export const storyboardListOutput = z.array(storyboardListItem);
export type StoryboardListOutput = z.infer<typeof storyboardListOutput>;

// ── Shipped example boards ──────────────────────────────────────────────────
// An example storyboard ships as a file, the way an example workflow does: a
// name, a description, and one complete document whose shots carry their text
// and stills. The media are `package://` assets, so the file
// is the whole board — installing it writes one row and copies no bytes.

export const STORYBOARD_BUNDLE_SCHEMA_VERSION = 1;

export const storyboardBundle = z.object({
  schemaVersion: z.number().default(STORYBOARD_BUNDLE_SCHEMA_VERSION),
  name: z.string().min(1),
  description: z.string().default(""),
  tags: z.array(z.string()).default([]),
  document: storyboardDocument
});
export type StoryboardBundle = z.infer<typeof storyboardBundle>;

/**
 * Parse a shipped bundle file. Returns null for anything that is not one — a
 * malformed file is skipped rather than taking the whole listing down — and
 * for a file written against a newer schema than this build understands.
 */
export function parseStoryboardBundle(value: unknown): StoryboardBundle | null {
  const parsed = storyboardBundle.safeParse(value);
  if (!parsed.success) return null;
  if (parsed.data.schemaVersion > STORYBOARD_BUNDLE_SCHEMA_VERSION) return null;
  return parsed.data;
}

/** What the list endpoint returns per example — no document, no shots. */
export const exampleStoryboardSummary = z.object({
  /** The bundle's file name without its suffix; installs address it. */
  slug: z.string(),
  name: z.string(),
  description: z.string(),
  /**
   * The board's own one-sentence idea — its brief. What a creator would type
   * to get this board, so step 1 of the storyboard flow offers it as an
   * inspiration chip (PRD § 7.1).
   */
  logline: z.string().default(""),
  tags: z.array(z.string()),
  shotCount: z.number(),
  /** How many of those shots already have a rendered clip. */
  clipCount: z.number(),
  aspectRatio: z.string(),
  /** First shot's still, as a URL this server serves. Null when it has none. */
  thumbnailUrl: z.string().nullable(),
  /** Every shot's still in storyboard order, for gallery previews. */
  stillUrls: z.array(z.string())
});
export type ExampleStoryboardSummary = z.infer<typeof exampleStoryboardSummary>;

export const installExampleStoryboardInput = z.object({
  slug: z.string().min(1),
  projectId: z.string().default("default"),
  /** Overrides the bundle's own name for the installed board. */
  name: z.string().min(1).optional()
});
export type InstallExampleStoryboardInput = z.infer<
  typeof installExampleStoryboardInput
>;

/** Practical upper bound (seconds) on clip-edit media processing procedures. */
export const CLIP_EDIT_MAX_DURATION_SECONDS = 300;

/** Tolerance (seconds) for floating-point slice/range edge comparisons. */
const CLIP_EDIT_WINDOW_EPSILON_SECONDS = 0.001;

/** A range edit's video as `composeClip` takes it. */
export const composeClipInput = z
  .object({
    storyboardId: z.string().min(1),
    baseAssetId: z.string().min(1),
    /** `clipEditSegments` of the base clip and the kept edits. */
    segments: z
      .array(
        z
          .object({
            asset_id: z.string().min(1),
            in_seconds: z.number().min(0).max(CLIP_EDIT_MAX_DURATION_SECONDS),
            duration_seconds: z
              .number()
              .positive()
              .max(CLIP_EDIT_MAX_DURATION_SECONDS),
            edit_id: z.string().nullable()
          })
          .refine(
            (segment) =>
              segment.in_seconds + segment.duration_seconds <=
              CLIP_EDIT_MAX_DURATION_SECONDS,
            {
              message: `Segment window exceeds maximum duration of ${CLIP_EDIT_MAX_DURATION_SECONDS} seconds.`
            }
          )
      )
      .min(1)
      .max(200),
    /** The video of every edit the segments name, with its range's length. */
    results: z
      .array(
        z.object({
          asset_id: z.string().min(1),
          range_seconds: z
            .number()
            .positive()
            .max(CLIP_EDIT_MAX_DURATION_SECONDS)
        })
      )
      .max(100)
  })
  .superRefine((input, context) => {
    const total = input.segments.reduce(
      (sum, segment) => sum + segment.duration_seconds,
      0
    );
    if (total > CLIP_EDIT_MAX_DURATION_SECONDS) {
      context.addIssue({
        code: "custom",
        path: ["segments"],
        message: `Total composed duration exceeds maximum of ${CLIP_EDIT_MAX_DURATION_SECONDS} seconds.`
      });
    }
    const ranges = new Map(
      input.results.map((result) => [result.asset_id, result.range_seconds])
    );
    input.segments.forEach((segment, index) => {
      if (!segment.edit_id) {
        return;
      }
      const range = ranges.get(segment.asset_id);
      if (
        range !== undefined &&
        (segment.in_seconds >= range ||
          segment.in_seconds + segment.duration_seconds > range + 0.01)
      ) {
        context.addIssue({
          code: "custom",
          path: ["segments", index],
          message: "Edit segment window exceeds its result range."
        });
      }
    });
  });
export type ComposeClipInput = z.infer<typeof composeClipInput>;

export const fitClipEditInput = z
  .object({
    storyboardId: z.string().min(1),
    /** The video the model returned. */
    assetId: z.string().min(1),
    /** How long the slice sent to the model was. */
    sliceSeconds: z.number().positive().max(CLIP_EDIT_MAX_DURATION_SECONDS),
    /** Where the edited range starts inside the slice. */
    offsetSeconds: z.number().min(0).max(CLIP_EDIT_MAX_DURATION_SECONDS),
    durationSeconds: z.number().positive().max(CLIP_EDIT_MAX_DURATION_SECONDS)
  })
  .refine(
    (input) =>
      input.offsetSeconds + input.durationSeconds <=
      input.sliceSeconds + CLIP_EDIT_WINDOW_EPSILON_SECONDS,
    {
      path: ["durationSeconds"],
      message: "The range does not lie inside the slice."
    }
  );
export type FitClipEditInput = z.infer<typeof fitClipEditInput>;

export const clipMediaOutput = z.object({
  assetId: z.string(),
  durationSeconds: z.number()
});
export type ClipMediaOutput = z.infer<typeof clipMediaOutput>;
