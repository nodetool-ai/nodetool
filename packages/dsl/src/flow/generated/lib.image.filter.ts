// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef } from "../../types.js";

// Canny — lib.image.filter.Canny
export type CannyInputs = {
  /** The image to canny. */
  image: ImageRef;
  /** Low threshold. */
  low_threshold?: number;
  /** High threshold. */
  high_threshold?: number;
};

export interface CannyOutputs {
  output: ImageRef;
}

/**
 * Apply Canny edge detection to an image.
 * image, filter, edges
 *
 * - Highlight areas of rapid intensity change
 * - Outline object boundaries and structure
 * - Enhance inputs for object detection and image segmentation
 */
export function canny(inputs: CannyInputs): Promise<CannyOutputs> {
  return callNode<CannyOutputs>("lib.image.filter.Canny", inputs);
}

// Contour — lib.image.filter.Contour
export type ContourInputs = {
  /** The image to contour. */
  image: ImageRef;
};

export interface ContourOutputs {
  output: ImageRef;
}

/**
 * Apply a contour filter to highlight image edges.
 * image, filter, contour
 *
 * - Extract key features from complex images
 * - Aid pattern recognition and object detection
 * - Create stylized contour sketch art effects
 */
export function contour(inputs: ContourInputs): Promise<ContourOutputs> {
  return callNode<ContourOutputs>("lib.image.filter.Contour", inputs);
}

// Convert To Grayscale — lib.image.filter.ConvertToGrayscale
export type ConvertToGrayscaleInputs = {
  /** The image to convert. */
  image: ImageRef;
};

export interface ConvertToGrayscaleOutputs {
  output: ImageRef;
}

/**
 * Convert an image to grayscale.
 * image, grayscale
 *
 * - Simplify images for feature and edge detection
 * - Prepare images for shape-based machine learning
 * - Create vintage or monochrome aesthetic effects
 */
export function convertToGrayscale(inputs: ConvertToGrayscaleInputs): Promise<ConvertToGrayscaleOutputs> {
  return callNode<ConvertToGrayscaleOutputs>("lib.image.filter.ConvertToGrayscale", inputs);
}

// Emboss — lib.image.filter.Emboss
export type EmbossInputs = {
  /** The image to emboss. */
  image: ImageRef;
};

export interface EmbossOutputs {
  output: ImageRef;
}

/**
 * Apply an emboss filter for a 3D raised effect.
 * image, filter, emboss
 *
 * - Add texture and depth to photos
 * - Create visually interesting graphics
 * - Incorporate unique effects in digital artwork
 */
export function emboss(inputs: EmbossInputs): Promise<EmbossOutputs> {
  return callNode<EmbossOutputs>("lib.image.filter.Emboss", inputs);
}

// Expand — lib.image.filter.Expand
export type ExpandInputs = {
  /** The image to expand. */
  image: ImageRef;
  /** Border size. */
  border?: number;
  /** Fill color. */
  fill?: number;
};

export interface ExpandOutputs {
  output: ImageRef;
}

/**
 * Add a border around an image to increase its size.
 * image, border, expand
 *
 * - Make images stand out by adding a colored border
 * - Create framed photo effects
 * - Separate image content from surroundings
 */
export function expand(inputs: ExpandInputs): Promise<ExpandOutputs> {
  return callNode<ExpandOutputs>("lib.image.filter.Expand", inputs);
}

// Find Edges — lib.image.filter.FindEdges
export type FindEdgesInputs = {
  /** The image to find edges. */
  image: ImageRef;
};

export interface FindEdgesOutputs {
  output: ImageRef;
}

/**
 * Detect and highlight edges in an image.
 * image, filter, edges
 *
 * - Analyze structural patterns in images
 * - Aid object detection in computer vision
 * - Detect important features like corners and ridges
 */
export function findEdges(inputs: FindEdgesInputs): Promise<FindEdgesOutputs> {
  return callNode<FindEdgesOutputs>("lib.image.filter.FindEdges", inputs);
}

// Invert — lib.image.filter.Invert
export type InvertInputs = {
  /** The image to adjust the brightness for. */
  image: ImageRef;
};

export interface InvertOutputs {
  output: ImageRef;
}

/**
 * Invert the colors of an image.
 * image, filter, invert
 *
 * - Create negative versions of images for visual effects
 * - Analyze image data by bringing out hidden details
 * - Preprocess images for operations that work better on inverted colors
 */
export function invert(inputs: InvertInputs): Promise<InvertOutputs> {
  return callNode<InvertOutputs>("lib.image.filter.Invert", inputs);
}

// Posterize — lib.image.filter.Posterize
export type PosterizeInputs = {
  /** The image to posterize. */
  image: ImageRef;
  /** Number of bits to posterize to. */
  bits?: number;
};

export interface PosterizeOutputs {
  output: ImageRef;
}

/**
 * Reduce the number of colors in an image for a poster-like effect.
 * image, filter, posterize
 *
 * - Create graphic art by simplifying image colors
 * - Apply artistic effects to photographs
 * - Generate visually compelling content for advertising
 */
export function posterize(inputs: PosterizeInputs): Promise<PosterizeOutputs> {
  return callNode<PosterizeOutputs>("lib.image.filter.Posterize", inputs);
}

// Smooth — lib.image.filter.Smooth
export type SmoothInputs = {
  /** The image to smooth. */
  image: ImageRef;
};

export interface SmoothOutputs {
  output: ImageRef;
}

/**
 * Apply smoothing to reduce image noise and detail.
 * image, filter, smooth
 *
 * - Enhance visual aesthetics of images
 * - Improve object detection by reducing irrelevant details
 * - Aid facial recognition by simplifying images
 */
export function smooth(inputs: SmoothInputs): Promise<SmoothOutputs> {
  return callNode<SmoothOutputs>("lib.image.filter.Smooth", inputs);
}

// Solarize — lib.image.filter.Solarize
export type SolarizeInputs = {
  /** The image to solarize. */
  image: ImageRef;
  /** Threshold for solarization. */
  threshold?: number;
};

export interface SolarizeOutputs {
  output: ImageRef;
}

/**
 * Apply a solarize effect to partially invert image tones.
 * image, filter, solarize
 *
 * - Create surreal artistic photo effects
 * - Enhance visual data by making certain elements more prominent
 * - Add a unique style to images for graphic design
 */
export function solarize(inputs: SolarizeInputs): Promise<SolarizeOutputs> {
  return callNode<SolarizeOutputs>("lib.image.filter.Solarize", inputs);
}

// Threshold — lib.image.filter.Threshold
export type ThresholdInputs = {
  /** Input image */
  image: ImageRef;
  /** Threshold */
  threshold?: number;
  /** Softness */
  softness?: number;
};

export interface ThresholdOutputs {
  output: ImageRef;
}

/**
 * Smoothstep luminance threshold — keeps pixels above the cutoff, fades around it.
 * image, threshold, brightpass, filter
 */
export function threshold(inputs: ThresholdInputs): Promise<ThresholdOutputs> {
  return callNode<ThresholdOutputs>("lib.image.filter.Threshold", inputs);
}

// Pixelate — lib.image.filter.Pixelate
export type PixelateInputs = {
  /** Input image */
  image: ImageRef;
  /** Optional coverage mask */
  mask?: ImageRef;
  /** Cell size (px) */
  cell_size?: number;
};

export interface PixelateOutputs {
  output: ImageRef;
}

/**
 * Average each N×N block to a single colour.
 * image, pixelate, mosaic, filter
 */
export function pixelate(inputs: PixelateInputs): Promise<PixelateOutputs> {
  return callNode<PixelateOutputs>("lib.image.filter.Pixelate", inputs);
}

// Gaussian Blur — lib.image.filter.GaussianBlur
export type GaussianBlurInputs = {
  /** Input image */
  image: ImageRef;
  /** Radius (px) */
  radius?: number;
  /** 0 = derived from radius */
  sigma?: number;
};

export interface GaussianBlurOutputs {
  output: ImageRef;
}

/**
 * Separable two-pass gaussian blur (horizontal then vertical).
 * image, blur, gaussian, smooth, filter
 */
export function gaussianBlur(inputs: GaussianBlurInputs): Promise<GaussianBlurOutputs> {
  return callNode<GaussianBlurOutputs>("lib.image.filter.GaussianBlur", inputs);
}

// Unsharp Mask — lib.image.filter.UnsharpMask
export type UnsharpMaskInputs = {
  /** Input image */
  image: ImageRef;
  /** Optional coverage mask */
  mask?: ImageRef;
  /** Amount */
  amount?: number;
  /** Threshold */
  threshold?: number;
};

export interface UnsharpMaskOutputs {
  output: ImageRef;
}

/**
 * Sharpening via local-contrast boost. Amount controls strength, threshold suppresses noise.
 * image, sharpen, unsharp mask, filter, detail
 */
export function unsharpMask(inputs: UnsharpMaskInputs): Promise<UnsharpMaskOutputs> {
  return callNode<UnsharpMaskOutputs>("lib.image.filter.UnsharpMask", inputs);
}

// Vignette — lib.image.filter.Vignette
export type VignetteInputs = {
  /** Input image */
  image: ImageRef;
  /** Optional coverage mask */
  mask?: ImageRef;
  /** Intensity */
  intensity?: number;
  /** Radius */
  radius?: number;
  /** Softness */
  softness?: number;
};

export interface VignetteOutputs {
  output: ImageRef;
}

/**
 * Radial darkening around the frame corners. Negative intensity brightens edges.
 * image, vignette, filter, lens
 */
export function vignette(inputs: VignetteInputs): Promise<VignetteOutputs> {
  return callNode<VignetteOutputs>("lib.image.filter.Vignette", inputs);
}
