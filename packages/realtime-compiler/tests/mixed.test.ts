import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { compileRealtimeGraph, PLAN_SCHEMA } from "../src/index.js";
import type { CompileInput } from "../src/index.js";
import { mixedFixture } from "./fixtures/MixedGraph.js";
import { texture } from "./fixtures/RenderGraph.js";

const validate = new Ajv2020({ strict: true }).compile(PLAN_SCHEMA);
function success(input = mixedFixture()) {
  const result = compileRealtimeGraph(input);
  if (result.status !== "ok") { throw new Error(JSON.stringify(result.diagnostics)); }
  expect(validate(result.plan), JSON.stringify(validate.errors)).toBe(true);
  return result;
}
function rejected(input: CompileInput, reason: string, node?: string) {
  expect(compileRealtimeGraph(input)).toMatchObject({ status: "error", diagnostics: [{ reason, ...(node ? { node } : {}) }] });
}
function only(input: CompileInput, outputs: string[]) {
  return success({ ...input, outputs });
}
function withProperty(input: CompileInput, id: string, properties: Record<string, unknown>): CompileInput {
  return { ...input, graph: { ...input.graph, nodes: input.graph.nodes.map((node) => node.id === id ? { ...node, properties } : node) } };
}

describe("mixed audio/render plans", () => {
  it("stores one plan with a render region, an audio region and an analytic control in both domains", async () => {
    const input = mixedFixture(); const result = success(input);
    await expect(JSON.stringify(result.plan, null, 2) + "\n").toMatchFileSnapshot("fixtures/mixed-plan.json");
    const level = result.plan.control.ops.filter((op) => op.node === "level");
    expect(level.map((op) => op.domain).sort()).toEqual(["audio", "render"]);
    expect(level.every((op) => op.op === "constant" && op.values[0] === 0.5)).toBe(true);
    const audioLevel = level.find((op) => op.domain === "audio");
    expect(result.plan.params.find((param) => param.node === "gain")).toMatchObject({ audioControl: audioLevel?.out, sync: "audio" });
    expect(result.plan.control.stateful).toEqual([expect.objectContaining({ node: "damp", domain: "render" })]);
    expect(result.plan.render.passes.map((pass) => pass.node)).toEqual(["solid", "invert"]);
    expect(result.plan.audio.sinks.map((sink) => sink.node)).toEqual(["audio-out"]);
    expect(result.stateKeys.map((key) => key.node).sort()).toEqual(["damp", "gain", "tone"]);
  });
  it("matches the single-domain compilations of each region", () => {
    const input = mixedFixture(); const mixed = success(input);
    const render = only(input, ["out"]); const audio = only(input, ["audio-out"]);
    expect(mixed.plan.render).toEqual(render.plan.render);
    expect(mixed.plan.audio).toEqual(audio.plan.audio);
    // A property both regions read is one synced param. The others keep their region's policy.
    const strip = ({ slot: _slot, renderConstant: _render, audioConstant: _audio, sync: _sync, ...rest }: typeof mixed.plan.params[number]) => rest;
    expect(mixed.plan.params.filter((param) => param.sync !== "immediate").map(strip)).toEqual(audio.plan.params.map(strip));
    const byName = (a: { node: string; field: string }, b: { node: string; field: string }) => `${a.node}.${a.field}` < `${b.node}.${b.field}` ? -1 : 1;
    expect(mixed.plan.params.filter((param) => param.renderConstant !== undefined).map(strip).sort(byName)).toEqual(render.plan.params.map(strip).sort(byName));
    expect(mixed.plan.params.filter((param) => param.sync === "synced").map((param) => [param.node, param.field])).toEqual([["level", "value"]]);
    for (const param of mixed.plan.params) {
      expect(param.renderConstant).toBe(render.plan.params.find((other) => other.node === param.node && other.field === param.field)?.renderConstant);
      expect(param.audioConstant).toBe(audio.plan.params.find((other) => other.node === param.node && other.field === param.field)?.audioConstant);
    }
    expect(mixed.plan.control.ops.filter((op) => op.domain === "render")).toEqual(render.plan.control.ops);
    expect(mixed.plan.control.ops.filter((op) => op.domain === "audio")).toEqual(audio.plan.control.ops);
    expect(mixed.plan.control.registers).toBe(Math.max(render.plan.control.registers, audio.plan.control.registers));
  });
  it("is invariant to node, edge and output ordering", () => {
    const input = mixedFixture(); const first = success(input);
    const shuffled = { ...input, outputs: [...input.outputs].reverse(),
      graph: { nodes: [...input.graph.nodes].reverse(), edges: [...input.graph.edges].reverse() } };
    expect(success(shuffled)).toEqual(first);
  });
  it("keeps the audio region's identity when only the render region changes", () => {
    const input = mixedFixture(); const first = success(input);
    const edited = success({ ...withProperty(input, "color", { g: 1 }), allocation: first.allocation });
    expect(edited.plan.control.ops).not.toEqual(first.plan.control.ops);
    expect(edited.plan.control.ops.filter((op) => op.domain === "audio")).toEqual(first.plan.control.ops.filter((op) => op.domain === "audio"));
    expect(edited.plan.audio).toEqual(first.plan.audio);
    expect(edited.plan.params.filter((param) => param.sync !== "immediate")).toEqual(first.plan.params.filter((param) => param.sync !== "immediate"));
    expect(edited.plan.params.find((param) => param.node === "color" && param.field === "g")?.value).toBe(1);
    expect(edited.allocation).toEqual(first.allocation); expect(edited.stateKeys).toEqual(first.stateKeys);
    const shared = success({ ...withProperty(input, "level", { value: 0.25 }), allocation: first.allocation });
    expect(shared.plan.audio.sinks[0].subgraphHash).not.toBe(first.plan.audio.sinks[0].subgraphHash);
    expect(shared.plan.control.ops.filter((op) => op.node === "level").map((op) => op.values)).toEqual([[0.25], [0.25]]);
    expect(shared.allocation).toEqual(first.allocation); expect(shared.stateKeys).toEqual(first.stateKeys);
  });
  it("places a time source in both domains", () => {
    const result = success(mixedFixture("time"));
    expect(result.plan.control.ops.filter((op) => op.node === "level").map((op) => [op.op, op.domain]).sort())
      .toEqual([["time.seconds", "audio"], ["time.seconds", "render"]]);
  });
  it("places a stateful control in the one domain that reads it", () => {
    const input = mixedFixture("damp");
    const audioOnly = { ...input, graph: { ...input.graph, edges: input.graph.edges.filter((edge) => !(edge.source === "level" && edge.target === "invert")) } };
    expect(success(audioOnly).plan.control.stateful.map((op) => [op.node, op.domain]).sort())
      .toEqual([["damp", "render"], ["level", "audio"]]);
    const renderOnly = { ...input, graph: { ...input.graph, edges: input.graph.edges.filter((edge) => !(edge.source === "level" && edge.target === "gain")) } };
    expect(success(renderOnly).plan.control.stateful.map((op) => [op.node, op.domain]).sort())
      .toEqual([["damp", "render"], ["level", "render"]]);
  });
  it("lowers a stateful control read by both domains once in audio, publishes via SignalHistory and syncs feeding params (section 5.4)", () => {
    const direct = success(mixedFixture("damp"));
    expect(direct.plan.control.stateful.filter((op) => op.node === "level")).toEqual([
      expect.objectContaining({ node: "level", domain: "audio", op: "damp" })
    ]);
    const directSig = direct.plan.analysis?.find((a) => a.node === "level");
    expect(directSig).toMatchObject({ kind: "control", node: "level", width: 1 });
    expect(direct.plan.control.ops).toContainEqual(
      expect.objectContaining({ node: "level", op: "signal.read", domain: "render", values: [directSig?.id] })
    );
    expect(direct.plan.render.passes.find((pass) => pass.node === "invert")?.retention).toBe("volatile");
    for (const param of direct.plan.params.filter((p) => p.node === "level")) {
      expect(param.sync).toBe("synced");
    }

    const input = mixedFixture(); const descriptors = new Map(input.descriptors);
    descriptors.set("scale", { kind: "control", op: "multiply", output: "value", inputs: [{ property: "left", default: 1 }, { property: "right", default: 1 }] });
    const graph = { nodes: [...input.graph.nodes, { id: "scale", type: "scale" }], edges: [
      ...input.graph.edges.filter((edge) => edge.source !== "level"),
      { source: "damp", sourceHandle: "value", target: "scale", targetHandle: "left" },
      { source: "scale", sourceHandle: "value", target: "gain", targetHandle: "gain" },
      { source: "scale", sourceHandle: "value", target: "invert", targetHandle: "amount" }
    ] };
    const indirect = success({ ...input, descriptors, graph });
    expect(indirect.plan.control.stateful.filter((op) => op.node === "damp")).toEqual([
      expect.objectContaining({ node: "damp", domain: "audio", op: "damp" })
    ]);
    const indirectSig = indirect.plan.analysis?.find((a) => a.node === "damp");
    expect(indirectSig).toMatchObject({ kind: "control", node: "damp", width: 1 });
    expect(indirect.plan.control.ops).toContainEqual(
      expect.objectContaining({ node: "damp", op: "signal.read", domain: "render", values: [indirectSig?.id] })
    );
    expect(indirect.plan.render.passes.find((pass) => pass.node === "invert")?.retention).toBe("volatile");
  });
  it("rejects audio signals in the render region, two render outputs and colliding boundary slots", () => {
    const input = mixedFixture();
    rejected({ ...input, graph: { ...input.graph, edges: [...input.graph.edges.filter((edge) => edge.target !== "invert" || edge.targetHandle !== "source"),
      { source: "gain", sourceHandle: "audio", target: "invert", targetHandle: "source" }] } }, "unsupported", "gain");
    rejected({ ...input, outputs: ["out", "audio-out", "out2"], graph: { ...input.graph, nodes: [...input.graph.nodes, { id: "out2", type: "out" }],
      edges: [...input.graph.edges, { source: "solid", sourceHandle: "image", target: "out2", targetHandle: "image" }] } }, "outputs");
    const descriptors = new Map(input.descriptors);
    descriptors.set("player", { kind: "dsp", kernel: "sample-player", stateVersion: 1, inputs: [], output: "audio", bufferInput: "buffer", params: [{ property: "gain", default: 1 }] });
    const graph = { nodes: [...input.graph.nodes, { id: "media", type: "model" }, { id: "player", type: "player" }, { id: "audio2", type: "audio-out" }], edges: [
      ...input.graph.edges.filter((edge) => edge.target !== "solid" && edge.target !== "invert" || edge.targetHandle === "amount"),
      { source: "media", sourceHandle: "value", target: "invert", targetHandle: "source" },
      { source: "media", sourceHandle: "value", target: "player", targetHandle: "buffer" },
      { source: "player", sourceHandle: "audio", target: "audio2", targetHandle: "audio" }
    ] };
    rejected({ ...input, descriptors, graph, outputs: ["out", "audio-out", "audio2"],
      batchTextures: [{ node: "media", output: "value", texture }],
      batchPcm: [{ node: "media", output: "value", sampleRate: 48000, channels: "stereo", frames: 128, contentHash: "0".repeat(64) }] }, "identity_collision", "media");
  });
  it("SC2: rejects mixed graphs whose combined audio + render control.ops exceed the schema cap", () => {
    const input = mixedFixture();
    const descriptors = new Map(input.descriptors);
    descriptors.set("tanh-control", {
      kind: "control", op: "tanh", output: "value",
      inputs: [{ property: "x", default: 0.5 }]
    });
    const chainLength = 52000;
    const nodes = [...input.graph.nodes];
    const edges = input.graph.edges.filter((edge) => edge.source !== "level");
    for (let index = 0; index < chainLength; index++) {
      const id = `c${index}`;
      nodes.push({ id, type: "tanh-control" });
      edges.push({
        source: index === 0 ? "level" : `c${index - 1}`,
        sourceHandle: "value",
        target: id,
        targetHandle: "x"
      });
    }
    const tail = `c${chainLength - 1}`;
    edges.push(
      { source: tail, sourceHandle: "value", target: "invert", targetHandle: "amount" },
      { source: tail, sourceHandle: "value", target: "gain", targetHandle: "gain" }
    );
    rejected({ ...input, descriptors, graph: { nodes, edges } }, "limit", "$control");
  }, 30000);
});
