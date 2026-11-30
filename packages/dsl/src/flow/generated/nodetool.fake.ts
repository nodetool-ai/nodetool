// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef } from "../../types.js";

// Fake Generate Image — nodetool.fake.GenerateImage
export type GenerateImageInputs = {
  /** Describes the image. Seeds the placeholder; no real model runs. */
  prompt?: string;
  /** Width */
  width?: number;
  /** Height */
  height?: number;
};

export interface GenerateImageOutputs {
  output: ImageRef;
}

/**
 * Simulate image generation with a fake provider — no API calls.
 * fake, placeholder, image, generate, test, demo
 *
 * Use cases:
 * - Build and demo media apps without API keys or cost
 * - Run an image-generation graph entirely in the browser
 * - Stand in for a real provider while wiring a workflow
 */
export function generateImage(inputs: GenerateImageInputs): Promise<GenerateImageOutputs> {
  return callNode<GenerateImageOutputs>("nodetool.fake.GenerateImage", inputs);
}

// Color Grade (browser) — nodetool.fake.ColorGrade
export type ColorGradeInputs = {
  /** Source image to grade. */
  image: ImageRef;
  /** Hue */
  hue?: number;
  /** Saturation */
  saturation?: number;
  /** Brightness */
  brightness?: number;
};

export interface ColorGradeOutputs {
  output: ImageRef;
}

/**
 * Color-grade an image in the browser — hue, saturation, brightness.
 * image, color, grade, hue, saturation, brightness, realtime, browser
 *
 * Use cases:
 * - Drive realtime image adjustments from a slider, client-side
 * - Grade generated or input images without API calls
 */
export function colorGrade(inputs: ColorGradeInputs): Promise<ColorGradeOutputs> {
  return callNode<ColorGradeOutputs>("nodetool.fake.ColorGrade", inputs);
}
