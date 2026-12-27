import { readFileSync } from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import type { GraphData } from "@nodetool-ai/protocol";
import {
  CUSTOM_SHADER_FRAGMENT_ENTRY,
  CUSTOM_SHADER_VERTEX_ENTRY,
  PLAN_SCHEMA,
  compileRealtimeGraph,
  mapWrappedWgslLocation,
  wrapCustomFragmentWgsl,
  type CompileInput,
  type CustomShaderDescriptor,
  type LiveDescriptor,
  type Session
} from "../src/index.js";

const ajv = new Ajv2020({ strict: false });
const validatePlan = ajv.compile(PLAN_SCHEMA);

const SESSION: Session = {
  sampleRate: 48000,
  quantum: 128,
  channels: "stereo",
  width: 64,
  height: 32,
  seed: 19
};

const CUSTOM_DESCRIPTOR: CustomShaderDescriptor = {
  kind: "custom-shader",
  sourceProperty: "code",
  defaultSource: `fn fragment(uv: vec2f) -> vec4f {
  return vec4f(uv.x, uv.y, uniforms.param0, 1.0);
}`,
  output: "output",
  textureInputs: {
    image0: { colorSpace: "encoded-sdr", alpha: "premultiplied", optional: true },
    image1: { colorSpace: "encoded-sdr", alpha: "premultiplied", optional: true }
  },
  uniforms: [
    { property: "param0", default: 0.25 },
    { property: "color", default: [1, 0.5, 0.25, 1] }
  ],
  texture: {
    format: "rgba8unorm",
    colorSpace: "encoded-sdr",
    alpha: "premultiplied",
    size: { kind: "session" }
  },
  retention: "volatile"
};

function makeDescriptors(): Map<string, LiveDescriptor> {
  return new Map<string, LiveDescriptor>([
    ["custom", CUSTOM_DESCRIPTOR],
    ["constant", { kind: "control", op: "constant", output: "value", value: { property: "value", default: 0.75 } }],
    ["out", { kind: "render-output", input: "image", colorSpace: "srgb" }]
  ]);
}

function makeInput(graph: GraphData, extra?: Partial<CompileInput>): CompileInput {
  return {
    graph,
    descriptors: makeDescriptors(),
    outputs: ["out"],
    session: SESSION,
    revision: 1,
    ...extra
  };
}

describe("WP21 custom shader compilation & WGSL wrapper", () => {
  it("compiles a custom WGSL fragment shader with standard inputs, bound textures, and uniform params", () => {
    const userSource = [
      "fn tint(c: vec4f) -> vec4f {",
      "  return c * uniforms.color;",
      "}",
      "fn fragment(uv: vec2f) -> vec4f {",
      "  let src = textureSample(image0, linearSampler, uv);",
      "  return tint(vec4f(src.r, uniforms.param0, uniforms.time * 0.1, 1.0));",
      "}"
    ].join("\n");

    const result = compileRealtimeGraph(
      makeInput(
        {
          nodes: [
            { id: "batch_img", type: "test.BatchImage" },
            { id: "ctrl", type: "constant", properties: { value: 0.6 } },
            { id: "fx", type: "custom", properties: { code: userSource } },
            { id: "out", type: "out" }
          ],
          edges: [
            { source: "batch_img", sourceHandle: "image", target: "fx", targetHandle: "image0" },
            { source: "ctrl", sourceHandle: "value", target: "fx", targetHandle: "param0" },
            { source: "fx", sourceHandle: "output", target: "out", targetHandle: "image" }
          ]
        },
        {
          batchTextures: [
            {
              node: "batch_img",
              output: "image",
              texture: {
                format: "rgba8unorm",
                colorSpace: "encoded-sdr",
                alpha: "premultiplied",
                size: { kind: "session" }
              }
            }
          ]
        }
      )
    );

    expect(result.status).toBe("ok");
    if (result.status !== "ok") { return; }

    expect(validatePlan(result.plan), JSON.stringify(validatePlan.errors)).toBe(true);
    expect(result.plan.render.customShaders).toHaveLength(1);
    const custom = result.plan.render.customShaders![0];
    expect(custom.node).toBe("fx");
    expect(custom.module.startsWith("custom:fx@")).toBe(true);
    expect(custom.vertexEntryPoint).toBe(CUSTOM_SHADER_VERTEX_ENTRY);
    expect(custom.entryPoint).toBe(CUSTOM_SHADER_FRAGMENT_ENTRY);
    expect(custom.source).toBe(userSource);
    expect(custom.sourceLineCount).toBe(7);

    // Verify exact 1:1 line-offset mapping between wrapped WGSL and user source.
    const wrappedLines = custom.wgsl.split("\n");
    const userLines = userSource.split("\n");
    for (let i = 0; i < userLines.length; i++) {
      expect(wrappedLines[custom.sourceLineOffset + i]).toBe(userLines[i]);
      const mapped = mapWrappedWgslLocation(
        custom.sourceLineOffset + i + 1,
        5,
        custom.sourceLineOffset,
        custom.sourceLineCount
      );
      expect(mapped).toEqual({ line: i + 1, column: 5, region: "user" });
    }

    // Standard uniforms come first with exact WGSL std140/uniform offsets,
    // followed by param0 (f32) and color (vec4f aligned to 16 bytes).
    expect(custom.uniforms).toEqual([
      { name: "time", type: "f32", offset: 0 },
      { name: "dt", type: "f32", offset: 4 },
      { name: "resolution", type: "vec2f", offset: 8 },
      { name: "beats", type: "f32", offset: 16 },
      { name: "frame", type: "f32", offset: 20 },
      { name: "param0", type: "f32", offset: 24 },
      { name: "color", type: "vec4f", offset: 32 }
    ]);
    expect(custom.uniformSize).toBe(48);

    const pass = result.plan.render.passes.find((p) => p.node === "fx");
    expect(pass).toBeDefined();
    expect(pass!.module).toBe(custom.module);
    expect(pass!.uniforms).toHaveLength(custom.uniforms.length);
    expect(pass!.inputs.image0).toBe(result.plan.slots[0].id);
    expect(result.report.liveNodes).toContainEqual({ node: "fx", domain: "render", kind: "custom-shader" });
  });

  it("changes custom shader module digest on code edits and stays deterministic for identical source", () => {
    const compileWith = (code: string) =>
      compileRealtimeGraph(
        makeInput({
          nodes: [
            { id: "fx", type: "custom", properties: { code } },
            { id: "out", type: "out" }
          ],
          edges: [{ source: "fx", sourceHandle: "output", target: "out", targetHandle: "image" }]
        })
      );

    const a1 = compileWith("fn fragment(uv: vec2f) -> vec4f { return vec4f(1.0, 0.0, 0.0, 1.0); }");
    const a2 = compileWith("fn fragment(uv: vec2f) -> vec4f { return vec4f(1.0, 0.0, 0.0, 1.0); }");
    const b1 = compileWith("fn fragment(uv: vec2f) -> vec4f { return vec4f(0.0, 1.0, 0.0, 1.0); }");

    expect(a1.status).toBe("ok");
    expect(a2.status).toBe("ok");
    expect(b1.status).toBe("ok");
    if (a1.status !== "ok" || a2.status !== "ok" || b1.status !== "ok") { return; }

    expect(a1.plan.render.customShaders![0].module).toBe(a2.plan.render.customShaders![0].module);
    expect(a1.plan.render.customShaders![0].module).not.toBe(b1.plan.render.customShaders![0].module);
  });

  it("inserts explicit alpha conversion when a straight batch texture feeds a premultiplied custom shader", () => {
    const result = compileRealtimeGraph(
      makeInput(
        {
          nodes: [
            { id: "batch_img", type: "test.BatchImage" },
            { id: "fx", type: "custom" },
            { id: "out", type: "out" }
          ],
          edges: [
            { source: "batch_img", sourceHandle: "image", target: "fx", targetHandle: "image0" },
            { source: "fx", sourceHandle: "output", target: "out", targetHandle: "image" }
          ]
        },
        {
          batchTextures: [
            {
              node: "batch_img",
              output: "image",
              texture: {
                format: "rgba8unorm",
                colorSpace: "encoded-sdr",
                alpha: "straight",
                size: { kind: "session" }
              }
            }
          ]
        }
      )
    );
    expect(result.status).toBe("ok");
    if (result.status !== "ok") { return; }
    expect(validatePlan(result.plan)).toBe(true);
    expect(result.plan.render.passes[0].module).toBe("alpha.straightToPremul@1");
    expect(result.plan.render.passes[1].node).toBe("fx");
    expect(result.plan.render.passes[1].inputs.image0).toBe(result.plan.render.passes[0].node);
  });

  it("normalizes CRLF line endings and ignores stage attributes inside WGSL comments", () => {
    const wrapped = wrapCustomFragmentWgsl(
      "fx",
      "// @compute is only a comment\r\n/* @vertex\r\n   @fragment */\r\nfn fragment(uv: vec2f) -> vec4f {\r\n  return vec4f(uv, 0.0, 1.0);\r\n}",
      ["image0"],
      [{ name: "time", type: "f32" }]
    );
    expect(wrapped.sourceLineCount).toBe(6);
    expect(wrapped.source).not.toContain("\r");
    expect(wrapped.wgsl.split("\n")[wrapped.sourceLineOffset + 3]).toBe("fn fragment(uv: vec2f) -> vec4f {");
  });

  it("rejects empty source, compute shaders, and explicit @fragment/@vertex attributes", () => {
    const run = (code: unknown) =>
      compileRealtimeGraph(
        makeInput({
          nodes: [
            { id: "fx", type: "custom", properties: { code } },
            { id: "out", type: "out" }
          ],
          edges: [{ source: "fx", sourceHandle: "output", target: "out", targetHandle: "image" }]
        })
      );

    const empty = run("   \n  ");
    expect(empty.status).toBe("error");
    if (empty.status === "error") {
      expect(empty.diagnostics[0].node).toBe("fx");
      expect(empty.diagnostics[0].reason).toBe("custom_shader");
    }

    const compute = run("@compute @workgroup_size(8,8) fn main() {}");
    expect(compute.status).toBe("error");
    if (compute.status === "error") {
      expect(compute.diagnostics[0].node).toBe("fx");
      expect(compute.diagnostics[0].reason).toBe("unsupported");
    }

    const vertex = run("@vertex fn v() -> @builtin(position) vec4f { return vec4f(0.0); }");
    expect(vertex.status).toBe("error");
    if (vertex.status === "error") {
      expect(vertex.diagnostics[0].node).toBe("fx");
      expect(vertex.diagnostics[0].reason).toBe("custom_shader");
    }

    const fragAttr = run("@fragment fn fragment(uv: vec2f) -> @location(0) vec4f { return vec4f(1.0); }");
    expect(fragAttr.status).toBe("error");
    if (fragAttr.status === "error") {
      expect(fragAttr.diagnostics[0].node).toBe("fx");
      expect(fragAttr.diagnostics[0].reason).toBe("custom_shader");
    }
  });

  it("maps preamble and epilogue wrapped line numbers cleanly", () => {
    expect(mapWrappedWgslLocation(5, 2, 20, 4)).toEqual({ line: 1, column: 2, region: "preamble" });
    expect(mapWrappedWgslLocation(21, 1, 20, 4)).toEqual({ line: 1, column: 1, region: "user" });
    expect(mapWrappedWgslLocation(24, 9, 20, 4)).toEqual({ line: 4, column: 9, region: "user" });
    expect(mapWrappedWgslLocation(27, 3, 20, 4)).toEqual({ line: 4, column: 3, region: "epilogue" });
  });

  it("propagates effective volatility downstream when a volatile custom shader feeds a retained filter (A4)", () => {
    const descriptors = makeDescriptors();
    descriptors.set("invert", {
      kind: "shader",
      module: "color.invert@1",
      output: "output",
      textureInputs: { source: { colorSpace: "encoded-sdr", alpha: "premultiplied" } },
      uniforms: [{ property: "amount", default: 1 }],
      texture: {
        format: "rgba8unorm",
        colorSpace: "encoded-sdr",
        alpha: "premultiplied",
        size: { kind: "input", input: "source", scale: 1 }
      },
      retention: "retained"
    });
    const result = compileRealtimeGraph({
      graph: {
        nodes: [
          { id: "fx", type: "custom" },
          { id: "inv", type: "invert" },
          { id: "out", type: "out" }
        ],
        edges: [
          { source: "fx", sourceHandle: "output", target: "inv", targetHandle: "source" },
          { source: "inv", sourceHandle: "output", target: "out", targetHandle: "image" }
        ]
      },
      descriptors,
      outputs: ["out"],
      session: SESSION,
      revision: 1
    });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") { return; }
    expect(validatePlan(result.plan), JSON.stringify(validatePlan.errors)).toBe(true);
    expect(result.plan.render.passes.map((p) => [p.node, p.retention])).toEqual([
      ["fx", "volatile"],
      ["inv", "volatile"]
    ]);
  });

  it("rejects stage attributes split by block comments (A9)", () => {
    const cases = [
      "@vertex/**/fn v() -> @builtin(position) vec4f { return vec4f(0.0); }\nfn fragment(uv: vec2f) -> vec4f { return vec4f(1.0); }",
      "@compute/*comment*/@workgroup_size(1) fn c() {}\nfn fragment(uv: vec2f) -> vec4f { return vec4f(1.0); }",
      "@fragment/**/fn f() -> @location(0) vec4f { return vec4f(1.0); }"
    ];
    for (const code of cases) {
      const result = compileRealtimeGraph(
        makeInput({
          nodes: [
            { id: "fx", type: "custom", properties: { code } },
            { id: "out", type: "out" }
          ],
          edges: [{ source: "fx", sourceHandle: "output", target: "out", targetHandle: "image" }]
        })
      );
      expect(result.status).toBe("error");
    }
  });

  it("enforces UTF-8 byte limits, sourceLineCount <= 100000, and customShaders <= 1024 (A8/S5)", () => {
    // Multi-byte UTF-8: 100,000 3-byte chars = 100,000 UTF-16 code units (< 262,144) but 300,000 UTF-8 bytes (> 262,144).
    const utf8Heavy = `// ${"\u2603".repeat(100000)}\nfn fragment(uv: vec2f) -> vec4f { return vec4f(1.0); }`;
    const utf8Res = compileRealtimeGraph(
      makeInput({
        nodes: [
          { id: "fx", type: "custom", properties: { code: utf8Heavy } },
          { id: "out", type: "out" }
        ],
        edges: [{ source: "fx", sourceHandle: "output", target: "out", targetHandle: "image" }]
      })
    );
    expect(utf8Res.status).toBe("error");

    // 100,001 lines (> schema max 100,000) while remaining < 262,144 bytes.
    const tooManyLines = `${"\n".repeat(100000)}fn fragment(uv: vec2f) -> vec4f { return vec4f(1.0); }`;
    const lineRes = compileRealtimeGraph(
      makeInput({
        nodes: [
          { id: "fx", type: "custom", properties: { code: tooManyLines } },
          { id: "out", type: "out" }
        ],
        edges: [{ source: "fx", sourceHandle: "output", target: "out", targetHandle: "image" }]
      })
    );
    expect(lineRes.status).toBe("error");

    // 1,025 chained custom shaders (> schema maxItems 1024).
    const nodes = [];
    const edges = [];
    for (let i = 0; i < 1025; i++) {
      nodes.push({ id: `fx_${i}`, type: "custom", properties: { code: "fn fragment(uv: vec2f) -> vec4f { return vec4f(1.0); }" } });
      if (i > 0) {
        edges.push({ source: `fx_${i - 1}`, sourceHandle: "output", target: `fx_${i}`, targetHandle: "image0" });
      }
    }
    nodes.push({ id: "out", type: "out" });
    edges.push({ source: "fx_1024", sourceHandle: "output", target: "out", targetHandle: "image" });
    const countRes = compileRealtimeGraph(makeInput({ nodes, edges }));
    expect(countRes.status).toBe("error");
  });

  it("matches the checked-in cross-language TS->C++ oracle fixture byte-for-byte (SC2)", () => {
    const wgsl = [
      "// Non-ASCII comment: café π",
      "/* nested /* block */ comment */",
      "fn fragment(uv: vec2f) -> vec4f {",
      "  let a = clamp(uniforms.color.a, 0.0, 1.0);",
      "  return vec4f(uniforms.color.rgb * a, a);",
      "}"
    ].join("\n");

    const descriptors = new Map<string, LiveDescriptor>([
      [
        "custom",
        {
          kind: "custom-shader",
          sourceProperty: "code",
          defaultSource: wgsl,
          output: "output",
          textureInputs: {
            image0: { colorSpace: "linear", alpha: "premultiplied", optional: true }
          },
          uniforms: [
            { property: "param0", default: 0.25 },
            { property: "color", default: [0.2, 0.4, 0.6, 0.5] }
          ],
          texture: {
            format: "rgba8unorm",
            colorSpace: "linear",
            alpha: "premultiplied",
            size: { kind: "session" }
          },
          retention: "volatile"
        }
      ],
      ["out", { kind: "render-output", input: "image", colorSpace: "srgb" }]
    ]);

    const result = compileRealtimeGraph({
      graph: {
        nodes: [
          {
            id: "shader_é_π/1",
            type: "custom",
            properties: {
              code: wgsl,
              param0: 0.25,
              color: [0.2, 0.4, 0.6, 0.5]
            }
          },
          { id: "out", type: "out", properties: {} }
        ],
        edges: [
          {
            id: "e1",
            source: "shader_é_π/1",
            sourceHandle: "output",
            target: "out",
            targetHandle: "image"
          }
        ]
      },
      outputs: ["out"],
      revision: 1,
      session: { sampleRate: 48000, quantum: 128, channels: "stereo", width: 64, height: 64, seed: 7 },
      descriptors
    });

    expect(result.status).toBe("ok");
    if (result.status !== "ok") { return; }
    const fixturePath = path.resolve(
      import.meta.dirname,
      "../../../native/realtime/tests/fixtures/custom-shader-ts-oracle.json"
    );
    const oracleJson = readFileSync(fixturePath, "utf8");
    expect(`${JSON.stringify(result.plan, null, 2)}\n`).toBe(oracleJson);
  });

  it("derives compatible pending boundary format for custom-shader textureInputs requiring rgba16float", () => {
    const descriptors = makeDescriptors();
    descriptors.set("hdr-custom", {
      ...CUSTOM_DESCRIPTOR,
      textureInputs: {
        image0: { colorSpace: "linear", alpha: "premultiplied", format: "rgba16float" }
      },
      texture: {
        format: "rgba16float",
        colorSpace: "linear",
        alpha: "premultiplied",
        size: { kind: "session" }
      }
    });

    const pending = compileRealtimeGraph({
      graph: {
        nodes: [
          { id: "batch_img", type: "test.BatchImage" },
          { id: "fx", type: "hdr-custom" },
          { id: "out", type: "out" }
        ],
        edges: [
          { source: "batch_img", sourceHandle: "image", target: "fx", targetHandle: "image0" },
          { source: "fx", sourceHandle: "output", target: "out", targetHandle: "image" }
        ]
      },
      descriptors,
      outputs: ["out"],
      session: SESSION,
      revision: 1,
      batchTextures: [],
      allowPendingBoundaries: true
    });

    expect(pending.status).toBe("ok");
    if (pending.status !== "ok") { return; }
    expect(validatePlan(pending.plan), JSON.stringify(validatePlan.errors)).toBe(true);
    expect(pending.plan.slots[0]).toMatchObject({
      id: "@slot:batch_img:image",
      kind: "texture",
      output: { format: "rgba16float" }
    });
    expect(pending.boundaries[0]).toMatchObject({
      slot: "@slot:batch_img:image",
      pending: true
    });

    // Conflicting format requirements between a built-in shader (rgba8unorm) and custom-shader (rgba16float) reject.
    descriptors.set("sdr-only", {
      kind: "shader",
      module: "color.invert@1",
      output: "output",
      textureInputs: { source: { colorSpace: "encoded-sdr", alpha: "premultiplied", format: "rgba8unorm" } },
      uniforms: [],
      texture: { format: "rgba8unorm", colorSpace: "encoded-sdr", alpha: "premultiplied", size: { kind: "session" } },
      retention: "retained"
    });
    descriptors.set("composite", {
      kind: "shader",
      module: "test.composite@1",
      output: "output",
      textureInputs: {
        a: { colorSpace: "linear", alpha: "premultiplied" },
        b: { colorSpace: "linear", alpha: "premultiplied" }
      },
      uniforms: [],
      texture: { format: "rgba16float", colorSpace: "linear", alpha: "premultiplied", size: { kind: "session" } },
      retention: "retained"
    });
    const conflict = compileRealtimeGraph({
      graph: {
        nodes: [
          { id: "batch_img", type: "test.BatchImage" },
          { id: "sdr", type: "sdr-only" },
          { id: "fx", type: "hdr-custom" },
          { id: "comp", type: "composite" },
          { id: "out", type: "out" }
        ],
        edges: [
          { source: "batch_img", sourceHandle: "image", target: "sdr", targetHandle: "source" },
          { source: "batch_img", sourceHandle: "image", target: "fx", targetHandle: "image0" },
          { source: "sdr", sourceHandle: "output", target: "comp", targetHandle: "a" },
          { source: "fx", sourceHandle: "output", target: "comp", targetHandle: "b" },
          { source: "comp", sourceHandle: "output", target: "out", targetHandle: "image" }
        ]
      },
      descriptors,
      outputs: ["out"],
      session: SESSION,
      revision: 1,
      batchTextures: [],
      allowPendingBoundaries: true
    });
    expect(conflict).toMatchObject({ status: "error", diagnostics: [{ node: "fx", reason: "format" }] });
  });
});
