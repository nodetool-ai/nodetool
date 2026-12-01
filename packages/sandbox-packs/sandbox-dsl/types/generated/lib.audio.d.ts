// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { AudioRef } from "../types.js";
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
export declare function gain(inputs: GainInputs, options?: NodeOptions): NodeWithOutputs<GainOutputs, "output">;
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
export declare function delay(inputs: DelayInputs, options?: NodeOptions): NodeWithOutputs<DelayOutputs, "output">;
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
export declare function highPassFilter(inputs: HighPassFilterInputs, options?: NodeOptions): NodeWithOutputs<HighPassFilterOutputs, "output">;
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
export declare function lowPassFilter(inputs: LowPassFilterInputs, options?: NodeOptions): NodeWithOutputs<LowPassFilterOutputs, "output">;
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
export declare function highShelfFilter(inputs: HighShelfFilterInputs, options?: NodeOptions): NodeWithOutputs<HighShelfFilterOutputs, "output">;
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
export declare function lowShelfFilter(inputs: LowShelfFilterInputs, options?: NodeOptions): NodeWithOutputs<LowShelfFilterOutputs, "output">;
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
export declare function peakFilter(inputs: PeakFilterInputs, options?: NodeOptions): NodeWithOutputs<PeakFilterOutputs, "output">;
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
export declare function bitcrush(inputs: BitcrushInputs, options?: NodeOptions): NodeWithOutputs<BitcrushOutputs, "output">;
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
export declare function compress(inputs: CompressInputs, options?: NodeOptions): NodeWithOutputs<CompressOutputs, "output">;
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
export declare function distortion(inputs: DistortionInputs, options?: NodeOptions): NodeWithOutputs<DistortionOutputs, "output">;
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
export declare function limiter(inputs: LimiterInputs, options?: NodeOptions): NodeWithOutputs<LimiterOutputs, "output">;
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
export declare function reverb(inputs: ReverbInputs, options?: NodeOptions): NodeWithOutputs<ReverbOutputs, "output">;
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
export declare function noiseGate(inputs: NoiseGateInputs, options?: NodeOptions): NodeWithOutputs<NoiseGateOutputs, "output">;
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
export declare function phaser(inputs: PhaserInputs, options?: NodeOptions): NodeWithOutputs<PhaserOutputs, "output">;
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
export declare function pitchShift(inputs: PitchShiftInputs, options?: NodeOptions): NodeWithOutputs<PitchShiftOutputs, "output">;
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
export declare function timeStretch(inputs: TimeStretchInputs, options?: NodeOptions): NodeWithOutputs<TimeStretchOutputs, "output">;
