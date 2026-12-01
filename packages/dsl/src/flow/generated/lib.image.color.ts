// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef } from "../../types.js";

// Invert — lib.image.color.Invert
export type InvertInputs = {
  /** Input image */
  image: ImageRef;
  /** Optional coverage mask */
  mask?: ImageRef;
  /** Amount */
  amount?: number;
};

export interface InvertOutputs {
  output: ImageRef;
}

/**
 * Invert RGB (1 - rgb), preserve alpha. Amount fades between passthrough and full invert.
 * image, color, invert, negative
 */
export function invert(inputs: InvertInputs): Promise<InvertOutputs> {
  return callNode<InvertOutputs>("lib.image.color.Invert", inputs);
}

// Brightness / Contrast — lib.image.color.BrightnessContrast
export type BrightnessContrastInputs = {
  /** Input image */
  image: ImageRef;
  /** Optional coverage mask */
  mask?: ImageRef;
  /** Brightness */
  brightness?: number;
  /** Contrast */
  contrast?: number;
};

export interface BrightnessContrastOutputs {
  output: ImageRef;
}

/**
 * Additive brightness, multiplicative contrast around mid-gray.
 * image, color, brightness, contrast, levels
 */
export function brightnessContrast(inputs: BrightnessContrastInputs): Promise<BrightnessContrastOutputs> {
  return callNode<BrightnessContrastOutputs>("lib.image.color.BrightnessContrast", inputs);
}

// HSB — lib.image.color.HSB
export type HSBInputs = {
  /** Input image */
  image: ImageRef;
  /** Optional coverage mask */
  mask?: ImageRef;
  /** Hue (°) */
  hue?: number;
  /** Saturation */
  saturation?: number;
  /** Brightness */
  brightness?: number;
};

export interface HSBOutputs {
  output: ImageRef;
}

/**
 * Hue rotation (degrees), saturation and brightness multipliers.
 * image, color, hue, saturation, brightness, hsb, hsv
 */
export function hsb(inputs: HSBInputs): Promise<HSBOutputs> {
  return callNode<HSBOutputs>("lib.image.color.HSB", inputs);
}

// Exposure — lib.image.color.Exposure
export type ExposureInputs = {
  /** Input image */
  image: ImageRef;
  /** Optional coverage mask */
  mask?: ImageRef;
  /** Stops */
  stops?: number;
};

export interface ExposureOutputs {
  output: ImageRef;
}

/**
 * Adjust exposure in stops (rgb *= 2^stops).
 * image, color, exposure, stops, ev
 */
export function exposure(inputs: ExposureInputs): Promise<ExposureOutputs> {
  return callNode<ExposureOutputs>("lib.image.color.Exposure", inputs);
}

// Posterize — lib.image.color.Posterize
export type PosterizeInputs = {
  /** Input image */
  image: ImageRef;
  /** Optional coverage mask */
  mask?: ImageRef;
  /** Levels */
  levels?: number;
};

export interface PosterizeOutputs {
  output: ImageRef;
}

/**
 * Quantize each channel to N levels.
 * image, color, posterize, quantize, levels
 */
export function posterize(inputs: PosterizeInputs): Promise<PosterizeOutputs> {
  return callNode<PosterizeOutputs>("lib.image.color.Posterize", inputs);
}

// Color Grade — lib.image.color.Grade
export type GradeInputs = {
  /** Input image */
  image: ImageRef;
  /** Brightness */
  brightness?: number;
  /** Contrast */
  contrast?: number;
  /** Saturation */
  saturation?: number;
  /** Hue (°) */
  hue?: number;
  /** Temperature */
  temperature?: number;
  /** Tint */
  tint?: number;
  /** Shadows */
  shadows?: number;
  /** Highlights */
  highlights?: number;
};

export interface GradeOutputs {
  output: ImageRef;
}

/**
 * Full colour-grade pass: brightness, contrast, saturation, hue, temperature, tint, shadows, highlights.
 * image, color, grade, color correction
 */
export function grade(inputs: GradeInputs): Promise<GradeOutputs> {
  return callNode<GradeOutputs>("lib.image.color.Grade", inputs);
}

// Channel Split — lib.image.color.ChannelSplit
export type ChannelSplitInputs = {
  /** Input image */
  image: ImageRef;
  /** 0=R, 1=G, 2=B, 3=A */
  mode?: number;
};

export interface ChannelSplitOutputs {
  output: ImageRef;
}

/**
 * Extract a single channel (R/G/B/A) as a grayscale image, preserving alpha.
 * image, color, channel, split, isolate
 */
export function channelSplit(inputs: ChannelSplitInputs): Promise<ChannelSplitOutputs> {
  return callNode<ChannelSplitOutputs>("lib.image.color.ChannelSplit", inputs);
}
