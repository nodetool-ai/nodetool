// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef } from "../../types.js";

// Mask — lib.image.Mask
export type MaskInputs = {
  /** The first image to composite. */
  image1?: ImageRef;
  /** The second image to composite. */
  image2?: ImageRef;
  /** The mask to composite with. */
  mask?: ImageRef;
};

export interface MaskOutputs {
  output: ImageRef;
}

/**
 * Combine two images using a mask for advanced compositing.
 * composite, mask, blend, layering
 *
 * Use cases:
 * - Create complex image compositions
 * - Apply selective blending or effects
 * - Implement advanced photo editing techniques
 */
export function mask(inputs: MaskInputs): Promise<MaskOutputs> {
  return callNode<MaskOutputs>("lib.image.Mask", inputs);
}
