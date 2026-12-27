import type { Edge, NodeDescriptor } from "@nodetool-ai/protocol";
import { buildAnalysisPlanEntries, collectReachableAnalysis, type ResolvedAnalysis } from "./AnalysisCompiler.js";
import { buildBatchRegionsAndReport, DEFAULT_PENDING_BATCH_TEXTURE } from "./BatchRewrite.js";
import { PLAN_SCHEMA } from "./generated/PlanSchema.js";
import { compareNames, CompileFailure, fail, identity, integer, parameterAllocator, prepareGraph } from "./CompilerSupport.js";
import { createControlCompiler } from "./ControlCompiler.js";
import { buildCustomShaderSpec, STANDARD_CUSTOM_SHADER_UNIFORMS } from "./CustomShader.js";
import { isDelayedShader, resolveShaderOutputContract, validateDelayedShaderDescriptor, validateNoInputSizeCycles } from "./FeedbackSupport.js";
import { compileAudioGraph, compileAudioRegion, type AudioStatefulOutput } from "./compileAudioGraph.js";
import type { AnalysisNode, BatchBoundary, CompileInput, CompileResult, CompileSuccess, CustomShaderSpec, Diagnostic, LiveDescriptor, ParameterAllocation, PlanParameter, RenderPass, RenderPlan, ShaderDescriptor, StateKey, TextureContract } from "./Types.js";

interface SharedControlSignal extends AudioStatefulOutput {
  readonly signalId: number;
}

function copyTexture(texture: TextureContract, node: string): TextureContract {
  if (!PLAN_SCHEMA.properties.render.properties.passes.items.properties.output.properties.format.enum.some((value) => value === texture.format) ||
      !PLAN_SCHEMA.properties.render.properties.present.properties.colorSpace.enum.some((value) => value === texture.colorSpace) ||
      (texture.alpha !== "straight" && texture.alpha !== "premultiplied")) { fail(node, "texture_contract", "Unsupported texture format, alpha or color space"); }
  if (texture.size.kind === "fixed") {
    integer(texture.size.width, 1, 16384, node); integer(texture.size.height, 1, 16384, node);
  } else if (texture.size.kind === "input") {
    if (!texture.size.input || !Number.isFinite(texture.size.scale) || texture.size.scale <= 0 || texture.size.scale > 16) { fail(node, "size", "Invalid input-relative size"); }
  } else if (texture.size.kind !== "session") { fail(node, "size", "Unsupported size rule"); }
  const size: TextureContract["size"] = texture.size.kind === "session" ? { kind: "session" } : texture.size.kind === "fixed"
    ? { kind: "fixed", width: texture.size.width, height: texture.size.height }
    : { kind: "input", input: texture.size.input, scale: texture.size.scale };
  return { format: texture.format, alpha: texture.alpha, colorSpace: texture.colorSpace, size };
}
/** Compile a render region, audio regions or both without host I/O. Unsupported forms reject with graph-node diagnostics. */
export function compileRealtimeGraph(input: CompileInput): CompileResult {
  try {
    const types = new Map(input.graph.nodes.map((node) => [node.id, node.type]));
    const audio = input.outputs.filter((id) => {
      const type = types.get(id); return type !== undefined && input.descriptors.get(type)?.kind === "audio-output";
    });
    if (audio.length === input.outputs.length) { return compileAudioGraph(input); }
    const audioSet = new Set(audio);
    const renderOutputs = input.outputs.filter((id) => !audioSet.has(id));
    if (renderOutputs.length !== 1) { fail(renderOutputs[1] ?? "$graph", "outputs", "A plan has at most one render output"); }
    const reachableAnalysis = collectReachableAnalysis(input, renderOutputs);
    if (audio.length === 0 && reachableAnalysis.length === 0) { return compile(input); }
    return compileMixed(input, audio, renderOutputs, reachableAnalysis);
  }
  catch (error) {
    if (error instanceof CompileFailure) { return { status: "error", diagnostics: [error.diagnostic] }; }
    throw error;
  }
}
// RT-F47 / section 5.4: each domain lowers its own analytic control region. A stateful
// control read by both audio and render runs once in the audio domain, publishes its
// value to SignalHistory (analysis kind="control"), is read via signal.read on the render
// side, and promotes its feeding audio params to sync="synced" (WP22).
function collectSharedStatefulControls(
  input: CompileInput,
  renderOutputs: readonly string[],
  audioStatefulOutputs: ReadonlyMap<string, AudioStatefulOutput>,
  startSignalId: number
): readonly SharedControlSignal[] {
  if (audioStatefulOutputs.size === 0) { return []; }
  const { nodes, incoming } = prepareGraph({ ...input, outputs: renderOutputs });
  const visited = new Set<string>();
  const pending = [...renderOutputs];
  const shared = new Set<string>();
  while (pending.length > 0) {
    const id = pending.pop();
    if (id === undefined || visited.has(id)) { continue; }
    visited.add(id);
    const node = nodes.get(id);
    if (!node) { continue; }
    const descriptor = input.descriptors.get(node.type);
    if (!descriptor || descriptor.kind === "analysis" || descriptor.kind === "dsp" || descriptor.kind === "audio-output") {
      continue;
    }
    if (audioStatefulOutputs.has(id)) {
      shared.add(id);
      continue;
    }
    for (const edge of incoming.get(id)?.values() ?? []) {
      pending.push(edge.source);
    }
  }
  return [...shared]
    .sort(compareNames)
    .map((id, idx) => {
      const info = audioStatefulOutputs.get(id);
      if (!info) { return fail(id, "analysis", "Missing audio stateful output metadata"); }
      return { ...info, signalId: startSignalId + idx };
    });
}

function collectFeedingAudioRegisters(
  audioControl: RenderPlan["control"],
  rootRegisters: readonly number[]
): ReadonlySet<number> {
  const byOut = new Map<number, readonly number[]>();
  for (const op of audioControl.ops) {
    if (op.domain === "audio") { byOut.set(op.out, op.in); }
  }
  for (const op of audioControl.stateful) {
    if (op.domain === "audio") { byOut.set(op.out, op.in); }
  }
  const visited = new Set<number>();
  const pending = [...rootRegisters];
  while (pending.length > 0) {
    const reg = pending.pop();
    if (reg === undefined || visited.has(reg)) { continue; }
    visited.add(reg);
    for (const inputReg of byOut.get(reg) ?? []) {
      pending.push(inputReg);
    }
  }
  return visited;
}

function compileMixed(
  input: CompileInput,
  audioOutputs: readonly string[],
  renderOutputs: readonly string[],
  reachableAnalysis: readonly ResolvedAnalysis[]
): CompileSuccess {
  // Both regions draw from one session ledger. Audio allocates first, so render edits never move audio slots.
  const extraTaps = reachableAnalysis.map((entry) => ({ node: entry.node, edge: entry.audioEdge }));
  const audio = compileAudioRegion({ ...input, outputs: audioOutputs }, extraTaps);
  const analysisByNode = new Map(reachableAnalysis.map((entry) => [entry.node.id, entry]));
  const sharedControls = collectSharedStatefulControls(
    input,
    renderOutputs,
    audio.statefulOutputs,
    reachableAnalysis.length
  );
  if (reachableAnalysis.length + sharedControls.length > PLAN_SCHEMA.properties.analysis.maxItems) {
    fail("$analysis", "limit", `Too many analysis entries (max ${PLAN_SCHEMA.properties.analysis.maxItems})`);
  }
  const sharedControlByNode = new Map(sharedControls.map((entry) => [entry.node, entry]));
  const render = compileRenderRegion(
    { ...input, outputs: renderOutputs, allocation: audio.allocation },
    analysisByNode,
    sharedControlByNode
  );
  const audioStateful = new Set(audio.plan.control.stateful.map((op) => op.node));
  const shared = render.plan.control.stateful.find((op) => audioStateful.has(op.node));
  if (shared) { fail(shared.node, "stateful_domain", "A stateful control cannot execute in both domains"); }
  const slots = new Map<string, RenderPlan["slots"][number]>(render.plan.slots.map((slot) => [slot.id, slot]));
  const pcmSources = new Map(audio.boundaries.map((boundary) => [boundary.slot, boundary.node]));
  for (const slot of audio.plan.slots) {
    if (slots.has(slot.id)) { fail(pcmSources.get(slot.id) ?? slot.id, "identity_collision", `${slot.id} is both a texture and a PCM boundary`); }
    slots.set(slot.id, slot);
  }
  const control = {
    registers: Math.max(render.plan.control.registers, audio.plan.control.registers),
    ops: [...render.plan.control.ops, ...audio.plan.control.ops],
    stateful: [...render.plan.control.stateful, ...audio.plan.control.stateful]
  };
  const controlLimits = PLAN_SCHEMA.properties.control.properties;
  if (control.ops.length > controlLimits.ops.maxItems) { fail("$control", "limit", "Too many control operations"); }
  if (control.stateful.length > controlLimits.stateful.maxItems) { fail("$control", "limit", "Too many stateful control operations"); }
  // Section 5.4 & 11.1: a property read by both domains OR feeding a shared stateful
  // control gets the Synced policy.
  const syncedAudioRegisters = sharedControls.length > 0
    ? collectFeedingAudioRegisters(audio.plan.control, sharedControls.map((c) => c.register))
    : new Set<number>();
  const params = new Map<string, PlanParameter>(
    audio.plan.params.map((param) => {
      const promoteSynced =
        param.audioConstant !== undefined && syncedAudioRegisters.has(param.audioConstant);
      const effective: PlanParameter = promoteSynced ? { ...param, sync: "synced" } : param;
      return [identity(param.node, param.field), effective];
    })
  );
  for (const param of render.plan.params) {
    const key = identity(param.node, param.field); const sharedParam = params.get(key);
    params.set(key, sharedParam ? { ...sharedParam, sync: "synced", renderConstant: param.renderConstant } : param);
  }
  if (params.size > PLAN_SCHEMA.properties.params.maxItems) { fail("$params", "limit", "Too many plan parameters"); }
  if (slots.size > PLAN_SCHEMA.properties.slots.maxItems) { fail("$slots", "limit", "Too many boundary slots"); }
  const tapEntries = reachableAnalysis.length > 0
    ? buildAnalysisPlanEntries(reachableAnalysis, audio.tapSinkIndices)
    : [];
  const controlEntries: AnalysisNode[] = sharedControls.map((entry) => ({
    id: entry.signalId,
    node: entry.node,
    kind: "control",
    register: entry.register,
    width: entry.width
  }));
  const allAnalysis: readonly AnalysisNode[] = [...tapEntries, ...controlEntries];
  const basePlan: RenderPlan = {
    ...audio.plan,
    params: [...params.values()].sort((a, b) => a.slot - b.slot),
    slots: [...slots.values()].sort((a, b) => compareNames(a.id, b.id)),
    control,
    render: render.plan.render
  };
  const plan: RenderPlan = allAnalysis.length > 0 ? { ...basePlan, analysis: allAnalysis } : basePlan;
  const boundaries = [...render.boundaries, ...audio.boundaries].sort((a, b) => compareNames(a.slot, b.slot));
  const { batchRegions, report } = buildBatchRegionsAndReport({
    input,
    nodes: render.nodes,
    plan,
    boundaries,
    renderLiveNodes: render.liveNodes,
    audioLiveNodes: audio.liveNodes
  });
  return { status: "ok", plan, boundaries, batchRegions, report,
    warnings: [...render.warnings], allocation: render.allocation, stateKeys: [...render.stateKeys, ...audio.stateKeys] };
}
interface RenderRegionResult {
  readonly plan: RenderPlan;
  readonly boundaries: readonly BatchBoundary[];
  readonly warnings: readonly Diagnostic[];
  readonly allocation: ParameterAllocation;
  readonly stateKeys: readonly StateKey[];
  readonly nodes: ReadonlyMap<string, NodeDescriptor>;
  readonly liveNodes: ReadonlySet<string>;
}
function compile(input: CompileInput): CompileSuccess {
  const region = compileRenderRegion(input);
  const { batchRegions, report } = buildBatchRegionsAndReport({
    input,
    nodes: region.nodes,
    plan: region.plan,
    boundaries: region.boundaries,
    renderLiveNodes: region.liveNodes,
    audioLiveNodes: new Set()
  });
  return {
    status: "ok",
    plan: region.plan,
    boundaries: region.boundaries,
    batchRegions,
    report,
    warnings: region.warnings,
    allocation: region.allocation,
    stateKeys: region.stateKeys
  };
}
function compileRenderRegion(
  input: CompileInput,
  analysisByNode: ReadonlyMap<string, ResolvedAnalysis> = new Map(),
  sharedControlByNode: ReadonlyMap<string, SharedControlSignal> = new Map()
): RenderRegionResult {
  const { descriptors, session } = input;
  const { nodes, incoming } = prepareGraph(input);
  const allocation = parameterAllocator(input.allocation);
  const controls = createControlCompiler("render", input, nodes, incoming);
  const sink = nodes.get(input.outputs[0]);
  const sinkDescriptor = sink && descriptors.get(sink.type);
  if (!sink || sinkDescriptor?.kind !== "render-output") { fail(input.outputs[0], "outputs", "Expected a render-output descriptor"); }
  if (!PLAN_SCHEMA.properties.render.properties.present.properties.colorSpace.enum.some((value) => value === sinkDescriptor.colorSpace)) { fail(sink.id, "color_space", "Invalid presentation color space"); }
  const sinkEdge = incoming.get(sink.id)?.get(sinkDescriptor.input);
  if (!sinkEdge) { fail(sink.id, "missing_input", sinkDescriptor.input); }
  const live = new Set<string>();
  const pending = [sink.id];
  while (pending.length) {
    const id = pending.pop();
    if (id === undefined || live.has(id)) { continue; }
    const node = nodes.get(id);
    if (!node) { fail(id, "missing_node", id); }
    const descriptor = descriptors.get(node.type);
    if (!descriptor) { continue; }
    if (descriptor.kind === "dsp" || descriptor.kind === "audio-output") {
      fail(id, "unsupported", "Raw audio connections to shader or render inputs are invalid; connect through an analysis node (Level, Spectrum, Onset)");
    }
    if (descriptor.kind === "shader") { validateDelayedShaderDescriptor(id, descriptor); }
    live.add(id);
    if (descriptor.kind === "analysis" || sharedControlByNode.has(id)) {
      // Analysis nodes and shared audio-domain stateful controls cross into
      // render via SignalHistory; their upstream edges belong to the audio region.
      continue;
    }
    const allowed = descriptor.kind === "render-output" ? [descriptor.input] : controls.inputPorts(descriptor, id);
    const names = new Set(allowed);
    if (names.size !== allowed.length) { fail(id, "descriptor", "Descriptor input names overlap"); }
    for (const [port, edge] of incoming.get(id) ?? []) {
      if (!names.has(port)) { fail(id, "port", port); }
      if (edge.edge_type === "control") { fail(id, "unsupported", "Workflow execution-control edges are not live values"); }
      pending.push(edge.source);
    }
  }
  const indegree = new Map<string, number>(); const consumers = new Map<string, string[]>();
  for (const id of [...live].sort()) { indegree.set(id, 0); consumers.set(id, []); }
  for (const id of indegree.keys()) {
    const node = nodes.get(id);
    const descriptor = node ? descriptors.get(node.type) : undefined;
    if (descriptor?.kind === "analysis" || sharedControlByNode.has(id)) { continue; }
    const delayedTexturePorts = isDelayedShader(descriptor) ? new Set(Object.keys(descriptor.textureInputs)) : undefined;
    for (const [port, edge] of incoming.get(id) ?? []) {
      if (delayedTexturePorts?.has(port)) { continue; }
      if (live.has(edge.source)) {
        indegree.set(id, (indegree.get(id) ?? 0) + 1); consumers.get(edge.source)?.push(id);
      }
    }
  }
  for (const targets of consumers.values()) { targets.sort(compareNames); }
  const queue = [...indegree.keys()].filter((id) => indegree.get(id) === 0); const ordered: string[] = [];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const id = queue[cursor]; ordered.push(id);
    for (const target of consumers.get(id) ?? []) {
      const count = (indegree.get(target) ?? 0) - 1; indegree.set(target, count);
      if (count === 0) { queue.push(target); }
    }
  }
  if (ordered.length !== live.size) { fail([...indegree.keys()].find((id) => (indegree.get(id) ?? 0) > 0) ?? sink.id, "cycle", "Live render cycle must pass through a FrameDelay node"); }
  const passes: RenderPass[] = []; const customShaders: CustomShaderSpec[] = []; const slots: Array<RenderPlan["slots"][number]> = [];
  const boundaries: BatchBoundary[] = []; const warnings: Diagnostic[] = [];
  const textures = new Map<string, { id: string; contract: TextureContract; retained: boolean; signalDriven?: boolean }>();
  const alphaConversions = new Map<string, { id: string; contract: TextureContract; retained: boolean; signalDriven?: boolean }>();
  const batch = new Map<string, TextureContract>();
  for (const entry of input.batchTextures ?? []) {
    const key = identity(entry.node, entry.output);
    if (batch.has(key)) { fail(entry.node, "duplicate_slot", entry.output); }
    batch.set(key, entry.texture);
  }
  const pendingFormats = new Map<string, Set<TextureContract["format"]>>();
  if (input.allowPendingBoundaries) {
    for (const id of ordered) {
      const node = nodes.get(id);
      const descriptor = node ? descriptors.get(node.type) : undefined;
      if (!node || (descriptor?.kind !== "shader" && descriptor?.kind !== "custom-shader")) { continue; }
      for (const [port, contract] of Object.entries(descriptor.textureInputs)) {
        if (!contract.format) { continue; }
        const edge = incoming.get(id)?.get(port);
        if (!edge) { continue; }
        const source = nodes.get(edge.source);
        if (!source || descriptors.has(source.type)) { continue; }
        const key = identity(edge.source, edge.sourceHandle);
        if (batch.has(key)) { continue; }
        const formats = pendingFormats.get(key) ?? new Set<TextureContract["format"]>();
        formats.add(contract.format);
        pendingFormats.set(key, formats);
      }
    }
  }
  function synthetic(kind: string, node: string, field: string): string {
    const id = `@${kind}:${encodeURIComponent(node)}:${encodeURIComponent(field)}`;
    if (nodes.has(id)) { fail(node, "identity_collision", id); }
    return id;
  }
  function texture(edge: Edge): { id: string; contract: TextureContract; retained: boolean; signalDriven?: boolean } {
    const key = identity(edge.source, edge.sourceHandle); const existing = textures.get(key);
    if (existing) { return existing; }
    const source = nodes.get(edge.source);
    if (!source || descriptors.has(source.type)) { return fail(edge.target, "kind", `No texture output ${key}`); }
    let contract = batch.get(key);
    let isPending = false;
    if (!contract) {
      if (!input.allowPendingBoundaries) { return fail(edge.source, "boundary_contract", `Supply the batch texture contract for ${edge.sourceHandle}`); }
      isPending = true;
      const requiredFormats = pendingFormats.get(key);
      if (requiredFormats?.size === 1) {
        const [derivedFormat] = requiredFormats;
        contract = { ...DEFAULT_PENDING_BATCH_TEXTURE, format: derivedFormat };
      } else {
        contract = DEFAULT_PENDING_BATCH_TEXTURE;
      }
    }
    if (contract.size.kind === "input") { fail(edge.source, "boundary_contract", "Batch textures require session or fixed dimensions"); }
    const result = { id: synthetic("slot", edge.source, edge.sourceHandle), contract: copyTexture(contract, edge.source), retained: true };
    textures.set(key, result);
    slots.push({ id: result.id, kind: "texture", source: key, output: result.contract });
    const boundary: BatchBoundary = isPending
      ? { node: edge.source, output: edge.sourceHandle, slot: result.id, reason: "no_live_descriptor", pending: true }
      : { node: edge.source, output: edge.sourceHandle, slot: result.id, reason: "no_live_descriptor" };
    boundaries.push(boundary);
    return result;
  }
  // RT-D3: lower the catalog's alpha conversions explicitly into IR. A source has one alpha mode,
  // so its consumers share one conversion.
  function convertAlpha(
    edge: Edge,
    source: { id: string; contract: TextureContract; retained: boolean; signalDriven?: boolean },
    alpha: TextureContract["alpha"]
  ) {
    const existing = alphaConversions.get(source.id);
    if (existing) { return existing; }
    const id = synthetic(alpha === "premultiplied" ? "alpha" : "alpha-straight", edge.source, edge.sourceHandle);
    const contract: TextureContract = { ...source.contract, alpha, size: { kind: "input", input: "source", scale: 1 } };
    const module = alpha === "premultiplied" ? "alpha.straightToPremul@1" : "alpha.premulToStraight@1";
    passes.push({ node: id, module, inputs: { source: source.id }, uniforms: [], retention: source.retained ? "retained" : "volatile", output: contract });
    const result = { id, contract, retained: source.retained, signalDriven: source.signalDriven };
    alphaConversions.set(source.id, result); return result;
  }
  const deferredDelayedPasses: Array<{ id: string; passIndex: number; descriptor: ShaderDescriptor; output: TextureContract }> = [];
  for (const id of ordered) {
    const node = nodes.get(id); if (!node) { fail(id, "missing_node", id); }
    const descriptor: LiveDescriptor | undefined = descriptors.get(node.type);
    if (!descriptor) { fail(id, "descriptor", node.type); }
    if (descriptor.kind === "render-output") {
      if (id !== sink.id) { fail(id, "outputs", "A render sink cannot feed another node"); }
      continue;
    }
    if (descriptor.kind === "analysis") {
      const resolved = analysisByNode.get(id);
      if (!resolved) { fail(id, "analysis", "Analysis node was not resolved for signal history"); }
      controls.lowerSignalRead(id, [descriptor.output], resolved.signalId, 1);
    } else if (sharedControlByNode.has(id)) {
      const sharedControl = sharedControlByNode.get(id);
      if (!sharedControl) { fail(id, "analysis", "Missing shared control signal binding"); }
      controls.lowerSignalRead(id, sharedControl.outputPorts, sharedControl.signalId, sharedControl.width);
    } else if (descriptor.kind === "control") {
      controls.lower(node, descriptor);
    } else if (descriptor.kind === "shader" || descriptor.kind === "custom-shader") {
      if ((descriptor.kind === "shader" && !descriptor.module) || descriptor.texture.alpha !== "premultiplied" || !["retained", "volatile"].includes(descriptor.retention)) { fail(id, "descriptor", "Invalid shader descriptor"); }
      if (descriptor.kind === "shader" && descriptor.delayedInputs && descriptor.retention !== "volatile") { fail(id, "retention", "Feedback passes must be volatile"); }
      const output = copyTexture(descriptor.kind === "shader" ? resolveShaderOutputContract(node, descriptor) : descriptor.texture, id);
      if (descriptor.kind === "shader" && descriptor.delayedInputs) {
        const uniforms = descriptor.uniforms.map((field) => controls.uniform(node, field).index);
        const passIndex = passes.length;
        passes.push({ node: id, module: descriptor.module, inputs: {}, uniforms, retention: descriptor.retention, output });
        textures.set(identity(id, descriptor.output), { id, contract: output, retained: false });
        deferredDelayedPasses.push({ id, passIndex, descriptor, output });
        continue;
      }
      const inputs = new Map<string, string>();
      let allInputsRetained = true;
      let inputSignalDriven = false;
      for (const [port, contract] of Object.entries(descriptor.textureInputs).sort(([a], [b]) => compareNames(a, b))) {
        const edge = incoming.get(id)?.get(port);
        if (!edge) { if (contract.optional) { continue; } return fail(id, "missing_input", port); }
        let source = texture(edge);
        if (contract.format && source.contract.format !== contract.format) { fail(id, "format", port); }
        // The conversion pass keeps the source format. The catalog has both storage formats.
        if (source.contract.alpha !== contract.alpha) { source = convertAlpha(edge, source, contract.alpha); }
        if (!source.retained) { allInputsRetained = false; }
        if (source.signalDriven) { inputSignalDriven = true; }
        if (source.contract.colorSpace !== contract.colorSpace) { warnings.push({ node: id, reason: "color_space", detail: port }); }
        inputs.set(port, source.id);
      }
      if (output.size.kind === "input" && !inputs.has(output.size.input)) { fail(id, "size", output.size.input); }
      if (descriptor.kind === "custom-shader") {
        if (customShaders.length >= PLAN_SCHEMA.properties.render.properties.customShaders.maxItems) {
          fail(id, "limit", `Custom shader count exceeds schema limit (${PLAN_SCHEMA.properties.render.properties.customShaders.maxItems})`);
        }
        const allUniformBindings = [...STANDARD_CUSTOM_SHADER_UNIFORMS, ...descriptor.uniforms];
        const loweredUniforms = allUniformBindings.map((field) => {
          const lowered = controls.uniform(node, field);
          return { binding: field, index: lowered.index, width: lowered.width };
        });
        const uniformIndices = loweredUniforms.map((entry) => entry.index);
        // Section 9.4: any pass reading a signal history or downstream of a feedback/volatile pass is volatile.
        const signalDriven = inputSignalDriven || uniformIndices.some((reg) => controls.isSignalVolatile(reg));
        const effectiveRetention: "retained" | "volatile" =
          descriptor.retention === "retained" && allInputsRetained && !signalDriven ? "retained" : "volatile";
        const customSpec = buildCustomShaderSpec(node, descriptor, loweredUniforms);
        customShaders.push(customSpec);
        passes.push({ node: id, module: customSpec.module, inputs: Object.fromEntries(inputs), uniforms: uniformIndices, retention: effectiveRetention, output });
        textures.set(identity(id, descriptor.output), { id, contract: output, retained: effectiveRetention === "retained", signalDriven });
      } else {
        const uniforms = descriptor.uniforms.map((field) =>
          controls.uniform(node, field).index);
        // Section 9.4: any pass reading a signal history or downstream of a feedback/volatile pass is volatile.
        const signalDriven = inputSignalDriven || uniforms.some((reg) => controls.isSignalVolatile(reg));
        const effectiveRetention: "retained" | "volatile" =
          descriptor.retention === "retained" && allInputsRetained && !signalDriven ? "retained" : "volatile";
        passes.push({ node: id, module: descriptor.module, inputs: Object.fromEntries(inputs), uniforms, retention: effectiveRetention, output });
        textures.set(identity(id, descriptor.output), { id, contract: output, retained: effectiveRetention === "retained", signalDriven });
      }
    } else { fail(id, "unsupported", "Raw audio connections to shader or render inputs are invalid; connect through an analysis node (Level, Spectrum, Onset)"); }
  }
  // Resolve delayed feedback pass inputs after all regular passes are lowered so cyclic references find their producers.
  for (const entry of deferredDelayedPasses) {
    const inputs = new Map<string, string>();
    for (const [port, contract] of Object.entries(entry.descriptor.textureInputs).sort(([a], [b]) => compareNames(a, b))) {
      const edge = incoming.get(entry.id)?.get(port);
      if (!edge) { if (contract.optional) { continue; } return fail(entry.id, "missing_input", port); }
      let source = texture(edge);
      if (contract.format && source.contract.format !== contract.format) { fail(entry.id, "format", port); }
      if (source.contract.alpha !== contract.alpha) { source = convertAlpha(edge, source, contract.alpha); }
      if (source.contract.colorSpace !== contract.colorSpace) { warnings.push({ node: entry.id, reason: "color_space", detail: port }); }
      inputs.set(port, source.id);
    }
    if (entry.output.size.kind === "input" && !inputs.has(entry.output.size.input)) { fail(entry.id, "size", entry.output.size.input); }
    passes[entry.passIndex] = { ...passes[entry.passIndex], inputs: Object.fromEntries(inputs) };
  }
  if (deferredDelayedPasses.length > 0) {
    validateNoInputSizeCycles(passes);
  }
  const presented = texture(sinkEdge);
  const renderSection: RenderPlan["render"] = customShaders.length > 0
    ? { passes, customShaders, present: { source: presented.id, colorSpace: sinkDescriptor.colorSpace } }
    : { passes, present: { source: presented.id, colorSpace: sinkDescriptor.colorSpace } };
  const plan: RenderPlan = { schemaVersion: PLAN_SCHEMA.properties.schemaVersion.const, revision: input.revision,
    session: { sampleRate: session.sampleRate, quantum: session.quantum, channels: session.channels, width: session.width, height: session.height, seed: session.seed }, params: controls.params(allocation).sort((a, b) => a.slot - b.slot),
    slots: slots.sort((a, b) => compareNames(a.id, b.id)), control: controls.program(),
    render: renderSection, audio: { buffers: [], nodes: [], sinks: [] } };
  const stateKeys = controls.stateKeys();
  return { plan, boundaries: boundaries.sort((a, b) => compareNames(a.slot, b.slot)), warnings, allocation: allocation.snapshot(), stateKeys, nodes, liveNodes: live };
}
