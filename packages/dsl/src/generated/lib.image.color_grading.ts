// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef } from "../types.js";

// CDL — lib.image.color_grading.CDL
export type CDLInputs = {
  /** The image to color correct. */
  image: Connectable<ImageRef>;
  /** Red slope (multiplier). */
  slope_r?: Connectable<number>;
  /** Green slope (multiplier). */
  slope_g?: Connectable<number>;
  /** Blue slope (multiplier). */
  slope_b?: Connectable<number>;
  /** Red offset (addition). */
  offset_r?: Connectable<number>;
  /** Green offset (addition). */
  offset_g?: Connectable<number>;
  /** Blue offset (addition). */
  offset_b?: Connectable<number>;
  /** Red power (gamma). */
  power_r?: Connectable<number>;
  /** Green power (gamma). */
  power_g?: Connectable<number>;
  /** Blue power (gamma). */
  power_b?: Connectable<number>;
  /** Saturation adjustment. */
  saturation?: Connectable<number>;
};

export interface CDLOutputs {
  output: ImageRef;
}

/**
 * ASC CDL (Color Decision List) color correction.
 * cdl, slope, offset, power, saturation, asc, color decision list
 *
 * Use cases:
 * - Apply industry-standard CDL color correction
 * - Exchange color grades between different software
 * - Apply precise mathematical color transformations
 * - Create consistent looks across multiple shots
 *
 * Formula: output = (input * slope + offset) ^ power
 * Followed by saturation adjustment.
 */
export function cdl(inputs: CDLInputs, options?: NodeOptions): NodeWithOutputs<CDLOutputs, "output"> {
  return createNode("lib.image.color_grading.CDL", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Color Balance — lib.image.color_grading.ColorBalance
export type ColorBalanceInputs = {
  /** The image to adjust. */
  image: Connectable<ImageRef>;
  /** Color temperature. Positive = warmer (orange), negative = cooler (blue). */
  temperature?: Connectable<number>;
  /** Color tint. Positive = magenta, negative = green. */
  tint?: Connectable<number>;
};

export interface ColorBalanceOutputs {
  output: ImageRef;
}

/**
 * Adjust color temperature and tint for white balance correction.
 * white balance, temperature, tint, color balance, warm, cool
 *
 * Use cases:
 * - Correct white balance in photos and video
 * - Warm up or cool down the overall image
 * - Fix color casts from mixed lighting
 * - Create mood through color temperature shifts
 */
export function colorBalance(inputs: ColorBalanceInputs, options?: NodeOptions): NodeWithOutputs<ColorBalanceOutputs, "output"> {
  return createNode("lib.image.color_grading.ColorBalance", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Curves — lib.image.color_grading.Curves
export type CurvesInputs = {
  /** The image to adjust. */
  image: Connectable<ImageRef>;
  /** Black point (input level that maps to 0). */
  black_point?: Connectable<number>;
  /** White point (input level that maps to 1). */
  white_point?: Connectable<number>;
  /** Shadow curve adjustment. */
  shadows?: Connectable<number>;
  /** Midtone gamma adjustment. */
  midtones?: Connectable<number>;
  /** Highlight curve adjustment. */
  highlights?: Connectable<number>;
  /** Red channel midtone adjustment. */
  red_midtones?: Connectable<number>;
  /** Green channel midtone adjustment. */
  green_midtones?: Connectable<number>;
  /** Blue channel midtone adjustment. */
  blue_midtones?: Connectable<number>;
};

export interface CurvesOutputs {
  output: ImageRef;
}

/**
 * RGB curves adjustment with control points for precise tonal control.
 * curves, rgb, tonal, contrast, levels
 *
 * Use cases:
 * - Create custom contrast curves
 * - Adjust specific tonal ranges precisely
 * - Create cross-processed or stylized looks
 * - Match the tonal characteristics of film stocks
 */
export function curves(inputs: CurvesInputs, options?: NodeOptions): NodeWithOutputs<CurvesOutputs, "output"> {
  return createNode("lib.image.color_grading.Curves", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Exposure — lib.image.color_grading.Exposure
export type ExposureInputs = {
  /** The image to adjust. */
  image: Connectable<ImageRef>;
  /** Exposure in stops. 1 = double brightness, -1 = half brightness. */
  exposure?: Connectable<number>;
  /** Contrast adjustment. Positive = more contrast, negative = less. */
  contrast?: Connectable<number>;
  /** Highlight recovery/boost. Affects brightest areas. */
  highlights?: Connectable<number>;
  /** Shadow recovery/darken. Affects darkest areas. */
  shadows?: Connectable<number>;
  /** White point adjustment. Sets the brightest white. */
  whites?: Connectable<number>;
  /** Black point adjustment. Sets the darkest black. */
  blacks?: Connectable<number>;
};

export interface ExposureOutputs {
  output: ImageRef;
}

/**
 * Comprehensive tonal exposure controls similar to Lightroom/Camera Raw.
 * exposure, contrast, highlights, shadows, whites, blacks, tonal
 *
 * Use cases:
 * - Correct over/underexposed images
 * - Recover highlight and shadow detail
 * - Adjust overall contrast and tonal range
 * - Fine-tune the brightness of specific tonal regions
 */
export function exposure(inputs: ExposureInputs, options?: NodeOptions): NodeWithOutputs<ExposureOutputs, "output"> {
  return createNode("lib.image.color_grading.Exposure", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Film Look — lib.image.color_grading.FilmLook
export type FilmLookInputs = {
  /** The image to apply the film look to. */
  image: Connectable<ImageRef>;
  /** The cinematic look to apply. */
  preset?: Connectable<"teal_orange" | "blockbuster" | "noir" | "vintage" | "cold_blue" | "warm_sunset" | "matrix" | "bleach_bypass" | "cross_process" | "faded_film">;
  /** Intensity of the effect. 0=none, 1=full, 2=exaggerated. */
  intensity?: Connectable<number>;
};

export interface FilmLookOutputs {
  output: ImageRef;
}

/**
 * Apply preset cinematic film looks with adjustable intensity.
 * film look, cinematic, preset, movie, lut, color grade
 *
 * Use cases:
 * - Quickly apply popular cinematic color grades
 * - Create consistent looks across multiple images
 * - Emulate classic film stock characteristics
 * - Starting point for custom color grading
 */
export function filmLook(inputs: FilmLookInputs, options?: NodeOptions): NodeWithOutputs<FilmLookOutputs, "output"> {
  return createNode("lib.image.color_grading.FilmLook", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// HSLAdjust — lib.image.color_grading.HSLAdjust
export type HSLAdjustInputs = {
  /** The image to adjust. */
  image: Connectable<ImageRef>;
  /** The color range to adjust. */
  color_range?: Connectable<"all" | "reds" | "oranges" | "yellows" | "greens" | "cyans" | "blues" | "purples" | "magentas">;
  /** Hue shift for the selected color range. -1 to 1 = -180 to +180 degrees. */
  hue_shift?: Connectable<number>;
  /** Saturation adjustment for the selected color range. */
  saturation?: Connectable<number>;
  /** Luminance adjustment for the selected color range. */
  luminance?: Connectable<number>;
};

export interface HSLAdjustOutputs {
  output: ImageRef;
}

/**
 * Adjust hue, saturation, and luminance for specific color ranges.
 * hsl, hue, saturation, luminance, selective color, color range
 *
 * Use cases:
 * - Shift specific colors (e.g., make blues more cyan)
 * - Desaturate or boost individual color ranges
 * - Brighten or darken specific colors
 * - Create color-specific looks (teal skies, orange skin)
 */
export function hslAdjust(inputs: HSLAdjustInputs, options?: NodeOptions): NodeWithOutputs<HSLAdjustOutputs, "output"> {
  return createNode("lib.image.color_grading.HSLAdjust", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Lift Gamma Gain — lib.image.color_grading.LiftGammaGain
export type LiftGammaGainInputs = {
  /** The image to color correct. */
  image: Connectable<ImageRef>;
  /** Red lift (shadow color shift). */
  lift_r?: Connectable<number>;
  /** Green lift (shadow color shift). */
  lift_g?: Connectable<number>;
  /** Blue lift (shadow color shift). */
  lift_b?: Connectable<number>;
  /** Master lift (shadow brightness). */
  lift_master?: Connectable<number>;
  /** Red gamma (midtone adjustment). */
  gamma_r?: Connectable<number>;
  /** Green gamma (midtone adjustment). */
  gamma_g?: Connectable<number>;
  /** Blue gamma (midtone adjustment). */
  gamma_b?: Connectable<number>;
  /** Master gamma (overall midtones). */
  gamma_master?: Connectable<number>;
  /** Red gain (highlight multiplier). */
  gain_r?: Connectable<number>;
  /** Green gain (highlight multiplier). */
  gain_g?: Connectable<number>;
  /** Blue gain (highlight multiplier). */
  gain_b?: Connectable<number>;
  /** Master gain (overall brightness). */
  gain_master?: Connectable<number>;
};

export interface LiftGammaGainOutputs {
  output: ImageRef;
}

/**
 * Three-way color corrector for shadows, midtones, and highlights.
 * lift, gamma, gain, color wheels, primary correction, shadows, midtones, highlights
 *
 * Use cases:
 * - Apply the industry-standard three-way color correction
 * - Balance colors across different tonal ranges
 * - Create color contrast between shadows and highlights
 * - Match footage from different sources
 *
 * Lift affects shadows, Gamma affects midtones, Gain affects highlights.
 * Each control adjusts both luminance and color for its tonal range.
 */
export function liftGammaGain(inputs: LiftGammaGainInputs, options?: NodeOptions): NodeWithOutputs<LiftGammaGainOutputs, "output"> {
  return createNode("lib.image.color_grading.LiftGammaGain", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Saturation Vibrance — lib.image.color_grading.SaturationVibrance
export type SaturationVibranceInputs = {
  /** The image to adjust. */
  image: Connectable<ImageRef>;
  /** Global saturation. 0 = no change, -1 = grayscale, 1 = 2x saturation. */
  saturation?: Connectable<number>;
  /** Secondary saturation control applied at half the strength of Saturation. Milder than Saturation; does not protect skin tones. */
  vibrance?: Connectable<number>;
};

export interface SaturationVibranceOutputs {
  output: ImageRef;
}

/**
 * Adjust color saturation with a milder secondary vibrance control.
 * saturation, vibrance, color intensity
 *
 * Use cases:
 * - Boost or reduce overall color intensity
 * - Apply a gentler saturation nudge via vibrance
 * - Create desaturated or oversaturated looks
 * - Fine-tune color intensity with two strengths
 *
 * Vibrance is a half-weight secondary saturation control; it does not
 * protect skin tones or already-saturated colors.
 */
export function saturationVibrance(inputs: SaturationVibranceInputs, options?: NodeOptions): NodeWithOutputs<SaturationVibranceOutputs, "output"> {
  return createNode("lib.image.color_grading.SaturationVibrance", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Split Toning — lib.image.color_grading.SplitToning
export type SplitToningInputs = {
  /** The image to apply split toning to. */
  image: Connectable<ImageRef>;
  /** Hue of shadow tint in degrees (0=red, 120=green, 240=blue). */
  shadow_hue?: Connectable<number>;
  /** Saturation of shadow tint. */
  shadow_saturation?: Connectable<number>;
  /** Hue of highlight tint in degrees. */
  highlight_hue?: Connectable<number>;
  /** Saturation of highlight tint. */
  highlight_saturation?: Connectable<number>;
  /** Balance between shadows (-1) and highlights (+1). */
  balance?: Connectable<number>;
};

export interface SplitToningOutputs {
  output: ImageRef;
}

/**
 * Apply different color tints to shadows and highlights.
 * split toning, shadows, highlights, tint, duotone
 *
 * Use cases:
 * - Create classic teal and orange looks
 * - Add color contrast between shadows and highlights
 * - Emulate film processing techniques
 * - Create stylized color-graded images
 */
export function splitToning(inputs: SplitToningInputs, options?: NodeOptions): NodeWithOutputs<SplitToningOutputs, "output"> {
  return createNode("lib.image.color_grading.SplitToning", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Vignette — lib.image.color_grading.Vignette
export type VignetteInputs = {
  /** The image to apply vignette to. */
  image: Connectable<ImageRef>;
  /** Vignette amount. Positive darkens edges, negative lightens. */
  amount?: Connectable<number>;
  /** Distance from center where vignette begins (0=center, 1=edges). */
  midpoint?: Connectable<number>;
  /** Softness of the vignette edge. */
  feather?: Connectable<number>;
};

export interface VignetteOutputs {
  output: ImageRef;
}

/**
 * Apply cinematic vignette effect to darken or lighten image edges.
 * vignette, edge, darken, focus, cinematic
 *
 * Use cases:
 * - Draw attention to the center of the image
 * - Create a classic cinematic look
 * - Simulate lens light falloff
 * - Add subtle framing to photos
 */
export function vignette(inputs: VignetteInputs, options?: NodeOptions): NodeWithOutputs<VignetteOutputs, "output"> {
  return createNode("lib.image.color_grading.Vignette", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}
