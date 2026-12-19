import type { Edge, GraphData, NodeDescriptor } from "@nodetool-ai/protocol";

export type ColorSpace = "linear" | "srgb" | "encoded-sdr" | "data";
export interface TextureContract {
  readonly format: "rgba8unorm" | "rgba16float";
  readonly colorSpace: ColorSpace;
  readonly alpha: "premultiplied" | "straight";
  readonly size: { readonly kind: "session" } | { readonly kind: "fixed"; readonly width: number; readonly height: number } |
    { readonly kind: "input"; readonly input: string; readonly scale: number };
}
export interface TextureInput {
  readonly colorSpace: ColorSpace;
  readonly alpha: "premultiplied" | "straight";
  readonly format?: TextureContract["format"];
  readonly optional?: boolean;
}
export type ControlValue = number | boolean | readonly number[];
export interface ValueBinding { readonly property: string; readonly default: ControlValue; }
export type ControlExpression =
  { readonly kind: "literal"; readonly value: ControlValue } |
  { readonly kind: "property"; readonly property: string; readonly default: ControlValue } |
  { readonly kind: "operation"; readonly op: AnalyticOperation; readonly inputs: readonly ControlExpression[] };
export interface ExpressionBinding { readonly field: string; readonly expression: ControlExpression; }
export type AnalyticOperation = "time.seconds" | "time.beats" | "time.dt" | "time.frame" | "output.width" | "output.height" |
  "add" | "subtract" | "multiply" | "divide" | "min" | "max" | "less" | "equal" | "remap" | "vec2" | "vec3" | "vec4" | "pow" | "tanh";
export type StatefulOperation = "damp" | "envelope" | "oscillator" | "sample_hold" | "integrator" | "counter" | "seq.step";
export interface ConstantOutput { readonly output: string; readonly value: ValueBinding; }
export type ControlDescriptor =
  | ({ readonly kind: "control"; readonly output: string } & (
      | { readonly op: "constant"; readonly value: ValueBinding }
      | { readonly op: AnalyticOperation; readonly inputs: readonly ValueBinding[] }
      | { readonly op: StatefulOperation; readonly inputs: readonly ValueBinding[]; readonly stateVersion: number }
    ))
  | { readonly kind: "control"; readonly op: "constant"; readonly outputs: readonly ConstantOutput[] }
  | { readonly kind: "control"; readonly op: StatefulOperation; readonly inputs: readonly ValueBinding[]; readonly stateVersion: number; readonly outputs: readonly string[] };
export interface ShaderDescriptor {
  readonly kind: "shader";
  readonly module: string;
  readonly output: string;
  readonly textureInputs: Readonly<Record<string, TextureInput>>;
  readonly uniforms: readonly (ValueBinding | ExpressionBinding)[];
  readonly texture: TextureContract;
  readonly retention: "retained" | "volatile";
  readonly delayedInputs?: boolean;
  readonly formatProperty?: string;
}
export interface CustomShaderDescriptor {
  readonly kind: "custom-shader";
  readonly sourceProperty: string;
  readonly defaultSource?: string;
  readonly output: string;
  readonly textureInputs: Readonly<Record<string, TextureInput>>;
  readonly uniforms: readonly (ValueBinding | ExpressionBinding)[];
  readonly texture: TextureContract;
  readonly retention: "retained" | "volatile";
}
export interface RenderOutputDescriptor { readonly kind: "render-output"; readonly input: string; readonly colorSpace: ColorSpace; }
export type DspKernel = "oscillator" | "noise" | "gain" | "mix" | "level-meter" | "delay" | "block-delay" | "sample-player" |
  "biquad.lowpass" | "biquad.highpass" | "biquad.bandpass" | "biquad.notch" | "biquad.allpass" |
  "biquad.peaking" | "biquad.lowshelf" | "biquad.highshelf";
export type AudioSmoothing =
  | { readonly kind: "none" | "ramp" }
  | { readonly kind: "onePole"; readonly timeConstant: number };
export interface AudioValueBinding extends ValueBinding {
  readonly smoothing?: AudioSmoothing;
}
export interface AudioExpressionBinding extends ExpressionBinding {
  readonly smoothing?: AudioSmoothing;
  /** Optional explicit initial float32 smoothing endpoint override for runtime-only expressions. */
  readonly initial?: number;
}
export type AudioParameterBinding = AudioValueBinding | AudioExpressionBinding;
export interface DspDescriptor {
  readonly kind: "dsp";
  readonly kernel: DspKernel;
  readonly stateVersion: number;
  readonly inputs: readonly string[];
  readonly output: string;
  readonly params: readonly AudioParameterBinding[];
  readonly channels?: Session["channels"];
  readonly delayFrames?: ValueBinding;
  readonly bufferInput?: string;
  readonly delayedInputs?: boolean;
}
export interface AudioOutputDescriptor { readonly kind: "audio-output"; readonly input: string; readonly sink: "device" | "tap" | "record"; }
export type AnalysisKind = "level" | "spectrum" | "onset";
export type PlanAnalysisKind = AnalysisKind | "control";
export interface AnalysisDescriptor {
  readonly kind: "analysis";
  readonly analysis: AnalysisKind;
  readonly input: string;
  readonly output: string;
  readonly windowSize: ValueBinding;
  readonly hopSize?: ValueBinding;
  readonly mode?: { readonly property: string; readonly default: "rms" | "peak" };
  readonly bandLowHz?: ValueBinding;
  readonly bandHighHz?: ValueBinding;
  readonly threshold?: ValueBinding;
  readonly smoothing?: ValueBinding;
}
export type LiveDescriptor = ControlDescriptor | ShaderDescriptor | CustomShaderDescriptor | RenderOutputDescriptor | DspDescriptor | AudioOutputDescriptor | AnalysisDescriptor;
export interface Session {
  readonly sampleRate: 44100 | 48000;
  readonly quantum: 128;
  readonly channels: "mono" | "stereo";
  readonly width: number;
  readonly height: number;
  readonly seed: number;
}
export interface BatchTexture { readonly node: string; readonly output: string; readonly texture: TextureContract; }
/** Trusted metadata for prepared planar float32 little-endian PCM, after decoding/resampling. */
export interface BatchPcm {
  readonly node: string;
  readonly output: string;
  readonly sampleRate: Session["sampleRate"];
  readonly channels: Session["channels"];
  readonly frames: number;
  readonly contentHash: string;
}
export interface CompileInput {
  readonly graph: { readonly nodes: Readonly<GraphData["nodes"]>; readonly edges: Readonly<GraphData["edges"]> };
  readonly descriptors: ReadonlyMap<string, LiveDescriptor>;
  readonly outputs: readonly string[];
  readonly session: Session;
  readonly revision: number;
  readonly batchTextures?: readonly BatchTexture[];
  readonly batchPcm?: readonly BatchPcm[];
  /** When true, missing batchTextures/batchPcm boundaries use default pending contracts instead of failing. */
  readonly allowPendingBoundaries?: boolean;
  readonly allocation?: ParameterAllocation;
}
export interface ParameterIdentity { readonly node: string; readonly field: string; readonly slot: number; }
/** Session-owned ledger. Removed identities remain reserved until the session ends. */
export interface ParameterAllocation { readonly entries: readonly ParameterIdentity[]; readonly nextSlot: number; }
export interface StateKey { readonly node: string; readonly kind: "audio" | "control"; readonly key: string; }
export interface PlanParameter extends ParameterIdentity {
  readonly value: number | readonly number[];
  readonly smooth: "none" | "ramp" | "onePole";
  readonly timeConstant?: number;
  readonly sync: "audio" | "immediate" | "synced";
  readonly audioControl?: number;
  /** Render-domain constant register that the param table value replaces each frame. */
  readonly renderConstant?: number;
  /** Audio-domain constant register that the param table value replaces each quantum. */
  readonly audioConstant?: number;
}
export interface AudioNode {
  readonly node: string;
  readonly kernel: DspKernel;
  readonly stateVersion: number;
  readonly in: readonly { readonly node: string; readonly output: number }[];
  readonly out: readonly number[];
  readonly params: readonly number[];
  readonly delayFrames?: number;
  readonly bufferSlot?: string;
}
export interface Diagnostic { readonly node: string; readonly reason: string; readonly detail: string; }
export interface ControlInstruction {
  readonly node: string;
  readonly op: string;
  readonly domain: "render" | "audio";
  readonly out: number;
  readonly in: readonly number[];
  readonly values: readonly number[];
}
export interface RenderPass {
  readonly node: string;
  readonly module: string;
  readonly inputs: Readonly<Record<string, string>>;
  readonly uniforms: readonly number[];
  readonly retention: "retained" | "volatile";
  readonly output: TextureContract;
}
export type CustomShaderUniformType = "f32" | "i32" | "u32" | "vec2f" | "vec3f" | "vec4f";
export interface CustomShaderInputSpec {
  readonly name: string;
  readonly colorSpace: ColorSpace;
  readonly alpha: "premultiplied" | "straight";
  readonly optional?: boolean;
}
export interface CustomShaderUniformField {
  readonly name: string;
  readonly type: CustomShaderUniformType;
  readonly offset: number;
}
export interface CustomShaderSpec {
  readonly module: string;
  readonly node: string;
  readonly source: string;
  readonly wgsl: string;
  readonly vertexEntryPoint: string;
  readonly entryPoint: string;
  readonly sourceLineOffset: number;
  readonly sourceLineCount: number;
  readonly inputs: readonly CustomShaderInputSpec[];
  readonly uniforms: readonly CustomShaderUniformField[];
  readonly uniformSize: number;
}
export type AnalysisNode =
  | {
      readonly id: number;
      readonly node: string;
      readonly tap: number;
      readonly kind: AnalysisKind;
      readonly windowSize: number;
      readonly hopSize?: number;
      readonly mode?: "rms" | "peak";
      readonly bandLowHz?: number;
      readonly bandHighHz?: number;
      readonly threshold?: number;
      readonly smoothing?: number;
    }
  | {
      readonly id: number;
      readonly node: string;
      readonly kind: "control";
      readonly register: number;
      readonly width?: number;
    };
export interface RealtimePlan {
  readonly schemaVersion: 1;
  readonly revision: number;
  readonly session: Session;
  readonly params: readonly PlanParameter[];
  readonly slots: readonly (
    { readonly id: string; readonly kind: "texture"; readonly source: string; readonly output: TextureContract } |
    { readonly id: string; readonly kind: "buffer"; readonly source: string; readonly channels: Session["channels"] }
  )[];
  readonly control: { readonly registers: number; readonly ops: readonly ControlInstruction[]; readonly stateful: readonly (ControlInstruction & { readonly stateVersion: number })[] };
  readonly render: {
    readonly passes: readonly RenderPass[];
    readonly customShaders?: readonly CustomShaderSpec[];
    readonly present?: { readonly source: string; readonly colorSpace: ColorSpace };
  };
  readonly audio: {
    readonly buffers: readonly { readonly id: number; readonly channels: Session["channels"] }[];
    readonly nodes: readonly AudioNode[];
    readonly sinks: readonly { readonly node: string; readonly buffer: number; readonly kind: "device" | "tap" | "record"; readonly subgraphHash: string }[];
  };
  readonly analysis?: readonly AnalysisNode[];
}
export type RenderPlan = RealtimePlan;
export interface BatchBoundary {
  readonly node: string;
  readonly output: string;
  readonly slot: string;
  readonly reason: "no_live_descriptor";
  /** Present when `allowPendingBoundaries` synthesized a provisional boundary before batch completion. */
  readonly pending?: true;
}
/** Non-empty silent planar float32 placeholder satisfying `AudioExecutor::prepare` for a pending buffer slot. */
export interface PendingPcmPlaceholder {
  readonly id: string;
  readonly sampleRate: Session["sampleRate"];
  readonly channels: Session["channels"];
  readonly frames: 1;
  readonly samples: Float32Array;
}
export type LiveDomain = "render" | "audio" | "both";
export type WalkStopReason = "no_live_descriptor";
export interface LiveNodeReport {
  readonly node: string;
  readonly domain: LiveDomain;
  readonly kind: LiveDescriptor["kind"];
}
export interface StoppedNodeReport {
  readonly node: string;
  readonly reason: WalkStopReason;
  readonly detail: string;
  readonly outputs: readonly string[];
  readonly slots: readonly string[];
}
export interface CompileReport {
  readonly liveNodes: readonly LiveNodeReport[];
  readonly stoppedNodes: readonly StoppedNodeReport[];
  readonly batchNodes: readonly string[];
  readonly inactiveNodes: readonly string[];
}
export interface SlotWriteTextureProperties {
  readonly slot: string;
  readonly kind: "texture";
  readonly sourceNode: string;
  readonly sourceOutput: string;
  readonly format: TextureContract["format"];
  readonly colorSpace: TextureContract["colorSpace"];
  readonly alpha: TextureContract["alpha"];
  readonly size: TextureContract["size"];
}
export interface SlotWriteBufferProperties {
  readonly slot: string;
  readonly kind: "buffer" | "stream";
  readonly sourceNode: string;
  readonly sourceOutput: string;
  readonly channels: Session["channels"];
  readonly sampleRate: Session["sampleRate"];
}
export type SlotWriteProperties = SlotWriteTextureProperties | SlotWriteBufferProperties;
export interface BatchRegion {
  readonly id: string;
  readonly slots: readonly string[];
  readonly graph: { readonly nodes: readonly NodeDescriptor[]; readonly edges: readonly Edge[] };
  readonly inputHash: string;
  readonly slotHashes: Readonly<Record<string, string>>;
}
export interface CompileSuccess {
  readonly status: "ok";
  readonly plan: RealtimePlan;
  readonly boundaries: readonly BatchBoundary[];
  readonly batchRegions: readonly BatchRegion[];
  readonly report: CompileReport;
  readonly warnings: readonly Diagnostic[];
  readonly allocation: ParameterAllocation;
  readonly stateKeys: readonly StateKey[];
}
export type CompileResult = CompileSuccess | { readonly status: "error"; readonly diagnostics: readonly Diagnostic[] };
