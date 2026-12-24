/**
 * The `storyboards` module's specs — data only, no implementation.
 *
 * Split out so a belt can be assembled synchronously: the registry's eager
 * spec table imports this file, never `storyboards.ts`, so nothing the
 * implementations pull in reaches the entry graph. `storyboards.ts` imports these
 * back and attaches each to its implementation, so there is one spec object
 * behind both halves.
 */

import type { CapabilitySpec } from "./types.js";
import type { JsonSchema } from "@nodetool-ai/runtime";
import { renameProperty } from "./rename.js";
import { DEFAULT_CONCURRENCY, MAX_CONCURRENCY } from "./concurrency.js";

export const SHOT_TARGETS_SCHEMA = {
  type: "array" as const,
  items: { type: "string" as const },
  description:
    "Shots to render, each a shot id, 0-based index, or slug. Omit to render " +
    "every shot that still needs this step."
};

export const LIST_STORYBOARDS_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    limit: { type: "number", description: "Max boards to return (default 20)." }
  }
};

export const CREATE_STORYBOARD_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    name: {
      type: "string",
      description: "Name of the new storyboard."
    },
    brief: {
      type: "string",
      description: "Board brief. Defaults to empty."
    },
    style: {
      type: "string",
      description: "Style text appended to every shot prompt. Defaults to empty."
    },
    aspect_ratio: {
      type: "string",
      description: "Shot aspect ratio, e.g. '16:9' (default '16:9')."
    },
    project_id: {
      type: "string",
      description: "Project to create the storyboard in (default 'default')."
    },
    id: {
      type: "string",
      description:
        "Optional id. If a storyboard with this id already exists and you " +
        "own it, that row is returned instead of creating a duplicate."
    }
  },
  required: ["name"]
};

export const GET_STORYBOARD_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    storyboard_id: { type: "string", description: "Storyboard id." }
  },
  required: ["storyboard_id"]
};

export const RENDER_STILLS_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    storyboard_id: { type: "string", description: "Storyboard id." },
    targets: SHOT_TARGETS_SCHEMA,
    provider: {
      type: "string",
      description:
        "Provider id (from find_model). Defaults to the board's image model."
    },
    model: {
      type: "string",
      description:
        "Model id with `provider`, or the whole nodetool.models.pick() / " +
        "find_model result or its `.ref`. Defaults to the board's image model."
    },
    style: {
      type: "string",
      description:
        "Style text appended to every prompt. Defaults to the board's style."
    },
    stale_only: {
      type: "boolean",
      description:
        "Render only the selected shots whose current version is stale — " +
        "recorded against a style, model, aspect ratio or prompt the shot no " +
        "longer has. Omitted or false renders every selected shot."
    },
    concurrency: {
      type: "number",
      description: `Shots rendered in parallel (default ${DEFAULT_CONCURRENCY}, max ${MAX_CONCURRENCY}).`
    }
  },
  required: ["storyboard_id"]
};

export const RENDER_CLIPS_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    storyboard_id: { type: "string", description: "Storyboard id." },
    targets: SHOT_TARGETS_SCHEMA,
    provider: {
      type: "string",
      description:
        "Provider id (from find_model). Defaults to the board's video model."
    },
    model: {
      type: "string",
      description:
        "Model id with `provider`, or the whole nodetool.models.pick() / " +
        "find_model result or its `.ref`. Defaults to the board's video model."
    },
    resolution: {
      type: "string",
      description: "Provider resolution hint, e.g. '720p'."
    },
    mode: {
      type: "string",
      enum: ["keyframe", "direct", "reference"],
      description:
        "Override how the selected shots render, for this call only. " +
        "'reference' generates from the entity reference images " +
        "(reference_to_video); 'direct' generates from the prompt alone " +
        "(text_to_video); 'keyframe' animates each shot's still " +
        "(image_to_video) and yields near-static clips, so do not choose it. " +
        "Defaults to each shot's own render_mode, which defaults to " +
        "'reference'. Set the shot's render_mode with edit_storyboard to make " +
        "it stick."
    },
    stale_only: {
      type: "boolean",
      description:
        "Render only the selected shots whose current version is stale — " +
        "recorded against a style, model, aspect ratio or prompt the shot no " +
        "longer has. Omitted or false renders every selected shot."
    },
    concurrency: {
      type: "number",
      description: `Shots rendered in parallel (default ${DEFAULT_CONCURRENCY}, max ${MAX_CONCURRENCY}).`
    }
  },
  required: ["storyboard_id"]
};

export const RENDER_SCENE_CLIPS_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    storyboard_id: { type: "string", description: "Storyboard id." },
    targets: SHOT_TARGETS_SCHEMA,
    provider: {
      type: "string",
      description:
        "Provider id (from find_model). Defaults to the scene clip's or board's video model."
    },
    model: {
      type: "string",
      description:
        "Model id with `provider`, or the whole nodetool.models.pick() / " +
        "find_model result or its `.ref`. Must support reference_to_video."
    },
    resolution: {
      type: "string",
      description: "Provider resolution hint, e.g. '720p'."
    },
    max_seconds: {
      type: "number",
      description:
        "Longest automatic group in seconds. Defaults to the model's longest duration."
    },
    direction: {
      type: "string",
      description:
        "Render a new take of one rendered scene clip. Name a shot of it in " +
        "`targets`. State what must be seen, by shot and time. It is added to " +
        "the clip's prompt and wins over it. Repeat the direction of the last " +
        "take when it must stay. The take waits beside the clip until the user " +
        "picks it."
    },
    dry_run: {
      type: "boolean",
      description: "Return the groups and their blockers without rendering."
    },
    concurrency: {
      type: "number",
      description: `Clips rendered in parallel (default ${DEFAULT_CONCURRENCY}, max ${MAX_CONCURRENCY}).`
    }
  },
  required: ["storyboard_id"]
};

export const REVISE_CLIP_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    preset_ids: { type: "array", items: { type: "string" }, maxItems: 3 },
    storyboard_id: { type: "string", description: "Storyboard id." },
    target: {
      type: "string",
      description: "Shot id, 0-based index, or slug."
    },
    instruction: {
      type: "string",
      description: "The change to make, phrased as a video edit prompt."
    },
    provider: { type: "string", description: "Provider id (from find_model)." },
    model: { type: "string", description: "Model id (from find_model)." }
  },
  required: ["storyboard_id", "target", "instruction"]
};

export const EDIT_CLIP_RANGE_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    storyboard_id: { type: "string", description: "Storyboard id." },
    action: {
      type: "string",
      enum: ["list", "add", "run", "stop", "keep", "discard"],
      description: "What to do with the range edits of one clip."
    },
    target: {
      type: "string",
      description:
        "Shot id, 0-based index, or slug. A shot covered by another shot's " +
        "clip is edited on that clip, over its own window."
    },
    edit_id: {
      type: "string",
      description: "The edit to run, stop, keep or discard (from add or list)."
    },
    comment: {
      type: "string",
      description: "add: what should change, e.g. 'remove the red cup'."
    },
    instruction: {
      type: "string",
      description:
        "add: the exact video edit prompt. Name the thing and where it is. " +
        "Defaults to the comment."
    },
    start_seconds: {
      type: "number",
      description:
        "add: start of the range in the clip. Defaults to the shot's window."
    },
    end_seconds: {
      type: "number",
      description:
        "add: end of the range in the clip. Defaults to the shot's window."
    },
    frame_asset_id: {
      type: "string",
      description:
        "add: an image asset showing one frame of the range already " +
        "corrected. It goes to the model as a reference when the model takes one."
    },
    provider: { type: "string", description: "Provider id (from find_model)." },
    model: {
      type: "string",
      description:
        "run/add/list: a model with the video_to_video task (from find_model). " +
        "Defaults to the edit's or the board's video model."
    },
    render_again: {
      type: "boolean",
      description:
        "run: pay for a new render when an earlier answer waits to be fitted. " +
        "Without it 'run' only fits that answer, at no cost."
    }
  },
  required: ["storyboard_id", "action", "target"]
};

export const editStoryboardClipRangeSpec: CapabilitySpec = {
  name: "edit_storyboard_clip_range",
  description:
    "Fix part of a shot's rendered clip and keep the rest. 'add' records a " +
    "range and what to change. 'run' sends that range to a video editing " +
    "model, expanding short selections around the range up to the model's " +
    "minimum clip duration (clamped to the clip) before fitting the result " +
    "back to the selected range (this spends money), and returns the actual " +
    "submitted_range. 'stop' ends a running edit, 'keep' composes the result " +
    "into the clip as a new version with the original sound and length, " +
    "'discard' drops the edit and takes a kept one out again. 'list' shows " +
    "the edits, each shot's window, and each edit's projected submitted_range " +
    "for the active video model. The original clip is never lost.",
  inputSchema: EDIT_CLIP_RANGE_SCHEMA,
  category: "write",
  userMessage: (params) =>
    `Range edit (${String(params["action"])}) on shot ${String(params["target"])}`
};

export const ASSEMBLE_STORYBOARD_TIMELINE_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    storyboard_id: { type: "string", description: "Storyboard id." },
    name: {
      type: "string",
      description: "Name for the sequence. Defaults to the storyboard's name."
    },
    fps: { type: "number", description: "Frame rate (default 30)." }
  },
  required: ["storyboard_id"]
};

export const EDIT_STORYBOARD_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    storyboard_id: { type: "string", description: "Storyboard id." },
    name: renameProperty("storyboard"),
    expected_revision: { type: "integer", minimum: 0, description: "Reject if the Storyboard changed since it was read." },
    ops: {
      type: "array",
      description:
        'Operations in order. Each is {"op": <name>, ...arguments}: ' +
        "add_shot {action, slug?, camera?, motion?, dialogue?, narration?, " +
        "duration_seconds?, duration_source?, render_mode?, entity_ids?, " +
        "location_id?, covered_by?, notes?, end_state?, sound?, graphics?, " +
        "production?, scene_id?, index? | after_shot_id?}, " +
        "update_shot {target, ...same fields}, remove_shot {target}, " +
        "reorder_shot {target, index}, move_shot {target, scene_id?, " +
        "position}, duplicate_shot {target}, set_board {brief?, style?, " +
        "aspect_ratio?, entity_ids?, image_model?, video_model?, narration?, " +
        "music_prompt?, motion_design?}, " +
        "set_setup {brief?, genre?, stage?}, set_beats {beats: [{label, line, " +
        "duration_seconds?, entity_ids?, shot_id?, id?}]}, add_beat {label?, " +
        "line, duration_seconds?, entity_ids?, shot_id?, index?}, update_beat " +
        "{target, label?, line?, duration_seconds?, entity_ids?, shot_id?}, " +
        "remove_beat {target}, update_scene {scene_id, " +
        "slugline?, lighting?}, create_scene {after_scene_id?}, " +
        "merge_scene {scene_id}, set_style {entity_id? | style?}, " +
        "select_version {target, kind, version}, delete_version {target, " +
        "kind, version}, add_keyframe_version {target, asset_id | svg | " +
        "sketch_id, flip_of?}, edit_keyframe_svg {target, find, replace}. " +
        "add_keyframe_version sets a shot's still from exactly one source: " +
        "asset_id (any stored image, SVG included), svg (a complete SVG " +
        "document, saved as an SVG asset: the way to draw a simple sketch, " +
        "diagram or layout yourself) or sketch_id (a sketch from " +
        "list_sketches, rendered to PNG; after edit_sketch, add it again to " +
        "re-render). edit_keyframe_svg replaces one exact passage of the " +
        "shot's selected SVG still: read the markup with read_asset on " +
        "get_storyboard's keyframe_asset_id, and `find` must occur exactly " +
        "once. Both add a new version and select it, so the previous still " +
        "stays a take. An SVG or sketch still animates like any other: it " +
        "is rendered to PNG before an image or video model reads it. " +
        "move_shot is how a shot changes scene: `position` is 0-based inside " +
        "the target scene and every shot is renumbered after, so a scene's " +
        "shots stay contiguous. set_style with an entity_id applies that " +
        "style entity as the board preset (it replaces any other style " +
        "entity and its descriptor becomes the board style); with `style` it " +
        "sets the descriptor alone. Versions are 0-based, oldest first. " +
        "`target` is a shot id, its 0-based index, or its slug. " +
        "add_shot with after_shot_id inserts right after that shot, in its " +
        "scene; index places by board position instead. graphics (the " +
        "shot's semantic graphics intent) and production (its media " +
        "strategy and protected inputs) take the Storyboard schema's " +
        "objects; null removes one. set_board motion_design takes the " +
        "board's motion design object, null to clear it. " +
        "covered_by {shot_id, start_seconds?, end_seconds?} says this shot's " +
        "picture is a window into another shot's clip — how you record a " +
        "generation whose fixed length covers several beats. The covered " +
        "shot then reads as rendered, is skipped by the render selections, " +
        "and assembles as that window. Pass null to undo it. " +
        "image_model/video_model take a model object from find_model and " +
        "become the board's defaults for render_storyboard_stills and " +
        "render_storyboard_clips. set_board narration/music_prompt are " +
        "screenplay-level strings for voiceover and score direction; an " +
        "empty string clears one. Other screenplay fields are preserved.",
      items: {
        type: "object",
        properties: {
          look_preset_ids: {
            type: "array",
            items: { type: "string" },
            maxItems: 3,
            description:
              "Look ids for set_board or a shot override. Empty shot ids inherit the board. Camera and effective look share a three-preset limit."
          },
          camera: {
            type: "object",
            properties: {
              framing: { type: "string" }, lens: { type: "string" },
              angle: { type: "string" }, movement: { type: "string" },
              equipment: { type: "string" },
              preset_ids: { type: "array", items: { type: "string" }, maxItems: 3, description: "Camera preset ids from list_presets. Compiled for the clip model instead of movement." }
            }
          },
          op: { type: "string", description: "Operation name from the ops description." },
          beats: {
            type: "array",
            description: "set_beats: ordered beat sheet entries ({label, line, duration_seconds?, entity_ids?, shot_id?, id?}).",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                label: { type: "string" },
                line: { type: "string" },
                duration_seconds: { type: "number" },
                entity_ids: { type: "array", items: { type: "string" } },
                shot_id: { type: ["string", "null"] }
              },
              required: ["line"]
            }
          },
          svg: {
            type: "string",
            description: "add_keyframe_version: a complete SVG document, rooted at <svg>, to use as the shot's still."
          },
          sketch_id: {
            type: "string",
            description: "add_keyframe_version: a sketch id, rendered to PNG as the shot's still."
          },
          find: {
            type: "string",
            description: "edit_keyframe_svg: an exact passage of the still's SVG markup that occurs once."
          },
          replace: {
            type: "string",
            description: "edit_keyframe_svg: the text that replaces `find`. Empty deletes it."
          },
          target: {
            anyOf: [{ type: "string", minLength: 1 }, { type: "integer", minimum: 0 }],
            description: "Required for shot edits, removal, movement, duplication and version operations. A shot id, slug or 0-based index. Use target, never shot_id."
          }
        },
        required: ["op"]
      }
    }
  },
  required: ["storyboard_id"]
};

export const DIRECT_STORYBOARD_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    storyboard_id: { type: "string", description: "Storyboard id." },
    redirect: {
      type: "boolean",
      description:
        "Required to run over a board that already has shots. Retained " +
        "shots keep their ids, their rendered stills and clips, and their " +
        "status, so a re-direct rewrites the direction without resetting the " +
        "media. Without it a board with shots is refused."
    },
    shot_count: {
      type: "number",
      description: "How many shots to ask for (default 6)."
    },
    provider: {
      type: "string",
      description:
        "Provider id (from find_model). Defaults to the board's director model."
    },
    model: {
      type: "string",
      description:
        "Model id (from find_model). Defaults to the board's director model."
    }
  },
  required: ["storyboard_id"]
};

export const EXTRACT_SCRIPT_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    storyboard_id: { type: "string", description: "Storyboard id." },
    name: {
      type: "string",
      description:
        "Name for the created script. Defaults to the board's name + ' script'."
    },
    relink: {
      type: "boolean",
      description:
        "Re-project onto the script the board already links, instead of " +
        "failing. Rewrites that script's lines and the board's line " +
        "references; every take voiced from a changed line becomes stale."
    }
  },
  required: ["storyboard_id"]
};

export const GET_STORYBOARD_ONE_TAKE_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    storyboard_id: { type: "string", description: "Storyboard id." }
  },
  required: ["storyboard_id"]
};

export const UPDATE_STORYBOARD_ONE_TAKE_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    storyboard_id: { type: "string", description: "Storyboard id." },
    expected_revision: {
      type: "integer",
      minimum: 0,
      description: "Reject if the Storyboard changed since it was read."
    },
    prompt: {
      type: "string",
      description:
        "The creator's own prompt (brand, rules, light). Replaces the stored " +
        "one. It is sent before the block compiled from the board, and may " +
        "refer to the board's images as [Image N]."
    },
    duration_seconds: {
      type: ["number", "null"],
      description:
        "The clip's length in seconds, above 0. Every shot window scales to fit it. " +
        "null clears it: the clip then runs the sum of the shot durations."
    },
    aspect_ratio: {
      type: ["string", "null"],
      description: "For example 16:9. null clears it: the board's aspect ratio applies."
    },
    resolution: {
      type: ["string", "null"],
      description:
        "For example 720p or 1080p. null clears it: the render picks 1080p " +
        "when the model offers it."
    },
    reference_source: {
      type: ["string", "null"],
      enum: ["stills", "entities", null],
      description:
        "Which images go in as [Image N]. `entities` (the default): the " +
        "reference image of each board entity the shots use, which fixes who " +
        "and where while the shot text sets framing and motion. `stills`: " +
        "each shot's still, which pins the take to the board's compositions " +
        "and yields near-static motion, so do not choose it. Stills are the " +
        "board's picture of each shot, for review. null clears it: " +
        "`entities` applies."
    },
    model: {
      type: ["object", "null"],
      description:
        "The video model for the one take. null clears it: the board's " +
        "video model applies.",
      properties: {
        provider: { type: "string" },
        id: { type: "string" },
        name: { type: "string" }
      },
      required: ["provider", "id"]
    },
    shots: {
      type: "array",
      description:
        "Per-shot patches. `shot_id` is an id, index or slug. An empty " +
        "string or null clears end_state or sound.",
      items: {
        type: "object",
        properties: {
          shot_id: { type: "string" },
          end_state: { type: ["string", "null"] },
          sound: { type: ["string", "null"] }
        },
        required: ["shot_id"]
      }
    }
  },
  required: ["storyboard_id"]
};

export const listStoryboardsSpec: CapabilitySpec = {
  name: "list_storyboards",
  description:
    "List the caller's storyboards, newest first: id, name, shot count, how " +
    "many shots have a still and a clip, and the timeline it was assembled " +
    "into. Start here when the user names a board but not its id.",
  inputSchema: LIST_STORYBOARDS_SCHEMA,
  category: "read",
  userMessage: () => "Listing storyboards"
};

export const createStoryboardSpec: CapabilitySpec = {
  name: "create_storyboard",
  description:
    "Create a blank storyboard and return its id. This is the first step of " +
    "directing one headlessly: create it, then add and rewrite shots with " +
    "edit_storyboard. An open editor picks the new board up once you open it. " +
    "Stills and clips stay empty — render them with render_storyboard_stills " +
    "and render_storyboard_clips.",
  inputSchema: CREATE_STORYBOARD_SCHEMA,
  category: "write",
  userMessage: (params) => {
    const name = params["name"];
    return typeof name === "string" && name.trim()
      ? `Creating storyboard ${name}`
      : "Creating storyboard";
  }
};

export const getStoryboardSpec: CapabilitySpec = {
  name: "get_storyboard",
  description:
    "Read one storyboard: brief, style, aspect ratio, the still/clip models it " +
    "renders with, and every shot with its id, index, slug, action, camera, " +
    "motion, duration, status, and whether it already has a still or a clip. " +
    "`has_clip` counts a shot whose picture is a window into another shot's " +
    "generation; `covered_by` says which shot and which window. " +
    "Call this before rendering — the other tools address shots by these ids.",
  inputSchema: GET_STORYBOARD_SCHEMA,
  category: "read",
  userMessage: (params) =>
    `Reading storyboard ${String(params["storyboard_id"])}`
};

export const renderStoryboardStillsSpec: CapabilitySpec = {
  name: "render_storyboard_stills",
  description:
    "Render keyframe stills for a storyboard's shots by calling the image " +
    "model directly — no workflow is created or run. Each still is saved as an " +
    "asset and becomes the shot's selected keyframe (previous stills are kept " +
    "as versions). Omit `targets` to render every shot that has no still yet " +
    "and is not set to render directly, so a whole board is one call. Stills " +
    "are the cheap step: render them, look at them, then spend on clips.",
  inputSchema: RENDER_STILLS_SCHEMA,
  category: "write",
  userMessage: (params) => {
    const targets = params["targets"];
    const count = Array.isArray(targets) ? `${targets.length} ` : "";
    return `Rendering ${count}storyboard stills`;
  }
};

export const renderStoryboardClipsSpec: CapabilitySpec = {
  name: "render_storyboard_clips",
  description:
    "Render video clips for a storyboard's shots with the video model " +
    "directly — no workflow is created or run. A shot renders the way its " +
    "render_mode says: 'reference' (the default) generates the clip from the " +
    "reference images of the shot's entities with reference_to_video, or " +
    "with text_to_video when they have none; 'direct' generates from the " +
    "prompt with text_to_video. Stills are never sent to the video model: " +
    "they are the board's picture of each shot, for review. The legacy " +
    "'keyframe' mode animates the still with image_to_video and yields " +
    "near-static clips. Pass `mode` to override for this " +
    "call. Each clip is saved as an asset and attached to its shot (previous " +
    "takes are kept as versions), leaving the shot 'rendered' and ready for " +
    "assemble_storyboard_timeline. Omit `targets` to render every shot that " +
    "still needs a clip and can render one — a shot covered by another " +
    "shot's generation already has its picture and is skipped. " +
    "A keyframe-mode shot with no " +
    "still is reported, not rendered — set its render_mode to 'reference' or " +
    "'direct'. This is the expensive step.",
  inputSchema: RENDER_CLIPS_SCHEMA,
  category: "write",
  userMessage: (params) => {
    const targets = params["targets"];
    const count = Array.isArray(targets) ? `${targets.length} ` : "";
    return `Rendering ${count}storyboard clips`;
  }
};

export const renderStoryboardSceneClipsSpec: CapabilitySpec = {
  name: "render_storyboard_scene_clips",
  description:
    "Render neighboring shots of one scene as scene clips: one video holding " +
    "2 to 5 shots, so the video model makes the transitions. Prefer this to " +
    "render_storyboard_clips. Saved scene clips are kept and the other free " +
    "shots are grouped automatically. A rendered group is skipped unless you " +
    "name its shots in `targets`. `direction` renders a new take of a rendered " +
    "clip, which waits for the user's pick. The first shot gets the clip and the others " +
    "are covered by their time window in it. The answer lists blocked groups " +
    "and `single_shot_ids`, which need render_storyboard_clips. Reference " +
    "images are the board's entity images, or the shot stills when no entity " +
    "has one, unless a source was chosen. Each render costs money: use " +
    "dry_run to see the groups first.",
  inputSchema: RENDER_SCENE_CLIPS_SCHEMA,
  category: "write",
  userMessage: (params) =>
    params["dry_run"] === true
      ? "Planning storyboard scene clips"
      : "Rendering storyboard scene clips"
};

export const reviseStoryboardClipSpec: CapabilitySpec = {
  name: "revise_storyboard_clip",
  description:
    "Revise one shot's rendered clip with a text instruction ('make it darker, " +
    "add rain') via video-to-video. Seeds the shot's current clip and swaps the " +
    "result in as the selected take, keeping the previous one as a version. The " +
    "shot must already have a clip.",
  inputSchema: REVISE_CLIP_SCHEMA,
  category: "write",
  userMessage: (params) => `Revising shot ${String(params["target"])}`
};

export const assembleStoryboardTimelineSpec: CapabilitySpec = {
  name: "assemble_storyboard_timeline",
  description:
    "Lay a storyboard's rendered clips end to end into a timeline sequence and " +
    "save it, without building a workflow. Clips keep their link to the shot " +
    "they came from, and the screenplay's narration and music become draft " +
    "audio clips the timeline can generate on demand. When the board links a " +
    "script, each shot is instead as long as the takes it covers and every " +
    "voiced line gets its own voiceover clip. Shots with no rendered clip, " +
    "and lines with no take, are skipped and listed. Re-running rebuilds the " +
    "same sequence in place, keeping tracks the board does not own. Validate " +
    "the result with validate_timeline before rendering.",
  inputSchema: ASSEMBLE_STORYBOARD_TIMELINE_SCHEMA,
  category: "write",
  userMessage: (params) =>
    `Assembling storyboard ${String(params["storyboard_id"])} into a timeline`
};

export const DERIVE_SHOT_FROM_CLIP_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    timeline_id: { type: "string", description: "Timeline sequence id." },
    clip_id: {
      type: "string",
      description:
        "The shot clip to derive from (id or name): a video clip with " +
        "footage that follows a storyboard shot."
    },
    frame_count: {
      type: "number",
      description:
        "How many reference frames to take, spread over the clip (1-8, " +
        "default 3)."
    },
    action: {
      type: "string",
      description:
        "What the derived shot shows. Defaults to the source shot's action."
    }
  },
  required: ["timeline_id", "clip_id"]
};

export const deriveShotFromClipSpec: CapabilitySpec = {
  name: "derive_shot_from_clip",
  description:
    "Derive a new storyboard shot from a shot clip in a timeline. Takes " +
    "frame_count frames of the clip's footage, saves them as image assets " +
    "and binds them as the new shot's style references, so the shot renders " +
    "through reference-to-video and keeps the look, cast and setting of the " +
    "clip. The shot goes on the source shot's board right after it, with the " +
    "source shot's camera, motion, entities, location and clip model. In the " +
    "timeline a new video track goes directly above the source clip, and a " +
    "draft clip following the new shot sits on it over the same span. " +
    "Render the shot with render_storyboard_clips; the clip then plays the " +
    "take. Generates no media itself.",
  inputSchema: DERIVE_SHOT_FROM_CLIP_SCHEMA,
  category: "write",
  userMessage: (params) =>
    `Deriving a shot from clip ${String(params["clip_id"])}`
};

export const editStoryboardSpec: CapabilitySpec = {
  name: "edit_storyboard",
  description:
    "Edit a saved storyboard's shot list headlessly: add, rewrite, remove and " +
    "reorder shots, and set the board's brief, style, aspect ratio and " +
    "entities, narration and music direction. Operations run in order against " +
    "the stored document and the " +
    "result is saved; an open board picks the change up live. Rendering stays " +
    "with render_storyboard_stills / render_storyboard_clips — this tool " +
    "directs, it does not spend. Call get_storyboard first for shot ids. " +
    "Pass `name` to rename the storyboard, with or without ops.",
  inputSchema: EDIT_STORYBOARD_SCHEMA,
  category: "write",
  userMessage: (params) => {
    const count = Array.isArray(params["ops"]) ? params["ops"].length : 0;
    if (count === 0 && typeof params["name"] === "string") {
      return `Renaming storyboard ${String(params["storyboard_id"])}`;
    }
    return `Editing storyboard ${String(params["storyboard_id"])} (${count} ops)`;
  }
};

export const extractScriptFromStoryboardSpec: CapabilitySpec = {
  name: "extract_script_from_storyboard",
  description:
    "Project a storyboard's spoken words into a new script resource and link " +
    "the two: every shot's dialogue and narration becomes a script line, the " +
    "character entity a shot names becomes a cast member, and each shot keeps " +
    "the ids of the lines it covers. The board keeps its visuals, the script " +
    "owns the words from here on — voice them with voice_script_lines. Fails " +
    "when the board already links a script; pass relink: true to re-project " +
    "onto that script instead.",
  inputSchema: EXTRACT_SCRIPT_SCHEMA,
  category: "write",
  userMessage: (params) =>
    `Extracting a script from storyboard ${String(params["storyboard_id"])}`
};

export const directStoryboardSpec: CapabilitySpec = {
  name: "direct_storyboard",
  description:
    "Run the Director over a storyboard's brief, genre and style, and write " +
    "the screenplay it produces onto the board: scenes with sluglines and " +
    "lighting, and shots with action, camera and motion. This is how a board " +
    "gets its shot list without writing each one by hand — set the brief with " +
    "edit_storyboard's set_setup first. Pass redirect: true to re-direct a " +
    "board that already has shots; retained shots keep their ids and their " +
    "rendered media. Renders nothing: stills and clips stay with " +
    "render_storyboard_stills / render_storyboard_clips.",
  inputSchema: DIRECT_STORYBOARD_SCHEMA,
  category: "write",
  userMessage: (params) =>
    `Directing storyboard ${String(params["storyboard_id"])}`
};

export const deleteStoryboardSpec: CapabilitySpec = {
  name: "delete_storyboard",
  description:
    "Delete a storyboard you own, together with its saved version history. " +
    "This cannot be undone. A storyboard belonging to another user is reported " +
    "as missing.",
  inputSchema: {
    type: "object",
    properties: {
      storyboard_id: {
        type: "string",
        description: "The storyboard to delete. You must own it."
      }
    },
    required: ["storyboard_id"]
  },
  category: "write",
  userMessage: (params) => `Deleting storyboard ${params["storyboard_id"]}`
};


export const finishStoryboardSpec: CapabilitySpec = {
  name: "finish_storyboard",
  description: "Materialize semantic storyboard graphics into separately editable Timeline layers without media generation. The default deterministic strategy needs no provider and returns status unreviewed_draft with reviewed false. It is an editable scaffold, not a certified finished cut. Opt-in agentic strategy uses an explicit {provider,id} model or the session provider for whole-cut editable composition, real rendered-frame visual review and bounded revisions before the same atomic save and returns status reviewed_finished with reviewed true. Requires current revisions and validates protected sources, text and colors.",
  category: "write",
  inputSchema: { type: "object", properties: {
    model: { type: "object", properties: { provider: { type: "string", minLength: 1 }, id: { type: "string", minLength: 1 } }, required: ["provider", "id"], additionalProperties: false },
    strategy: { type: "string", enum: ["deterministic", "agentic"], default: "deterministic" },
    storyboardId: { type: "string" }, expectedStoryboardRevision: { type: "integer", minimum: 0 },
    expectedLinkedScriptFingerprint: { type: "string", description: "For linked scripts, supply linkedScriptFingerprint from the reviewed design preview." },
    timelineId: { type: "string" }, expectedTimelineRevision: { type: "integer", minimum: 0 }
  }, required: ["storyboardId", "expectedStoryboardRevision"], additionalProperties: false }
};

export const layoutStoryboardSpec: CapabilitySpec = {
  name: "layout_storyboard",
  description: "Compose the static layout of a revision-checked still-motion-graphics Storyboard with a vision model and save it as the board's Timeline. The agent positions and scales every image and copy layer at each shot's hold frame, may add editable shapes, and with imageModel may generate backgrounds and decoration, which join the board as decorative elements. Elements with an authored frame, lock or limits keep that placement: an edit that breaks a lock or exceeds a limit is rejected. A pixel layout check and a rendered-frame visual review gate the result. No motion is authored: a later finish_storyboard with strategy agentic keeps the layout and authors the motion. Returns status laid_out, the timeline and the new revisions. When every hard check passes but the visual review still has findings after the last round, or two rounds in a row fail the same frames, it saves the best layout and returns status needs_review with findings (a list of strings).",
  category: "write",
  inputSchema: { type: "object", properties: {
    model: { type: "object", properties: { provider: { type: "string", minLength: 1 }, id: { type: "string", minLength: 1 } }, required: ["provider", "id"], additionalProperties: false, description: "The vision language model that lays out the frames. Defaults to the session's model." },
    imageModel: { type: "object", properties: { provider: { type: "string", minLength: 1 }, id: { type: "string", minLength: 1 } }, required: ["provider", "id"], additionalProperties: false, description: "The text-to-image model for backgrounds and decoration. Without it the agent decorates with shapes only." },
    storyboardId: { type: "string" }, expectedStoryboardRevision: { type: "integer", minimum: 0 },
    timelineId: { type: "string" }, expectedTimelineRevision: { type: "integer", minimum: 0 }
  }, required: ["storyboardId", "expectedStoryboardRevision"], additionalProperties: false }
};

export const previewStoryboardDesignSpec: CapabilitySpec = {
  name: "preview_storyboard_design",
  description: "Read a revision-checked Storyboard design as an inline editable Timeline preview. Resolves owned source references and validates semantic intent/preservation before returning. No provider call, generation or document save.",
  category: "read",
  inputSchema: { type: "object", properties: {
    storyboardId: { type: "string" }, expectedStoryboardRevision: { type: "integer", minimum: 0 }
  }, required: ["storyboardId", "expectedStoryboardRevision"], additionalProperties: false }
};
export const getStoryboardOneTakeSpec: CapabilitySpec = {
  name: "get_storyboard_one_take",
  description:
    "Read a storyboard's one-take direction: the creator's prompt, the " +
    "block compiled from the board (REFS, then SHOTS as JSON), the full prompt a " +
    "render sends, the [Image N] references (the board's entity images, or " +
    "the shot stills in shot order when reference_source is `stills`), each shot's window, the total duration, the stored render " +
    "`settings` (duration_seconds, aspect_ratio, resolution, model, " +
    "reference_source; null " +
    "when unset), the `effective` values after the board's fallbacks, and " +
    "warnings.",
  inputSchema: GET_STORYBOARD_ONE_TAKE_SCHEMA,
  category: "read",
  userMessage: (params) =>
    `Reading one-take direction of storyboard ${String(params["storyboard_id"])}`
};

export const updateStoryboardOneTakeSpec: CapabilitySpec = {
  name: "update_storyboard_one_take",
  description:
    "Write a storyboard's one-take direction. `prompt` replaces the " +
    "creator's prompt. `duration_seconds`, `aspect_ratio`, `resolution`, " +
    "`model` and `reference_source` set the render settings and keep the " +
    "others. null clears " +
    "one. `shots` sets each shot's end_state and sound. " +
    "References, steps and audio are compiled from the board. Renders " +
    "nothing. Returns what get_storyboard_one_take returns.",
  inputSchema: UPDATE_STORYBOARD_ONE_TAKE_SCHEMA,
  category: "write",
  userMessage: (params) =>
    `Updating one-take direction of storyboard ${String(params["storyboard_id"])}`
};


/** Every spec this module declares, in declaration order. */
export const storyboardsSpecs: readonly CapabilitySpec[] = [
  finishStoryboardSpec,
  layoutStoryboardSpec,
  previewStoryboardDesignSpec,
  listStoryboardsSpec,
  createStoryboardSpec,
  getStoryboardSpec,
  renderStoryboardStillsSpec,
  renderStoryboardClipsSpec,
  renderStoryboardSceneClipsSpec,
  reviseStoryboardClipSpec,
  editStoryboardClipRangeSpec,
  assembleStoryboardTimelineSpec,
  deriveShotFromClipSpec,
  editStoryboardSpec,
  directStoryboardSpec,
  extractScriptFromStoryboardSpec,
  deleteStoryboardSpec,
  getStoryboardOneTakeSpec,
  updateStoryboardOneTakeSpec
];
