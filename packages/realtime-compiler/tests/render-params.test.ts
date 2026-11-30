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
      { slot: 0, node: "solid", field: "color", value: [1, 0, 0, 1], smooth: "none", sync: "immediate", renderConstant: expect.any(Number) },
      { slot: 1, node: "invert", field: "amount", value: 0.25, smooth: "none", sync: "immediate", renderConstant: expect.any(Number) }
    ]);
    for (const param of plan.params) {
      const pass = plan.render.passes.find((entry) => entry.node === param.node);
      expect(pass?.uniforms).toContain(param.renderConstant);
      const producer = plan.control.ops.find((op) => op.out === param.renderConstant);
      expect(producer).toMatchObject({ op: "constant", domain: "render", values: Array.isArray(param.value) ? param.value : [param.value] });
    }
  });
  it("creates no param for a connected uniform or an expression property leaf", () => {
    const shaders = (input: CompileInput) => success(input).plan.params.filter((param) => param.node === "solid" || param.node === "invert").map((param) => param.node);
    expect(shaders(fixture())).toEqual(["invert"]);
    expect(shaders(expressionFixture())).toEqual(["invert"]);
    expect(success(fixture()).plan.params.filter((param) => param.node === "color").map((param) => param.field)).toEqual(["g", "b", "a"]);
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
    const bySlot = result.plan.params.map((param) => [param.slot, `${param.node}.${param.field}`, param.sync]);
    expect(bySlot.slice(0, 4)).toEqual([[0, "gain.gain", "audio"], [1, "tone.amplitude", "audio"], [2, "tone.frequency", "audio"], [3, "level.value", "audio"]]);
    expect(bySlot.slice(4).map(([, name, sync]) => [name, sync])).toEqual([["damp.target", "immediate"], ["damp.tau", "immediate"],
      ["color.g", "immediate"], ["color.b", "immediate"], ["color.a", "immediate"], ["invert.amount", "immediate"]]);
    expect(new Set(result.allocation.entries.map((entry) => entry.slot)).size).toBe(result.allocation.entries.length);
    const audioOnly = success({ ...input, outputs: ["audio-out"] });
    expect(result.plan.params.filter((param) => param.sync === "audio")).toEqual(audioOnly.plan.params);
  });
});

describe("control property params", () => {
  function producer(plan: ReturnType<typeof success>["plan"], domain: "audio" | "render", register: number | undefined) {
    return plan.control.ops.find((op) => op.domain === domain && op.out === register);
  }
  it("gives a property read by both domains one synced param with a register in each", () => {
    const { plan } = success(mixedFixture());
    const level = plan.params.find((param) => param.node === "level");
    expect(level).toMatchObject({ field: "value", value: 0.5, sync: "synced", smooth: "none" });
    expect(producer(plan, "audio", level?.audioConstant)).toMatchObject({ node: "level", op: "constant", values: [0.5] });
    expect(producer(plan, "render", level?.renderConstant)).toMatchObject({ node: "level", op: "constant", values: [0.5] });
  });
  it("uses the audio or immediate policy for a property one domain reads", () => {
    const base = mixedFixture();
    const audioOnly = success({ ...base, graph: { ...base.graph, edges: base.graph.edges.filter((edge) => !(edge.source === "level" && edge.target === "invert")) } });
    const level = audioOnly.plan.params.find((param) => param.node === "level");
    expect(level).toMatchObject({ sync: "audio" }); expect(level?.renderConstant).toBeUndefined();
    expect(producer(audioOnly.plan, "audio", level?.audioConstant)?.node).toBe("level");
    const renderOnly = success({ ...base, allocation: audioOnly.allocation, graph: { ...base.graph, edges: base.graph.edges.filter((edge) => !(edge.source === "level" && edge.target === "gain")) } });
    const moved = renderOnly.plan.params.find((param) => param.node === "level");
    expect(moved).toMatchObject({ sync: "immediate" }); expect(moved?.audioConstant).toBeUndefined();
    expect(producer(renderOnly.plan, "render", moved?.renderConstant)?.node).toBe("level");
    expect(moved?.slot).toBe(level?.slot);
  });
  it("binds the inputs of a stateful control and skips connected inputs", () => {
    const base = mixedFixture("damp");
    const { plan } = success({ ...base, graph: { ...base.graph, edges: base.graph.edges.filter((edge) => !(edge.source === "level" && edge.target === "invert")) } });
    const level = plan.params.filter((param) => param.node === "level");
    expect(level.map((param) => [param.field, param.sync])).toEqual([["target", "audio"], ["tau", "audio"]]);
    for (const param of level) { expect(producer(plan, "audio", param.audioConstant)?.node).toBe(`@uniform:level:${param.field}`); }
    expect(plan.params.some((param) => param.node === "color" && param.field === "r")).toBe(false);
  });
  it("keeps a vector constant as an array value", () => {
    const base = unconnected(); const descriptors = new Map<string, LiveDescriptor>(base.descriptors);
    descriptors.set("tint-color", { kind: "control", op: "constant", output: "value", value: { property: "value", default: [0.1, 0.2, 0.3, 1] } });
    const input: CompileInput = { ...base, descriptors, graph: { nodes: [...base.graph.nodes, { id: "tint-color", type: "tint-color" }],
      edges: [...base.graph.edges, { source: "tint-color", sourceHandle: "value", target: "solid", targetHandle: "color" }] } };
    const { plan } = success(input);
    const param = plan.params.find((entry) => entry.node === "tint-color");
    expect(param).toMatchObject({ field: "value", value: [0.1, 0.2, 0.3, 1], sync: "immediate" });
    expect(producer(plan, "render", param?.renderConstant)?.values).toEqual([0.1, 0.2, 0.3, 1]);
    expect(plan.params.some((entry) => entry.node === "solid")).toBe(false);
  });
});
