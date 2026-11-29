// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode, streamNode } from "../guest-core.js";
import type { ImageRef, AudioRef, Entity, GameSlotSpec } from "../../types.js";

// Sprite Sheet — nodetool.game.SpriteSheet
export type SpriteSheetInputs = {
  /** The generated sprite sheet. */
  image: ImageRef;
  /** The manifest slot to fill, straight from LoadGameTemplate or SlotPrompt. When connected it supplies slot_id and the numbers below, so the fields beside it are ignored. */
  slot?: GameSlotSpec;
  /** Pixel width of one frame. */
  cell_width?: number;
  /** Pixel height of one frame. */
  cell_height?: number;
  /** Animation name to frame count, in sheet order. A dict or a JSON object string, e.g. {"idle": 4, "run": 8}. */
  animations?: Record<string, unknown>;
  /** Frames per second for every animation. */
  fps?: number;
  /** The manifest slot this sheet fills, e.g. player. */
  slot_id?: string;
  /** Per-animation loop overrides, name to boolean. By default every animation loops except jump, hurt, die and attack. */
  loop?: Record<string, unknown>;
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
export function spriteSheet(inputs: SpriteSheetInputs): Promise<SpriteSheetOutputs> {
  return callNode<SpriteSheetOutputs>("nodetool.game.SpriteSheet", inputs);
}

// Tileset — nodetool.game.Tileset
export type TilesetInputs = {
  /** The generated tileset sheet. */
  image: ImageRef;
  /** The manifest slot to fill, straight from LoadGameTemplate or SlotPrompt. When connected it supplies slot_id and the numbers below, so the fields beside it are ignored. */
  slot?: GameSlotSpec;
  /** Pixel width of one tile. */
  cell_width?: number;
  /** Pixel height of one tile. */
  cell_height?: number;
  /** Number of distinct tiles on the sheet, row-major from the top left. */
  count?: number;
  /** The manifest slot this tileset fills, e.g. tiles.ground. */
  slot_id?: string;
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
export function tileset(inputs: TilesetInputs): Promise<TilesetOutputs> {
  return callNode<TilesetOutputs>("nodetool.game.Tileset", inputs);
}

// Seamless Image — nodetool.game.SeamlessImage
export type SeamlessImageInputs = {
  /** The generated image. */
  image: ImageRef;
  /** The manifest slot to fill, straight from LoadGameTemplate or SlotPrompt. When connected it supplies slot_id and the numbers below, so the fields beside it are ignored. */
  slot?: GameSlotSpec;
  /** The manifest slot this image fills, e.g. bg.far. */
  slot_id?: string;
  /** Compare the left and right columns. When off, seamless_x is reported false. */
  check_x?: boolean;
  /** Compare the top and bottom rows. When off, seamless_y is reported false. */
  check_y?: boolean;
  /** Largest mean absolute per-channel difference (0-255) between opposite edges that still counts as seamless. */
  threshold?: number;
  /** Blend the outer 10% on each checked axis before measuring. Preserves dimensions and the center, but softens detail near the edges. */
  repair?: boolean;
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
export function seamlessImage(inputs: SeamlessImageInputs): Promise<SeamlessImageOutputs> {
  return callNode<SeamlessImageOutputs>("nodetool.game.SeamlessImage", inputs);
}

// Game Sound Effect — nodetool.game.SoundEffect
export type SoundEffectInputs = {
  /** The generated sound effect. */
  audio: AudioRef;
  /** The manifest slot to fill, straight from LoadGameTemplate or SlotPrompt. When connected it supplies slot_id and seconds, so the fields beside it are ignored. */
  slot?: GameSlotSpec;
  /** The manifest slot this clip fills, e.g. sfx.jump. */
  slot_id?: string;
  /** Target length from the manifest slot. */
  seconds?: number;
  /** Cut the clip to the target length with a 10 ms fade-out. */
  trim?: boolean;
};

export interface SoundEffectOutputs {
  output: AudioRef;
  fill: Record<string, any>;
}

/**
 * Fits a clip to a game template's sound-effect slot: trims it to the target length with a short fade-out and stamps it with the slot fill.
 * audio, game, sfx
 */
export function soundEffect(inputs: SoundEffectInputs): Promise<SoundEffectOutputs> {
  return callNode<SoundEffectOutputs>("nodetool.game.SoundEffect", inputs);
}

// Game Music Loop — nodetool.game.MusicLoop
export type MusicLoopInputs = {
  /** The generated music track. */
  audio: AudioRef;
  /** The manifest slot to fill, straight from LoadGameTemplate or SlotPrompt. When connected it supplies slot_id and seconds, so the fields beside it are ignored. */
  slot?: GameSlotSpec;
  /** The manifest slot this track fills, e.g. music.level. */
  slot_id?: string;
  /** Target length from the manifest slot. */
  seconds?: number;
  /** How much of the tail is blended into the head to close the loop. */
  crossfade_ms?: number;
  /** Cut the track to the target length before closing the loop. */
  trim?: boolean;
};

export interface MusicLoopOutputs {
  output: AudioRef;
  fill: Record<string, any>;
}

/**
 * Fits a track to a game template's music slot: trims it to the target length and crossfades the end into the start so it loops without a click.
 * audio, game, music, loop
 */
export function musicLoop(inputs: MusicLoopInputs): Promise<MusicLoopOutputs> {
  return callNode<MusicLoopOutputs>("nodetool.game.MusicLoop", inputs);
}

// Load Game Template — nodetool.game.LoadGameTemplate
export type LoadGameTemplateInputs = {
  /** Template */
  template?: string;
};

export interface LoadGameTemplateOutputs {
  manifest: Record<string, any>;
  slots: GameSlotSpec[];
  slot: GameSlotSpec;
}

/** Read a native game template's asset slots for generation. */
export function loadGameTemplate(inputs: LoadGameTemplateInputs): Promise<LoadGameTemplateOutputs> {
  return callNode<LoadGameTemplateOutputs>("nodetool.game.LoadGameTemplate", inputs);
}

loadGameTemplate.stream = function (inputs: LoadGameTemplateInputs): AsyncIterable<Partial<LoadGameTemplateOutputs>> {
  return streamNode<Partial<LoadGameTemplateOutputs>>("nodetool.game.LoadGameTemplate", inputs);
};

// Slot Prompt — nodetool.game.SlotPrompt
export type SlotPromptInputs = {
  /** Slot */
  slot?: GameSlotSpec;
  /** Style */
  style?: Entity;
  /** Cast */
  cast?: Entity[];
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
export function slotPrompt(inputs: SlotPromptInputs): Promise<SlotPromptOutputs> {
  return callNode<SlotPromptOutputs>("nodetool.game.SlotPrompt", inputs);
}

// Stage Game Assets — nodetool.game.StageGameAssets
export type StageGameAssetsInputs = {
  /** Template */
  template?: string;
  /** Game ID */
  game_id?: string;
  /** Checked assets */
  fills?: (ImageRef | AudioRef)[];
  /** Preparation by slot */
  preparation?: Record<string, unknown>;
  /** Shared style image asset ID */
  reference_asset_id?: string;
  /** Font asset URIs by logical ID */
  fonts?: Record<string, unknown>;
};

export interface StageGameAssetsOutputs {
  output: Record<string, any>;
  bindings: Record<string, any>;
  paths: string[];
}

/** Validate generated media and stage candidate bindings for a native game. */
export function stageGameAssets(inputs: StageGameAssetsInputs): Promise<StageGameAssetsOutputs> {
  return callNode<StageGameAssetsOutputs>("nodetool.game.StageGameAssets", inputs);
}
