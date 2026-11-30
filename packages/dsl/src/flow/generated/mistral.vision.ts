// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef, ModelRef } from "../../types.js";

// Image To Text — mistral.vision.ImageToText
export type ImageToTextInputs = {
  /** The image to analyze */
  image: ImageRef;
  /** The prompt/question about the image */
  prompt?: string;
  /** The Pixtral model to use for vision tasks */
  model?: ModelRef<"language_model">;
  /** Sampling temperature for response generation */
  temperature?: number;
  /** Maximum number of tokens to generate */
  max_tokens?: number;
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
export function imageToText(inputs: ImageToTextInputs): Promise<ImageToTextOutputs> {
  return callNode<ImageToTextOutputs>("mistral.vision.ImageToText", inputs);
}

// OCR — mistral.vision.OCR
export type OCRInputs = {
  /** The image to extract text from */
  image: ImageRef;
  /** The Pixtral model to use for OCR */
  model?: ModelRef<"language_model">;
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
export function ocr(inputs: OCRInputs): Promise<OCROutputs> {
  return callNode<OCROutputs>("mistral.vision.OCR", inputs);
}
