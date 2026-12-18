import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { compileRealtimeGraph, createPendingPcmPlaceholder, DEFAULT_PENDING_BATCH_TEXTURE, DEFAULT_PENDING_PCM_FRAMES, PLAN_SCHEMA, SLOT_WRITE_NODE_TYPE } from "../src/index.js";
import { CompileFailure } from "../src/CompilerSupport.js";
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

  it("A1/S1: preserves values nested deeper than 64 levels in both cloned batch graphs and dirty hashes, and rejects cycles", () => {
    function nest(depth: number, leaf: string): unknown {
      let value: unknown = leaf;
      for (let index = 0; index < depth; index++) {
        value = [value];
      }
      return value;
    }
    function unwrap(value: unknown, depth: number): unknown {
      let current = value;
      for (let index = 0; index < depth; index++) {
        if (!Array.isArray(current)) {
          return current;
        }
        current = current[0];
      }
      return current;
    }

    const base = renderBatchFixture();
    const deepA = success({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "prompt" ? { ...node, properties: { payload: nest(70, "leaf-a") } } : node
        )
      }
    });
    const deepB = success({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "prompt" ? { ...node, properties: { payload: nest(70, "leaf-b") } } : node
        )
      }
    });

    const clonedPrompt = deepA.batchRegions[0].graph.nodes.find((node) => node.id === "prompt");
    expect(unwrap(clonedPrompt?.properties?.payload, 70)).toBe("leaf-a");
    expect(deepB.batchRegions[0].inputHash).not.toBe(deepA.batchRegions[0].inputHash);

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    rejected({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "prompt" ? { ...node, properties: { loop: cyclic } } : node
        )
      }
    }, "batch_property", "prompt");

    // Excessive nesting beyond MAX_JSON_DEPTH (1024) rejects with a structured diagnostic rather than silently truncating.
    rejected({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "prompt" ? { ...node, properties: { payload: nest(1025, "too-deep") } } : node
        )
      }
    }, "limit", "prompt");
  });

  it("A7/S1: preserves own __proto__ JSON keys in both cloned batch graphs and dirty hashes", () => {
    const base = renderBatchFixture();
    const protoFast = JSON.parse('{"__proto__":{"mode":"fast"}}') as Record<string, unknown>;
    const protoSlow = JSON.parse('{"__proto__":{"mode":"slow"}}') as Record<string, unknown>;

    const fast = success({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "prompt" ? { ...node, properties: protoFast } : node
        )
      }
    });
    const slow = success({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "prompt" ? { ...node, properties: protoSlow } : node
        )
      }
    });
    const empty = success({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "prompt" ? { ...node, properties: {} } : node
        )
      }
    });

    const clonedProps = fast.batchRegions[0].graph.nodes.find((node) => node.id === "prompt")?.properties;
    expect(clonedProps && Object.hasOwn(clonedProps, "__proto__")).toBe(true);
    expect(Object.getOwnPropertyDescriptor(clonedProps, "__proto__")?.value).toEqual({ mode: "fast" });
    expect(fast.batchRegions[0].inputHash).not.toBe(empty.batchRegions[0].inputHash);
    expect(fast.batchRegions[0].inputHash).not.toBe(slow.batchRegions[0].inputHash);
  });

  it("A2/S2/AC3: rewrites 400 chained batch boundaries without quadratic ancestor rescans", () => {
    const base = fixture();
    const descriptors = new Map<string, LiveDescriptor>(base.descriptors);
    descriptors.set("blend", {
      kind: "shader",
      module: "test.blend@1",
      output: "image",
      textureInputs: {
        a: { alpha: "premultiplied", colorSpace: "srgb" },
        b: { alpha: "premultiplied", colorSpace: "srgb" }
      },
      uniforms: [],
      texture,
      retention: "retained"
    });

    const count = 400;
    let rootReads = 0;
    const rootProps: Record<string, unknown> = {};
    Object.defineProperty(rootProps, "index", {
      enumerable: true,
      get() {
        rootReads++;
        return 0;
      }
    });
    const nodes = [];
    const edges = [];
    const batchTextures = [];
    for (let index = 0; index < count; index++) {
      const batchId = `b${String(index).padStart(3, "0")}`;
      nodes.push({ id: batchId, type: "batch.Step", properties: index === 0 ? rootProps : { index } });
      batchTextures.push({ node: batchId, output: "image", texture });
      if (index > 0) {
        edges.push({
          source: `b${String(index - 1).padStart(3, "0")}`,
          sourceHandle: "image",
          target: batchId,
          targetHandle: "in"
        });
      }
      if (index > 0) {
        const shaderId = `s${String(index).padStart(3, "0")}`;
        nodes.push({ id: shaderId, type: "blend" });
        edges.push(
          {
            source: index === 1 ? "b000" : `s${String(index - 1).padStart(3, "0")}`,
            sourceHandle: "image",
            target: shaderId,
            targetHandle: "a"
          },
          { source: batchId, sourceHandle: "image", target: shaderId, targetHandle: "b" }
        );
      }
    }
    nodes.push({ id: "out", type: "out" });
    edges.push({ source: `s${String(count - 1).padStart(3, "0")}`, sourceHandle: "image", target: "out", targetHandle: "image" });

    const result = success({ ...base, descriptors, graph: { nodes, edges }, batchTextures });

    expect(result.batchRegions).toHaveLength(1);
    expect(result.batchRegions[0].slots).toHaveLength(count);
    expect(Object.keys(result.batchRegions[0].slotHashes)).toHaveLength(count);
    // Deterministic O(1) visit check: shared root ancestor `b000` is read once for canonical
    // hashing and once for cloning (2 reads total), never N=400 times.
    expect(rootReads).toBeLessThanOrEqual(2);
  }, 15000);

  it("A4: includes PCM session sampleRate and channels in batch slot and region dirty hashes", () => {
    const base: CompileInput = { ...pcmFixture(), batchPcm: [], allowPendingBoundaries: true };
    const at48Stereo = success(base);
    const at44Stereo = success({ ...base, session: { ...base.session, sampleRate: 44100 } });
    const at48Mono = success({ ...base, session: { ...base.session, channels: "mono" } });

    const slot = `@slot:${PCM_SOURCE_ID}:audio`;
    expect(at44Stereo.batchRegions[0].slotHashes[slot]).not.toBe(at48Stereo.batchRegions[0].slotHashes[slot]);
    expect(at44Stereo.batchRegions[0].inputHash).not.toBe(at48Stereo.batchRegions[0].inputHash);
    expect(at48Mono.batchRegions[0].slotHashes[slot]).not.toBe(at48Stereo.batchRegions[0].slotHashes[slot]);
    expect(at48Mono.batchRegions[0].inputHash).not.toBe(at48Stereo.batchRegions[0].inputHash);
  });

  it("A5/S3/SC1: enforces single effective edge keys matching graph.h (explicit id collision, fallback collision, distinct effective keys)", () => {
    const base = renderBatchFixture();
    // 1. Genuine collision: existing edge explicit ID matches synthetic @slot-write-edge ID.
    rejected({
      ...base,
      graph: {
        ...base.graph,
        edges: base.graph.edges.map((edge) =>
          edge.id === "e1" ? { ...edge, id: "@slot-write-edge:gen:image" } : edge
        )
      }
    }, "identity_collision", "gen");

    // 2. Distinct effective keys (SC1): existing edge explicit ID equals the unused fallback string
    // of the synthetic edge, which carries its own explicit `@slot-write-edge:...` ID — must succeed!
    const distinctEffective = success({
      ...base,
      graph: {
        ...base.graph,
        edges: base.graph.edges.map((edge) =>
          edge.id === "e1" ? { ...edge, id: "gen:image->@slot-write:gen:image:value" } : edge
        )
      }
    });
    expect(distinctEffective.batchRegions[0].graph.edges.map((edge) => edge.id)).toEqual([
      "gen:image->@slot-write:gen:image:value",
      "@slot-write-edge:gen:image"
    ]);

    // 3. Genuine fallback collision: an edge without explicit `id` uses `source:handle->target:handle`
    // as its effective key, which collides with another batch edge carrying that exact explicit ID.
    rejected({
      ...base,
      graph: {
        nodes: [...base.graph.nodes, { id: "seed", type: "nodetool.constant.Integer", properties: { value: 1 } }],
        edges: [
          { source: "seed", sourceHandle: "output", target: "prompt", targetHandle: "seed" },
          { id: "seed:output->prompt:seed", source: "prompt", sourceHandle: "output", target: "gen", targetHandle: "prompt" },
          { id: "e2", source: "gen", sourceHandle: "image", target: "invert", targetHandle: "source" },
          { id: "e3", source: "invert", sourceHandle: "image", target: "out", targetHandle: "image" }
        ]
      }
    }, "identity_collision", "prompt");
  });

  it("SC3: preserves Date and toJSON() wire representations and rejects unsupported non-plain objects instead of substituting {}", () => {
    const base = renderBatchFixture();
    const d1 = new Date("2026-01-01T00:00:00.000Z");
    const d2 = new Date("2026-06-15T12:30:00.000Z");
    const custom1 = { toJSON() { return { tag: "v1" }; } };
    const custom2 = { toJSON() { return { tag: "v2" }; } };

    const res1 = success({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "prompt" ? { ...node, properties: { createdAt: d1, custom: custom1 } } : node
        )
      }
    });
    const res2 = success({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "prompt" ? { ...node, properties: { createdAt: d2, custom: custom2 } } : node
        )
      }
    });

    const clonedPrompt = res1.batchRegions[0].graph.nodes.find((node) => node.id === "prompt");
    expect(clonedPrompt?.properties).toEqual({
      createdAt: "2026-01-01T00:00:00.000Z",
      custom: { tag: "v1" }
    });
    expect(res2.batchRegions[0].inputHash).not.toBe(res1.batchRegions[0].inputHash);

    // Unsupported non-plain objects without toJSON (e.g. Map, RegExp) reject cleanly instead of becoming `{}`.
    rejected({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "prompt" ? { ...node, properties: { bad: new Map([["a", 1]]) } } : node
        )
      }
    }, "batch_property", "prompt");

    rejected({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "prompt" ? { ...node, properties: { pattern: /abc/ } } : node
        )
      }
    }, "batch_property", "prompt");
  });

  it("AC2_2/SC2_4: invokes stateful toJSON() once so emitted graph matches inputHash", () => {
    const base = renderBatchFixture();
    let callCount = 0;
    const stateful = {
      toJSON() {
        callCount += 1;
        return { seq: callCount };
      }
    };
    const onceResult = success({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "prompt" ? { ...node, properties: { stateful } } : node
        )
      }
    });
    const fixedOne = success({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "prompt" ? { ...node, properties: { stateful: { seq: 1 } } } : node
        )
      }
    });
    expect(callCount).toBe(1);
    expect(onceResult.batchRegions[0].graph.nodes.find((n) => n.id === "prompt")?.properties).toEqual({
      stateful: { seq: 1 }
    });
    expect(onceResult.batchRegions[0].inputHash).toBe(fixedOne.batchRegions[0].inputHash);
  });

  it("AC2_3/SC2_3: passes containing key/index to toJSON(key) and checks toJSON before Array.isArray", () => {
    const base = renderBatchFixture();
    const seenKeys: unknown[] = [];
    const keyAware = {
      toJSON(key: string) {
        seenKeys.push(key);
        return `key:${key}`;
      }
    };
    const arrayWithToJson = Object.assign([1, 2], {
      toJSON(key: string) {
        seenKeys.push(key);
        return 42;
      }
    });
    const keyResult = success({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "prompt"
            ? { ...node, properties: { x: keyAware, list: [keyAware], arrOverride: arrayWithToJson } }
            : node
        )
      }
    });
    expect(keyResult.batchRegions[0].graph.nodes.find((n) => n.id === "prompt")?.properties).toEqual({
      x: "key:x",
      list: ["key:0"],
      arrOverride: 42
    });
    expect(seenKeys).toEqual(["x", "0", "arrOverride"]);
  });

  it("AC2_4: catches exceptions thrown inside toJSON() as a node-scoped batch_property diagnostic", () => {
    const base = renderBatchFixture();
    const throwing = {
      toJSON() {
        throw new Error("boom in toJSON");
      }
    };
    rejected({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "prompt" ? { ...node, properties: { broken: throwing } } : node
        )
      }
    }, "batch_property", "prompt");
  });

  it("AC2_4 (hardened): handles null-prototype throws and blocks CompileFailure spoofing inside toJSON()", () => {
    const base = renderBatchFixture();
    const nullProtoThrow = {
      toJSON() {
        throw Object.create(null);
      }
    };
    rejected({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "prompt" ? { ...node, properties: { broken: nullProtoThrow } } : node
        )
      }
    }, "batch_property", "prompt");

    const spoofedThrow = {
      toJSON() {
        throw new CompileFailure({ node: "spoofed", reason: "fake_reason", detail: "spoof" });
      }
    };
    rejected({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "prompt" ? { ...node, properties: { broken: spoofedThrow } } : node
        )
      }
    }, "batch_property", "prompt");

    // SC4_4: Error instance with a throwing `message` getter is caught safely.
    const badError = new Error("ignored");
    Object.defineProperty(badError, "message", {
      get() {
        throw new Error("message getter exploded");
      }
    });
    const throwingMessageGetter = {
      toJSON() {
        throw badError;
      }
    };
    rejected({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "prompt" ? { ...node, properties: { broken: throwingMessageGetter } } : node
        )
      }
    }, "batch_property", "prompt");
  });

  it("AC3_1/SC3_3: invokes toJSON once per position (self-returning array succeeds and returned object toJSON is not re-invoked)", () => {
    const base = renderBatchFixture();
    const selfArray = Object.assign([1, 2], {
      toJSON() {
        return this;
      }
    });
    let innerToJsonCalls = 0;
    const returnsObjWithToJson = {
      toJSON() {
        return {
          x: 7,
          toJSON() {
            innerToJsonCalls += 1;
            return 999;
          }
        };
      }
    };
    const res = success({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "prompt"
            ? { ...node, properties: { arr: selfArray, wrapped: returnsObjWithToJson } }
            : node
        )
      }
    });
    expect(innerToJsonCalls).toBe(0);
    expect(res.batchRegions[0].graph.nodes.find((n) => n.id === "prompt")?.properties).toEqual({
      arr: [1, 2],
      wrapped: { x: 7 }
    });
  });

  it("SC3_2: honors node-level toJSON() hook once so emitted snapshot and inputHash agree", () => {
    const base = renderBatchFixture();
    let nodeToJsonCalls = 0;
    const makeInput = (version: number): CompileInput => ({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "prompt"
            ? Object.assign({ ...node }, {
              toJSON() {
                nodeToJsonCalls += 1;
                return { id: node.id, type: node.type, properties: { value: `v${version}` } };
              }
            })
            : node
        )
      }
    });
    const r1 = success(makeInput(1));
    expect(nodeToJsonCalls).toBe(1);
    expect(r1.batchRegions[0].graph.nodes.find((n) => n.id === "prompt")?.properties).toEqual({ value: "v1" });
    const r2 = success(makeInput(2));
    expect(r2.batchRegions[0].inputHash).not.toBe(r1.batchRegions[0].inputHash);
  });

  it("AC4_1/SC4_1: normalizes batch edges once via toJSON() so edge hash and emitted edge snapshot agree", () => {
    const base = renderBatchFixture();
    let edgeToJsonCalls = 0;
    const makeEdgeInput = (edgeType: "data" | "control"): CompileInput => ({
      ...base,
      graph: {
        ...base.graph,
        edges: base.graph.edges.map((edge) =>
          edge.id === "e1"
            ? Object.assign({ ...edge }, {
              toJSON() {
                edgeToJsonCalls += 1;
                return { ...edge, edge_type: edgeType };
              }
            })
            : edge
        )
      }
    });
    const dataRes = success(makeEdgeInput("data"));
    expect(edgeToJsonCalls).toBe(1);
    const controlRes = success(makeEdgeInput("control"));
    expect(controlRes.batchRegions[0].graph.edges.find((e) => e.id === "e1")?.edge_type).toBe("control");
    expect(controlRes.batchRegions[0].inputHash).not.toBe(dataRes.batchRegions[0].inputHash);
  });

  it("AC4_2/SC4_2: rejects top-level node/edge toJSON() that alters structural identity or connectivity", () => {
    const base = renderBatchFixture();
    rejected({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "prompt"
            ? Object.assign({ ...node }, { toJSON: () => ({ id: "hijacked", type: node.type }) })
            : node
        )
      }
    }, "batch_property", "prompt");

    rejected({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "prompt"
            ? Object.assign({ ...node }, { toJSON: () => ({ id: node.id, type: "hijacked.Type" }) })
            : node
        )
      }
    }, "batch_property", "prompt");

    rejected({
      ...base,
      graph: {
        ...base.graph,
        edges: base.graph.edges.map((edge) =>
          edge.id === "e1"
            ? Object.assign({ ...edge }, { toJSON: () => ({ ...edge, id: "@slot-write-edge:gen:image" }) })
            : edge
        )
      }
    }, "batch_property", "gen");

    rejected({
      ...base,
      graph: {
        ...base.graph,
        edges: base.graph.edges.map((edge) =>
          edge.id === "e1"
            ? Object.assign({ ...edge }, { toJSON: () => ({ ...edge, source: "dangling" }) })
            : edge
        )
      }
    }, "batch_property", "gen");
  });

  it("SC4: reserves JSON value budget before allocating or reading elements of an oversized shallow array", () => {
    const base = renderBatchFixture();
    const oversized = new Array<number>(500001);
    let accessedTail = false;
    Object.defineProperty(oversized, 500000, {
      enumerable: true,
      get() {
        accessedTail = true;
        return 0;
      }
    });
    rejected({
      ...base,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) =>
          node.id === "prompt" ? { ...node, properties: { payload: oversized } } : node
        )
      }
    }, "limit", "prompt");
    expect(accessedTail).toBe(false);
  });

  it("A6: deep-clones nested node and edge metadata so mutations never leak into input.graph", () => {
    const base = renderBatchFixture();
    const input: CompileInput = {
      ...base,
      graph: {
        nodes: base.graph.nodes.map((node) =>
          node.id === "gen"
            ? {
              ...node,
              dynamic_inputs: { extra: { type: { type: "str", type_args: ["a"] }, default: { nested: 1 } } },
              dynamic_outputs: { extraOut: { type: "image", type_args: ["b"] } },
              output_correlation: { image: { kind: "single", source: "prompt", extra: { tag: "x" } } },
              ui_properties: { position: { x: 10, y: 20 } },
              propertyMeta: { steps: { description: "count", min: 1, max: 50 } }
            }
            : node
        ),
        edges: base.graph.edges.map((edge) =>
          edge.id === "e1"
            ? { ...edge, ui_properties: { color: "blue" }, meta: { nested: [1, 2, 3] } }
            : edge
        )
      }
    };
    const before = JSON.stringify(input.graph);
    const result = success(input);

    const clonedGen = result.batchRegions[0].graph.nodes.find((node) => node.id === "gen");
    const clonedEdge = result.batchRegions[0].graph.edges.find((edge) => edge.id === "e1");
    (clonedGen?.dynamic_inputs?.extra.type as Record<string, unknown>).type = "mutated";
    (clonedGen?.dynamic_outputs?.extraOut as Record<string, unknown>).type = "mutated";
    if (clonedGen?.output_correlation?.image) {
      (clonedGen.output_correlation.image.extra as Record<string, unknown>).tag = "mutated";
    }
    if (clonedGen?.ui_properties) {
      (clonedGen.ui_properties.position as Record<string, unknown>).x = 999;
    }
    if (clonedGen?.propertyMeta?.steps) {
      clonedGen.propertyMeta.steps.description = "mutated";
    }
    if (clonedEdge?.ui_properties) {
      clonedEdge.ui_properties.color = "red";
    }
    ((clonedEdge as Record<string, unknown>).meta as { nested: number[] }).nested.push(4);

    expect(JSON.stringify(input.graph)).toBe(before);
  });

  it("S4: normalizes effective batch edge kind identically to the C++ finite kernel (edge_type, legacy type fallback, implicit data)", () => {
    const base = renderBatchFixture();
    const implicitData = success(base);
    const explicitData = success({
      ...base,
      graph: {
        ...base.graph,
        edges: base.graph.edges.map((edge) =>
          edge.id === "e1" ? { ...edge, edge_type: "data" as const } : edge
        )
      }
    });
    const legacyControl = success({
      ...base,
      graph: {
        ...base.graph,
        edges: base.graph.edges.map((edge) =>
          edge.id === "e1" ? { ...edge, type: "control" } : edge
        )
      }
    });
    const explicitControl = success({
      ...base,
      graph: {
        ...base.graph,
        edges: base.graph.edges.map((edge) =>
          edge.id === "e1" ? { ...edge, edge_type: "control" as const } : edge
        )
      }
    });
    const explicitDataOverLegacyControl = success({
      ...base,
      graph: {
        ...base.graph,
        edges: base.graph.edges.map((edge) =>
          edge.id === "e1" ? { ...edge, edge_type: "data" as const, type: "control" } : edge
        )
      }
    });

    expect(explicitData.batchRegions[0].inputHash).toBe(implicitData.batchRegions[0].inputHash);
    expect(legacyControl.batchRegions[0].inputHash).toBe(explicitControl.batchRegions[0].inputHash);
    expect(legacyControl.batchRegions[0].inputHash).not.toBe(implicitData.batchRegions[0].inputHash);
    expect(explicitDataOverLegacyControl.batchRegions[0].inputHash).toBe(implicitData.batchRegions[0].inputHash);
  });

  it("S5: derives compatible provisional texture format for rgba16float consumers in pending mode and revalidates on publication", () => {
    const base = renderBatchFixture();
    const descriptors = new Map<string, LiveDescriptor>(base.descriptors);
    descriptors.set("hdr-invert", {
      kind: "shader",
      module: "color.invert@1",
      output: "image",
      textureInputs: { source: { alpha: "premultiplied", colorSpace: "linear", format: "rgba16float" } },
      uniforms: [{ property: "amount", default: 0.5 }],
      texture: { format: "rgba16float", colorSpace: "linear", alpha: "premultiplied", size: { kind: "session" } },
      retention: "retained"
    });
    const hdrInput: CompileInput = {
      ...base,
      descriptors,
      graph: {
        ...base.graph,
        nodes: base.graph.nodes.map((node) => node.id === "invert" ? { ...node, type: "hdr-invert" } : node)
      },
      batchTextures: [],
      allowPendingBoundaries: true
    };

    const pending = success(hdrInput);
    expect(pending.plan.slots[0]).toMatchObject({
      id: "@slot:gen:image",
      kind: "texture",
      output: { format: "rgba16float" }
    });
    expect(pending.boundaries[0]).toMatchObject({ slot: "@slot:gen:image", pending: true });

    // Revalidates once batchTextures publishes a mismatched format even with allowPendingBoundaries: true.
    rejected({
      ...hdrInput,
      batchTextures: [{ node: "gen", output: "image", texture }]
    }, "format", "invert");

    // Multi-consumer order independence: unconstrained consumer + rgba16float consumer both receive rgba16float.
    descriptors.set("composite", {
      kind: "shader",
      module: "test.composite@1",
      output: "image",
      textureInputs: {
        a: { alpha: "premultiplied", colorSpace: "linear" },
        b: { alpha: "premultiplied", colorSpace: "linear" }
      },
      uniforms: [],
      texture: { format: "rgba16float", colorSpace: "linear", alpha: "premultiplied", size: { kind: "session" } },
      retention: "retained"
    });
    const sharedPendingInput: CompileInput = {
      ...base,
      descriptors,
      graph: {
        nodes: [
          { id: "gen", type: "nodetool.image.TextToImage" },
          { id: "aaa-any", type: "invert" },
          { id: "zzz-hdr", type: "hdr-invert" },
          { id: "comp", type: "composite" },
          { id: "out", type: "out" }
        ],
        edges: [
          { source: "gen", sourceHandle: "image", target: "aaa-any", targetHandle: "source" },
          { source: "gen", sourceHandle: "image", target: "zzz-hdr", targetHandle: "source" },
          { source: "aaa-any", sourceHandle: "image", target: "comp", targetHandle: "a" },
          { source: "zzz-hdr", sourceHandle: "image", target: "comp", targetHandle: "b" },
          { source: "comp", sourceHandle: "image", target: "out", targetHandle: "image" }
        ]
      },
      batchTextures: [],
      allowPendingBoundaries: true
    };
    const sharedPending = success(sharedPendingInput);
    expect(sharedPending.plan.slots[0]).toMatchObject({ output: { format: "rgba16float" } });

    // Conflicting required consumer formats (`rgba8unorm` vs `rgba16float`) still reject.
    descriptors.set("sdr-only", {
      kind: "shader",
      module: "color.invert@1",
      output: "image",
      textureInputs: { source: { alpha: "premultiplied", colorSpace: "srgb", format: "rgba8unorm" } },
      uniforms: [{ property: "amount", default: 0.5 }],
      texture,
      retention: "retained"
    });
    rejected({
      ...sharedPendingInput,
      graph: {
        ...sharedPendingInput.graph,
        nodes: sharedPendingInput.graph.nodes.map((node) =>
          node.id === "aaa-any" ? { ...node, type: "sdr-only" } : node
        )
      }
    }, "format", "zzz-hdr");
  });

  it("S6: marks pending PCM boundaries explicitly on BatchBoundary and builds a non-empty silent placeholder", () => {
    const pendingAudio = success({ ...pcmFixture(), batchPcm: [], allowPendingBoundaries: true });
    expect(pendingAudio.boundaries).toEqual([{
      node: PCM_SOURCE_ID,
      output: "audio",
      slot: `@slot:${PCM_SOURCE_ID}:audio`,
      reason: "no_live_descriptor",
      pending: true
    }]);

    const stereoPlaceholder = createPendingPcmPlaceholder(pendingAudio.boundaries[0].slot, pendingAudio.plan.session);
    expect(stereoPlaceholder.id).toBe(`@slot:${PCM_SOURCE_ID}:audio`);
    expect(stereoPlaceholder.sampleRate).toBe(48000);
    expect(stereoPlaceholder.channels).toBe("stereo");
    expect(stereoPlaceholder.frames).toBe(DEFAULT_PENDING_PCM_FRAMES);
    expect(Array.from(stereoPlaceholder.samples)).toEqual([0, 0]);

    const monoPlaceholder = createPendingPcmPlaceholder("@slot:clip:audio", { sampleRate: 44100, channels: "mono" });
    expect(monoPlaceholder.sampleRate).toBe(44100);
    expect(monoPlaceholder.channels).toBe("mono");
    expect(Array.from(monoPlaceholder.samples)).toEqual([0]);
  });
});
