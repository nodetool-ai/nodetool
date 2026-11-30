// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, ModelRef } from "../types.js";

// Image Generation — vertex.image.ImageGeneration
export type ImageGenerationInputs = {
  /** The text prompt describing the image to generate. */
  prompt?: Connectable<string>;
  /** The image model. */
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
 * Generate or edit an image with Gemini image models or Imagen on Vertex AI, billed to your Google Cloud project.
 * vertex, google cloud, gcp, gemini, image, generation, nano banana, imagen
 */
export function imageGeneration(inputs: ImageGenerationInputs, options?: NodeOptions): NodeWithOutputs<ImageGenerationOutputs, "output"> {
  return createNode("vertex.image.ImageGeneration", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}
