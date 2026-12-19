// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef, VideoRef } from "../../types.js";

// PixelDojo Video — pixeldojo.video.Generate
export type GenerateInputs = {
  /** Prompt */
  prompt?: string;
  /** Optional first frame */
  image?: ImageRef;
  aspect_ratio?: string;
  /** Seconds */
  duration?: number;
};

export interface GenerateOutputs {
  output: VideoRef;
}

/** Generate video from text or upload a starting frame. Uses credits. */
export function generate(inputs: GenerateInputs): Promise<GenerateOutputs> {
  return callNode<GenerateOutputs>("pixeldojo.video.Generate", inputs);
}

// PixelDojo Clip — pixeldojo.video.Edit
export type EditInputs = {
  /** Prompt */
  prompt?: string;
  /** Source clip */
  video: VideoRef;
  action?: string;
  /** Extension seconds */
  seconds?: number;
};

export interface EditOutputs {
  output: VideoRef;
}

/** Upload a clip to edit, extend or upscale it. Uses credits. */
export function edit(inputs: EditInputs): Promise<EditOutputs> {
  return callNode<EditOutputs>("pixeldojo.video.Edit", inputs);
}
