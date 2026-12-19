/**
 * Live descriptors and expression helpers for realtime graph compilation
 * (realtime design section 6.1, RT-F6, RT-F8).
 *
 * Every node class that can join a live region declares a static
 * `liveDescriptor`. The descriptor types match `@nodetool-ai/realtime-compiler`
 * structurally so node packages depend only on `@nodetool-ai/node-sdk`.
 */

import type { NodeClass } from "./base-node.js";
import { isRecord } from "./type-predicates.js";

export type LiveColorSpace = "linear" | "srgb" | "encoded-sdr" | "data";

export type LiveTextureSize =
  | { readonly kind: "session" }
  | { readonly kind: "fixed"; readonly width: number; readonly height: number }
  | { readonly kind: "input"; readonly input: string; readonly scale: number };

export interface LiveTextureContract {
  readonly format: "rgba8unorm" | "rgba16float";
  readonly colorSpace: LiveColorSpace;
  readonly alpha: "premultiplied" | "straight";
  readonly size: LiveTextureSize;
}

export interface LiveTextureInput {
  readonly colorSpace: LiveColorSpace;
  readonly alpha: "premultiplied" | "straight";
  readonly format?: LiveTextureContract["format"];
  readonly optional?: boolean;
}

export type LiveControlValue = number | boolean | readonly number[];

export interface LiveValueBinding {
  readonly property: string;
  readonly default: LiveControlValue;
}

export type LiveAnalyticOperation =
  | "time.seconds"
  | "time.beats"
  | "time.dt"
  | "time.frame"
  | "output.width"
  | "output.height"
  | "add"
  | "subtract"
  | "multiply"
  | "divide"
  | "min"
  | "max"
  | "less"
  | "equal"
  | "remap"
  | "vec2"
  | "vec3"
  | "vec4"
  | "pow"
  | "tanh";

export type LiveStatefulOperation =
  | "damp"
  | "envelope"
  | "oscillator"
  | "sample_hold"
  | "integrator"
  | "counter"
  | "seq.step";

export type LiveControlExpression =
  | { readonly kind: "literal"; readonly value: LiveControlValue }
  | {
      readonly kind: "property";
      readonly property: string;
      readonly default: LiveControlValue;
    }
  | {
      readonly kind: "operation";
      readonly op: LiveAnalyticOperation;
      readonly inputs: readonly LiveControlExpression[];
    };

export interface LiveExpressionBinding {
  readonly field: string;
  readonly expression: LiveControlExpression;
}

export interface LiveConstantOutput {
  readonly output: string;
  readonly value: LiveValueBinding;
}

export type LiveControlDescriptor =
  | ({
      readonly kind: "control";
      readonly output: string;
    } & (
      | { readonly op: "constant"; readonly value: LiveValueBinding }
      | {
          readonly op: LiveAnalyticOperation;
          readonly inputs: readonly LiveValueBinding[];
        }
      | {
          readonly op: LiveStatefulOperation;
          readonly inputs: readonly LiveValueBinding[];
          readonly stateVersion: number;
        }
    ))
  | {
      readonly kind: "control";
      readonly op: "constant";
      readonly outputs: readonly LiveConstantOutput[];
    }
  | {
      readonly kind: "control";
      readonly op: LiveStatefulOperation;
      readonly inputs: readonly LiveValueBinding[];
      readonly stateVersion: number;
      readonly outputs: readonly string[];
    };

export interface LiveShaderDescriptor {
  readonly kind: "shader";
  readonly module: string;
  readonly output: string;
  readonly textureInputs: Readonly<Record<string, LiveTextureInput>>;
  readonly uniforms: readonly (LiveValueBinding | LiveExpressionBinding)[];
  readonly texture: LiveTextureContract;
  readonly retention: "retained" | "volatile";
  /** True for FrameDelay feedback nodes whose texture inputs break render cycles (section 5.3, 9.4). */
  readonly delayedInputs?: boolean;
  /** Optional structural node property that selects output texture format ("rgba16float" | "rgba8unorm"). */
  readonly formatProperty?: string;
}

export interface LiveCustomShaderDescriptor {
  readonly kind: "custom-shader";
  readonly sourceProperty: string;
  readonly defaultSource?: string;
  readonly output: string;
  readonly textureInputs: Readonly<Record<string, LiveTextureInput>>;
  readonly uniforms: readonly (LiveValueBinding | LiveExpressionBinding)[];
  readonly texture: LiveTextureContract;
  readonly retention: "retained" | "volatile";
}

export interface LiveRenderOutputDescriptor {
  readonly kind: "render-output";
  readonly input: string;
  readonly colorSpace: LiveColorSpace;
}

export type LiveDspKernel =
  | "oscillator"
  | "noise"
  | "gain"
  | "mix"
  | "level-meter"
  | "delay"
  | "block-delay"
  | "sample-player"
  | "biquad.lowpass"
  | "biquad.highpass"
  | "biquad.bandpass"
  | "biquad.notch"
  | "biquad.allpass"
  | "biquad.peaking"
  | "biquad.lowshelf"
  | "biquad.highshelf";

export type LiveAudioSmoothing =
  | { readonly kind: "none" | "ramp" }
  | { readonly kind: "onePole"; readonly timeConstant: number };

export interface LiveAudioValueBinding extends LiveValueBinding {
  readonly smoothing?: LiveAudioSmoothing;
}

export interface LiveAudioExpressionBinding extends LiveExpressionBinding {
  readonly smoothing?: LiveAudioSmoothing;
  readonly initial?: number;
}

export type LiveAudioParameterBinding =
  | LiveAudioValueBinding
  | LiveAudioExpressionBinding;

export interface LiveDspDescriptor {
  readonly kind: "dsp";
  readonly kernel: LiveDspKernel;
  readonly stateVersion: number;
  readonly inputs: readonly string[];
  readonly output: string;
  readonly params: readonly LiveAudioParameterBinding[];
  readonly channels?: "mono" | "stereo";
  readonly delayFrames?: LiveValueBinding;
  readonly bufferInput?: string;
  /** True for BlockDelay feedback kernels whose audio inputs break audio cycles (section 5.3). */
  readonly delayedInputs?: boolean;
}

export interface LiveAudioOutputDescriptor {
  readonly kind: "audio-output";
  readonly input: string;
  readonly sink: "device" | "tap" | "record";
}

export type LiveAnalysisKind = "level" | "spectrum" | "onset";

export interface LiveAnalysisDescriptor {
  readonly kind: "analysis";
  readonly analysis: LiveAnalysisKind;
  readonly input: string;
  readonly output: string;
  readonly windowSize: LiveValueBinding;
  readonly hopSize?: LiveValueBinding;
  readonly mode?: { readonly property: string; readonly default: "rms" | "peak" };
  readonly bandLowHz?: LiveValueBinding;
  readonly bandHighHz?: LiveValueBinding;
  readonly threshold?: LiveValueBinding;
  readonly smoothing?: LiveValueBinding;
}

export type LiveDescriptor =
  | LiveControlDescriptor
  | LiveShaderDescriptor
  | LiveCustomShaderDescriptor
  | LiveRenderOutputDescriptor
  | LiveDspDescriptor
  | LiveAudioOutputDescriptor
  | LiveAnalysisDescriptor;

export type LiveExprInput = LiveControlExpression | LiveControlValue;

function toExpr(input: LiveExprInput): LiveControlExpression {
  if (isRecord(input) && "kind" in input) {
    return input as LiveControlExpression;
  }
  return { kind: "literal", value: input };
}

/**
 * TypeScript builder for declarative control/uniform expressions (section 6.1).
 * Plain numbers, booleans, and numeric tuples are accepted anywhere an
 * expression is expected and lifted to literal nodes.
 */
export const liveExpr = {
  lit(value: LiveControlValue): LiveControlExpression {
    return { kind: "literal", value };
  },
  prop(property: string, defaultValue: LiveControlValue): LiveControlExpression {
    return { kind: "property", property, default: defaultValue };
  },
  op(
    op: LiveAnalyticOperation,
    ...inputs: readonly LiveExprInput[]
  ): LiveControlExpression {
    return { kind: "operation", op, inputs: inputs.map(toExpr) };
  },
  bind(field: string, expression: LiveExprInput): LiveExpressionBinding {
    return { field, expression: toExpr(expression) };
  },
  value(property: string, defaultValue: LiveControlValue): LiveValueBinding {
    return { property, default: defaultValue };
  },
  seconds(): LiveControlExpression {
    return { kind: "operation", op: "time.seconds", inputs: [] };
  },
  beats(): LiveControlExpression {
    return { kind: "operation", op: "time.beats", inputs: [] };
  },
  dt(): LiveControlExpression {
    return { kind: "operation", op: "time.dt", inputs: [] };
  },
  frame(): LiveControlExpression {
    return { kind: "operation", op: "time.frame", inputs: [] };
  },
  outputWidth(): LiveControlExpression {
    return { kind: "operation", op: "output.width", inputs: [] };
  },
  outputHeight(): LiveControlExpression {
    return { kind: "operation", op: "output.height", inputs: [] };
  },
  add(a: LiveExprInput, b: LiveExprInput): LiveControlExpression {
    return liveExpr.op("add", a, b);
  },
  sub(a: LiveExprInput, b: LiveExprInput): LiveControlExpression {
    return liveExpr.op("subtract", a, b);
  },
  mul(a: LiveExprInput, b: LiveExprInput): LiveControlExpression {
    return liveExpr.op("multiply", a, b);
  },
  div(a: LiveExprInput, b: LiveExprInput): LiveControlExpression {
    return liveExpr.op("divide", a, b);
  },
  min(a: LiveExprInput, b: LiveExprInput): LiveControlExpression {
    return liveExpr.op("min", a, b);
  },
  max(a: LiveExprInput, b: LiveExprInput): LiveControlExpression {
    return liveExpr.op("max", a, b);
  },
  clamp(
    value: LiveExprInput,
    low: LiveExprInput,
    high: LiveExprInput
  ): LiveControlExpression {
    return liveExpr.min(liveExpr.max(value, low), high);
  },
  less(a: LiveExprInput, b: LiveExprInput): LiveControlExpression {
    return liveExpr.op("less", a, b);
  },
  equal(a: LiveExprInput, b: LiveExprInput): LiveControlExpression {
    return liveExpr.op("equal", a, b);
  },
  remap(
    value: LiveExprInput,
    inMin: LiveExprInput,
    inMax: LiveExprInput,
    outMin: LiveExprInput,
    outMax: LiveExprInput
  ): LiveControlExpression {
    return liveExpr.op("remap", value, inMin, inMax, outMin, outMax);
  },
  pow(base: LiveExprInput, exponent: LiveExprInput): LiveControlExpression {
    return liveExpr.op("pow", base, exponent);
  },
  tanh(value: LiveExprInput): LiveControlExpression {
    return liveExpr.op("tanh", value);
  },
  vec2(x: LiveExprInput, y: LiveExprInput): LiveControlExpression {
    return liveExpr.op("vec2", x, y);
  },
  vec3(
    x: LiveExprInput,
    y: LiveExprInput,
    z: LiveExprInput
  ): LiveControlExpression {
    return liveExpr.op("vec3", x, y, z);
  },
  vec4(
    x: LiveExprInput,
    y: LiveExprInput,
    z: LiveExprInput,
    w: LiveExprInput
  ): LiveControlExpression {
    return liveExpr.op("vec4", x, y, z, w);
  }
} as const;

/**
 * Collect static `liveDescriptor` declarations from a set of node classes into
 * the `Map<nodeType, LiveDescriptor>` consumed by `compileRealtimeGraph`.
 */
export function collectLiveDescriptors(
  nodes: Iterable<Pick<NodeClass, "nodeType" | "liveDescriptor">>
): Map<string, LiveDescriptor> {
  const descriptors = new Map<string, LiveDescriptor>();
  for (const nodeClass of nodes) {
    if (nodeClass.liveDescriptor) {
      descriptors.set(nodeClass.nodeType, nodeClass.liveDescriptor);
    }
  }
  return descriptors;
}
