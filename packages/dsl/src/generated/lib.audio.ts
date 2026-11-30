// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { AudioRef } from "../types.js";

// Gain — lib.audio.Gain
export type GainInputs = {
  /** Gain to apply in decibels. Positive values increase volume, negative values decrease it. */
  gain_db?: Connectable<number>;
  /** The audio file to process. */
  audio: Connectable<AudioRef>;
};

export interface GainOutputs {
  output: AudioRef;
}

/**
 * Applies a gain (volume adjustment) to an audio file.
 * audio, effect, volume
 *
 * Use cases:
 * - Increase or decrease overall volume of audio
 * - Balance levels between different audio tracks
 * - Prepare audio for further processing
 */
export function gain(inputs: GainInputs, options?: NodeOptions): NodeWithOutputs<GainOutputs, "output"> {
  return createNode("lib.audio.Gain", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Delay — lib.audio.Delay
export type DelayInputs = {
  /** Delay time in seconds. */
  delay_seconds?: Connectable<number>;
  /** Amount of delayed signal fed back into the effect. */
  feedback?: Connectable<number>;
  /** Mix between the dry (original) and wet (delayed) signals. */
  mix?: Connectable<number>;
  /** The audio file to process. */
  audio: Connectable<AudioRef>;
};

export interface DelayOutputs {
  output: AudioRef;
}

/**
 * Applies a delay effect to an audio file.
 * audio, effect, time-based
 *
 * Use cases:
 * - Create echo effects
 * - Add spaciousness to sounds
 * - Produce rhythmic patterns
 */
export function delay(inputs: DelayInputs, options?: NodeOptions): NodeWithOutputs<DelayOutputs, "output"> {
  return createNode("lib.audio.Delay", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// High Pass Filter — lib.audio.HighPassFilter
export type HighPassFilterInputs = {
  /** The cutoff frequency of the high-pass filter in Hz. */
  cutoff_frequency_hz?: Connectable<number>;
  /** The audio file to process. */
  audio: Connectable<AudioRef>;
};

export interface HighPassFilterOutputs {
  output: AudioRef;
}

/**
 * Applies a high-pass filter to attenuate frequencies below a cutoff point.
 * audio, effect, equalizer
 *
 * Use cases:
 * - Remove low-frequency rumble or noise
 * - Clean up the low end of a mix
 * - Create filter sweep effects
 */
export function highPassFilter(inputs: HighPassFilterInputs, options?: NodeOptions): NodeWithOutputs<HighPassFilterOutputs, "output"> {
  return createNode("lib.audio.HighPassFilter", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Low Pass Filter — lib.audio.LowPassFilter
export type LowPassFilterInputs = {
  /** The cutoff frequency of the low-pass filter in Hz. */
  cutoff_frequency_hz?: Connectable<number>;
  /** The audio file to process. */
  audio: Connectable<AudioRef>;
};

export interface LowPassFilterOutputs {
  output: AudioRef;
}

/**
 * Applies a low-pass filter to attenuate frequencies above a cutoff point.
 * audio, effect, equalizer
 *
 * Use cases:
 * - Reduce high-frequency harshness
 * - Simulate muffled or distant sounds
 * - Create dub-style effects
 */
export function lowPassFilter(inputs: LowPassFilterInputs, options?: NodeOptions): NodeWithOutputs<LowPassFilterOutputs, "output"> {
  return createNode("lib.audio.LowPassFilter", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// High Shelf Filter — lib.audio.HighShelfFilter
export type HighShelfFilterInputs = {
  /** The cutoff frequency of the shelf filter in Hz. */
  cutoff_frequency_hz?: Connectable<number>;
  /** The gain to apply to the frequencies above the cutoff, in dB. */
  gain_db?: Connectable<number>;
  /** The audio file to process. */
  audio: Connectable<AudioRef>;
};

export interface HighShelfFilterOutputs {
  output: AudioRef;
}

/**
 * Applies a high shelf filter to boost or cut high frequencies.
 * audio, effect, equalizer
 *
 * Use cases:
 * - Enhance or reduce treble frequencies
 * - Add brightness or air to audio
 * - Tame harsh high frequencies
 */
export function highShelfFilter(inputs: HighShelfFilterInputs, options?: NodeOptions): NodeWithOutputs<HighShelfFilterOutputs, "output"> {
  return createNode("lib.audio.HighShelfFilter", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Low Shelf Filter — lib.audio.LowShelfFilter
export type LowShelfFilterInputs = {
  /** The cutoff frequency of the shelf filter in Hz. */
  cutoff_frequency_hz?: Connectable<number>;
  /** The gain to apply to the frequencies below the cutoff, in dB. */
  gain_db?: Connectable<number>;
  /** The audio file to process. */
  audio: Connectable<AudioRef>;
};

export interface LowShelfFilterOutputs {
  output: AudioRef;
}

/**
 * Applies a low shelf filter to boost or cut low frequencies.
 * audio, effect, equalizer
 *
 * Use cases:
 * - Enhance or reduce bass frequencies
 * - Shape the low-end response of audio
 * - Compensate for speaker or room deficiencies
 */
export function lowShelfFilter(inputs: LowShelfFilterInputs, options?: NodeOptions): NodeWithOutputs<LowShelfFilterOutputs, "output"> {
  return createNode("lib.audio.LowShelfFilter", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Peak Filter — lib.audio.PeakFilter
export type PeakFilterInputs = {
  /** The cutoff frequency of the band-pass filter in Hz. */
  cutoff_frequency_hz?: Connectable<number>;
  /** The Q factor, determining the width of the band. Higher values create narrower bands. */
  q_factor?: Connectable<number>;
  /** The gain to apply at the centre frequency, in dB. Positive values boost, negative values cut. */
  gain_db?: Connectable<number>;
  /** The audio file to process. */
  audio: Connectable<AudioRef>;
};

export interface PeakFilterOutputs {
  output: AudioRef;
}

/**
 * Applies a peak filter to boost or cut a specific frequency range.
 * audio, effect, equalizer
 *
 * Use cases:
 * - Isolate specific frequency ranges
 * - Create telephone or radio voice effects
 * - Focus on particular instrument ranges in a mix
 */
export function peakFilter(inputs: PeakFilterInputs, options?: NodeOptions): NodeWithOutputs<PeakFilterOutputs, "output"> {
  return createNode("lib.audio.PeakFilter", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Bitcrush — lib.audio.Bitcrush
export type BitcrushInputs = {
  /** The bit depth to reduce the audio to. Lower values create more distortion. */
  bit_depth?: Connectable<number>;
  /** Factor by which to reduce the sample rate. Higher values create more aliasing. */
  sample_rate_reduction?: Connectable<number>;
  /** The audio file to process. */
  audio: Connectable<AudioRef>;
};

export interface BitcrushOutputs {
  output: AudioRef;
}

/**
 * Applies a bitcrushing effect to an audio file, reducing bit depth and/or sample rate.
 * audio, effect, distortion
 *
 * Use cases:
 * - Create lo-fi or retro-style audio effects
 * - Simulate vintage digital audio equipment
 * - Add digital distortion and artifacts to sounds
 */
export function bitcrush(inputs: BitcrushInputs, options?: NodeOptions): NodeWithOutputs<BitcrushOutputs, "output"> {
  return createNode("lib.audio.Bitcrush", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Compress — lib.audio.Compress
export type CompressInputs = {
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
  /** The audio file to process. */
  audio: Connectable<AudioRef>;
};

export interface CompressOutputs {
  output: AudioRef;
}

/**
 * Applies dynamic range compression to an audio file.
 * audio, effect, dynamics
 *
 * Use cases:
 * - Even out volume levels in a recording
 * - Increase perceived loudness of audio
 * - Control peaks in audio signals
 */
export function compress(inputs: CompressInputs, options?: NodeOptions): NodeWithOutputs<CompressOutputs, "output"> {
  return createNode("lib.audio.Compress", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Distortion — lib.audio.Distortion
export type DistortionInputs = {
  /** Amount of distortion to apply in decibels. */
  drive_db?: Connectable<number>;
  /** The audio file to process. */
  audio: Connectable<AudioRef>;
};

export interface DistortionOutputs {
  output: AudioRef;
}

/**
 * Applies a distortion effect to an audio file.
 * audio, effect, distortion
 *
 * Use cases:
 * - Add grit and character to instruments
 * - Create aggressive sound effects
 * - Simulate overdriven amplifiers
 */
export function distortion(inputs: DistortionInputs, options?: NodeOptions): NodeWithOutputs<DistortionOutputs, "output"> {
  return createNode("lib.audio.Distortion", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Limiter — lib.audio.Limiter
export type LimiterInputs = {
  /** Threshold in dB above which the limiter is applied. */
  threshold_db?: Connectable<number>;
  /** Release time in milliseconds. */
  release_ms?: Connectable<number>;
  /** Apply automatic makeup gain so the limited peaks reach 0 dBFS, turning the headroom below the ceiling into added loudness (maximizer behaviour). */
  auto_gain?: Connectable<boolean>;
  /** The audio file to process. */
  audio: Connectable<AudioRef>;
};

export interface LimiterOutputs {
  output: AudioRef;
}

/**
 * Applies a limiter effect to an audio file.
 * audio, effect, dynamics
 *
 * Use cases:
 * - Prevent audio clipping
 * - Increase perceived loudness without distortion
 * - Control dynamic range of audio
 */
export function limiter(inputs: LimiterInputs, options?: NodeOptions): NodeWithOutputs<LimiterOutputs, "output"> {
  return createNode("lib.audio.Limiter", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Reverb — lib.audio.Reverb
export type ReverbInputs = {
  /** Size of the simulated room. Higher values create larger spaces. */
  room_scale?: Connectable<number>;
  /** Amount of high frequency absorption. Higher values create a duller sound. */
  damping?: Connectable<number>;
  /** Level of the reverb effect in the output. */
  wet_level?: Connectable<number>;
  /** Level of the original signal in the output. */
  dry_level?: Connectable<number>;
  /** The audio file to process. */
  audio: Connectable<AudioRef>;
};

export interface ReverbOutputs {
  output: AudioRef;
}

/**
 * Applies a reverb effect to an audio file.
 * audio, effect, reverb
 *
 * Use cases:
 * - Add spatial depth to dry recordings
 * - Simulate different room acoustics
 * - Create atmospheric sound effects
 */
export function reverb(inputs: ReverbInputs, options?: NodeOptions): NodeWithOutputs<ReverbOutputs, "output"> {
  return createNode("lib.audio.Reverb", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Noise Gate — lib.audio.NoiseGate
export type NoiseGateInputs = {
  /** Threshold in dB below which the gate is active. */
  threshold_db?: Connectable<number>;
  /** Attack time in milliseconds. */
  attack_ms?: Connectable<number>;
  /** Release time in milliseconds. */
  release_ms?: Connectable<number>;
  /** The audio file to process. */
  audio: Connectable<AudioRef>;
};

export interface NoiseGateOutputs {
  output: AudioRef;
}

/**
 * Applies a noise gate effect to an audio file.
 * audio, effect, dynamics
 *
 * Use cases:
 * - Reduce background noise in recordings
 * - Clean up audio tracks with unwanted low-level sounds
 * - Create rhythmic effects by gating sustained sounds
 */
export function noiseGate(inputs: NoiseGateInputs, options?: NodeOptions): NodeWithOutputs<NoiseGateOutputs, "output"> {
  return createNode("lib.audio.NoiseGate", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Phaser — lib.audio.Phaser
export type PhaserInputs = {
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
  /** The audio file to process. */
  audio: Connectable<AudioRef>;
};

export interface PhaserOutputs {
  output: AudioRef;
}

/**
 * Applies a phaser effect to an audio file.
 * audio, effect, modulation
 *
 * Use cases:
 * - Create sweeping, swooshing sounds
 * - Add movement to static sounds
 * - Produce psychedelic or space-like effects
 */
export function phaser(inputs: PhaserInputs, options?: NodeOptions): NodeWithOutputs<PhaserOutputs, "output"> {
  return createNode("lib.audio.Phaser", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Pitch Shift — lib.audio.PitchShift
export type PitchShiftInputs = {
  /** The audio file to process. */
  audio: Connectable<AudioRef>;
  /** Number of semitones to shift the pitch. Positive values shift up, negative values shift down. */
  semitones?: Connectable<number>;
};

export interface PitchShiftOutputs {
  output: AudioRef;
}

/**
 * Shifts the pitch of an audio file without changing its duration.
 * audio, effect, pitch
 *
 * Use cases:
 * - Transpose audio to a different key
 * - Create harmonies or vocal effects
 * - Adjust instrument tuning
 */
export function pitchShift(inputs: PitchShiftInputs, options?: NodeOptions): NodeWithOutputs<PitchShiftOutputs, "output"> {
  return createNode("lib.audio.PitchShift", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Time Stretch — lib.audio.TimeStretch
export type TimeStretchInputs = {
  /** The audio file to process. */
  audio: Connectable<AudioRef>;
  /** Time stretch factor. Values > 1 speed up, < 1 slow down. */
  rate?: Connectable<number>;
};

export interface TimeStretchOutputs {
  output: AudioRef;
}

/**
 * Changes the speed of an audio file without altering its pitch.
 * audio, transform, time
 *
 * Use cases:
 * - Adjust audio duration to fit video length
 * - Create slow-motion or fast-motion audio effects
 * - Synchronize audio tracks of different lengths
 */
export function timeStretch(inputs: TimeStretchInputs, options?: NodeOptions): NodeWithOutputs<TimeStretchOutputs, "output"> {
  return createNode("lib.audio.TimeStretch", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}
