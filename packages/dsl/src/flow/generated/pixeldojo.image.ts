// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef } from "../../types.js";

// PixelDojo Image — pixeldojo.image.Generate
export type GenerateInputs = {
  /** Prompt */
  prompt?: string;
  /** Optional reference */
  image?: ImageRef;
  aspect_ratio?: string;
};

export interface GenerateOutputs {
  output: ImageRef;
}

/** Generate an image or upload a reference to edit it. Uses credits. */
export function generate(inputs: GenerateInputs): Promise<GenerateOutputs> {
  return callNode<GenerateOutputs>("pixeldojo.image.Generate", inputs);
}
