// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef, ModelRef } from "../../types.js";

// Create Image — codex.image.CreateImage
export type CreateImageInputs = {
  /** What the image should show. */
  prompt?: string;
  /** The image model. */
  model?: ModelRef<"image_model">;
  /** The image size in pixels, or auto. */
  size?: "auto" | "1024x1024" | "1536x1024" | "1024x1536";
  /** Rendering quality. Higher quality takes longer and uses more of your plan. */
  quality?: "auto" | "low" | "medium" | "high";
};

export interface CreateImageOutputs {
  output: ImageRef;
}

/**
 * Generate an image with GPT Image on your ChatGPT sign-in instead of an API key.
 * codex, chatgpt, openai, image, generation, gpt-image, text-to-image
 */
export function createImage(inputs: CreateImageInputs): Promise<CreateImageOutputs> {
  return callNode<CreateImageOutputs>("codex.image.CreateImage", inputs);
}
