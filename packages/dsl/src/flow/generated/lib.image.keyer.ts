// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef } from "../../types.js";

// Chroma Key — lib.image.keyer.ChromaKey
export type ChromaKeyInputs = {
  /** Input image */
  image: ImageRef;
  /** Key color */
  key_color?: unknown;
  /** Tolerance */
  tolerance?: number;
  /** Softness */
  softness?: number;
  /** Spill suppression */
  spill?: number;
};

export interface ChromaKeyOutputs {
  output: ImageRef;
}

/**
 * Knock out pixels close to a key colour, with optional spill suppression.
 * image, chroma key, green screen, keying
 */
export function chromaKey(inputs: ChromaKeyInputs): Promise<ChromaKeyOutputs> {
  return callNode<ChromaKeyOutputs>("lib.image.keyer.ChromaKey", inputs);
}

// Luma Key — lib.image.keyer.LumaKey
export type LumaKeyInputs = {
  /** Input image */
  image: ImageRef;
  /** Low */
  low?: number;
  /** High */
  high?: number;
  /** Softness */
  softness?: number;
};

export interface LumaKeyOutputs {
  output: ImageRef;
}

/**
 * Keep pixels whose luminance falls inside [low, high] with smoothstep edges.
 * image, luma key, keying, brightness
 */
export function lumaKey(inputs: LumaKeyInputs): Promise<LumaKeyOutputs> {
  return callNode<LumaKeyOutputs>("lib.image.keyer.LumaKey", inputs);
}
