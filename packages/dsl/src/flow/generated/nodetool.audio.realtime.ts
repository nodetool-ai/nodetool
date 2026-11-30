// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode, streamNode } from "../guest-core.js";
import type { AudioRef } from "../../types.js";

// Streaming Bitcrush — nodetool.audio.realtime.StreamingBitcrush
export type StreamingBitcrushInputs = {
  /** The bit depth to reduce the audio to. Lower values create more distortion. */
  bit_depth?: number | number[];
  /** Factor by which to reduce the sample rate. Higher values create more aliasing. */
  sample_rate_reduction?: number | number[];
  /** Audio signal to process. */
  chunk?: unknown | unknown[];
};

export interface StreamingBitcrushOutputs {
  chunk: any;
}

/**
 * Processes audio chunks with persistent bitcrush state. Properties apply at the next block.
 * audio, stream, effect, realtime
 */
export function streamingBitcrush(inputs: StreamingBitcrushInputs): Promise<StreamingBitcrushOutputs> {
  return callNode<StreamingBitcrushOutputs>("nodetool.audio.realtime.StreamingBitcrush", inputs);
}

streamingBitcrush.stream = function (inputs: StreamingBitcrushInputs): AsyncIterable<{ slot: keyof StreamingBitcrushOutputs & string; value: unknown }> {
  return streamNode<{ slot: keyof StreamingBitcrushOutputs & string; value: unknown }>("nodetool.audio.realtime.StreamingBitcrush", inputs);
};

// Streaming Compress — nodetool.audio.realtime.StreamingCompress
export type StreamingCompressInputs = {
  /** Threshold in dB above which compression is applied. */
  threshold?: number | number[];
  /** Compression ratio. Higher values result in more compression. */
  ratio?: number | number[];
  /** Attack time in milliseconds. */
  attack?: number | number[];
  /** Release time in milliseconds. */
  release?: number | number[];
  /** Apply automatic makeup gain to compensate for the level lost to compression, keeping the output roughly as loud as the input. */
  auto_gain?: boolean | boolean[];
  /** Audio signal to process. */
  chunk?: unknown | unknown[];
};

export interface StreamingCompressOutputs {
  chunk: any;
}

/**
 * Processes audio chunks with persistent compress state. Properties apply at the next block.
 * audio, stream, effect, realtime
 */
export function streamingCompress(inputs: StreamingCompressInputs): Promise<StreamingCompressOutputs> {
  return callNode<StreamingCompressOutputs>("nodetool.audio.realtime.StreamingCompress", inputs);
}

streamingCompress.stream = function (inputs: StreamingCompressInputs): AsyncIterable<{ slot: keyof StreamingCompressOutputs & string; value: unknown }> {
  return streamNode<{ slot: keyof StreamingCompressOutputs & string; value: unknown }>("nodetool.audio.realtime.StreamingCompress", inputs);
};

// Streaming Distortion — nodetool.audio.realtime.StreamingDistortion
export type StreamingDistortionInputs = {
  /** Amount of distortion to apply in decibels. */
  drive_db?: number | number[];
  /** Audio signal to process. */
  chunk?: unknown | unknown[];
};

export interface StreamingDistortionOutputs {
  chunk: any;
}

/**
 * Applies distortion to each audio chunk. Properties apply at the next block.
 * audio, stream, effect, realtime
 */
export function streamingDistortion(inputs: StreamingDistortionInputs): Promise<StreamingDistortionOutputs> {
  return callNode<StreamingDistortionOutputs>("nodetool.audio.realtime.StreamingDistortion", inputs);
}

streamingDistortion.stream = function (inputs: StreamingDistortionInputs): AsyncIterable<{ slot: keyof StreamingDistortionOutputs & string; value: unknown }> {
  return streamNode<{ slot: keyof StreamingDistortionOutputs & string; value: unknown }>("nodetool.audio.realtime.StreamingDistortion", inputs);
};

// Streaming Limiter — nodetool.audio.realtime.StreamingLimiter
export type StreamingLimiterInputs = {
  /** Threshold in dB above which the limiter is applied. */
  threshold_db?: number | number[];
  /** Release time in milliseconds. */
  release_ms?: number | number[];
  /** Apply automatic makeup gain so the limited peaks reach 0 dBFS, turning the headroom below the ceiling into added loudness (maximizer behaviour). */
  auto_gain?: boolean | boolean[];
  /** Audio signal to process. */
  chunk?: unknown | unknown[];
};

export interface StreamingLimiterOutputs {
  chunk: any;
}

/**
 * Processes audio chunks with persistent limiter state. Properties apply at the next block.
 * audio, stream, effect, realtime
 */
export function streamingLimiter(inputs: StreamingLimiterInputs): Promise<StreamingLimiterOutputs> {
  return callNode<StreamingLimiterOutputs>("nodetool.audio.realtime.StreamingLimiter", inputs);
}

streamingLimiter.stream = function (inputs: StreamingLimiterInputs): AsyncIterable<{ slot: keyof StreamingLimiterOutputs & string; value: unknown }> {
  return streamNode<{ slot: keyof StreamingLimiterOutputs & string; value: unknown }>("nodetool.audio.realtime.StreamingLimiter", inputs);
};

// Streaming Reverb — nodetool.audio.realtime.StreamingReverb
export type StreamingReverbInputs = {
  /** Size of the simulated room. Higher values create larger spaces. */
  room_scale?: number | number[];
  /** Amount of high frequency absorption. Higher values create a duller sound. */
  damping?: number | number[];
  /** Level of the reverb effect in the output. */
  wet_level?: number | number[];
  /** Level of the original signal in the output. */
  dry_level?: number | number[];
  /** Audio signal to process. */
  chunk?: unknown | unknown[];
};

export interface StreamingReverbOutputs {
  chunk: any;
}

/**
 * Processes audio chunks with persistent reverb state. Properties apply at the next block.
 * audio, stream, effect, realtime
 */
export function streamingReverb(inputs: StreamingReverbInputs): Promise<StreamingReverbOutputs> {
  return callNode<StreamingReverbOutputs>("nodetool.audio.realtime.StreamingReverb", inputs);
}

streamingReverb.stream = function (inputs: StreamingReverbInputs): AsyncIterable<{ slot: keyof StreamingReverbOutputs & string; value: unknown }> {
  return streamNode<{ slot: keyof StreamingReverbOutputs & string; value: unknown }>("nodetool.audio.realtime.StreamingReverb", inputs);
};

// Streaming Noise Gate — nodetool.audio.realtime.StreamingNoiseGate
export type StreamingNoiseGateInputs = {
  /** Threshold in dB below which the gate is active. */
  threshold_db?: number | number[];
  /** Attack time in milliseconds. */
  attack_ms?: number | number[];
  /** Release time in milliseconds. */
  release_ms?: number | number[];
  /** Audio signal to process. */
  chunk?: unknown | unknown[];
};

export interface StreamingNoiseGateOutputs {
  chunk: any;
}

/**
 * Processes audio chunks with persistent noisegate state. Properties apply at the next block.
 * audio, stream, effect, realtime
 */
export function streamingNoiseGate(inputs: StreamingNoiseGateInputs): Promise<StreamingNoiseGateOutputs> {
  return callNode<StreamingNoiseGateOutputs>("nodetool.audio.realtime.StreamingNoiseGate", inputs);
}

streamingNoiseGate.stream = function (inputs: StreamingNoiseGateInputs): AsyncIterable<{ slot: keyof StreamingNoiseGateOutputs & string; value: unknown }> {
  return streamNode<{ slot: keyof StreamingNoiseGateOutputs & string; value: unknown }>("nodetool.audio.realtime.StreamingNoiseGate", inputs);
};

// Streaming Phaser — nodetool.audio.realtime.StreamingPhaser
export type StreamingPhaserInputs = {
  /** Rate of the phaser effect in Hz. */
  rate_hz?: number | number[];
  /** Depth of the phaser effect. */
  depth?: number | number[];
  /** Centre frequency of the phaser in Hz. */
  centre_frequency_hz?: number | number[];
  /** Feedback of the phaser effect. Negative values invert the phase. */
  feedback?: number | number[];
  /** Mix between the dry (original) and wet (effected) signals. */
  mix?: number | number[];
  /** Audio signal to process. */
  chunk?: unknown | unknown[];
};

export interface StreamingPhaserOutputs {
  chunk: any;
}

/**
 * Processes audio chunks with persistent phaser state. Properties apply at the next block.
 * audio, stream, effect, realtime
 */
export function streamingPhaser(inputs: StreamingPhaserInputs): Promise<StreamingPhaserOutputs> {
  return callNode<StreamingPhaserOutputs>("nodetool.audio.realtime.StreamingPhaser", inputs);
}

streamingPhaser.stream = function (inputs: StreamingPhaserInputs): AsyncIterable<{ slot: keyof StreamingPhaserOutputs & string; value: unknown }> {
  return streamNode<{ slot: keyof StreamingPhaserOutputs & string; value: unknown }>("nodetool.audio.realtime.StreamingPhaser", inputs);
};

// Streaming Delay — nodetool.audio.realtime.StreamingDelay
export type StreamingDelayInputs = {
  /** Delay time in seconds. */
  delay_seconds?: number | number[];
  /** Amount of delayed signal fed back into the effect. */
  feedback?: number | number[];
  /** Mix between the dry (original) and wet (delayed) signals. */
  mix?: number | number[];
  /** Audio signal to process. */
  chunk?: unknown | unknown[];
};

export interface StreamingDelayOutputs {
  chunk: any;
}

/**
 * Processes audio chunks with persistent delay state. Properties apply at the next block.
 * audio, stream, effect, realtime
 */
export function streamingDelay(inputs: StreamingDelayInputs): Promise<StreamingDelayOutputs> {
  return callNode<StreamingDelayOutputs>("nodetool.audio.realtime.StreamingDelay", inputs);
}

streamingDelay.stream = function (inputs: StreamingDelayInputs): AsyncIterable<{ slot: keyof StreamingDelayOutputs & string; value: unknown }> {
  return streamNode<{ slot: keyof StreamingDelayOutputs & string; value: unknown }>("nodetool.audio.realtime.StreamingDelay", inputs);
};

// Streaming High Shelf — nodetool.audio.realtime.StreamingHighShelf
export type StreamingHighShelfInputs = {
  /** The cutoff frequency of the shelf filter in Hz. */
  cutoff_frequency_hz?: number | number[];
  /** The gain to apply to the frequencies above the cutoff, in dB. */
  gain_db?: number | number[];
  /** Audio signal to process. */
  chunk?: unknown | unknown[];
};

export interface StreamingHighShelfOutputs {
  chunk: any;
}

/**
 * Processes audio chunks with persistent highshelffilter state. Properties apply at the next block.
 * audio, stream, effect, realtime
 */
export function streamingHighShelf(inputs: StreamingHighShelfInputs): Promise<StreamingHighShelfOutputs> {
  return callNode<StreamingHighShelfOutputs>("nodetool.audio.realtime.StreamingHighShelf", inputs);
}

streamingHighShelf.stream = function (inputs: StreamingHighShelfInputs): AsyncIterable<{ slot: keyof StreamingHighShelfOutputs & string; value: unknown }> {
  return streamNode<{ slot: keyof StreamingHighShelfOutputs & string; value: unknown }>("nodetool.audio.realtime.StreamingHighShelf", inputs);
};

// Streaming Low Shelf — nodetool.audio.realtime.StreamingLowShelf
export type StreamingLowShelfInputs = {
  /** The cutoff frequency of the shelf filter in Hz. */
  cutoff_frequency_hz?: number | number[];
  /** The gain to apply to the frequencies below the cutoff, in dB. */
  gain_db?: number | number[];
  /** Audio signal to process. */
  chunk?: unknown | unknown[];
};

export interface StreamingLowShelfOutputs {
  chunk: any;
}

/**
 * Processes audio chunks with persistent lowshelffilter state. Properties apply at the next block.
 * audio, stream, effect, realtime
 */
export function streamingLowShelf(inputs: StreamingLowShelfInputs): Promise<StreamingLowShelfOutputs> {
  return callNode<StreamingLowShelfOutputs>("nodetool.audio.realtime.StreamingLowShelf", inputs);
}

streamingLowShelf.stream = function (inputs: StreamingLowShelfInputs): AsyncIterable<{ slot: keyof StreamingLowShelfOutputs & string; value: unknown }> {
  return streamNode<{ slot: keyof StreamingLowShelfOutputs & string; value: unknown }>("nodetool.audio.realtime.StreamingLowShelf", inputs);
};

// Streaming Peak — nodetool.audio.realtime.StreamingPeak
export type StreamingPeakInputs = {
  /** The cutoff frequency of the band-pass filter in Hz. */
  cutoff_frequency_hz?: number | number[];
  /** The Q factor, determining the width of the band. Higher values create narrower bands. */
  q_factor?: number | number[];
  /** The gain to apply at the centre frequency, in dB. Positive values boost, negative values cut. */
  gain_db?: number | number[];
  /** Audio signal to process. */
  chunk?: unknown | unknown[];
};

export interface StreamingPeakOutputs {
  chunk: any;
}

/**
 * Processes audio chunks with persistent peakfilter state. Properties apply at the next block.
 * audio, stream, effect, realtime
 */
export function streamingPeak(inputs: StreamingPeakInputs): Promise<StreamingPeakOutputs> {
  return callNode<StreamingPeakOutputs>("nodetool.audio.realtime.StreamingPeak", inputs);
}

streamingPeak.stream = function (inputs: StreamingPeakInputs): AsyncIterable<{ slot: keyof StreamingPeakOutputs & string; value: unknown }> {
  return streamNode<{ slot: keyof StreamingPeakOutputs & string; value: unknown }>("nodetool.audio.realtime.StreamingPeak", inputs);
};

// Audio To Chunks — nodetool.audio.realtime.AudioToChunks
export type AudioToChunksInputs = {
  /** The audio file to play as chunks. */
  audio: AudioRef;
  /** Duration of each emitted chunk in seconds. */
  chunk_duration?: number;
  /** Play the clip repeatedly until the run ends. */
  loop?: boolean;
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
export function audioToChunks(inputs: AudioToChunksInputs): Promise<AudioToChunksOutputs> {
  return callNode<AudioToChunksOutputs>("nodetool.audio.realtime.AudioToChunks", inputs);
}

audioToChunks.stream = function (inputs: AudioToChunksInputs): AsyncIterable<Partial<AudioToChunksOutputs>> {
  return streamNode<Partial<AudioToChunksOutputs>>("nodetool.audio.realtime.AudioToChunks", inputs);
};

// Audio Out — nodetool.audio.realtime.AudioOutput
export type AudioOutputInputs = {
  /** Stream of PCM16LE audio chunks to play. */
  chunk?: unknown | unknown[];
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
export function audioOutput(inputs: AudioOutputInputs): Promise<AudioOutputOutputs> {
  return callNode<AudioOutputOutputs>("nodetool.audio.realtime.AudioOutput", inputs);
}

audioOutput.stream = function (inputs: AudioOutputInputs): AsyncIterable<{ slot: keyof AudioOutputOutputs & string; value: unknown }> {
  return streamNode<{ slot: keyof AudioOutputOutputs & string; value: unknown }>("nodetool.audio.realtime.AudioOutput", inputs);
};

// Chunks To Audio — nodetool.audio.realtime.ChunksToAudio
export type ChunksToAudioInputs = {
  /** Seconds to record. Zero records until the stream ends. */
  duration?: number | number[];
  /** Stream of PCM16LE audio chunks to accumulate. */
  chunk?: unknown | unknown[];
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
export function chunksToAudio(inputs: ChunksToAudioInputs): Promise<ChunksToAudioOutputs> {
  return callNode<ChunksToAudioOutputs>("nodetool.audio.realtime.ChunksToAudio", inputs);
}

chunksToAudio.stream = function (inputs: ChunksToAudioInputs): AsyncIterable<{ slot: keyof ChunksToAudioOutputs & string; value: unknown }> {
  return streamNode<{ slot: keyof ChunksToAudioOutputs & string; value: unknown }>("nodetool.audio.realtime.ChunksToAudio", inputs);
};

// Streaming Gain — nodetool.audio.realtime.StreamingGain
export type StreamingGainInputs = {
  /** Gain to apply in decibels. Positive values increase volume, negative values decrease it. */
  gain_db?: number | number[];
  /** Stream of PCM16LE audio chunks to process. */
  chunk?: unknown | unknown[];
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
export function streamingGain(inputs: StreamingGainInputs): Promise<StreamingGainOutputs> {
  return callNode<StreamingGainOutputs>("nodetool.audio.realtime.StreamingGain", inputs);
}

streamingGain.stream = function (inputs: StreamingGainInputs): AsyncIterable<{ slot: keyof StreamingGainOutputs & string; value: unknown }> {
  return streamNode<{ slot: keyof StreamingGainOutputs & string; value: unknown }>("nodetool.audio.realtime.StreamingGain", inputs);
};

// Streaming Low Pass — nodetool.audio.realtime.StreamingLowPass
export type StreamingLowPassInputs = {
  /** The cutoff frequency of the low-pass filter in Hz. */
  cutoff_frequency_hz?: number | number[];
  /** Stream of PCM16LE audio chunks to process. */
  chunk?: unknown | unknown[];
  /** Filter resonance (quality factor). */
  q?: number | number[];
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
export function streamingLowPass(inputs: StreamingLowPassInputs): Promise<StreamingLowPassOutputs> {
  return callNode<StreamingLowPassOutputs>("nodetool.audio.realtime.StreamingLowPass", inputs);
}

streamingLowPass.stream = function (inputs: StreamingLowPassInputs): AsyncIterable<{ slot: keyof StreamingLowPassOutputs & string; value: unknown }> {
  return streamNode<{ slot: keyof StreamingLowPassOutputs & string; value: unknown }>("nodetool.audio.realtime.StreamingLowPass", inputs);
};

// Streaming High Pass — nodetool.audio.realtime.StreamingHighPass
export type StreamingHighPassInputs = {
  /** The cutoff frequency of the high-pass filter in Hz. */
  cutoff_frequency_hz?: number | number[];
  /** Stream of PCM16LE audio chunks to process. */
  chunk?: unknown | unknown[];
  /** Filter resonance (quality factor). */
  q?: number | number[];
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
export function streamingHighPass(inputs: StreamingHighPassInputs): Promise<StreamingHighPassOutputs> {
  return callNode<StreamingHighPassOutputs>("nodetool.audio.realtime.StreamingHighPass", inputs);
}

streamingHighPass.stream = function (inputs: StreamingHighPassInputs): AsyncIterable<{ slot: keyof StreamingHighPassOutputs & string; value: unknown }> {
  return streamNode<{ slot: keyof StreamingHighPassOutputs & string; value: unknown }>("nodetool.audio.realtime.StreamingHighPass", inputs);
};
