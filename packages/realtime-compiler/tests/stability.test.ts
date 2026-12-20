import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { compileRealtimeGraph, PLAN_SCHEMA } from "../src/index.js";
import type { CompileInput, CompileSuccess, LiveDescriptor } from "../src/index.js";
import { mixedFixture } from "./fixtures/MixedGraph.js";
import { texture } from "./fixtures/RenderGraph.js";

const validate = new Ajv2020({ strict: true }).compile(PLAN_SCHEMA);

function success(input: CompileInput): CompileSuccess {
  const result = compileRealtimeGraph(input);
  if (result.status !== "ok") {
    throw new Error(JSON.stringify(result.diagnostics));
  }
  expect(validate(result.plan), JSON.stringify(validate.errors)).toBe(true);
  return result;
}

function slotMap(result: CompileSuccess): Record<string, number> {
  return Object.fromEntries(result.plan.params.map((param) => [`${param.node}.${param.field}`, param.slot]));
}

function stateKeyMap(result: CompileSuccess): Record<string, string> {
  return Object.fromEntries(result.stateKeys.map((entry) => [`${entry.kind}:${entry.node}`, entry.key]));
}

/**
 * Full mixed session fixture with shared control, render stateful damper, audio oscillator + delay +
 * sample-player, and both texture and PCM batch boundaries.
 */
function sessionGraph(): CompileInput {
  const base = mixedFixture();
  const descriptors = new Map<string, LiveDescriptor>(base.descriptors);
  descriptors.set("player", {
    kind: "dsp",
    kernel: "sample-player",
    stateVersion: 1,
    inputs: [],
    output: "audio",
    bufferInput: "clip",
    params: [{ property: "gain", default: 0.75 }]
  });
  descriptors.set("tint", {
    kind: "shader",
    module: "color.tint@1",
    output: "image",
    textureInputs: { source: { alpha: "premultiplied", colorSpace: "srgb" } },
    uniforms: [{ property: "strength", default: 0.3 }],
    texture,
    retention: "retained"
  });
  descriptors.set("exposure", {
    kind: "shader",
    module: "color.exposure@1",
    output: "image",
    textureInputs: { source: { alpha: "premultiplied", colorSpace: "srgb" } },
    uniforms: [{ property: "amount", default: 0.5 }],
    texture,
    retention: "retained"
  });
  return {
    ...base,
    descriptors,
    outputs: ["out", "audio-out"],
    graph: {
      nodes: [
        { id: "prompt", type: "batch.Prompt", properties: { text: "ocean" } },
        { id: "img-gen", type: "batch.ImageGen", properties: { steps: 10 } },
        { id: "clip-gen", type: "batch.AudioGen", properties: { length: 2 } },
        { id: "damp", type: "damp", properties: { target: 0.75, tau: 0.2 } },
        { id: "level", type: "level-constant", properties: { value: 0.5 } },
        { id: "invert", type: "invert", properties: { amount: 0.5 } },
        { id: "exposure", type: "exposure", properties: { amount: 0.5 } },
        { id: "out", type: "out" },
        { id: "tone", type: "tone", properties: { frequency: 440, amplitude: 0.25 } },
        { id: "delay", type: "delay", properties: { frames: 128, feedback: 0.2, wet: 0.5 } },
        { id: "player", type: "player", properties: { gain: 0.75 } },
        { id: "mix", type: "mix", properties: { leftGain: 0.5, rightGain: 0.5 } },
        { id: "gain", type: "gain", properties: { gain: 0.5 } },
        { id: "audio-out", type: "audio-out" }
      ],
      edges: [
        { source: "prompt", sourceHandle: "text", target: "img-gen", targetHandle: "prompt" },
        { source: "img-gen", sourceHandle: "image", target: "invert", targetHandle: "source" },
        { source: "level", sourceHandle: "value", target: "invert", targetHandle: "amount" },
        { source: "invert", sourceHandle: "image", target: "exposure", targetHandle: "source" },
        { source: "damp", sourceHandle: "value", target: "exposure", targetHandle: "amount" },
        { source: "exposure", sourceHandle: "image", target: "out", targetHandle: "image" },
        { source: "tone", sourceHandle: "audio", target: "delay", targetHandle: "source" },
        { source: "clip-gen", sourceHandle: "audio", target: "player", targetHandle: "clip" },
        { source: "delay", sourceHandle: "audio", target: "mix", targetHandle: "left" },
        { source: "player", sourceHandle: "audio", target: "mix", targetHandle: "right" },
        { source: "mix", sourceHandle: "audio", target: "gain", targetHandle: "source" },
        { source: "level", sourceHandle: "value", target: "gain", targetHandle: "gain" },
        { source: "gain", sourceHandle: "audio", target: "audio-out", targetHandle: "audio" }
      ]
    },
    batchTextures: [{ node: "img-gen", output: "image", texture }],
    batchPcm: [{
      node: "clip-gen",
      output: "audio",
      sampleRate: 48000,
      channels: "stereo",
      frames: 4800,
      contentHash: "1".repeat(64)
    }]
  };
}

describe("revision-to-revision stability (section 6.2, 11.3)", () => {
  it("preserves param slots, state keys, slot IDs and batch hashes across a 5-revision edit sequence", () => {
    const base = sessionGraph();
    // Rev 1: initial mixed graph
    const rev1 = success(base);
    const slots1 = slotMap(rev1);
    const keys1 = stateKeyMap(rev1);
    expect(keys1["control:damp"]).toMatch(/^[0-9a-f]{64}$/);
    expect(rev1.plan.params.find((param) => param.node === "level")?.sync).toBe("synced");

    // Rev 2: non-structural parameter tweaks across both domains
    const rev2 = success({
      ...base,
      revision: 2,
      allocation: rev1.allocation,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) => {
          if (node.id === "damp") { return { ...node, properties: { target: 0.4, tau: 0.35 } }; }
          if (node.id === "level") { return { ...node, properties: { value: 0.25 } }; }
          if (node.id === "tone") { return { ...node, properties: { frequency: 880, amplitude: 0.4 } }; }
          if (node.id === "delay") { return { ...node, properties: { frames: 128, feedback: 0.6, wet: 0.8 } }; }
          if (node.id === "player") { return { ...node, properties: { gain: 0.2 } }; }
          return node;
        })
      }
    });
    expect(slotMap(rev2)).toEqual(slots1);
    expect(stateKeyMap(rev2)).toEqual(keys1);
    expect(rev2.plan.slots).toEqual(rev1.plan.slots);
    expect(rev2.batchRegions).toEqual(rev1.batchRegions);

    // Rev 3: insert a new render pass (`tint`) and a new audio gain (`aaa-pre`) whose IDs sort before existing nodes
    const rev3Graph = {
      nodes: [
        ...base.graph.nodes,
        { id: "tint", type: "tint", properties: { strength: 0.3 } },
        { id: "aaa-pre", type: "gain", properties: { gain: 0.9 } }
      ],
      edges: [
        ...base.graph.edges.filter((edge) => !(edge.source === "exposure" && edge.target === "out") && !(edge.source === "tone" && edge.target === "delay")),
        { source: "exposure", sourceHandle: "image", target: "tint", targetHandle: "source" },
        { source: "tint", sourceHandle: "image", target: "out", targetHandle: "image" },
        { source: "tone", sourceHandle: "audio", target: "aaa-pre", targetHandle: "source" },
        { source: "aaa-pre", sourceHandle: "audio", target: "delay", targetHandle: "source" }
      ]
    };
    const rev3 = success({ ...base, revision: 3, allocation: rev2.allocation, graph: rev3Graph });
    const slots3 = slotMap(rev3);
    const keys3 = stateKeyMap(rev3);
    for (const [key, slot] of Object.entries(slots1)) {
      expect(slots3[key], `param ${key} shifted on insertion`).toBe(slot);
    }
    for (const [key, value] of Object.entries(keys1)) {
      expect(keys3[key], `stateKey ${key} changed on unrelated insertion`).toBe(value);
    }
    expect(slots3["aaa-pre.gain"]).toBeGreaterThanOrEqual(rev2.allocation.nextSlot);
    expect(slots3["tint.strength"]).toBeGreaterThanOrEqual(rev2.allocation.nextSlot);

    // Negative control: compiling Rev 3 without the session allocation ledger shifts existing slots.
    const withoutLedger = success({ ...base, revision: 3, graph: rev3Graph });
    expect(slotMap(withoutLedger)["delay.feedback"]).not.toBe(slots1["delay.feedback"]);

    // Rev 4: remove `delay` and `tint` — surviving slots & state keys stay fixed, removed slots remain reserved
    const rev4Graph = {
      nodes: rev3Graph.nodes.filter((node) => node.id !== "delay" && node.id !== "tint"),
      edges: [
        ...rev3Graph.edges.filter((edge) => edge.source !== "delay" && edge.target !== "delay" && edge.source !== "tint" && edge.target !== "tint"),
        { source: "aaa-pre", sourceHandle: "audio", target: "mix", targetHandle: "left" },
        { source: "exposure", sourceHandle: "image", target: "out", targetHandle: "image" }
      ]
    };
    const rev4 = success({ ...base, revision: 4, allocation: rev3.allocation, graph: rev4Graph });
    const slots4 = slotMap(rev4);
    const keys4 = stateKeyMap(rev4);
    for (const [key, slot] of Object.entries(slots4)) {
      expect(slot).toBe(slots3[key]);
    }
    for (const [key, value] of Object.entries(keys4)) {
      expect(value).toBe(keys3[key]);
    }
    expect(rev4.allocation).toEqual(rev3.allocation);

    // Rev 5: reintroduce `delay` and `tint` — both reclaim their exact original reserved slots
    const rev5 = success({ ...base, revision: 5, allocation: rev4.allocation, graph: rev3Graph });
    expect(slotMap(rev5)).toEqual(slots3);
    expect(stateKeyMap(rev5)).toEqual(keys3);
    expect(rev5.allocation).toEqual(rev3.allocation);
  });

  it("keeps param slot stable when a shared control moves across synced, immediate and audio domains", () => {
    const base = sessionGraph();
    const rev1 = success(base);
    const levelSlot = slotMap(rev1)["level.value"];

    // Render-only (immediate)
    const rev2 = success({
      ...base,
      revision: 2,
      allocation: rev1.allocation,
      graph: {
        ...base.graph,
        edges: base.graph.edges.filter((edge) => !(edge.source === "level" && edge.target === "gain"))
      }
    });
    expect(rev2.plan.params.find((param) => param.node === "level")).toMatchObject({ slot: levelSlot, sync: "immediate" });

    // Audio-only (audio)
    const rev3 = success({
      ...base,
      revision: 3,
      allocation: rev2.allocation,
      graph: {
        ...base.graph,
        edges: base.graph.edges.filter((edge) => !(edge.source === "level" && edge.target === "invert"))
      }
    });
    expect(rev3.plan.params.find((param) => param.node === "level")).toMatchObject({ slot: levelSlot, sync: "audio" });

    // Back to both domains (synced)
    const rev4 = success({ ...base, revision: 4, allocation: rev3.allocation });
    expect(rev4.plan.params.find((param) => param.node === "level")).toMatchObject({ slot: levelSlot, sync: "synced" });
  });

  it("A8/S9: preserves stateful control state key and parameter slots when damp migrates between render and audio domains", () => {
    const base = sessionGraph();
    // Rev 1: damp feeds render (`exposure.amount`) only.
    const renderDomain = success(base);
    const renderKey = stateKeyMap(renderDomain)["control:damp"];
    expect(renderKey).toMatch(/^[0-9a-f]{64}$/);
    expect(renderDomain.plan.control.stateful.find((op) => op.node === "damp")?.domain).toBe("render");
    const targetSlot = slotMap(renderDomain)["damp.target"];
    const tauSlot = slotMap(renderDomain)["damp.tau"];
    expect(renderDomain.plan.params.find((param) => param.node === "damp" && param.field === "target")).toMatchObject({
      slot: targetSlot,
      sync: "immediate"
    });

    // Rev 2: migrate damp from render (`exposure.amount`) to audio (`player.gain`).
    const audioDomain = success({
      ...base,
      revision: 2,
      allocation: renderDomain.allocation,
      graph: {
        ...base.graph,
        edges: [
          ...base.graph.edges.filter((edge) => !(edge.source === "damp" && edge.target === "exposure")),
          { source: "damp", sourceHandle: "value", target: "player", targetHandle: "gain" }
        ]
      }
    });
    expect(stateKeyMap(audioDomain)["control:damp"]).toBe(renderKey);
    expect(audioDomain.plan.control.stateful.find((op) => op.node === "damp")?.domain).toBe("audio");
    expect(audioDomain.plan.params.find((param) => param.node === "damp" && param.field === "target")).toMatchObject({
      slot: targetSlot,
      sync: "audio"
    });
    expect(audioDomain.plan.params.find((param) => param.node === "damp" && param.field === "tau")).toMatchObject({
      slot: tauSlot,
      sync: "audio"
    });

    // Rev 3: migrate damp back to render only.
    const backToRender = success({ ...base, revision: 3, allocation: audioDomain.allocation });
    expect(stateKeyMap(backToRender)["control:damp"]).toBe(renderKey);
    expect(backToRender.plan.control.stateful.find((op) => op.node === "damp")?.domain).toBe("render");
    expect(slotMap(backToRender)["damp.target"]).toBe(targetSlot);
    expect(slotMap(backToRender)["damp.tau"]).toBe(tauSlot);

    // WP22: connecting damp to both render and audio simultaneously runs damp once in audio,
    // publishes it via SignalHistory (`analysis` kind="control"), reads it via `signal.read`
    // in render, preserves stateKey + param slots, and promotes its feeding params to `synced`.
    const bothDomains = success({
      ...base,
      revision: 4,
      allocation: backToRender.allocation,
      graph: {
        ...base.graph,
        edges: [
          ...base.graph.edges,
          { source: "damp", sourceHandle: "value", target: "player", targetHandle: "gain" }
        ]
      }
    });
    expect(stateKeyMap(bothDomains)["control:damp"]).toBe(renderKey);
    expect(bothDomains.plan.control.stateful.filter((op) => op.node === "damp").map((op) => op.domain)).toEqual(["audio"]);
    expect(bothDomains.plan.analysis).toContainEqual(expect.objectContaining({ node: "damp", kind: "control" }));
    expect(bothDomains.plan.control.ops.some((op) => op.node === "damp" && op.op === "signal.read" && op.domain === "render")).toBe(true);
    expect(bothDomains.plan.params.find((param) => param.node === "damp" && param.field === "target")).toMatchObject({
      slot: targetSlot,
      sync: "synced"
    });
    expect(bothDomains.plan.params.find((param) => param.node === "damp" && param.field === "tau")).toMatchObject({
      slot: tauSlot,
      sync: "synced"
    });
  });

  it("changes only the affected node's state key on structural edits and preserves live plan identity on batch-only edits", () => {
    const base = sessionGraph();
    const first = success(base);
    const keys1 = stateKeyMap(first);

    // Structural edit on delay (`frames: 128 -> 256`): only delay's state key changes; all param slots stay fixed.
    const delayResized = success({
      ...base,
      revision: 2,
      allocation: first.allocation,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "delay" ? { ...node, properties: { frames: 256, feedback: 0.2, wet: 0.5 } } : node
        )
      }
    });
    const keysDelay = stateKeyMap(delayResized);
    expect(keysDelay["audio:delay"]).not.toBe(keys1["audio:delay"]);
    expect(keysDelay["audio:tone"]).toBe(keys1["audio:tone"]);
    expect(keysDelay["audio:player"]).toBe(keys1["audio:player"]);
    expect(slotMap(delayResized)).toEqual(slotMap(first));

    // Batch-only edit (`prompt.text`): live plan, params, slots, stateKeys and subgraphHash stay identical;
    // only the image batch region's inputHash changes.
    const batchEdited = success({
      ...base,
      revision: 3,
      allocation: first.allocation,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "prompt" ? { ...node, properties: { text: "desert" } } : node
        )
      }
    });
    expect(batchEdited.plan.params).toEqual(first.plan.params);
    expect(batchEdited.plan.slots).toEqual(first.plan.slots);
    expect(batchEdited.plan.audio).toEqual(first.plan.audio);
    expect(batchEdited.plan.render).toEqual(first.plan.render);
    expect(batchEdited.stateKeys).toEqual(first.stateKeys);
    expect(batchEdited.batchRegions[0].inputHash).toBe(first.batchRegions[0].inputHash);
    expect(batchEdited.batchRegions[1].inputHash).not.toBe(first.batchRegions[1].inputHash);
  });
});
