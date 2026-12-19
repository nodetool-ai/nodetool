// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, VideoRef } from "../types.js";

// PixelDojo Video — pixeldojo.video.Generate
export type GenerateInputs = {
  /** Prompt */
  prompt?: Connectable<string>;
  /** Optional first frame */
  image?: Connectable<ImageRef>;
  aspect_ratio?: Connectable<string>;
  /** Seconds */
  duration?: Connectable<number>;
};

export interface GenerateOutputs {
  output: VideoRef;
}

/** Generate video from text or upload a starting frame. Uses credits. */
export function generate(inputs: GenerateInputs, options?: NodeOptions): NodeWithOutputs<GenerateOutputs, "output"> {
  return createNode("pixeldojo.video.Generate", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// PixelDojo Clip — pixeldojo.video.Edit
export type EditInputs = {
  /** Prompt */
  prompt?: Connectable<string>;
  /** Source clip */
  video: Connectable<VideoRef>;
  action?: Connectable<string>;
  /** Extension seconds */
  seconds?: Connectable<number>;
};

export interface EditOutputs {
  output: VideoRef;
}

/** Upload a clip to edit, extend or upscale it. Uses credits. */
export function edit(inputs: EditInputs, options?: NodeOptions): NodeWithOutputs<EditOutputs, "output"> {
  return createNode("pixeldojo.video.Edit", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}
