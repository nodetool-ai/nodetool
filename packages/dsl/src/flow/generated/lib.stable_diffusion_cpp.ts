// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef } from "../../types.js";

// Generate Image (stable-diffusion.cpp) — lib.stable_diffusion_cpp.GenerateImage
export type GenerateImageInputs = {
  /** Address of sd-server. The model is loaded by the server. */
  endpoint?: string;
  /** Prompt */
  prompt: string;
  /** Negative Prompt */
  negative_prompt?: string;
  /** Width */
  width?: number;
  /** Height */
  height?: number;
  /** Steps */
  steps?: number;
  /** CFG Scale */
  cfg_scale?: number;
  /** Use -1 for a random seed. */
  seed?: number;
  /** Image Count */
  count?: number;
  /** Native sample_method name. Empty uses the server default. */
  sampler?: string;
  /** Native scheduler name. Empty uses the server default. */
  scheduler?: string;
  /** Input Image */
  image?: ImageRef;
  /** Optional mask for image-to-image generation. */
  mask?: ImageRef;
  /** Reference Images */
  reference_images?: ImageRef[];
  /** Strength */
  strength?: number;
  /** Native img_gen fields such as lora, hires and vae_tiling_params. These override generation controls, including sample_params. Connected media takes precedence. */
  parameters?: Record<string, unknown>;
  /** Maximum seconds for submission and generation. Requests cancellation on timeout; sd-server can cancel queued jobs but cannot interrupt active generation. */
  timeout?: number;
};

export interface GenerateImageOutputs {
  output: ImageRef;
  images: ImageRef[];
}

/**
 * Generate images with a running stable-diffusion.cpp sd-server. Supports text-to-image, image-to-image, masks and reference images.
 * sdcpp, local, diffusion, gguf, image
 */
export function generateImage(inputs: GenerateImageInputs): Promise<GenerateImageOutputs> {
  return callNode<GenerateImageOutputs>("lib.stable_diffusion_cpp.GenerateImage", inputs);
}
