import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { compileRealtimeGraph, PLAN_SCHEMA } from "../src/index.js";
import type { CompileInput } from "../src/index.js";
import { alphaFixture, fixture, floatAlphaFixture } from "./fixtures/RenderGraph.js";

const validate = new Ajv2020({ strict: true }).compile(PLAN_SCHEMA);
function success(input: CompileInput) {
  const result = compileRealtimeGraph(input);
  if (result.status !== "ok") { throw new Error(JSON.stringify(result.diagnostics)); }
  expect(validate(result.plan), JSON.stringify(validate.errors)).toBe(true);
  return result;
}
/** The render fixture with `invert` reading straight alpha, as chroma key and denoise do. */
function reverseFixture(retention: "retained" | "volatile" = "retained"): CompileInput {
  const input = fixture(); const descriptors = new Map(input.descriptors);
  const invert = descriptors.get("invert"); const solid = descriptors.get("solid");
  if (invert?.kind !== "shader" || solid?.kind !== "shader") { throw new Error("Missing shader fixture"); }
  descriptors.set("invert", { ...invert, retention, textureInputs: { source: { alpha: "straight", colorSpace: "srgb" } } });
  descriptors.set("solid", { ...solid, retention });
  return { ...input, descriptors };
}
describe("straight-alpha ingress", () => {
  it("inserts a stable explicit conversion before a premultiplied consumer", async () => {
    const input = alphaFixture(); const result = success(input);
    await expect(JSON.stringify(result.plan, null, 2) + "\n").toMatchFileSnapshot("fixtures/render-alpha-plan.json");
    expect(result.plan.render.passes.map((pass) => pass.module)).toEqual(["alpha.straightToPremul@1", "color.invert@1"]);
    expect(result.plan.render.passes[0]).toMatchObject({ retention: "retained", uniforms: [], output: { alpha: "premultiplied", colorSpace: "srgb", size: { kind: "input", input: "source", scale: 1 } } });
    expect(result.plan.slots[0].output.alpha).toBe("straight");
    expect(result.boundaries).toHaveLength(1);
    expect(success({ ...input, revision: 2 }).plan.render).toEqual(result.plan.render);
    expect(success({ ...input, graph: { nodes: [...input.graph.nodes].reverse(), edges: [...input.graph.edges].reverse() } }).plan).toEqual(result.plan);
  });
  it("reuses a conversion when two live inputs consume the same straight texture", () => {
    const input = alphaFixture(); const descriptors = new Map(input.descriptors);
    const invert = descriptors.get("invert");
    if (invert?.kind !== "shader") { throw new Error("Missing shader fixture"); }
    descriptors.set("pair", { ...invert, module: "test.pair@1", textureInputs: {
      left: { alpha: "premultiplied", colorSpace: "srgb" }, right: { alpha: "premultiplied", colorSpace: "srgb" }
    } });
    const graph = { nodes: input.graph.nodes.map((node) => node.id === "invert" ? { ...node, type: "pair" } : node), edges: [
      { source: "batch", sourceHandle: "image", target: "invert", targetHandle: "left" },
      { source: "batch", sourceHandle: "image", target: "invert", targetHandle: "right" },
      { source: "invert", sourceHandle: "image", target: "out", targetHandle: "image" }
    ] };
    const plan = success({ ...input, graph, descriptors }).plan;
    expect(plan.render.passes).toHaveLength(2);
    expect(plan.render.passes[1].inputs.left).toBe(plan.render.passes[1].inputs.right);
  });
  it("keeps a float source's format through both conversions", () => {
    const input = alphaFixture(); const slot = input.batchTextures?.[0];
    if (!slot) { throw new Error("Missing slot fixture"); }
    const toPremultiplied = success({ ...input, batchTextures: [{ ...slot, texture: { ...slot.texture, format: "rgba16float" } }] }).plan.render.passes[0];
    expect(toPremultiplied).toMatchObject({ module: "alpha.straightToPremul@1", output: { format: "rgba16float", alpha: "premultiplied" } });
    const floating = reverseFixture(); const solid = floating.descriptors.get("solid");
    if (solid?.kind !== "shader") { throw new Error("Missing shader fixture"); }
    const descriptors = new Map(floating.descriptors); descriptors.set("solid", { ...solid, texture: { ...solid.texture, format: "rgba16float" } });
    const passes = success({ ...floating, descriptors }).plan.render.passes;
    expect(passes.map((pass) => [pass.module, pass.output.format, pass.output.alpha])).toEqual([
      ["sources.solid@1", "rgba16float", "premultiplied"], ["alpha.premulToStraight@1", "rgba16float", "straight"], ["color.invert@1", "rgba8unorm", "premultiplied"]
    ]);
  });
  it("rejects synthetic identity collisions", () => {
    const input = alphaFixture(); const floating = reverseFixture();
    expect(compileRealtimeGraph({ ...floating, graph: { ...floating.graph, nodes: [...floating.graph.nodes, { id: "@alpha-straight:solid:image", type: "unused" }] } }))
      .toMatchObject({ status: "error", diagnostics: [{ node: "solid", reason: "identity_collision" }] });
    expect(compileRealtimeGraph({ ...input, graph: { ...input.graph, nodes: [...input.graph.nodes, { id: "@alpha:batch:image", type: "unused" }] } }))
      .toMatchObject({ status: "error", diagnostics: [{ node: "batch", reason: "identity_collision" }] });
  });
});
describe("straight-alpha consumers", () => {
  it("inserts a stable premultiplied-to-straight conversion", async () => {
    const input = reverseFixture(); const result = success(input);
    await expect(JSON.stringify(result.plan, null, 2) + "\n").toMatchFileSnapshot("fixtures/render-reverse-alpha-plan.json");
    expect(result.plan.render.passes.map((pass) => [pass.node, pass.module])).toEqual([
      ["solid", "sources.solid@1"], ["@alpha-straight:solid:image", "alpha.premulToStraight@1"], ["invert", "color.invert@1"]]);
    expect(result.plan.render.passes[1]).toMatchObject({ inputs: { source: "solid" }, uniforms: [], retention: "retained",
      output: { alpha: "straight", format: "rgba8unorm", colorSpace: "srgb", size: { kind: "input", input: "source", scale: 1 } } });
    expect(result.plan.render.passes[2].inputs.source).toBe("@alpha-straight:solid:image");
    expect(result.plan.render.passes[2].output.alpha).toBe("premultiplied");
    expect(result.plan.render.present?.source).toBe("invert");
    expect(success({ ...input, graph: { nodes: [...input.graph.nodes].reverse(), edges: [...input.graph.edges].reverse() } }).plan).toEqual(result.plan);
  });
  it("follows a volatile source and shares each direction per source", () => {
    expect(success(reverseFixture("volatile")).plan.render.passes[1].retention).toBe("volatile");
    const input = reverseFixture(); const descriptors = new Map(input.descriptors);
    const invert = descriptors.get("invert");
    if (invert?.kind !== "shader") { throw new Error("Missing shader fixture"); }
    descriptors.set("mixed-pair", { ...invert, module: "test.pair@1", textureInputs: {
      a: { alpha: "straight", colorSpace: "srgb" }, b: { alpha: "straight", colorSpace: "srgb" }, c: { alpha: "premultiplied", colorSpace: "srgb" }
    } });
    const graph = { nodes: input.graph.nodes.map((node) => node.id === "invert" ? { ...node, type: "mixed-pair" } : node),
      edges: [...input.graph.edges.filter((edge) => edge.target !== "invert"),
        ...["a", "b", "c"].map((port) => ({ source: "solid", sourceHandle: "image", target: "invert", targetHandle: port }))] };
    const plan = success({ ...input, descriptors, graph }).plan;
    expect(plan.render.passes.map((pass) => pass.module)).toEqual(["sources.solid@1", "alpha.premulToStraight@1", "test.pair@1"]);
    expect(plan.render.passes[2].inputs).toEqual({ a: "@alpha-straight:solid:image", b: "@alpha-straight:solid:image", c: "solid" });
  });
  it("leaves a straight batch texture unconverted for a straight consumer", () => {
    const input = alphaFixture(); const descriptors = new Map(input.descriptors);
    const invert = descriptors.get("invert");
    if (invert?.kind !== "shader") { throw new Error("Missing shader fixture"); }
    descriptors.set("invert", { ...invert, textureInputs: { source: { alpha: "straight", colorSpace: "srgb" } } });
    const plan = success({ ...input, descriptors }).plan;
    expect(plan.render.passes.map((pass) => pass.module)).toEqual(["color.invert@1"]);
  });
  it("stores a bidirectional rgba16float alpha conversion snapshot using published catalog modules", async () => {
    const input = floatAlphaFixture(); const result = success(input);
    await expect(JSON.stringify(result.plan, null, 2) + "\n").toMatchFileSnapshot("fixtures/render-float-alpha-plan.json");
    expect(result.plan.render.passes.map((pass) => [pass.node, pass.module, pass.output.format, pass.output.alpha])).toEqual([
      ["@alpha:batch:image", "alpha.straightToPremul@1", "rgba16float", "premultiplied"],
      ["invert", "color.invert@1", "rgba16float", "premultiplied"],
      ["@alpha-straight:invert:image", "alpha.premulToStraight@1", "rgba16float", "straight"],
      ["key", "keyer.chromaKey@1", "rgba8unorm", "premultiplied"]
    ]);
    expect(result.plan.slots[0]).toMatchObject({ id: "@slot:batch:image", kind: "texture", output: { format: "rgba16float", alpha: "straight" } });
    expect(result.warnings).toEqual([]);
    expect(success({ ...input, revision: 2, allocation: result.allocation }).plan.render).toEqual(result.plan.render);
    expect(success({ ...input, graph: { nodes: [...input.graph.nodes].reverse(), edges: [...input.graph.edges].reverse() } }).plan).toEqual(result.plan);
  });
});
