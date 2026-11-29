import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { compileRealtimeGraph, PLAN_SCHEMA } from "../src/index.js";
import type { CompileInput, LiveDescriptor } from "../src/index.js";
import { mixedFixture } from "./fixtures/MixedGraph.js";
import { expressionFixture, fixture, texture } from "./fixtures/RenderGraph.js";

const validate = new Ajv2020({ strict: true }).compile(PLAN_SCHEMA);
function success(input: CompileInput) {
  const result = compileRealtimeGraph(input);
  if (result.status !== "ok") { throw new Error(JSON.stringify(result.diagnostics)); }
  expect(validate(result.plan), JSON.stringify(validate.errors)).toBe(true);
  return result;
}
function withProperty(input: CompileInput, id: string, properties: Record<string, unknown>): CompileInput {
  return { ...input, graph: { ...input.graph, nodes: input.graph.nodes.map((node) => node.id === id ? { ...node, properties } : node) } };
}
/** The render fixture with `solid` unconnected, so both shaders read property uniforms. */
function unconnected(): CompileInput {
  const input = fixture();
  return { ...input, graph: { nodes: input.graph.nodes.filter((node) => node.id !== "damp" && node.id !== "color"),
    edges: input.graph.edges.filter((edge) => edge.target !== "color" && edge.target !== "solid") } };
}
function slots(input: CompileInput) {
  return Object.fromEntries(success(input).plan.params.map((param) => [`${param.node}.${param.field}`, param.slot]));
}

describe("render parameter slots", () => {
  it("binds each unconnected property uniform to its constant register as an immediate param", () => {
    const { plan } = success(withProperty(unconnected(), "invert", { amount: 0.25 }));
    expect(plan.params).toEqual([
      { slot: 0, node: "solid", field: "color", value: [1, 0, 0, 1], smooth: "none", sync: "immediate", renderControl: expect.any(Number) },
      { slot: 1, node: "invert", field: "amount", value: 0.25, smooth: "none", sync: "immediate", renderControl: expect.any(Number) }
    ]);
    for (const param of plan.params) {
      const pass = plan.render.passes.find((entry) => entry.node === param.node);
      expect(pass?.uniforms).toContain(param.renderControl);
      const producer = plan.control.ops.find((op) => op.out === param.renderControl);
      expect(producer).toMatchObject({ op: "constant", domain: "render", values: Array.isArray(param.value) ? param.value : [param.value] });
    }
  });
  it("creates no param for a connected uniform or an expression property leaf", () => {
    expect(success(fixture()).plan.params.map((param) => param.node)).toEqual(["invert"]);
    expect(success(expressionFixture()).plan.params.map((param) => param.node)).toEqual(["invert"]);
  });
  it("keeps slots across value edits, node order and inserted passes", () => {
    const first = success(unconnected());
    const edited = withProperty(unconnected(), "invert", { amount: 0.5 });
    expect(slots({ ...edited, allocation: first.allocation })).toEqual(slots(unconnected()));
    const shuffled = unconnected();
    expect(slots({ ...shuffled, graph: { nodes: [...shuffled.graph.nodes].reverse(), edges: [...shuffled.graph.edges].reverse() } }))
      .toEqual(slots(unconnected()));
    const base = unconnected(); const descriptors = new Map<string, LiveDescriptor>(base.descriptors);
    descriptors.set("tint", { kind: "shader", module: "color.tint@1", output: "image", textureInputs: { source: { alpha: "premultiplied", colorSpace: "srgb" } },
      uniforms: [{ property: "strength", default: 0.5 }], texture, retention: "retained" });
    const inserted: CompileInput = { ...base, descriptors, allocation: first.allocation, graph: {
      nodes: [...base.graph.nodes, { id: "tint", type: "tint" }],
      edges: [...base.graph.edges.filter((edge) => edge.target !== "invert"),
        { source: "solid", sourceHandle: "image", target: "tint", targetHandle: "source" },
        { source: "tint", sourceHandle: "image", target: "invert", targetHandle: "source" }]
    } };
    expect(slots(inserted)).toEqual({ "solid.color": 0, "invert.amount": 1, "tint.strength": 2 });
  });
  it("reserves a removed uniform's slot in the session ledger", () => {
    const first = success(unconnected());
    const base = unconnected();
    const removed: CompileInput = { ...base, allocation: first.allocation, graph: {
      nodes: base.graph.nodes.filter((node) => node.id !== "invert"),
      edges: [...base.graph.edges.filter((edge) => edge.source !== "solid" && edge.target !== "out"),
        { source: "solid", sourceHandle: "image", target: "out", targetHandle: "image" }]
    } };
    const second = success(removed);
    expect(second.plan.params.map((param) => param.slot)).toEqual([0]);
    expect(second.allocation.entries).toContainEqual({ node: "invert", field: "amount", slot: 1 });
    expect(slots({ ...unconnected(), allocation: second.allocation })).toEqual({ "solid.color": 0, "invert.amount": 1 });
  });
  it("shares one ledger with the audio region of a mixed plan", () => {
    const base = mixedFixture();
    const input = { ...base, graph: { ...base.graph, edges: base.graph.edges.filter((edge) => edge.target !== "invert" || edge.targetHandle !== "amount") } };
    const result = success(input);
    const bySlot = result.plan.params.map((param) => [param.slot, param.node, param.sync]);
    expect(bySlot).toEqual([[0, "gain", "audio"], [1, "tone", "audio"], [2, "tone", "audio"], [3, "invert", "immediate"]]);
    expect(new Set(result.allocation.entries.map((entry) => entry.slot)).size).toBe(result.allocation.entries.length);
    const audioOnly = success({ ...input, outputs: ["audio-out"] });
    expect(result.plan.params.filter((param) => param.sync === "audio")).toEqual(audioOnly.plan.params);
  });
});
