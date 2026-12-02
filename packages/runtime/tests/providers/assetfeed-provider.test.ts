import { describe, it, expect, vi } from "vitest";
import {
  AssetFeedProvider,
  ASSETFEED_MAX_BATCH_SIZE
} from "../../src/providers/assetfeed-provider.js";

const mockOk = (json: unknown) =>
  ({
    ok: true,
    status: 200,
    json: async () => json,
    text: async () => JSON.stringify(json)
  }) as unknown as Response;

const mockErr = (status: number, body = "boom") =>
  ({
    ok: false,
    status,
    json: async () => ({}),
    text: async () => body
  }) as unknown as Response;

const rowsFor = (n: number) => ({
  data: Array.from({ length: n }, (_, index) => ({ embedding: [index], index }))
});

describe("AssetFeedProvider", () => {
  it("reports provider id and required secret", () => {
    const p = new AssetFeedProvider({ ASSETFEED_API_KEY: "k" });
    expect(p.provider).toBe("assetfeed");
    expect(AssetFeedProvider.requiredSecrets()).toEqual(["ASSETFEED_API_KEY"]);
    expect(p.getContainerEnv()).toEqual({ ASSETFEED_API_KEY: "k" });
  });

  it("lists the embedding model with 1024 dimensions", async () => {
    const models = await new AssetFeedProvider({
      ASSETFEED_API_KEY: "k"
    }).getAvailableEmbeddingModels();
    expect(models).toEqual([
      {
        id: "assetfeed/assetfeed-embed-v1",
        name: "AssetFeed Embed v1",
        provider: "assetfeed",
        dimensions: 1024
      }
    ]);
  });

  it("does not support chat", async () => {
    const p = new AssetFeedProvider({ ASSETFEED_API_KEY: "k" });
    await expect(
      p.generateMessage({ messages: [], model: "x" })
    ).rejects.toThrow(/does not support chat/);
  });

  it("posts to /models/embeddings with input_type and orders by index", async () => {
    const fetchFn = vi.fn().mockResolvedValue(
      mockOk({
        data: [
          { embedding: [0.3, 0.4], index: 1 },
          { embedding: [0.1, 0.2], index: 0 }
        ]
      })
    );
    const p = new AssetFeedProvider(
      { ASSETFEED_API_KEY: "k" },
      { fetchFn: fetchFn as unknown as typeof fetch }
    );
    const out = await p.generateEmbedding({
      text: ["a", "b"],
      model: "assetfeed/assetfeed-embed-v1",
      dimensions: 512
    });
    expect(out).toEqual([
      [0.1, 0.2],
      [0.3, 0.4]
    ]);
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe("https://api.assetfeed.com/api/v1/models/embeddings");
    expect(init.headers.Authorization).toBe("Bearer k");
    expect(JSON.parse(init.body)).toEqual({
      model: "assetfeed/assetfeed-embed-v1",
      input: ["a", "b"],
      input_type: "document",
      dimensions: 512
    });
  });

  it("sends input_type query when configured and defaults the model", async () => {
    const fetchFn = vi.fn().mockResolvedValue(mockOk(rowsFor(1)));
    const p = new AssetFeedProvider(
      { ASSETFEED_API_KEY: "k" },
      { fetchFn: fetchFn as unknown as typeof fetch, inputType: "query" }
    );
    await p.generateEmbedding({ text: "hi", model: "" });
    const body = JSON.parse(fetchFn.mock.calls[0]![1].body);
    expect(body.input_type).toBe("query");
    expect(body.model).toBe("assetfeed/assetfeed-embed-v1");
    expect(body.dimensions).toBeUndefined();
  });

  it("splits more than 64 inputs into batches and keeps their order", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(mockOk(rowsFor(ASSETFEED_MAX_BATCH_SIZE)))
      .mockResolvedValueOnce(mockOk(rowsFor(6)));
    const p = new AssetFeedProvider(
      { ASSETFEED_API_KEY: "k" },
      { fetchFn: fetchFn as unknown as typeof fetch }
    );
    const texts = Array.from({ length: 70 }, (_, i) => `t${i}`);
    const out = await p.generateEmbedding({ text: texts, model: "m" });
    expect(out).toHaveLength(70);
    const sizes = fetchFn.mock.calls.map(
      (c) => JSON.parse(c[1].body).input.length
    );
    expect(sizes).toEqual([64, 6]);
  });

  it("throws when the response has fewer vectors than inputs", async () => {
    const fetchFn = vi.fn().mockResolvedValue(mockOk(rowsFor(1)));
    const p = new AssetFeedProvider(
      { ASSETFEED_API_KEY: "k" },
      { fetchFn: fetchFn as unknown as typeof fetch }
    );
    await expect(
      p.generateEmbedding({ text: ["a", "b"], model: "m" })
    ).rejects.toThrow(/1 vectors for 2 inputs/);
  });

  it("rejects empty text and missing key and surfaces HTTP errors", async () => {
    const p = new AssetFeedProvider({ ASSETFEED_API_KEY: "k" });
    await expect(p.generateEmbedding({ text: [], model: "m" })).rejects.toThrow(
      "text must not be empty"
    );
    await expect(
      new AssetFeedProvider({}).generateEmbedding({ text: "hi", model: "m" })
    ).rejects.toThrow(/ASSETFEED_API_KEY is not configured/);
    const failing = new AssetFeedProvider(
      { ASSETFEED_API_KEY: "k" },
      { fetchFn: vi.fn().mockResolvedValue(mockErr(402, "no credits")) as never }
    );
    await expect(
      failing.generateEmbedding({ text: "hi", model: "m" })
    ).rejects.toThrow("AssetFeed embedding error 402: no credits");
  });
});
