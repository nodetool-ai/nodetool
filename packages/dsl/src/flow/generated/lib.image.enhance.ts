// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef } from "../../types.js";

// Adaptive Contrast — lib.image.enhance.AdaptiveContrast
export type AdaptiveContrastInputs = {
  /** The image to adjust the contrast for. */
  image: ImageRef;
  /** Clip limit for adaptive contrast. */
  clip_limit?: number;
  /** Grid size for adaptive contrast. */
  grid_size?: number;
};

export interface AdaptiveContrastOutputs {
  output: ImageRef;
}

/**
 * Applies localized contrast enhancement using adaptive techniques.
 * image, contrast, enhance
 *
 * Use cases:
 * - Improve visibility in images with varying lighting conditions
 * - Prepare images for improved feature detection in computer vision
 */
export function adaptiveContrast(inputs: AdaptiveContrastInputs): Promise<AdaptiveContrastOutputs> {
  return callNode<AdaptiveContrastOutputs>("lib.image.enhance.AdaptiveContrast", inputs);
}

// Auto Contrast — lib.image.enhance.AutoContrast
export type AutoContrastInputs = {
  /** The image to adjust the contrast for. */
  image: ImageRef;
  /** Represents the percentage of pixels to ignore at both the darkest and lightest ends of the histogram. A cutoff value of 5 means ignoring the darkest 5% and the lightest 5% of pixels, enhancing overall contrast by stretching the remaining pixel values across the full brightness range. */
  cutoff?: number;
};

export interface AutoContrastOutputs {
  output: ImageRef;
}

/**
 * Automatically adjusts image contrast for enhanced visual quality.
 * image, contrast, balance
 *
 * Use cases:
 * - Enhance image clarity for better visual perception
 * - Pre-process images for computer vision tasks
 * - Improve photo aesthetics in editing workflows
 */
export function autoContrast(inputs: AutoContrastInputs): Promise<AutoContrastOutputs> {
  return callNode<AutoContrastOutputs>("lib.image.enhance.AutoContrast", inputs);
}

// Detail — lib.image.enhance.Detail
export type DetailInputs = {
  /** The image to detail. */
  image: ImageRef;
};

export interface DetailOutputs {
  output: ImageRef;
}

/**
 * Enhances fine details in images.
 * image, detail, enhance
 *
 * Use cases:
 * - Improve clarity of textural elements in photographs
 * - Enhance visibility of small features for analysis
 * - Prepare images for high-resolution display or printing
 */
export function detail(inputs: DetailInputs): Promise<DetailOutputs> {
  return callNode<DetailOutputs>("lib.image.enhance.Detail", inputs);
}

// Edge Enhance — lib.image.enhance.EdgeEnhance
export type EdgeEnhanceInputs = {
  /** The image to edge enhance. */
  image: ImageRef;
};

export interface EdgeEnhanceOutputs {
  output: ImageRef;
}

/**
 * Enhances edge visibility by increasing contrast along boundaries.
 * image, edge, enhance
 *
 * Use cases:
 * - Improve object boundary detection for computer vision
 * - Highlight structural elements in technical drawings
 * - Prepare images for feature extraction in image analysis
 */
export function edgeEnhance(inputs: EdgeEnhanceInputs): Promise<EdgeEnhanceOutputs> {
  return callNode<EdgeEnhanceOutputs>("lib.image.enhance.EdgeEnhance", inputs);
}

// Equalize — lib.image.enhance.Equalize
export type EqualizeInputs = {
  /** The image to equalize. */
  image: ImageRef;
};

export interface EqualizeOutputs {
  output: ImageRef;
}

/**
 * Enhances image contrast by equalizing intensity distribution.
 * image, contrast, histogram
 *
 * Use cases:
 * - Improve visibility in poorly lit images
 * - Enhance details for image analysis tasks
 * - Normalize image data for machine learning
 */
export function equalize(inputs: EqualizeInputs): Promise<EqualizeOutputs> {
  return callNode<EqualizeOutputs>("lib.image.enhance.Equalize", inputs);
}

// Rank Filter — lib.image.enhance.RankFilter
export type RankFilterInputs = {
  /** The image to rank filter. */
  image: ImageRef;
  /** Rank filter window size (odd values recommended; the effective window is (2*floor(size/2)+1)^2, so an even size behaves like the next odd size up). Clamped to 25 at runtime to bound per-pixel sort cost. */
  size?: number;
  /** Index into the sorted neighbourhood (0 = minimum, size*size-1 = maximum). */
  rank?: number;
};

export interface RankFilterOutputs {
  output: ImageRef;
}

/**
 * Applies rank-based filtering to enhance or smooth image features.
 * image, filter, enhance
 *
 * Use cases:
 * - Reduce noise while preserving edges in images
 * - Enhance specific image features based on local intensity
 * - Pre-process images for improved segmentation results
 */
export function rankFilter(inputs: RankFilterInputs): Promise<RankFilterOutputs> {
  return callNode<RankFilterOutputs>("lib.image.enhance.RankFilter", inputs);
}
