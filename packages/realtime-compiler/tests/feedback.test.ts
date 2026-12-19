import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { buildAudioSubgraphHasher } from "../src/FeedbackSupport.js";
import {
  BLOCK_DELAY_KERNEL,
  compileRealtimeGraph,
  FRAME_DELAY_MODULE,
  PLAN_SCHEMA,
  type AudioNode,
  type CompileInput,
  type LiveDescriptor,
  type Session,
  type TextureContract
} from "../src/index.js";

const validate = new Ajv2020({ strict: true }).compile(PLAN_SCHEMA);

const SESSION: Session = {
  sampleRate: 48000,
  quantum: 128,
  channels: "stereo",
  width: 640,
  height: 360,
  seed: 42
};

const LINEAR_FLOAT: TextureContract = {
  format: "rgba16float",
  colorSpace: "linear",
  alpha: "premultiplied",
  size: { kind: "session" }
};

function renderDescriptors(): Map<string, LiveDescriptor> {
  return new Map<string, LiveDescriptor>([
    [
      "solid",
      {
        kind: "shader",
        module: "sources.solid@1",
        output: "output",
        textureInputs: {},
        uniforms: [{ property: "color", default: [0.25, 0, 0, 1] }],
        texture: LINEAR_FLOAT,
        retention: "retained"
      }
    ],
    [
      "render-mix",
      {
        kind: "shader",
        module: "mixer.add@1",
        output: "output",
        textureInputs: {
          source: { colorSpace: "linear", alpha: "premultiplied" },
          over: { colorSpace: "linear", alpha: "premultiplied" }
        },
        uniforms: [
          { property: "gain", default: 0.5 },
          { property: "tint", default: [1, 1, 1] }
        ],
        texture: LINEAR_FLOAT,
        retention: "retained"
      }
    ],
    [
      "invert",
      {
        kind: "shader",
        module: "color.invert@1",
        output: "output",
        textureInputs: { source: { colorSpace: "linear", alpha: "premultiplied" } },
        uniforms: [{ property: "amount", default: 1 }],
        texture: LINEAR_FLOAT,
        retention: "retained"
      }
    ],
    [
      "frame-delay",
      {
        kind: "shader",
        module: FRAME_DELAY_MODULE,
        output: "output",
        textureInputs: { source: { colorSpace: "linear", alpha: "premultiplied" } },
        uniforms: [],
        texture: LINEAR_FLOAT,
        retention: "volatile",
        delayedInputs: true,
        formatProperty: "format"
      }
    ],
    [
      "video-out",
      {
        kind: "render-output",
        input: "image",
        colorSpace: "srgb"
      }
    ]
  ]);
}

function audioDescriptors(): Map<string, LiveDescriptor> {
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
          { property: "frequency", default: 440 },
          { property: "amplitude", default: 0.5 }
        ]
      }
    ],
    [
      "gain",
      {
        kind: "dsp",
        kernel: "gain",
        stateVersion: 1,
        inputs: ["chunk"],
        output: "chunk",
        params: [{ property: "gain", default: 0.5 }]
      }
    ],
    [
      "audio-mix",
      {
        kind: "dsp",
        kernel: "mix",
        stateVersion: 1,
        inputs: ["in1", "in2"],
        output: "chunk",
        params: [
          { property: "level1", default: 0.5 },
          { property: "level2", default: 0.5 }
        ]
      }
    ],
    [
      "block-delay",
      {
        kind: "dsp",
        kernel: BLOCK_DELAY_KERNEL,
        stateVersion: 1,
        inputs: ["chunk"],
        output: "chunk",
        params: [],
        delayFrames: { property: "delay_frames", default: 128 },
        delayedInputs: true
      }
    ],
    [
      "audio-out",
      {
        kind: "audio-output",
        input: "chunk",
        sink: "device"
      }
    ]
  ]);
}

function expectSuccess(input: CompileInput) {
  const result = compileRealtimeGraph(input);
  if (result.status !== "ok") {
    throw new Error(`Expected compile ok, got: ${JSON.stringify(result.diagnostics)}`);
  }
  expect(validate(result.plan), JSON.stringify(validate.errors)).toBe(true);
  return result;
}

function expectRejected(input: CompileInput, reason: string, node?: string) {
  const result = compileRealtimeGraph(input);
  expect(result.status).toBe("error");
  if (result.status === "error") {
    expect(result.diagnostics[0]?.reason).toBe(reason);
    if (node) {
      expect(result.diagnostics[0]?.node).toBe(node);
    }
  }
}

describe("WP23 feedback compiler (FrameDelay and BlockDelay)", () => {
  it("accepts render cycles through FrameDelay and emits valid rgba16float plan IR", () => {
    const descriptors = renderDescriptors();
    const input: CompileInput = {
      graph: {
        nodes: [
          { id: "solid", type: "solid" },
          { id: "fb", type: "frame-delay" },
          { id: "accum", type: "render-mix" },
          { id: "out", type: "video-out" }
        ],
        edges: [
          { source: "solid", sourceHandle: "output", target: "accum", targetHandle: "source" },
          { source: "fb", sourceHandle: "output", target: "accum", targetHandle: "over" },
          { source: "accum", sourceHandle: "output", target: "fb", targetHandle: "source" },
          { source: "accum", sourceHandle: "output", target: "out", targetHandle: "image" }
        ]
      },
      descriptors,
      outputs: ["out"],
      session: SESSION,
      revision: 1
    };

    const result = expectSuccess(input);
    const fbPass = result.plan.render.passes.find((p) => p.node === "fb");
    const solidPass = result.plan.render.passes.find((p) => p.node === "solid");
    const accumPass = result.plan.render.passes.find((p) => p.node === "accum");

    expect(fbPass).toMatchObject({
      module: FRAME_DELAY_MODULE,
      inputs: { source: "accum" },
      uniforms: [],
      retention: "volatile",
      output: { format: "rgba16float", alpha: "premultiplied" }
    });
    expect(solidPass?.retention).toBe("retained");
    // Downstream consumers of FrameDelay are promoted to volatile (section 9.4).
    expect(accumPass?.retention).toBe("volatile");
    // FrameDelay must precede its non-delayed consumer `accum`.
    const fbIndex = result.plan.render.passes.findIndex((p) => p.node === "fb");
    const accumIndex = result.plan.render.passes.findIndex((p) => p.node === "accum");
    expect(fbIndex).toBeLessThan(accumIndex);

    // Deterministic regardless of input node/edge ordering.
    const permuted = expectSuccess({
      ...input,
      graph: {
        nodes: [...input.graph.nodes].reverse(),
        edges: [...input.graph.edges].reverse()
      }
    });
    expect(permuted.plan).toEqual(result.plan);

    // Format property can explicitly request rgba8unorm (or fail on invalid format).
    const rgba8 = expectSuccess({
      ...input,
      graph: {
        ...input.graph,
        nodes: input.graph.nodes.map((n) =>
          n.id === "fb" ? { ...n, properties: { format: "rgba8unorm" } } : n
        )
      }
    });
    expect(rgba8.plan.render.passes.find((p) => p.node === "fb")?.output.format).toBe("rgba8unorm");

    expectRejected(
      {
        ...input,
        graph: {
          ...input.graph,
          nodes: input.graph.nodes.map((n) =>
            n.id === "fb" ? { ...n, properties: { format: "rgba32float" } } : n
          )
        }
      },
      "texture_contract",
      "fb"
    );
  });

  it("rejects render cycles without FrameDelay, retained FrameDelay, and circular input-relative sizes", () => {
    const descriptors = renderDescriptors();

    // Direct 2-node render cycle without FrameDelay -> rejected.
    expectRejected(
      {
        graph: {
          nodes: [
            { id: "a", type: "invert" },
            { id: "b", type: "invert" },
            { id: "out", type: "video-out" }
          ],
          edges: [
            { source: "b", sourceHandle: "output", target: "a", targetHandle: "source" },
            { source: "a", sourceHandle: "output", target: "b", targetHandle: "source" },
            { source: "b", sourceHandle: "output", target: "out", targetHandle: "image" }
          ]
        },
        descriptors,
        outputs: ["out"],
        session: SESSION,
        revision: 1
      },
      "cycle"
    );

    // Retained FrameDelay descriptor -> rejected.
    const badDescriptors = new Map(descriptors);
    const fb = badDescriptors.get("frame-delay");
    if (fb?.kind !== "shader") { throw new Error("Missing frame-delay"); }
    badDescriptors.set("frame-delay", { ...fb, retention: "retained" });
    expectRejected(
      {
        graph: {
          nodes: [
            { id: "solid", type: "solid" },
            { id: "fb", type: "frame-delay" },
            { id: "out", type: "video-out" }
          ],
          edges: [
            { source: "solid", sourceHandle: "output", target: "fb", targetHandle: "source" },
            { source: "fb", sourceHandle: "output", target: "out", targetHandle: "image" }
          ]
        },
        descriptors: badDescriptors,
        outputs: ["out"],
        session: SESSION,
        revision: 1
      },
      "retention",
      "fb"
    );

    // Circular input-relative size across FrameDelay -> rejected.
    const sizeCycleDescriptors = new Map(descriptors);
    const inv = sizeCycleDescriptors.get("invert");
    if (inv?.kind !== "shader") { throw new Error("Missing invert"); }
    sizeCycleDescriptors.set("frame-delay", {
      ...fb,
      texture: { ...LINEAR_FLOAT, size: { kind: "input", input: "source", scale: 1 } }
    });
    sizeCycleDescriptors.set("invert", {
      ...inv,
      texture: { ...LINEAR_FLOAT, size: { kind: "input", input: "source", scale: 1 } }
    });
    expectRejected(
      {
        graph: {
          nodes: [
            { id: "fb", type: "frame-delay" },
            { id: "inv", type: "invert" },
            { id: "out", type: "video-out" }
          ],
          edges: [
            { source: "inv", sourceHandle: "output", target: "fb", targetHandle: "source" },
            { source: "fb", sourceHandle: "output", target: "inv", targetHandle: "source" },
            { source: "inv", sourceHandle: "output", target: "out", targetHandle: "image" }
          ]
        },
        descriptors: sizeCycleDescriptors,
        outputs: ["out"],
        session: SESSION,
        revision: 1
      },
      "size"
    );
  });

  it("accepts audio cycles through BlockDelay (>= 1 quantum) and rejects cycles without delay or < 1 quantum", () => {
    const descriptors = audioDescriptors();
    const input: CompileInput = {
      graph: {
        nodes: [
          { id: "osc", type: "osc" },
          { id: "bd", type: "block-delay", properties: { delay_frames: 256 } },
          { id: "mix", type: "audio-mix" },
          { id: "out", type: "audio-out" }
        ],
        edges: [
          { source: "osc", sourceHandle: "chunk", target: "mix", targetHandle: "in1" },
          { source: "bd", sourceHandle: "chunk", target: "mix", targetHandle: "in2" },
          { source: "mix", sourceHandle: "chunk", target: "bd", targetHandle: "chunk" },
          { source: "mix", sourceHandle: "chunk", target: "out", targetHandle: "chunk" }
        ]
      },
      descriptors,
      outputs: ["out"],
      session: SESSION,
      revision: 1
    };

    const result = expectSuccess(input);
    const bdNode = result.plan.audio.nodes.find((n) => n.node === "bd");
    const mixNode = result.plan.audio.nodes.find((n) => n.node === "mix");
    expect(bdNode).toMatchObject({
      kernel: BLOCK_DELAY_KERNEL,
      delayFrames: 256,
      stateVersion: 1,
      in: [{ node: "mix", output: 0 }],
      params: []
    });
    expect(mixNode).toBeDefined();
    // BlockDelay must precede its non-delayed consumer `mix`, and `mix`'s buffer must stay live through capture.
    const bdIdx = result.plan.audio.nodes.findIndex((n) => n.node === "bd");
    const mixIdx = result.plan.audio.nodes.findIndex((n) => n.node === "mix");
    expect(bdIdx).toBeLessThan(mixIdx);
    expect(bdNode?.out[0]).not.toBe(mixNode?.out[0]);

    // Deterministic under graph permutation.
    const permuted = expectSuccess({
      ...input,
      graph: {
        nodes: [...input.graph.nodes].reverse(),
        edges: [...input.graph.edges].reverse()
      }
    });
    expect(permuted.plan).toEqual(result.plan);

    // Editing a node inside the feedback loop updates subgraphHash and structural delayFrames updates stateKey.
    const editedFreq = expectSuccess({
      ...input,
      graph: {
        ...input.graph,
        nodes: input.graph.nodes.map((n) =>
          n.id === "osc" ? { ...n, properties: { frequency: 880 } } : n
        )
      }
    });
    expect(editedFreq.plan.audio.sinks[0]?.subgraphHash).not.toBe(
      result.plan.audio.sinks[0]?.subgraphHash
    );
    expect(editedFreq.stateKeys).toEqual(result.stateKeys);

    const editedDelay = expectSuccess({
      ...input,
      graph: {
        ...input.graph,
        nodes: input.graph.nodes.map((n) =>
          n.id === "bd" ? { ...n, properties: { delay_frames: 512 } } : n
        )
      }
    });
    expect(editedDelay.stateKeys.find((k) => k.node === "bd")?.key).not.toBe(
      result.stateKeys.find((k) => k.node === "bd")?.key
    );

    // Audio cycle WITHOUT BlockDelay -> rejected.
    expectRejected(
      {
        graph: {
          nodes: [
            { id: "osc", type: "osc" },
            { id: "g", type: "gain" },
            { id: "mix", type: "audio-mix" },
            { id: "out", type: "audio-out" }
          ],
          edges: [
            { source: "osc", sourceHandle: "chunk", target: "mix", targetHandle: "in1" },
            { source: "g", sourceHandle: "chunk", target: "mix", targetHandle: "in2" },
            { source: "mix", sourceHandle: "chunk", target: "g", targetHandle: "chunk" },
            { source: "mix", sourceHandle: "chunk", target: "out", targetHandle: "chunk" }
          ]
        },
        descriptors,
        outputs: ["out"],
        session: SESSION,
        revision: 1
      },
      "cycle"
    );

    // BlockDelay with delayFrames < 1 quantum (127) -> rejected.
    expectRejected(
      {
        ...input,
        graph: {
          ...input.graph,
          nodes: input.graph.nodes.map((n) =>
            n.id === "bd" ? { ...n, properties: { delay_frames: 127 } } : n
          )
        }
      },
      "delay",
      "bd"
    );
  });

  it("compiles a mixed graph containing both FrameDelay and BlockDelay feedback cycles", () => {
    const descriptors = new Map<string, LiveDescriptor>([
      ...renderDescriptors(),
      ...audioDescriptors()
    ]);
    const result = expectSuccess({
      graph: {
        nodes: [
          { id: "solid", type: "solid" },
          { id: "fb", type: "frame-delay" },
          { id: "accum", type: "render-mix" },
          { id: "vout", type: "video-out" },
          { id: "osc", type: "osc" },
          { id: "bd", type: "block-delay" },
          { id: "amix", type: "audio-mix" },
          { id: "aout", type: "audio-out" }
        ],
        edges: [
          { source: "solid", sourceHandle: "output", target: "accum", targetHandle: "source" },
          { source: "fb", sourceHandle: "output", target: "accum", targetHandle: "over" },
          { source: "accum", sourceHandle: "output", target: "fb", targetHandle: "source" },
          { source: "accum", sourceHandle: "output", target: "vout", targetHandle: "image" },
          { source: "osc", sourceHandle: "chunk", target: "amix", targetHandle: "in1" },
          { source: "bd", sourceHandle: "chunk", target: "amix", targetHandle: "in2" },
          { source: "amix", sourceHandle: "chunk", target: "bd", targetHandle: "chunk" },
          { source: "amix", sourceHandle: "chunk", target: "aout", targetHandle: "chunk" }
        ]
      },
      descriptors,
      outputs: ["vout", "aout"],
      session: SESSION,
      revision: 1
    });

    expect(result.plan.render.passes.some((p) => p.module === FRAME_DELAY_MODULE)).toBe(true);
    expect(result.plan.audio.nodes.some((n) => n.kernel === BLOCK_DELAY_KERNEL)).toBe(true);
  });

  it("A7/S9: rejects delayedInputs on non-FrameDelay shader modules", () => {
    const descriptors = renderDescriptors();
    const inv = descriptors.get("invert");
    if (inv?.kind !== "shader") { throw new Error("Missing invert"); }
    descriptors.set("invert", { ...inv, retention: "volatile", delayedInputs: true });
    expectRejected(
      {
        graph: {
          nodes: [
            { id: "inv", type: "invert" },
            { id: "out", type: "video-out" }
          ],
          edges: [
            { source: "inv", sourceHandle: "output", target: "inv", targetHandle: "source" },
            { source: "inv", sourceHandle: "output", target: "out", targetHandle: "image" }
          ]
        },
        descriptors,
        outputs: ["out"],
        session: SESSION,
        revision: 1
      },
      "descriptor",
      "inv"
    );
  });

  it("A7/S9 follow-up: rejects FrameDelay descriptor with optional source or non-premultiplied alpha", () => {
    const optionalDescriptors = renderDescriptors();
    const fbOpt = optionalDescriptors.get("frame-delay");
    if (fbOpt?.kind !== "shader") { throw new Error("Missing frame-delay"); }
    optionalDescriptors.set("frame-delay", {
      ...fbOpt,
      textureInputs: {
        source: { ...fbOpt.textureInputs.source, optional: true }
      }
    });
    expectRejected(
      {
        graph: {
          nodes: [
            { id: "fb", type: "frame-delay" },
            { id: "out", type: "video-out" }
          ],
          edges: [{ source: "fb", sourceHandle: "output", target: "out", targetHandle: "image" }]
        },
        descriptors: optionalDescriptors,
        outputs: ["out"],
        session: SESSION,
        revision: 1
      },
      "descriptor",
      "fb"
    );

    const straightDescriptors = renderDescriptors();
    const fbStraight = straightDescriptors.get("frame-delay");
    if (fbStraight?.kind !== "shader") { throw new Error("Missing frame-delay"); }
    straightDescriptors.set("frame-delay", {
      ...fbStraight,
      texture: { ...fbStraight.texture, alpha: "straight" }
    });
    expectRejected(
      {
        graph: {
          nodes: [
            { id: "fb", type: "frame-delay" },
            { id: "out", type: "video-out" }
          ],
          edges: [
            { source: "fb", sourceHandle: "output", target: "fb", targetHandle: "source" },
            { source: "fb", sourceHandle: "output", target: "out", targetHandle: "image" }
          ]
        },
        descriptors: straightDescriptors,
        outputs: ["out"],
        session: SESSION,
        revision: 1
      },
      "descriptor",
      "fb"
    );
  });

  it("A4/S7: keeps an unrelated acyclic sink subgraphHash unchanged when a BlockDelay branch is added", () => {
    const descriptors = audioDescriptors();
    const baseline = expectSuccess({
      graph: {
        nodes: [
          { id: "oscA", type: "osc" },
          { id: "outA", type: "audio-out" }
        ],
        edges: [{ source: "oscA", sourceHandle: "chunk", target: "outA", targetHandle: "chunk" }]
      },
      descriptors,
      outputs: ["outA"],
      session: SESSION,
      revision: 1
    });

    const withUnrelatedFeedback = expectSuccess({
      graph: {
        nodes: [
          { id: "oscA", type: "osc" },
          { id: "outA", type: "audio-out" },
          { id: "oscB", type: "osc" },
          { id: "bdB", type: "block-delay" },
          { id: "mixB", type: "audio-mix" },
          { id: "outB", type: "audio-out" }
        ],
        edges: [
          { source: "oscA", sourceHandle: "chunk", target: "outA", targetHandle: "chunk" },
          { source: "oscB", sourceHandle: "chunk", target: "mixB", targetHandle: "in1" },
          { source: "bdB", sourceHandle: "chunk", target: "mixB", targetHandle: "in2" },
          { source: "mixB", sourceHandle: "chunk", target: "bdB", targetHandle: "chunk" },
          { source: "mixB", sourceHandle: "chunk", target: "outB", targetHandle: "chunk" }
        ]
      },
      descriptors,
      outputs: ["outA", "outB"],
      session: SESSION,
      revision: 2
    });

    const hashBefore = baseline.plan.audio.sinks.find((s) => s.node === "outA")?.subgraphHash;
    const hashAfter = withUnrelatedFeedback.plan.audio.sinks.find((s) => s.node === "outA")?.subgraphHash;
    expect(hashAfter).toBe(hashBefore);
  });

  it("A8/S8: hashes a large multi-sink fan-out from a cyclic BlockDelay subgraph in linear time", () => {
    const descriptors = audioDescriptors();
    const nodes: Array<{ id: string; type: string }> = [
      { id: "osc", type: "osc" },
      { id: "bd", type: "block-delay" },
      { id: "mix", type: "audio-mix" }
    ];
    const edges: Array<{ source: string; sourceHandle: string; target: string; targetHandle: string }> = [
      { source: "osc", sourceHandle: "chunk", target: "mix", targetHandle: "in1" },
      { source: "bd", sourceHandle: "chunk", target: "mix", targetHandle: "in2" },
      { source: "mix", sourceHandle: "chunk", target: "bd", targetHandle: "chunk" }
    ];
    const outputs: string[] = [];
    // Build a 300-node chain downstream of the feedback loop plus 300 sinks fanning out.
    let prev = "mix";
    for (let i = 0; i < 300; i++) {
      const gid = `g${String(i).padStart(3, "0")}`;
      const oid = `out${String(i).padStart(3, "0")}`;
      nodes.push({ id: gid, type: "gain" }, { id: oid, type: "audio-out" });
      edges.push(
        { source: prev, sourceHandle: "chunk", target: gid, targetHandle: "chunk" },
        { source: gid, sourceHandle: "chunk", target: oid, targetHandle: "chunk" }
      );
      outputs.push(oid);
      prev = gid;
    }
    const res = expectSuccess({
      graph: { nodes, edges },
      descriptors,
      outputs,
      session: SESSION,
      revision: 1
    });
    expect(res.plan.audio.sinks).toHaveLength(300);
    expect(new Set(res.plan.audio.sinks.map((s) => s.subgraphHash)).size).toBe(300);
    // Deterministic O(V + E) edge-visit bound (two passes over upstream edges: Tarjan + SCC rollup),
    // independent of CI wall-clock variance.
    const localHashes = new Map<string, string>(
      res.plan.audio.nodes.map((n: AudioNode) => [n.node, `${n.node}:${n.kernel}`])
    );
    const hasher = buildAudioSubgraphHasher(res.plan.audio.nodes, localHashes);
    const totalAudioEdges = res.plan.audio.nodes.reduce((sum: number, n: AudioNode) => sum + n.in.length, 0);
    expect(hasher.stats.edgeVisits).toBe(totalAudioEdges * 2);
    expect(hasher.stats.sccCount).toBe(res.plan.audio.nodes.length - 1);
  });
});
