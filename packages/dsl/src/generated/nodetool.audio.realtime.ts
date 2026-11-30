// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { AudioRef } from "../types.js";

// Streaming Bitcrush — nodetool.audio.realtime.StreamingBitcrush
export type StreamingBitcrushInputs = {
  /** The bit depth to reduce the audio to. Lower values create more distortion. */
  bit_depth?: Connectable<number>;
  /** Factor by which to reduce the sample rate. Higher values create more aliasing. */
  sample_rate_reduction?: Connectable<number>;
  /** Audio signal to process. */
  chunk?: Connectable<unknown>;
};

export interface StreamingBitcrushOutputs {
  chunk: any;
}

/**
 * Processes audio chunks with persistent bitcrush state. Properties apply at the next block.
 * audio, stream, effect, realtime
 */
export function streamingBitcrush(inputs: StreamingBitcrushInputs, options?: NodeOptions): NodeWithOutputs<StreamingBitcrushOutputs, "chunk"> {
  return createNode("nodetool.audio.realtime.StreamingBitcrush", inputs, { id: options?.id, outputNames: ["chunk"], outputTypes: {"chunk":"chunk"}, defaultOutput: "chunk", streamingInput: true });
}

// Streaming Compress — nodetool.audio.realtime.StreamingCompress
export type StreamingCompressInputs = {
  /** Threshold in dB above which compression is applied. */
  threshold?: Connectable<number>;
  /** Compression ratio. Higher values result in more compression. */
  ratio?: Connectable<number>;
  /** Attack time in milliseconds. */
  attack?: Connectable<number>;
  /** Release time in milliseconds. */
  release?: Connectable<number>;
  /** Apply automatic makeup gain to compensate for the level lost to compression, keeping the output roughly as loud as the input. */
  auto_gain?: Connectable<boolean>;
  /** Audio signal to process. */
  chunk?: Connectable<unknown>;
};

export interface StreamingCompressOutputs {
  chunk: any;
}

/**
 * Processes audio chunks with persistent compress state. Properties apply at the next block.
 * audio, stream, effect, realtime
 */
export function streamingCompress(inputs: StreamingCompressInputs, options?: NodeOptions): NodeWithOutputs<StreamingCompressOutputs, "chunk"> {
  return createNode("nodetool.audio.realtime.StreamingCompress", inputs, { id: options?.id, outputNames: ["chunk"], outputTypes: {"chunk":"chunk"}, defaultOutput: "chunk", streamingInput: true });
}

// Streaming Distortion — nodetool.audio.realtime.StreamingDistortion
export type StreamingDistortionInputs = {
  /** Amount of distortion to apply in decibels. */
  drive_db?: Connectable<number>;
  /** Audio signal to process. */
  chunk?: Connectable<unknown>;
};

export interface StreamingDistortionOutputs {
  chunk: any;
}

/**
 * Applies distortion to each audio chunk. Properties apply at the next block.
 * audio, stream, effect, realtime
 */
export function streamingDistortion(inputs: StreamingDistortionInputs, options?: NodeOptions): NodeWithOutputs<StreamingDistortionOutputs, "chunk"> {
  return createNode("nodetool.audio.realtime.StreamingDistortion", inputs, { id: options?.id, outputNames: ["chunk"], outputTypes: {"chunk":"chunk"}, defaultOutput: "chunk", streamingInput: true });
}

// Streaming Limiter — nodetool.audio.realtime.StreamingLimiter
export type StreamingLimiterInputs = {
  /** Threshold in dB above which the limiter is applied. */
  threshold_db?: Connectable<number>;
  /** Release time in milliseconds. */
  release_ms?: Connectable<number>;
  /** Apply automatic makeup gain so the limited peaks reach 0 dBFS, turning the headroom below the ceiling into added loudness (maximizer behaviour). */
  auto_gain?: Connectable<boolean>;
  /** Audio signal to process. */
  chunk?: Connectable<unknown>;
};

export interface StreamingLimiterOutputs {
  chunk: any;
}

/**
 * Processes audio chunks with persistent limiter state. Properties apply at the next block.
 * audio, stream, effect, realtime
 */
export function streamingLimiter(inputs: StreamingLimiterInputs, options?: NodeOptions): NodeWithOutputs<StreamingLimiterOutputs, "chunk"> {
  return createNode("nodetool.audio.realtime.StreamingLimiter", inputs, { id: options?.id, outputNames: ["chunk"], outputTypes: {"chunk":"chunk"}, defaultOutput: "chunk", streamingInput: true });
}

// Streaming Reverb — nodetool.audio.realtime.StreamingReverb
export type StreamingReverbInputs = {
  /** Size of the simulated room. Higher values create larger spaces. */
  room_scale?: Connectable<number>;
  /** Amount of high frequency absorption. Higher values create a duller sound. */
  damping?: Connectable<number>;
  /** Level of the reverb effect in the output. */
  wet_level?: Connectable<number>;
  /** Level of the original signal in the output. */
  dry_level?: Connectable<number>;
  /** Audio signal to process. */
  chunk?: Connectable<unknown>;
};

export interface StreamingReverbOutputs {
  chunk: any;
}

/**
 * Processes audio chunks with persistent reverb state. Properties apply at the next block.
 * audio, stream, effect, realtime
 */
export function streamingReverb(inputs: StreamingReverbInputs, options?: NodeOptions): NodeWithOutputs<StreamingReverbOutputs, "chunk"> {
  return createNode("nodetool.audio.realtime.StreamingReverb", inputs, { id: options?.id, outputNames: ["chunk"], outputTypes: {"chunk":"chunk"}, defaultOutput: "chunk", streamingInput: true });
}

// Streaming Noise Gate — nodetool.audio.realtime.StreamingNoiseGate
export type StreamingNoiseGateInputs = {
  /** Threshold in dB below which the gate is active. */
  threshold_db?: Connectable<number>;
  /** Attack time in milliseconds. */
  attack_ms?: Connectable<number>;
  /** Release time in milliseconds. */
  release_ms?: Connectable<number>;
  /** Audio signal to process. */
  chunk?: Connectable<unknown>;
};

export interface StreamingNoiseGateOutputs {
  chunk: any;
}

/**
 * Processes audio chunks with persistent noisegate state. Properties apply at the next block.
 * audio, stream, effect, realtime
 */
export function streamingNoiseGate(inputs: StreamingNoiseGateInputs, options?: NodeOptions): NodeWithOutputs<StreamingNoiseGateOutputs, "chunk"> {
  return createNode("nodetool.audio.realtime.StreamingNoiseGate", inputs, { id: options?.id, outputNames: ["chunk"], outputTypes: {"chunk":"chunk"}, defaultOutput: "chunk", streamingInput: true });
}

// Streaming Phaser — nodetool.audio.realtime.StreamingPhaser
export type StreamingPhaserInputs = {
  /** Rate of the phaser effect in Hz. */
  rate_hz?: Connectable<number>;
  /** Depth of the phaser effect. */
  depth?: Connectable<number>;
  /** Centre frequency of the phaser in Hz. */
  centre_frequency_hz?: Connectable<number>;
  /** Feedback of the phaser effect. Negative values invert the phase. */
  feedback?: Connectable<number>;
  /** Mix between the dry (original) and wet (effected) signals. */
  mix?: Connectable<number>;
  /** Audio signal to process. */
  chunk?: Connectable<unknown>;
};

export interface StreamingPhaserOutputs {
  chunk: any;
}

/**
 * Processes audio chunks with persistent phaser state. Properties apply at the next block.
 * audio, stream, effect, realtime
 */
export function streamingPhaser(inputs: StreamingPhaserInputs, options?: NodeOptions): NodeWithOutputs<StreamingPhaserOutputs, "chunk"> {
  return createNode("nodetool.audio.realtime.StreamingPhaser", inputs, { id: options?.id, outputNames: ["chunk"], outputTypes: {"chunk":"chunk"}, defaultOutput: "chunk", streamingInput: true });
}

// Streaming Delay — nodetool.audio.realtime.StreamingDelay
export type StreamingDelayInputs = {
  /** Delay time in seconds. */
  delay_seconds?: Connectable<number>;
  /** Amount of delayed signal fed back into the effect. */
  feedback?: Connectable<number>;
  /** Mix between the dry (original) and wet (delayed) signals. */
  mix?: Connectable<number>;
  /** Audio signal to process. */
  chunk?: Connectable<unknown>;
};

export interface StreamingDelayOutputs {
  chunk: any;
}

/**
 * Processes audio chunks with persistent delay state. Properties apply at the next block.
 * audio, stream, effect, realtime
 */
export function streamingDelay(inputs: StreamingDelayInputs, options?: NodeOptions): NodeWithOutputs<StreamingDelayOutputs, "chunk"> {
  return createNode("nodetool.audio.realtime.StreamingDelay", inputs, { id: options?.id, outputNames: ["chunk"], outputTypes: {"chunk":"chunk"}, defaultOutput: "chunk", streamingInput: true });
}

// Streaming High Shelf — nodetool.audio.realtime.StreamingHighShelf
export type StreamingHighShelfInputs = {
  /** The cutoff frequency of the shelf filter in Hz. */
  cutoff_frequency_hz?: Connectable<number>;
  /** The gain to apply to the frequencies above the cutoff, in dB. */
  gain_db?: Connectable<number>;
  /** Audio signal to process. */
  chunk?: Connectable<unknown>;
};

export interface StreamingHighShelfOutputs {
  chunk: any;
}

/**
 * Processes audio chunks with persistent highshelffilter state. Properties apply at the next block.
 * audio, stream, effect, realtime
 */
export function streamingHighShelf(inputs: StreamingHighShelfInputs, options?: NodeOptions): NodeWithOutputs<StreamingHighShelfOutputs, "chunk"> {
  return createNode("nodetool.audio.realtime.StreamingHighShelf", inputs, { id: options?.id, outputNames: ["chunk"], outputTypes: {"chunk":"chunk"}, defaultOutput: "chunk", streamingInput: true });
}

// Streaming Low Shelf — nodetool.audio.realtime.StreamingLowShelf
export type StreamingLowShelfInputs = {
  /** The cutoff frequency of the shelf filter in Hz. */
  cutoff_frequency_hz?: Connectable<number>;
  /** The gain to apply to the frequencies below the cutoff, in dB. */
  gain_db?: Connectable<number>;
  /** Audio signal to process. */
  chunk?: Connectable<unknown>;
};

export interface StreamingLowShelfOutputs {
  chunk: any;
}

/**
 * Processes audio chunks with persistent lowshelffilter state. Properties apply at the next block.
 * audio, stream, effect, realtime
 */
export function streamingLowShelf(inputs: StreamingLowShelfInputs, options?: NodeOptions): NodeWithOutputs<StreamingLowShelfOutputs, "chunk"> {
  return createNode("nodetool.audio.realtime.StreamingLowShelf", inputs, { id: options?.id, outputNames: ["chunk"], outputTypes: {"chunk":"chunk"}, defaultOutput: "chunk", streamingInput: true });
}

// Streaming Peak — nodetool.audio.realtime.StreamingPeak
export type StreamingPeakInputs = {
  /** The cutoff frequency of the band-pass filter in Hz. */
  cutoff_frequency_hz?: Connectable<number>;
  /** The Q factor, determining the width of the band. Higher values create narrower bands. */
  q_factor?: Connectable<number>;
  /** The gain to apply at the centre frequency, in dB. Positive values boost, negative values cut. */
  gain_db?: Connectable<number>;
  /** Audio signal to process. */
  chunk?: Connectable<unknown>;
};

export interface StreamingPeakOutputs {
  chunk: any;
}

/**
 * Processes audio chunks with persistent peakfilter state. Properties apply at the next block.
 * audio, stream, effect, realtime
 */
export function streamingPeak(inputs: StreamingPeakInputs, options?: NodeOptions): NodeWithOutputs<StreamingPeakOutputs, "chunk"> {
  return createNode("nodetool.audio.realtime.StreamingPeak", inputs, { id: options?.id, outputNames: ["chunk"], outputTypes: {"chunk":"chunk"}, defaultOutput: "chunk", streamingInput: true });
}

// Audio To Chunks — nodetool.audio.realtime.AudioToChunks
export type AudioToChunksInputs = {
  /** The audio file to play as chunks. */
  audio: Connectable<AudioRef>;
  /** Duration of each emitted chunk in seconds. */
  chunk_duration?: Connectable<number>;
  /** Play the clip repeatedly until the run ends. */
  loop?: Connectable<boolean>;
};

export interface AudioToChunksOutputs {
  chunk: any;
}

/**
 * Slices an audio file into a stream of fixed-duration PCM16 chunks.
 * audio, stream, chunk, realtime
 *
 * Use cases:
 * - Feed batch audio into realtime/streaming nodes
 * - Simulate a live audio feed from a recording
 * - Drive streaming effects and transcription nodes
 */
export function audioToChunks(inputs: AudioToChunksInputs, options?: NodeOptions): NodeWithOutputs<AudioToChunksOutputs, "chunk"> {
  return createNode("nodetool.audio.realtime.AudioToChunks", inputs, { id: options?.id, outputNames: ["chunk"], outputTypes: {"chunk":"chunk"}, defaultOutput: "chunk", streaming: true, outputCorrelation: {"chunk":{"kind":"iteration","source":"__execution__","group":"stream"}} });
}

// Audio Out — nodetool.audio.realtime.AudioOutput
export type AudioOutputInputs = {
  /** Stream of PCM16LE audio chunks to play. */
  chunk?: Connectable<unknown>;
};

export interface AudioOutputOutputs {
  chunk: any;
}

/**
 * Plays a realtime audio chunk stream — the patch's speaker.
 * audio, stream, chunk, realtime, output, speaker, monitor
 *
 * Passes every chunk through verbatim; the editor picks the chunks up from the live stream and plays them as they arrive. Terminate any synth patch or streaming effect chain here to hear it.
 *
 * Use cases:
 * - Monitor a live modular synth patch
 * - Hear streaming TTS or effects output as it renders
 * - Audition a chain before recording it with ChunksToAudio
 */
export function audioOutput(inputs: AudioOutputInputs, options?: NodeOptions): NodeWithOutputs<AudioOutputOutputs, "chunk"> {
  return createNode("nodetool.audio.realtime.AudioOutput", inputs, { id: options?.id, outputNames: ["chunk"], outputTypes: {"chunk":"chunk"}, defaultOutput: "chunk", streamingInput: true });
}

// Chunks To Audio — nodetool.audio.realtime.ChunksToAudio
export type ChunksToAudioInputs = {
  /** Seconds to record. Zero records until the stream ends. */
  duration?: Connectable<number>;
  /** Stream of PCM16LE audio chunks to accumulate. */
  chunk?: Connectable<unknown>;
};

export interface ChunksToAudioOutputs {
  audio: AudioRef;
}

/**
 * Accumulates a stream of PCM16 audio chunks into a single audio file.
 * audio, stream, chunk, realtime, accumulate
 *
 * Use cases:
 * - Capture the output of streaming TTS or effects as a file
 * - Terminate a realtime audio chain with a playable result
 * - Record a processed live feed
 */
export function chunksToAudio(inputs: ChunksToAudioInputs, options?: NodeOptions): NodeWithOutputs<ChunksToAudioOutputs, "audio"> {
  return createNode("nodetool.audio.realtime.ChunksToAudio", inputs, { id: options?.id, outputNames: ["audio"], outputTypes: {"audio":"audio"}, defaultOutput: "audio", streamingInput: true });
}

// Streaming Gain — nodetool.audio.realtime.StreamingGain
export type StreamingGainInputs = {
  /** Gain to apply in decibels. Positive values increase volume, negative values decrease it. */
  gain_db?: Connectable<number>;
  /** Stream of PCM16LE audio chunks to process. */
  chunk?: Connectable<unknown>;
};

export interface StreamingGainOutputs {
  chunk: any;
}

/**
 * Applies a gain (volume adjustment) to each chunk of a realtime audio stream.
 * audio, stream, chunk, realtime, effect, volume
 *
 * Use cases:
 * - Adjust the level of a live audio feed
 * - Balance streaming sources before mixing
 * - Attenuate or boost streaming TTS output
 */
export function streamingGain(inputs: StreamingGainInputs, options?: NodeOptions): NodeWithOutputs<StreamingGainOutputs, "chunk"> {
  return createNode("nodetool.audio.realtime.StreamingGain", inputs, { id: options?.id, outputNames: ["chunk"], outputTypes: {"chunk":"chunk"}, defaultOutput: "chunk", streamingInput: true });
}

// Streaming Low Pass — nodetool.audio.realtime.StreamingLowPass
export type StreamingLowPassInputs = {
  /** The cutoff frequency of the low-pass filter in Hz. */
  cutoff_frequency_hz?: Connectable<number>;
  /** Stream of PCM16LE audio chunks to process. */
  chunk?: Connectable<unknown>;
  /** Filter resonance (quality factor). */
  q?: Connectable<number>;
};

export interface StreamingLowPassOutputs {
  chunk: any;
}

/**
 * Applies a low-pass filter to a realtime audio stream, keeping filter state across chunks.
 * audio, stream, chunk, realtime, effect, equalizer
 *
 * Use cases:
 * - Soften a live audio feed
 * - Remove high-frequency noise from streaming audio
 * - Create realtime dub-style effects
 */
export function streamingLowPass(inputs: StreamingLowPassInputs, options?: NodeOptions): NodeWithOutputs<StreamingLowPassOutputs, "chunk"> {
  return createNode("nodetool.audio.realtime.StreamingLowPass", inputs, { id: options?.id, outputNames: ["chunk"], outputTypes: {"chunk":"chunk"}, defaultOutput: "chunk", streamingInput: true });
}

// Streaming High Pass — nodetool.audio.realtime.StreamingHighPass
export type StreamingHighPassInputs = {
  /** The cutoff frequency of the high-pass filter in Hz. */
  cutoff_frequency_hz?: Connectable<number>;
  /** Stream of PCM16LE audio chunks to process. */
  chunk?: Connectable<unknown>;
  /** Filter resonance (quality factor). */
  q?: Connectable<number>;
};

export interface StreamingHighPassOutputs {
  chunk: any;
}

/**
 * Applies a high-pass filter to a realtime audio stream, keeping filter state across chunks.
 * audio, stream, chunk, realtime, effect, equalizer
 *
 * Use cases:
 * - Remove rumble from a live microphone feed
 * - Clean up the low end of streaming audio
 * - Thin out streaming sources before mixing
 */
export function streamingHighPass(inputs: StreamingHighPassInputs, options?: NodeOptions): NodeWithOutputs<StreamingHighPassOutputs, "chunk"> {
  return createNode("nodetool.audio.realtime.StreamingHighPass", inputs, { id: options?.id, outputNames: ["chunk"], outputTypes: {"chunk":"chunk"}, defaultOutput: "chunk", streamingInput: true });
}
