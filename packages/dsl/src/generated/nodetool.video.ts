// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, AudioRef, VideoRef, FolderRef, Entity, ModelRef } from "../types.js";

// Text To Video — nodetool.video.TextToVideo
export type TextToVideoInputs = {
  /** The video generation model to use */
  model?: Connectable<ModelRef<"video_model">>;
  /** Text prompt describing the desired video */
  prompt?: Connectable<string>;
  /** Text prompt describing what to avoid in the video */
  negative_prompt?: Connectable<string>;
  /** Consistency entities (characters, styles, locations) whose descriptors are injected into the prompt */
  entities?: Connectable<Entity[]>;
  /** Aspect ratio for the video */
  aspect_ratio?: Connectable<string>;
  /** Video resolution */
  resolution?: Connectable<string>;
  /** Video duration in seconds */
  duration?: Connectable<number>;
  /** Timeout in seconds for API calls (0 = use provider default) */
  timeout_seconds?: Connectable<number>;
};

export interface TextToVideoOutputs {
  output: VideoRef;
}

/**
 * Generate videos from text prompts using any supported video provider. Automatically routes to the appropriate backend (Gemini Veo, HuggingFace).
 * video, generation, AI, text-to-video, t2v
 */
export function textToVideo(inputs: TextToVideoInputs, options?: NodeOptions): NodeWithOutputs<TextToVideoOutputs, "output"> {
  return createNode("nodetool.video.TextToVideo", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Image To Video — nodetool.video.ImageToVideo
export type ImageToVideoInputs = {
  /** Input image(s) to animate. Only the first non-empty image is used as the start frame. Use Reference To Video for reference media. */
  image?: Connectable<ImageRef[]>;
  /** Optional frame the clip ends on. The run fails on a model that takes no last frame. */
  end_image?: Connectable<ImageRef>;
  /** The video generation model to use */
  model?: Connectable<ModelRef<"video_model">>;
  /** Text prompt to guide the video animation. Veo animates an image without one; Kling refuses an empty one. Leaving it blank ties the graph to the models that treat it as optional. */
  prompt?: Connectable<string>;
  /** Text prompt describing what to avoid in the video */
  negative_prompt?: Connectable<string>;
  /** Consistency entities (characters, styles, locations) whose descriptors are injected into the prompt */
  entities?: Connectable<Entity[]>;
  /** Aspect ratio for the video */
  aspect_ratio?: Connectable<string>;
  /** Video resolution */
  resolution?: Connectable<string>;
  /** Video duration in seconds */
  duration?: Connectable<number>;
  /** Timeout in seconds for API calls (0 = use provider default) */
  timeout_seconds?: Connectable<number>;
  /** Generation seed. Use -1 for a random seed. */
  seed?: Connectable<number>;
};

export interface ImageToVideoOutputs {
  output: VideoRef;
}

/**
 * Animate static images into video with AI-powered motion using any supported video provider.
 * video, image-to-video, i2v, animation, ai, generation, sora, veo
 */
export function imageToVideo(inputs: ImageToVideoInputs, options?: NodeOptions): NodeWithOutputs<ImageToVideoOutputs, "output"> {
  return createNode("nodetool.video.ImageToVideo", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Reference To Video — nodetool.video.ReferenceToVideo
export type ReferenceToVideoInputs = {
  /** Ordered identity, style, subject, or scene image references. */
  reference_images?: Connectable<ImageRef[]>;
  /** Ordered motion, scene, edit, or soundtrack video references. */
  reference_videos?: Connectable<VideoRef[]>;
  /** The reference-to-video model to use */
  model?: Connectable<ModelRef<"video_model">>;
  /** Describe the video using image 1, image 2, video 1, and video 2 numbering in list order. An image mentioned in the prompt joins the references after the wired ones and takes the next number. */
  prompt?: Connectable<string>;
  /** Use audio tracks carried by reference videos where supported. */
  use_reference_video_audio?: Connectable<boolean>;
  /** Text prompt describing what to avoid in the video */
  negative_prompt?: Connectable<string>;
  /** Consistency entities whose descriptors are injected into the prompt */
  entities?: Connectable<Entity[]>;
  /** Aspect ratio for the video */
  aspect_ratio?: Connectable<string>;
  /** Video resolution */
  resolution?: Connectable<string>;
  /** Video duration in seconds */
  duration?: Connectable<number>;
  /** Timeout in seconds for API calls (0 = use provider default) */
  timeout_seconds?: Connectable<number>;
};

export interface ReferenceToVideoOutputs {
  output: VideoRef;
}

/**
 * Generate video using ordered image and video references for identity, style, scene, motion, or audio conditioning.
 * video, reference-to-video, r2v, generation, ai
 */
export function referenceToVideo(inputs: ReferenceToVideoInputs, options?: NodeOptions): NodeWithOutputs<ReferenceToVideoOutputs, "output"> {
  return createNode("nodetool.video.ReferenceToVideo", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Load Video File — nodetool.video.LoadVideoFile
export type LoadVideoFileInputs = {
  /** Path to the video file to read */
  path?: Connectable<string>;
};

export interface LoadVideoFileOutputs {
  output: VideoRef;
}

/**
 * Read a video file from disk.
 * video, input, load, file
 */
export function loadVideoFile(inputs: LoadVideoFileInputs, options?: NodeOptions): NodeWithOutputs<LoadVideoFileOutputs, "output"> {
  return createNode("nodetool.video.LoadVideoFile", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Load Video Folder — nodetool.video.LoadVideoAssets
export type LoadVideoAssetsInputs = {
  /** The asset folder to load the video files from. */
  folder?: Connectable<FolderRef>;
};

export interface LoadVideoAssetsOutputs {
  video: VideoRef;
  name: string;
  videos: any[];
  names: any[];
}

/**
 * Load video files from an asset folder.
 * load, video, file, import
 */
export function loadVideoAssets(inputs: LoadVideoAssetsInputs, options?: NodeOptions): NodeWithOutputs<LoadVideoAssetsOutputs> {
  return createNode("nodetool.video.LoadVideoAssets", inputs, { id: options?.id, outputNames: ["video", "name", "videos", "names"], outputTypes: {"video":"video","name":"str","videos":"list","names":"list"}, streaming: true, inputMode: "buffered", outputCorrelation: {"video":{"kind":"iteration","source":"__execution__","group":"items"},"name":{"kind":"iteration","source":"__execution__","group":"items"},"videos":{"kind":"single","source":"__execution__"},"names":{"kind":"single","source":"__execution__"}} });
}

// Save Video — nodetool.video.SaveVideo
export type SaveVideoInputs = {
  /** The video to save */
  video: Connectable<VideoRef>;
  /** Write the file into this workflow's workspace folder and number it (name_1, name_2, …) instead of overwriting. Turn this off to choose a folder yourself. */
  save_to_workspace?: Connectable<boolean>;
  /** Folder where the file will be saved */
  folder?: Connectable<string>;
  /**
   * Name of the file to save.
   * You can use time and date variables to create unique names:
   * %Y - Year
   * %m - Month
   * %d - Day
   * %H - Hour
   * %M - Minute
   * %S - Second
   */
  filename?: Connectable<string>;
  /** Overwrite the file if it already exists, otherwise file will be renamed */
  overwrite?: Connectable<boolean>;
};

export interface SaveVideoOutputs {
  output: VideoRef;
  path: string;
}

/**
 * Save a video into the project folder, or to a folder on disk.
 * video, output, save, file, asset
 *
 * The filename can include time and date variables:
 * %Y - Year, %m - Month, %d - Day
 * %H - Hour, %M - Minute, %S - Second
 */
export function saveVideo(inputs: SaveVideoInputs, options?: NodeOptions): NodeWithOutputs<SaveVideoOutputs> {
  return createNode("nodetool.video.SaveVideo", inputs, { id: options?.id, outputNames: ["output", "path"], outputTypes: {"output":"video","path":"str"} });
}

// For Each Frame — nodetool.video.ForEachFrame
export type ForEachFrameInputs = {
  /** The input video to extract frames from. */
  video: Connectable<VideoRef>;
  /** The frame to start extracting from. */
  start?: Connectable<number>;
  /** The frame to stop extracting from. */
  end?: Connectable<number>;
};

export interface ForEachFrameOutputs {
  frame: ImageRef;
  index: number;
  fps: number;
}

/**
 * Extract frames from a video file.
 * video, frames, extract, sequence
 */
export function forEachFrame(inputs: ForEachFrameInputs, options?: NodeOptions): NodeWithOutputs<ForEachFrameOutputs> {
  return createNode("nodetool.video.ForEachFrame", inputs, { id: options?.id, outputNames: ["frame", "index", "fps"], outputTypes: {"frame":"image","index":"int","fps":"float"}, streaming: true, inputMode: "buffered", outputCorrelation: {"frame":{"kind":"iteration","source":"video","group":"items"},"index":{"kind":"iteration","source":"video","group":"items"},"fps":{"kind":"single","source":"video"}} });
}

// Fps — nodetool.video.Fps
export type FpsInputs = {
  /** The input video to analyze for FPS. */
  video: Connectable<VideoRef>;
};

export interface FpsOutputs {
  output: number;
}

/**
 * Get the frames per second (FPS) of a video file.
 * video, analysis, frames, fps
 */
export function fps(inputs: FpsInputs, options?: NodeOptions): NodeWithOutputs<FpsOutputs, "output"> {
  return createNode("nodetool.video.Fps", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"float"}, defaultOutput: "output" });
}

// Frame To Video — nodetool.video.FrameToVideo
export type FrameToVideoInputs = {
  /** Collect input frames */
  frame: Connectable<ImageRef>;
  /** The FPS of the output video. */
  fps?: Connectable<number>;
};

export interface FrameToVideoOutputs {
  output: VideoRef;
}

/**
 * Combine a sequence of frames into a single video file.
 * video, frames, combine, sequence
 */
export function frameToVideo(inputs: FrameToVideoInputs, options?: NodeOptions): NodeWithOutputs<FrameToVideoOutputs, "output"> {
  return createNode("nodetool.video.FrameToVideo", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output", streamingInput: true, inputMode: "stream", outputCorrelation: {"output":{"kind":"aggregate","source":"frame","collapse":"innermost"}} });
}

// Concatenate Video — nodetool.video.Concat
export type ConcatInputs = {
  [name: string]: unknown;
};

export interface ConcatOutputs {
  output: VideoRef;
}

/**
 * Concatenate multiple video files into a single video, including audio when available. Add inputs dynamically with the “add video input” button, or wire a list of videos into a single input.
 * video, concat, merge, combine, audio, +
 */
export function concat(inputs?: ConcatInputs, options?: NodeOptions): NodeWithOutputs<ConcatOutputs, "output"> {
  return createNode("nodetool.video.Concat", inputs ?? {}, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Trim — nodetool.video.Trim
export type TrimInputs = {
  /** The input video to trim. */
  video: Connectable<VideoRef>;
  /** The start time in seconds for the trimmed video. */
  start_time?: Connectable<number>;
  /** The end time in seconds for the trimmed video. Use -1 for the end of the video. */
  end_time?: Connectable<number>;
  /** Re-encode for frame-exact cuts. Off (default) stream-copies and snaps to the nearest keyframe — fast, but the cut points may be off by up to one GOP. */
  accurate?: Connectable<boolean>;
};

export interface TrimOutputs {
  output: VideoRef;
}

/**
 * Trim a video to a specific start and end time.
 * video, trim, cut, segment
 */
export function trim(inputs: TrimInputs, options?: NodeOptions): NodeWithOutputs<TrimOutputs, "output"> {
  return createNode("nodetool.video.Trim", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Resize — nodetool.video.Resize
export type ResizeInputs = {
  /** The input video to resize. */
  video: Connectable<VideoRef>;
  /** The target width. Use -1 to maintain aspect ratio. */
  width?: Connectable<number>;
  /** The target height. Use -1 to maintain aspect ratio. */
  height?: Connectable<number>;
};

export interface ResizeOutputs {
  output: VideoRef;
}

/**
 * Resize a video to a specific width and height.
 * video, resize, scale, dimensions
 */
export function resize(inputs: ResizeInputs, options?: NodeOptions): NodeWithOutputs<ResizeOutputs, "output"> {
  return createNode("nodetool.video.Resize", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Rotate — nodetool.video.Rotate
export type RotateInputs = {
  /** The input video to rotate. */
  video: Connectable<VideoRef>;
  /** The angle of rotation in degrees. */
  angle?: Connectable<number>;
};

export interface RotateOutputs {
  output: VideoRef;
}

/**
 * Rotate a video by a specified angle.
 * video, rotate, orientation, transform
 */
export function rotate(inputs: RotateInputs, options?: NodeOptions): NodeWithOutputs<RotateOutputs, "output"> {
  return createNode("nodetool.video.Rotate", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Set Speed — nodetool.video.SetSpeed
export type SetSpeedInputs = {
  /** The input video to adjust speed. */
  video: Connectable<VideoRef>;
  /** The speed adjustment factor. Values > 1 speed up, < 1 slow down. */
  speed_factor?: Connectable<number>;
};

export interface SetSpeedOutputs {
  output: VideoRef;
}

/**
 * Adjust the playback speed of a video.
 * video, speed, tempo, time
 */
export function setSpeed(inputs: SetSpeedInputs, options?: NodeOptions): NodeWithOutputs<SetSpeedOutputs, "output"> {
  return createNode("nodetool.video.SetSpeed", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Ease Curve — nodetool.video.EaseCurve
export type EaseCurveInputs = {
  /** The input video to retime. */
  video: Connectable<VideoRef>;
  /** The speed curve. Choose custom to set cubic-bezier control points. */
  easing?: Connectable<"linear" | "easeIn" | "easeOut" | "easeInOut" | "easeInQuint" | "easeOutQuint" | "easeInOutQuint" | "easeInExpo" | "easeOutExpo" | "easeInOutExpo" | "easeInCirc" | "easeOutCirc" | "easeInOutCirc" | "custom">;
  /** Output length in seconds. 0 keeps the source length. */
  duration?: Connectable<number>;
  /** First cubic-bezier control point, x (0 to 1). */
  x1?: Connectable<number>;
  /** First cubic-bezier control point, y (0 to 1). */
  y1?: Connectable<number>;
  /** Second cubic-bezier control point, x (0 to 1). */
  x2?: Connectable<number>;
  /** Second cubic-bezier control point, y (0 to 1). */
  y2?: Connectable<number>;
};

export interface EaseCurveOutputs {
  output: VideoRef;
}

/**
 * Retime a video along an easing curve so playback speeds up or slows down smoothly. Ease in starts slow and ends fast, ease out the reverse. The whole source plays once, over the output duration.
 * video, speed, ramp, retime, ease, curve, slow motion, time remap
 */
export function easeCurve(inputs: EaseCurveInputs, options?: NodeOptions): NodeWithOutputs<EaseCurveOutputs, "output"> {
  return createNode("nodetool.video.EaseCurve", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Overlay — nodetool.video.Overlay
export type OverlayInputs = {
  /** The main (background) video. */
  main_video: Connectable<VideoRef>;
  /** The video to overlay on top. */
  overlay_video: Connectable<VideoRef>;
  /** X-coordinate for overlay placement. */
  x?: Connectable<number>;
  /** Y-coordinate for overlay placement. */
  y?: Connectable<number>;
  /** Scale factor for the overlay video. */
  scale?: Connectable<number>;
  /** Volume of the overlay audio relative to the main audio. */
  overlay_audio_volume?: Connectable<number>;
};

export interface OverlayOutputs {
  output: VideoRef;
}

/**
 * Overlay one video on top of another, including audio overlay when available.
 * video, overlay, composite, picture-in-picture, audio
 */
export function overlay(inputs: OverlayInputs, options?: NodeOptions): NodeWithOutputs<OverlayOutputs, "output"> {
  return createNode("nodetool.video.Overlay", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Color Balance — nodetool.video.ColorBalance
export type ColorBalanceInputs = {
  /** The input video to adjust color balance. */
  video: Connectable<VideoRef>;
  /** Red channel adjustment factor. */
  red_adjust?: Connectable<number>;
  /** Green channel adjustment factor. */
  green_adjust?: Connectable<number>;
  /** Blue channel adjustment factor. */
  blue_adjust?: Connectable<number>;
};

export interface ColorBalanceOutputs {
  output: VideoRef;
}

/**
 * Adjust the color balance of a video.
 * video, color, balance, adjustment
 */
export function colorBalance(inputs: ColorBalanceInputs, options?: NodeOptions): NodeWithOutputs<ColorBalanceOutputs, "output"> {
  return createNode("nodetool.video.ColorBalance", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Denoise — nodetool.video.Denoise
export type DenoiseInputs = {
  /** The input video to denoise. */
  video: Connectable<VideoRef>;
  /** Strength of the denoising effect. Higher values mean more denoising. */
  strength?: Connectable<number>;
};

export interface DenoiseOutputs {
  output: VideoRef;
}

/**
 * Apply noise reduction to a video.
 * video, denoise, clean, enhance
 */
export function denoise(inputs: DenoiseInputs, options?: NodeOptions): NodeWithOutputs<DenoiseOutputs, "output"> {
  return createNode("nodetool.video.Denoise", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Stabilize — nodetool.video.Stabilize
export type StabilizeInputs = {
  /** The input video to stabilize. */
  video: Connectable<VideoRef>;
  /** Smoothing strength. Higher values result in smoother but potentially more cropped video. */
  smoothing?: Connectable<number>;
  /** Whether to crop black borders that may appear after stabilization. */
  crop_black?: Connectable<boolean>;
};

export interface StabilizeOutputs {
  output: VideoRef;
}

/**
 * Apply video stabilization to reduce camera shake and jitter.
 * video, stabilize, smooth, shake-reduction
 */
export function stabilize(inputs: StabilizeInputs, options?: NodeOptions): NodeWithOutputs<StabilizeOutputs, "output"> {
  return createNode("nodetool.video.Stabilize", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Sharpness — nodetool.video.Sharpness
export type SharpnessInputs = {
  /** The input video to sharpen. */
  video: Connectable<VideoRef>;
  /** Amount of sharpening to apply to luma (brightness) channel. */
  luma_amount?: Connectable<number>;
  /** Amount of sharpening to apply to chroma (color) channels. */
  chroma_amount?: Connectable<number>;
};

export interface SharpnessOutputs {
  output: VideoRef;
}

/**
 * Adjust the sharpness of a video.
 * video, sharpen, enhance, detail
 */
export function sharpness(inputs: SharpnessInputs, options?: NodeOptions): NodeWithOutputs<SharpnessOutputs, "output"> {
  return createNode("nodetool.video.Sharpness", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Blur — nodetool.video.Blur
export type BlurInputs = {
  /** The input video to apply blur effect. */
  video: Connectable<VideoRef>;
  /** The strength of the blur effect. Higher values create a stronger blur. */
  strength?: Connectable<number>;
};

export interface BlurOutputs {
  output: VideoRef;
}

/**
 * Apply a blur effect to a video.
 * video, blur, smooth, soften
 */
export function blur(inputs: BlurInputs, options?: NodeOptions): NodeWithOutputs<BlurOutputs, "output"> {
  return createNode("nodetool.video.Blur", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Saturation — nodetool.video.Saturation
export type SaturationInputs = {
  /** The input video to adjust saturation. */
  video: Connectable<VideoRef>;
  /** Saturation level. 1.0 is original, <1 decreases saturation, >1 increases saturation. */
  saturation?: Connectable<number>;
};

export interface SaturationOutputs {
  output: VideoRef;
}

/**
 * Adjust the color saturation of a video.
 * video, saturation, color, enhance
 */
export function saturation(inputs: SaturationInputs, options?: NodeOptions): NodeWithOutputs<SaturationOutputs, "output"> {
  return createNode("nodetool.video.Saturation", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Add Subtitles — nodetool.video.AddSubtitles
export type AddSubtitlesInputs = {
  /** The input video to add subtitles to. */
  video: Connectable<VideoRef>;
  /** Audio chunks to add as subtitles. */
  chunks?: Connectable<unknown[]>;
  /** The font to use. */
  font?: Connectable<unknown>;
  /** Vertical alignment of subtitles. */
  align?: Connectable<"top" | "center" | "bottom">;
  /** The font size. */
  font_size?: Connectable<number>;
  /** The font color. */
  font_color?: Connectable<unknown>;
};

export interface AddSubtitlesOutputs {
  output: VideoRef;
}

/**
 * Add subtitles to a video.
 * video, subtitles, text, caption
 */
export function addSubtitles(inputs: AddSubtitlesInputs, options?: NodeOptions): NodeWithOutputs<AddSubtitlesOutputs, "output"> {
  return createNode("nodetool.video.AddSubtitles", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Reverse — nodetool.video.Reverse
export type ReverseInputs = {
  /** The input video to reverse. */
  video: Connectable<VideoRef>;
};

export interface ReverseOutputs {
  output: VideoRef;
}

/**
 * Reverse the playback of a video.
 * video, reverse, backwards, effect
 */
export function reverse(inputs: ReverseInputs, options?: NodeOptions): NodeWithOutputs<ReverseOutputs, "output"> {
  return createNode("nodetool.video.Reverse", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Transition — nodetool.video.Transition
export type TransitionInputs = {
  /** The first video in the transition. */
  video_a: Connectable<VideoRef>;
  /** The second video in the transition. */
  video_b: Connectable<VideoRef>;
  /** Type of transition effect */
  transition_type?: Connectable<"fade" | "wipeleft" | "wiperight" | "wipeup" | "wipedown" | "slideleft" | "slideright" | "slideup" | "slidedown" | "circlecrop" | "rectcrop" | "distance" | "fadeblack" | "fadewhite" | "radial" | "smoothleft" | "smoothright" | "smoothup" | "smoothdown" | "circleopen" | "circleclose" | "vertopen" | "vertclose" | "horzopen" | "horzclose" | "dissolve" | "pixelize" | "diagtl" | "diagtr" | "diagbl" | "diagbr" | "hlslice" | "hrslice" | "vuslice" | "vdslice" | "hblur" | "fadegrays" | "wipetl" | "wipetr" | "wipebl" | "wipebr" | "squeezeh" | "squeezev" | "zoomin" | "fadefast" | "fadeslow" | "hlwind" | "hrwind" | "vuwind" | "vdwind" | "coverleft" | "coverright" | "coverup" | "coverdown" | "revealleft" | "revealright" | "revealup" | "revealdown">;
  /** Duration of the transition effect in seconds. */
  duration?: Connectable<number>;
};

export interface TransitionOutputs {
  output: VideoRef;
}

/**
 * Create a transition effect between two videos, including audio transition when available.
 * video, transition, effect, merge, audio
 */
export function transition(inputs: TransitionInputs, options?: NodeOptions): NodeWithOutputs<TransitionOutputs, "output"> {
  return createNode("nodetool.video.Transition", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Add Audio — nodetool.video.AddAudio
export type AddAudioInputs = {
  /** The input video to add audio to. */
  video: Connectable<VideoRef>;
  /** The audio file to add to the video. */
  audio: Connectable<AudioRef>;
  /** Volume adjustment for the added audio. 1.0 is original volume. */
  volume?: Connectable<number>;
  /** If True, mix new audio with existing. If False, replace existing audio. */
  mix?: Connectable<boolean>;
  /** How long the output is. 'video' matches the picture: a longer audio track is trimmed, a shorter one padded with silence. 'longest' keeps both streams whole, so a track that outruns the picture leaves the output playing over nothing. */
  output_length?: Connectable<"video" | "longest">;
};

export interface AddAudioOutputs {
  output: VideoRef;
}

/**
 * Add an audio track to a video, replacing or mixing with existing audio.
 * video, audio, soundtrack, merge
 */
export function addAudio(inputs: AddAudioInputs, options?: NodeOptions): NodeWithOutputs<AddAudioOutputs, "output"> {
  return createNode("nodetool.video.AddAudio", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Chroma Key — nodetool.video.ChromaKey
export type ChromaKeyInputs = {
  /** The input video to apply chroma key effect. */
  video: Connectable<VideoRef>;
  /** The color to key out (e.g., '#00FF00' for green). */
  key_color?: Connectable<unknown>;
  /** Similarity threshold for the key color. */
  similarity?: Connectable<number>;
  /** Blending of the keyed area edges. */
  blend?: Connectable<number>;
};

export interface ChromaKeyOutputs {
  output: VideoRef;
}

/**
 * Apply chroma key (green screen) effect to a video. The MP4 output has no alpha channel, so the keyed-out area renders black — composite it over a background with the Overlay node.
 * video, chroma key, green screen, compositing
 */
export function chromaKey(inputs: ChromaKeyInputs, options?: NodeOptions): NodeWithOutputs<ChromaKeyOutputs, "output"> {
  return createNode("nodetool.video.ChromaKey", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Extract Audio — nodetool.video.ExtractAudio
export type ExtractAudioInputs = {
  /** The input video to separate. */
  video: Connectable<VideoRef>;
};

export interface ExtractAudioOutputs {
  output: AudioRef;
}

/**
 * Separate and extract audio track from a video file.
 * video, audio, extract, separate, split
 */
export function extractAudio(inputs: ExtractAudioInputs, options?: NodeOptions): NodeWithOutputs<ExtractAudioOutputs, "output"> {
  return createNode("nodetool.video.ExtractAudio", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Extract Video Frame — nodetool.video.ExtractFrame
export type ExtractFrameInputs = {
  /** The input video to extract a frame from. */
  video: Connectable<VideoRef>;
  /** Time position in seconds to extract the frame from. */
  time?: Connectable<number>;
};

export interface ExtractFrameOutputs {
  output: ImageRef;
}

/**
 * Extract a single frame from a video at a specific time position.
 * video, frame, extract, screenshot, thumbnail, capture
 */
export function extractFrame(inputs: ExtractFrameInputs, options?: NodeOptions): NodeWithOutputs<ExtractFrameOutputs, "output"> {
  return createNode("nodetool.video.ExtractFrame", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Get Video Info — nodetool.video.GetVideoInfo
export type GetVideoInfoInputs = {
  /** The input video to analyze. */
  video: Connectable<VideoRef>;
};

export interface GetVideoInfoOutputs {
  duration: number;
  width: number;
  height: number;
  fps: number;
  frame_count: number;
  codec: string;
  has_audio: boolean;
}

/**
 * Get metadata about a video file including duration, resolution, frame rate, and codec.
 * video, info, metadata, duration, resolution, fps, codec, analysis
 */
export function getVideoInfo(inputs: GetVideoInfoInputs, options?: NodeOptions): NodeWithOutputs<GetVideoInfoOutputs> {
  return createNode("nodetool.video.GetVideoInfo", inputs, { id: options?.id, outputNames: ["duration", "width", "height", "fps", "frame_count", "codec", "has_audio"], outputTypes: {"duration":"float","width":"int","height":"int","fps":"float","frame_count":"int","codec":"str","has_audio":"bool"} });
}

// Video To Video — nodetool.video.VideoToVideo
export type VideoToVideoInputs = {
  /** The video-to-video model to use */
  model?: Connectable<ModelRef<"video_model">>;
  /** The input video to transform */
  video: Connectable<VideoRef>;
  /** Text prompt describing the desired transformation */
  prompt?: Connectable<string>;
  /** Text prompt describing what to avoid */
  negative_prompt?: Connectable<string>;
  /** How much to transform the input video */
  strength?: Connectable<number>;
  /** Consistency entities whose descriptors are injected into the prompt and whose reference images guide the edit */
  entities?: Connectable<Entity[]>;
};

export interface VideoToVideoOutputs {
  output: VideoRef;
}

/**
 * Restyle or edit an existing video with a text prompt using any supported video provider.
 * video, video-to-video, v2v, restyle, style-transfer, AI
 */
export function videoToVideo(inputs: VideoToVideoInputs, options?: NodeOptions): NodeWithOutputs<VideoToVideoOutputs, "output"> {
  return createNode("nodetool.video.VideoToVideo", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Lip Sync — nodetool.video.LipSync
export type LipSyncInputs = {
  /** The lip-sync model to use */
  model?: Connectable<ModelRef<"video_model">>;
  /** The input video containing the face to drive */
  video?: Connectable<VideoRef>;
  /** The audio track the mouth motion should follow */
  audio: Connectable<AudioRef>;
  /** Optional source picture instead of a video */
  image?: Connectable<ImageRef>;
};

export interface LipSyncOutputs {
  output: VideoRef;
}

/**
 * Drive a face in a video to match speech in an audio track using any supported lip-sync provider.
 * video, lip-sync, lipsync, talking-head, dubbing, AI
 */
export function lipSync(inputs: LipSyncInputs, options?: NodeOptions): NodeWithOutputs<LipSyncOutputs, "output"> {
  return createNode("nodetool.video.LipSync", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Keyframe — nodetool.video.Keyframe
export type KeyframeInputs = {
  /** The frame the video shows at this time. */
  image: Connectable<ImageRef>;
  /** Seconds from the start of the video. Times past the video's duration land on its last frame. */
  time?: Connectable<number>;
};

export interface KeyframeOutputs {
  output: any;
}

/**
 * Pin an image to a time in a generated video. Connect several Keyframes to a keyframe model such as FLUX 3 Keyframes To Video, which passes through each image at its time.
 * video, keyframe, frame, timing, interpolate, flux
 */
export function keyframe(inputs: KeyframeInputs, options?: NodeOptions): NodeWithOutputs<KeyframeOutputs, "output"> {
  return createNode("nodetool.video.Keyframe", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"keyframe"}, defaultOutput: "output" });
}

// Element — nodetool.video.Element
export type ElementInputs = {
  /** How the prompt refers to this element, as @name. Without a name, use @Element1, @Element2 in connection order. */
  name?: Connectable<string>;
  /** A front view of the element. */
  frontal_image?: Connectable<ImageRef>;
  /** Up to three more views from other angles. */
  reference_images?: Connectable<ImageRef[]>;
  /** A 3 to 30 second video of the element, used instead of the images. */
  video?: Connectable<VideoRef>;
  /** A library entity. Its reference images, name and voice fill whatever is left empty here. */
  entity?: Connectable<Entity>;
  /** A provider voice id bound to the element, for models that voice elements. */
  voice_id?: Connectable<string>;
};

export interface ElementOutputs {
  output: any;
}

/**
 * A character or object for a video model to keep consistent, such as Kling Elements. Give a frontal image with up to three extra views, or a video. Name it and write @name in the prompt to refer to it, or connect an Entity to use its reference images and voice.
 * video, element, character, object, reference, kling, consistency
 */
export function element(inputs: ElementInputs, options?: NodeOptions): NodeWithOutputs<ElementOutputs, "output"> {
  return createNode("nodetool.video.Element", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video_element"}, defaultOutput: "output" });
}

// Shot — nodetool.video.Shot
export type ShotInputs = {
  /** The shots that play before this one. */
  previous?: Connectable<unknown[]>;
  /** What happens in this shot. */
  prompt?: Connectable<string>;
  /** Seconds this shot lasts. */
  duration?: Connectable<number>;
};

export interface ShotOutputs {
  output: any[];
}

/**
 * One shot of a multi-shot video, for models such as Kling 3 that take a list of shot prompts. Chain Shots through Previous to set their order, then connect the last one to the model's shot input.
 * video, shot, multi-shot, sequence, prompt, kling
 */
export function shot(inputs: ShotInputs, options?: NodeOptions): NodeWithOutputs<ShotOutputs, "output"> {
  return createNode("nodetool.video.Shot", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"list[shot]"}, defaultOutput: "output" });
}
