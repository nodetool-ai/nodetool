// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef, ModelRef } from "../../types.js";

// Generate Image — xai.image.GenerateImage
export type GenerateImageInputs = {
  /** The prompt describing the image to generate. */
  prompt?: string;
  /** The Grok image model to use (e.g. grok-2-image, grok-imagine-image). */
  model?: ModelRef<"image_model">;
};

export interface GenerateImageOutputs {
  output: ImageRef;
  revised_prompt: string;
}

/**
 * Generate images from text using xAI's Grok image models.
 * xai, grok, image, t2i, text-to-image, create, generate, picture, art
 *
 * Uses xAI's OpenAI-compatible image generations endpoint. The model
 * automatically revises the prompt; the revised prompt is returned as a
 * second output. Requires an xAI API key.
 */
export function generateImage(inputs: GenerateImageInputs): Promise<GenerateImageOutputs> {
  return callNode<GenerateImageOutputs>("xai.image.GenerateImage", inputs);
}
