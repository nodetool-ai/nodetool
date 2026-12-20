/**
 * Live audio analysis nodes (`Level`, `Spectrum`, `Onset`) that tap an audio
 * stream and output timestamped control values to the render plan via the
 * analysis thread and signal history (realtime design 3.3 F20, 5.4, 8 D7h, 10.4).
 */

import {
  BaseNode,
  prop,
  type LiveAnalysisDescriptor,
  type NodeClass
} from "@nodetool-ai/node-sdk";
import type { Chunk } from "@nodetool-ai/protocol";
import { tagAsHybrid } from "@nodetool-ai/nodes-utils";
import { CHUNK_PROP_DEFAULT } from "../lib/cv.js";

export class LiveLevelNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.live.Level";
  static readonly title = "Level";
  static readonly description =
    "Measures audio RMS or peak level from a live audio tap and outputs a timestamped control value for shaders.\n    audio, live, analysis, level, meter, rms, peak";
  static readonly metadataOutputTypes = { level: "float" };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["chunk"];
  static readonly isStreamingInput = true;
  static readonly liveDescriptor: LiveAnalysisDescriptor = {
    kind: "analysis",
    analysis: "level",
    input: "chunk",
    output: "level",
    windowSize: { property: "window_size", default: 128 },
    hopSize: { property: "hop_size", default: 128 },
    mode: { property: "mode", default: "rms" },
    smoothing: { property: "smoothing", default: 0 }
  };

  @prop({
    type: "chunk",
    default: CHUNK_PROP_DEFAULT,
    title: "Chunk",
    description: "Live audio signal to measure."
  })
  declare chunk: Chunk;

  @prop({
    type: "int",
    default: 128,
    title: "Window Size",
    description: "Analysis window length in audio frames (power of 2: 128 to 4096).",
    min: 128,
    max: 4096
  })
  declare window_size: number;

  @prop({
    type: "int",
    default: 128,
    title: "Hop Size",
    description: "Step between analysis windows in frames (multiple of 128).",
    min: 128,
    max: 4096
  })
  declare hop_size: number;

  @prop({
    type: "str",
    default: "rms",
    title: "Mode",
    description: "Level detector mode: rms or peak."
  })
  declare mode: "rms" | "peak";

  @prop({
    type: "float",
    default: 0,
    title: "Smoothing",
    description: "Exponential smoothing factor in [0, 0.9999].",
    min: 0,
    max: 0.9999
  })
  declare smoothing: number;

  async process(): Promise<{ level: number }> {
    return { level: 0 };
  }
}

export class LiveSpectrumNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.live.Spectrum";
  static readonly title = "Spectrum";
  static readonly description =
    "Computes FFT band energy from a live audio tap and outputs a timestamped control value for shaders.\n    audio, live, analysis, spectrum, fft, frequency";
  static readonly metadataOutputTypes = { energy: "float" };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["chunk"];
  static readonly isStreamingInput = true;
  static readonly liveDescriptor: LiveAnalysisDescriptor = {
    kind: "analysis",
    analysis: "spectrum",
    input: "chunk",
    output: "energy",
    windowSize: { property: "window_size", default: 1024 },
    hopSize: { property: "hop_size", default: 128 },
    bandLowHz: { property: "band_low_hz", default: 20 },
    bandHighHz: { property: "band_high_hz", default: 20000 },
    smoothing: { property: "smoothing", default: 0 }
  };

  @prop({
    type: "chunk",
    default: CHUNK_PROP_DEFAULT,
    title: "Chunk",
    description: "Live audio signal to analyze."
  })
  declare chunk: Chunk;

  @prop({
    type: "int",
    default: 1024,
    title: "Window Size",
    description: "FFT window size in frames (power of 2: 128 to 4096).",
    min: 128,
    max: 4096
  })
  declare window_size: number;

  @prop({
    type: "int",
    default: 128,
    title: "Hop Size",
    description: "FFT hop size in frames (multiple of 128).",
    min: 128,
    max: 4096
  })
  declare hop_size: number;

  @prop({
    type: "float",
    default: 20,
    title: "Band Low Hz",
    description: "Lower frequency bound of the measured spectrum band in Hz.",
    min: 0,
    max: 24000
  })
  declare band_low_hz: number;

  @prop({
    type: "float",
    default: 20000,
    title: "Band High Hz",
    description: "Upper frequency bound of the measured spectrum band in Hz.",
    min: 1,
    max: 24000
  })
  declare band_high_hz: number;

  @prop({
    type: "float",
    default: 0,
    title: "Smoothing",
    description: "Exponential smoothing factor in [0, 0.9999].",
    min: 0,
    max: 0.9999
  })
  declare smoothing: number;

  async process(): Promise<{ energy: number }> {
    return { energy: 0 };
  }
}

export class LiveOnsetNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.live.Onset";
  static readonly title = "Onset";
  static readonly description =
    "Detects spectral-flux transients from a live audio tap and outputs a timestamped trigger control value for shaders.\n    audio, live, analysis, onset, beat, transient";
  static readonly metadataOutputTypes = { onset: "float" };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["chunk"];
  static readonly isStreamingInput = true;
  static readonly liveDescriptor: LiveAnalysisDescriptor = {
    kind: "analysis",
    analysis: "onset",
    input: "chunk",
    output: "onset",
    windowSize: { property: "window_size", default: 1024 },
    hopSize: { property: "hop_size", default: 128 },
    threshold: { property: "threshold", default: 0.15 },
    smoothing: { property: "smoothing", default: 0 }
  };

  @prop({
    type: "chunk",
    default: CHUNK_PROP_DEFAULT,
    title: "Chunk",
    description: "Live audio signal to analyze."
  })
  declare chunk: Chunk;

  @prop({
    type: "int",
    default: 1024,
    title: "Window Size",
    description: "FFT window size in frames (power of 2: 128 to 4096).",
    min: 128,
    max: 4096
  })
  declare window_size: number;

  @prop({
    type: "int",
    default: 128,
    title: "Hop Size",
    description: "Analysis hop size in frames (multiple of 128).",
    min: 128,
    max: 4096
  })
  declare hop_size: number;

  @prop({
    type: "float",
    default: 0.15,
    title: "Threshold",
    description: "Spectral flux threshold required to emit an onset trigger.",
    min: 0,
    max: 100
  })
  declare threshold: number;

  @prop({
    type: "float",
    default: 0,
    title: "Smoothing",
    description: "Exponential smoothing factor in [0, 0.9999].",
    min: 0,
    max: 0.9999
  })
  declare smoothing: number;

  async process(): Promise<{ onset: number }> {
    return { onset: 0 };
  }
}

export const LIVE_AUDIO_ANALYSIS_NODES: readonly NodeClass[] = tagAsHybrid([
  LiveLevelNode,
  LiveSpectrumNode,
  LiveOnsetNode
]);
