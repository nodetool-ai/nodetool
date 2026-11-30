// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef, AudioRef, VideoRef } from "../../types.js";

// Text To Video (Wan2GP) — lib.wan2gp.TextToVideo
export type TextToVideoInputs = {
  /** MCP endpoint of a Wan2GP server, for example http://127.0.0.1:7866/mcp. Leave blank to use the WAN2GP_MCP_URL setting, then the Wan2GP installed in the Package Manager, then localhost. */
  server_url?: string;
  /** How long to wait for one generation, in seconds. The job is cancelled on the server when it runs out. */
  timeout_seconds?: number;
  /** Largest upload or download in bytes. Defaults to 512 MiB, at most 8 GiB. */
  max_media_bytes?: number;
  /** Random seed. Use -1 to let Wan2GP pick a new seed for every run. */
  seed?: number;
  /** What to keep out of the video. Leave empty to use the model default. */
  negative_prompt?: string;
  /** Output width in pixels. Must be a multiple of 16. */
  width?: number;
  /** Output height in pixels. Must be a multiple of 16. */
  height?: number;
  /** Number of frames. Wan2GP rounds this to the nearest count the model allows. */
  num_frames?: number;
  /** Frames per second of the output video. */
  fps?: number;
  /** Denoising steps. More steps give more detail and take longer. */
  num_inference_steps?: number;
  /** LoRA identifiers to activate, as the server lists them. */
  loras?: string[];
  /** Weight for each LoRA, in the same order. Leave empty for a weight of 1 each. */
  lora_multipliers?: number[];
  /** Description of the video to generate. */
  prompt: string;
  /** Wan2GP model id, for example t2v_2_2. The List Models node shows the ids your server offers. */
  model_type?: string;
};

export interface TextToVideoOutputs {
  output: VideoRef;
}

/**
 * Generate a video from a prompt with a Wan video model on your own Wan2GP server.
 * video, generation, text-to-video, Wan, Wan2GP, local
 *
 * Use cases:
 * - Turn a written scene description into a short clip
 * - Produce b-roll and background footage for an edit
 * - Run prompt variations on local hardware without an API bill
 */
export function textToVideo(inputs: TextToVideoInputs): Promise<TextToVideoOutputs> {
  return callNode<TextToVideoOutputs>("lib.wan2gp.TextToVideo", inputs);
}

// Image To Video (Wan2GP) — lib.wan2gp.ImageToVideo
export type ImageToVideoInputs = {
  /** MCP endpoint of a Wan2GP server, for example http://127.0.0.1:7866/mcp. Leave blank to use the WAN2GP_MCP_URL setting, then the Wan2GP installed in the Package Manager, then localhost. */
  server_url?: string;
  /** How long to wait for one generation, in seconds. The job is cancelled on the server when it runs out. */
  timeout_seconds?: number;
  /** Largest upload or download in bytes. Defaults to 512 MiB, at most 8 GiB. */
  max_media_bytes?: number;
  /** Random seed. Use -1 to let Wan2GP pick a new seed for every run. */
  seed?: number;
  /** What to keep out of the video. Leave empty to use the model default. */
  negative_prompt?: string;
  /** Output width in pixels. Must be a multiple of 16. */
  width?: number;
  /** Output height in pixels. Must be a multiple of 16. */
  height?: number;
  /** Number of frames. Wan2GP rounds this to the nearest count the model allows. */
  num_frames?: number;
  /** Frames per second of the output video. */
  fps?: number;
  /** Denoising steps. More steps give more detail and take longer. */
  num_inference_steps?: number;
  /** LoRA identifiers to activate, as the server lists them. */
  loras?: string[];
  /** Weight for each LoRA, in the same order. Leave empty for a weight of 1 each. */
  lora_multipliers?: number[];
  /** The first frame of the video. */
  image: ImageRef;
  /** How the image should move. */
  prompt?: string;
  /** Wan2GP model id, for example i2v_2_2. The List Models node shows the ids your server offers. */
  model_type?: string;
};

export interface ImageToVideoOutputs {
  output: VideoRef;
}

/**
 * Animate a still image with a Wan image-to-video model on your own Wan2GP server.
 * video, generation, image-to-video, animation, Wan, Wan2GP, local
 *
 * Use cases:
 * - Animate a photograph or a piece of artwork
 * - Add camera movement to a product shot
 * - Test motion prompts against one fixed first frame
 */
export function imageToVideo(inputs: ImageToVideoInputs): Promise<ImageToVideoOutputs> {
  return callNode<ImageToVideoOutputs>("lib.wan2gp.ImageToVideo", inputs);
}

// Generate (Wan2GP) — lib.wan2gp.Generate
export type GenerateInputs = {
  /** MCP endpoint of a Wan2GP server, for example http://127.0.0.1:7866/mcp. Leave blank to use the WAN2GP_MCP_URL setting, then the Wan2GP installed in the Package Manager, then localhost. */
  server_url?: string;
  /** How long to wait for one generation, in seconds. The job is cancelled on the server when it runs out. */
  timeout_seconds?: number;
  /** Largest upload or download in bytes. Defaults to 512 MiB, at most 8 GiB. */
  max_media_bytes?: number;
  /** Random seed. Use -1 to let Wan2GP pick a new seed for every run. */
  seed?: number;
  /** Wan2GP model id. The List Models node shows the ids your server offers. */
  model_type?: string;
  /** Wan2GP generation settings applied on top of the model defaults, such as prompt, resolution, video_length, num_inference_steps and guidance_scale. The reserved _api key is removed. */
  settings?: Record<string, unknown>;
  /** Sent as image_start. */
  image?: ImageRef;
  /** Sent as image_end, for models that take a last frame. */
  image_end?: ImageRef;
  /** Sent in order as image_refs, for models that take a subject, style or background reference. */
  reference_images?: ImageRef[];
  /** Sent as video_guide. */
  video?: VideoRef;
  /** Sent as video_mask. Needs a control video and a video_prompt_type with A. */
  video_mask?: VideoRef;
  /** Sent as video_source, the video to continue from. */
  source_video?: VideoRef;
  /** Sent as audio_guide, such as speech for lip sync. */
  audio?: AudioRef;
  /** Sent as custom_guide: the extra input file some models require, such as a trajectory (.npy) for wanmove or a score (.abc) for yue2. */
  custom_file?: unknown;
  /** File name of the custom file with its extension, for example trajectory.npy. Leave blank to take it from the file's URI. */
  custom_file_name?: string;
};

export interface GenerateOutputs {
  output: ImageRef | VideoRef | AudioRef | any;
}

/**
 * Run any model on your own Wan2GP server with the settings you supply, and return its image, video, audio or 3D model.
 * generation, video, image, audio, 3d, Wan, Wan2GP, advanced, local
 *
 * The node starts from the model's own defaults and applies your settings on top. Each connected media input is uploaded and sent under the Wan2GP setting its description names. Wan2GP turns on the matching start, end, reference and audio modes itself. Control and mask videos also need a video_prompt_type in settings, such as "VA", unless the model's defaults enable them.
 *
 * Use cases:
 * - Drive a model the other Wan2GP nodes do not cover
 * - Set guidance, flow shift, sliding windows or other expert settings
 * - Run a control-guided or video-to-video generation
 * - Feed a model its extra input file, such as a trajectory or a score
 */
export function generate(inputs: GenerateInputs): Promise<GenerateOutputs> {
  return callNode<GenerateOutputs>("lib.wan2gp.Generate", inputs);
}

// List Models (Wan2GP) — lib.wan2gp.ListModels
export type ListModelsInputs = {
  /** MCP endpoint of a Wan2GP server. Leave blank to use the WAN2GP_MCP_URL setting, then the Wan2GP installed in the Package Manager, then http://127.0.0.1:7866/mcp. */
  server_url?: string;
  /** Text to look for in the model's name, id, family or description. Leave blank to list every model. */
  query?: string;
  /** Keep only models whose main output is this kind. Empty keeps every kind. */
  main_output?: "" | "video" | "image" | "audio" | "3d";
  /** Keep only models that accept this input kind: image, video, audio, 3d or world. */
  media_input?: string;
  /** Keep only models with this Wan2GP capability, for example image_to_video, reference_images or control_video. */
  capability?: string;
  /** Most models to return. */
  limit?: number;
};

export interface ListModelsOutputs {
  output: Record<string, any>[];
}

/**
 * List the models your own Wan2GP server offers, with the media each one accepts.
 * models, list, search, Wan, Wan2GP, local
 *
 * Each row carries the model_type for the other Wan2GP nodes, the name and family, the outputs, and media_inputs: the image, video and audio roles the model accepts and any custom file it needs. The list comes from the running server, so it includes finetunes and models added after this release.
 *
 * Use cases:
 * - Find the model_type for a model you know by name
 * - List the video models that take a start or reference image
 * - Check which models need a custom file before you build a graph
 */
export function listModels(inputs: ListModelsInputs): Promise<ListModelsOutputs> {
  return callNode<ListModelsOutputs>("lib.wan2gp.ListModels", inputs);
}
