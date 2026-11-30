// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef } from "../types.js";

// Fake Generate Image — nodetool.fake.GenerateImage
export type GenerateImageInputs = {
  /** Describes the image. Seeds the placeholder; no real model runs. */
  prompt?: Connectable<string>;
  /** Width */
  width?: Connectable<number>;
  /** Height */
  height?: Connectable<number>;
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
export function generateImage(inputs: GenerateImageInputs, options?: NodeOptions): NodeWithOutputs<GenerateImageOutputs, "output"> {
  return createNode("nodetool.fake.GenerateImage", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Color Grade (browser) — nodetool.fake.ColorGrade
export type ColorGradeInputs = {
  /** Source image to grade. */
  image: Connectable<ImageRef>;
  /** Hue */
  hue?: Connectable<number>;
  /** Saturation */
  saturation?: Connectable<number>;
  /** Brightness */
  brightness?: Connectable<number>;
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
export function colorGrade(inputs: ColorGradeInputs, options?: NodeOptions): NodeWithOutputs<ColorGradeOutputs, "output"> {
  return createNode("nodetool.fake.ColorGrade", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}
