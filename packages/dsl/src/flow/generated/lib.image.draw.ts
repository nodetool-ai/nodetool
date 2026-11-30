// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef } from "../../types.js";

// Background — lib.image.draw.Background
export type BackgroundInputs = {
  /** Width */
  width?: number;
  /** Height */
  height?: number;
  /** Color */
  color?: unknown;
};

export interface BackgroundOutputs {
  output: ImageRef;
}

/**
 * The Background Node creates a blank background.
 * image, background, blank, base, layer
 * This node is mainly used for generating a base layer for image processing tasks. It produces a uniform image, having a user-specified width, height and color. The color is given in a hexadecimal format, defaulting to white if not specified.
 *
 * #### Applications
 * - As a base layer for creating composite images.
 * - As a starting point for generating patterns or graphics.
 * - When blank backgrounds of specific colors are required for visualization tasks.
 */
export function background(inputs: BackgroundInputs): Promise<BackgroundOutputs> {
  return callNode<BackgroundOutputs>("lib.image.draw.Background", inputs);
}

// Gaussian Noise — lib.image.draw.GaussianNoise
export type GaussianNoiseInputs = {
  /** Mean */
  mean?: number;
  /** Stddev */
  stddev?: number;
  /** Width */
  width?: number;
  /** Height */
  height?: number;
  /** Random seed for reproducibility (-1 for a fresh random seed each run). */
  seed?: number;
};

export interface GaussianNoiseOutputs {
  output: ImageRef;
}

/**
 * This node creates and adds Gaussian noise to an image.
 * image, noise, gaussian, distortion, artifact
 *
 * The Gaussian Noise Node is designed to simulate realistic distortions that can occur in a photographic image. It generates a noise-filled image using the Gaussian (normal) distribution. The noise level can be adjusted using the mean and standard deviation parameters.
 *
 * #### Applications
 * - Simulating sensor noise in synthetic data.
 * - Testing image-processing algorithms' resilience to noise.
 * - Creating artistic effects in images.
 */
export function gaussianNoise(inputs: GaussianNoiseInputs): Promise<GaussianNoiseOutputs> {
  return callNode<GaussianNoiseOutputs>("lib.image.draw.GaussianNoise", inputs);
}

// Render Text — lib.image.draw.RenderText
export type RenderTextInputs = {
  /** The text to render. */
  text?: string;
  /** The font family to use, resolved by name against the fonts available to the renderer. Only the font name is used; source, url, and weight are ignored. */
  font?: unknown;
  /** The x coordinate. */
  x?: number;
  /** The y coordinate. */
  y?: number;
  /** The font size. */
  size?: number;
  /** The font color. */
  color?: unknown;
  /** Align */
  align?: "left" | "center" | "right";
  /** The image to render on. */
  image: ImageRef;
};

export interface RenderTextOutputs {
  output: ImageRef;
}

/**
 * Draw text onto an image using a system-available font family.
 * text, font, label, title, watermark, caption, image, overlay
 *
 * This node takes text, a font family name, coordinates (where to place the
 * text), and an image to work with. Use it to add a label or title to an
 * image, watermark an image, or place a caption directly on an image.
 *
 * You can set the font family name, size, color, and alignment (left, center,
 * or right), and position the text anywhere on the image.
 *
 * ### Fonts
 *
 * Only the font's `name` is used, as a font-family name resolved against the
 * fonts available to the renderer (Canvas2D in the browser, sharp/librsvg on
 * the server). If the named family isn't available, the renderer falls back to
 * a default. The node does not download fonts, so the font's `source`, `url`,
 * and `weight` fields are ignored.
 *
 * #### Applications
 * - Labeling images in an image gallery or database.
 * - Watermarking images for copyright protection.
 * - Adding custom captions to photographs.
 * - Creating instructional images to guide the reader's view.
 */
export function renderText(inputs: RenderTextInputs): Promise<RenderTextOutputs> {
  return callNode<RenderTextOutputs>("lib.image.draw.RenderText", inputs);
}

// Linear Gradient — lib.image.draw.LinearGradient
export type LinearGradientInputs = {
  /** Width */
  width?: number;
  /** Height */
  height?: number;
  /** Color A */
  color_a?: unknown;
  /** Color B */
  color_b?: unknown;
  /** Angle (°) */
  angle?: number;
  /** Midpoint */
  midpoint?: number;
};

export interface LinearGradientOutputs {
  output: ImageRef;
}

/**
 * Two-stop linear gradient with angle and midpoint.
 * image, gradient, linear, draw
 */
export function linearGradient(inputs: LinearGradientInputs): Promise<LinearGradientOutputs> {
  return callNode<LinearGradientOutputs>("lib.image.draw.LinearGradient", inputs);
}

// Radial Gradient — lib.image.draw.RadialGradient
export type RadialGradientInputs = {
  /** Width */
  width?: number;
  /** Height */
  height?: number;
  /** Inner color */
  color_inner?: unknown;
  /** Outer color */
  color_outer?: unknown;
  /** Radius */
  radius?: number;
};

export interface RadialGradientOutputs {
  output: ImageRef;
}

/**
 * Inner-to-outer radial gradient centred on the canvas.
 * image, gradient, radial, draw
 */
export function radialGradient(inputs: RadialGradientInputs): Promise<RadialGradientOutputs> {
  return callNode<RadialGradientOutputs>("lib.image.draw.RadialGradient", inputs);
}

// Angular Gradient — lib.image.draw.AngularGradient
export type AngularGradientInputs = {
  /** Width */
  width?: number;
  /** Height */
  height?: number;
  /** Color A */
  color_a?: unknown;
  /** Color B */
  color_b?: unknown;
  /** Rotation (°) */
  rotation?: number;
};

export interface AngularGradientOutputs {
  output: ImageRef;
}

/**
 * Sweep gradient around the canvas centre.
 * image, gradient, angular, conic, draw
 */
export function angularGradient(inputs: AngularGradientInputs): Promise<AngularGradientOutputs> {
  return callNode<AngularGradientOutputs>("lib.image.draw.AngularGradient", inputs);
}

// Diamond Gradient — lib.image.draw.DiamondGradient
export type DiamondGradientInputs = {
  /** Width */
  width?: number;
  /** Height */
  height?: number;
  /** Inner color */
  color_inner?: unknown;
  /** Outer color */
  color_outer?: unknown;
  /** Radius */
  radius?: number;
};

export interface DiamondGradientOutputs {
  output: ImageRef;
}

/**
 * Inner-to-outer diamond / square gradient.
 * image, gradient, diamond, draw
 */
export function diamondGradient(inputs: DiamondGradientInputs): Promise<DiamondGradientOutputs> {
  return callNode<DiamondGradientOutputs>("lib.image.draw.DiamondGradient", inputs);
}

// Checkerboard — lib.image.draw.Checkerboard
export type CheckerboardInputs = {
  /** Width */
  width?: number;
  /** Height */
  height?: number;
  /** Color A */
  color_a?: unknown;
  /** Color B */
  color_b?: unknown;
  /** Cell size (px) */
  cell_size?: number;
};

export interface CheckerboardOutputs {
  output: ImageRef;
}

/**
 * Two-color checkerboard with configurable cell size.
 * image, checkerboard, pattern, draw
 */
export function checkerboard(inputs: CheckerboardInputs): Promise<CheckerboardOutputs> {
  return callNode<CheckerboardOutputs>("lib.image.draw.Checkerboard", inputs);
}
