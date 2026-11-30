// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef } from "../../types.js";

// Channel Shuffle — lib.image.channel.Shuffle
export type ShuffleInputs = {
  /** Input image */
  image: ImageRef;
  /** R from */
  r_from?: number;
  /** G from */
  g_from?: number;
  /** B from */
  b_from?: number;
  /** A from */
  a_from?: number;
};

export interface ShuffleOutputs {
  output: ImageRef;
}

/**
 * Permute RGBA channels. Each output channel picks any input channel (0=R, 1=G, 2=B, 3=A).
 * image, channels, swap, rgba
 */
export function shuffle(inputs: ShuffleInputs): Promise<ShuffleOutputs> {
  return callNode<ShuffleOutputs>("lib.image.channel.Shuffle", inputs);
}

// Channel Merge — lib.image.channel.Merge
export type MergeInputs = {
  /** Input image */
  image: ImageRef;
  /** Image whose channel becomes the output's alpha */
  alpha?: ImageRef;
  /** Alpha channel */
  alpha_channel?: number;
};

export interface MergeOutputs {
  output: ImageRef;
}

/**
 * Take RGB from one image and a selectable channel of another as the new alpha.
 * image, channels, merge, alpha
 */
export function merge(inputs: MergeInputs): Promise<MergeOutputs> {
  return callNode<MergeOutputs>("lib.image.channel.Merge", inputs);
}
