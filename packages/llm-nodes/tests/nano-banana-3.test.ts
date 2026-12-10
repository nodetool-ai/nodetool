/**
 * Nano Banana 3 nodes: the provider task and model id each node sends for
 * each provider, and that every output it returns is a declared slot.
 */
import { describe, expect, it, vi } from "vitest";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import {
  NANO_BANANA_3_NODES,
  NanoBanana3DensePerceptionNode,
  NanoBanana3EditNode,
  NanoBanana3LayerDecompositionNode,
  NanoBanana3SegmentNode,
  NanoBanana3SvgLayeringNode,
  NanoBanana3TextToImageNode,
  NanoBanana3UpscaleNode,
  NanoBanana3VideoToImageNode,
  nanoBanana3ModelId
} from "../src/nodes/nano-banana-3.js";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const image = (byte = 1) => ({
  type: "image",
  data: Buffer.from([byte, 2, 3]).toString("base64")
});

function contextReturning(output: unknown) {
  const runProviderPrediction = vi.fn(async () => output);
  const context = { runProviderPrediction } as unknown as ProcessingContext;
  return { context, runProviderPrediction };
}

type Request = {
  provider: string;
  capability: string;
  model: string;
  params: Record<string, unknown>;
};

const request = (mock: ReturnType<typeof vi.fn>): Request =>
  mock.mock.calls[0]?.[0] as Request;

function expectDeclared(node: { constructor: unknown }, outputs: object) {
  const declared = (node.constructor as { metadataOutputTypes: object })
    .metadataOutputTypes;
  expect(Object.keys(outputs).sort()).toEqual(Object.keys(declared).sort());
}

describe("Nano Banana 3 nodes", () => {
  it("exports one node per mode in one namespace", () => {
    expect(NANO_BANANA_3_NODES).toHaveLength(8);
    for (const node of NANO_BANANA_3_NODES) {
      expect(node.nodeType.startsWith("gemini.nano_banana_3.")).toBe(true);
    }
  });

  it("maps each provider to the id it serves the mode under", () => {
    expect(nanoBanana3ModelId("gemini", "segment_image")).toBe(
      "gemini-nano-banana-3"
    );
    expect(nanoBanana3ModelId("gemini_vertex", "upscale_image")).toBe(
      "gemini-nano-banana-3"
    );
    expect(nanoBanana3ModelId("fal_ai", "inpainting")).toBe(
      "google/nano-banana-3/edit"
    );
    expect(nanoBanana3ModelId("fal_ai", "dense_perception")).toBe(
      "google/nano-banana-3/dense-perception"
    );
    expect(() => nanoBanana3ModelId("openai", "text_to_image")).toThrow(
      "Nano Banana 3 runs on"
    );
  });

  it("generates an image with size, background and thinking level", async () => {
    const { context, runProviderPrediction } = contextReturning(PNG);
    const node = new NanoBanana3TextToImageNode();
    node.assign({
      prompt: "a fox",
      provider: "fal_ai",
      resolution: "8K",
      aspect_ratio: "16:9",
      background: "transparent",
      thinking_level: "high",
      seed: 7
    });
    const out = await node.process(context);
    expect(request(runProviderPrediction)).toEqual({
      provider: "fal_ai",
      capability: "text_to_image",
      model: "google/nano-banana-3",
      params: {
        prompt: "a fox",
        background: "transparent",
        aspect_ratio: "16:9",
        resolution: "8K",
        seed: 7,
        thinking_level: "high"
      }
    });
    expect(out.output).toEqual({
      type: "image",
      data: Buffer.from(PNG).toString("base64")
    });
    expectDeclared(node, out);
  });

  it("leaves defaults to the provider", async () => {
    const { context, runProviderPrediction } = contextReturning(PNG);
    const node = new NanoBanana3TextToImageNode();
    node.assign({ prompt: "a fox" });
    await node.process(context);
    const { params, provider, model } = request(runProviderPrediction);
    expect([provider, model]).toEqual(["gemini", "gemini-nano-banana-3"]);
    expect(params.background).toBeUndefined();
    expect(params.thinking_level).toBeUndefined();
    expect(params.seed).toBeUndefined();
  });

  it("edits without a mask and inpaints with one", async () => {
    const plain = contextReturning(PNG);
    const edit = new NanoBanana3EditNode();
    edit.assign({ prompt: "make it red", images: [image(1), image(2)] });
    expectDeclared(edit, await edit.process(plain.context));
    expect(request(plain.runProviderPrediction).capability).toBe("image_to_image");
    expect(request(plain.runProviderPrediction).params.images).toHaveLength(2);

    const masked = contextReturning(PNG);
    const inpaint = new NanoBanana3EditNode();
    inpaint.assign({
      prompt: "make it red",
      images: [image(1)],
      mask: image(9),
      provider: "fal_ai"
    });
    await inpaint.process(masked.context);
    const sent = request(masked.runProviderPrediction);
    expect(sent.capability).toBe("inpainting");
    expect(sent.model).toBe("google/nano-banana-3/edit");
    expect(sent.params.mask).toEqual(new Uint8Array([9, 2, 3]));
  });

  it("refuses an edit with no image", async () => {
    const { context } = contextReturning(PNG);
    const node = new NanoBanana3EditNode();
    node.assign({ prompt: "x" });
    await expect(node.process(context)).rejects.toThrow("Connect an image");
  });

  it("upscales to the chosen tier", async () => {
    const { context, runProviderPrediction } = contextReturning(PNG);
    const node = new NanoBanana3UpscaleNode();
    node.assign({ image: image(), resolution: "8K", provider: "gemini_vertex" });
    expectDeclared(node, await node.process(context));
    expect(request(runProviderPrediction)).toMatchObject({
      provider: "gemini_vertex",
      capability: "upscale_image",
      params: { resolution: "8K" }
    });
  });

  it("returns the SVG text, its preview and the model's description", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><g id="a"/></svg>';
    const { context } = contextReturning({
      data: new TextEncoder().encode(svg),
      mimeType: "image/svg+xml",
      preview: PNG,
      description: "two layers"
    });
    const node = new NanoBanana3SvgLayeringNode();
    node.assign({ prompt: "a logo" });
    const out = await node.process(context);
    expect(out.svg).toEqual({ content: svg });
    expect(out.preview?.type).toBe("image");
    expect(out.description).toBe("two layers");
    expectDeclared(node, out);
  });

  it("sends the video bytes for video to image", async () => {
    const { context, runProviderPrediction } = contextReturning(PNG);
    const node = new NanoBanana3VideoToImageNode();
    node.assign({
      prompt: "the key moment",
      video: { type: "video", data: Buffer.from([5, 6]).toString("base64") }
    });
    expectDeclared(node, await node.process(context));
    expect(request(runProviderPrediction).params.video).toEqual(
      new Uint8Array([5, 6])
    );
  });

  it("sends layer names instead of a count when given", async () => {
    const named = contextReturning([PNG, PNG]);
    const node = new NanoBanana3LayerDecompositionNode();
    node.assign({ image: image(), layers: ["sky", " ", "hill"], num_layers: 5 });
    const out = await node.process(named.context);
    expect(out.layers).toHaveLength(2);
    expectDeclared(node, out);
    expect(request(named.runProviderPrediction).params).toMatchObject({
      layers: ["sky", "hill"],
      num_layers: undefined
    });

    const counted = contextReturning([PNG]);
    const byCount = new NanoBanana3LayerDecompositionNode();
    byCount.assign({ image: image(), num_layers: 5 });
    await byCount.process(counted.context);
    expect(request(counted.runProviderPrediction).params).toMatchObject({
      layers: undefined,
      num_layers: 5
    });
  });

  it("returns a cutout, a mask and a label per object", async () => {
    const { context, runProviderPrediction } = contextReturning([
      { mask: new Uint8Array([1]), mimeType: "image/png", cutout: PNG, label: "mug" },
      { mask: new Uint8Array([2]), mimeType: "image/png" }
    ]);
    const node = new NanoBanana3SegmentNode();
    node.assign({
      image: image(),
      objects: ["mug", "spoon"],
      marked_image: image(4),
      placement: "centered"
    });
    const out = await node.process(context);
    expectDeclared(node, out);
    expect(out.labels).toEqual(["mug", "Object 2"]);
    expect(out.cutouts[0].data).toBe(Buffer.from(PNG).toString("base64"));
    expect(out.masks[1].data).toBe(Buffer.from([2]).toString("base64"));
    expect(request(runProviderPrediction).params).toMatchObject({
      objects: ["mug", "spoon"],
      marked_image: new Uint8Array([4, 2, 3]),
      placement: "centered"
    });
  });

  it("sends the perception task and target", async () => {
    const { context, runProviderPrediction } = contextReturning({
      data: PNG,
      mimeType: "image/png",
      task: "instance_segmentation",
      description: null
    });
    const node = new NanoBanana3DensePerceptionNode();
    node.assign({ image: image(), task: "instance_segmentation", target: "car" });
    const out = await node.process(context);
    expectDeclared(node, out);
    expect(out.description).toBe("");
    expect(request(runProviderPrediction).params).toMatchObject({
      task: "instance_segmentation",
      target: "car"
    });
  });
});
