import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { compileRealtimeGraph, PLAN_SCHEMA } from "../src/index.js";
import type { CompileInput, ControlDescriptor, LiveDescriptor } from "../src/index.js";

const validate = new Ajv2020({ strict: true }).compile(PLAN_SCHEMA);

const SESSION = {
  sampleRate: 48000 as const,
  quantum: 128 as const,
  channels: "stereo" as const,
  width: 640,
  height: 360,
  seed: 7
};

const MINI_KEYBOARD_DESCRIPTOR: ControlDescriptor = {
  kind: "control",
  op: "constant",
  outputs: [
    { output: "frequency", value: { property: "frequency", default: 261.6256 } },
    { output: "gate", value: { property: "gate", default: 0 } },
    { output: "velocity", value: { property: "velocity", default: 0.85 } },
    { output: "note", value: { property: "note", default: 60 } }
  ]
};

const STEP_SEQUENCER_DESCRIPTOR: ControlDescriptor = {
  kind: "control",
  op: "seq.step",
  stateVersion: 1,
  outputs: ["frequency", "gate", "velocity", "step"],
  inputs: [
    { property: "bpm", default: 120 },
    { property: "steps", default: 8 },
    { property: "subdivision", default: 4 },
    { property: "gate_length", default: 0.65 },
    { property: "root_note", default: 48 },
    ...Array.from({ length: 16 }, (_, i) => [
      { property: `step_${i}_gate`, default: 1 },
      { property: `step_${i}_offset`, default: i % 12 },
      { property: `step_${i}_velocity`, default: 0.8 }
    ]).flat()
  ]
};

function baseDescriptors(): Map<string, LiveDescriptor> {
  return new Map<string, LiveDescriptor>([
    ["mini-kbd", MINI_KEYBOARD_DESCRIPTOR],
    ["step-seq", STEP_SEQUENCER_DESCRIPTOR],
    [
      "envelope",
      {
        kind: "control",
        op: "envelope",
        stateVersion: 1,
        output: "output",
        inputs: [
          { property: "gate", default: 0 },
          { property: "attack", default: 0.01 },
          { property: "release", default: 0.1 }
        ]
      }
    ],
    [
      "osc",
      {
        kind: "dsp",
        kernel: "oscillator",
        stateVersion: 1,
        inputs: [],
        output: "chunk",
        params: [
          { property: "frequency", default: 220, smoothing: { kind: "ramp" } },
          { property: "amplitude", default: 0.8, smoothing: { kind: "ramp" } }
        ]
      }
    ],
    [
      "vca",
      {
        kind: "dsp",
        kernel: "gain",
        stateVersion: 1,
        inputs: ["chunk"],
        output: "chunk",
        params: [{ property: "gain", default: 1, smoothing: { kind: "ramp" } }]
      }
    ],
    ["aout", { kind: "audio-output", input: "chunk", sink: "device" }],
    [
      "shader",
      {
        kind: "shader",
        module: "color.invert@1",
        output: "output",
        textureInputs: { source: { colorSpace: "encoded-sdr", alpha: "premultiplied" } },
        uniforms: [{ property: "amount", default: 0 }],
        texture: {
          format: "rgba8unorm",
          colorSpace: "encoded-sdr",
          alpha: "premultiplied",
          size: { kind: "input", input: "source", scale: 1 }
        },
        retention: "retained"
      }
    ],
    ["vout", { kind: "render-output", input: "image", colorSpace: "encoded-sdr" }]
  ]);
}

function expectValid(input: CompileInput) {
  const result = compileRealtimeGraph(input);
  if (result.status !== "ok") {
    throw new Error(JSON.stringify(result.diagnostics));
  }
  expect(validate(result.plan), JSON.stringify(validate.errors)).toBe(true);
  return result;
}

describe("multi-output live control compilation", () => {
  it("lowers multi-output constant nodes across audio and mixed audio+render graphs", () => {
    const descriptors = baseDescriptors();
    const mixed = expectValid({
      graph: {
        nodes: [
          { id: "kbd", type: "mini-kbd", properties: { frequency: 440, gate: 1, velocity: 0.9, note: 69 } },
          { id: "osc", type: "osc" },
          { id: "env", type: "envelope" },
          { id: "vca", type: "vca" },
          { id: "aout", type: "aout" },
          { id: "src", type: "batch-image" },
          { id: "fx", type: "shader" },
          { id: "vout", type: "vout" }
        ],
        edges: [
          { id: "e1", source: "kbd", sourceHandle: "frequency", target: "osc", targetHandle: "frequency" },
          { id: "e2", source: "kbd", sourceHandle: "gate", target: "env", targetHandle: "gate" },
          { id: "e3", source: "osc", sourceHandle: "chunk", target: "vca", targetHandle: "chunk" },
          { id: "e4", source: "env", sourceHandle: "output", target: "vca", targetHandle: "gain" },
          { id: "e5", source: "vca", sourceHandle: "chunk", target: "aout", targetHandle: "chunk" },
          { id: "e6", source: "src", sourceHandle: "image", target: "fx", targetHandle: "source" },
          { id: "e7", source: "kbd", sourceHandle: "note", target: "fx", targetHandle: "amount" },
          { id: "e8", source: "fx", sourceHandle: "output", target: "vout", targetHandle: "image" }
        ]
      },
      descriptors,
      outputs: ["aout", "vout"],
      session: SESSION,
      revision: 1,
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

    const kbdParams = mixed.plan.params.filter((p) => p.node === "kbd");
    expect(kbdParams.map((p) => p.field).sort()).toEqual(["frequency", "gate", "note", "velocity"]);
    for (const p of kbdParams) {
      expect(p.sync).toBe("synced");
      expect(p.audioConstant).toBeTypeOf("number");
      expect(p.renderConstant).toBeTypeOf("number");
    }
  });

  it("lowers seq.step with lane extraction in audio-only, render-only, and mixed graphs", () => {
    const descriptors = baseDescriptors();
    const audio = expectValid({
      graph: {
        nodes: [
          { id: "seq", type: "step-seq", properties: { bpm: 128, steps: 8 } },
          { id: "osc", type: "osc" },
          { id: "env", type: "envelope" },
          { id: "vca", type: "vca" },
          { id: "aout", type: "aout" }
        ],
        edges: [
          { id: "e1", source: "seq", sourceHandle: "frequency", target: "osc", targetHandle: "frequency" },
          { id: "e2", source: "seq", sourceHandle: "gate", target: "env", targetHandle: "gate" },
          { id: "e3", source: "osc", sourceHandle: "chunk", target: "vca", targetHandle: "chunk" },
          { id: "e4", source: "env", sourceHandle: "output", target: "vca", targetHandle: "gain" },
          { id: "e5", source: "vca", sourceHandle: "chunk", target: "aout", targetHandle: "chunk" }
        ]
      },
      descriptors,
      outputs: ["aout"],
      session: SESSION,
      revision: 1
    });

    const seqOp = audio.plan.control.stateful.find((op) => op.node === "seq");
    expect(seqOp).toBeDefined();
    expect(seqOp?.op).toBe("seq.step");
    expect(seqOp?.domain).toBe("audio");
    const laneOps = audio.plan.control.ops.filter((op) => op.op === "lane" && op.in[0] === seqOp?.out);
    expect(laneOps.map((op) => op.values)).toEqual([[0], [1], [2], [3]]);

    // Render-only graph runs seq.step in the render domain.
    const renderOnly = expectValid({
      graph: {
        nodes: [
          { id: "seq", type: "step-seq" },
          { id: "src", type: "batch-image" },
          { id: "fx", type: "shader" },
          { id: "vout", type: "vout" }
        ],
        edges: [
          { id: "e1", source: "src", sourceHandle: "image", target: "fx", targetHandle: "source" },
          { id: "e2", source: "seq", sourceHandle: "step", target: "fx", targetHandle: "amount" },
          { id: "e3", source: "fx", sourceHandle: "output", target: "vout", targetHandle: "image" }
        ]
      },
      descriptors,
      outputs: ["vout"],
      session: SESSION,
      revision: 1,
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
    expect(renderOnly.plan.control.stateful.find((op) => op.node === "seq")?.domain).toBe("render");
    expect(renderOnly.plan.params.filter((p) => p.node === "seq")).toHaveLength(53);
    expect(renderOnly.plan.params.filter((p) => p.node === "seq").every((p) => p.sync === "immediate")).toBe(true);
  });

  it("rejects malformed multi-output control descriptors", () => {
    const duplicateOutputs = baseDescriptors();
    duplicateOutputs.set("bad-const", {
      kind: "control",
      op: "constant",
      outputs: [
        { output: "dup", value: { property: "a", default: 1 } },
        { output: "dup", value: { property: "b", default: 2 } }
      ]
    });
    const res1 = compileRealtimeGraph({
      graph: {
        nodes: [
          { id: "k", type: "bad-const" },
          { id: "osc", type: "osc" },
          { id: "aout", type: "aout" }
        ],
        edges: [
          { id: "e1", source: "k", sourceHandle: "dup", target: "osc", targetHandle: "frequency" },
          { id: "e2", source: "osc", sourceHandle: "chunk", target: "aout", targetHandle: "chunk" }
        ]
      },
      descriptors: duplicateOutputs,
      outputs: ["aout"],
      session: SESSION,
      revision: 1
    });
    expect(res1).toMatchObject({ status: "error", diagnostics: [{ node: "k", reason: "descriptor" }] });

    const badWidth = baseDescriptors();
    badWidth.set("bad-seq", {
      ...STEP_SEQUENCER_DESCRIPTOR,
      outputs: ["frequency", "gate", "velocity"]
    });
    const res2 = compileRealtimeGraph({
      graph: {
        nodes: [
          { id: "s", type: "bad-seq" },
          { id: "osc", type: "osc" },
          { id: "aout", type: "aout" }
        ],
        edges: [
          { id: "e1", source: "s", sourceHandle: "frequency", target: "osc", targetHandle: "frequency" },
          { id: "e2", source: "osc", sourceHandle: "chunk", target: "aout", targetHandle: "chunk" }
        ]
      },
      descriptors: badWidth,
      outputs: ["aout"],
      session: SESSION,
      revision: 1
    });
    expect(res2).toMatchObject({ status: "error", diagnostics: [{ node: "s", reason: "control_width" }] });
  });
});
