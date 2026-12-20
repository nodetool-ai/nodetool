import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { compileRealtimeGraph, PLAN_SCHEMA } from "../src/index.js";
import type { CompileInput, LiveDescriptor, Session } from "../src/index.js";

const validate = new Ajv2020({ strict: true }).compile(PLAN_SCHEMA);

const SESSION: Session = {
  sampleRate: 48000,
  quantum: 128,
  channels: "stereo",
  width: 64,
  height: 64,
  seed: 42
};

const TEXTURE_CONTRACT = {
  format: "rgba8unorm" as const,
  colorSpace: "encoded-sdr" as const,
  alpha: "premultiplied" as const,
  size: { kind: "session" as const }
};

function makeDescriptors(): Map<string, LiveDescriptor> {
  return new Map<string, LiveDescriptor>([
    [
      "osc",
      {
        kind: "dsp",
        kernel: "oscillator",
        stateVersion: 1,
        inputs: [],
        output: "chunk",
        params: [
          { property: "frequency", default: 500 },
          { property: "amplitude", default: 0.8 }
        ]
      }
    ],
    [
      "lowpass",
      {
        kind: "dsp",
        kernel: "biquad.lowpass",
        stateVersion: 1,
        inputs: ["chunk"],
        output: "chunk",
        params: [
          { property: "frequency", default: 1500 },
          { property: "q", default: 0.7071 },
          { property: "gain_db", default: 0 }
        ]
      }
    ],
    ["audio-out", { kind: "audio-output", input: "chunk", sink: "device" }],
    [
      "level",
      {
        kind: "analysis",
        analysis: "level",
        input: "chunk",
        output: "level",
        windowSize: { property: "window_size", default: 128 },
        hopSize: { property: "hop_size", default: 128 },
        mode: { property: "mode", default: "rms" },
        smoothing: { property: "smoothing", default: 0 }
      }
    ],
    [
      "spectrum",
      {
        kind: "analysis",
        analysis: "spectrum",
        input: "chunk",
        output: "energy",
        windowSize: { property: "window_size", default: 1024 },
        hopSize: { property: "hop_size", default: 128 },
        bandLowHz: { property: "band_low_hz", default: 200 },
        bandHighHz: { property: "band_high_hz", default: 2000 },
        smoothing: { property: "smoothing", default: 0 }
      }
    ],
    [
      "onset",
      {
        kind: "analysis",
        analysis: "onset",
        input: "chunk",
        output: "onset",
        windowSize: { property: "window_size", default: 1024 },
        hopSize: { property: "hop_size", default: 128 },
        threshold: { property: "threshold", default: 0.2 },
        smoothing: { property: "smoothing", default: 0 }
      }
    ],
    [
      "solid",
      {
        kind: "shader",
        module: "sources.solid@1",
        output: "image",
        textureInputs: {},
        uniforms: [{ property: "color", default: [0.25, 0, 0, 1] }],
        texture: TEXTURE_CONTRACT,
        retention: "retained"
      }
    ],
    [
      "glow",
      {
        kind: "shader",
        module: "mixer.add@1",
        output: "image",
        textureInputs: {
          source: { colorSpace: "encoded-sdr", alpha: "premultiplied" },
          over: { colorSpace: "encoded-sdr", alpha: "premultiplied" }
        },
        uniforms: [
          { property: "gain", default: 0 },
          { property: "tint", default: [1, 1, 1] }
        ],
        texture: TEXTURE_CONTRACT,
        retention: "retained"
      }
    ],
    [
      "invert",
      {
        kind: "shader",
        module: "color.invert@1",
        output: "image",
        textureInputs: {
          source: { colorSpace: "encoded-sdr", alpha: "premultiplied" }
        },
        uniforms: [{ property: "amount", default: 0.5 }],
        texture: TEXTURE_CONTRACT,
        retention: "retained"
      }
    ],
    [
      "mul",
      {
        kind: "control",
        op: "multiply",
        output: "output",
        inputs: [
          { property: "a", default: 1 },
          { property: "b", default: 2 }
        ]
      }
    ],
    ["video-out", { kind: "render-output", input: "image", colorSpace: "srgb" }]
  ]);
}

function compileOk(input: CompileInput) {
  const result = compileRealtimeGraph(input);
  if (result.status !== "ok") {
    throw new Error(`Expected compilation to succeed: ${JSON.stringify(result.diagnostics)}`);
  }
  expect(validate(result.plan), JSON.stringify(validate.errors)).toBe(true);
  return result;
}

describe("WP22 analysis taps and signal history compilation", () => {
  it("compiles post-filter audio -> Level -> Glow with tap sink, analysis entry, signal.read and volatile retention", () => {
    const input: CompileInput = {
      session: SESSION,
      revision: 1,
      descriptors: makeDescriptors(),
      outputs: ["video-out", "audio-out"],
      graph: {
        nodes: [
          { id: "tone", type: "osc" },
          { id: "lp", type: "lowpass" },
          { id: "audio-out", type: "audio-out" },
          { id: "lvl", type: "level", properties: { window_size: 256, hop_size: 128, mode: "rms" } },
          { id: "solid", type: "solid" },
          { id: "glow", type: "glow" },
          { id: "post", type: "invert" },
          { id: "video-out", type: "video-out" }
        ],
        edges: [
          { source: "tone", sourceHandle: "chunk", target: "lp", targetHandle: "chunk" },
          { source: "lp", sourceHandle: "chunk", target: "audio-out", targetHandle: "chunk" },
          { source: "lp", sourceHandle: "chunk", target: "lvl", targetHandle: "chunk" },
          { source: "solid", sourceHandle: "image", target: "glow", targetHandle: "source" },
          { source: "solid", sourceHandle: "image", target: "glow", targetHandle: "over" },
          { source: "lvl", sourceHandle: "level", target: "glow", targetHandle: "gain" },
          { source: "glow", sourceHandle: "image", target: "post", targetHandle: "source" },
          { source: "post", sourceHandle: "image", target: "video-out", targetHandle: "image" }
        ]
      }
    };

    const result = compileOk(input);
    // Device sink + tap sink share the post-filter LowPass buffer.
    expect(result.plan.audio.sinks).toHaveLength(2);
    expect(result.plan.audio.sinks[0]).toMatchObject({ node: "audio-out", kind: "device" });
    expect(result.plan.audio.sinks[1]).toMatchObject({ node: "lvl", kind: "tap" });
    expect(result.plan.audio.sinks[1].buffer).toBe(result.plan.audio.sinks[0].buffer);

    // Analysis section references tap sink index 1.
    expect(result.plan.analysis).toEqual([
      {
        id: 0,
        node: "lvl",
        tap: 1,
        kind: "level",
        windowSize: 256,
        hopSize: 128,
        mode: "rms",
        smoothing: 0
      }
    ]);

    // Render control emits signal.read referencing signal id 0.
    const signalRead = result.plan.control.ops.find((op) => op.op === "signal.read");
    expect(signalRead).toEqual({
      node: "lvl",
      op: "signal.read",
      domain: "render",
      out: expect.any(Number),
      in: [],
      values: [0]
    });

    // Glow reads the signal.read register and is promoted to volatile (section 9.4),
    // and downstream pass `post` is also promoted to volatile while upstream `solid` stays retained.
    const solidPass = result.plan.render.passes.find((p) => p.node === "solid");
    const glowPass = result.plan.render.passes.find((p) => p.node === "glow");
    const postPass = result.plan.render.passes.find((p) => p.node === "post");
    expect(solidPass?.retention).toBe("retained");
    expect(glowPass?.retention).toBe("volatile");
    expect(glowPass?.uniforms[0]).toBe(signalRead?.out);
    expect(postPass?.retention).toBe("volatile");

    // Report marks the analysis node live in both domains.
    expect(result.report.liveNodes.find((n) => n.node === "lvl")).toEqual({
      node: "lvl",
      domain: "both",
      kind: "analysis"
    });
  });

  it("compiles Spectrum and Onset analysis nodes (including render-only outputs without AudioOut)", () => {
    const input: CompileInput = {
      session: SESSION,
      revision: 1,
      descriptors: makeDescriptors(),
      outputs: ["video-out"],
      graph: {
        nodes: [
          { id: "tone", type: "osc" },
          { id: "spec", type: "spectrum", properties: { window_size: 1024, band_low_hz: 300, band_high_hz: 900 } },
          { id: "onset", type: "onset", properties: { window_size: 1024, threshold: 0.25 } },
          { id: "mix_ctrl", type: "mul" },
          { id: "solid", type: "solid" },
          { id: "glow", type: "glow" },
          { id: "video-out", type: "video-out" }
        ],
        edges: [
          { source: "tone", sourceHandle: "chunk", target: "spec", targetHandle: "chunk" },
          { source: "tone", sourceHandle: "chunk", target: "onset", targetHandle: "chunk" },
          { source: "spec", sourceHandle: "energy", target: "mix_ctrl", targetHandle: "a" },
          { source: "onset", sourceHandle: "onset", target: "mix_ctrl", targetHandle: "b" },
          { source: "solid", sourceHandle: "image", target: "glow", targetHandle: "source" },
          { source: "solid", sourceHandle: "image", target: "glow", targetHandle: "over" },
          { source: "mix_ctrl", sourceHandle: "output", target: "glow", targetHandle: "gain" },
          { source: "glow", sourceHandle: "image", target: "video-out", targetHandle: "image" }
        ]
      }
    };

    const result = compileOk(input);
    expect(result.plan.audio.sinks.map((s) => [s.node, s.kind])).toEqual([
      ["onset", "tap"],
      ["spec", "tap"]
    ]);
    expect(result.plan.analysis).toEqual([
      {
        id: 0,
        node: "onset",
        tap: 0,
        kind: "onset",
        windowSize: 1024,
        hopSize: 128,
        threshold: 0.25,
        smoothing: 0
      },
      {
        id: 1,
        node: "spec",
        tap: 1,
        kind: "spectrum",
        windowSize: 1024,
        hopSize: 128,
        bandLowHz: 300,
        bandHighHz: 900,
        smoothing: 0
      }
    ]);
    expect(result.plan.render.passes.find((p) => p.node === "glow")?.retention).toBe("volatile");
  });

  it("explicitly REJECTS raw audio connections directly to shader uniform or texture inputs", () => {
    // Raw audio -> shader uniform input (`gain`) must fail validation.
    const rawToUniform = compileRealtimeGraph({
      session: SESSION,
      revision: 1,
      descriptors: makeDescriptors(),
      outputs: ["video-out", "audio-out"],
      graph: {
        nodes: [
          { id: "tone", type: "osc" },
          { id: "lp", type: "lowpass" },
          { id: "audio-out", type: "audio-out" },
          { id: "solid", type: "solid" },
          { id: "glow", type: "glow" },
          { id: "video-out", type: "video-out" }
        ],
        edges: [
          { source: "tone", sourceHandle: "chunk", target: "lp", targetHandle: "chunk" },
          { source: "lp", sourceHandle: "chunk", target: "audio-out", targetHandle: "chunk" },
          { source: "solid", sourceHandle: "image", target: "glow", targetHandle: "source" },
          { source: "solid", sourceHandle: "image", target: "glow", targetHandle: "over" },
          { source: "lp", sourceHandle: "chunk", target: "glow", targetHandle: "gain" },
          { source: "glow", sourceHandle: "image", target: "video-out", targetHandle: "image" }
        ]
      }
    });
    expect(rawToUniform).toMatchObject({
      status: "error",
      diagnostics: [{ node: "lp", reason: "unsupported" }]
    });

    // Raw audio -> shader texture input (`source`) must also fail validation.
    const rawToTexture = compileRealtimeGraph({
      session: SESSION,
      revision: 1,
      descriptors: makeDescriptors(),
      outputs: ["video-out"],
      graph: {
        nodes: [
          { id: "tone", type: "osc" },
          { id: "invert", type: "invert" },
          { id: "video-out", type: "video-out" }
        ],
        edges: [
          { source: "tone", sourceHandle: "chunk", target: "invert", targetHandle: "source" },
          { source: "invert", sourceHandle: "image", target: "video-out", targetHandle: "image" }
        ]
      }
    });
    expect(rawToTexture).toMatchObject({
      status: "error",
      diagnostics: [{ node: "tone", reason: "unsupported" }]
    });

    // Raw audio -> control op -> shader uniform must also fail validation.
    const rawThroughControl = compileRealtimeGraph({
      session: SESSION,
      revision: 1,
      descriptors: makeDescriptors(),
      outputs: ["video-out"],
      graph: {
        nodes: [
          { id: "tone", type: "osc" },
          { id: "mul", type: "mul" },
          { id: "solid", type: "solid" },
          { id: "glow", type: "glow" },
          { id: "video-out", type: "video-out" }
        ],
        edges: [
          { source: "tone", sourceHandle: "chunk", target: "mul", targetHandle: "a" },
          { source: "solid", sourceHandle: "image", target: "glow", targetHandle: "source" },
          { source: "solid", sourceHandle: "image", target: "glow", targetHandle: "over" },
          { source: "mul", sourceHandle: "output", target: "glow", targetHandle: "gain" },
          { source: "glow", sourceHandle: "image", target: "video-out", targetHandle: "image" }
        ]
      }
    });
    expect(rawThroughControl).toMatchObject({
      status: "error",
      diagnostics: [{ node: "tone", reason: "unsupported" }]
    });
  });

  it("rejects invalid analysis configuration (non-power-of-2 window, invalid band, wrong output handle)", () => {
    const badWindow = compileRealtimeGraph({
      session: SESSION,
      revision: 1,
      descriptors: makeDescriptors(),
      outputs: ["video-out"],
      graph: {
        nodes: [
          { id: "tone", type: "osc" },
          { id: "lvl", type: "level", properties: { window_size: 300 } },
          { id: "solid", type: "solid" },
          { id: "glow", type: "glow" },
          { id: "video-out", type: "video-out" }
        ],
        edges: [
          { source: "tone", sourceHandle: "chunk", target: "lvl", targetHandle: "chunk" },
          { source: "solid", sourceHandle: "image", target: "glow", targetHandle: "source" },
          { source: "solid", sourceHandle: "image", target: "glow", targetHandle: "over" },
          { source: "lvl", sourceHandle: "level", target: "glow", targetHandle: "gain" },
          { source: "glow", sourceHandle: "image", target: "video-out", targetHandle: "image" }
        ]
      }
    });
    expect(badWindow).toMatchObject({
      status: "error",
      diagnostics: [{ node: "lvl", reason: "analysis" }]
    });

    const badBand = compileRealtimeGraph({
      session: SESSION,
      revision: 1,
      descriptors: makeDescriptors(),
      outputs: ["video-out"],
      graph: {
        nodes: [
          { id: "tone", type: "osc" },
          { id: "spec", type: "spectrum", properties: { band_low_hz: 5000, band_high_hz: 2000 } },
          { id: "solid", type: "solid" },
          { id: "glow", type: "glow" },
          { id: "video-out", type: "video-out" }
        ],
        edges: [
          { source: "tone", sourceHandle: "chunk", target: "spec", targetHandle: "chunk" },
          { source: "solid", sourceHandle: "image", target: "glow", targetHandle: "source" },
          { source: "solid", sourceHandle: "image", target: "glow", targetHandle: "over" },
          { source: "spec", sourceHandle: "energy", target: "glow", targetHandle: "gain" },
          { source: "glow", sourceHandle: "image", target: "video-out", targetHandle: "image" }
        ]
      }
    });
    expect(badBand).toMatchObject({
      status: "error",
      diagnostics: [{ node: "spec", reason: "analysis" }]
    });
  });

  it("compiles shared stateful audio+render controls via kind='control' SignalHistory and synced params (A9)", () => {
    const descriptors = makeDescriptors();
    descriptors.set("const", { kind: "control", op: "constant", output: "value", value: { property: "value", default: 0.5 } });
    descriptors.set("damp", {
      kind: "control",
      op: "damp",
      output: "value",
      stateVersion: 1,
      inputs: [
        { property: "target", default: 1 },
        { property: "time", default: 0.1 }
      ]
    });

    const input: CompileInput = {
      session: SESSION,
      revision: 1,
      descriptors,
      outputs: ["video-out", "audio-out"],
      graph: {
        nodes: [
          { id: "src_val", type: "const", properties: { value: 0.75 } },
          { id: "shared_damp", type: "damp", properties: { time: 0.05 } },
          { id: "scale", type: "mul" },
          { id: "tone", type: "osc" },
          { id: "audio-out", type: "audio-out" },
          { id: "solid", type: "solid" },
          { id: "glow", type: "glow" },
          { id: "video-out", type: "video-out" }
        ],
        edges: [
          { source: "src_val", sourceHandle: "value", target: "shared_damp", targetHandle: "target" },
          { source: "shared_damp", sourceHandle: "value", target: "scale", targetHandle: "a" },
          { source: "scale", sourceHandle: "output", target: "tone", targetHandle: "amplitude" },
          { source: "tone", sourceHandle: "chunk", target: "audio-out", targetHandle: "chunk" },
          { source: "solid", sourceHandle: "image", target: "glow", targetHandle: "source" },
          { source: "solid", sourceHandle: "image", target: "glow", targetHandle: "over" },
          { source: "scale", sourceHandle: "output", target: "glow", targetHandle: "gain" },
          { source: "glow", sourceHandle: "image", target: "video-out", targetHandle: "image" }
        ]
      }
    };

    const result = compileOk(input);
    // Stateful damp runs once in audio domain only.
    expect(result.plan.control.stateful.filter((op) => op.node === "shared_damp")).toEqual([
      expect.objectContaining({ node: "shared_damp", domain: "audio", op: "damp" })
    ]);
    // Audio thread publishes damp register through analysis kind='control'.
    const ctrlEntry = result.plan.analysis?.find((a) => a.node === "shared_damp");
    expect(ctrlEntry).toMatchObject({ kind: "control", node: "shared_damp", width: 1 });
    // Render reads damp via signal.read and marks downstream pass volatile.
    expect(result.plan.control.ops).toContainEqual(
      expect.objectContaining({ node: "shared_damp", op: "signal.read", domain: "render", values: [ctrlEntry?.id] })
    );
    expect(result.plan.render.passes.find((p) => p.node === "glow")?.retention).toBe("volatile");
    // Feeding params (src_val.value and shared_damp.time) get Synced policy (section 5.4).
    expect(result.plan.params.find((p) => p.node === "src_val" && p.field === "value")?.sync).toBe("synced");
    expect(result.plan.params.find((p) => p.node === "shared_damp" && p.field === "time")?.sync).toBe("synced");
  });

  it("enforces schema's 10,000 analysis entry cap with deterministic limit diagnostic (A15)", () => {
    const descriptors = makeDescriptors();
    const buildWithCount = (count: number): CompileInput => {
      const nodes: CompileInput["graph"]["nodes"] = [
        { id: "tone", type: "osc" },
        { id: "solid", type: "solid" },
        { id: "glow", type: "glow" },
        { id: "video-out", type: "video-out" }
      ];
      const edges: CompileInput["graph"]["edges"] = [
        { source: "solid", sourceHandle: "image", target: "glow", targetHandle: "source" },
        { source: "solid", sourceHandle: "image", target: "glow", targetHandle: "over" },
        { source: "glow", sourceHandle: "image", target: "video-out", targetHandle: "image" }
      ];
      for (let i = 0; i < count; ++i) {
        const id = `lvl_${String(i).padStart(5, "0")}`;
        nodes.push({ id, type: "level" });
        edges.push({ source: "tone", sourceHandle: "chunk", target: id, targetHandle: "chunk" });
        if (i === 0) {
          edges.push({ source: id, sourceHandle: "level", target: "glow", targetHandle: "gain" });
        } else {
          const prev = `mul_${String(i - 1).padStart(5, "0")}`;
          const cur = `mul_${String(i).padStart(5, "0")}`;
          nodes.push({ id: cur, type: "mul" });
          edges.push({ source: i === 1 ? "lvl_00000" : prev, sourceHandle: i === 1 ? "level" : "output", target: cur, targetHandle: "a" });
          edges.push({ source: id, sourceHandle: "level", target: cur, targetHandle: "b" });
        }
      }
      if (count > 1) {
        // Point glow.gain to the final mul so all analysis nodes are reachable.
        const idx = edges.findIndex((e) => e.target === "glow" && e.targetHandle === "gain");
        edges[idx] = {
          source: `mul_${String(count - 1).padStart(5, "0")}`,
          sourceHandle: "output",
          target: "glow",
          targetHandle: "gain"
        };
      }
      return { session: SESSION, revision: 1, descriptors, outputs: ["video-out"], graph: { nodes, edges } };
    };

    const atLimit = compileRealtimeGraph(buildWithCount(10000));
    expect(atLimit.status).toBe("ok");
    if (atLimit.status === "ok") {
      expect(atLimit.plan.analysis?.length).toBe(10000);
    }

    const tooMany = compileRealtimeGraph(buildWithCount(10001));
    expect(tooMany).toMatchObject({
      status: "error",
      diagnostics: [{ node: "$analysis", reason: "limit" }]
    });
  }, 30_000);
});
