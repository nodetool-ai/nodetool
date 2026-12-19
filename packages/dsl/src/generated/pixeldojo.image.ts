// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef } from "../types.js";

// PixelDojo Image — pixeldojo.image.Generate
export type GenerateInputs = {
  /** Prompt */
  prompt?: Connectable<string>;
  /** Optional reference */
  image?: Connectable<ImageRef>;
  aspect_ratio?: Connectable<string>;
};

export interface GenerateOutputs {
  output: ImageRef;
}

/** Generate an image or upload a reference to edit it. Uses credits. */
export function generate(inputs: GenerateInputs, options?: NodeOptions): NodeWithOutputs<GenerateOutputs, "output"> {
  return createNode("pixeldojo.image.Generate", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}
