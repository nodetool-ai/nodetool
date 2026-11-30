// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef } from "../../types.js";

// Color Overlay — lib.image.effects.ColorOverlay
export type ColorOverlayInputs = {
  /** Input image */
  image: ImageRef;
  /** Overlay color */
  color?: unknown;
  /** Amount */
  amount?: number;
};

export interface ColorOverlayOutputs {
  output: ImageRef;
}

/**
 * Tint an image with a constant colour while preserving source coverage.
 * image, overlay, tint, layer effect
 */
export function colorOverlay(inputs: ColorOverlayInputs): Promise<ColorOverlayOutputs> {
  return callNode<ColorOverlayOutputs>("lib.image.effects.ColorOverlay", inputs);
}

// Outline — lib.image.effects.Outline
export type OutlineInputs = {
  /** Input image */
  image: ImageRef;
  /** Outline color */
  color?: unknown;
  /** Width (px) */
  width?: number;
  /** Alpha threshold */
  threshold?: number;
};

export interface OutlineOutputs {
  output: ImageRef;
}

/**
 * Draw a flat outline / stroke around the source silhouette.
 * image, outline, stroke, edge, layer effect
 */
export function outline(inputs: OutlineInputs): Promise<OutlineOutputs> {
  return callNode<OutlineOutputs>("lib.image.effects.Outline", inputs);
}

// Drop Shadow — lib.image.effects.DropShadow
export type DropShadowInputs = {
  /** Input image */
  image: ImageRef;
  /** Shadow color */
  color?: unknown;
  /** Offset X */
  offset_x?: number;
  /** Offset Y */
  offset_y?: number;
  /** Radius (px) */
  radius?: number;
  /** Intensity */
  intensity?: number;
};

export interface DropShadowOutputs {
  output: ImageRef;
}

/**
 * Cast a soft drop shadow behind the source silhouette.
 * image, drop shadow, layer effect, blur
 */
export function dropShadow(inputs: DropShadowInputs): Promise<DropShadowOutputs> {
  return callNode<DropShadowOutputs>("lib.image.effects.DropShadow", inputs);
}

// Glow — lib.image.effects.Glow
export type GlowInputs = {
  /** Input image */
  image: ImageRef;
  /** Threshold */
  threshold?: number;
  /** Softness */
  softness?: number;
  /** Radius (px) */
  radius?: number;
  /** Intensity */
  intensity?: number;
};

export interface GlowOutputs {
  output: ImageRef;
}

/**
 * Bloom / glow effect: bright-pass + blur + additive composite over source.
 * image, glow, bloom, layer effect, blur
 */
export function glow(inputs: GlowInputs): Promise<GlowOutputs> {
  return callNode<GlowOutputs>("lib.image.effects.Glow", inputs);
}

// Add Blend — lib.image.effects.Add
export type AddInputs = {
  /** Input image */
  image: ImageRef;
  /** Image added on top of the source */
  over?: ImageRef;
  /** Gain */
  gain?: number;
};

export interface AddOutputs {
  output: ImageRef;
}

/**
 * Additive composite of two images: out = source + over × gain.
 * image, add, blend, composite
 */
export function add(inputs: AddInputs): Promise<AddOutputs> {
  return callNode<AddOutputs>("lib.image.effects.Add", inputs);
}
