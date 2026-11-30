// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, ModelRef } from "../types.js";

// Image Generation — gemini.image.ImageGeneration
export type ImageGenerationInputs = {
  /** The text prompt describing the image to generate. */
  prompt?: Connectable<string>;
  /** The image generation model to use */
  model?: Connectable<ModelRef<"image_model">>;
  /** The image to use as a base for the generation. */
  image?: Connectable<ImageRef>;
  /** The aspect ratio of the generated image */
  aspect_ratio?: Connectable<"1:1" | "1:4" | "1:8" | "2:3" | "3:2" | "3:4" | "4:1" | "4:3" | "4:5" | "5:4" | "8:1" | "9:16" | "16:9" | "21:9">;
  /** The output image resolution */
  resolution?: Connectable<"512px" | "1K" | "2K" | "4K">;
};

export interface ImageGenerationOutputs {
  output: ImageRef;
}

/**
 * Generate an image using Google's Imagen model via the Gemini API.
 * google, image generation, ai, imagen
 *
 * Use cases:
 * - Create images from text descriptions
 * - Generate assets for creative projects
 * - Explore AI-powered image synthesis
 */
export function imageGeneration(inputs: ImageGenerationInputs, options?: NodeOptions): NodeWithOutputs<ImageGenerationOutputs, "output"> {
  return createNode("gemini.image.ImageGeneration", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}
