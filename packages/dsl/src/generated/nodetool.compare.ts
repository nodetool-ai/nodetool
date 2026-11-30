// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef } from "../types.js";

// Compare Images — nodetool.compare.CompareImages
export type CompareImagesInputs = {
  /** First image (displayed on left/top) */
  image_a: Connectable<ImageRef>;
  /** Second image (displayed on right/bottom) */
  image_b: Connectable<ImageRef>;
  /** Label for the first image */
  label_a?: Connectable<string>;
  /** Label for the second image */
  label_b?: Connectable<string>;
};

export interface CompareImagesOutputs {
  comparison: any;
  score: number;
  equal: boolean;
}

/**
 * Compare two images side-by-side with an interactive slider.
 * image, compare, comparison, diff, before, after, slider
 *
 * Use this node to visually compare:
 * - Before/after processing results
 * - Different model outputs
 * - Original vs edited images
 * - A/B testing of image variations
 *
 * The `equal` output reports whether the two refs are the same image by
 * identity (same inline bytes, same URI, or same asset id); it is not a
 * visual/perceptual similarity measure.
 */
export function compareImages(inputs: CompareImagesInputs, options?: NodeOptions): NodeWithOutputs<CompareImagesOutputs> {
  return createNode("nodetool.compare.CompareImages", inputs, { id: options?.id, outputNames: ["comparison", "score", "equal"], outputTypes: {"comparison":"any","score":"float","equal":"bool"} });
}
