// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, ModelRef } from "../types.js";

// Create Image — codex.image.CreateImage
export type CreateImageInputs = {
  /** What the image should show. */
  prompt?: Connectable<string>;
  /** The image model. */
  model?: Connectable<ModelRef<"image_model">>;
  /** The image size in pixels, or auto. */
  size?: Connectable<"auto" | "1024x1024" | "1536x1024" | "1024x1536">;
  /** Rendering quality. Higher quality takes longer and uses more of your plan. */
  quality?: Connectable<"auto" | "low" | "medium" | "high">;
};

export interface CreateImageOutputs {
  output: ImageRef;
}

/**
 * Generate an image with GPT Image on your ChatGPT sign-in instead of an API key.
 * codex, chatgpt, openai, image, generation, gpt-image, text-to-image
 */
export function createImage(inputs: CreateImageInputs, options?: NodeOptions): NodeWithOutputs<CreateImageOutputs, "output"> {
  return createNode("codex.image.CreateImage", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}
