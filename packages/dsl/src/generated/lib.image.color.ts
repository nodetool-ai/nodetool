// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef } from "../types.js";

// Invert — lib.image.color.Invert
export type InvertInputs = {
  /** Input image */
  image: Connectable<ImageRef>;
  /** Optional coverage mask */
  mask?: Connectable<ImageRef>;
  /** Amount */
  amount?: Connectable<number>;
};

export interface InvertOutputs {
  output: ImageRef;
}

/**
 * Invert RGB (1 - rgb), preserve alpha. Amount fades between passthrough and full invert.
 * image, color, invert, negative
 */
export function invert(inputs: InvertInputs, options?: NodeOptions): NodeWithOutputs<InvertOutputs, "output"> {
  return createNode("lib.image.color.Invert", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Brightness / Contrast — lib.image.color.BrightnessContrast
export type BrightnessContrastInputs = {
  /** Input image */
  image: Connectable<ImageRef>;
  /** Optional coverage mask */
  mask?: Connectable<ImageRef>;
  /** Brightness */
  brightness?: Connectable<number>;
  /** Contrast */
  contrast?: Connectable<number>;
};

export interface BrightnessContrastOutputs {
  output: ImageRef;
}

/**
 * Additive brightness, multiplicative contrast around mid-gray.
 * image, color, brightness, contrast, levels
 */
export function brightnessContrast(inputs: BrightnessContrastInputs, options?: NodeOptions): NodeWithOutputs<BrightnessContrastOutputs, "output"> {
  return createNode("lib.image.color.BrightnessContrast", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// HSB — lib.image.color.HSB
export type HSBInputs = {
  /** Input image */
  image: Connectable<ImageRef>;
  /** Optional coverage mask */
  mask?: Connectable<ImageRef>;
  /** Hue (°) */
  hue?: Connectable<number>;
  /** Saturation */
  saturation?: Connectable<number>;
  /** Brightness */
  brightness?: Connectable<number>;
};

export interface HSBOutputs {
  output: ImageRef;
}

/**
 * Hue rotation (degrees), saturation and brightness multipliers.
 * image, color, hue, saturation, brightness, hsb, hsv
 */
export function hsb(inputs: HSBInputs, options?: NodeOptions): NodeWithOutputs<HSBOutputs, "output"> {
  return createNode("lib.image.color.HSB", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Exposure — lib.image.color.Exposure
export type ExposureInputs = {
  /** Input image */
  image: Connectable<ImageRef>;
  /** Optional coverage mask */
  mask?: Connectable<ImageRef>;
  /** Stops */
  stops?: Connectable<number>;
};

export interface ExposureOutputs {
  output: ImageRef;
}

/**
 * Adjust exposure in stops (rgb *= 2^stops).
 * image, color, exposure, stops, ev
 */
export function exposure(inputs: ExposureInputs, options?: NodeOptions): NodeWithOutputs<ExposureOutputs, "output"> {
  return createNode("lib.image.color.Exposure", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Posterize — lib.image.color.Posterize
export type PosterizeInputs = {
  /** Input image */
  image: Connectable<ImageRef>;
  /** Optional coverage mask */
  mask?: Connectable<ImageRef>;
  /** Levels */
  levels?: Connectable<number>;
};

export interface PosterizeOutputs {
  output: ImageRef;
}

/**
 * Quantize each channel to N levels.
 * image, color, posterize, quantize, levels
 */
export function posterize(inputs: PosterizeInputs, options?: NodeOptions): NodeWithOutputs<PosterizeOutputs, "output"> {
  return createNode("lib.image.color.Posterize", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Color Grade — lib.image.color.Grade
export type GradeInputs = {
  /** Input image */
  image: Connectable<ImageRef>;
  /** Brightness */
  brightness?: Connectable<number>;
  /** Contrast */
  contrast?: Connectable<number>;
  /** Saturation */
  saturation?: Connectable<number>;
  /** Hue (°) */
  hue?: Connectable<number>;
  /** Temperature */
  temperature?: Connectable<number>;
  /** Tint */
  tint?: Connectable<number>;
  /** Shadows */
  shadows?: Connectable<number>;
  /** Highlights */
  highlights?: Connectable<number>;
};

export interface GradeOutputs {
  output: ImageRef;
}

/**
 * Full colour-grade pass: brightness, contrast, saturation, hue, temperature, tint, shadows, highlights.
 * image, color, grade, color correction
 */
export function grade(inputs: GradeInputs, options?: NodeOptions): NodeWithOutputs<GradeOutputs, "output"> {
  return createNode("lib.image.color.Grade", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Channel Split — lib.image.color.ChannelSplit
export type ChannelSplitInputs = {
  /** Input image */
  image: Connectable<ImageRef>;
  /** 0=R, 1=G, 2=B, 3=A */
  mode?: Connectable<number>;
};

export interface ChannelSplitOutputs {
  output: ImageRef;
}

/**
 * Extract a single channel (R/G/B/A) as a grayscale image, preserving alpha.
 * image, color, channel, split, isolate
 */
export function channelSplit(inputs: ChannelSplitInputs, options?: NodeOptions): NodeWithOutputs<ChannelSplitOutputs, "output"> {
  return createNode("lib.image.color.ChannelSplit", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}
