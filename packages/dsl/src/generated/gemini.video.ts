// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, VideoRef, ModelRef } from "../types.js";

// Text To Video — gemini.video.TextToVideo
export type TextToVideoInputs = {
  /** The text prompt describing the video to generate */
  prompt?: Connectable<string>;
  /** The Veo model to use for video generation */
  model?: Connectable<ModelRef<"video_model">>;
  /** The aspect ratio of the generated video */
  aspect_ratio?: Connectable<"16:9" | "9:16">;
  /** Negative prompt to guide what to avoid in the video */
  negative_prompt?: Connectable<string>;
  /** The output video resolution */
  resolution?: Connectable<"720p" | "1080p" | "4k">;
};

export interface TextToVideoOutputs {
  output: VideoRef;
}

/**
 * Generate videos from text prompts using Google's Veo models.
 * google, video, generation, text-to-video, veo, ai
 *
 * This node uses Google's Veo models to generate high-quality videos from text descriptions.
 * Supports 720p resolution at 24fps with 8-second duration and native audio generation.
 */
export function textToVideo(inputs: TextToVideoInputs, options?: NodeOptions): NodeWithOutputs<TextToVideoOutputs, "output"> {
  return createNode("gemini.video.TextToVideo", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Image To Video — gemini.video.ImageToVideo
export type ImageToVideoInputs = {
  /** The image to animate into a video */
  image: Connectable<ImageRef>;
  /** Optional frame the video ends on. Veo interpolates between the two frames in an 8-second clip. */
  end_image?: Connectable<ImageRef>;
  /** Optional text prompt describing the desired animation */
  prompt?: Connectable<string>;
  /** The Veo model to use for video generation */
  model?: Connectable<ModelRef<"video_model">>;
  /** The aspect ratio of the generated video */
  aspect_ratio?: Connectable<"16:9" | "9:16">;
  /** Negative prompt to guide what to avoid in the video */
  negative_prompt?: Connectable<string>;
  /** The output video resolution */
  resolution?: Connectable<"720p" | "1080p" | "4k">;
};

export interface ImageToVideoOutputs {
  output: VideoRef;
}

/**
 * Generate videos from images using Google's Veo models.
 * google, video, generation, image-to-video, veo, ai, animation
 *
 * This node uses Google's Veo models to animate static images into dynamic videos.
 * Supports 720p resolution at 24fps with 8-second duration and native audio generation.
 */
export function imageToVideo(inputs: ImageToVideoInputs, options?: NodeOptions): NodeWithOutputs<ImageToVideoOutputs, "output"> {
  return createNode("gemini.video.ImageToVideo", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}
