import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { compileRealtimeGraph, PLAN_SCHEMA } from "../src/index.js";
import type { CompileInput, ControlDescriptor } from "../src/index.js";
import { prepareGraph } from "../src/CompilerSupport.js";
import { createControlCompiler } from "../src/ControlCompiler.js";
import { audioControlFixture } from "./fixtures/AudioGraph.js";
import { fixture } from "./fixtures/RenderGraph.js";

const validate = new Ajv2020({ strict: true }).compile(PLAN_SCHEMA);
function success(input = audioControlFixture()) {
  const result = compileRealtimeGraph(input);
  if (result.status !== "ok") { throw new Error(JSON.stringify(result.diagnostics)); }
  expect(validate(result.plan), JSON.stringify(validate.errors)).toBe(true);
  return result;
}
function rejected(input: CompileInput, reason: string, node?: string) {
  expect(compileRealtimeGraph(input)).toMatchObject({ status: "error", diagnostics: [{ reason, ...(node ? { node } : {}) }] });
}
describe("audio control bindings", () => {
  it("stores one audio-domain damper and binds its scalar register", async () => {
    const input = audioControlFixture(); const result = success(input);
    await expect(JSON.stringify(result.plan, null, 2) + "\n").toMatchFileSnapshot("fixtures/audio-control-plan.json");
    const state = result.plan.control.stateful[0];
    expect(state).toMatchObject({ node: "control", op: "damp", domain: "audio", stateVersion: 1 });
    expect(result.plan.params.find((param) => param.node === "gain"))
      .toMatchObject({ value: 0.5, sync: "audio", audioControl: state.out });
    expect(result.plan.control.ops.every((op) => op.domain === "audio")).toBe(true);
    expect(result.stateKeys.find((key) => key.node === "control")?.kind).toBe("control");
    expect(success({ ...input, graph: { nodes: [...input.graph.nodes].reverse(), edges: [...input.graph.edges].reverse() } })).toEqual(result);
  });
  it("shares a stateful producer across parameters and preserves slots and state keys across edits", () => {
    const input = audioControlFixture("damp", true); const first = success(input);
    expect(first.plan.control.stateful).toHaveLength(1);
    const bindings = first.plan.params.filter((param) => param.audioControl !== undefined);
    expect(bindings).toHaveLength(2); expect(bindings[0].audioControl).toBe(bindings[1].audioControl);
    const edited = { ...input, allocation: first.allocation, graph: { ...input.graph,
      nodes: input.graph.nodes.map((node) => node.id === "control" ? { ...node, properties: { target: 0.5 } } : node) } };
    const second = success(edited);
    expect(second.allocation).toEqual(first.allocation); expect(second.stateKeys).toEqual(first.stateKeys);
    expect(second.plan.audio.sinks[0].subgraphHash).not.toBe(first.plan.audio.sinks[0].subgraphHash);
    const render = fixture(); const descriptors = new Map(render.descriptors);
    const damp = descriptors.get("damp"); if (damp?.kind !== "control") { throw new Error("Missing damper"); }
    const graph = { nodes: render.graph.nodes.map((node) => node.id === "damp" ? { ...node, id: "control" } : node),
      edges: render.graph.edges.map((edge) => edge.source === "damp" ? { ...edge, source: "control" } : edge) };
    const renderKey = success({ ...render, graph, descriptors }).stateKeys.find((key) => key.node === "control");
    expect(renderKey).toEqual(first.stateKeys.find((key) => key.node === "control"));
  });
  it("tracks additional control dependencies and dimension-reading sources", () => {
    const input = audioControlFixture("constant"); const first = success(input);
    const addDescriptor: ControlDescriptor = { kind: "control", op: "constant", output: "value", value: { property: "value", default: 440 } };
    const descriptors = new Map(input.descriptors); descriptors.set("extra", addDescriptor);
    const graph = { nodes: [...input.graph.nodes, { id: "aaa", type: "extra" }], edges: [...input.graph.edges,
      { source: "aaa", sourceHandle: "value", target: "tone", targetHandle: "frequency" }
    ] };
    const shifted = success({ ...input, descriptors, graph });
    expect(shifted.plan.params.find((param) => param.node === "gain")?.audioControl)
      .not.toBe(first.plan.params.find((param) => param.node === "gain")?.audioControl);
    expect(shifted.plan.audio.sinks[0].subgraphHash).not.toBe(first.plan.audio.sinks[0].subgraphHash);
    expect(success({ ...input, session: { ...input.session, width: 16 } }).plan.audio.sinks[0].subgraphHash)
      .toBe(first.plan.audio.sinks[0].subgraphHash);
    const width = audioControlFixture("width");
    expect(success({ ...width, session: { ...width.session, width: 16 } }).plan.audio.sinks[0].subgraphHash)
      .not.toBe(success(width).plan.audio.sinks[0].subgraphHash);
  });
  it("keeps a logical control hash equal under two valid register-allocation orders", () => {
    const base = audioControlFixture("constant");
    const graph = { nodes: [...base.graph.nodes.filter((node) => node.id !== "control"),
      { id: "a", type: "constant-control", properties: { value: 1 } },
      { id: "b", type: "constant-control", properties: { value: 2 } }, { id: "sum", type: "add-control" }
    ], edges: [...base.graph.edges.filter((edge) => edge.targetHandle !== "gain"),
      { source: "a", sourceHandle: "value", target: "sum", targetHandle: "left" },
      { source: "b", sourceHandle: "value", target: "sum", targetHandle: "right" },
      { source: "sum", sourceHandle: "value", target: "gain", targetHandle: "gain" }
    ] };
    const input = { ...base, graph }; const { nodes, incoming } = prepareGraph(input);
    const results = [];
    for (const order of [["a", "b", "sum"], ["b", "a", "sum"]]) {
      const compiler = createControlCompiler("audio", input, nodes, incoming);
      for (const id of order) {
        const node = nodes.get(id); const descriptor = node && input.descriptors.get(node.type);
        if (!node || descriptor?.kind !== "control") { throw new Error("Missing control fixture"); }
        compiler.lower(node, descriptor);
      }
      const sum = nodes.get("sum"), gain = nodes.get("gain");
      if (!sum || !gain) { throw new Error("Missing consumer fixture"); }
      results.push({ first: compiler.bind(sum, { property: "left", default: 0 }).index,
        hash: compiler.hash(compiler.bind(gain, { property: "gain", default: 0 }).index) });
    }
    expect(results[0].first).not.toBe(results[1].first);
    expect(results[0].hash).toBe(results[1].hash);
  });
  it("preserves full graph identities in control state metadata", () => {
    const input = audioControlFixture(); const id = "0123456789abcdef0123456789abcdef";
    const graph = { nodes: input.graph.nodes.map((node) => node.id === "control" ? { ...node, id } : node),
      edges: input.graph.edges.map((edge) => edge.source === "control" ? { ...edge, source: id } : edge) };
    expect(success({ ...input, graph }).stateKeys.map((key) => key.node)).toContain(id);
  });
  it("drops disconnected control work while keeping the parameter's reserved slot", () => {
    const input = audioControlFixture(); const first = success(input);
    const graph = { ...input.graph, edges: input.graph.edges.filter((edge) => edge.targetHandle !== "gain") };
    const second = success({ ...input, graph, allocation: first.allocation });
    expect(second.allocation).toEqual(first.allocation);
    expect(second.plan.control).toEqual({ registers: 0, ops: [], stateful: [] });
    expect(second.plan.params.find((param) => param.node === "gain")?.audioControl).toBeUndefined();
  });
  it("rejects vector controls, invalid versions, bad handles, control cycles and execution-control edges", () => {
    const input = audioControlFixture("constant");
    rejected({ ...input, graph: { ...input.graph, nodes: input.graph.nodes.map((node) => node.id === "control" ? { ...node, properties: { value: [1, 2] } } : node) } }, "control_width", "gain");
    rejected({ ...input, graph: { ...input.graph, edges: input.graph.edges.map((edge) => edge.target === "gain" && edge.targetHandle === "gain" ? { ...edge, sourceHandle: "bad" } : edge) } }, "kind", "gain");
    rejected({ ...input, graph: { ...input.graph, edges: input.graph.edges.map((edge) => edge.targetHandle === "gain" ? { ...edge, edge_type: "control" as const } : edge) } }, "unsupported", "gain");
    const damp = audioControlFixture(); const descriptors = new Map(damp.descriptors); const descriptor = descriptors.get("damp-control");
    if (descriptor?.kind !== "control") { throw new Error("Missing damper"); }
    descriptors.set("damp-control", { kind: "control", op: "damp", output: "value", inputs: [{ property: "target", default: 1 }, { property: "tau", default: 0.2 }], stateVersion: 2 });
    rejected({ ...damp, descriptors }, "state_version", "control");
    rejected({ ...damp, graph: { ...damp.graph, edges: [...damp.graph.edges,
      { source: "control", sourceHandle: "value", target: "control", targetHandle: "target" }
    ] } }, "cycle", "control");
  });
  it("rejects connected structural fields and non-control producers", () => {
    const input = audioControlFixture();
    const delay = { ...input, graph: { nodes: input.graph.nodes.map((node) => node.id === "gain" ? { ...node, type: "delay" } : node),
      edges: input.graph.edges.map((edge) => edge.targetHandle === "gain" ? { ...edge, targetHandle: "frames" } : edge) } };
    rejected(delay, "unsupported", "gain");
    rejected({ ...input, graph: { ...input.graph, nodes: input.graph.nodes.map((node) => node.id === "control" ? { ...node, type: "model" } : node) } }, "kind", "control");
  });
  it("lowers a long control chain and hashes dependencies iteratively", () => {
    const input = audioControlFixture("constant"); const nodes = [...input.graph.nodes]; const edges = input.graph.edges.filter((edge) => edge.targetHandle !== "gain");
    for (let index = 0; index < 12000; index++) {
      const id = `c${index}`; nodes.push({ id, type: "add-control" });
      edges.push({ source: index === 0 ? "control" : `c${index - 1}`, sourceHandle: "value", target: id, targetHandle: "left" });
    }
    edges.push({ source: "c11999", sourceHandle: "value", target: "gain", targetHandle: "gain" });
    const result = success({ ...input, graph: { nodes, edges } });
    expect(result.plan.control.ops.filter((op) => op.op === "add")).toHaveLength(12000);
    expect(result.plan.audio.buffers).toHaveLength(2);
  }, 15000);
  it("S8: supports DSP parameter expression trees with folding, runtime ops and connected scalar controls", () => {
    const base = audioControlFixture("damp");
    const descriptors = new Map(base.descriptors);
    // Constant-folded expression: multiply(prop("level", 0.5), 0.5) => 0.25 without extra control ops
    descriptors.set("gain-folded", {
      kind: "dsp", kernel: "gain", stateVersion: 1, inputs: ["source"], output: "audio",
      params: [{
        field: "gain",
        smoothing: { kind: "ramp" },
        expression: {
          kind: "operation", op: "multiply", inputs: [
            { kind: "property", property: "level", default: 0.5 },
            { kind: "literal", value: 0.5 }
          ]
        }
      }]
    });
    const folded = success({
      ...base,
      descriptors,
      graph: {
        nodes: base.graph.nodes.filter((n) => n.id !== "control").map((n) =>
          n.id === "gain" ? { ...n, type: "gain-folded", properties: { level: 0.8 } } : n
        ),
        edges: base.graph.edges.filter((e) => e.source !== "control")
      }
    });
    expect(folded.plan.params.find((p) => p.node === "gain")).toMatchObject({ field: "gain", value: 0.4, smooth: "ramp" });
    expect(folded.plan.params.find((p) => p.node === "gain")?.audioControl).toBeUndefined();
    expect(folded.plan.control.ops).toHaveLength(0);

    // Runtime + connected expression: pow(10, divide(prop("gainDb", -6), 20)) driven by damp
    descriptors.set("gain-db", {
      kind: "dsp", kernel: "gain", stateVersion: 1, inputs: ["source"], output: "audio",
      params: [{
        field: "gain",
        smoothing: { kind: "ramp" },
        expression: {
          kind: "operation", op: "pow", inputs: [
            { kind: "literal", value: 10 },
            {
              kind: "operation", op: "divide", inputs: [
                { kind: "property", property: "gainDb", default: -6 },
                { kind: "literal", value: 20 }
              ]
            }
          ]
        }
      }]
    });
    const connected = success({
      ...base,
      descriptors,
      graph: {
        nodes: base.graph.nodes.map((n) => n.id === "gain" ? { ...n, type: "gain-db" } : n),
        edges: base.graph.edges.map((e) => e.target === "gain" && e.targetHandle === "gain" ? { ...e, targetHandle: "gainDb" } : e)
      }
    });
    const gainParam = connected.plan.params.find((p) => p.node === "gain");
    expect(gainParam).toMatchObject({ field: "gain", smooth: "ramp", sync: "audio" });
    expect(gainParam?.value).toBeCloseTo(Math.pow(10, -6 / 20), 12);
    expect(gainParam?.audioControl).toBeTypeOf("number");
    const powOp = connected.plan.control.ops.find((op) => op.out === gainParam?.audioControl);
    expect(powOp).toMatchObject({ op: "pow", domain: "audio" });
    expect(connected.plan.control.stateful.some((op) => op.node === "control" && op.domain === "audio")).toBe(true);

    // AC1: direct vs expression equivalence for ramp and onePole initial smoothing endpoints
    for (const smoothing of [{ kind: "ramp" as const }, { kind: "onePole" as const, timeConstant: 0.05 }]) {
      descriptors.set("gain-direct-eq", {
        kind: "dsp", kernel: "gain", stateVersion: 1, inputs: ["source"], output: "audio",
        params: [{ property: "gain", default: 0.35, smoothing }]
      });
      descriptors.set("gain-expr-eq", {
        kind: "dsp", kernel: "gain", stateVersion: 1, inputs: ["source"], output: "audio",
        params: [{
          field: "gain", smoothing,
          expression: { kind: "property", property: "gain", default: 0.35 }
        }]
      });
      const directRes = success({
        ...base, descriptors,
        graph: {
          ...base.graph,
          nodes: base.graph.nodes.map((n) => n.id === "gain" ? { ...n, type: "gain-direct-eq", properties: { gain: 0.65 } } : n)
        }
      });
      const exprRes = success({
        ...base, descriptors,
        graph: {
          ...base.graph,
          nodes: base.graph.nodes.map((n) => n.id === "gain" ? { ...n, type: "gain-expr-eq", properties: { gain: 0.65 } } : n)
        }
      });
      expect(exprRes.plan.params.find((p) => p.node === "gain")).toEqual(directRes.plan.params.find((p) => p.node === "gain"));
    }

    // Rejects non-scalar DSP expressions and port overlaps with audio inputs.
    descriptors.set("gain-vec", {
      kind: "dsp", kernel: "gain", stateVersion: 1, inputs: ["source"], output: "audio",
      params: [{
        field: "gain",
        expression: { kind: "operation", op: "vec2", inputs: [{ kind: "literal", value: 1 }, { kind: "literal", value: 2 }] }
      }]
    });
    rejected({
      ...base,
      descriptors,
      graph: {
        nodes: base.graph.nodes.filter((n) => n.id !== "control").map((n) =>
          n.id === "gain" ? { ...n, type: "gain-vec" } : n
        ),
        edges: base.graph.edges.filter((e) => e.source !== "control")
      }
    }, "control_width", "gain");

    descriptors.set("gain-overlap", {
      kind: "dsp", kernel: "gain", stateVersion: 1, inputs: ["source"], output: "audio",
      params: [{
        field: "gain",
        expression: { kind: "property", property: "source", default: 1 }
      }]
    });
    rejected({
      ...base,
      descriptors,
      graph: {
        nodes: base.graph.nodes.filter((n) => n.id !== "control").map((n) =>
          n.id === "gain" ? { ...n, type: "gain-overlap" } : n
        ),
        edges: base.graph.edges.filter((e) => e.source !== "control")
      }
    }, "descriptor", "gain");
  });
  it("SC2_1: unsmoothed connected DSP expression skips unused stored property evaluation", () => {
    const base = audioControlFixture("damp");
    const descriptors = new Map(base.descriptors);
    descriptors.set("gain-unsmoothed", {
      kind: "dsp", kernel: "gain", stateVersion: 1, inputs: ["source"], output: "audio",
      params: [{
        field: "gain",
        smoothing: { kind: "none" },
        expression: { kind: "property", property: "gain", default: 0.5 }
      }]
    });
    const unsmoothed = success({
      ...base, descriptors,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((n) => n.id === "gain" ? { ...n, type: "gain-unsmoothed", properties: { gain: "unused" } } : n)
      }
    });
    expect(unsmoothed.plan.params.find((p) => p.node === "gain")).toMatchObject({ field: "gain", value: 0, smooth: "none" });

    // SC4_3: unsmoothed connected DSP expression does not invoke a throwing getter on the overridden local property
    const throwingProps: Record<string, unknown> = {};
    Object.defineProperty(throwingProps, "gain", {
      enumerable: true,
      get() {
        throw new Error("unused property getter must not run");
      }
    });
    const unsmoothedGetter = success({
      ...base, descriptors,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((n) => n.id === "gain" ? { ...n, type: "gain-unsmoothed", properties: throwingProps } : n)
      }
    });
    expect(unsmoothedGetter.plan.params.find((p) => p.node === "gain")).toMatchObject({ field: "gain", value: 0, smooth: "none" });
  });
  it("SC3_1: unsmoothed DSP expression without connected property preserves evaluated initial value", () => {
    const base = audioControlFixture("damp");
    const descriptors = new Map(base.descriptors);
    descriptors.set("gain-unsmoothed-expr", {
      kind: "dsp", kernel: "gain", stateVersion: 1, inputs: ["source"], output: "audio",
      params: [{
        field: "gain",
        smoothing: { kind: "none" },
        expression: {
          kind: "operation", op: "pow", inputs: [
            { kind: "literal", value: 0 },
            { kind: "operation", op: "subtract", inputs: [{ kind: "literal", value: 0 }, { kind: "operation", op: "time.frame", inputs: [] }] }
          ]
        }
      }]
    });
    const res = success({
      ...base, descriptors,
      graph: {
        nodes: base.graph.nodes.filter((n) => n.id !== "control").map((n) => n.id === "gain" ? { ...n, type: "gain-unsmoothed-expr" } : n),
        edges: base.graph.edges.filter((e) => e.source !== "control")
      }
    });
    expect(res.plan.params.find((p) => p.node === "gain")).toMatchObject({ field: "gain", value: 1, smooth: "none" });
  });
  it("AC2_1/SC2_2: DSP initial smoothing endpoint matches native math.cpp semantics", () => {
    const base = audioControlFixture("damp");
    const descriptors = new Map(base.descriptors);
    // 1) equal(pow(3, 2), 9) => 0 (native exp(2*ln(3)) != 9.0)
    descriptors.set("gain-pow-equal", {
      kind: "dsp", kernel: "gain", stateVersion: 1, inputs: ["source"], output: "audio",
      params: [{
        field: "gain", smoothing: { kind: "ramp" },
        expression: {
          kind: "operation", op: "equal", inputs: [
            { kind: "operation", op: "pow", inputs: [{ kind: "literal", value: 3 }, { kind: "literal", value: 2 }] },
            { kind: "literal", value: 9 }
          ]
        }
      }]
    });
    const powEqual = success({
      ...base, descriptors,
      graph: {
        nodes: base.graph.nodes.filter((n) => n.id !== "control").map((n) => n.id === "gain" ? { ...n, type: "gain-pow-equal" } : n),
        edges: base.graph.edges.filter((e) => e.source !== "control")
      }
    });
    expect(powEqual.plan.params.find((p) => p.node === "gain")?.value).toBe(0);

    // 2) tanh(pow(0, -1)) => 1 (intermediate +Inf survives into tanh)
    descriptors.set("gain-tanh-inf", {
      kind: "dsp", kernel: "gain", stateVersion: 1, inputs: ["source"], output: "audio",
      params: [{
        field: "gain", smoothing: { kind: "ramp" },
        expression: {
          kind: "operation", op: "tanh", inputs: [
            { kind: "operation", op: "pow", inputs: [{ kind: "literal", value: 0 }, { kind: "literal", value: -1 }] }
          ]
        }
      }]
    });
    const tanhInf = success({
      ...base, descriptors,
      graph: {
        nodes: base.graph.nodes.filter((n) => n.id !== "control").map((n) => n.id === "gain" ? { ...n, type: "gain-tanh-inf" } : n),
        edges: base.graph.edges.filter((e) => e.source !== "control")
      }
    });
    expect(tanhInf.plan.params.find((p) => p.node === "gain")?.value).toBe(1);

    // 3) pow(-1, 1e20) => NaN (rejects smoothed endpoint unless explicit `initial` is given)
    descriptors.set("gain-pow-nan", {
      kind: "dsp", kernel: "gain", stateVersion: 1, inputs: ["source"], output: "audio",
      params: [{
        field: "gain", smoothing: { kind: "ramp" },
        expression: {
          kind: "operation", op: "pow", inputs: [{ kind: "literal", value: -1 }, { kind: "literal", value: 1e20 }]
        }
      }]
    });
    rejected({
      ...base, descriptors,
      graph: {
        nodes: base.graph.nodes.filter((n) => n.id !== "control").map((n) => n.id === "gain" ? { ...n, type: "gain-pow-nan" } : n),
        edges: base.graph.edges.filter((e) => e.source !== "control")
      }
    }, "parameter", "gain");
  });
});
