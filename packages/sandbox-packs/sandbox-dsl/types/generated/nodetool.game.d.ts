// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, AudioRef, Entity, GameSlotSpec } from "../types.js";
export type SpriteSheetInputs = {
    /** The generated sprite sheet. */
    image: Connectable<ImageRef>;
    /** The manifest slot to fill, straight from LoadGameTemplate or SlotPrompt. When connected it supplies slot_id and the numbers below, so the fields beside it are ignored. */
    slot?: Connectable<GameSlotSpec>;
    /** Pixel width of one frame. */
    cell_width?: Connectable<number>;
    /** Pixel height of one frame. */
    cell_height?: Connectable<number>;
    /** Animation name to frame count, in sheet order. A dict or a JSON object string, e.g. {"idle": 4, "run": 8}. */
    animations?: Connectable<Record<string, unknown>>;
    /** Frames per second for every animation. */
    fps?: Connectable<number>;
    /** The manifest slot this sheet fills, e.g. player. */
    slot_id?: Connectable<string>;
    /** Per-animation loop overrides, name to boolean. By default every animation loops except jump, hurt, die and attack. */
    loop?: Connectable<Record<string, unknown>>;
};
export interface SpriteSheetOutputs {
    output: ImageRef;
    fill: Record<string, any>;
}
/**
 * Describe a generated sprite sheet for a game slot: derive the grid from the cell size, assign each animation a row-major frame range, and stamp the image with the slot fill.
 * game, sprite, spritesheet, animation, slot
 *
 * Use cases:
 * - Fill a spritesheet slot of a game template from a generated sheet
 * - Record frame regions and loop flags without slicing the image
 * - Reject sheets whose size does not match the cell or hold too few frames
 */
export declare function spriteSheet(inputs: SpriteSheetInputs, options?: NodeOptions): NodeWithOutputs<SpriteSheetOutputs>;
export type TilesetInputs = {
    /** The generated tileset sheet. */
    image: Connectable<ImageRef>;
    /** The manifest slot to fill, straight from LoadGameTemplate or SlotPrompt. When connected it supplies slot_id and the numbers below, so the fields beside it are ignored. */
    slot?: Connectable<GameSlotSpec>;
    /** Pixel width of one tile. */
    cell_width?: Connectable<number>;
    /** Pixel height of one tile. */
    cell_height?: Connectable<number>;
    /** Number of distinct tiles on the sheet, row-major from the top left. */
    count?: Connectable<number>;
    /** The manifest slot this tileset fills, e.g. tiles.ground. */
    slot_id?: Connectable<string>;
};
export interface TilesetOutputs {
    output: ImageRef;
    fill: Record<string, any>;
}
/**
 * Describe a generated tileset for a game slot: derive the grid from the cell size and stamp the image with the slot fill.
 * game, tileset, tiles, tilemap, slot
 *
 * Use cases:
 * - Fill a tileset slot of a game template from a generated sheet
 * - Record the cell size and tile count without slicing the image
 * - Reject sheets whose size does not match the cell or hold too few tiles
 */
export declare function tileset(inputs: TilesetInputs, options?: NodeOptions): NodeWithOutputs<TilesetOutputs>;
export type SeamlessImageInputs = {
    /** The generated image. */
    image: Connectable<ImageRef>;
    /** The manifest slot to fill, straight from LoadGameTemplate or SlotPrompt. When connected it supplies slot_id and the numbers below, so the fields beside it are ignored. */
    slot?: Connectable<GameSlotSpec>;
    /** The manifest slot this image fills, e.g. bg.far. */
    slot_id?: Connectable<string>;
    /** Compare the left and right columns. When off, seamless_x is reported false. */
    check_x?: Connectable<boolean>;
    /** Compare the top and bottom rows. When off, seamless_y is reported false. */
    check_y?: Connectable<boolean>;
    /** Largest mean absolute per-channel difference (0-255) between opposite edges that still counts as seamless. */
    threshold?: Connectable<number>;
    /** Blend the outer 10% on each checked axis before measuring. Preserves dimensions and the center, but softens detail near the edges. */
    repair?: Connectable<boolean>;
};
export interface SeamlessImageOutputs {
    output: ImageRef;
    fill: Record<string, any>;
}
/**
 * Describe a generated image for a game slot: measure it, compare its opposite edges to decide whether it tiles, and stamp the image with the slot fill.
 * game, image, seamless, tileable, background, slot
 *
 * Use cases:
 * - Fill an image slot of a game template from a generated background
 * - Prove a background tiles horizontally before use in a scrolling scene
 * - Reject images that a template expects to tile but do not
 */
export declare function seamlessImage(inputs: SeamlessImageInputs, options?: NodeOptions): NodeWithOutputs<SeamlessImageOutputs>;
export type SoundEffectInputs = {
    /** The generated sound effect. */
    audio: Connectable<AudioRef>;
    /** The manifest slot to fill, straight from LoadGameTemplate or SlotPrompt. When connected it supplies slot_id and seconds, so the fields beside it are ignored. */
    slot?: Connectable<GameSlotSpec>;
    /** The manifest slot this clip fills, e.g. sfx.jump. */
    slot_id?: Connectable<string>;
    /** Target length from the manifest slot. */
    seconds?: Connectable<number>;
    /** Cut the clip to the target length with a 10 ms fade-out. */
    trim?: Connectable<boolean>;
};
export interface SoundEffectOutputs {
    output: AudioRef;
    fill: Record<string, any>;
}
/**
 * Fits a clip to a game template's sound-effect slot: trims it to the target length with a short fade-out and stamps it with the slot fill.
 * audio, game, sfx
 */
export declare function soundEffect(inputs: SoundEffectInputs, options?: NodeOptions): NodeWithOutputs<SoundEffectOutputs>;
export type MusicLoopInputs = {
    /** The generated music track. */
    audio: Connectable<AudioRef>;
    /** The manifest slot to fill, straight from LoadGameTemplate or SlotPrompt. When connected it supplies slot_id and seconds, so the fields beside it are ignored. */
    slot?: Connectable<GameSlotSpec>;
    /** The manifest slot this track fills, e.g. music.level. */
    slot_id?: Connectable<string>;
    /** Target length from the manifest slot. */
    seconds?: Connectable<number>;
    /** How much of the tail is blended into the head to close the loop. */
    crossfade_ms?: Connectable<number>;
    /** Cut the track to the target length before closing the loop. */
    trim?: Connectable<boolean>;
};
export interface MusicLoopOutputs {
    output: AudioRef;
    fill: Record<string, any>;
}
/**
 * Fits a track to a game template's music slot: trims it to the target length and crossfades the end into the start so it loops without a click.
 * audio, game, music, loop
 */
export declare function musicLoop(inputs: MusicLoopInputs, options?: NodeOptions): NodeWithOutputs<MusicLoopOutputs>;
export type LoadGameTemplateInputs = {
    /** Template */
    template?: Connectable<string>;
};
export interface LoadGameTemplateOutputs {
    manifest: Record<string, any>;
    slots: GameSlotSpec[];
    slot: GameSlotSpec;
}
/** Read a native game template's asset slots for generation. */
export declare function loadGameTemplate(inputs: LoadGameTemplateInputs, options?: NodeOptions): NodeWithOutputs<LoadGameTemplateOutputs>;
export type SlotPromptInputs = {
    /** Slot */
    slot?: Connectable<GameSlotSpec>;
    /** Style */
    style?: Connectable<Entity>;
    /** Cast */
    cast?: Connectable<Entity[]>;
};
export interface SlotPromptOutputs {
    prompt: string;
    width: number;
    height: number;
    kind: string;
    checker: Record<string, any>;
    seconds: number;
    reference_images: ImageRef[];
    reference_asset_id: string;
}
/** Turn a native game asset slot into a generation prompt and checker properties. */
export declare function slotPrompt(inputs: SlotPromptInputs, options?: NodeOptions): NodeWithOutputs<SlotPromptOutputs>;
export type StageGameAssetsInputs = {
    /** Template */
    template?: Connectable<string>;
    /** Game ID */
    game_id?: Connectable<string>;
    /** Checked assets */
    fills?: Connectable<(ImageRef | AudioRef)[]>;
    /** Preparation by slot */
    preparation?: Connectable<Record<string, unknown>>;
    /** Shared style image asset ID */
    reference_asset_id?: Connectable<string>;
    /** Font asset URIs by logical ID */
    fonts?: Connectable<Record<string, unknown>>;
};
export interface StageGameAssetsOutputs {
    output: Record<string, any>;
    bindings: Record<string, any>;
    paths: string[];
}
/** Validate generated media and stage candidate bindings for a native game. */
export declare function stageGameAssets(inputs: StageGameAssetsInputs, options?: NodeOptions): NodeWithOutputs<StageGameAssetsOutputs>;
