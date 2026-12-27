import { describe, it, expect } from "vitest";
import { ImageToVideoNode } from "@nodetool-ai/video-nodes";

const assetBytes = new Uint8Array([2, 4, 6, 8]);

function makeContext() {
  const captured: { req?: Record<string, unknown> } = {};
  const context = {
    resolveAssetBytes: async () => ({ bytes: assetBytes }),
    runProviderPrediction: async (req: Record<string, unknown>) => {
      captured.req = req;
      return new Uint8Array([9, 9, 9]);
    }
  };
  return { context, captured };
}

describe("ImageToVideoNode — inline asset prompt mapping", () => {
  it("routes an asset:// mention into the image input and strips it", async () => {
    const node = new ImageToVideoNode();
    node.assign({ prompt: "animate asset://a.png slowly" });

    const { context, captured } = makeContext();
    await node.process(context as never);

    const params = (captured.req as { params: Record<string, unknown> }).params;
    const image = params.image as Uint8Array;
    expect(Array.from(image)).toEqual(Array.from(assetBytes));
    expect(params.prompt).toBe("animate image slowly");
  });

  it("keeps a wired image input but strips the mention", async () => {
    const node = new ImageToVideoNode();
    node.assign({
      prompt: "loop asset://a.png forever",
      seed: 20261031,
      image: {
        type: "image",
        data: Buffer.from([5, 5, 5]).toString("base64"),
        uri: ""
      }
    });

    const { context, captured } = makeContext();
    await node.process(context as never);

    const params = (captured.req as { params: Record<string, unknown> }).params;
    const image = params.image as Uint8Array;
    expect(Array.from(image)).toEqual([5, 5, 5]);
    expect(params.prompt).toBe("loop forever");
    expect(params.seed).toBe(20261031);
  });

  it("routes an asset:// mention when image holds an empty ImageRef placeholder", async () => {
    const node = new ImageToVideoNode();
    node.assign({
      prompt: "animate asset://a.png slowly",
      image: {
        type: "image",
        uri: "",
        asset_id: null,
        data: null,
        metadata: null
      }
    });

    const { context, captured } = makeContext();
    await node.process(context as never);

    const params = (captured.req as { params: Record<string, unknown> }).params;
    const image = params.image as Uint8Array;
    expect(Array.from(image)).toEqual(Array.from(assetBytes));
    expect(params.prompt).toBe("animate image slowly");
  });

  it("routes an asset:// mention when image list contains only empty Uint8Array placeholders", async () => {
    const node = new ImageToVideoNode();
    node.assign({
      prompt: "animate asset://a.png gently",
      image: [{ type: "image", uri: "", asset_id: null, data: new Uint8Array() }]
    });

    const { context, captured } = makeContext();
    await node.process(context as never);

    const params = (captured.req as { params: Record<string, unknown> }).params;
    const image = params.image as Uint8Array;
    expect(Array.from(image)).toEqual(Array.from(assetBytes));
    expect(params.prompt).toBe("animate image gently");
  });
});

describe("ImageToVideoNode — end image", () => {
  it("sends a wired end image as end_image", async () => {
    const node = new ImageToVideoNode();
    node.assign({
      prompt: "transition",
      image: { type: "image", data: Buffer.from([5, 5, 5]).toString("base64"), uri: "" },
      end_image: { type: "image", data: Buffer.from([7, 7, 7]).toString("base64"), uri: "" }
    });
    const { context, captured } = makeContext();
    await node.process(context as never);
    const params = (captured.req as { params: Record<string, unknown> }).params;
    expect(Array.from(params.end_image as Uint8Array)).toEqual([7, 7, 7]);
  });

  it("sends no end image when none is wired", async () => {
    const node = new ImageToVideoNode();
    node.assign({
      prompt: "animate",
      image: { type: "image", data: Buffer.from([5, 5, 5]).toString("base64"), uri: "" }
    });
    const { context, captured } = makeContext();
    await node.process(context as never);
    const params = (captured.req as { params: Record<string, unknown> }).params;
    expect(params.end_image).toBeUndefined();
  });
});
