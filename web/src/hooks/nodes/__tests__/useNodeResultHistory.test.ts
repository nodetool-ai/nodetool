/**
 * @jest-environment node
 */
jest.mock("../../../trpc/client", () => ({
  trpcClient: {
    assets: {
      list: { query: jest.fn() }
    }
  }
}));

import {
  assetToOutputValue,
  assetsToPreviewValue,
  fetchNodeAssets,
  nodeAssetsQueryKey
} from "../useNodeResultHistory";
import { trpcClient } from "../../../trpc/client";
import { stub } from "../../../test-utils/doubles";
import type { Asset } from "../../../stores/ApiTypes";

const listQuery = trpcClient.assets.list.query as jest.Mock;

const makeAsset = (overrides: Partial<Asset> = {}): Asset =>
  stub<Asset>({
    id: "asset-1",
    name: "test-asset.png",
    content_type: "image/png",
    get_url: "https://example.com/asset.png",
    thumb_url: "https://example.com/thumb.png",
    ...overrides
  });

describe("nodeAssetsQueryKey", () => {
  it("scopes the key to the workflow and the node", () => {
    expect(nodeAssetsQueryKey("wf-1", "node-42")).toEqual([
      "assets",
      { workflow_id: "wf-1", node_id: "node-42" }
    ]);
  });

  it("keeps a duplicated workflow's node apart from the original", () => {
    expect(nodeAssetsQueryKey("wf-1", "node-42")).not.toEqual(
      nodeAssetsQueryKey("wf-2", "node-42")
    );
  });

  it("returns null ids when passed null", () => {
    expect(nodeAssetsQueryKey(null, null)).toEqual([
      "assets",
      { workflow_id: null, node_id: null }
    ]);
  });
});

describe("assetToOutputValue", () => {
  it("returns image type for image content types", () => {
    const result = assetToOutputValue(makeAsset({ content_type: "image/png" }));
    expect(result).toEqual({
      type: "image",
      uri: "https://example.com/asset.png"
    });
  });

  it("returns video type for video content types", () => {
    const result = assetToOutputValue(
      makeAsset({
        content_type: "video/mp4",
        get_url: "https://example.com/video.mp4"
      })
    );
    expect(result).toEqual({
      type: "video",
      uri: "https://example.com/video.mp4"
    });
  });

  it("returns audio type for audio content types", () => {
    const result = assetToOutputValue(
      makeAsset({
        content_type: "audio/wav",
        get_url: "https://example.com/audio.wav"
      })
    );
    expect(result).toEqual({
      type: "audio",
      uri: "https://example.com/audio.wav"
    });
  });

  it("returns model_3d type for model content types", () => {
    const result = assetToOutputValue(
      makeAsset({
        content_type: "model/gltf-binary",
        name: "scene.glb",
        get_url: "https://example.com/scene.glb"
      })
    );
    expect(result).toEqual({
      type: "model_3d",
      uri: "https://example.com/scene.glb",
      name: "scene.glb"
    });
  });

  it("detects .glb files by name when content type is generic", () => {
    const result = assetToOutputValue(
      makeAsset({
        content_type: "application/octet-stream",
        name: "model.glb",
        get_url: "https://example.com/model.glb"
      })
    );
    expect(result).toEqual({
      type: "model_3d",
      uri: "https://example.com/model.glb",
      name: "model.glb"
    });
  });

  it("falls back to asset type for unknown content types", () => {
    const result = assetToOutputValue(
      makeAsset({
        content_type: "application/pdf",
        name: "doc.pdf",
        get_url: "https://example.com/doc.pdf"
      })
    );
    expect(result).toEqual({
      type: "asset",
      uri: "https://example.com/doc.pdf",
      name: "doc.pdf"
    });
  });

  it("falls back to thumb_url when get_url is nullish", () => {
    const result = assetToOutputValue(
      makeAsset({
        content_type: "image/jpeg",
        get_url: null,
        thumb_url: "https://example.com/thumb.jpg"
      })
    );
    expect(result).toEqual({
      type: "image",
      uri: "https://example.com/thumb.jpg"
    });
  });

  it("handles missing content_type gracefully", () => {
    const result = assetToOutputValue(
      makeAsset({
        content_type: undefined,
        name: "unknown-file",
        get_url: "https://example.com/file"
      })
    );
    expect(result).toEqual({
      type: "asset",
      uri: "https://example.com/file",
      name: "unknown-file"
    });
  });
});

describe("assetsToPreviewValue", () => {
  it("returns undefined for empty array", () => {
    expect(assetsToPreviewValue([])).toBeUndefined();
  });

  it("returns a single value (not array) for one asset", () => {
    const result = assetsToPreviewValue([makeAsset()]);
    expect(result).toEqual({
      type: "image",
      uri: "https://example.com/asset.png"
    });
    expect(Array.isArray(result)).toBe(false);
  });

  it("returns an array for multiple assets", () => {
    const assets = [
      makeAsset({
        id: "a1",
        content_type: "image/png",
        get_url: "https://example.com/1.png"
      }),
      makeAsset({
        id: "a2",
        content_type: "audio/mp3",
        get_url: "https://example.com/2.mp3"
      })
    ];
    const result = assetsToPreviewValue(assets);
    expect(Array.isArray(result)).toBe(true);
    expect(result).toHaveLength(2);
  });

  // A node with a video output and a last-frame image output saved both under
  // the same node id, so both Previews hanging off it showed the same asset.
  describe("output handle scoping", () => {
    const videoAsset = makeAsset({
      id: "vid",
      content_type: "video/mp4",
      get_url: "https://example.com/clip.mp4",
      metadata: { output_name: "output" }
    });
    const frameAsset = makeAsset({
      id: "frame",
      content_type: "image/png",
      get_url: "https://example.com/last.png",
      metadata: { output_name: "last_frame" }
    });

    it("returns only the assets saved under the requested handle", () => {
      expect(
        assetsToPreviewValue([videoAsset, frameAsset], "output")
      ).toEqual({ type: "video", uri: "https://example.com/clip.mp4" });
      expect(
        assetsToPreviewValue([videoAsset, frameAsset], "last_frame")
      ).toEqual({ type: "image", uri: "https://example.com/last.png" });
    });

    it("returns undefined when the handle produced nothing", () => {
      expect(
        assetsToPreviewValue([videoAsset, frameAsset], "mask")
      ).toBeUndefined();
    });

    it("ignores the handle for assets saved before it was recorded", () => {
      const legacy = [
        makeAsset({ id: "a1", content_type: "video/mp4" }),
        makeAsset({ id: "a2", content_type: "image/png" })
      ];
      expect(assetsToPreviewValue(legacy, "output")).toHaveLength(2);
    });

    it("returns the whole list when no handle is given", () => {
      expect(assetsToPreviewValue([videoAsset, frameAsset])).toHaveLength(2);
    });
  });
});

describe("fetchNodeAssets pagination", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("follows next cursors while preserving workflow_id and node_id and deduplicating", async () => {
    listQuery
      .mockResolvedValueOnce({
        assets: [makeAsset({ id: "a1" })],
        next: "cursor-2"
      })
      .mockResolvedValueOnce({
        assets: [makeAsset({ id: "a1" }), makeAsset({ id: "a2" })],
        next: "cursor-2"
      });

    const controller = new AbortController();
    const result = await fetchNodeAssets("wf-1", "node-42", controller.signal);

    expect(result.map((a) => a.id)).toEqual(["a1", "a2"]);
    expect(listQuery).toHaveBeenCalledTimes(2);
    expect(listQuery).toHaveBeenNthCalledWith(
      1,
      { node_id: "node-42", workflow_id: "wf-1" },
      { signal: controller.signal }
    );
    expect(listQuery).toHaveBeenNthCalledWith(
      2,
      { node_id: "node-42", workflow_id: "wf-1", cursor: "cursor-2" },
      { signal: controller.signal }
    );
  });

  it("stops fetching when the abort signal is triggered", async () => {
    const controller = new AbortController();
    listQuery.mockImplementationOnce(async () => {
      controller.abort(new Error("cancelled"));
      return { assets: [makeAsset({ id: "a1" })], next: "cursor-2" };
    });

    await expect(
      fetchNodeAssets(null, "node-42", controller.signal)
    ).rejects.toThrow("cancelled");
    expect(listQuery).toHaveBeenCalledTimes(1);
    expect(listQuery).toHaveBeenCalledWith(
      { node_id: "node-42" },
      { signal: controller.signal }
    );
  });
});
