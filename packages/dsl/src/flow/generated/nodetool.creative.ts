// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode, streamNode } from "../guest-core.js";
import type { ImageRef, VideoRef, Entity, ModelRef } from "../../types.js";

// Director — nodetool.creative.Director
export type DirectorInputs = {
  /** Model to use for directing the screenplay. */
  model?: ModelRef<"language_model">;
  /** The creative brief to turn into a screenplay. */
  brief?: string;
  /** Optional style guidance applied across every shot. */
  style?: string;
  /** How many shots the screenplay should contain. */
  shot_count?: number;
  /** Aspect ratio for the piece (e.g. 16:9, 9:16, 1:1). */
  aspect_ratio?: string;
  /** The maximum number of tokens to generate. */
  max_tokens?: number;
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
export function director(inputs: DirectorInputs): Promise<DirectorOutputs> {
  return callNode<DirectorOutputs>("nodetool.creative.Director", inputs);
}

// Screenplay Shots — nodetool.creative.ScreenplayShots
export type ScreenplayShotsInputs = {
  /** The screenplay to fan out into per-shot prompts. */
  screenplay?: Record<string, unknown>;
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
export function screenplayShots(inputs: ScreenplayShotsInputs): Promise<ScreenplayShotsOutputs> {
  return callNode<ScreenplayShotsOutputs>("nodetool.creative.ScreenplayShots", inputs);
}

screenplayShots.stream = function (inputs: ScreenplayShotsInputs): AsyncIterable<Partial<ScreenplayShotsOutputs>> {
  return streamNode<Partial<ScreenplayShotsOutputs>>("nodetool.creative.ScreenplayShots", inputs);
};

// Apply Entities — nodetool.creative.ApplyEntities
export type ApplyEntitiesInputs = {
  /** The prompt to inject entities into. Empty text applies every entity. */
  text?: string;
  /** Entities whose descriptors and reference images are injected. */
  entities?: Entity[];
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
export function applyEntities(inputs: ApplyEntitiesInputs): Promise<ApplyEntitiesOutputs> {
  return callNode<ApplyEntitiesOutputs>("nodetool.creative.ApplyEntities", inputs);
}

// Shot Batch — nodetool.creative.ShotBatch
export type ShotBatchInputs = {
  /** The screenplay to flatten into per-shot generation specs. */
  screenplay?: Record<string, unknown>;
  /** Aspect ratio applied to every shot spec (e.g. 16:9, 9:16, 1:1). */
  aspect_ratio?: string;
  /** Clip length in seconds for shots without their own duration. */
  default_duration?: number;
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
export function shotBatch(inputs: ShotBatchInputs): Promise<ShotBatchOutputs> {
  return callNode<ShotBatchOutputs>("nodetool.creative.ShotBatch", inputs);
}

// Shot Chain — nodetool.creative.ShotChain
export type ShotChainInputs = {
  /** The video generation model used to animate each shot. */
  model?: ModelRef<"video_model">;
  /** Model for shots seeded from the previous clip's last frame. Leave empty to reuse Model. Needed only where a provider splits text-to-video and image-to-video across different model ids — kie does (kling-2.6/text-to-video vs kling-2.6/image-to-video), Gemini/Veo does not. */
  continuation_model?: ModelRef<"video_model">;
  /** Shot specs (from Shot Batch): each with a prompt, optional keyframe, and duration. */
  shots?: Record<string, unknown>[];
  /** Aspect ratio for the generated clips (e.g. 16:9, 9:16, 1:1). */
  aspect_ratio?: string;
  /** Resolution for the generated clips (e.g. 720p, 1080p). */
  resolution?: string;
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
export function shotChain(inputs: ShotChainInputs): Promise<ShotChainOutputs> {
  return callNode<ShotChainOutputs>("nodetool.creative.ShotChain", inputs);
}
