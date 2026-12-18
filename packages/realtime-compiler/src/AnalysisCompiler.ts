/**
 * Analysis node lowering for audio-to-render taps and timestamped signal
 * history reads (realtime design 3.3 F20, 5.4, 8 D7h, 10.4).
 */
import type { Edge, NodeDescriptor } from "@nodetool-ai/protocol";
import { compareNames, fail, integer, prepareGraph, values } from "./CompilerSupport.js";
import { PLAN_SCHEMA } from "./generated/PlanSchema.js";
import type { AnalysisDescriptor, AnalysisNode, CompileInput, Session } from "./Types.js";

const VALID_WINDOW_SIZES = new Set([128, 256, 512, 1024, 2048, 4096]);
const VALID_ANALYSIS_KINDS = new Set(["level", "spectrum", "onset"]);
const MAX_ANALYSIS_ENTRIES = PLAN_SCHEMA.properties.analysis.maxItems;

export interface ExtraAudioTapSink {
  readonly node: NodeDescriptor;
  readonly edge: Edge;
}

export interface ResolvedAnalysis {
  readonly signalId: number;
  readonly node: NodeDescriptor;
  readonly descriptor: AnalysisDescriptor;
  readonly audioEdge: Edge;
  readonly windowSize: number;
  readonly hopSize: number;
  readonly mode?: "rms" | "peak";
  readonly bandLowHz?: number;
  readonly bandHighHz?: number;
  readonly threshold?: number;
  readonly smoothing?: number;
}

function readScalar(node: NodeDescriptor, binding: { readonly property: string; readonly default: number | boolean | readonly number[] }): number {
  const vals = values(node, binding);
  if (vals.length !== 1 || !Number.isFinite(vals[0])) {
    fail(node.id, "analysis", `${binding.property} must be a finite scalar`);
  }
  return vals[0];
}

function readStringProperty(node: NodeDescriptor, property: string, fallback: string): string {
  const raw: unknown =
    node.properties && Object.hasOwn(node.properties, property)
      ? node.properties[property]
      : fallback;
  if (typeof raw !== "string") {
    fail(node.id, "analysis", `${property} must be a string`);
  }
  return raw;
}

function resolveAnalysisNode(
  node: NodeDescriptor,
  descriptor: AnalysisDescriptor,
  incoming: ReadonlyMap<string, ReadonlyMap<string, Edge>>,
  session: Session
): Omit<ResolvedAnalysis, "signalId"> {
  if (!VALID_ANALYSIS_KINDS.has(descriptor.analysis)) {
    fail(node.id, "descriptor", `Unsupported analysis kind: ${descriptor.analysis}`);
  }
  if (!descriptor.input || !descriptor.output) {
    fail(node.id, "descriptor", "Analysis descriptor requires nonempty input and output names");
  }
  const inputs = incoming.get(node.id);
  const audioEdge = inputs?.get(descriptor.input);
  if (!audioEdge) {
    fail(node.id, "missing_input", descriptor.input);
  }
  if (inputs && inputs.size !== 1) {
    for (const port of inputs.keys()) {
      if (port !== descriptor.input) {
        fail(node.id, "port", `Analysis node only accepts audio on ${descriptor.input}, not ${port}`);
      }
    }
  }
  if (audioEdge.edge_type === "control") {
    fail(node.id, "unsupported", "Workflow execution-control edges are not audio values");
  }

  const windowSize = readScalar(node, descriptor.windowSize);
  integer(windowSize, 128, 4096, node.id);
  if (!VALID_WINDOW_SIZES.has(windowSize)) {
    fail(node.id, "analysis", "Analysis windowSize must be a power of 2 in [128, 4096]");
  }
  const hopSize = descriptor.hopSize ? readScalar(node, descriptor.hopSize) : session.quantum;
  integer(hopSize, session.quantum, windowSize, node.id);
  if (hopSize % session.quantum !== 0) {
    fail(node.id, "analysis", "Analysis hopSize must be a multiple of the session quantum");
  }

  let mode: "rms" | "peak" | undefined;
  if (descriptor.mode) {
    if (descriptor.analysis !== "level") {
      fail(node.id, "descriptor", "Only level analysis accepts mode");
    }
    const raw = readStringProperty(node, descriptor.mode.property, descriptor.mode.default);
    if (raw !== "rms" && raw !== "peak") {
      fail(node.id, "analysis", `Unsupported level mode: ${raw}`);
    }
    mode = raw;
  }

  const nyquist = session.sampleRate / 2;
  let bandLowHz: number | undefined;
  let bandHighHz: number | undefined;
  if (descriptor.bandLowHz || descriptor.bandHighHz) {
    if (descriptor.analysis !== "spectrum") {
      fail(node.id, "descriptor", "Only spectrum analysis accepts frequency band bounds");
    }
    bandLowHz = descriptor.bandLowHz ? readScalar(node, descriptor.bandLowHz) : 0;
    bandHighHz = descriptor.bandHighHz ? readScalar(node, descriptor.bandHighHz) : nyquist;
    if (bandLowHz < 0 || bandLowHz > nyquist || bandHighHz <= 0 || bandHighHz > nyquist || bandLowHz >= bandHighHz) {
      fail(node.id, "analysis", "Spectrum band must satisfy 0 <= bandLowHz < bandHighHz <= Nyquist");
    }
  }

  let threshold: number | undefined;
  if (descriptor.threshold) {
    if (descriptor.analysis !== "onset") {
      fail(node.id, "descriptor", "Only onset analysis accepts threshold");
    }
    threshold = readScalar(node, descriptor.threshold);
    if (threshold < 0 || threshold > 100) {
      fail(node.id, "analysis", "Onset threshold must be in [0, 100]");
    }
  }

  let smoothing: number | undefined;
  if (descriptor.smoothing) {
    smoothing = readScalar(node, descriptor.smoothing);
    if (smoothing < 0 || smoothing > 0.9999) {
      fail(node.id, "analysis", "Analysis smoothing must be in [0, 0.9999]");
    }
  }

  const resolved: {
    node: NodeDescriptor;
    descriptor: AnalysisDescriptor;
    audioEdge: Edge;
    windowSize: number;
    hopSize: number;
    mode?: "rms" | "peak";
    bandLowHz?: number;
    bandHighHz?: number;
    threshold?: number;
    smoothing?: number;
  } = {
    node,
    descriptor,
    audioEdge,
    windowSize,
    hopSize
  };
  if (mode !== undefined) {
    resolved.mode = mode;
  }
  if (bandLowHz !== undefined) {
    resolved.bandLowHz = bandLowHz;
  }
  if (bandHighHz !== undefined) {
    resolved.bandHighHz = bandHighHz;
  }
  if (threshold !== undefined) {
    resolved.threshold = threshold;
  }
  if (smoothing !== undefined) {
    resolved.smoothing = smoothing;
  }
  return resolved;
}

/**
 * Walks upstream from render outputs to discover any `kind: "analysis"` nodes
 * bridging audio taps into render control values. Rejects raw `dsp` or
 * `audio-output` nodes connected directly to shader/render inputs.
 */
export function collectReachableAnalysis(
  input: CompileInput,
  renderOutputs: readonly string[]
): readonly ResolvedAnalysis[] {
  const { nodes, incoming } = prepareGraph({ ...input, outputs: renderOutputs });
  const { descriptors, session } = input;
  for (const outId of renderOutputs) {
    const outNode = nodes.get(outId);
    const outDesc = outNode && descriptors.get(outNode.type);
    if (!outNode || outDesc?.kind !== "render-output") {
      fail(outId, "outputs", "Expected a render-output descriptor");
    }
  }
  const visited = new Set<string>();
  const pending = [...renderOutputs];
  const found = new Map<string, Omit<ResolvedAnalysis, "signalId">>();

  while (pending.length > 0) {
    const id = pending.pop();
    if (id === undefined || visited.has(id)) {
      continue;
    }
    visited.add(id);
    const node = nodes.get(id);
    if (!node) {
      fail(id, "missing_node", id);
    }
    const descriptor = descriptors.get(node.type);
    if (!descriptor) {
      continue;
    }
    if (descriptor.kind === "dsp" || descriptor.kind === "audio-output") {
      fail(
        id,
        "unsupported",
        "Raw audio connections to shader or render inputs are invalid; connect through an analysis node (Level, Spectrum, Onset)"
      );
    }
    if (descriptor.kind === "analysis") {
      found.set(id, resolveAnalysisNode(node, descriptor, incoming, session));
      // Do not walk upstream into audio DSP nodes from the render region.
      continue;
    }
    for (const edge of incoming.get(id)?.values() ?? []) {
      pending.push(edge.source);
    }
  }

  if (found.size > MAX_ANALYSIS_ENTRIES) {
    fail("$analysis", "limit", `Too many analysis entries (max ${MAX_ANALYSIS_ENTRIES})`);
  }
  return [...found.entries()]
    .sort(([a], [b]) => compareNames(a, b))
    .map(([, resolved], signalId) => ({ ...resolved, signalId }));
}

export function buildAnalysisPlanEntries(
  resolved: readonly ResolvedAnalysis[],
  tapSinkIndexByNode: ReadonlyMap<string, number>
): readonly AnalysisNode[] {
  if (resolved.length > MAX_ANALYSIS_ENTRIES) {
    fail("$analysis", "limit", `Too many analysis entries (max ${MAX_ANALYSIS_ENTRIES})`);
  }
  return resolved.map((entry) => {
    const tap = tapSinkIndexByNode.get(entry.node.id);
    if (tap === undefined) {
      fail(entry.node.id, "analysis_tap", "Missing compiled audio tap sink for analysis node");
    }
    const nodeEntry: {
      id: number;
      node: string;
      tap: number;
      kind: "level" | "spectrum" | "onset";
      windowSize: number;
      hopSize: number;
      mode?: "rms" | "peak";
      bandLowHz?: number;
      bandHighHz?: number;
      threshold?: number;
      smoothing?: number;
    } = {
      id: entry.signalId,
      node: entry.node.id,
      tap,
      kind: entry.descriptor.analysis,
      windowSize: entry.windowSize,
      hopSize: entry.hopSize
    };
    if (entry.mode !== undefined) {
      nodeEntry.mode = entry.mode;
    }
    if (entry.bandLowHz !== undefined) {
      nodeEntry.bandLowHz = entry.bandLowHz;
    }
    if (entry.bandHighHz !== undefined) {
      nodeEntry.bandHighHz = entry.bandHighHz;
    }
    if (entry.threshold !== undefined) {
      nodeEntry.threshold = entry.threshold;
    }
    if (entry.smoothing !== undefined) {
      nodeEntry.smoothing = entry.smoothing;
    }
    return nodeEntry;
  });
}
