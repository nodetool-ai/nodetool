// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, VideoRef, Entity, ModelRef } from "../types.js";

// Director — nodetool.creative.Director
export type DirectorInputs = {
  /** Model to use for directing the screenplay. */
  model?: Connectable<ModelRef<"language_model">>;
  /** The creative brief to turn into a screenplay. */
  brief?: Connectable<string>;
  /** Optional style guidance applied across every shot. */
  style?: Connectable<string>;
  /** How many shots the screenplay should contain. */
  shot_count?: Connectable<number>;
  /** Aspect ratio for the piece (e.g. 16:9, 9:16, 1:1). */
  aspect_ratio?: Connectable<string>;
  /** The maximum number of tokens to generate. */
  max_tokens?: Connectable<number>;
};

export interface DirectorOutputs {
  screenplay: Record<string, any>;
  narration: string;
  music_prompt: string;
  title: string;
}

/**
 * Turn a creative brief into a structured screenplay of shots using an LLM.
 * creative, director, screenplay, shots, storyboard
 *
 * Use cases:
 * - Planning a short film or ad from a one-line brief
 * - Producing a shot list with camera direction and a consistent style
 * - Seeding a storyboard/timeline pipeline with a typed screenplay
 */
export function director(inputs: DirectorInputs, options?: NodeOptions): NodeWithOutputs<DirectorOutputs> {
  return createNode("nodetool.creative.Director", inputs, { id: options?.id, outputNames: ["screenplay", "narration", "music_prompt", "title"], outputTypes: {"screenplay":"dict","narration":"str","music_prompt":"str","title":"str"} });
}

// Screenplay Shots — nodetool.creative.ScreenplayShots
export type ScreenplayShotsInputs = {
  /** The screenplay to fan out into per-shot prompts. */
  screenplay?: Connectable<Record<string, unknown>>;
};

export interface ScreenplayShotsOutputs {
  shot: Record<string, any>;
  shot_prompt: string;
  index: number;
  output: string[];
}

/**
 * Fan a screenplay out into one image-generation prompt per shot.
 * creative, screenplay, shots, prompts, storyboard
 *
 * Use cases:
 * - Turning a Director screenplay into per-shot prompts
 * - Driving a keyframe generator once per shot
 * - Iterating over shots in a storyboard pipeline
 */
export function screenplayShots(inputs: ScreenplayShotsInputs, options?: NodeOptions): NodeWithOutputs<ScreenplayShotsOutputs> {
  return createNode("nodetool.creative.ScreenplayShots", inputs, { id: options?.id, outputNames: ["shot", "shot_prompt", "index", "output"], outputTypes: {"shot":"dict","shot_prompt":"str","index":"int","output":"list[str]"}, streaming: true, inputMode: "buffered", outputCorrelation: {"shot":{"kind":"iteration","source":"__execution__","group":"items"},"shot_prompt":{"kind":"iteration","source":"__execution__","group":"items"},"index":{"kind":"iteration","source":"__execution__","group":"items"},"output":{"kind":"single","source":"__execution__"}} });
}

// Apply Entities — nodetool.creative.ApplyEntities
export type ApplyEntitiesInputs = {
  /** The prompt to inject entities into. Empty text applies every entity. */
  text?: Connectable<string>;
  /** Entities whose descriptors and reference images are injected. */
  entities?: Connectable<Entity[]>;
};

export interface ApplyEntitiesOutputs {
  prompt: string;
  reference_images: ImageRef[];
}

/**
 * Inject reusable entity descriptors into a prompt for cross-shot consistency.
 * creative, entities, consistency, prompt, references
 *
 * Use cases:
 * - Keeping a character or style consistent across shots
 * - Appending canonical descriptors to a shot prompt
 * - Collecting reference images for a generation call
 */
export function applyEntities(inputs: ApplyEntitiesInputs, options?: NodeOptions): NodeWithOutputs<ApplyEntitiesOutputs> {
  return createNode("nodetool.creative.ApplyEntities", inputs, { id: options?.id, outputNames: ["prompt", "reference_images"], outputTypes: {"prompt":"str","reference_images":"list[image]"} });
}

// Shot Batch — nodetool.creative.ShotBatch
export type ShotBatchInputs = {
  /** The screenplay to flatten into per-shot generation specs. */
  screenplay?: Connectable<Record<string, unknown>>;
  /** Aspect ratio applied to every shot spec (e.g. 16:9, 9:16, 1:1). */
  aspect_ratio?: Connectable<string>;
  /** Clip length in seconds for shots without their own duration. */
  default_duration?: Connectable<number>;
};

export interface ShotBatchOutputs {
  shots: Record<string, any>[];
}

/**
 * Flatten a screenplay into generation-ready shot specs (prompt, timing, keyframe).
 * creative, shots, batch, screenplay, prompts
 *
 * Use cases:
 * - Preparing a screenplay's shots for batch keyframe/clip generation
 * - Producing one prompt + duration per shot in a single list
 * - Feeding the Shot Chain node a ready-to-render spec list
 */
export function shotBatch(inputs: ShotBatchInputs, options?: NodeOptions): NodeWithOutputs<ShotBatchOutputs, "shots"> {
  return createNode("nodetool.creative.ShotBatch", inputs, { id: options?.id, outputNames: ["shots"], outputTypes: {"shots":"list[dict]"}, defaultOutput: "shots" });
}

// Shot Chain — nodetool.creative.ShotChain
export type ShotChainInputs = {
  /** The video generation model used to animate each shot. */
  model?: Connectable<ModelRef<"video_model">>;
  /** Model for shots seeded from the previous clip's last frame. Leave empty to reuse Model. Needed only where a provider splits text-to-video and image-to-video across different model ids — kie does (kling-2.6/text-to-video vs kling-2.6/image-to-video), Gemini/Veo does not. */
  continuation_model?: Connectable<ModelRef<"video_model">>;
  /** Shot specs (from Shot Batch): each with a prompt, optional keyframe, and duration. */
  shots?: Connectable<Record<string, unknown>[]>;
  /** Aspect ratio for the generated clips (e.g. 16:9, 9:16, 1:1). */
  aspect_ratio?: Connectable<string>;
  /** Resolution for the generated clips (e.g. 720p, 1080p). */
  resolution?: Connectable<string>;
};

export interface ShotChainOutputs {
  videos: VideoRef[];
}

/**
 * Animate a list of shot specs into clips sequentially, seeding each shot's first frame from the previous clip's last frame for continuity.
 * creative, shots, video, continuity, chain
 *
 * Use cases:
 * - Turning a storyboard's shots into a continuous animated sequence
 * - Keeping motion and framing consistent across generated clips
 * - Rendering a directed shot list into a cut-ready set of videos
 */
export function shotChain(inputs: ShotChainInputs, options?: NodeOptions): NodeWithOutputs<ShotChainOutputs, "videos"> {
  return createNode("nodetool.creative.ShotChain", inputs, { id: options?.id, outputNames: ["videos"], outputTypes: {"videos":"list[video]"}, defaultOutput: "videos" });
}
