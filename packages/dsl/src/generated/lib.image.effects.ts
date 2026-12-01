// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef } from "../types.js";

// Color Overlay — lib.image.effects.ColorOverlay
export type ColorOverlayInputs = {
  /** Input image */
  image: Connectable<ImageRef>;
  /** Overlay color */
  color?: Connectable<unknown>;
  /** Amount */
  amount?: Connectable<number>;
};

export interface ColorOverlayOutputs {
  output: ImageRef;
}

/**
 * Tint an image with a constant colour while preserving source coverage.
 * image, overlay, tint, layer effect
 */
export function colorOverlay(inputs: ColorOverlayInputs, options?: NodeOptions): NodeWithOutputs<ColorOverlayOutputs, "output"> {
  return createNode("lib.image.effects.ColorOverlay", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Outline — lib.image.effects.Outline
export type OutlineInputs = {
  /** Input image */
  image: Connectable<ImageRef>;
  /** Outline color */
  color?: Connectable<unknown>;
  /** Width (px) */
  width?: Connectable<number>;
  /** Alpha threshold */
  threshold?: Connectable<number>;
};

export interface OutlineOutputs {
  output: ImageRef;
}

/**
 * Draw a flat outline / stroke around the source silhouette.
 * image, outline, stroke, edge, layer effect
 */
export function outline(inputs: OutlineInputs, options?: NodeOptions): NodeWithOutputs<OutlineOutputs, "output"> {
  return createNode("lib.image.effects.Outline", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Drop Shadow — lib.image.effects.DropShadow
export type DropShadowInputs = {
  /** Input image */
  image: Connectable<ImageRef>;
  /** Shadow color */
  color?: Connectable<unknown>;
  /** Offset X */
  offset_x?: Connectable<number>;
  /** Offset Y */
  offset_y?: Connectable<number>;
  /** Radius (px) */
  radius?: Connectable<number>;
  /** Intensity */
  intensity?: Connectable<number>;
};

export interface DropShadowOutputs {
  output: ImageRef;
}

/**
 * Cast a soft drop shadow behind the source silhouette.
 * image, drop shadow, layer effect, blur
 */
export function dropShadow(inputs: DropShadowInputs, options?: NodeOptions): NodeWithOutputs<DropShadowOutputs, "output"> {
  return createNode("lib.image.effects.DropShadow", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Glow — lib.image.effects.Glow
export type GlowInputs = {
  /** Input image */
  image: Connectable<ImageRef>;
  /** Threshold */
  threshold?: Connectable<number>;
  /** Softness */
  softness?: Connectable<number>;
  /** Radius (px) */
  radius?: Connectable<number>;
  /** Intensity */
  intensity?: Connectable<number>;
};

export interface GlowOutputs {
  output: ImageRef;
}

/**
 * Bloom / glow effect: bright-pass + blur + additive composite over source.
 * image, glow, bloom, layer effect, blur
 */
export function glow(inputs: GlowInputs, options?: NodeOptions): NodeWithOutputs<GlowOutputs, "output"> {
  return createNode("lib.image.effects.Glow", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Add Blend — lib.image.effects.Add
export type AddInputs = {
  /** Input image */
  image: Connectable<ImageRef>;
  /** Image added on top of the source */
  over?: Connectable<ImageRef>;
  /** Gain */
  gain?: Connectable<number>;
};

export interface AddOutputs {
  output: ImageRef;
}

/**
 * Additive composite of two images: out = source + over × gain.
 * image, add, blend, composite
 */
export function add(inputs: AddInputs, options?: NodeOptions): NodeWithOutputs<AddOutputs, "output"> {
  return createNode("lib.image.effects.Add", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}
