// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { AudioRef } from "../types.js";

// Oscillator — nodetool.audio.synth.Oscillator
export type OscillatorInputs = {
  /** Pitch control stream in octaves (volts/octave): freq = frequency * 2^cv. When patched, drives the output chunk cadence. */
  pitch_cv?: Connectable<unknown>;
  /** Linear frequency modulation stream: freq is multiplied by (1 + fm_amount * fm). */
  fm?: Connectable<unknown>;
  /** Oscillator waveform. */
  waveform?: Connectable<"sine" | "saw" | "square" | "triangle" | "noise">;
  /** Base frequency in Hz. */
  frequency?: Connectable<number>;
  /** Output amplitude (linear). */
  amplitude?: Connectable<number>;
  /** Duty cycle for the square waveform. */
  pulse_width?: Connectable<number>;
  /** Depth of linear frequency modulation from the fm input. */
  fm_amount?: Connectable<number>;
};

export interface OscillatorOutputs {
  chunk: any;
}

/**
 * Voltage-controlled oscillator generating sine, saw, square, triangle or noise audio.
 * audio, synthesis, oscillator, vco, modular
 *
 * Pitch CV is volts/octave: freq = frequency * 2^cv (cv in octaves). With pitch_cv or fm patched, output follows that stream's chunk cadence (sample-aligned); otherwise it follows the run transport until the render ends or the run is stopped. Naive waveforms — saw/square alias at high frequencies.
 *
 * Use cases:
 * - Sound source for a modular synth voice
 * - FM/vibrato via the fm input driven by an LFO
 * - Melodic sequences via a pitch CV stream
 */
export function oscillator(inputs: OscillatorInputs, options?: NodeOptions): NodeWithOutputs<OscillatorOutputs, "chunk"> {
  return createNode("nodetool.audio.synth.Oscillator", inputs, { id: options?.id, outputNames: ["chunk"], outputTypes: {"chunk":"chunk"}, defaultOutput: "chunk", streamingInput: true });
}

// LFO — nodetool.audio.synth.LFO
export type LFOInputs = {
  /** Optional clock stream: drives chunk cadence; phase resets on each rising edge. */
  clock?: Connectable<unknown>;
  /** LFO waveform. */
  waveform?: Connectable<"sine" | "triangle" | "saw" | "square">;
  /** LFO frequency in Hz. */
  rate_hz?: Connectable<number>;
  /** Output amplitude scale. */
  depth?: Connectable<number>;
  /** Constant added to the output. */
  offset?: Connectable<number>;
};

export interface LFOOutputs {
  cv: any;
}

/**
 * Low-frequency oscillator emitting a control-voltage stream.
 * cv, synthesis, lfo, modulation, modular
 *
 * Output is offset + depth * wave(phase). With a clock patched, emits one chunk per clock chunk (sample-aligned) and resets phase on each clock rising edge; otherwise free-runs paced by the run transport, or ending at the render duration.
 *
 * Use cases:
 * - Vibrato/tremolo via Oscillator fm or VCA cv
 * - Filter sweeps via VCF cutoff_cv
 * - Slow parameter drift in generative patches
 */
export function lfo(inputs: LFOInputs, options?: NodeOptions): NodeWithOutputs<LFOOutputs, "cv"> {
  return createNode("nodetool.audio.synth.LFO", inputs, { id: options?.id, outputNames: ["cv"], outputTypes: {"cv":"cv"}, defaultOutput: "cv", streamingInput: true });
}

// ADSR — nodetool.audio.synth.ADSR
export type ADSRInputs = {
  /** Gate CV stream — values ≥ 0.5 count as gate-high. */
  gate?: Connectable<unknown>;
  /** Attack time in seconds. */
  attack?: Connectable<number>;
  /** Decay time in seconds. */
  decay?: Connectable<number>;
  /** Sustain level (0–1). */
  sustain?: Connectable<number>;
  /** Release time in seconds. */
  release?: Connectable<number>;
};

export interface ADSROutputs {
  cv: any;
}

/**
 * ADSR envelope generator driven by a gate CV stream.
 * cv, synthesis, envelope, adsr, modular
 *
 * Gate edges (threshold 0.5) are detected at exact sample offsets inside chunks; attack/decay/release run as exponential one-pole segments counted in samples, so timing is sample-accurate without any clock. Emits one envelope chunk per gate chunk (same frame count). Retriggering mid-release continues from the current level.
 *
 * Use cases:
 * - Amplitude envelope via VCA cv
 * - Filter envelope via VCF cutoff_cv
 * - Click-free gating of any signal
 */
export function adsr(inputs: ADSRInputs, options?: NodeOptions): NodeWithOutputs<ADSROutputs, "cv"> {
  return createNode("nodetool.audio.synth.ADSR", inputs, { id: options?.id, outputNames: ["cv"], outputTypes: {"cv":"cv"}, defaultOutput: "cv", streamingInput: true });
}

// Gate — nodetool.audio.synth.Gate
export type GateInputs = {
  /** Gate-high time per cycle in seconds. */
  on_duration?: Connectable<number>;
  /** Gate-low time per cycle in seconds. */
  off_duration?: Connectable<number>;
  /** Gate-high output level. */
  amplitude?: Connectable<number>;
};

export interface GateOutputs {
  cv: any;
}

/**
 * Generates a repeating on/off gate CV pattern — the patch's master clock.
 * cv, synthesis, gate, trigger, clock, modular
 *
 * Emits `amplitude` for on_duration seconds, 0 for off_duration, cycling until the render ends or the run is stopped. Drive an ADSR with it; every node downstream is sample-aligned to it by construction and paced with it.
 *
 * Use cases:
 * - Trigger envelopes rhythmically
 * - Master clock for clocked LFOs and sample & hold
 * - Heartbeat of a live patch
 */
export function gate(inputs: GateInputs, options?: NodeOptions): NodeWithOutputs<GateOutputs, "cv"> {
  return createNode("nodetool.audio.synth.Gate", inputs, { id: options?.id, outputNames: ["cv"], outputTypes: {"cv":"cv"}, defaultOutput: "cv", streamingInput: true });
}

// Trigger — nodetool.audio.synth.Trigger
export type TriggerInputs = {
  /** Each change fires one gate pulse while the patch runs. */
  trigger?: Connectable<boolean>;
  /** Pitch of the note in semitones. The pitch output carries note / 12. */
  note?: Connectable<number>;
  /** Gate-high time of one pulse in seconds. */
  length?: Connectable<number>;
};

export interface TriggerOutputs {
  gate: any;
  pitch: any;
}

/**
 * Fires one gate pulse for each change of its switch, with a pitch value: plays notes by hand while the patch runs.
 * cv, synthesis, trigger, gate, note, manual, keyboard, modular
 *
 * Each change of trigger starts a gate pulse of length seconds at the next block. A change during a pulse starts the pulse again after one low sample, so the gate rises for every change. The pitch output carries note in octaves (note / 12, volts/octave). The gate stays low until the first change, so a render without a live change is silent.
 *
 * Use cases:
 * - Play a Sampler voice with one click
 * - Start an ADSR envelope by hand
 * - Try a note at a chosen pitch
 */
export function trigger(inputs: TriggerInputs, options?: NodeOptions): NodeWithOutputs<TriggerOutputs> {
  return createNode("nodetool.audio.synth.Trigger", inputs, { id: options?.id, outputNames: ["gate", "pitch"], outputTypes: {"gate":"cv","pitch":"cv"}, streamingInput: true });
}

// VCA — nodetool.audio.synth.VCA
export type VCAInputs = {
  /** Audio chunk stream to amplify (drives chunk cadence). */
  audio?: Connectable<unknown>;
  /** Amplitude control stream; negative values clamp to 0. */
  cv?: Connectable<unknown>;
  /** Constant gain multiplier. */
  gain?: Connectable<number>;
};

export interface VCAOutputs {
  chunk: any;
}

/**
 * Voltage-controlled amplifier: multiplies an audio stream by a CV stream.
 * audio, cv, synthesis, vca, amplifier, modular
 *
 * Output = audio * gain * max(0, cv) per sample (negative CV is clamped — a VCA doesn't invert). The audio input drives chunk cadence; the CV is frame-aligned with hold-last when it lags or ends. With nothing patched into cv, acts as a plain gain.
 *
 * Use cases:
 * - Shape a note with an ADSR envelope
 * - Tremolo via an LFO
 * - Sidechain-style ducking from any CV source
 */
export function vca(inputs: VCAInputs, options?: NodeOptions): NodeWithOutputs<VCAOutputs, "chunk"> {
  return createNode("nodetool.audio.synth.VCA", inputs, { id: options?.id, outputNames: ["chunk"], outputTypes: {"chunk":"chunk"}, defaultOutput: "chunk", streamingInput: true });
}

// VCF — nodetool.audio.synth.VCF
export type VCFInputs = {
  /** Audio chunk stream to filter (drives chunk cadence). */
  audio?: Connectable<unknown>;
  /** Cutoff modulation in octaves: cutoff = cutoff_hz * 2^(cv * cv_amount). */
  cutoff_cv?: Connectable<unknown>;
  /** Filter mode. */
  mode?: Connectable<"lowpass" | "highpass">;
  /** Base cutoff frequency in Hz. */
  cutoff_hz?: Connectable<number>;
  /** Filter resonance (quality factor). */
  q?: Connectable<number>;
  /** Octaves of cutoff shift per unit of CV. */
  cv_amount?: Connectable<number>;
};

export interface VCFOutputs {
  chunk: any;
}

/**
 * Voltage-controlled filter: a biquad whose cutoff is modulated by a CV stream.
 * audio, cv, synthesis, vcf, filter, modular
 *
 * Cutoff = cutoff_hz * 2^(cv * cv_amount) (volts/octave), recomputed every 64 samples (control rate); filter state persists across chunks so chunked output equals a single pass. The audio input drives chunk cadence; CV is frame-aligned with hold-last.
 *
 * Use cases:
 * - Classic envelope filter sweeps (ADSR → cutoff_cv)
 * - Wah/auto-filter via an LFO
 * - Static tone shaping with nothing patched into cutoff_cv
 */
export function vcf(inputs: VCFInputs, options?: NodeOptions): NodeWithOutputs<VCFOutputs, "chunk"> {
  return createNode("nodetool.audio.synth.VCF", inputs, { id: options?.id, outputNames: ["chunk"], outputTypes: {"chunk":"chunk"}, defaultOutput: "chunk", streamingInput: true });
}

// Attenuverter — nodetool.audio.synth.Attenuverter
export type AttenuverterInputs = {
  /** Input CV or audio stream. */
  signal?: Connectable<unknown>;
  /** Multiplier; negative values invert. */
  scale?: Connectable<number>;
  /** Constant added after scaling. */
  offset?: Connectable<number>;
};

export interface AttenuverterOutputs {
  cv: any;
}

/**
 * Scales and offsets a CV (or audio) stream: out = in * scale + offset.
 * cv, synthesis, utility, attenuverter, modular
 *
 * Negative scale inverts the signal. The Swiss-army CV utility — adapt an LFO's range to a pitch input, invert an envelope, add a constant bias.
 *
 * Use cases:
 * - Reduce LFO depth before a pitch input
 * - Invert an envelope for ducking
 * - Add a DC offset to centre a modulation
 */
export function attenuverter(inputs: AttenuverterInputs, options?: NodeOptions): NodeWithOutputs<AttenuverterOutputs, "cv"> {
  return createNode("nodetool.audio.synth.Attenuverter", inputs, { id: options?.id, outputNames: ["cv"], outputTypes: {"cv":"cv"}, defaultOutput: "cv", streamingInput: true });
}

// Sample & Hold — nodetool.audio.synth.SampleHold
export type SampleHoldInputs = {
  /** Stream to sample (drives chunk cadence). */
  signal?: Connectable<unknown>;
  /** Sampling clock — samples on each rising edge (≥ 0.5). */
  trigger?: Connectable<unknown>;
};

export interface SampleHoldOutputs {
  cv: any;
}

/**
 * Samples the signal input on each trigger rising edge and holds it.
 * cv, synthesis, sample-hold, modular
 *
 * On a trigger rising edge (≥ 0.5) at sample k, the held value becomes signal[k]; the output is the held value every sample. The signal input drives chunk cadence; the trigger is frame-aligned with hold-last.
 *
 * Use cases:
 * - Classic random-stepped CV (noise → signal, clock → trigger)
 * - Quantize an LFO into steps
 * - Freeze a modulation value on demand
 */
export function sampleHold(inputs: SampleHoldInputs, options?: NodeOptions): NodeWithOutputs<SampleHoldOutputs, "cv"> {
  return createNode("nodetool.audio.synth.SampleHold", inputs, { id: options?.id, outputNames: ["cv"], outputTypes: {"cv":"cv"}, defaultOutput: "cv", streamingInput: true });
}

// Mixer — nodetool.audio.synth.Mixer
export type MixerInputs = {
  /** Audio input 1. */
  in1?: Connectable<unknown>;
  /** Audio input 2. */
  in2?: Connectable<unknown>;
  /** Audio input 3. */
  in3?: Connectable<unknown>;
  /** Audio input 4. */
  in4?: Connectable<unknown>;
  /** Gain for input 1. */
  level1?: Connectable<number>;
  /** Gain for input 2. */
  level2?: Connectable<number>;
  /** Gain for input 3. */
  level3?: Connectable<number>;
  /** Gain for input 4. */
  level4?: Connectable<number>;
};

export interface MixerOutputs {
  chunk: any;
}

/**
 * Sums up to four audio streams with per-input levels.
 * audio, synthesis, mixer, modular
 *
 * Output = Σ level_i * in_i, emitted as soon as every still-open input can cover the frames; inputs that have ended contribute silence. The stream ends when all connected inputs end. Assumes matching sample rates and channel counts (no resampling).
 *
 * Use cases:
 * - Combine oscillators into a richer voice
 * - Mix a dry signal with a filtered copy
 * - Sub-mix several synth voices
 */
export function mixer(inputs: MixerInputs, options?: NodeOptions): NodeWithOutputs<MixerOutputs, "chunk"> {
  return createNode("nodetool.audio.synth.Mixer", inputs, { id: options?.id, outputNames: ["chunk"], outputTypes: {"chunk":"chunk"}, defaultOutput: "chunk", streamingInput: true });
}

// Sampler — nodetool.audio.synth.Sampler
export type SamplerInputs = {
  /** The clip that the voices play. */
  audio: Connectable<AudioRef>;
  /** Gate CV stream. Each rising edge (≥ 0.5) starts a voice. When patched, drives the output chunk cadence. */
  gate?: Connectable<unknown>;
  /** Pitch control stream in octaves (volts/octave). A voice keeps the value of its trigger sample. */
  pitch_cv?: Connectable<unknown>;
  /** one_shot plays each voice to the end of the region. gated fades a voice out when the gate falls. loop also repeats the region. */
  mode?: Connectable<"one_shot" | "gated" | "loop">;
  /** Voices that can sound together. A trigger beyond this number replaces the oldest voice. */
  voices?: Connectable<number>;
  /** Pitch offset in semitones. */
  tune?: Connectable<number>;
  /** Start of the played region in seconds. */
  start?: Connectable<number>;
  /** Length of the played region in seconds. Zero plays to the end of the clip. The region is at most 30 s. */
  length?: Connectable<number>;
  /** Fade-in time of each voice in seconds. */
  attack?: Connectable<number>;
  /** Fade-out time in seconds after the gate falls, in the gated and loop modes. */
  release?: Connectable<number>;
  /** Output level (linear). */
  gain?: Connectable<number>;
};

export interface SamplerOutputs {
  chunk: any;
}

/**
 * Plays an audio clip as a polyphonic instrument: each gate trigger starts a voice.
 * audio, synthesis, sampler, sample, drum, voice, polyphonic, modular
 *
 * Each rising edge of the gate (≥ 0.5) starts a voice at the start of the region. The voice reads pitch_cv at that sample (volts/octave: rate = 2^(cv + tune / 12)) and keeps that rate, so voices at different pitches sound together. When all voices sound, a new trigger replaces the oldest voice. The gate drives chunk cadence (sample-aligned). With no gate patched, the gate is high from the first frame, so the clip plays one time. The output has the channels of the clip.
 *
 * Use cases:
 * - Play drum hits from gate patterns
 * - Play a melody from one recorded note
 * - Loop or stutter a slice of a clip
 */
export function sampler(inputs: SamplerInputs, options?: NodeOptions): NodeWithOutputs<SamplerOutputs, "chunk"> {
  return createNode("nodetool.audio.synth.Sampler", inputs, { id: options?.id, outputNames: ["chunk"], outputTypes: {"chunk":"chunk"}, defaultOutput: "chunk", streamingInput: true });
}
