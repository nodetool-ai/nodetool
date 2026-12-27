import { BitcrushProperties, CompressProperties, DistortionProperties, LimiterProperties, ReverbProperties, NoiseGateProperties, PhaserProperties } from "../lib/effect-properties.js";
import { BitcrushEffect, CompressEffect, DistortionEffect, LimiterEffect, ReverbEffect, NoiseGateEffect, PhaserEffect } from "../lib/effect-descriptors.js";
import { applyToClip } from "../lib/signal-effect.js";
import type { AudioRef } from "@nodetool-ai/protocol";
import { BaseNode, prop } from "@nodetool-ai/node-sdk";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import { loadNodeFsPromises, tagAsServer } from "@nodetool-ai/nodes-utils";
import { IS_NODE, importNodeBuiltin } from "@nodetool-ai/config";
import {
  requireAudioBytes,
  audioRefFromWav,
  decodeAudioToWav,
  encodeWav
} from "../lib/audio-wav.js";

// ── Bitcrush ──────────────────────────────────────────────────────


export class BitcrushNode extends BitcrushProperties {
  static readonly nodeType = "lib.audio.Bitcrush";
  static readonly title = "Bitcrush";
  static readonly description =
    "Applies a bitcrushing effect to an audio file, reducing bit depth and/or sample rate.\n    audio, effect, distortion\n\n    Use cases:\n    - Create lo-fi or retro-style audio effects\n    - Simulate vintage digital audio equipment\n    - Add digital distortion and artifacts to sounds";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["audio"];

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Audio",
    description: "The audio file to process."
  })
  declare audio: Record<string, unknown>;



  async process(context?: ProcessingContext): Promise<{ output: AudioRef }> {
    return { output: await applyToClip(BitcrushEffect, this, this.audio, context) };
  }
}

// ── Compress ──────────────────────────────────────────────────────


export class CompressNode extends CompressProperties {
  static readonly nodeType = "lib.audio.Compress";
  static readonly title = "Compress";
  static readonly description =
    "Applies dynamic range compression to an audio file.\n    audio, effect, dynamics\n\n    Use cases:\n    - Even out volume levels in a recording\n    - Increase perceived loudness of audio\n    - Control peaks in audio signals";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["audio"];

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Audio",
    description: "The audio file to process."
  })
  declare audio: Record<string, unknown>;






  async process(context?: ProcessingContext): Promise<{ output: AudioRef }> {
    return { output: await applyToClip(CompressEffect, this, this.audio, context) };
  }
}

// ── Distortion ────────────────────────────────────────────────────


export class DistortionNode extends DistortionProperties {
  static readonly nodeType = "lib.audio.Distortion";
  static readonly title = "Distortion";
  static readonly description =
    "Applies a distortion effect to an audio file.\n    audio, effect, distortion\n\n    Use cases:\n    - Add grit and character to instruments\n    - Create aggressive sound effects\n    - Simulate overdriven amplifiers";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["audio"];

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Audio",
    description: "The audio file to process."
  })
  declare audio: Record<string, unknown>;


  async process(context?: ProcessingContext): Promise<{ output: AudioRef }> {
    return { output: await applyToClip(DistortionEffect, this, this.audio, context) };
  }
}

// ── Limiter ───────────────────────────────────────────────────────


export class LimiterNode extends LimiterProperties {
  static readonly nodeType = "lib.audio.Limiter";
  static readonly title = "Limiter";
  static readonly description =
    "Applies a limiter effect to an audio file.\n    audio, effect, dynamics\n\n    Use cases:\n    - Prevent audio clipping\n    - Increase perceived loudness without distortion\n    - Control dynamic range of audio";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["audio"];

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Audio",
    description: "The audio file to process."
  })
  declare audio: Record<string, unknown>;




  async process(context?: ProcessingContext): Promise<{ output: AudioRef }> {
    return { output: await applyToClip(LimiterEffect, this, this.audio, context) };
  }
}

// ── Reverb (Schroeder) ───────────────────────────────────────────


export class ReverbNode extends ReverbProperties {
  static readonly nodeType = "lib.audio.Reverb";
  static readonly title = "Reverb";
  static readonly description =
    "Applies a reverb effect to an audio file.\n    audio, effect, reverb\n\n    Use cases:\n    - Add spatial depth to dry recordings\n    - Simulate different room acoustics\n    - Create atmospheric sound effects";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["audio"];

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Audio",
    description: "The audio file to process."
  })
  declare audio: Record<string, unknown>;





  async process(context?: ProcessingContext): Promise<{ output: AudioRef }> {
    return { output: await applyToClip(ReverbEffect, this, this.audio, context) };
  }
}

// ── PitchShift / TimeStretch (rubberband WASM) ───────────────────

const RUBBERBAND_CHUNK_SIZE = 8192;
const RUBBERBAND_OPTION_PROCESS_REALTIME = 0x00000001;
const RUBBERBAND_OPTION_PITCH_HIGH_QUALITY = 0x02000000;
const RUBBERBAND_OPTION_ENGINE_FINER = 0x20000000;

interface RubberbandWasmApi {
  malloc(size: number): number;
  free(ptr: number): void;
  memWrite(destPtr: number, data: Uint8Array | Float32Array): void;
  memWritePtr(destPtr: number, srcPtr: number): void;
  memReadF32(srcPtr: number, length: number): Float32Array;
  rubberband_new(
    sampleRate: number,
    channels: number,
    options: number,
    initialTimeRatio: number,
    initialPitchScale: number
  ): number;
  rubberband_delete(state: number): void;
  rubberband_set_time_ratio(state: number, ratio: number): void;
  rubberband_set_pitch_scale(state: number, scale: number): void;
  rubberband_process(
    state: number,
    input: number,
    samples: number,
    final: number
  ): void;
  rubberband_available(state: number): number;
  rubberband_retrieve(state: number, output: number, samples: number): number;
  rubberband_get_latency(state: number): number;
}

interface RubberbandWasmModule {
  RubberBandInterface: {
    initialize(module: WebAssembly.Module): Promise<RubberbandWasmApi>;
  };
}

let rubberbandApiPromise: Promise<RubberbandWasmApi> | null = null;

/**
 * Lazily initialize rubberband-wasm on Node, resolving it through our direct
 * dependency `@k13engineering/rubberband` so it works even without hoisted
 * `node_modules` and stays completely out of browser bundles.
 *
 * We drive `RubberBandInterface` directly instead of calling
 * `@k13engineering/rubberband`'s `createRubberbandWrapper`, because that
 * wrapper allocates a stretcher and per-channel WASM buffers without ever
 * calling `rubberband_delete` or `free`.
 */
async function loadRubberbandApi(): Promise<RubberbandWasmApi> {
  if (!IS_NODE) {
    throw new Error(
      "PitchShift/TimeStretch require Node (rubberband is not available in the browser)"
    );
  }
  if (!rubberbandApiPromise) {
    rubberbandApiPromise = (async (): Promise<RubberbandWasmApi> => {
      const nodeModule = await importNodeBuiltin<typeof import("node:module")>(
        "node:module"
      );
      if (!nodeModule) {
        throw new Error(
          "PitchShift/TimeStretch require Node (rubberband is not available in the browser)"
        );
      }
      const nodeFs = await loadNodeFsPromises();
      const outerReq = nodeModule.createRequire(import.meta.url);
      let innerReq = outerReq;
      try {
        const wrapperPkg = outerReq.resolve(
          "@k13engineering/rubberband/package.json"
        );
        innerReq = nodeModule.createRequire(wrapperPkg);
      } catch {
        // Fall back to resolving directly when rubberband-wasm is hoisted.
      }
      const rbModule = innerReq("rubberband-wasm") as RubberbandWasmModule;
      const wasmPath = innerReq.resolve("rubberband-wasm/dist/rubberband.wasm");
      const wasmBytes = await nodeFs.readFile(wasmPath);
      const wasmModule = await WebAssembly.compile(wasmBytes);
      return await rbModule.RubberBandInterface.initialize(wasmModule);
    })().catch((err: unknown) => {
      rubberbandApiPromise = null;
      throw err;
    });
  }
  return rubberbandApiPromise;
}

interface RubberbandProcessOptions {
  samples: Float32Array;
  sampleRate: number;
  numChannels: number;
  optionBitmask: number;
  pitchScale?: number;
  timeRatio?: number;
  expectedFrames: number;
}

/**
 * Run Rubber Band on interleaved Float32 samples and guarantee every WASM
 * allocation (stretcher state + channel pointer array + per-channel buffers)
 * is released in `finally`.
 */
async function processWithRubberband(
  opts: RubberbandProcessOptions
): Promise<Float32Array> {
  const {
    samples,
    sampleRate,
    numChannels,
    optionBitmask,
    pitchScale,
    timeRatio,
    expectedFrames
  } = opts;
  const frameSamples = Math.floor(samples.length / numChannels);
  if (frameSamples === 0) {
    return new Float32Array(0);
  }

  const api = await loadRubberbandApi();

  // Deinterleave into per-channel planes
  const planes: Float32Array[] = [];
  for (let ch = 0; ch < numChannels; ch += 1) {
    const plane = new Float32Array(frameSamples);
    for (let i = 0; i < frameSamples; i += 1) {
      plane[i] = samples[i * numChannels + ch];
    }
    planes.push(plane);
  }

  let channelArrayPtr = 0;
  const channelDataPtrs: number[] = [];
  let rb = 0;
  const outputParts: Float32Array[][] = [];
  let latency = 0;

  try {
    channelArrayPtr = api.malloc(numChannels * 4);
    if (channelArrayPtr === 0) {
      throw new Error("Failed to allocate rubberband channel pointer array");
    }
    for (let ch = 0; ch < numChannels; ch += 1) {
      const bufferPtr = api.malloc(RUBBERBAND_CHUNK_SIZE * 4);
      if (bufferPtr === 0) {
        throw new Error("Failed to allocate rubberband channel buffer");
      }
      channelDataPtrs.push(bufferPtr);
      api.memWritePtr(channelArrayPtr + ch * 4, bufferPtr);
    }

    rb = api.rubberband_new(sampleRate, numChannels, optionBitmask, 1, 1);
    if (rb === 0) {
      throw new Error("Failed to create rubberband instance");
    }

    if (pitchScale !== undefined) {
      api.rubberband_set_pitch_scale(rb, pitchScale);
    }
    if (timeRatio !== undefined) {
      api.rubberband_set_time_ratio(rb, timeRatio);
    }

    const collectAvailable = (): void => {
      let avail = api.rubberband_available(rb);
      while (avail > 0) {
        const count = Math.min(avail, RUBBERBAND_CHUNK_SIZE);
        const received = api.rubberband_retrieve(rb, channelArrayPtr, count);
        if (received <= 0) break;
        const part: Float32Array[] = [];
        for (let ch = 0; ch < numChannels; ch += 1) {
          // memReadF32 returns a view into WASM linear memory; copy out before
          // the next call or free invalidates the buffer.
          part.push(new Float32Array(api.memReadF32(channelDataPtrs[ch], received)));
        }
        outputParts.push(part);
        avail = api.rubberband_available(rb);
      }
    };

    for (let offset = 0; offset < frameSamples; offset += RUBBERBAND_CHUNK_SIZE) {
      const end = Math.min(offset + RUBBERBAND_CHUNK_SIZE, frameSamples);
      const count = end - offset;
      for (let ch = 0; ch < numChannels; ch += 1) {
        api.memWrite(channelDataPtrs[ch], planes[ch].subarray(offset, end));
      }
      api.rubberband_process(rb, channelArrayPtr, count, 0);
      collectAvailable();
    }
    api.rubberband_process(rb, channelArrayPtr, 0, 1);
    collectAvailable();

    latency = api.rubberband_get_latency(rb);
  } finally {
    if (rb !== 0) {
      api.rubberband_delete(rb);
    }
    for (const ptr of channelDataPtrs) {
      api.free(ptr);
    }
    if (channelArrayPtr !== 0) {
      api.free(channelArrayPtr);
    }
  }

  // Concatenate output per channel
  const totalOutFrames = outputParts.reduce((s, p) => s + p[0].length, 0);
  const outPlanes: Float32Array[] = [];
  for (let ch = 0; ch < numChannels; ch += 1) {
    const plane = new Float32Array(totalOutFrames);
    let pos = 0;
    for (const part of outputParts) {
      plane.set(part[ch], pos);
      pos += part[ch].length;
    }
    outPlanes.push(plane);
  }

  // Trim processing latency
  const trimStart = Math.min(latency, totalOutFrames);
  const trimEnd = Math.min(trimStart + expectedFrames, totalOutFrames);
  const outFrames = trimEnd - trimStart;

  // Re-interleave trimmed output
  const outSamples = new Float32Array(outFrames * numChannels);
  for (let i = 0; i < outFrames; i += 1) {
    for (let ch = 0; ch < numChannels; ch += 1) {
      outSamples[i * numChannels + ch] = outPlanes[ch][trimStart + i];
    }
  }
  return outSamples;
}

export class PitchShiftNode extends BaseNode {
  static readonly nodeType = "lib.audio.PitchShift";
  static readonly title = "Pitch Shift";
  static readonly description =
    "Shifts the pitch of an audio file without changing its duration.\n    audio, effect, pitch\n\n    Use cases:\n    - Transpose audio to a different key\n    - Create harmonies or vocal effects\n    - Adjust instrument tuning";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["audio"];

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Audio",
    description: "The audio file to process."
  })
  declare audio: Record<string, unknown>;

  @prop({
    type: "float",
    default: 0,
    title: "Semitones",
    description:
      "Number of semitones to shift the pitch. Positive values shift up, negative values shift down.",
    min: -12,
    max: 12
  })
  declare semitones: number;

  async process(context?: ProcessingContext): Promise<Record<string, unknown>> {
    const audio = this.audio;
    const semitones = this.semitones;

    if (semitones === 0) {
      return { output: audio };
    }
    const bytes = await requireAudioBytes(audio, context);
    const wav = await decodeAudioToWav(bytes);
    const { samples, sampleRate, numChannels } = wav;
    const frameSamples = Math.floor(samples.length / numChannels);

    const outSamples = await processWithRubberband({
      samples,
      sampleRate,
      numChannels,
      optionBitmask:
        RUBBERBAND_OPTION_PROCESS_REALTIME |
        RUBBERBAND_OPTION_ENGINE_FINER |
        RUBBERBAND_OPTION_PITCH_HIGH_QUALITY,
      pitchScale: Math.pow(2, semitones / 12),
      expectedFrames: frameSamples
    });

    return {
      output: audioRefFromWav(encodeWav(outSamples, sampleRate, numChannels))
    };
  }
}

// ── TimeStretch (rubberband WASM) ────────────────────────────────

export class TimeStretchNode extends BaseNode {
  static readonly nodeType = "lib.audio.TimeStretch";
  static readonly title = "Time Stretch";
  static readonly description =
    "Changes the speed of an audio file without altering its pitch.\n    audio, transform, time\n\n    Use cases:\n    - Adjust audio duration to fit video length\n    - Create slow-motion or fast-motion audio effects\n    - Synchronize audio tracks of different lengths";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["audio"];

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Audio",
    description: "The audio file to process."
  })
  declare audio: Record<string, unknown>;

  @prop({
    type: "float",
    default: 1,
    title: "Rate",
    description: "Time stretch factor. Values > 1 speed up, < 1 slow down.",
    min: 0.5,
    max: 2
  })
  declare rate: number;

  async process(context?: ProcessingContext): Promise<Record<string, unknown>> {
    const audio = this.audio;
    const rate = this.rate;

    if (rate === 1.0) {
      return { output: audio };
    }
    const bytes = await requireAudioBytes(audio, context);
    const wav = await decodeAudioToWav(bytes);
    const { samples, sampleRate, numChannels } = wav;
    const frameSamples = Math.floor(samples.length / numChannels);

    // Rubber Band timeRatio = output_duration / input_duration
    // rate > 1 means faster (shorter output), so timeRatio = 1 / rate
    const outSamples = await processWithRubberband({
      samples,
      sampleRate,
      numChannels,
      optionBitmask:
        RUBBERBAND_OPTION_PROCESS_REALTIME | RUBBERBAND_OPTION_ENGINE_FINER,
      timeRatio: 1 / rate,
      expectedFrames: Math.round(frameSamples / rate)
    });

    return {
      output: audioRefFromWav(encodeWav(outSamples, sampleRate, numChannels))
    };
  }
}

// ── NoiseGate ─────────────────────────────────────────────────────


export class NoiseGateNode extends NoiseGateProperties {
  static readonly nodeType = "lib.audio.NoiseGate";
  static readonly title = "Noise Gate";
  static readonly description =
    "Applies a noise gate effect to an audio file.\n    audio, effect, dynamics\n\n    Use cases:\n    - Reduce background noise in recordings\n    - Clean up audio tracks with unwanted low-level sounds\n    - Create rhythmic effects by gating sustained sounds";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["audio"];

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Audio",
    description: "The audio file to process."
  })
  declare audio: Record<string, unknown>;




  async process(context?: ProcessingContext): Promise<{ output: AudioRef }> {
    return { output: await applyToClip(NoiseGateEffect, this, this.audio, context) };
  }
}

// ── Phaser ────────────────────────────────────────────────────────


export class PhaserNode extends PhaserProperties {
  static readonly nodeType = "lib.audio.Phaser";
  static readonly title = "Phaser";
  static readonly description =
    "Applies a phaser effect to an audio file.\n    audio, effect, modulation\n\n    Use cases:\n    - Create sweeping, swooshing sounds\n    - Add movement to static sounds\n    - Produce psychedelic or space-like effects";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["audio"];

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Audio",
    description: "The audio file to process."
  })
  declare audio: Record<string, unknown>;






  async process(context?: ProcessingContext): Promise<{ output: AudioRef }> {
    return { output: await applyToClip(PhaserEffect, this, this.audio, context) };
  }
}

// ── Export ────────────────────────────────────────────────────────

/**
 * All pedalboard effects run on the server. They decode the input audio to PCM
 * (WAV directly, or compressed formats via libav on Node); the
 * rubberband-backed nodes additionally use a native/WASM addon that only loads
 * on Node.
 */
export const LIB_AUDIO_EFFECTS_NODES = tagAsServer([
  BitcrushNode,
  CompressNode,
  DistortionNode,
  LimiterNode,
  ReverbNode,
  NoiseGateNode,
  PhaserNode,
  PitchShiftNode,
  TimeStretchNode
]);

export const LIB_PEDALBOARD_EXTRA_NODES = LIB_AUDIO_EFFECTS_NODES;
