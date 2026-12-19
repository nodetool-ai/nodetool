import { describe, expect, it } from "vitest";
import { compileRealtimeGraph, type CompileInput, type LiveDescriptor, type Session } from "@nodetool-ai/realtime-compiler";
import {
  collectLiveDescriptors,
  type LiveControlDescriptor,
  type LiveDspDescriptor,
  type LiveShaderDescriptor
} from "@nodetool-ai/node-sdk";
import type { Edge, NodeDescriptor } from "@nodetool-ai/protocol";
import {
  ALL_BASE_NODES,
  ALL_LIVE_NODES,
  BlockDelayNode,
  CustomShaderNode,
  FrameDelayNode,
  LIVE_SHADER_CATALOG_NODES,
  MiniKeyboardNode,
  StepSequencerNode,
  VideoOutNode
} from "../src/index.js";

const SESSION: Session = {
  sampleRate: 48000,
  quantum: 128,
  channels: "stereo",
  width: 640,
  height: 360,
  seed: 42
};

const ALL_DESCRIPTORS = collectLiveDescriptors([...ALL_BASE_NODES, ...ALL_LIVE_NODES]);

function edge(
  id: string,
  source: string,
  sourceHandle: string,
  target: string,
  targetHandle: string
): Edge {
  return { id, source, sourceHandle, target, targetHandle };
}

function node(id: string, type: string, data: Record<string, unknown> = {}): NodeDescriptor {
  return {
    id,
    type,
    data,
    ui_properties: { position: { x: 0, y: 0 }, selectable: true }
  };
}

function compile(input: Omit<CompileInput, "descriptors" | "session" | "revision">) {
  return compileRealtimeGraph({
    ...input,
    descriptors: ALL_DESCRIPTORS as ReadonlyMap<string, LiveDescriptor>,
    session: SESSION,
    revision: 1
  });
}

describe("WP17 live descriptors compile in fixture graphs", () => {
  it("covers all 15 WP07 DSP kernels, all 27 WP06 control ops, all published shaders, and both live outputs", () => {
    const dspKernels = new Set<string>();
    const controlOps = new Set<string>();
    const shaderModules = new Set<string>();
    const audioSinks = new Set<string>();
    let renderOutputs = 0;

    for (const descriptor of ALL_DESCRIPTORS.values()) {
      if (descriptor.kind === "dsp") {
        dspKernels.add(descriptor.kernel);
      } else if (descriptor.kind === "control") {
        controlOps.add(descriptor.op);
      } else if (descriptor.kind === "shader") {
        shaderModules.add(descriptor.module);
      } else if (descriptor.kind === "audio-output") {
        audioSinks.add(descriptor.sink);
      } else if (descriptor.kind === "render-output") {
        renderOutputs += 1;
      }
    }

    expect([...dspKernels].sort()).toEqual([
      "biquad.allpass",
      "biquad.bandpass",
      "biquad.highpass",
      "biquad.highshelf",
      "biquad.lowpass",
      "biquad.lowshelf",
      "biquad.notch",
      "biquad.peaking",
      "block-delay",
      "delay",
      "gain",
      "level-meter",
      "mix",
      "noise",
      "oscillator",
      "sample-player"
    ]);
    expect([...controlOps].sort()).toEqual([
      "add",
      "constant",
      "counter",
      "damp",
      "divide",
      "envelope",
      "equal",
      "integrator",
      "less",
      "max",
      "min",
      "multiply",
      "oscillator",
      "output.height",
      "output.width",
      "pow",
      "remap",
      "sample_hold",
      "seq.step",
      "subtract",
      "tanh",
      "time.beats",
      "time.dt",
      "time.frame",
      "time.seconds",
      "vec2",
      "vec3",
      "vec4"
    ]);
    expect(shaderModules.size).toBeGreaterThanOrEqual(LIVE_SHADER_CATALOG_NODES.length);
    expect([...audioSinks].sort()).toEqual(["device", "record"]);
    expect(renderOutputs).toBeGreaterThanOrEqual(1);
  });

  it("compiles every shader descriptor (generated catalog and single-pass filter nodes)", () => {
    const shaderEntries = [...ALL_DESCRIPTORS.entries()].filter(
      (entry): entry is [string, LiveShaderDescriptor] => entry[1].kind === "shader"
    );
    expect(shaderEntries.length).toBeGreaterThanOrEqual(LIVE_SHADER_CATALOG_NODES.length + 8);

    for (const [nodeType, descriptor] of shaderEntries) {
      const nodes: NodeDescriptor[] = [
        node("src", "test.BatchImage"),
        node("fx", nodeType),
        node("out", VideoOutNode.nodeType)
      ];
      const edges: Edge[] = [edge("e_out", "fx", descriptor.output, "out", "image")];
      const batchTextures: NonNullable<CompileInput["batchTextures"]> = [];

      let batchIndex = 0;
      for (const [port, contract] of Object.entries(descriptor.textureInputs)) {
        const batchId = batchIndex === 0 ? "src" : `src_${batchIndex}`;
        if (batchIndex > 0) {
          nodes.push(node(batchId, "test.BatchImage"));
        }
        edges.push(edge(`e_in_${batchIndex}`, batchId, "image", "fx", port));
        batchTextures.push({
          node: batchId,
          output: "image",
          texture: {
            format: contract.format ?? "rgba8unorm",
            colorSpace: contract.colorSpace,
            alpha: contract.alpha,
            size: { kind: "session" }
          }
        });
        batchIndex += 1;
      }

      const result = compile({
        graph: { nodes, edges },
        outputs: ["out"],
        batchTextures
      });
      expect(result.status, `${nodeType} failed to compile: ${JSON.stringify(result)}`).toBe("ok");
      if (result.status === "ok") {
        expect(result.plan.render.passes.some((pass) => pass.module === descriptor.module)).toBe(true);
      }
    }
  });

  it("folds Posterize uniform expression on constants and lowers it to control ops when driven", () => {
    const batchTexture = {
      node: "src",
      output: "image",
      texture: {
        format: "rgba8unorm" as const,
        colorSpace: "encoded-sdr" as const,
        alpha: "premultiplied" as const,
        size: { kind: "session" as const }
      }
    };

    // Constant bits=5 -> levels folds to pow(2, clamp(5, 1, 8)) = pow(2, 5)
    const staticResult = compile({
      graph: {
        nodes: [
          node("src", "test.BatchImage"),
          node("post", "lib.image.filter.Posterize", { bits: 5 }),
          node("out", VideoOutNode.nodeType)
        ],
        edges: [
          edge("e1", "src", "image", "post", "image"),
          edge("e2", "post", "output", "out", "image")
        ]
      },
      outputs: ["out"],
      batchTextures: [batchTexture]
    });
    expect(staticResult.status).toBe("ok");
    if (staticResult.status === "ok") {
      expect(staticResult.plan.render.passes[0]?.module).toBe("color.posterize@1");
      expect(staticResult.plan.control.ops.some((op) => op.op === "pow")).toBe(true);
    }

    // Driven by time.seconds -> control op feeds the expression without JS process()
    const drivenResult = compile({
      graph: {
        nodes: [
          node("src", "test.BatchImage"),
          node("t", "nodetool.live.control.TimeSeconds"),
          node("post", "lib.image.filter.Posterize"),
          node("out", VideoOutNode.nodeType)
        ],
        edges: [
          edge("e1", "src", "image", "post", "image"),
          edge("e2", "t", "output", "post", "bits"),
          edge("e3", "post", "output", "out", "image")
        ]
      },
      outputs: ["out"],
      batchTextures: [batchTexture]
    });
    expect(drivenResult.status).toBe("ok");
    if (drivenResult.status === "ok") {
      expect(drivenResult.plan.control.ops.some((op) => op.op === "time.seconds")).toBe(true);
      expect(drivenResult.plan.control.ops.some((op) => op.op === "pow")).toBe(true);
    }
  });

  it("compiles every DSP audio descriptor and both audio output sinks", () => {
    const dspEntries = [...ALL_DESCRIPTORS.entries()].filter(
      (entry): entry is [string, LiveDspDescriptor] => entry[1].kind === "dsp"
    );
    const sha256 = "a".repeat(64);

    for (const [nodeType, descriptor] of dspEntries) {
      const nodes: NodeDescriptor[] = [
        node("dsp", nodeType),
        node("out", "nodetool.audio.realtime.AudioOutput")
      ];
      const edges: Edge[] = [edge("e_out", "dsp", descriptor.output, "out", "chunk")];
      const batchPcm: NonNullable<CompileInput["batchPcm"]> = [];

      descriptor.inputs.forEach((port, index) => {
        const oscId = `osc_${index}`;
        nodes.push(node(oscId, "nodetool.audio.synth.Oscillator"));
        edges.push(edge(`e_in_${index}`, oscId, "chunk", "dsp", port));
      });

      if (descriptor.bufferInput) {
        nodes.push(node("clip", "test.BatchAudio"));
        edges.push(edge("e_buf", "clip", "audio", "dsp", descriptor.bufferInput));
        batchPcm.push({
          node: "clip",
          output: "audio",
          sampleRate: SESSION.sampleRate,
          channels: SESSION.channels,
          frames: 4800,
          contentHash: sha256
        });
      }

      const result = compile({
        graph: { nodes, edges },
        outputs: ["out"],
        batchPcm
      });
      expect(result.status, `${nodeType} failed to compile: ${JSON.stringify(result)}`).toBe("ok");
      if (result.status === "ok") {
        expect(result.plan.audio.nodes.some((n) => n.kernel === descriptor.kernel)).toBe(true);
      }
    }

    // Verify ChunksToAudio compiles as a record audio sink
    const recordResult = compile({
      graph: {
        nodes: [
          node("osc", "nodetool.audio.synth.Oscillator"),
          node("rec", "nodetool.audio.realtime.ChunksToAudio")
        ],
        edges: [edge("e_rec", "osc", "chunk", "rec", "chunk")]
      },
      outputs: ["rec"]
    });
    expect(recordResult.status).toBe("ok");
    if (recordResult.status === "ok") {
      expect(recordResult.plan.audio.sinks[0]?.kind).toBe("record");
    }
  });

  it("compiles every control descriptor (constant, analytic, vector, and stateful)", () => {
    const controlEntries = [...ALL_DESCRIPTORS.entries()].filter(
      (entry): entry is [string, LiveControlDescriptor] => entry[1].kind === "control"
    );
    const batchTexture = {
      node: "src",
      output: "image",
      texture: {
        format: "rgba8unorm" as const,
        colorSpace: "encoded-sdr" as const,
        alpha: "premultiplied" as const,
        size: { kind: "session" as const }
      }
    };

    for (const [nodeType, descriptor] of controlEntries) {
      const outputHandles =
        "outputs" in descriptor
          ? descriptor.op === "constant"
            ? descriptor.outputs.map((entry) => entry.output)
            : [...descriptor.outputs]
          : [descriptor.output];
      // Pick a shader target whose uniform width matches the control op's output width.
      const isVec2 = descriptor.op === "vec2";
      const isVec3 = descriptor.op === "vec3";
      const isVec4 = descriptor.op === "vec4";
      if (isVec4) {
        // Test vec4 feeding a custom inline shader descriptor with a vec4 uniform
        // plus verify its descriptor compiles in a render region.
        const extended = new Map<string, LiveDescriptor>(
          ALL_DESCRIPTORS as ReadonlyMap<string, LiveDescriptor>
        );
        extended.set("test.Vec4Shader", {
          kind: "shader",
          module: "filters.convolve3x3@1",
          output: "output",
          textureInputs: { source: { colorSpace: "encoded-sdr", alpha: "premultiplied" } },
          uniforms: [{ property: "row0", default: [0, 0, 0, 1] }],
          texture: {
            format: "rgba8unorm",
            colorSpace: "encoded-sdr",
            alpha: "premultiplied",
            size: { kind: "input", input: "source", scale: 1 }
          },
          retention: "retained"
        });
        const res = compileRealtimeGraph({
          graph: {
            nodes: [
              node("src", "test.BatchImage"),
              node("ctrl", nodeType),
              node("fx", "test.Vec4Shader"),
              node("out", VideoOutNode.nodeType)
            ],
            edges: [
              edge("e1", "src", "image", "fx", "source"),
              edge("e2", "ctrl", outputHandles[0], "fx", "row0"),
              edge("e3", "fx", "output", "out", "image")
            ]
          },
          descriptors: extended,
          outputs: ["out"],
          session: SESSION,
          revision: 1,
          batchTextures: [batchTexture]
        });
        expect(res.status, `${nodeType} failed: ${JSON.stringify(res)}`).toBe("ok");
        continue;
      }

      const shaderType = isVec2
        ? "nodetool.shader.filters.blur.gaussian"
        : isVec3
          ? "nodetool.shader.keyer.chromaKey"
          : "nodetool.shader.color.invert";
      const targetUniform = isVec2 ? "direction" : isVec3 ? "keyColor" : "amount";
      const inputAlpha = isVec3 ? ("straight" as const) : ("premultiplied" as const);

      for (const outputHandle of outputHandles) {
        const result = compile({
          graph: {
            nodes: [
              node("src", "test.BatchImage"),
              node("ctrl", nodeType),
              node("fx", shaderType),
              node("out", VideoOutNode.nodeType)
            ],
            edges: [
              edge("e1", "src", "image", "fx", "source"),
              edge("e2", "ctrl", outputHandle, "fx", targetUniform),
              edge("e3", "fx", "output", "out", "image")
            ]
          },
          outputs: ["out"],
          batchTextures: [{ ...batchTexture, texture: { ...batchTexture.texture, alpha: inputAlpha } }]
        });
        expect(result.status, `${nodeType}.${outputHandle} (${descriptor.op}) failed: ${JSON.stringify(result)}`).toBe("ok");
        if (result.status === "ok") {
          const allOps = [
            ...result.plan.control.ops.map((o) => o.op),
            ...result.plan.control.stateful.map((o) => o.op)
          ];
          expect(allOps).toContain(descriptor.op);
        }
      }
    }
  });

  it("compiles WP22 live analysis nodes (Level, Spectrum, Onset) and rejects raw audio into shader inputs", () => {
    const batchTexture = {
      node: "src",
      output: "image",
      texture: {
        format: "rgba8unorm" as const,
        colorSpace: "encoded-sdr" as const,
        alpha: "premultiplied" as const,
        size: { kind: "session" as const }
      }
    };

    const analysisCases = [
      { nodeType: "nodetool.audio.live.Level", output: "level", kind: "level" },
      { nodeType: "nodetool.audio.live.Spectrum", output: "energy", kind: "spectrum" },
      { nodeType: "nodetool.audio.live.Onset", output: "onset", kind: "onset" }
    ] as const;

    for (const testCase of analysisCases) {
      const result = compile({
        graph: {
          nodes: [
            node("src", "test.BatchImage"),
            node("osc", "nodetool.audio.synth.Oscillator"),
            node("lp", "nodetool.audio.live.BandPass"),
            node("aout", "nodetool.audio.realtime.AudioOutput"),
            node("ana", testCase.nodeType),
            node("fx", "nodetool.shader.color.invert"),
            node("vout", VideoOutNode.nodeType)
          ],
          edges: [
            edge("e1", "osc", "chunk", "lp", "chunk"),
            edge("e2", "lp", "chunk", "aout", "chunk"),
            edge("e3", "lp", "chunk", "ana", "chunk"),
            edge("e4", "src", "image", "fx", "source"),
            edge("e5", "ana", testCase.output, "fx", "amount"),
            edge("e6", "fx", "output", "vout", "image")
          ]
        },
        outputs: ["vout", "aout"],
        batchTextures: [batchTexture]
      });
      expect(result.status, `${testCase.nodeType} failed: ${JSON.stringify(result)}`).toBe("ok");
      if (result.status === "ok") {
        expect(result.plan.analysis).toHaveLength(1);
        expect(result.plan.analysis?.[0]?.kind).toBe(testCase.kind);
        expect(result.plan.control.ops.some((op) => op.op === "signal.read")).toBe(true);
        expect(result.plan.render.passes.find((p) => p.node === "fx")?.retention).toBe("volatile");
      }
    }

    // Negative control: raw audio wired directly to shader uniform must fail.
    const rawRejected = compile({
      graph: {
        nodes: [
          node("src", "test.BatchImage"),
          node("osc", "nodetool.audio.synth.Oscillator"),
          node("fx", "nodetool.shader.color.invert"),
          node("vout", VideoOutNode.nodeType)
        ],
        edges: [
          edge("e1", "src", "image", "fx", "source"),
          edge("e2", "osc", "chunk", "fx", "amount"),
          edge("e3", "fx", "output", "vout", "image")
        ]
      },
      outputs: ["vout"],
      batchTextures: [batchTexture]
    });
    expect(rawRejected.status).toBe("error");
  });

  it("compiles live feedback loops with FrameDelayNode and BlockDelayNode", () => {
    // Render feedback cycle through FrameDelayNode
    const renderFeedback = compile({
      graph: {
        nodes: [
          node("fb", FrameDelayNode.nodeType),
          node("inv", "nodetool.shader.color.invert"),
          node("out", VideoOutNode.nodeType)
        ],
        edges: [
          edge("e1", "fb", "output", "inv", "source"),
          edge("e2", "inv", "output", "fb", "source"),
          edge("e3", "inv", "output", "out", "image")
        ]
      },
      outputs: ["out"]
    });
    expect(renderFeedback.status, JSON.stringify(renderFeedback)).toBe("ok");
    if (renderFeedback.status === "ok") {
      expect(renderFeedback.plan.render.passes.find((p) => p.node === "fb")).toMatchObject({
        module: "feedback.frameDelay@1",
        retention: "volatile",
        output: { format: "rgba16float" }
      });
      expect(renderFeedback.plan.render.passes.find((p) => p.node === "inv")?.retention).toBe("volatile");
    }

    // Audio feedback cycle through BlockDelayNode
    const audioFeedback = compile({
      graph: {
        nodes: [
          node("osc", "nodetool.audio.synth.Oscillator"),
          { ...node("bd", BlockDelayNode.nodeType), properties: { delay_frames: 256 } },
          node("mix", "nodetool.audio.live.Mix"),
          node("out", "nodetool.audio.realtime.AudioOutput")
        ],
        edges: [
          edge("e1", "osc", "chunk", "mix", "in1"),
          edge("e2", "bd", "chunk", "mix", "in2"),
          edge("e3", "mix", "chunk", "bd", "chunk"),
          edge("e4", "mix", "chunk", "out", "chunk")
        ]
      },
      outputs: ["out"]
    });
    expect(audioFeedback.status, JSON.stringify(audioFeedback)).toBe("ok");
    if (audioFeedback.status === "ok") {
      expect(audioFeedback.plan.audio.nodes.find((n) => n.node === "bd")).toMatchObject({
        kernel: "block-delay",
        delayFrames: 256
      });
    }
  });

  it("rejects an invalid port wiring in a live fixture graph (negative control)", () => {
    const result = compile({
      graph: {
        nodes: [
          node("src", "test.BatchImage"),
          node("fx", "nodetool.shader.color.invert"),
          node("out", VideoOutNode.nodeType)
        ],
        edges: [
          edge("e1", "src", "image", "fx", "nonexistent_port"),
          edge("e2", "fx", "output", "out", "image")
        ]
      },
      outputs: ["out"]
    });
    expect(result.status).toBe("error");
  });

  it("compiles CustomShaderNode with standard time, resolution, bound textures, and uniform params", () => {
    const result = compile({
      graph: {
        nodes: [
          node("src", "test.BatchImage"),
          {
            ...node("custom", CustomShaderNode.nodeType),
            properties: {
              code: "fn fragment(uv: vec2f) -> vec4f {\n  let s = textureSample(image0, linearSampler, uv);\n  return vec4f(s.r, uniforms.param0, uniforms.time * 0.1, 1.0) * uniforms.color;\n}",
              param0: 0.4
            }
          },
          node("out", VideoOutNode.nodeType)
        ],
        edges: [
          edge("e1", "src", "image", "custom", "image0"),
          edge("e2", "custom", "output", "out", "image")
        ]
      },
      outputs: ["out"],
      batchTextures: [
        {
          node: "src",
          output: "image",
          texture: {
            format: "rgba8unorm",
            colorSpace: "encoded-sdr",
            alpha: "premultiplied",
            size: { kind: "session" }
          }
        }
      ]
    });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") { return; }
    expect(result.plan.render.customShaders).toHaveLength(1);
    expect(result.plan.render.customShaders![0].node).toBe("custom");
    expect(result.plan.render.customShaders![0].sourceLineCount).toBe(4);
    expect(result.plan.render.passes[0].node).toBe("custom");
  });

  it("compiles CustomShaderNode feeding a retained catalog filter by propagating volatility downstream (A4)", () => {
    const result = compile({
      graph: {
        nodes: [
          node("custom", CustomShaderNode.nodeType),
          node("inv", "nodetool.shader.color.invert"),
          node("out", VideoOutNode.nodeType)
        ],
        edges: [
          edge("e1", "custom", "output", "inv", "source"),
          edge("e2", "inv", "output", "out", "image")
        ]
      },
      outputs: ["out"]
    });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") { return; }
    expect(result.plan.render.passes.map((p) => [p.node, p.retention])).toEqual([
      ["custom", "volatile"],
      ["inv", "volatile"]
    ]);
    expect(result.plan.render.customShaders![0].source).toContain("* alpha");
  });

  it("compiles MiniKeyboard -> Oscillator + Envelope -> VCA -> AudioOutput with all 4 writable live params", () => {
    const result = compile({
      graph: {
        nodes: [
          {
            ...node("kbd", MiniKeyboardNode.nodeType),
            properties: { frequency: 440, gate: 1, velocity: 0.9, note: 69, octave: 4, latch: true }
          },
          node("osc", "nodetool.audio.synth.Oscillator"),
          node("env", "nodetool.live.control.Envelope"),
          node("mul", "nodetool.live.control.Multiply"),
          node("vca", "nodetool.audio.synth.VCA"),
          node("out", "nodetool.audio.realtime.AudioOutput")
        ],
        edges: [
          edge("e1", "kbd", "frequency", "osc", "frequency"),
          edge("e2", "kbd", "gate", "env", "gate"),
          edge("e3", "env", "output", "mul", "a"),
          edge("e4", "kbd", "velocity", "mul", "b"),
          edge("e5", "osc", "chunk", "vca", "audio"),
          edge("e6", "mul", "output", "vca", "gain"),
          edge("e7", "vca", "chunk", "out", "chunk")
        ]
      },
      outputs: ["out"]
    });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") { return; }

    const kbdParams = result.plan.params.filter((p) => p.node === "kbd");
    expect(kbdParams.map((p) => p.field).sort()).toEqual(["frequency", "gate", "note", "velocity"]);
    for (const p of kbdParams) {
      expect(p.audioConstant).toBeTypeOf("number");
      expect(p.sync).toBe("audio");
      expect(p.audioControl).toBeUndefined();
    }
    expect(kbdParams.find((p) => p.field === "frequency")?.value).toBe(440);
    expect(kbdParams.find((p) => p.field === "gate")?.value).toBe(1);
    expect(kbdParams.find((p) => p.field === "velocity")?.value).toBe(0.9);
    expect(kbdParams.find((p) => p.field === "note")?.value).toBe(69);
    // UI-only properties (`octave`, `latch`) are ignored by the live compiler.
    expect(kbdParams.find((p) => p.field === "octave")).toBeUndefined();
    expect(kbdParams.find((p) => p.field === "latch")).toBeUndefined();
  });

  it("compiles StepSequencer -> Oscillator + Envelope -> VCA -> AudioOutput and mixed audio+render with step driving a shader", () => {
    const baseGraph = {
      nodes: [
        node("seq", StepSequencerNode.nodeType),
        node("osc", "nodetool.audio.synth.Oscillator"),
        node("env", "nodetool.live.control.Envelope"),
        node("mul", "nodetool.live.control.Multiply"),
        node("vca", "nodetool.audio.synth.VCA"),
        node("aout", "nodetool.audio.realtime.AudioOutput")
      ],
      edges: [
        edge("e1", "seq", "frequency", "osc", "frequency"),
        edge("e2", "seq", "gate", "env", "gate"),
        edge("e3", "env", "output", "mul", "a"),
        edge("e4", "seq", "velocity", "mul", "b"),
        edge("e5", "osc", "chunk", "vca", "audio"),
        edge("e6", "mul", "output", "vca", "gain"),
        edge("e7", "vca", "chunk", "aout", "chunk")
      ]
    };

    const audioOnly = compile({ graph: baseGraph, outputs: ["aout"] });
    expect(audioOnly.status).toBe("ok");
    if (audioOnly.status !== "ok") { return; }

    const seqParams = audioOnly.plan.params.filter((p) => p.node === "seq");
    expect(seqParams).toHaveLength(53);
    expect(seqParams.map((p) => p.field)).toContain("bpm");
    expect(seqParams.map((p) => p.field)).toContain("steps");
    expect(seqParams.map((p) => p.field)).toContain("subdivision");
    expect(seqParams.map((p) => p.field)).toContain("gate_length");
    expect(seqParams.map((p) => p.field)).toContain("root_note");
    expect(seqParams.map((p) => p.field)).toContain("step_0_gate");
    expect(seqParams.map((p) => p.field)).toContain("step_15_velocity");
    for (const p of seqParams) {
      expect(p.audioConstant).toBeTypeOf("number");
      expect(p.audioControl).toBeUndefined();
      expect(p.sync).toBe("audio");
    }

    const seqStateful = audioOnly.plan.control.stateful.filter((op) => op.node === "seq");
    expect(seqStateful).toHaveLength(1);
    expect(seqStateful[0].op).toBe("seq.step");
    expect(seqStateful[0].stateVersion).toBe(1);
    expect(seqStateful[0].in).toHaveLength(53);

    const seqKey = audioOnly.stateKeys.find((k) => k.node === "seq");
    expect(seqKey?.kind).toBe("control");

    // Recompile with modified properties preserves parameter slots and state key.
    const recompiled = compileRealtimeGraph({
      graph: {
        ...baseGraph,
        nodes: baseGraph.nodes.map((n) =>
          n.id === "seq" ? { ...n, properties: { bpm: 140, step_1_gate: 0 } } : n
        )
      },
      descriptors: ALL_DESCRIPTORS as ReadonlyMap<string, LiveDescriptor>,
      outputs: ["aout"],
      session: SESSION,
      revision: 2,
      allocation: audioOnly.allocation
    });
    expect(recompiled.status).toBe("ok");
    if (recompiled.status !== "ok") { return; }
    expect(recompiled.stateKeys.find((k) => k.node === "seq")?.key).toBe(seqKey?.key);
    for (const prev of seqParams) {
      const next = recompiled.plan.params.find((p) => p.node === "seq" && p.field === prev.field);
      expect(next?.slot).toBe(prev.slot);
    }

    // Mixed audio + render: StepSequencer.step drives a shader uniform via shared SignalHistory (width 4).
    const mixed = compile({
      graph: {
        nodes: [
          ...baseGraph.nodes,
          node("src", "test.BatchImage"),
          node("fx", "nodetool.shader.color.invert"),
          node("vout", VideoOutNode.nodeType)
        ],
        edges: [
          ...baseGraph.edges,
          edge("e8", "src", "image", "fx", "source"),
          edge("e9", "seq", "step", "fx", "amount"),
          edge("e10", "fx", "output", "vout", "image")
        ]
      },
      outputs: ["aout", "vout"],
      batchTextures: [
        {
          node: "src",
          output: "image",
          texture: {
            format: "rgba8unorm",
            colorSpace: "encoded-sdr",
            alpha: "premultiplied",
            size: { kind: "session" }
          }
        }
      ]
    });
    expect(mixed.status).toBe("ok");
    if (mixed.status !== "ok") { return; }
    // Stateful op executes only once (in audio domain) and bridges width 4 to render via analysis + signal.read + lane.
    expect(mixed.plan.control.stateful.filter((op) => op.node === "seq")).toHaveLength(1);
    expect(mixed.plan.analysis).toEqual([
      expect.objectContaining({ node: "seq", kind: "control", width: 4 })
    ]);
    expect(mixed.plan.control.ops.some((op) => op.domain === "render" && op.op === "signal.read")).toBe(true);
    expect(mixed.plan.control.ops.some((op) => op.domain === "render" && op.op === "lane")).toBe(true);
    // Feeding params are promoted to sync="synced".
    const mixedSeqParams = mixed.plan.params.filter((p) => p.node === "seq");
    expect(mixedSeqParams).toHaveLength(53);
    for (const p of mixedSeqParams) {
      expect(p.sync).toBe("synced");
    }
    // Render pass reading shared sequencer signal is marked volatile.
    expect(mixed.plan.render.passes.find((p) => p.node === "fx")?.retention).toBe("volatile");
  });

  it("rejects unknown output handles on multi-output live instrument nodes", () => {
    const result = compile({
      graph: {
        nodes: [
          node("seq", StepSequencerNode.nodeType),
          node("osc", "nodetool.audio.synth.Oscillator"),
          node("out", "nodetool.audio.realtime.AudioOutput")
        ],
        edges: [
          edge("e1", "seq", "nonexistent_output", "osc", "frequency"),
          edge("e2", "osc", "chunk", "out", "chunk")
        ]
      },
      outputs: ["out"]
    });
    expect(result.status).toBe("error");
  });
});
