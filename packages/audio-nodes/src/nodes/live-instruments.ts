/**
 * Live musical instrument control nodes (`MiniKeyboard`, `StepSequencer`) for
 * the realtime synthesizer and native node editor.
 */

import {
  BaseNode,
  prop,
  registerDeclaredProperty,
  type LiveControlDescriptor,
  type LiveValueBinding,
  type NodeClass
} from "@nodetool-ai/node-sdk";
import { tagAsHybrid } from "@nodetool-ai/nodes-utils";

export const STEP_SEQUENCER_MAX_STEPS = 16;

export const DEFAULT_STEP_OFFSETS: readonly number[] = [
  0, 3, 7, 12, 7, 10, 7, 3,
  0, 3, 7, 12, 15, 12, 7, 3
];

export const DEFAULT_STEP_GATES: readonly number[] = [
  1, 1, 1, 1, 1, 1, 1, 1,
  1, 1, 1, 1, 1, 1, 1, 1
];

export const DEFAULT_STEP_VELOCITIES: readonly number[] = [
  1.0, 0.75, 0.85, 0.95, 0.8, 0.75, 0.85, 0.7,
  0.95, 0.7, 0.85, 0.9, 1.0, 0.85, 0.8, 0.7
];

const STEP_SEQUENCER_STEP_BINDINGS: readonly LiveValueBinding[] = Array.from(
  { length: STEP_SEQUENCER_MAX_STEPS },
  (_, index): LiveValueBinding[] => [
    { property: `step_${index}_gate`, default: DEFAULT_STEP_GATES[index] },
    { property: `step_${index}_offset`, default: DEFAULT_STEP_OFFSETS[index] },
    { property: `step_${index}_velocity`, default: DEFAULT_STEP_VELOCITIES[index] }
  ]
).flat();

export class MiniKeyboardNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.live.MiniKeyboard";
  static readonly title = "Mini Keyboard";
  static readonly description =
    "Interactive two-octave mini keyboard emitting live frequency, gate, velocity, and MIDI note control signals.\n    audio, live, control, keyboard, midi, synth, instrument";
  static readonly metadataOutputTypes = {
    frequency: "float",
    gate: "float",
    velocity: "float",
    note: "float"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = [];
  static readonly liveDescriptor: LiveControlDescriptor = {
    kind: "control",
    op: "constant",
    outputs: [
      { output: "frequency", value: { property: "frequency", default: 261.6256 } },
      { output: "gate", value: { property: "gate", default: 0 } },
      { output: "velocity", value: { property: "velocity", default: 0.85 } },
      { output: "note", value: { property: "note", default: 60 } }
    ]
  };

  @prop({
    type: "float",
    default: 261.6256,
    title: "Frequency",
    description: "Current note frequency in Hz.",
    min: 0,
    max: 20000
  })
  declare frequency: number;

  @prop({
    type: "float",
    default: 0,
    title: "Gate",
    description: "Note gate signal (1 when held, 0 when released).",
    min: 0,
    max: 1
  })
  declare gate: number;

  @prop({
    type: "float",
    default: 0.85,
    title: "Velocity",
    description: "Note velocity in [0, 1].",
    min: 0,
    max: 1
  })
  declare velocity: number;

  @prop({
    type: "float",
    default: 60,
    title: "Note",
    description: "Current MIDI note number (0 to 127).",
    min: 0,
    max: 127
  })
  declare note: number;

  @prop({
    type: "int",
    default: 4,
    title: "Octave",
    description: "Base octave for the keyboard UI.",
    min: 1,
    max: 6
  })
  declare octave: number;

  @prop({
    type: "bool",
    default: false,
    title: "Latch",
    description: "Hold the last pressed note active until toggled off."
  })
  declare latch: boolean;

  async process(): Promise<{
    frequency: number;
    gate: number;
    velocity: number;
    note: number;
  }> {
    return {
      frequency: this.frequency,
      gate: this.gate,
      velocity: this.velocity,
      note: this.note
    };
  }
}

export class StepSequencerNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.live.StepSequencer";
  static readonly title = "Step Sequencer";
  static readonly description =
    "16-step realtime musical sequencer emitting pitch frequency, gate, velocity, and active step index.\n    audio, live, control, sequencer, melody, arp, synth, instrument";
  static readonly metadataOutputTypes = {
    frequency: "float",
    gate: "float",
    velocity: "float",
    step: "float"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = [];
  static readonly liveDescriptor: LiveControlDescriptor = {
    kind: "control",
    op: "seq.step",
    stateVersion: 1,
    outputs: ["frequency", "gate", "velocity", "step"],
    inputs: [
      { property: "bpm", default: 120 },
      { property: "steps", default: 8 },
      { property: "subdivision", default: 4 },
      { property: "gate_length", default: 0.65 },
      { property: "root_note", default: 48 },
      ...STEP_SEQUENCER_STEP_BINDINGS
    ]
  };

  @prop({
    type: "float",
    default: 120,
    title: "BPM",
    description: "Tempo in beats per minute.",
    min: 20,
    max: 300
  })
  declare bpm: number;

  @prop({
    type: "int",
    default: 8,
    title: "Steps",
    description: "Number of active steps in the sequence loop (1 to 16).",
    min: 1,
    max: 16
  })
  declare steps: number;

  @prop({
    type: "float",
    default: 4,
    title: "Subdivision",
    description: "Steps per beat (1 = quarter, 2 = eighth, 4 = sixteenth).",
    min: 0.25,
    max: 16
  })
  declare subdivision: number;

  @prop({
    type: "float",
    default: 0.65,
    title: "Gate Length",
    description: "Fraction of each active step where gate remains high.",
    min: 0.05,
    max: 0.98
  })
  declare gate_length: number;

  @prop({
    type: "int",
    default: 48,
    title: "Root Note",
    description: "Base MIDI note number (48 = C3).",
    min: 24,
    max: 84
  })
  declare root_note: number;

  async process(): Promise<{
    frequency: number;
    gate: number;
    velocity: number;
    step: number;
  }> {
    const midi = this.root_note + DEFAULT_STEP_OFFSETS[0];
    return {
      frequency: 440 * 2 ** ((midi - 69) / 12),
      gate: 0,
      velocity: 0,
      step: 0
    };
  }
}

for (let i = 0; i < STEP_SEQUENCER_MAX_STEPS; i++) {
  registerDeclaredProperty(StepSequencerNode, `step_${i}_gate`, {
    type: "float",
    default: DEFAULT_STEP_GATES[i],
    title: `Step ${i + 1} Gate`,
    description: `Active gate state (0 or 1) for step ${i + 1}.`,
    min: 0,
    max: 1
  });
  registerDeclaredProperty(StepSequencerNode, `step_${i}_offset`, {
    type: "int",
    default: DEFAULT_STEP_OFFSETS[i],
    title: `Step ${i + 1} Offset`,
    description: `Semitone offset from root_note for step ${i + 1}.`,
    min: -12,
    max: 24
  });
  registerDeclaredProperty(StepSequencerNode, `step_${i}_velocity`, {
    type: "float",
    default: DEFAULT_STEP_VELOCITIES[i],
    title: `Step ${i + 1} Velocity`,
    description: `Velocity in [0, 1] for step ${i + 1}.`,
    min: 0,
    max: 1
  });
}

export const LIVE_INSTRUMENT_NODES: readonly NodeClass[] = tagAsHybrid([
  MiniKeyboardNode,
  StepSequencerNode
]);
