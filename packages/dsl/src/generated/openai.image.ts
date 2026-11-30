// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, ModelRef } from "../types.js";

// Create Image — openai.image.CreateImage
export type CreateImageInputs = {
  /** The prompt to use. */
  prompt?: Connectable<string>;
  /** The model to use for image generation. */
  model?: Connectable<ModelRef<"image_model">>;
  /** The size of the image to generate. */
  size?: Connectable<"1024x1024" | "1536x1024" | "1024x1536">;
  /** The background of the image to generate. */
  background?: Connectable<"transparent" | "opaque" | "auto">;
  /** The quality of the image to generate. */
  quality?: Connectable<"high" | "medium" | "low">;
};

export interface CreateImageOutputs {
  output: ImageRef;
}

/**
 * Generates images from textual descriptions.
 * image, t2i, tti, text-to-image, create, generate, picture, photo, art, drawing, illustration
 */
export function createImage(inputs: CreateImageInputs, options?: NodeOptions): NodeWithOutputs<CreateImageOutputs, "output"> {
  return createNode("openai.image.CreateImage", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Edit Image — openai.image.EditImage
export type EditImageInputs = {
  /** The image to edit. */
  image: Connectable<ImageRef>;
  /** Optional mask image. White areas will be edited, black areas preserved. */
  mask?: Connectable<ImageRef>;
  /** The prompt describing the desired edit. */
  prompt?: Connectable<string>;
  /** The model to use for image editing. */
  model?: Connectable<ModelRef<"image_model">>;
  /** The size of the output image. */
  size?: Connectable<"1024x1024" | "1536x1024" | "1024x1536">;
  /** The quality of the generated image. */
  quality?: Connectable<"high" | "medium" | "low">;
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
export function editImage(inputs: EditImageInputs, options?: NodeOptions): NodeWithOutputs<EditImageOutputs, "output"> {
  return createNode("openai.image.EditImage", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Image Variation — openai.image.ImageVariation
export type ImageVariationInputs = {
  /** The source image to generate variations from (square PNG). */
  image: Connectable<ImageRef>;
  /** The size of the generated image. */
  size?: Connectable<"256x256" | "512x512" | "1024x1024">;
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
export function imageVariation(inputs: ImageVariationInputs, options?: NodeOptions): NodeWithOutputs<ImageVariationOutputs, "output"> {
  return createNode("openai.image.ImageVariation", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}
