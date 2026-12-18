import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import {
  compileRealtimeGraph,
  DEFAULT_PENDING_BATCH_TEXTURE,
  PLAN_SCHEMA,
  SLOT_WRITE_NODE_TYPE
} from "../src/index.js";
import type { CompileInput, LiveDescriptor } from "../src/index.js";
import { mixedFixture } from "./fixtures/MixedGraph.js";
import { pcmFixture, PCM_SOURCE_ID } from "./fixtures/PcmGraph.js";
import { fixture, texture } from "./fixtures/RenderGraph.js";

const validate = new Ajv2020({ strict: true }).compile(PLAN_SCHEMA);

function success(input: CompileInput) {
  const result = compileRealtimeGraph(input);
  if (result.status !== "ok") {
    throw new Error(JSON.stringify(result.diagnostics));
  }
  expect(validate(result.plan), JSON.stringify(validate.errors)).toBe(true);
  return result;
}

function rejected(input: CompileInput, reason: string, node?: string) {
  const result = compileRealtimeGraph(input);
  expect(result).toMatchObject({
    status: "error",
    diagnostics: [{ reason, ...(node ? { node } : {}) }]
  });
}

function renderBatchFixture(): CompileInput {
  const base = fixture();
  return {
    ...base,
    graph: {
      nodes: [
        { id: "prompt", type: "nodetool.constant.String", properties: { value: "neon skyline" } },
        { id: "gen", type: "nodetool.image.TextToImage", properties: { steps: 20, seed: 7 } },
        { id: "invert", type: "invert", properties: { amount: 0.5 } },
        { id: "out", type: "out" },
        { id: "unused", type: "nodetool.constant.String", properties: { value: "ignored" } }
      ],
      edges: [
        { id: "e1", source: "prompt", sourceHandle: "output", target: "gen", targetHandle: "prompt" },
        { id: "e2", source: "gen", sourceHandle: "image", target: "invert", targetHandle: "source" },
        { id: "e3", source: "invert", sourceHandle: "image", target: "out", targetHandle: "image" }
      ]
    },
    batchTextures: [{ node: "gen", output: "image", texture }]
  };
}

describe("batch region rewrite (section 5.5) and compiler report (section 6.2)", () => {
  it("rewrites a batch region to end in a SlotWrite node and reports live, stopped, batch and inactive nodes", () => {
    const input = renderBatchFixture();
    const before = JSON.stringify(input.graph);
    const result = success(input);

    expect(result.batchRegions).toHaveLength(1);
    const region = result.batchRegions[0];
    expect(region.slots).toEqual(["@slot:gen:image"]);
    expect(region.graph.nodes.map((node) => node.id)).toEqual(["gen", "prompt", "@slot-write:gen:image"]);
    const slotWrite = region.graph.nodes.find((node) => node.id === "@slot-write:gen:image");
    expect(slotWrite).toEqual({
      id: "@slot-write:gen:image",
      type: SLOT_WRITE_NODE_TYPE,
      properties: {
        slot: "@slot:gen:image",
        kind: "texture",
        sourceNode: "gen",
        sourceOutput: "image",
        format: texture.format,
        colorSpace: texture.colorSpace,
        alpha: texture.alpha,
        size: texture.size
      }
    });
    expect(region.graph.edges).toEqual([
      { id: "e1", source: "prompt", sourceHandle: "output", target: "gen", targetHandle: "prompt" },
      { id: "@slot-write-edge:gen:image", source: "gen", sourceHandle: "image", target: "@slot-write:gen:image", targetHandle: "value" }
    ]);
    expect(region.inputHash).toMatch(/^[0-9a-f]{64}$/);
    expect(region.slotHashes["@slot:gen:image"]).toMatch(/^[0-9a-f]{64}$/);

    expect(result.report).toEqual({
      liveNodes: [
        { node: "invert", domain: "render", kind: "shader" },
        { node: "out", domain: "render", kind: "render-output" }
      ],
      stoppedNodes: [
        {
          node: "gen",
          reason: "no_live_descriptor",
          detail: 'Node type "nodetool.image.TextToImage" has no live descriptor; output(s) image lowered to batch slot(s)',
          outputs: ["image"],
          slots: ["@slot:gen:image"]
        }
      ],
      batchNodes: ["gen", "prompt"],
      inactiveNodes: ["unused"]
    });

    // Permutation invariance and input immutability.
    const shuffled = success({
      ...input,
      graph: {
        nodes: [...input.graph.nodes].reverse(),
        edges: [...input.graph.edges].reverse()
      }
    });
    expect(shuffled).toEqual(result);

    // Mutating the returned batch graph must not mutate input.graph.
    const copiedProps = region.graph.nodes[0].properties as Record<string, unknown>;
    copiedProps.steps = 999;
    expect(JSON.stringify(input.graph)).toBe(before);
  });

  it("tracks dirty batch inputs accurately without false positives from live edits, UI layout, or discovered contracts", () => {
    const base = renderBatchFixture();
    const first = success(base);
    const firstHash = first.batchRegions[0].inputHash;

    // 1. Editing an upstream batch node's property dirties the batch region.
    const promptEdited = success({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "prompt" ? { ...node, properties: { value: "mountain lake" } } : node
        )
      }
    });
    expect(promptEdited.batchRegions[0].inputHash).not.toBe(firstHash);
    expect(promptEdited.batchRegions[0].id).toBe(first.batchRegions[0].id);

    // 2. Editing dynamic_properties on a batch node dirties the batch region.
    const dynamicEdited = success({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "gen" ? { ...node, dynamic_properties: { style: "noir" } } : node
        )
      }
    });
    expect(dynamicEdited.batchRegions[0].inputHash).not.toBe(firstHash);

    // 3. Reordering property keys does NOT dirty the batch region.
    const keyReordered = success({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "gen" ? { ...node, properties: { seed: 7, steps: 20 } } : node
        )
      }
    });
    expect(keyReordered.batchRegions[0].inputHash).toBe(firstHash);

    // 4. Moving a batch node on the canvas (`ui_properties`) does NOT dirty the batch region.
    const movedOnCanvas = success({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "gen" ? { ...node, ui_properties: { position: { x: 420, y: 180 }, selectable: true } } : node
        )
      }
    });
    expect(movedOnCanvas.batchRegions[0].inputHash).toBe(firstHash);

    // 5. Editing a live-only node does NOT dirty the batch region.
    const liveEdited = success({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "invert" ? { ...node, properties: { amount: 0.9 } } : node
        )
      }
    });
    expect(liveEdited.batchRegions[0].inputHash).toBe(firstHash);

    // 6. Updating observed batchTextures after a batch run finishes does NOT dirty the batch region.
    const discoveredContract = success({
      ...base,
      batchTextures: [{
        node: "gen",
        output: "image",
        texture: { format: "rgba16float", colorSpace: "encoded-sdr", alpha: "straight", size: { kind: "fixed", width: 512, height: 512 } }
      }]
    });
    expect(discoveredContract.batchRegions[0].inputHash).toBe(firstHash);
  });

  it("splits independent batch regions in a mixed graph and merges connected ones sharing an ancestor or multi-output node", () => {
    const base = mixedFixture();
    const descriptors = new Map<string, LiveDescriptor>(base.descriptors);
    descriptors.set("player", {
      kind: "dsp",
      kernel: "sample-player",
      stateVersion: 1,
      inputs: [],
      output: "audio",
      bufferInput: "clip",
      params: [{ property: "gain", default: 1 }]
    });

    const hashA = "a".repeat(64);
    const independentInput: CompileInput = {
      ...base,
      descriptors,
      outputs: ["out", "audio-out"],
      graph: {
        nodes: [
          { id: "prompt-img", type: "batch.Prompt", properties: { text: "sunset" } },
          { id: "gen-img", type: "batch.ImageGen", properties: { width: 512 } },
          { id: "prompt-aud", type: "batch.Prompt", properties: { text: "ambient pad" } },
          { id: "gen-aud", type: "batch.MusicGen", properties: { seconds: 4 } },
          { id: "level", type: "level-constant", properties: { value: 0.5 } },
          { id: "invert", type: "invert" },
          { id: "out", type: "out" },
          { id: "player", type: "player" },
          { id: "gain", type: "gain" },
          { id: "audio-out", type: "audio-out" },
          { id: "unused-node", type: "batch.Other" }
        ],
        edges: [
          { source: "prompt-img", sourceHandle: "text", target: "gen-img", targetHandle: "prompt" },
          { source: "gen-img", sourceHandle: "image", target: "invert", targetHandle: "source" },
          { source: "level", sourceHandle: "value", target: "invert", targetHandle: "amount" },
          { source: "invert", sourceHandle: "image", target: "out", targetHandle: "image" },
          { source: "prompt-aud", sourceHandle: "text", target: "gen-aud", targetHandle: "prompt" },
          { source: "gen-aud", sourceHandle: "audio", target: "player", targetHandle: "clip" },
          { source: "player", sourceHandle: "audio", target: "gain", targetHandle: "source" },
          { source: "level", sourceHandle: "value", target: "gain", targetHandle: "gain" },
          { source: "gain", sourceHandle: "audio", target: "audio-out", targetHandle: "audio" }
        ]
      },
      batchTextures: [{ node: "gen-img", output: "image", texture }],
      batchPcm: [{ node: "gen-aud", output: "audio", sampleRate: 48000, channels: "stereo", frames: 4800, contentHash: hashA }]
    };

    const independent = success(independentInput);
    expect(independent.batchRegions).toHaveLength(2);
    expect(independent.batchRegions.map((region) => region.slots)).toEqual([
      ["@slot:gen-aud:audio"],
      ["@slot:gen-img:image"]
    ]);
    expect(independent.report.liveNodes.find((entry) => entry.node === "level")).toEqual({
      node: "level",
      domain: "both",
      kind: "control"
    });
    expect(independent.report.stoppedNodes.map((entry) => entry.node)).toEqual(["gen-aud", "gen-img"]);
    expect(independent.report.inactiveNodes).toEqual(["unused-node"]);

    // Editing prompt-img dirties only the image batch region, not the audio batch region.
    const editedImg = success({
      ...independentInput,
      graph: {
        ...independentInput.graph,
        nodes: independentInput.graph.nodes.map((node) =>
          node.id === "prompt-img" ? { ...node, properties: { text: "sunrise" } } : node
        )
      }
    });
    expect(editedImg.batchRegions[0].inputHash).toBe(independent.batchRegions[0].inputHash);
    expect(editedImg.batchRegions[1].inputHash).not.toBe(independent.batchRegions[1].inputHash);

    // Connecting a shared upstream seed node merges both boundaries into one connected BatchRegion.
    const sharedInput: CompileInput = {
      ...independentInput,
      graph: {
        nodes: [...independentInput.graph.nodes, { id: "shared-seed", type: "batch.Seed", properties: { value: 42 } }],
        edges: [
          ...independentInput.graph.edges,
          { source: "shared-seed", sourceHandle: "seed", target: "gen-img", targetHandle: "seed" },
          { source: "shared-seed", sourceHandle: "seed", target: "gen-aud", targetHandle: "seed" }
        ]
      }
    };
    const merged = success(sharedInput);
    expect(merged.batchRegions).toHaveLength(1);
    expect(merged.batchRegions[0].slots).toEqual(["@slot:gen-aud:audio", "@slot:gen-img:image"]);
    expect(merged.batchRegions[0].graph.nodes.filter((node) => node.id === "shared-seed")).toHaveLength(1);
    expect(merged.batchRegions[0].graph.nodes.filter((node) => node.type === SLOT_WRITE_NODE_TYPE)).toHaveLength(2);

    // Editing only prompt-aud changes audio slotHash and region inputHash, keeping image slotHash unchanged.
    const editedAudInMerged = success({
      ...sharedInput,
      graph: {
        ...sharedInput.graph,
        nodes: sharedInput.graph.nodes.map((node) =>
          node.id === "prompt-aud" ? { ...node, properties: { text: "cello drone" } } : node
        )
      }
    });
    expect(editedAudInMerged.batchRegions[0].inputHash).not.toBe(merged.batchRegions[0].inputHash);
    expect(editedAudInMerged.batchRegions[0].slotHashes["@slot:gen-aud:audio"]).not.toBe(
      merged.batchRegions[0].slotHashes["@slot:gen-aud:audio"]
    );
    expect(editedAudInMerged.batchRegions[0].slotHashes["@slot:gen-img:image"]).toBe(
      merged.batchRegions[0].slotHashes["@slot:gen-img:image"]
    );
  });

  it("groups multiple boundary outputs of a single stopped node into one stoppedNodes entry and one BatchRegion", () => {
    const base = fixture();
    const descriptors = new Map<string, LiveDescriptor>(base.descriptors);
    descriptors.set("composite", {
      kind: "shader",
      module: "test.composite@1",
      output: "image",
      textureInputs: {
        fg: { alpha: "premultiplied", colorSpace: "srgb" },
        mask: { alpha: "premultiplied", colorSpace: "srgb" }
      },
      uniforms: [],
      texture,
      retention: "retained"
    });
    const result = success({
      ...base,
      descriptors,
      graph: {
        nodes: [
          { id: "sketch", type: "nodetool.constant.Sketch" },
          { id: "comp", type: "composite" },
          { id: "out", type: "out" }
        ],
        edges: [
          { source: "sketch", sourceHandle: "image", target: "comp", targetHandle: "fg" },
          { source: "sketch", sourceHandle: "mask", target: "comp", targetHandle: "mask" },
          { source: "comp", sourceHandle: "image", target: "out", targetHandle: "image" }
        ]
      },
      batchTextures: [
        { node: "sketch", output: "image", texture },
        { node: "sketch", output: "mask", texture }
      ]
    });
    expect(result.batchRegions).toHaveLength(1);
    expect(result.batchRegions[0].slots).toEqual(["@slot:sketch:image", "@slot:sketch:mask"]);
    expect(result.report.stoppedNodes).toEqual([
      {
        node: "sketch",
        reason: "no_live_descriptor",
        detail: 'Node type "nodetool.constant.Sketch" has no live descriptor; output(s) image, mask lowered to batch slot(s)',
        outputs: ["image", "mask"],
        slots: ["@slot:sketch:image", "@slot:sketch:mask"]
      }
    ]);
  });

  it("includes a shared constant control node in both liveNodes and the batch region graph", () => {
    const base = renderBatchFixture();
    const input: CompileInput = {
      ...base,
      graph: {
        nodes: [
          ...base.graph.nodes,
          { id: "strength", type: "constant", properties: { value: 0.4 } }
        ],
        edges: [
          ...base.graph.edges,
          { source: "strength", sourceHandle: "value", target: "gen", targetHandle: "strength" },
          { source: "strength", sourceHandle: "value", target: "invert", targetHandle: "amount" }
        ]
      }
    };
    const first = success(input);
    expect(first.report.liveNodes.some((entry) => entry.node === "strength")).toBe(true);
    expect(first.batchRegions[0].graph.nodes.some((node) => node.id === "strength")).toBe(true);

    const edited = success({
      ...input,
      graph: {
        ...input.graph,
        nodes: input.graph.nodes.map((node) =>
          node.id === "strength" ? { ...node, properties: { value: 0.8 } } : node
        )
      }
    });
    expect(edited.batchRegions[0].inputHash).not.toBe(first.batchRegions[0].inputHash);
  });

  it("supports allowPendingBoundaries for unprepared texture and PCM slots while keeping default mode strict", () => {
    const renderInput: CompileInput = { ...renderBatchFixture(), batchTextures: [] };
    rejected(renderInput, "boundary_contract", "gen");

    const pendingRender = success({ ...renderInput, allowPendingBoundaries: true });
    expect(pendingRender.plan.slots).toEqual([{
      id: "@slot:gen:image",
      kind: "texture",
      source: JSON.stringify(["gen", "image"]),
      output: DEFAULT_PENDING_BATCH_TEXTURE
    }]);
    expect(pendingRender.batchRegions).toHaveLength(1);
    expect(pendingRender.batchRegions[0].graph.nodes.find((n) => n.type === SLOT_WRITE_NODE_TYPE)?.properties).toMatchObject({
      slot: "@slot:gen:image",
      kind: "texture",
      ...DEFAULT_PENDING_BATCH_TEXTURE
    });

    const audioInput: CompileInput = { ...pcmFixture(), batchPcm: [] };
    rejected(audioInput, "boundary_contract", PCM_SOURCE_ID);

    const pendingAudio = success({ ...audioInput, allowPendingBoundaries: true });
    expect(pendingAudio.plan.slots).toEqual([{
      id: `@slot:${PCM_SOURCE_ID}:audio`,
      kind: "buffer",
      source: JSON.stringify([PCM_SOURCE_ID, "audio"]),
      channels: "stereo"
    }]);
    expect(pendingAudio.batchRegions).toHaveLength(1);
    expect(pendingAudio.batchRegions[0].graph.nodes.find((n) => n.type === SLOT_WRITE_NODE_TYPE)?.properties).toEqual({
      slot: `@slot:${PCM_SOURCE_ID}:audio`,
      kind: "buffer",
      sourceNode: PCM_SOURCE_ID,
      sourceOutput: "audio",
      channels: "stereo",
      sampleRate: 48000
    });

    // Pending state key is deterministic and distinct from the prepared state key,
    // while batch region inputHash stays identical when prepared metadata arrives.
    const pendingAudioRepeat = success({ ...audioInput, allowPendingBoundaries: true });
    expect(pendingAudioRepeat.stateKeys).toEqual(pendingAudio.stateKeys);
    const preparedAudio = success({ ...pcmFixture(), allowPendingBoundaries: true });
    expect(preparedAudio.stateKeys).not.toEqual(pendingAudio.stateKeys);
    expect(preparedAudio.batchRegions[0].inputHash).toBe(pendingAudio.batchRegions[0].inputHash);
  });

  it("rejects synthetic @slot-write identity collisions and deferred live-to-batch taps", () => {
    const base = renderBatchFixture();
    rejected({
      ...base,
      graph: {
        ...base.graph,
        nodes: [...base.graph.nodes, { id: "@slot-write:gen:image", type: "unused" }]
      }
    }, "identity_collision", "gen");

    // Batch node reading from a stateful live control (live-to-batch tap is WP27).
    rejected({
      ...base,
      graph: {
        nodes: [...base.graph.nodes, { id: "damp", type: "damp" }],
        edges: [
          ...base.graph.edges,
          { source: "damp", sourceHandle: "value", target: "invert", targetHandle: "amount" },
          { source: "damp", sourceHandle: "value", target: "gen", targetHandle: "strength" }
        ]
      }
    }, "unsupported", "damp");
  });

  it("rewrites a large batch chain iteratively without recursion", () => {
    const base = fixture();
    const nodes = [{ id: "b0000", type: "batch.Step" }];
    const edges = [];
    for (let index = 1; index < 5000; index++) {
      const id = `b${String(index).padStart(4, "0")}`;
      nodes.push({ id, type: "batch.Step" });
      edges.push({ source: `b${String(index - 1).padStart(4, "0")}`, sourceHandle: "out", target: id, targetHandle: "in" });
    }
    nodes.push({ id: "invert", type: "invert" }, { id: "out", type: "out" });
    edges.push(
      { source: "b4999", sourceHandle: "out", target: "invert", targetHandle: "source" },
      { source: "invert", sourceHandle: "image", target: "out", targetHandle: "image" }
    );
    const result = success({
      ...base,
      graph: { nodes, edges },
      batchTextures: [{ node: "b4999", output: "out", texture }]
    });
    expect(result.batchRegions).toHaveLength(1);
    expect(result.batchRegions[0].graph.nodes).toHaveLength(5001);
    expect(result.report.batchNodes).toHaveLength(5000);
  }, 15000);
});
