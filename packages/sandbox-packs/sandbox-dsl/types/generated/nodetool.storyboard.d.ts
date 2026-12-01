// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, VideoRef, StoryboardRef, Entity, ModelRef } from "../types.js";
export type LoadStoryboardInputs = {
    /** The board to read. */
    storyboard?: Connectable<StoryboardRef>;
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
export declare function loadStoryboard(inputs: LoadStoryboardInputs, options?: NodeOptions): NodeWithOutputs<LoadStoryboardOutputs>;
export type StoryboardShotsInputs = {
    /** The board whose shots to stream. */
    storyboard?: Connectable<StoryboardRef>;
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
export declare function storyboardShots(inputs: StoryboardShotsInputs, options?: NodeOptions): NodeWithOutputs<StoryboardShotsOutputs>;
export type CreateStoryboardInputs = {
    /** The screenplay to save, usually from the Director node. */
    screenplay?: Connectable<Record<string, unknown>>;
    /** Board name. Defaults to the screenplay's title. With reuse_existing it is also the board's identity across runs. */
    name?: Connectable<string>;
    /** The brief the board was directed from, shown in the board editor. */
    brief?: Connectable<string>;
    /** Library entities the board's shots are seasoned with. A shot that names an entity gets its descriptor and reference image when rendered. */
    cast?: Connectable<Entity[]>;
    /** The board's still model. Render Stills uses it unless its own input overrides it. */
    image_model?: Connectable<ModelRef<"image_model">>;
    /** The board's clip model. Render Clips uses it unless its own input overrides it. */
    video_model?: Connectable<ModelRef<"video_model">>;
    /** Project to create the board in. Empty uses the default project. */
    project?: Connectable<string>;
    /** Return the board this node made under the same name last run instead of creating another, so a re-run renders only what is stale. */
    reuse_existing?: Connectable<boolean>;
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
export declare function createStoryboard(inputs: CreateStoryboardInputs, options?: NodeOptions): NodeWithOutputs<CreateStoryboardOutputs>;
export type RecastStoryboardInputs = {
    /** The template board to copy. It is never written. */
    storyboard?: Connectable<StoryboardRef>;
    /** Entities to put in the copy. Each replaces the board entity named in `replaces`, or the board's single entity of the same kind. */
    cast?: Connectable<Entity[]>;
    /** Board entity id or name each cast member stands in for, in cast order. Leave an entry empty to infer it from the entity's kind. */
    replaces?: Connectable<string[]>;
    /** Name for the copy. Defaults to the template's name plus the new cast. */
    name?: Connectable<string>;
    /** Re-derive the copy this mapping made last time instead of creating a second one, so a re-run pays only for what changed. */
    reuse_existing?: Connectable<boolean>;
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
export declare function recastStoryboard(inputs: RecastStoryboardInputs, options?: NodeOptions): NodeWithOutputs<RecastStoryboardOutputs>;
export type RenderStillsInputs = {
    /** The board whose stills to render. */
    storyboard?: Connectable<StoryboardRef>;
    /** Shot ids, indices or slugs to render. Empty renders every shot the gates allow. */
    targets?: Connectable<string[]>;
    /** Most shots this call renders. The rest are reported as skipped, not rendered. */
    max_shots?: Connectable<number>;
    /** Renders in flight at once. */
    concurrency?: Connectable<number>;
    /** Skip a shot whose still already matches what the board would render. */
    only_stale?: Connectable<boolean>;
    /** Overrides the board's still model for this call. */
    image_model?: Connectable<ModelRef<"image_model">>;
    /** Render the board as it was picked, rather than only one this run derived. */
    allow_writes?: Connectable<boolean>;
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
export declare function renderStills(inputs: RenderStillsInputs, options?: NodeOptions): NodeWithOutputs<RenderStillsOutputs>;
export type RenderClipsInputs = {
    /** The board whose clips to render. */
    storyboard?: Connectable<StoryboardRef>;
    /** Shot ids, indices or slugs to render. Empty renders every shot the gates allow. */
    targets?: Connectable<string[]>;
    /** Most shots this call renders. The rest are reported as skipped, not rendered. */
    max_shots?: Connectable<number>;
    /** Skip a keyframe-mode shot that has no selected still, instead of spending on a clip with nothing to animate. */
    require_keyframe?: Connectable<boolean>;
    /** Renders in flight at once. */
    concurrency?: Connectable<number>;
    /** Skip a shot whose clip already matches what the board would render. */
    only_stale?: Connectable<boolean>;
    /** Overrides the board's clip model for this call. */
    video_model?: Connectable<ModelRef<"video_model">>;
    /** Render the board as it was picked, rather than only one this run derived. */
    allow_writes?: Connectable<boolean>;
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
export declare function renderClips(inputs: RenderClipsInputs, options?: NodeOptions): NodeWithOutputs<RenderClipsOutputs>;
export type AssembleTimelineInputs = {
    /** The board to cut. */
    storyboard?: Connectable<StoryboardRef>;
    /** Name for the sequence. Defaults to the board's name. */
    name?: Connectable<string>;
    /** Frame rate of the assembled sequence. */
    fps?: Connectable<number>;
    /** Cut the board as it was picked, rather than only one this run derived. */
    allow_writes?: Connectable<boolean>;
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
export declare function assembleTimeline(inputs: AssembleTimelineInputs, options?: NodeOptions): NodeWithOutputs<AssembleTimelineOutputs>;
