// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, ModelRef } from "../types.js";

// Image To Text — xai.vision.ImageToText
export type ImageToTextInputs = {
  /** The image to analyze */
  image: Connectable<ImageRef>;
  /** The prompt/question about the image */
  prompt?: Connectable<string>;
  /** The Grok vision model to use (e.g. grok-2-vision-1212, grok-4). */
  model?: Connectable<ModelRef<"language_model">>;
  /** Sampling temperature for response generation */
  temperature?: Connectable<number>;
  /** Maximum number of tokens to generate */
  max_tokens?: Connectable<number>;
};

export interface ImageToTextOutputs {
  output: string;
}

/**
 * Analyze images and generate text using xAI's Grok vision models.
 * xai, grok, vision, image, ocr, analysis, multimodal
 *
 * Uses Grok's multimodal models to understand and describe images via the
 * OpenAI-compatible chat completions endpoint. Can perform OCR, image
 * analysis, and answer questions about images. Requires an xAI API key.
 *
 * Use cases:
 * - Describe image contents
 * - Answer questions about images
 * - Extract text from images (OCR)
 * - Analyze charts and diagrams
 */
export function imageToText(inputs: ImageToTextInputs, options?: NodeOptions): NodeWithOutputs<ImageToTextOutputs, "output"> {
  return createNode("xai.vision.ImageToText", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"str"}, defaultOutput: "output" });
}
