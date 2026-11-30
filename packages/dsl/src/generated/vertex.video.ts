// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, VideoRef, ModelRef } from "../types.js";

// Text To Video — vertex.video.TextToVideo
export type TextToVideoInputs = {
  /** The text prompt describing the video to generate */
  prompt?: Connectable<string>;
  /** The Veo model. */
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
 * Generate a video from a text prompt with Veo on Vertex AI, billed to your Google Cloud project.
 * vertex, google cloud, gcp, gemini, video, generation, veo, text-to-video
 */
export function textToVideo(inputs: TextToVideoInputs, options?: NodeOptions): NodeWithOutputs<TextToVideoOutputs, "output"> {
  return createNode("vertex.video.TextToVideo", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Image To Video — vertex.video.ImageToVideo
export type ImageToVideoInputs = {
  /** The image to animate into a video */
  image: Connectable<ImageRef>;
  /** Optional frame the video ends on. Veo interpolates between the two frames in an 8-second clip. */
  end_image?: Connectable<ImageRef>;
  /** Optional text prompt describing the desired animation */
  prompt?: Connectable<string>;
  /** The Veo model. */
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
 * Animate an image into a video with Veo on Vertex AI, billed to your Google Cloud project.
 * vertex, google cloud, gcp, gemini, video, generation, veo, image-to-video
 */
export function imageToVideo(inputs: ImageToVideoInputs, options?: NodeOptions): NodeWithOutputs<ImageToVideoOutputs, "output"> {
  return createNode("vertex.video.ImageToVideo", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}
