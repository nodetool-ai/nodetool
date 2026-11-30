// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode, streamNode } from "../guest-core.js";
import type { ImageRef, AudioRef, VideoRef, FolderRef, Entity, ModelRef } from "../../types.js";

// Text To Video — nodetool.video.TextToVideo
export type TextToVideoInputs = {
  /** The video generation model to use */
  model?: ModelRef<"video_model">;
  /** Text prompt describing the desired video */
  prompt?: string;
  /** Text prompt describing what to avoid in the video */
  negative_prompt?: string;
  /** Consistency entities (characters, styles, locations) whose descriptors are injected into the prompt */
  entities?: Entity[];
  /** Aspect ratio for the video */
  aspect_ratio?: string;
  /** Video resolution */
  resolution?: string;
  /** Video duration in seconds */
  duration?: number;
  /** Timeout in seconds for API calls (0 = use provider default) */
  timeout_seconds?: number;
};

export interface TextToVideoOutputs {
  output: VideoRef;
}

/**
 * Generate videos from text prompts using any supported video provider. Automatically routes to the appropriate backend (Gemini Veo, HuggingFace).
 * video, generation, AI, text-to-video, t2v
 */
export function textToVideo(inputs: TextToVideoInputs): Promise<TextToVideoOutputs> {
  return callNode<TextToVideoOutputs>("nodetool.video.TextToVideo", inputs);
}

// Image To Video — nodetool.video.ImageToVideo
export type ImageToVideoInputs = {
  /** Input image(s) to animate. Only the first non-empty image is used as the start frame. Use Reference To Video for reference media. */
  image?: ImageRef[];
  /** Optional frame the clip ends on. The run fails on a model that takes no last frame. */
  end_image?: ImageRef;
  /** The video generation model to use */
  model?: ModelRef<"video_model">;
  /** Text prompt to guide the video animation. Veo animates an image without one; Kling refuses an empty one. Leaving it blank ties the graph to the models that treat it as optional. */
  prompt?: string;
  /** Text prompt describing what to avoid in the video */
  negative_prompt?: string;
  /** Consistency entities (characters, styles, locations) whose descriptors are injected into the prompt */
  entities?: Entity[];
  /** Aspect ratio for the video */
  aspect_ratio?: string;
  /** Video resolution */
  resolution?: string;
  /** Video duration in seconds */
  duration?: number;
  /** Timeout in seconds for API calls (0 = use provider default) */
  timeout_seconds?: number;
  /** Generation seed. Use -1 for a random seed. */
  seed?: number;
};

export interface ImageToVideoOutputs {
  output: VideoRef;
}

/**
 * Animate static images into video with AI-powered motion using any supported video provider.
 * video, image-to-video, i2v, animation, ai, generation, sora, veo
 */
export function imageToVideo(inputs: ImageToVideoInputs): Promise<ImageToVideoOutputs> {
  return callNode<ImageToVideoOutputs>("nodetool.video.ImageToVideo", inputs);
}

// Reference To Video — nodetool.video.ReferenceToVideo
export type ReferenceToVideoInputs = {
  /** Ordered identity, style, subject, or scene image references. */
  reference_images?: ImageRef[];
  /** Ordered motion, scene, edit, or soundtrack video references. */
  reference_videos?: VideoRef[];
  /** The reference-to-video model to use */
  model?: ModelRef<"video_model">;
  /** Describe the video using image 1, image 2, video 1, and video 2 numbering in list order. An image mentioned in the prompt joins the references after the wired ones and takes the next number. */
  prompt?: string;
  /** Use audio tracks carried by reference videos where supported. */
  use_reference_video_audio?: boolean;
  /** Text prompt describing what to avoid in the video */
  negative_prompt?: string;
  /** Consistency entities whose descriptors are injected into the prompt */
  entities?: Entity[];
  /** Aspect ratio for the video */
  aspect_ratio?: string;
  /** Video resolution */
  resolution?: string;
  /** Video duration in seconds */
  duration?: number;
  /** Timeout in seconds for API calls (0 = use provider default) */
  timeout_seconds?: number;
};

export interface ReferenceToVideoOutputs {
  output: VideoRef;
}

/**
 * Generate video using ordered image and video references for identity, style, scene, motion, or audio conditioning.
 * video, reference-to-video, r2v, generation, ai
 */
export function referenceToVideo(inputs: ReferenceToVideoInputs): Promise<ReferenceToVideoOutputs> {
  return callNode<ReferenceToVideoOutputs>("nodetool.video.ReferenceToVideo", inputs);
}

// Load Video File — nodetool.video.LoadVideoFile
export type LoadVideoFileInputs = {
  /** Path to the video file to read */
  path?: string;
};

export interface LoadVideoFileOutputs {
  output: VideoRef;
}

/**
 * Read a video file from disk.
 * video, input, load, file
 */
export function loadVideoFile(inputs: LoadVideoFileInputs): Promise<LoadVideoFileOutputs> {
  return callNode<LoadVideoFileOutputs>("nodetool.video.LoadVideoFile", inputs);
}

// Load Video Folder — nodetool.video.LoadVideoAssets
export type LoadVideoAssetsInputs = {
  /** The asset folder to load the video files from. */
  folder?: FolderRef;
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
export function loadVideoAssets(inputs: LoadVideoAssetsInputs): Promise<LoadVideoAssetsOutputs> {
  return callNode<LoadVideoAssetsOutputs>("nodetool.video.LoadVideoAssets", inputs);
}

loadVideoAssets.stream = function (inputs: LoadVideoAssetsInputs): AsyncIterable<Partial<LoadVideoAssetsOutputs>> {
  return streamNode<Partial<LoadVideoAssetsOutputs>>("nodetool.video.LoadVideoAssets", inputs);
};

// Save Video — nodetool.video.SaveVideo
export type SaveVideoInputs = {
  /** The video to save */
  video: VideoRef;
  /** Write the file into this workflow's workspace folder and number it (name_1, name_2, …) instead of overwriting. Turn this off to choose a folder yourself. */
  save_to_workspace?: boolean;
  /** Folder where the file will be saved */
  folder?: string;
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
  filename?: string;
  /** Overwrite the file if it already exists, otherwise file will be renamed */
  overwrite?: boolean;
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
export function saveVideo(inputs: SaveVideoInputs): Promise<SaveVideoOutputs> {
  return callNode<SaveVideoOutputs>("nodetool.video.SaveVideo", inputs);
}

// For Each Frame — nodetool.video.ForEachFrame
export type ForEachFrameInputs = {
  /** The input video to extract frames from. */
  video: VideoRef;
  /** The frame to start extracting from. */
  start?: number;
  /** The frame to stop extracting from. */
  end?: number;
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
export function forEachFrame(inputs: ForEachFrameInputs): Promise<ForEachFrameOutputs> {
  return callNode<ForEachFrameOutputs>("nodetool.video.ForEachFrame", inputs);
}

forEachFrame.stream = function (inputs: ForEachFrameInputs): AsyncIterable<Partial<ForEachFrameOutputs>> {
  return streamNode<Partial<ForEachFrameOutputs>>("nodetool.video.ForEachFrame", inputs);
};

// Fps — nodetool.video.Fps
export type FpsInputs = {
  /** The input video to analyze for FPS. */
  video: VideoRef;
};

export interface FpsOutputs {
  output: number;
}

/**
 * Get the frames per second (FPS) of a video file.
 * video, analysis, frames, fps
 */
export function fps(inputs: FpsInputs): Promise<FpsOutputs> {
  return callNode<FpsOutputs>("nodetool.video.Fps", inputs);
}

// Frame To Video — nodetool.video.FrameToVideo
export type FrameToVideoInputs = {
  /** Collect input frames */
  frame: ImageRef | ImageRef[];
  /** The FPS of the output video. */
  fps?: number | number[];
};

export interface FrameToVideoOutputs {
  output: VideoRef;
}

/**
 * Combine a sequence of frames into a single video file.
 * video, frames, combine, sequence
 */
export function frameToVideo(inputs: FrameToVideoInputs): Promise<FrameToVideoOutputs> {
  return callNode<FrameToVideoOutputs>("nodetool.video.FrameToVideo", inputs);
}

frameToVideo.stream = function (inputs: FrameToVideoInputs): AsyncIterable<{ slot: keyof FrameToVideoOutputs & string; value: unknown }> {
  return streamNode<{ slot: keyof FrameToVideoOutputs & string; value: unknown }>("nodetool.video.FrameToVideo", inputs);
};

// Concatenate Video — nodetool.video.Concat
export type ConcatInputs = {
};

export interface ConcatOutputs {
  output: VideoRef;
}

/**
 * Concatenate multiple video files into a single video, including audio when available. Add inputs dynamically with the “add video input” button, or wire a list of videos into a single input.
 * video, concat, merge, combine, audio, +
 */
export function concat(inputs?: ConcatInputs): Promise<ConcatOutputs> {
  return callNode<ConcatOutputs>("nodetool.video.Concat", inputs ?? {});
}

// Trim — nodetool.video.Trim
export type TrimInputs = {
  /** The input video to trim. */
  video: VideoRef;
  /** The start time in seconds for the trimmed video. */
  start_time?: number;
  /** The end time in seconds for the trimmed video. Use -1 for the end of the video. */
  end_time?: number;
  /** Re-encode for frame-exact cuts. Off (default) stream-copies and snaps to the nearest keyframe — fast, but the cut points may be off by up to one GOP. */
  accurate?: boolean;
};

export interface TrimOutputs {
  output: VideoRef;
}

/**
 * Trim a video to a specific start and end time.
 * video, trim, cut, segment
 */
export function trim(inputs: TrimInputs): Promise<TrimOutputs> {
  return callNode<TrimOutputs>("nodetool.video.Trim", inputs);
}

// Resize — nodetool.video.Resize
export type ResizeInputs = {
  /** The input video to resize. */
  video: VideoRef;
  /** The target width. Use -1 to maintain aspect ratio. */
  width?: number;
  /** The target height. Use -1 to maintain aspect ratio. */
  height?: number;
};

export interface ResizeOutputs {
  output: VideoRef;
}

/**
 * Resize a video to a specific width and height.
 * video, resize, scale, dimensions
 */
export function resize(inputs: ResizeInputs): Promise<ResizeOutputs> {
  return callNode<ResizeOutputs>("nodetool.video.Resize", inputs);
}

// Rotate — nodetool.video.Rotate
export type RotateInputs = {
  /** The input video to rotate. */
  video: VideoRef;
  /** The angle of rotation in degrees. */
  angle?: number;
};

export interface RotateOutputs {
  output: VideoRef;
}

/**
 * Rotate a video by a specified angle.
 * video, rotate, orientation, transform
 */
export function rotate(inputs: RotateInputs): Promise<RotateOutputs> {
  return callNode<RotateOutputs>("nodetool.video.Rotate", inputs);
}

// Set Speed — nodetool.video.SetSpeed
export type SetSpeedInputs = {
  /** The input video to adjust speed. */
  video: VideoRef;
  /** The speed adjustment factor. Values > 1 speed up, < 1 slow down. */
  speed_factor?: number;
};

export interface SetSpeedOutputs {
  output: VideoRef;
}

/**
 * Adjust the playback speed of a video.
 * video, speed, tempo, time
 */
export function setSpeed(inputs: SetSpeedInputs): Promise<SetSpeedOutputs> {
  return callNode<SetSpeedOutputs>("nodetool.video.SetSpeed", inputs);
}

// Ease Curve — nodetool.video.EaseCurve
export type EaseCurveInputs = {
  /** The input video to retime. */
  video: VideoRef;
  /** The speed curve. Choose custom to set cubic-bezier control points. */
  easing?: "linear" | "easeIn" | "easeOut" | "easeInOut" | "easeInQuint" | "easeOutQuint" | "easeInOutQuint" | "easeInExpo" | "easeOutExpo" | "easeInOutExpo" | "easeInCirc" | "easeOutCirc" | "easeInOutCirc" | "custom";
  /** Output length in seconds. 0 keeps the source length. */
  duration?: number;
  /** First cubic-bezier control point, x (0 to 1). */
  x1?: number;
  /** First cubic-bezier control point, y (0 to 1). */
  y1?: number;
  /** Second cubic-bezier control point, x (0 to 1). */
  x2?: number;
  /** Second cubic-bezier control point, y (0 to 1). */
  y2?: number;
};

export interface EaseCurveOutputs {
  output: VideoRef;
}

/**
 * Retime a video along an easing curve so playback speeds up or slows down smoothly. Ease in starts slow and ends fast, ease out the reverse. The whole source plays once, over the output duration.
 * video, speed, ramp, retime, ease, curve, slow motion, time remap
 */
export function easeCurve(inputs: EaseCurveInputs): Promise<EaseCurveOutputs> {
  return callNode<EaseCurveOutputs>("nodetool.video.EaseCurve", inputs);
}

// Overlay — nodetool.video.Overlay
export type OverlayInputs = {
  /** The main (background) video. */
  main_video: VideoRef;
  /** The video to overlay on top. */
  overlay_video: VideoRef;
  /** X-coordinate for overlay placement. */
  x?: number;
  /** Y-coordinate for overlay placement. */
  y?: number;
  /** Scale factor for the overlay video. */
  scale?: number;
  /** Volume of the overlay audio relative to the main audio. */
  overlay_audio_volume?: number;
};

export interface OverlayOutputs {
  output: VideoRef;
}

/**
 * Overlay one video on top of another, including audio overlay when available.
 * video, overlay, composite, picture-in-picture, audio
 */
export function overlay(inputs: OverlayInputs): Promise<OverlayOutputs> {
  return callNode<OverlayOutputs>("nodetool.video.Overlay", inputs);
}

// Color Balance — nodetool.video.ColorBalance
export type ColorBalanceInputs = {
  /** The input video to adjust color balance. */
  video: VideoRef;
  /** Red channel adjustment factor. */
  red_adjust?: number;
  /** Green channel adjustment factor. */
  green_adjust?: number;
  /** Blue channel adjustment factor. */
  blue_adjust?: number;
};

export interface ColorBalanceOutputs {
  output: VideoRef;
}

/**
 * Adjust the color balance of a video.
 * video, color, balance, adjustment
 */
export function colorBalance(inputs: ColorBalanceInputs): Promise<ColorBalanceOutputs> {
  return callNode<ColorBalanceOutputs>("nodetool.video.ColorBalance", inputs);
}

// Denoise — nodetool.video.Denoise
export type DenoiseInputs = {
  /** The input video to denoise. */
  video: VideoRef;
  /** Strength of the denoising effect. Higher values mean more denoising. */
  strength?: number;
};

export interface DenoiseOutputs {
  output: VideoRef;
}

/**
 * Apply noise reduction to a video.
 * video, denoise, clean, enhance
 */
export function denoise(inputs: DenoiseInputs): Promise<DenoiseOutputs> {
  return callNode<DenoiseOutputs>("nodetool.video.Denoise", inputs);
}

// Stabilize — nodetool.video.Stabilize
export type StabilizeInputs = {
  /** The input video to stabilize. */
  video: VideoRef;
  /** Smoothing strength. Higher values result in smoother but potentially more cropped video. */
  smoothing?: number;
  /** Whether to crop black borders that may appear after stabilization. */
  crop_black?: boolean;
};

export interface StabilizeOutputs {
  output: VideoRef;
}

/**
 * Apply video stabilization to reduce camera shake and jitter.
 * video, stabilize, smooth, shake-reduction
 */
export function stabilize(inputs: StabilizeInputs): Promise<StabilizeOutputs> {
  return callNode<StabilizeOutputs>("nodetool.video.Stabilize", inputs);
}

// Sharpness — nodetool.video.Sharpness
export type SharpnessInputs = {
  /** The input video to sharpen. */
  video: VideoRef;
  /** Amount of sharpening to apply to luma (brightness) channel. */
  luma_amount?: number;
  /** Amount of sharpening to apply to chroma (color) channels. */
  chroma_amount?: number;
};

export interface SharpnessOutputs {
  output: VideoRef;
}

/**
 * Adjust the sharpness of a video.
 * video, sharpen, enhance, detail
 */
export function sharpness(inputs: SharpnessInputs): Promise<SharpnessOutputs> {
  return callNode<SharpnessOutputs>("nodetool.video.Sharpness", inputs);
}

// Blur — nodetool.video.Blur
export type BlurInputs = {
  /** The input video to apply blur effect. */
  video: VideoRef;
  /** The strength of the blur effect. Higher values create a stronger blur. */
  strength?: number;
};

export interface BlurOutputs {
  output: VideoRef;
}

/**
 * Apply a blur effect to a video.
 * video, blur, smooth, soften
 */
export function blur(inputs: BlurInputs): Promise<BlurOutputs> {
  return callNode<BlurOutputs>("nodetool.video.Blur", inputs);
}

// Saturation — nodetool.video.Saturation
export type SaturationInputs = {
  /** The input video to adjust saturation. */
  video: VideoRef;
  /** Saturation level. 1.0 is original, <1 decreases saturation, >1 increases saturation. */
  saturation?: number;
};

export interface SaturationOutputs {
  output: VideoRef;
}

/**
 * Adjust the color saturation of a video.
 * video, saturation, color, enhance
 */
export function saturation(inputs: SaturationInputs): Promise<SaturationOutputs> {
  return callNode<SaturationOutputs>("nodetool.video.Saturation", inputs);
}

// Add Subtitles — nodetool.video.AddSubtitles
export type AddSubtitlesInputs = {
  /** The input video to add subtitles to. */
  video: VideoRef;
  /** Audio chunks to add as subtitles. */
  chunks?: unknown[];
  /** The font to use. */
  font?: unknown;
  /** Vertical alignment of subtitles. */
  align?: "top" | "center" | "bottom";
  /** The font size. */
  font_size?: number;
  /** The font color. */
  font_color?: unknown;
};

export interface AddSubtitlesOutputs {
  output: VideoRef;
}

/**
 * Add subtitles to a video.
 * video, subtitles, text, caption
 */
export function addSubtitles(inputs: AddSubtitlesInputs): Promise<AddSubtitlesOutputs> {
  return callNode<AddSubtitlesOutputs>("nodetool.video.AddSubtitles", inputs);
}

// Reverse — nodetool.video.Reverse
export type ReverseInputs = {
  /** The input video to reverse. */
  video: VideoRef;
};

export interface ReverseOutputs {
  output: VideoRef;
}

/**
 * Reverse the playback of a video.
 * video, reverse, backwards, effect
 */
export function reverse(inputs: ReverseInputs): Promise<ReverseOutputs> {
  return callNode<ReverseOutputs>("nodetool.video.Reverse", inputs);
}

// Transition — nodetool.video.Transition
export type TransitionInputs = {
  /** The first video in the transition. */
  video_a: VideoRef;
  /** The second video in the transition. */
  video_b: VideoRef;
  /** Type of transition effect */
  transition_type?: "fade" | "wipeleft" | "wiperight" | "wipeup" | "wipedown" | "slideleft" | "slideright" | "slideup" | "slidedown" | "circlecrop" | "rectcrop" | "distance" | "fadeblack" | "fadewhite" | "radial" | "smoothleft" | "smoothright" | "smoothup" | "smoothdown" | "circleopen" | "circleclose" | "vertopen" | "vertclose" | "horzopen" | "horzclose" | "dissolve" | "pixelize" | "diagtl" | "diagtr" | "diagbl" | "diagbr" | "hlslice" | "hrslice" | "vuslice" | "vdslice" | "hblur" | "fadegrays" | "wipetl" | "wipetr" | "wipebl" | "wipebr" | "squeezeh" | "squeezev" | "zoomin" | "fadefast" | "fadeslow" | "hlwind" | "hrwind" | "vuwind" | "vdwind" | "coverleft" | "coverright" | "coverup" | "coverdown" | "revealleft" | "revealright" | "revealup" | "revealdown";
  /** Duration of the transition effect in seconds. */
  duration?: number;
};

export interface TransitionOutputs {
  output: VideoRef;
}

/**
 * Create a transition effect between two videos, including audio transition when available.
 * video, transition, effect, merge, audio
 */
export function transition(inputs: TransitionInputs): Promise<TransitionOutputs> {
  return callNode<TransitionOutputs>("nodetool.video.Transition", inputs);
}

// Add Audio — nodetool.video.AddAudio
export type AddAudioInputs = {
  /** The input video to add audio to. */
  video: VideoRef;
  /** The audio file to add to the video. */
  audio: AudioRef;
  /** Volume adjustment for the added audio. 1.0 is original volume. */
  volume?: number;
  /** If True, mix new audio with existing. If False, replace existing audio. */
  mix?: boolean;
  /** How long the output is. 'video' matches the picture: a longer audio track is trimmed, a shorter one padded with silence. 'longest' keeps both streams whole, so a track that outruns the picture leaves the output playing over nothing. */
  output_length?: "video" | "longest";
};

export interface AddAudioOutputs {
  output: VideoRef;
}

/**
 * Add an audio track to a video, replacing or mixing with existing audio.
 * video, audio, soundtrack, merge
 */
export function addAudio(inputs: AddAudioInputs): Promise<AddAudioOutputs> {
  return callNode<AddAudioOutputs>("nodetool.video.AddAudio", inputs);
}

// Chroma Key — nodetool.video.ChromaKey
export type ChromaKeyInputs = {
  /** The input video to apply chroma key effect. */
  video: VideoRef;
  /** The color to key out (e.g., '#00FF00' for green). */
  key_color?: unknown;
  /** Similarity threshold for the key color. */
  similarity?: number;
  /** Blending of the keyed area edges. */
  blend?: number;
};

export interface ChromaKeyOutputs {
  output: VideoRef;
}

/**
 * Apply chroma key (green screen) effect to a video. The MP4 output has no alpha channel, so the keyed-out area renders black — composite it over a background with the Overlay node.
 * video, chroma key, green screen, compositing
 */
export function chromaKey(inputs: ChromaKeyInputs): Promise<ChromaKeyOutputs> {
  return callNode<ChromaKeyOutputs>("nodetool.video.ChromaKey", inputs);
}

// Extract Audio — nodetool.video.ExtractAudio
export type ExtractAudioInputs = {
  /** The input video to separate. */
  video: VideoRef;
};

export interface ExtractAudioOutputs {
  output: AudioRef;
}

/**
 * Separate and extract audio track from a video file.
 * video, audio, extract, separate, split
 */
export function extractAudio(inputs: ExtractAudioInputs): Promise<ExtractAudioOutputs> {
  return callNode<ExtractAudioOutputs>("nodetool.video.ExtractAudio", inputs);
}

// Extract Video Frame — nodetool.video.ExtractFrame
export type ExtractFrameInputs = {
  /** The input video to extract a frame from. */
  video: VideoRef;
  /** Time position in seconds to extract the frame from. */
  time?: number;
};

export interface ExtractFrameOutputs {
  output: ImageRef;
}

/**
 * Extract a single frame from a video at a specific time position.
 * video, frame, extract, screenshot, thumbnail, capture
 */
export function extractFrame(inputs: ExtractFrameInputs): Promise<ExtractFrameOutputs> {
  return callNode<ExtractFrameOutputs>("nodetool.video.ExtractFrame", inputs);
}

// Get Video Info — nodetool.video.GetVideoInfo
export type GetVideoInfoInputs = {
  /** The input video to analyze. */
  video: VideoRef;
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
export function getVideoInfo(inputs: GetVideoInfoInputs): Promise<GetVideoInfoOutputs> {
  return callNode<GetVideoInfoOutputs>("nodetool.video.GetVideoInfo", inputs);
}

// Video To Video — nodetool.video.VideoToVideo
export type VideoToVideoInputs = {
  /** The video-to-video model to use */
  model?: ModelRef<"video_model">;
  /** The input video to transform */
  video: VideoRef;
  /** Text prompt describing the desired transformation */
  prompt?: string;
  /** Text prompt describing what to avoid */
  negative_prompt?: string;
  /** How much to transform the input video */
  strength?: number;
  /** Consistency entities whose descriptors are injected into the prompt and whose reference images guide the edit */
  entities?: Entity[];
};

export interface VideoToVideoOutputs {
  output: VideoRef;
}

/**
 * Restyle or edit an existing video with a text prompt using any supported video provider.
 * video, video-to-video, v2v, restyle, style-transfer, AI
 */
export function videoToVideo(inputs: VideoToVideoInputs): Promise<VideoToVideoOutputs> {
  return callNode<VideoToVideoOutputs>("nodetool.video.VideoToVideo", inputs);
}

// Lip Sync — nodetool.video.LipSync
export type LipSyncInputs = {
  /** The lip-sync model to use */
  model?: ModelRef<"video_model">;
  /** The input video containing the face to drive */
  video?: VideoRef;
  /** The audio track the mouth motion should follow */
  audio: AudioRef;
  /** Optional source picture instead of a video */
  image?: ImageRef;
};

export interface LipSyncOutputs {
  output: VideoRef;
}

/**
 * Drive a face in a video to match speech in an audio track using any supported lip-sync provider.
 * video, lip-sync, lipsync, talking-head, dubbing, AI
 */
export function lipSync(inputs: LipSyncInputs): Promise<LipSyncOutputs> {
  return callNode<LipSyncOutputs>("nodetool.video.LipSync", inputs);
}

// Keyframe — nodetool.video.Keyframe
export type KeyframeInputs = {
  /** The frame the video shows at this time. */
  image: ImageRef;
  /** Seconds from the start of the video. Times past the video's duration land on its last frame. */
  time?: number;
};

export interface KeyframeOutputs {
  output: any;
}

/**
 * Pin an image to a time in a generated video. Connect several Keyframes to a keyframe model such as FLUX 3 Keyframes To Video, which passes through each image at its time.
 * video, keyframe, frame, timing, interpolate, flux
 */
export function keyframe(inputs: KeyframeInputs): Promise<KeyframeOutputs> {
  return callNode<KeyframeOutputs>("nodetool.video.Keyframe", inputs);
}

// Element — nodetool.video.Element
export type ElementInputs = {
  /** How the prompt refers to this element, as @name. Without a name, use @Element1, @Element2 in connection order. */
  name?: string;
  /** A front view of the element. */
  frontal_image?: ImageRef;
  /** Up to three more views from other angles. */
  reference_images?: ImageRef[];
  /** A 3 to 30 second video of the element, used instead of the images. */
  video?: VideoRef;
  /** A library entity. Its reference images, name and voice fill whatever is left empty here. */
  entity?: Entity;
  /** A provider voice id bound to the element, for models that voice elements. */
  voice_id?: string;
};

export interface ElementOutputs {
  output: any;
}

/**
 * A character or object for a video model to keep consistent, such as Kling Elements. Give a frontal image with up to three extra views, or a video. Name it and write @name in the prompt to refer to it, or connect an Entity to use its reference images and voice.
 * video, element, character, object, reference, kling, consistency
 */
export function element(inputs: ElementInputs): Promise<ElementOutputs> {
  return callNode<ElementOutputs>("nodetool.video.Element", inputs);
}

// Shot — nodetool.video.Shot
export type ShotInputs = {
  /** The shots that play before this one. */
  previous?: unknown[];
  /** What happens in this shot. */
  prompt?: string;
  /** Seconds this shot lasts. */
  duration?: number;
};

export interface ShotOutputs {
  output: any[];
}

/**
 * One shot of a multi-shot video, for models such as Kling 3 that take a list of shot prompts. Chain Shots through Previous to set their order, then connect the last one to the model's shot input.
 * video, shot, multi-shot, sequence, prompt, kling
 */
export function shot(inputs: ShotInputs): Promise<ShotOutputs> {
  return callNode<ShotOutputs>("nodetool.video.Shot", inputs);
}
