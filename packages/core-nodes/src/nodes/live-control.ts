/**
 * Live control nodes mapping 1:1 to every WP06 analytic and stateful control
 * operation (realtime design 5.4, 6.1). Constant control ops are declared
 * directly on `nodetool.constant.{Float,Integer,Bool}`.
 */

import {
  BaseNode,
  registerDeclaredProperty,
  type LiveAnalyticOperation,
  type LiveControlDescriptor,
  type LiveStatefulOperation,
  type LiveValueBinding,
  type NodeClass
} from "@nodetool-ai/node-sdk";
import { tagAsHybrid } from "@nodetool-ai/nodes-utils";

interface ControlNodeSpec {
  readonly nodeType: string;
  readonly title: string;
  readonly description: string;
  readonly op: LiveAnalyticOperation | LiveStatefulOperation;
  readonly stateful?: boolean;
  readonly outputType: "float" | "list[float]";
  readonly inputs: readonly (LiveValueBinding & { readonly title: string })[];
}

function createControlNode(spec: ControlNodeSpec): NodeClass {
  const bindings: LiveValueBinding[] = spec.inputs.map(({ property, default: def }) => ({
    property,
    default: def
  }));
  const liveDescriptor: LiveControlDescriptor = spec.stateful
    ? {
        kind: "control",
        op: spec.op as LiveStatefulOperation,
        stateVersion: 1,
        output: "output",
        inputs: bindings
      }
    : {
        kind: "control",
        op: spec.op as LiveAnalyticOperation,
        output: "output",
        inputs: bindings
      };

  const ControlOpNode = class extends BaseNode {
    static readonly nodeType = spec.nodeType;
    static readonly title = spec.title;
    static readonly description = `${spec.description}\n    live, realtime, control, ${spec.op}`;
    static readonly liveDescriptor = liveDescriptor;
    static readonly metadataOutputTypes = { output: spec.outputType };
    static readonly inlineFields: string[] = [];
    static readonly inputFields: string[] = spec.inputs.map((input) => input.property);

    async process(): Promise<{ output: number | number[] }> {
      return { output: spec.outputType === "list[float]" ? [] : 0 };
    }
  };

  for (const input of spec.inputs) {
    registerDeclaredProperty(ControlOpNode, input.property, {
      type: "float",
      default: Number(input.default),
      title: input.title,
      description: `${spec.title} input ${input.title}.`
    });
  }

  return ControlOpNode;
}

const CONTROL_NODE_SPECS: readonly ControlNodeSpec[] = [
  // Time and output dimension sources (analytic)
  {
    nodeType: "nodetool.live.control.TimeSeconds",
    title: "Time Seconds",
    description: "Current session stream time in seconds.",
    op: "time.seconds",
    outputType: "float",
    inputs: []
  },
  {
    nodeType: "nodetool.live.control.TimeBeats",
    title: "Time Beats",
    description: "Current session transport position in beats.",
    op: "time.beats",
    outputType: "float",
    inputs: []
  },
  {
    nodeType: "nodetool.live.control.TimeDelta",
    title: "Time Delta",
    description: "Elapsed tick duration in seconds.",
    op: "time.dt",
    outputType: "float",
    inputs: []
  },
  {
    nodeType: "nodetool.live.control.TimeFrame",
    title: "Time Frame",
    description: "Current tick or frame index.",
    op: "time.frame",
    outputType: "float",
    inputs: []
  },
  {
    nodeType: "nodetool.live.control.OutputWidth",
    title: "Output Width",
    description: "Active live output width in pixels.",
    op: "output.width",
    outputType: "float",
    inputs: []
  },
  {
    nodeType: "nodetool.live.control.OutputHeight",
    title: "Output Height",
    description: "Active live output height in pixels.",
    op: "output.height",
    outputType: "float",
    inputs: []
  },
  // Analytic arithmetic, comparison, shaping, and vector packing
  {
    nodeType: "nodetool.live.control.Add",
    title: "Control Add",
    description: "Adds two control signals.",
    op: "add",
    outputType: "float",
    inputs: [
      { property: "a", default: 0, title: "A" },
      { property: "b", default: 0, title: "B" }
    ]
  },
  {
    nodeType: "nodetool.live.control.Subtract",
    title: "Control Subtract",
    description: "Subtracts control signal B from A.",
    op: "subtract",
    outputType: "float",
    inputs: [
      { property: "a", default: 0, title: "A" },
      { property: "b", default: 0, title: "B" }
    ]
  },
  {
    nodeType: "nodetool.live.control.Multiply",
    title: "Control Multiply",
    description: "Multiplies two control signals.",
    op: "multiply",
    outputType: "float",
    inputs: [
      { property: "a", default: 1, title: "A" },
      { property: "b", default: 1, title: "B" }
    ]
  },
  {
    nodeType: "nodetool.live.control.Divide",
    title: "Control Divide",
    description: "Divides control signal A by B (returns 0 when B is 0).",
    op: "divide",
    outputType: "float",
    inputs: [
      { property: "a", default: 0, title: "A" },
      { property: "b", default: 1, title: "B" }
    ]
  },
  {
    nodeType: "nodetool.live.control.Min",
    title: "Control Min",
    description: "Minimum of two control signals.",
    op: "min",
    outputType: "float",
    inputs: [
      { property: "a", default: 0, title: "A" },
      { property: "b", default: 0, title: "B" }
    ]
  },
  {
    nodeType: "nodetool.live.control.Max",
    title: "Control Max",
    description: "Maximum of two control signals.",
    op: "max",
    outputType: "float",
    inputs: [
      { property: "a", default: 0, title: "A" },
      { property: "b", default: 0, title: "B" }
    ]
  },
  {
    nodeType: "nodetool.live.control.Less",
    title: "Control Less",
    description: "Outputs 1 when A < B, otherwise 0.",
    op: "less",
    outputType: "float",
    inputs: [
      { property: "a", default: 0, title: "A" },
      { property: "b", default: 0, title: "B" }
    ]
  },
  {
    nodeType: "nodetool.live.control.Equal",
    title: "Control Equal",
    description: "Outputs 1 when A == B, otherwise 0.",
    op: "equal",
    outputType: "float",
    inputs: [
      { property: "a", default: 0, title: "A" },
      { property: "b", default: 0, title: "B" }
    ]
  },
  {
    nodeType: "nodetool.live.control.Remap",
    title: "Control Remap",
    description: "Maps a control value linearly from [in_min, in_max] to [out_min, out_max].",
    op: "remap",
    outputType: "float",
    inputs: [
      { property: "value", default: 0.5, title: "Value" },
      { property: "in_min", default: 0, title: "In Min" },
      { property: "in_max", default: 1, title: "In Max" },
      { property: "out_min", default: 0, title: "Out Min" },
      { property: "out_max", default: 1, title: "Out Max" }
    ]
  },
  {
    nodeType: "nodetool.live.control.Pow",
    title: "Control Power",
    description: "Raises base to exponent using the deterministic math library.",
    op: "pow",
    outputType: "float",
    inputs: [
      { property: "base", default: 2, title: "Base" },
      { property: "exponent", default: 1, title: "Exponent" }
    ]
  },
  {
    nodeType: "nodetool.live.control.Tanh",
    title: "Control Tanh",
    description: "Hyperbolic tangent saturation of a control signal.",
    op: "tanh",
    outputType: "float",
    inputs: [{ property: "value", default: 0, title: "Value" }]
  },
  {
    nodeType: "nodetool.live.control.Vec2",
    title: "Control Vec2",
    description: "Packs two scalar control signals into a 2-lane vector.",
    op: "vec2",
    outputType: "list[float]",
    inputs: [
      { property: "x", default: 0, title: "X" },
      { property: "y", default: 0, title: "Y" }
    ]
  },
  {
    nodeType: "nodetool.live.control.Vec3",
    title: "Control Vec3",
    description: "Packs three scalar control signals into a 3-lane vector.",
    op: "vec3",
    outputType: "list[float]",
    inputs: [
      { property: "x", default: 0, title: "X" },
      { property: "y", default: 0, title: "Y" },
      { property: "z", default: 0, title: "Z" }
    ]
  },
  {
    nodeType: "nodetool.live.control.Vec4",
    title: "Control Vec4",
    description: "Packs four scalar control signals into a 4-lane vector.",
    op: "vec4",
    outputType: "list[float]",
    inputs: [
      { property: "x", default: 0, title: "X" },
      { property: "y", default: 0, title: "Y" },
      { property: "z", default: 0, title: "Z" },
      { property: "w", default: 1, title: "W" }
    ]
  },
  // Stateful control operations (fixed-quantum stepping, stateVersion 1)
  {
    nodeType: "nodetool.live.control.Damp",
    title: "Control Damp",
    description: "Exponentially smooths a control target with a time constant in seconds.",
    op: "damp",
    stateful: true,
    outputType: "float",
    inputs: [
      { property: "target", default: 0, title: "Target" },
      { property: "time_constant", default: 0.1, title: "Time Constant" }
    ]
  },
  {
    nodeType: "nodetool.live.control.Envelope",
    title: "Control Envelope",
    description: "Linear attack/release envelope driven by a gate signal.",
    op: "envelope",
    stateful: true,
    outputType: "float",
    inputs: [
      { property: "gate", default: 0, title: "Gate" },
      { property: "attack", default: 0.05, title: "Attack" },
      { property: "release", default: 0.2, title: "Release" }
    ]
  },
  {
    nodeType: "nodetool.live.control.Oscillator",
    title: "Control Oscillator",
    description: "Phase-accumulating sine LFO with modulatable frequency in Hz.",
    op: "oscillator",
    stateful: true,
    outputType: "float",
    inputs: [{ property: "frequency", default: 1, title: "Frequency" }]
  },
  {
    nodeType: "nodetool.live.control.SampleHold",
    title: "Control Sample Hold",
    description: "Deterministic stepped noise updated at a modulatable rate in Hz.",
    op: "sample_hold",
    stateful: true,
    outputType: "float",
    inputs: [{ property: "rate", default: 4, title: "Rate" }]
  },
  {
    nodeType: "nodetool.live.control.Integrator",
    title: "Control Integrator",
    description: "Integrates a rate signal over stream time.",
    op: "integrator",
    stateful: true,
    outputType: "float",
    inputs: [{ property: "rate", default: 1, title: "Rate" }]
  },
  {
    nodeType: "nodetool.live.control.Counter",
    title: "Control Counter",
    description: "Counts rising edges of a trigger signal until reset.",
    op: "counter",
    stateful: true,
    outputType: "float",
    inputs: [
      { property: "trigger", default: 0, title: "Trigger" },
      { property: "reset", default: 0, title: "Reset" }
    ]
  }
];

export const LIVE_CONTROL_NODES: readonly NodeClass[] = tagAsHybrid(
  CONTROL_NODE_SPECS.map(createControlNode)
);
