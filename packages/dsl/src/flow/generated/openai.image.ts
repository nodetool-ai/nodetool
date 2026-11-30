// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef, ModelRef } from "../../types.js";

// Create Image — openai.image.CreateImage
export type CreateImageInputs = {
  /** The prompt to use. */
  prompt?: string;
  /** The model to use for image generation. */
  model?: ModelRef<"image_model">;
  /** The size of the image to generate. */
  size?: "1024x1024" | "1536x1024" | "1024x1536";
  /** The background of the image to generate. */
  background?: "transparent" | "opaque" | "auto";
  /** The quality of the image to generate. */
  quality?: "high" | "medium" | "low";
};

export interface CreateImageOutputs {
  output: ImageRef;
}

/**
 * Generates images from textual descriptions.
 * image, t2i, tti, text-to-image, create, generate, picture, photo, art, drawing, illustration
 */
export function createImage(inputs: CreateImageInputs): Promise<CreateImageOutputs> {
  return callNode<CreateImageOutputs>("openai.image.CreateImage", inputs);
}

// Edit Image — openai.image.EditImage
export type EditImageInputs = {
  /** The image to edit. */
  image: ImageRef;
  /** Optional mask image. White areas will be edited, black areas preserved. */
  mask?: ImageRef;
  /** The prompt describing the desired edit. */
  prompt?: string;
  /** The model to use for image editing. */
  model?: ModelRef<"image_model">;
  /** The size of the output image. */
  size?: "1024x1024" | "1536x1024" | "1024x1536";
  /** The quality of the generated image. */
  quality?: "high" | "medium" | "low";
};

export interface EditImageOutputs {
  output: ImageRef;
}

/**
 * Edit images using OpenAI's gpt-image-1 model.
 * image, edit, modify, transform, inpaint, outpaint, variation
 *
 * Takes an input image and a text prompt to generate a modified version.
 * Can be used for inpainting, outpainting, style transfer, and image modification.
 * Optionally accepts a mask to specify which areas to edit.
 */
export function editImage(inputs: EditImageInputs): Promise<EditImageOutputs> {
  return callNode<EditImageOutputs>("openai.image.EditImage", inputs);
}

// Image Variation — openai.image.ImageVariation
export type ImageVariationInputs = {
  /** The source image to generate variations from (square PNG). */
  image: ImageRef;
  /** The size of the generated image. */
  size?: "256x256" | "512x512" | "1024x1024";
};

export interface ImageVariationOutputs {
  output: ImageRef;
}

/**
 * Generate variations of an input image using OpenAI's image variations API.
 * image, variation, remix, generate, alternative, dall-e
 *
 * Takes a square PNG image and produces a new image that is a variation of it.
 * No text prompt is used — the model riffs on the source image directly.
 */
export function imageVariation(inputs: ImageVariationInputs): Promise<ImageVariationOutputs> {
  return callNode<ImageVariationOutputs>("openai.image.ImageVariation", inputs);
}
