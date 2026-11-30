// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode, streamNode } from "../guest-core.js";
import type { ImageRef, VideoRef, StoryboardRef, Entity, ModelRef } from "../../types.js";

// Load Storyboard — nodetool.storyboard.LoadStoryboard
export type LoadStoryboardInputs = {
  /** The board to read. */
  storyboard?: StoryboardRef;
};

export interface LoadStoryboardOutputs {
  storyboard: StoryboardRef;
  shots: Record<string, any>[];
  entities: Entity[];
  style: string;
  aspect_ratio: string;
  name: string;
  image_model: ModelRef<"image_model">;
  video_model: ModelRef<"video_model">;
  shot_count: number;
}

/**
 * Read a persisted storyboard's shots, cast and settings.
 * storyboard, board, shots, entities, load
 *
 * Use cases:
 * - Feed a board's shots into a batch
 * - Read the cast a board was directed with
 * - Branch a workflow on a board's shot count
 */
export function loadStoryboard(inputs: LoadStoryboardInputs): Promise<LoadStoryboardOutputs> {
  return callNode<LoadStoryboardOutputs>("nodetool.storyboard.LoadStoryboard", inputs);
}

// Storyboard Shots — nodetool.storyboard.StoryboardShots
export type StoryboardShotsInputs = {
  /** The board whose shots to stream. */
  storyboard?: StoryboardRef;
};

export interface StoryboardShotsOutputs {
  shot: Record<string, any>;
  index: number;
  slug: string;
  keyframe: ImageRef;
  clip: VideoRef;
  output: Record<string, any>[];
}

/**
 * Fan a persisted storyboard out into one message per shot, with its rendered still and clip.
 * storyboard, shots, iterate, keyframe, clip
 *
 * Use cases:
 * - Driving a per-shot pipeline from an approved board
 * - Collecting a board's stills or clips downstream
 * - Iterating over shots without re-directing them
 */
export function storyboardShots(inputs: StoryboardShotsInputs): Promise<StoryboardShotsOutputs> {
  return callNode<StoryboardShotsOutputs>("nodetool.storyboard.StoryboardShots", inputs);
}

storyboardShots.stream = function (inputs: StoryboardShotsInputs): AsyncIterable<Partial<StoryboardShotsOutputs>> {
  return streamNode<Partial<StoryboardShotsOutputs>>("nodetool.storyboard.StoryboardShots", inputs);
};

// Create Storyboard — nodetool.storyboard.CreateStoryboard
export type CreateStoryboardInputs = {
  /** The screenplay to save, usually from the Director node. */
  screenplay?: Record<string, unknown>;
  /** Board name. Defaults to the screenplay's title. With reuse_existing it is also the board's identity across runs. */
  name?: string;
  /** The brief the board was directed from, shown in the board editor. */
  brief?: string;
  /** Library entities the board's shots are seasoned with. A shot that names an entity gets its descriptor and reference image when rendered. */
  cast?: Entity[];
  /** The board's still model. Render Stills uses it unless its own input overrides it. */
  image_model?: ModelRef<"image_model">;
  /** The board's clip model. Render Clips uses it unless its own input overrides it. */
  video_model?: ModelRef<"video_model">;
  /** Project to create the board in. Empty uses the default project. */
  project?: string;
  /** Return the board this node made under the same name last run instead of creating another, so a re-run renders only what is stale. */
  reuse_existing?: boolean;
};

export interface CreateStoryboardOutputs {
  storyboard: StoryboardRef;
  shots: Record<string, any>[];
  shot_count: number;
  created: boolean;
}

/**
 * Save a Director screenplay as a storyboard you can open, edit and render.
 * storyboard, create, screenplay, director, shots, board
 *
 * Use cases:
 * - Turning a brief into a board: Director -> Create Storyboard -> Render Stills
 * - Handing a generated shot list to a person for review in the board editor
 * - Casting library entities into a new board
 */
export function createStoryboard(inputs: CreateStoryboardInputs): Promise<CreateStoryboardOutputs> {
  return callNode<CreateStoryboardOutputs>("nodetool.storyboard.CreateStoryboard", inputs);
}

// Recast Storyboard — nodetool.storyboard.RecastStoryboard
export type RecastStoryboardInputs = {
  /** The template board to copy. It is never written. */
  storyboard?: StoryboardRef;
  /** Entities to put in the copy. Each replaces the board entity named in `replaces`, or the board's single entity of the same kind. */
  cast?: Entity[];
  /** Board entity id or name each cast member stands in for, in cast order. Leave an entry empty to infer it from the entity's kind. */
  replaces?: string[];
  /** Name for the copy. Defaults to the template's name plus the new cast. */
  name?: string;
  /** Re-derive the copy this mapping made last time instead of creating a second one, so a re-run pays only for what changed. */
  reuse_existing?: boolean;
};

export interface RecastStoryboardOutputs {
  storyboard: StoryboardRef;
  invalidated: string[];
  kept: string[];
}

/**
 * Copy an approved storyboard onto a new cast, keeping every frame whose prompt did not change.
 * storyboard, recast, variant, batch, entities
 *
 * Use cases:
 * - Re-running an approved board for another product
 * - Swapping the actor or location in a template
 * - Producing one variant per SKU without re-directing
 */
export function recastStoryboard(inputs: RecastStoryboardInputs): Promise<RecastStoryboardOutputs> {
  return callNode<RecastStoryboardOutputs>("nodetool.storyboard.RecastStoryboard", inputs);
}

// Render Stills — nodetool.storyboard.RenderStills
export type RenderStillsInputs = {
  /** The board whose stills to render. */
  storyboard?: StoryboardRef;
  /** Shot ids, indices or slugs to render. Empty renders every shot the gates allow. */
  targets?: string[];
  /** Most shots this call renders. The rest are reported as skipped, not rendered. */
  max_shots?: number;
  /** Renders in flight at once. */
  concurrency?: number;
  /** Skip a shot whose still already matches what the board would render. */
  only_stale?: boolean;
  /** Overrides the board's still model for this call. */
  image_model?: ModelRef<"image_model">;
  /** Render the board as it was picked, rather than only one this run derived. */
  allow_writes?: boolean;
};

export interface RenderStillsOutputs {
  storyboard: StoryboardRef;
  keyframes: ImageRef[];
  rendered: string[];
  skipped: string[];
  failed: string[];
}

/**
 * Render the keyframe of every stale shot on a storyboard and save it onto the board.
 * storyboard, keyframe, still, render, batch
 *
 * Use cases:
 * - Filling a recast board's frames before the clips
 * - Re-rendering only the shots a template edit changed
 * - Stopping a batch at the stills to review the spend
 */
export function renderStills(inputs: RenderStillsInputs): Promise<RenderStillsOutputs> {
  return callNode<RenderStillsOutputs>("nodetool.storyboard.RenderStills", inputs);
}

// Render Clips — nodetool.storyboard.RenderClips
export type RenderClipsInputs = {
  /** The board whose clips to render. */
  storyboard?: StoryboardRef;
  /** Shot ids, indices or slugs to render. Empty renders every shot the gates allow. */
  targets?: string[];
  /** Most shots this call renders. The rest are reported as skipped, not rendered. */
  max_shots?: number;
  /** Skip a keyframe-mode shot that has no selected still, instead of spending on a clip with nothing to animate. */
  require_keyframe?: boolean;
  /** Renders in flight at once. */
  concurrency?: number;
  /** Skip a shot whose clip already matches what the board would render. */
  only_stale?: boolean;
  /** Overrides the board's clip model for this call. */
  video_model?: ModelRef<"video_model">;
  /** Render the board as it was picked, rather than only one this run derived. */
  allow_writes?: boolean;
};

export interface RenderClipsOutputs {
  storyboard: StoryboardRef;
  clips: VideoRef[];
  rendered: string[];
  skipped: string[];
  failed: string[];
}

/**
 * Animate every stale shot on a storyboard and save the clip onto the board.
 * storyboard, clip, video, render, batch
 *
 * Use cases:
 * - Turning approved stills into shots
 * - Re-rendering only the clips a recast invalidated
 * - Bounding what one run spends on video
 */
export function renderClips(inputs: RenderClipsInputs): Promise<RenderClipsOutputs> {
  return callNode<RenderClipsOutputs>("nodetool.storyboard.RenderClips", inputs);
}

// Assemble Timeline — nodetool.storyboard.AssembleTimeline
export type AssembleTimelineInputs = {
  /** The board to cut. */
  storyboard?: StoryboardRef;
  /** Name for the sequence. Defaults to the board's name. */
  name?: string;
  /** Frame rate of the assembled sequence. */
  fps?: number;
  /** Cut the board as it was picked, rather than only one this run derived. */
  allow_writes?: boolean;
};

export interface AssembleTimelineOutputs {
  timeline: any;
  skipped_shots: string[];
  retimed: Record<string, any>[];
}

/**
 * Cut a storyboard's rendered shots into a timeline, inheriting the template's cut when the board is a copy.
 * storyboard, timeline, assemble, cut, edit
 *
 * Use cases:
 * - Turning a finished board into an editable sequence
 * - Giving every recast copy the approved cut, titles and music
 * - Re-cutting a board after re-rendering some shots
 */
export function assembleTimeline(inputs: AssembleTimelineInputs): Promise<AssembleTimelineOutputs> {
  return callNode<AssembleTimelineOutputs>("nodetool.storyboard.AssembleTimeline", inputs);
}
