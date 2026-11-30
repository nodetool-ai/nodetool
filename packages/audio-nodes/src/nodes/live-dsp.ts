/**
 * Live audio DSP nodes covering WP07 built-in kernels that do not map 1:1 to
 * an existing streaming audio node (realtime design 6.1, 10.1, RT-F8).
 */

import {
  BaseNode,
  prop,
  type AudioRef,
  type LiveDspDescriptor,
  type NodeClass
} from "@nodetool-ai/node-sdk";
import type { Chunk } from "@nodetool-ai/protocol";
import { tagAsHybrid } from "@nodetool-ai/nodes-utils";
import { DEFAULT_Q } from "../lib/biquad.js";
import { CHUNK_PROP_DEFAULT } from "../lib/cv.js";

const EMPTY_AUDIO_REF: AudioRef = {
  type: "audio",
  uri: "",
  asset_id: null,
  data: null,
  metadata: null
};

export class LiveNoiseNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.live.Noise";
  static readonly title = "Live Noise";
  static readonly description =
    "Deterministic white noise source mapped to the built-in noise DSP kernel.\n    audio, live, dsp, noise";
  static readonly metadataOutputTypes = { chunk: "chunk" };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = [];
  static readonly liveDescriptor: LiveDspDescriptor = {
    kind: "dsp",
    kernel: "noise",
    stateVersion: 1,
    inputs: [],
    output: "chunk",
    params: [
      { property: "amplitude", default: 0.25, smoothing: { kind: "ramp" } }
    ]
  };

  @prop({
    type: "float",
    default: 0.25,
    title: "Amplitude",
    description: "Output amplitude (linear).",
    min: 0,
    max: 1
  })
  declare amplitude: number;

  async process(): Promise<Record<string, unknown>> {
    return {};
  }
}

export class LiveMixNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.live.Mix";
  static readonly title = "Live Mix";
  static readonly description =
    "Two-input linear audio mixer mapped to the built-in mix DSP kernel.\n    audio, live, dsp, mix";
  static readonly metadataOutputTypes = { chunk: "chunk" };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["in1", "in2"];
  static readonly isStreamingInput = true;
  static readonly liveDescriptor: LiveDspDescriptor = {
    kind: "dsp",
    kernel: "mix",
    stateVersion: 1,
    inputs: ["in1", "in2"],
    output: "chunk",
    params: [
      { property: "level1", default: 0.5, smoothing: { kind: "ramp" } },
      { property: "level2", default: 0.5, smoothing: { kind: "ramp" } }
    ]
  };

  @prop({
    type: "chunk",
    default: CHUNK_PROP_DEFAULT,
    title: "In 1",
    description: "First audio signal."
  })
  declare in1: Chunk;

  @prop({
    type: "chunk",
    default: CHUNK_PROP_DEFAULT,
    title: "In 2",
    description: "Second audio signal."
  })
  declare in2: Chunk;

  @prop({
    type: "float",
    default: 0.5,
    title: "Level 1",
    description: "Linear gain for input 1.",
    min: 0,
    max: 2
  })
  declare level1: number;

  @prop({
    type: "float",
    default: 0.5,
    title: "Level 2",
    description: "Linear gain for input 2.",
    min: 0,
    max: 2
  })
  declare level2: number;

  async process(): Promise<Record<string, unknown>> {
    return {};
  }
}

abstract class LiveBiquadBaseNode extends BaseNode {
  static readonly metadataOutputTypes = { chunk: "chunk" };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["chunk"];
  static readonly isStreamingInput = true;

  @prop({
    type: "chunk",
    default: CHUNK_PROP_DEFAULT,
    title: "Chunk",
    description: "Audio signal to filter."
  })
  declare chunk: Chunk;

  @prop({
    type: "float",
    default: 1000,
    title: "Frequency",
    description: "Center frequency in Hz.",
    min: 20,
    max: 20000
  })
  declare frequency: number;

  @prop({
    type: "float",
    default: DEFAULT_Q,
    title: "Q",
    description: "Filter resonance (quality factor).",
    min: 0.05,
    max: 20
  })
  declare q: number;

  @prop({
    type: "float",
    default: 0,
    title: "Gain Db",
    description: "Optional gain in dB (unused for non-shelving filters).",
    min: -24,
    max: 24
  })
  declare gain_db: number;

  async process(): Promise<Record<string, unknown>> {
    return {};
  }
}

export class LiveBandPassNode extends LiveBiquadBaseNode {
  static readonly nodeType = "nodetool.audio.live.BandPass";
  static readonly title = "Live Band Pass";
  static readonly description =
    "Band-pass biquad filter mapped to the built-in biquad.bandpass DSP kernel.\n    audio, live, dsp, filter";
  static readonly liveDescriptor: LiveDspDescriptor = {
    kind: "dsp",
    kernel: "biquad.bandpass",
    stateVersion: 1,
    inputs: ["chunk"],
    output: "chunk",
    params: [
      {
        property: "frequency",
        default: 1000,
        smoothing: { kind: "onePole", timeConstant: 0.01 }
      },
      {
        property: "q",
        default: DEFAULT_Q,
        smoothing: { kind: "onePole", timeConstant: 0.01 }
      },
      { property: "gain_db", default: 0, smoothing: { kind: "none" } }
    ]
  };
}

export class LiveNotchNode extends LiveBiquadBaseNode {
  static readonly nodeType = "nodetool.audio.live.Notch";
  static readonly title = "Live Notch";
  static readonly description =
    "Notch biquad filter mapped to the built-in biquad.notch DSP kernel.\n    audio, live, dsp, filter";
  static readonly liveDescriptor: LiveDspDescriptor = {
    kind: "dsp",
    kernel: "biquad.notch",
    stateVersion: 1,
    inputs: ["chunk"],
    output: "chunk",
    params: [
      {
        property: "frequency",
        default: 1000,
        smoothing: { kind: "onePole", timeConstant: 0.01 }
      },
      {
        property: "q",
        default: DEFAULT_Q,
        smoothing: { kind: "onePole", timeConstant: 0.01 }
      },
      { property: "gain_db", default: 0, smoothing: { kind: "none" } }
    ]
  };
}

export class LiveAllPassNode extends LiveBiquadBaseNode {
  static readonly nodeType = "nodetool.audio.live.AllPass";
  static readonly title = "Live All Pass";
  static readonly description =
    "All-pass biquad filter mapped to the built-in biquad.allpass DSP kernel.\n    audio, live, dsp, filter";
  static readonly liveDescriptor: LiveDspDescriptor = {
    kind: "dsp",
    kernel: "biquad.allpass",
    stateVersion: 1,
    inputs: ["chunk"],
    output: "chunk",
    params: [
      {
        property: "frequency",
        default: 1000,
        smoothing: { kind: "onePole", timeConstant: 0.01 }
      },
      {
        property: "q",
        default: DEFAULT_Q,
        smoothing: { kind: "onePole", timeConstant: 0.01 }
      },
      { property: "gain_db", default: 0, smoothing: { kind: "none" } }
    ]
  };
}

export class LiveDelayNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.live.Delay";
  static readonly title = "Live Delay";
  static readonly description =
    "Fixed-buffer feedback delay mapped to the built-in delay DSP kernel.\n    audio, live, dsp, delay";
  static readonly metadataOutputTypes = { chunk: "chunk" };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["chunk"];
  static readonly isStreamingInput = true;
  static readonly liveDescriptor: LiveDspDescriptor = {
    kind: "dsp",
    kernel: "delay",
    stateVersion: 1,
    inputs: ["chunk"],
    output: "chunk",
    params: [
      { property: "feedback", default: 0.35, smoothing: { kind: "ramp" } },
      { property: "mix", default: 0.5, smoothing: { kind: "ramp" } }
    ],
    delayFrames: { property: "delay_frames", default: 4800 }
  };

  @prop({
    type: "chunk",
    default: CHUNK_PROP_DEFAULT,
    title: "Chunk",
    description: "Audio signal to delay."
  })
  declare chunk: Chunk;

  @prop({
    type: "int",
    default: 4800,
    title: "Delay Frames",
    description: "Structural delay length in audio frames.",
    min: 1,
    max: 480000
  })
  declare delay_frames: number;

  @prop({
    type: "float",
    default: 0.35,
    title: "Feedback",
    description: "Feedback amount (-0.999 to 0.999).",
    min: -0.999,
    max: 0.999
  })
  declare feedback: number;

  @prop({
    type: "float",
    default: 0.5,
    title: "Mix",
    description: "Wet/dry mix (0 dry to 1 wet).",
    min: 0,
    max: 1
  })
  declare mix: number;

  async process(): Promise<Record<string, unknown>> {
    return {};
  }
}

export class LiveSamplePlayerNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.live.SamplePlayer";
  static readonly title = "Live Sample Player";
  static readonly description =
    "Plays a prepared PCM buffer slot mapped to the built-in sample-player DSP kernel.\n    audio, live, dsp, sampler";
  static readonly metadataOutputTypes = { chunk: "chunk" };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["audio"];
  static readonly liveDescriptor: LiveDspDescriptor = {
    kind: "dsp",
    kernel: "sample-player",
    stateVersion: 1,
    inputs: [],
    output: "chunk",
    params: [{ property: "gain", default: 1, smoothing: { kind: "ramp" } }],
    bufferInput: "audio"
  };

  @prop({
    type: "audio",
    default: EMPTY_AUDIO_REF,
    title: "Audio",
    description: "Batch audio asset decoded into a live PCM buffer slot."
  })
  declare audio: AudioRef;

  @prop({
    type: "float",
    default: 1,
    title: "Gain",
    description: "Playback gain multiplier.",
    min: 0,
    max: 4
  })
  declare gain: number;

  async process(): Promise<Record<string, unknown>> {
    return {};
  }
}

export class LiveLevelMeterNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.live.LevelMeter";
  static readonly title = "Live Level Meter";
  static readonly description =
    "Pass-through audio level meter mapped to the built-in level-meter DSP kernel.\n    audio, live, dsp, meter";
  static readonly metadataOutputTypes = { chunk: "chunk" };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["chunk"];
  static readonly isStreamingInput = true;
  static readonly liveDescriptor: LiveDspDescriptor = {
    kind: "dsp",
    kernel: "level-meter",
    stateVersion: 1,
    inputs: ["chunk"],
    output: "chunk",
    params: []
  };

  @prop({
    type: "chunk",
    default: CHUNK_PROP_DEFAULT,
    title: "Chunk",
    description: "Audio signal to meter."
  })
  declare chunk: Chunk;

  async process(): Promise<Record<string, unknown>> {
    return {};
  }
}

export const LIVE_AUDIO_DSP_NODES: readonly NodeClass[] = tagAsHybrid([
  LiveNoiseNode,
  LiveMixNode,
  LiveBandPassNode,
  LiveNotchNode,
  LiveAllPassNode,
  LiveDelayNode,
  LiveSamplePlayerNode,
  LiveLevelMeterNode
]);
