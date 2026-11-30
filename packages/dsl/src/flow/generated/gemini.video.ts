// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef, VideoRef, ModelRef } from "../../types.js";

// Text To Video — gemini.video.TextToVideo
export type TextToVideoInputs = {
  /** The text prompt describing the video to generate */
  prompt?: string;
  /** The Veo model to use for video generation */
  model?: ModelRef<"video_model">;
  /** The aspect ratio of the generated video */
  aspect_ratio?: "16:9" | "9:16";
  /** Negative prompt to guide what to avoid in the video */
  negative_prompt?: string;
  /** The output video resolution */
  resolution?: "720p" | "1080p" | "4k";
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
export function textToVideo(inputs: TextToVideoInputs): Promise<TextToVideoOutputs> {
  return callNode<TextToVideoOutputs>("gemini.video.TextToVideo", inputs);
}

// Image To Video — gemini.video.ImageToVideo
export type ImageToVideoInputs = {
  /** The image to animate into a video */
  image: ImageRef;
  /** Optional frame the video ends on. Veo interpolates between the two frames in an 8-second clip. */
  end_image?: ImageRef;
  /** Optional text prompt describing the desired animation */
  prompt?: string;
  /** The Veo model to use for video generation */
  model?: ModelRef<"video_model">;
  /** The aspect ratio of the generated video */
  aspect_ratio?: "16:9" | "9:16";
  /** Negative prompt to guide what to avoid in the video */
  negative_prompt?: string;
  /** The output video resolution */
  resolution?: "720p" | "1080p" | "4k";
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
export function imageToVideo(inputs: ImageToVideoInputs): Promise<ImageToVideoOutputs> {
  return callNode<ImageToVideoOutputs>("gemini.video.ImageToVideo", inputs);
}
