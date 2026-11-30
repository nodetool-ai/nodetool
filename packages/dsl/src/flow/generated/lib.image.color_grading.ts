// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef } from "../../types.js";

// CDL — lib.image.color_grading.CDL
export type CDLInputs = {
  /** The image to color correct. */
  image: ImageRef;
  /** Red slope (multiplier). */
  slope_r?: number;
  /** Green slope (multiplier). */
  slope_g?: number;
  /** Blue slope (multiplier). */
  slope_b?: number;
  /** Red offset (addition). */
  offset_r?: number;
  /** Green offset (addition). */
  offset_g?: number;
  /** Blue offset (addition). */
  offset_b?: number;
  /** Red power (gamma). */
  power_r?: number;
  /** Green power (gamma). */
  power_g?: number;
  /** Blue power (gamma). */
  power_b?: number;
  /** Saturation adjustment. */
  saturation?: number;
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
export function cdl(inputs: CDLInputs): Promise<CDLOutputs> {
  return callNode<CDLOutputs>("lib.image.color_grading.CDL", inputs);
}

// Color Balance — lib.image.color_grading.ColorBalance
export type ColorBalanceInputs = {
  /** The image to adjust. */
  image: ImageRef;
  /** Color temperature. Positive = warmer (orange), negative = cooler (blue). */
  temperature?: number;
  /** Color tint. Positive = magenta, negative = green. */
  tint?: number;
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
export function colorBalance(inputs: ColorBalanceInputs): Promise<ColorBalanceOutputs> {
  return callNode<ColorBalanceOutputs>("lib.image.color_grading.ColorBalance", inputs);
}

// Curves — lib.image.color_grading.Curves
export type CurvesInputs = {
  /** The image to adjust. */
  image: ImageRef;
  /** Black point (input level that maps to 0). */
  black_point?: number;
  /** White point (input level that maps to 1). */
  white_point?: number;
  /** Shadow curve adjustment. */
  shadows?: number;
  /** Midtone gamma adjustment. */
  midtones?: number;
  /** Highlight curve adjustment. */
  highlights?: number;
  /** Red channel midtone adjustment. */
  red_midtones?: number;
  /** Green channel midtone adjustment. */
  green_midtones?: number;
  /** Blue channel midtone adjustment. */
  blue_midtones?: number;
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
export function curves(inputs: CurvesInputs): Promise<CurvesOutputs> {
  return callNode<CurvesOutputs>("lib.image.color_grading.Curves", inputs);
}

// Exposure — lib.image.color_grading.Exposure
export type ExposureInputs = {
  /** The image to adjust. */
  image: ImageRef;
  /** Exposure in stops. 1 = double brightness, -1 = half brightness. */
  exposure?: number;
  /** Contrast adjustment. Positive = more contrast, negative = less. */
  contrast?: number;
  /** Highlight recovery/boost. Affects brightest areas. */
  highlights?: number;
  /** Shadow recovery/darken. Affects darkest areas. */
  shadows?: number;
  /** White point adjustment. Sets the brightest white. */
  whites?: number;
  /** Black point adjustment. Sets the darkest black. */
  blacks?: number;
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
export function exposure(inputs: ExposureInputs): Promise<ExposureOutputs> {
  return callNode<ExposureOutputs>("lib.image.color_grading.Exposure", inputs);
}

// Film Look — lib.image.color_grading.FilmLook
export type FilmLookInputs = {
  /** The image to apply the film look to. */
  image: ImageRef;
  /** The cinematic look to apply. */
  preset?: "teal_orange" | "blockbuster" | "noir" | "vintage" | "cold_blue" | "warm_sunset" | "matrix" | "bleach_bypass" | "cross_process" | "faded_film";
  /** Intensity of the effect. 0=none, 1=full, 2=exaggerated. */
  intensity?: number;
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
export function filmLook(inputs: FilmLookInputs): Promise<FilmLookOutputs> {
  return callNode<FilmLookOutputs>("lib.image.color_grading.FilmLook", inputs);
}

// HSLAdjust — lib.image.color_grading.HSLAdjust
export type HSLAdjustInputs = {
  /** The image to adjust. */
  image: ImageRef;
  /** The color range to adjust. */
  color_range?: "all" | "reds" | "oranges" | "yellows" | "greens" | "cyans" | "blues" | "purples" | "magentas";
  /** Hue shift for the selected color range. -1 to 1 = -180 to +180 degrees. */
  hue_shift?: number;
  /** Saturation adjustment for the selected color range. */
  saturation?: number;
  /** Luminance adjustment for the selected color range. */
  luminance?: number;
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
export function hslAdjust(inputs: HSLAdjustInputs): Promise<HSLAdjustOutputs> {
  return callNode<HSLAdjustOutputs>("lib.image.color_grading.HSLAdjust", inputs);
}

// Lift Gamma Gain — lib.image.color_grading.LiftGammaGain
export type LiftGammaGainInputs = {
  /** The image to color correct. */
  image: ImageRef;
  /** Red lift (shadow color shift). */
  lift_r?: number;
  /** Green lift (shadow color shift). */
  lift_g?: number;
  /** Blue lift (shadow color shift). */
  lift_b?: number;
  /** Master lift (shadow brightness). */
  lift_master?: number;
  /** Red gamma (midtone adjustment). */
  gamma_r?: number;
  /** Green gamma (midtone adjustment). */
  gamma_g?: number;
  /** Blue gamma (midtone adjustment). */
  gamma_b?: number;
  /** Master gamma (overall midtones). */
  gamma_master?: number;
  /** Red gain (highlight multiplier). */
  gain_r?: number;
  /** Green gain (highlight multiplier). */
  gain_g?: number;
  /** Blue gain (highlight multiplier). */
  gain_b?: number;
  /** Master gain (overall brightness). */
  gain_master?: number;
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
export function liftGammaGain(inputs: LiftGammaGainInputs): Promise<LiftGammaGainOutputs> {
  return callNode<LiftGammaGainOutputs>("lib.image.color_grading.LiftGammaGain", inputs);
}

// Saturation Vibrance — lib.image.color_grading.SaturationVibrance
export type SaturationVibranceInputs = {
  /** The image to adjust. */
  image: ImageRef;
  /** Global saturation. 0 = no change, -1 = grayscale, 1 = 2x saturation. */
  saturation?: number;
  /** Secondary saturation control applied at half the strength of Saturation. Milder than Saturation; does not protect skin tones. */
  vibrance?: number;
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
export function saturationVibrance(inputs: SaturationVibranceInputs): Promise<SaturationVibranceOutputs> {
  return callNode<SaturationVibranceOutputs>("lib.image.color_grading.SaturationVibrance", inputs);
}

// Split Toning — lib.image.color_grading.SplitToning
export type SplitToningInputs = {
  /** The image to apply split toning to. */
  image: ImageRef;
  /** Hue of shadow tint in degrees (0=red, 120=green, 240=blue). */
  shadow_hue?: number;
  /** Saturation of shadow tint. */
  shadow_saturation?: number;
  /** Hue of highlight tint in degrees. */
  highlight_hue?: number;
  /** Saturation of highlight tint. */
  highlight_saturation?: number;
  /** Balance between shadows (-1) and highlights (+1). */
  balance?: number;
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
export function splitToning(inputs: SplitToningInputs): Promise<SplitToningOutputs> {
  return callNode<SplitToningOutputs>("lib.image.color_grading.SplitToning", inputs);
}

// Vignette — lib.image.color_grading.Vignette
export type VignetteInputs = {
  /** The image to apply vignette to. */
  image: ImageRef;
  /** Vignette amount. Positive darkens edges, negative lightens. */
  amount?: number;
  /** Distance from center where vignette begins (0=center, 1=edges). */
  midpoint?: number;
  /** Softness of the vignette edge. */
  feather?: number;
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
export function vignette(inputs: VignetteInputs): Promise<VignetteOutputs> {
  return callNode<VignetteOutputs>("lib.image.color_grading.Vignette", inputs);
}
