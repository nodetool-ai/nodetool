// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef } from "../types.js";

// Generate Image (stable-diffusion.cpp) — lib.stable_diffusion_cpp.GenerateImage
export type GenerateImageInputs = {
  /** Address of sd-server. The model is loaded by the server. */
  endpoint?: Connectable<string>;
  /** Prompt */
  prompt: Connectable<string>;
  /** Negative Prompt */
  negative_prompt?: Connectable<string>;
  /** Width */
  width?: Connectable<number>;
  /** Height */
  height?: Connectable<number>;
  /** Steps */
  steps?: Connectable<number>;
  /** CFG Scale */
  cfg_scale?: Connectable<number>;
  /** Use -1 for a random seed. */
  seed?: Connectable<number>;
  /** Image Count */
  count?: Connectable<number>;
  /** Native sample_method name. Empty uses the server default. */
  sampler?: Connectable<string>;
  /** Native scheduler name. Empty uses the server default. */
  scheduler?: Connectable<string>;
  /** Input Image */
  image?: Connectable<ImageRef>;
  /** Optional mask for image-to-image generation. */
  mask?: Connectable<ImageRef>;
  /** Reference Images */
  reference_images?: Connectable<ImageRef[]>;
  /** Strength */
  strength?: Connectable<number>;
  /** Native img_gen fields such as lora, hires and vae_tiling_params. These override generation controls, including sample_params. Connected media takes precedence. */
  parameters?: Connectable<Record<string, unknown>>;
  /** Maximum seconds for submission and generation. Requests cancellation on timeout; sd-server can cancel queued jobs but cannot interrupt active generation. */
  timeout?: Connectable<number>;
};

export interface GenerateImageOutputs {
  output: ImageRef;
  images: ImageRef[];
}

/**
 * Generate images with a running stable-diffusion.cpp sd-server. Supports text-to-image, image-to-image, masks and reference images.
 * sdcpp, local, diffusion, gguf, image
 */
export function generateImage(inputs: GenerateImageInputs, options?: NodeOptions): NodeWithOutputs<GenerateImageOutputs> {
  return createNode("lib.stable_diffusion_cpp.GenerateImage", inputs, { id: options?.id, outputNames: ["output", "images"], outputTypes: {"output":"image","images":"list[image]"} });
}
