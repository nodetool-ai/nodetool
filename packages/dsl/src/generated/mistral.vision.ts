// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, ModelRef } from "../types.js";

// Image To Text — mistral.vision.ImageToText
export type ImageToTextInputs = {
  /** The image to analyze */
  image: Connectable<ImageRef>;
  /** The prompt/question about the image */
  prompt?: Connectable<string>;
  /** The Pixtral model to use for vision tasks */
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
 * Analyze images and generate text descriptions using Mistral AI's Pixtral models.
 * mistral, pixtral, vision, image, ocr, analysis, multimodal
 *
 * Uses Mistral AI's Pixtral vision models to understand and describe images.
 * Can perform OCR, image analysis, and answer questions about images.
 * Requires a Mistral API key.
 *
 * Use cases:
 * - Extract text from images (OCR)
 * - Describe image contents
 * - Answer questions about images
 * - Analyze charts and diagrams
 * - Document understanding
 */
export function imageToText(inputs: ImageToTextInputs, options?: NodeOptions): NodeWithOutputs<ImageToTextOutputs, "output"> {
  return createNode("mistral.vision.ImageToText", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"str"}, defaultOutput: "output" });
}

// OCR — mistral.vision.OCR
export type OCRInputs = {
  /** The image to extract text from */
  image: Connectable<ImageRef>;
  /** The Pixtral model to use for OCR */
  model?: Connectable<ModelRef<"language_model">>;
};

export interface OCROutputs {
  output: string;
}

/**
 * Extract text from images using Mistral AI's Pixtral models.
 * mistral, pixtral, ocr, text extraction, document, image
 *
 * Specialized node for optical character recognition (OCR) using Pixtral.
 * Optimized for extracting text content from documents, screenshots, and images.
 * Requires a Mistral API key.
 *
 * Use cases:
 * - Extract text from scanned documents
 * - Read text from screenshots
 * - Digitize printed materials
 * - Extract data from forms and receipts
 */
export function ocr(inputs: OCRInputs, options?: NodeOptions): NodeWithOutputs<OCROutputs, "output"> {
  return createNode("mistral.vision.OCR", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"str"}, defaultOutput: "output" });
}
