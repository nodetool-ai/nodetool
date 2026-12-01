// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { AudioRef, VideoRef } from "../../types.js";

// Render Timeline — nodetool.timeline.RenderTimeline
export type RenderTimelineInputs = {
  /** The timeline sequence to render. */
  timeline?: unknown;
  /** Mix audio-track clips into the rendered video. */
  include_audio?: boolean;
  /** Output container. mp4 is H.264, webm is VP9, mov is ProRes, png_sequence is a zip of PNGs with a manifest.json (those three carry alpha), and wav writes uncompressed PCM audio. */
  format?: "mp4" | "webm" | "mov" | "png_sequence" | "wav";
  /** Composite over a transparent ground and keep the alpha channel. Needs a format that carries alpha: webm, mov, png_sequence. */
  alpha?: boolean;
  /** Override the container's default video encoder (mp4 only — webm pins VP9 and mov pins ProRes, the codecs that carry their alpha). Empty uses the default. */
  video_codec?: string;
  /** Average this many sub-frame instants into every frame, so fast motion smears instead of strobing. 1 is off. Each extra sample costs another full render pass. */
  motion_blur_samples?: number;
  /** How far the shutter opens, in degrees of one frame. 180 is the film convention (open for half the frame); 360 smears across the whole frame. Ignored unless motion blur samples is above 1. */
  shutter_angle?: number;
  /** Target video bitrate in bits per second. 0 leaves the rate to the encoder. */
  bitrate?: number;
  /** Render at this fraction of the sequence size. 0.5 is a quarter of the pixels and roughly a quarter of the time — a draft to look at before spending on the full render. 1 is full size. */
  preview_scale?: number;
  /** Output audio sample rate in Hz. wav accepts 44100, 48000, 88200, 96000, or 192000; mp4 and mov accept 44100, 48000, 88200, or 96000; webm accepts 48000 only; ignored for png_sequence. */
  audio_sample_rate?: number;
  /** PCM bit depth for WAV exports: 16, 24, or 32 (32-bit IEEE 754 float). Ignored for video and PNG sequence formats. */
  audio_bit_depth?: number;
};

export interface RenderTimelineOutputs {
  output: VideoRef;
  frames: any;
  audio: AudioRef;
}

/**
 * Render a timeline sequence to a video, composited exactly as the timeline editor previews it (tracks, transforms, transitions, effects, captions and text), with audio mixed in at each clip's offset. Writes MP4, WebM, MOV or a zipped PNG sequence, with an optional transparent background.
 * timeline, render, video, export, cut, alpha
 *
 * Use cases:
 * - Turn an edit assembled in the timeline editor into a shareable video
 * - Export a title or lower third over transparency to composite elsewhere
 * - Feed a rough cut into captioning, review, or upload nodes
 * - Automate exports of timelines built by other workflow nodes
 */
export function renderTimeline(inputs: RenderTimelineInputs): Promise<RenderTimelineOutputs> {
  return callNode<RenderTimelineOutputs>("nodetool.timeline.RenderTimeline", inputs);
}

// Timeline Transcript — nodetool.timeline.Transcript
export type TranscriptInputs = {
  /** The timeline sequence to read the transcript from. */
  timeline?: unknown;
};

export interface TranscriptOutputs {
  text: string;
  lines: string[];
}

/**
 * Extract the transcript of a timeline sequence as text.
 * timeline, transcript, text, script, voiceover
 *
 * Use cases:
 * - Summarize or rewrite an edit's narration with an LLM
 * - Generate titles, descriptions, or chapters from the spoken script
 * - Translate a voiceover script before re-recording with TTS
 */
export function transcript(inputs: TranscriptInputs): Promise<TranscriptOutputs> {
  return callNode<TranscriptOutputs>("nodetool.timeline.Transcript", inputs);
}

// Add Clips To Timeline — nodetool.timeline.AddClips
export type AddClipsInputs = {
  /** Timeline to append to. Leave empty to create a new timeline. */
  timeline?: unknown;
  /** Media to append: image, video, and audio references. */
  clips?: unknown[];
  /** Name for the timeline when a new one is created. */
  name?: string;
  /** Clip duration for still images, in milliseconds. */
  image_duration_ms?: number;
};

export interface AddClipsOutputs {
  output: any;
}

/**
 * Append media to a timeline sequence as clips (videos and images on the video track, audio on the audio track). Creates a new timeline when none is given.
 * timeline, clips, append, assemble, storyboard
 *
 * Use cases:
 * - Assemble generated shots into an editable rough cut
 * - Turn a storyboard's images into an animatic
 * - Add a generated voiceover or soundtrack under an edit
 */
export function addClips(inputs: AddClipsInputs): Promise<AddClipsOutputs> {
  return callNode<AddClipsOutputs>("nodetool.timeline.AddClips", inputs);
}

// Fill Timeline Text — nodetool.timeline.FillTimelineText
export type FillTimelineTextInputs = {
  /** The template cut to fill. */
  timeline?: unknown;
  /** Value per placeholder key, e.g. {name: "Aero 9"}. */
  values?: Record<string, unknown>;
  /** Name for the new timeline. Defaults to the template's name. */
  name?: string;
};

export interface FillTimelineTextOutputs {
  timeline: any;
  filled: string[];
  unresolved: string[];
}

/**
 * Fill a template cut's {{key}} placeholders — in text clips and in captions — from a value bag, and save the result as a new timeline. The template is never written. A key with no value stays in the frame and is reported.
 * timeline, template, text, fill, batch
 *
 * Use cases:
 * - Stamp a per-SKU name and price onto an approved cut
 * - Localize an overlay without re-editing the timeline
 * - Produce one variant per row of a feed
 */
export function fillTimelineText(inputs: FillTimelineTextInputs): Promise<FillTimelineTextOutputs> {
  return callNode<FillTimelineTextOutputs>("nodetool.timeline.FillTimelineText", inputs);
}

// Retarget Timeline — nodetool.timeline.RetargetTimeline
export type RetargetTimelineInputs = {
  /** The approved cut to retarget. */
  timeline?: unknown;
  /** Target ratio, e.g. 9:16, 1:1, 4:5. The short edge is 1080px. */
  aspect_ratio?: string;
  /** cover fills the new frame and crops; contain fits it and letterboxes. */
  fit?: "cover" | "contain";
  /** Name for the new timeline. Defaults to the source's name plus the ratio. */
  name?: string;
};

export interface RetargetTimelineOutputs {
  timeline: any;
  cropped: string[];
}

/**
 * Derive a new timeline from an approved cut on another aspect ratio, keeping every trim, placement and edit. Cover scales each shot to fill the new frame and reports the clips it crops; contain letterboxes instead. Text sizes follow the short edge. The source cut is never written.
 * timeline, aspect ratio, resize, reframe, variant
 *
 * Use cases:
 * - Turn a 16:9 film into 9:16 and 1:1 cuts
 * - Produce every placement's ratio from one approved edit
 * - See which shots lose their sides before rendering
 */
export function retargetTimeline(inputs: RetargetTimelineInputs): Promise<RetargetTimelineOutputs> {
  return callNode<RetargetTimelineOutputs>("nodetool.timeline.RetargetTimeline", inputs);
}
