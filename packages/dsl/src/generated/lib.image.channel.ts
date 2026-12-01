// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef } from "../types.js";

// Channel Shuffle — lib.image.channel.Shuffle
export type ShuffleInputs = {
  /** Input image */
  image: Connectable<ImageRef>;
  /** R from */
  r_from?: Connectable<number>;
  /** G from */
  g_from?: Connectable<number>;
  /** B from */
  b_from?: Connectable<number>;
  /** A from */
  a_from?: Connectable<number>;
};

export interface ShuffleOutputs {
  output: ImageRef;
}

/**
 * Permute RGBA channels. Each output channel picks any input channel (0=R, 1=G, 2=B, 3=A).
 * image, channels, swap, rgba
 */
export function shuffle(inputs: ShuffleInputs, options?: NodeOptions): NodeWithOutputs<ShuffleOutputs, "output"> {
  return createNode("lib.image.channel.Shuffle", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Channel Merge — lib.image.channel.Merge
export type MergeInputs = {
  /** Input image */
  image: Connectable<ImageRef>;
  /** Image whose channel becomes the output's alpha */
  alpha?: Connectable<ImageRef>;
  /** Alpha channel */
  alpha_channel?: Connectable<number>;
};

export interface MergeOutputs {
  output: ImageRef;
}

/**
 * Take RGB from one image and a selectable channel of another as the new alpha.
 * image, channels, merge, alpha
 */
export function merge(inputs: MergeInputs, options?: NodeOptions): NodeWithOutputs<MergeOutputs, "output"> {
  return createNode("lib.image.channel.Merge", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}
