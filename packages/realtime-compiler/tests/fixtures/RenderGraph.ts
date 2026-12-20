import type { GraphData } from "@nodetool-ai/protocol";
import type { CompileInput, LiveDescriptor, TextureContract } from "../../src/Types.js";

export const texture: TextureContract = { format: "rgba8unorm", colorSpace: "srgb", alpha: "premultiplied", size: { kind: "session" } };
export function fixture(): CompileInput {
  const descriptors = new Map<string, LiveDescriptor>([
    ["constant", { kind: "control", op: "constant", output: "value", value: { property: "value", default: 1 } }],
    ["damp", { kind: "control", op: "damp", output: "value", stateVersion: 1, inputs: [{ property: "target", default: 0.75 }, { property: "tau", default: 0.2 }] }],
    ["color", { kind: "control", op: "vec4", output: "value", inputs: [{ property: "r", default: 0 }, { property: "g", default: 0 }, { property: "b", default: 0 }, { property: "a", default: 1 }] }],
    ["solid", { kind: "shader", module: "sources.solid@1", output: "image", textureInputs: {}, uniforms: [{ property: "color", default: [1, 0, 0, 1] }], texture, retention: "retained" }],
    ["invert", { kind: "shader", module: "color.invert@1", output: "image", textureInputs: { source: { alpha: "premultiplied", colorSpace: "srgb" } }, uniforms: [{ property: "amount", default: 1 }], texture, retention: "retained" }],
    ["out", { kind: "render-output", input: "image", colorSpace: "srgb" }]
  ]);
  const graph: GraphData = {
    nodes: [
      { id: "damp", type: "damp" }, { id: "color", type: "color" }, { id: "solid", type: "solid" },
      { id: "invert", type: "invert" }, { id: "out", type: "out" }, { id: "unused", type: "model" }
    ],
    edges: [
      { source: "damp", sourceHandle: "value", target: "color", targetHandle: "r" },
      { source: "color", sourceHandle: "value", target: "solid", targetHandle: "color" },
      { source: "solid", sourceHandle: "image", target: "invert", targetHandle: "source" },
      { source: "invert", sourceHandle: "image", target: "out", targetHandle: "image" }
    ]
  };
  return { graph, descriptors, outputs: ["out"], revision: 1, session: { sampleRate: 48000, quantum: 128, channels: "stereo", width: 4, height: 4, seed: 17 } };
}

export function expressionFixture(): CompileInput {
  const input = fixture(); const descriptors = new Map(input.descriptors);
  const solid = descriptors.get("solid");
  if (solid?.kind !== "shader") { throw new Error("Missing solid fixture"); }
  descriptors.set("solid", { ...solid, uniforms: [{ field: "color", expression: {
    kind: "operation", op: "vec4", inputs: [
      { kind: "operation", op: "multiply", inputs: [{ kind: "property", property: "red", default: 0.75 }, { kind: "literal", value: 0.5 }] },
      { kind: "operation", op: "add", inputs: [{ kind: "literal", value: 10 }, { kind: "literal", value: -10 }] },
      { kind: "literal", value: 0 }, { kind: "literal", value: 1 }
    ]
  } }] });
  const graph = { ...input.graph, edges: input.graph.edges.filter((edge) => edge.target !== "solid") };
  graph.edges.push({ source: "damp", sourceHandle: "value", target: "solid", targetHandle: "red" });
  return { ...input, graph, descriptors };
}

export function alphaFixture(): CompileInput {
  const input = fixture();
  return { ...input, graph: { nodes: [{ id: "batch", type: "image" }, { id: "invert", type: "invert" }, { id: "out", type: "out" }], edges: [
    { source: "batch", sourceHandle: "image", target: "invert", targetHandle: "source" },
    { source: "invert", sourceHandle: "image", target: "out", targetHandle: "image" }
  ] }, batchTextures: [{ node: "batch", output: "image", texture: { ...texture, alpha: "straight" } }] };
}

/**
 * Bidirectional rgba16float alpha conversion using published catalog modules:
 * straight rgba16float batch -> alpha.straightToPremul@1 (rgba16float) -> color.invert@1 (rgba16float)
 * -> alpha.premulToStraight@1 (rgba16float) -> keyer.chromaKey@1 (rgba8unorm) -> out.
 */
export function floatAlphaFixture(): CompileInput {
  const input = fixture();
  const descriptors = new Map<string, LiveDescriptor>(input.descriptors);
  descriptors.set("invert-float", {
    kind: "shader",
    module: "color.invert@1",
    output: "image",
    textureInputs: { source: { alpha: "premultiplied", colorSpace: "encoded-sdr" } },
    uniforms: [{ property: "amount", default: 1 }],
    texture: { format: "rgba16float", colorSpace: "encoded-sdr", alpha: "premultiplied", size: { kind: "session" } },
    retention: "retained"
  });
  descriptors.set("chroma-key", {
    kind: "shader",
    module: "keyer.chromaKey@1",
    output: "image",
    textureInputs: { source: { alpha: "straight", colorSpace: "encoded-sdr" } },
    uniforms: [
      { property: "keyColor", default: [0, 1, 0] },
      { property: "tolerance", default: 0 },
      { property: "softness", default: 0.1 },
      { property: "spill", default: 0 }
    ],
    texture: { format: "rgba8unorm", colorSpace: "encoded-sdr", alpha: "premultiplied", size: { kind: "input", input: "source", scale: 1 } },
    retention: "retained"
  });
  return {
    ...input,
    descriptors,
    graph: {
      nodes: [
        { id: "batch", type: "image" },
        { id: "invert", type: "invert-float" },
        { id: "key", type: "chroma-key" },
        { id: "out", type: "out" }
      ],
      edges: [
        { source: "batch", sourceHandle: "image", target: "invert", targetHandle: "source" },
        { source: "invert", sourceHandle: "image", target: "key", targetHandle: "source" },
        { source: "key", sourceHandle: "image", target: "out", targetHandle: "image" }
      ]
    },
    batchTextures: [{
      node: "batch",
      output: "image",
      texture: { format: "rgba16float", colorSpace: "encoded-sdr", alpha: "straight", size: { kind: "session" } }
    }]
  };
}
