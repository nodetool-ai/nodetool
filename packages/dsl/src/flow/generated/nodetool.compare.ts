// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef } from "../../types.js";

// Compare Images — nodetool.compare.CompareImages
export type CompareImagesInputs = {
  /** First image (displayed on left/top) */
  image_a: ImageRef;
  /** Second image (displayed on right/bottom) */
  image_b: ImageRef;
  /** Label for the first image */
  label_a?: string;
  /** Label for the second image */
  label_b?: string;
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
export function compareImages(inputs: CompareImagesInputs): Promise<CompareImagesOutputs> {
  return callNode<CompareImagesOutputs>("nodetool.compare.CompareImages", inputs);
}
