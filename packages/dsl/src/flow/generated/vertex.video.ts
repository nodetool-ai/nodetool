// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef, VideoRef, ModelRef } from "../../types.js";

// Text To Video — vertex.video.TextToVideo
export type TextToVideoInputs = {
  /** The text prompt describing the video to generate */
  prompt?: string;
  /** The Veo model. */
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
 * Generate a video from a text prompt with Veo on Vertex AI, billed to your Google Cloud project.
 * vertex, google cloud, gcp, gemini, video, generation, veo, text-to-video
 */
export function textToVideo(inputs: TextToVideoInputs): Promise<TextToVideoOutputs> {
  return callNode<TextToVideoOutputs>("vertex.video.TextToVideo", inputs);
}

// Image To Video — vertex.video.ImageToVideo
export type ImageToVideoInputs = {
  /** The image to animate into a video */
  image: ImageRef;
  /** Optional frame the video ends on. Veo interpolates between the two frames in an 8-second clip. */
  end_image?: ImageRef;
  /** Optional text prompt describing the desired animation */
  prompt?: string;
  /** The Veo model. */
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
 * Animate an image into a video with Veo on Vertex AI, billed to your Google Cloud project.
 * vertex, google cloud, gcp, gemini, video, generation, veo, image-to-video
 */
export function imageToVideo(inputs: ImageToVideoInputs): Promise<ImageToVideoOutputs> {
  return callNode<ImageToVideoOutputs>("vertex.video.ImageToVideo", inputs);
}
