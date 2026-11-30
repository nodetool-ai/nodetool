// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef } from "../types.js";

// Chroma Key — lib.image.keyer.ChromaKey
export type ChromaKeyInputs = {
  /** Input image */
  image: Connectable<ImageRef>;
  /** Key color */
  key_color?: Connectable<unknown>;
  /** Tolerance */
  tolerance?: Connectable<number>;
  /** Softness */
  softness?: Connectable<number>;
  /** Spill suppression */
  spill?: Connectable<number>;
};

export interface ChromaKeyOutputs {
  output: ImageRef;
}

/**
 * Knock out pixels close to a key colour, with optional spill suppression.
 * image, chroma key, green screen, keying
 */
export function chromaKey(inputs: ChromaKeyInputs, options?: NodeOptions): NodeWithOutputs<ChromaKeyOutputs, "output"> {
  return createNode("lib.image.keyer.ChromaKey", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Luma Key — lib.image.keyer.LumaKey
export type LumaKeyInputs = {
  /** Input image */
  image: Connectable<ImageRef>;
  /** Low */
  low?: Connectable<number>;
  /** High */
  high?: Connectable<number>;
  /** Softness */
  softness?: Connectable<number>;
};

export interface LumaKeyOutputs {
  output: ImageRef;
}

/**
 * Keep pixels whose luminance falls inside [low, high] with smoothstep edges.
 * image, luma key, keying, brightness
 */
export function lumaKey(inputs: LumaKeyInputs, options?: NodeOptions): NodeWithOutputs<LumaKeyOutputs, "output"> {
  return createNode("lib.image.keyer.LumaKey", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}
