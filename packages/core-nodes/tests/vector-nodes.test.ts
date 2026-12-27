/**
 * Regression tests for vector node bugs:
 *  - QueryText/QueryImage wrapped their results in a single `output` key,
 *    so the declared `ids`/`documents`/`metadatas`/`distances` handles never
 *    routed anything downstream.
 *  - GetDocuments passed `ids: []` (dead ternary) with a comment claiming
 *    empty ids return nothing, while the provider treats it as "no filter".
 *  - IndexEmbedding could not extract data from objects keyed by `value`,
 *    the very shape its own prop default declares.
 *  - Collection emitted a ref without its `type` tag.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => {
  const query = vi.fn();
  const get = vi.fn();
  const upsert = vi.fn();
  const count = vi.fn();
  const collection = {
    query,
    get,
    upsert,
    count,
    metadata: { embedding_model: "test-model" }
  };
  // Track how the Ollama embedding function is used, so tests can assert the
  // aggregation node batches (one instance, one generate call) rather than
  // constructing a fresh instance per chunk.
  const ollamaConstruct = vi.fn();
  const ollamaGenerate = vi.fn(async (texts: string[]) =>
    texts.map((_t, i) => [0.1 * (i + 1), 0.2 * (i + 1)])
  );
  return {
    query,
    get,
    upsert,
    count,
    collection,
    getCollection: vi.fn(async () => collection),
    getOrCreateCollection: vi.fn(async () => collection),
    ollamaConstruct,
    ollamaGenerate
  };
});

vi.mock("@nodetool-ai/vectorstore", () => ({
  isManagedCollection: (name: string, metadata?: Record<string, unknown>) =>
    name.startsWith("nodetool_library__") || Boolean(metadata?.managed),
  getDefaultVectorProvider: () => ({
    getCollection: h.getCollection,
    getOrCreateCollection: h.getOrCreateCollection
  }),
  OllamaEmbeddingFunction: class {
    constructor(model: string, opts?: unknown) {
      if (opts !== undefined) {
        h.ollamaConstruct(model, opts);
      } else {
        h.ollamaConstruct(model);
      }
    }
    generate(texts: string[]): Promise<number[][]> {
      return h.ollamaGenerate(texts);
    }
  }
}));

// Import from source (not the package's dist entry) so the vectorstore mock
// above intercepts the import — dist modules are externalized by vitest and
// would load the real provider.
import {
  CollectionNode,
  CountNode,
  GetDocumentsNode,
  HybridSearchNode,
  IndexAggregatedTextNode,
  IndexEmbeddingNode,
  IndexStringNode,
  QueryImageNode,
  QueryTextNode
} from "../src/nodes/vector.js";

beforeEach(() => {
  h.query.mockReset();
  h.get.mockReset();
  h.upsert.mockReset();
  h.ollamaConstruct.mockClear();
  h.ollamaGenerate.mockClear();
});

describe("QueryTextNode", () => {
  it("returns results on the declared top-level handles, not wrapped in `output`", async () => {
    h.query.mockResolvedValue([
      { id: "b", document: "doc-b", metadata: { k: 1 }, distance: 0.2 },
      { id: "a", document: "doc-a", metadata: { k: 2 }, distance: 0.1 }
    ]);
    const node = new QueryTextNode();
    node.assign({ collection: { name: "c" }, text: "hello", n_results: 2 });

    const out = await node.process();
    expect(out).not.toHaveProperty("output");
    expect(out.ids).toEqual(["a", "b"]);
    expect(out.documents).toEqual(["doc-a", "doc-b"]);
    expect(out.metadatas).toEqual([{ k: 2 }, { k: 1 }]);
    expect(out.distances).toEqual([0.1, 0.2]);
  });
});

describe("QueryImageNode", () => {
  it("returns results on the declared top-level handles, not wrapped in `output`", async () => {
    h.query.mockResolvedValue([
      { id: "x", document: "img", metadata: {}, distance: 0.5 }
    ]);
    const node = new QueryImageNode();
    node.assign({
      collection: { name: "c" },
      image: { type: "image", uri: "file:///img.png" }
    });

    const out = await node.process();
    expect(out).not.toHaveProperty("output");
    expect(out.ids).toEqual(["x"]);
    expect(out.distances).toEqual([0.5]);
  });
});

describe("GetDocumentsNode", () => {
  it("treats empty ids as no filter so limit/offset listing works", async () => {
    h.get.mockResolvedValue([
      { id: "1", document: "d1", uri: null, metadata: {} }
    ]);
    const node = new GetDocumentsNode();
    node.assign({ collection: { name: "c" }, ids: [], limit: 10, offset: 0 });

    const out = await node.process();
    expect(h.get).toHaveBeenCalledWith({ ids: undefined, limit: 10, offset: 0 });
    expect(out).toEqual({ output: ["d1"] });
  });

  it("passes explicit ids through", async () => {
    h.get.mockResolvedValue([]);
    const node = new GetDocumentsNode();
    node.assign({ collection: { name: "c" }, ids: ["a", "b"] });

    await node.process();
    expect(h.get).toHaveBeenCalledWith({
      ids: ["a", "b"],
      limit: 100,
      offset: 0
    });
  });
});

describe("IndexEmbeddingNode", () => {
  it("extracts embedding data from objects keyed by `value`", async () => {
    h.upsert.mockResolvedValue(undefined);
    const node = new IndexEmbeddingNode();
    node.assign({
      collection: { name: "c" },
      embedding: { type: "list", value: [0.1, 0.2, 0.3] },
      index_id: "doc-1"
    });

    await node.process();
    expect(h.upsert).toHaveBeenCalledWith([
      { id: "doc-1", embedding: [0.1, 0.2, 0.3], metadata: {} }
    ]);
  });
});

describe("CollectionNode", () => {
  it("returns a typed collection ref", async () => {
    const node = new CollectionNode();
    node.assign({ name: "my-collection" });

    const out = await node.process();
    expect(out).toEqual({
      output: { type: "collection", name: "my-collection" }
    });
  });

  it("refuses a name reserved for library search", async () => {
    const node = new CollectionNode();
    node.assign({ name: "nodetool_library__abc" });
    await expect(node.process()).rejects.toThrow(/reserved/);
  });
});

describe("CountNode", () => {
  it("is titled 'Count Documents' to avoid colliding with the control Count node", () => {
    expect(CountNode.title).toBe("Count Documents");
    expect(CountNode.nodeType).toBe("vector.Count");
  });
});

describe("HybridSearchNode", () => {
  it("describes the reciprocal rank fusion honestly (no false keyword-search claim)", () => {
    const desc = HybridSearchNode.description.toLowerCase();
    expect(desc).toContain("reciprocal rank fusion");
    expect(desc).not.toContain("keyword-based search");
  });
});

describe("IndexAggregatedTextNode", () => {
  it("batches embeddings: one Ollama instance, one generate call for all chunks", async () => {
    h.upsert.mockResolvedValue(undefined);
    const node = new IndexAggregatedTextNode();
    node.assign({
      collection: { name: "c" },
      document: "the full document",
      document_id: "doc-1",
      text_chunks: ["chunk one", { text: "chunk two" }, "chunk three"],
      aggregation: "mean"
    });

    await node.process();

    expect(h.ollamaConstruct).toHaveBeenCalledTimes(1);
    expect(h.ollamaConstruct).toHaveBeenCalledWith("test-model");
    expect(h.ollamaGenerate).toHaveBeenCalledTimes(1);
    expect(h.ollamaGenerate).toHaveBeenCalledWith([
      "chunk one",
      "chunk two",
      "chunk three"
    ]);
    expect(h.upsert).toHaveBeenCalledTimes(1);
    const [records] = h.upsert.mock.calls[0] as [
      Array<{ id: string; embedding: number[] }>
    ];
    expect(records[0].id).toBe("doc-1");
    // mean of [0.1,0.2],[0.2,0.4],[0.3,0.6] = [0.2,0.4]
    expect(records[0].embedding[0]).toBeCloseTo(0.2);
    expect(records[0].embedding[1]).toBeCloseTo(0.4);
  });

  it("forwards context secret/setting resolution to OllamaEmbeddingFunction", async () => {
    h.upsert.mockResolvedValue(undefined);
    const node = new IndexAggregatedTextNode();
    node.assign({
      collection: { name: "c" },
      document: "the full document",
      document_id: "doc-2",
      text_chunks: ["chunk one"],
      aggregation: "mean"
    });
    const getSecret = vi.fn(async () => null);
    const getSetting = vi.fn(async (key: string) =>
      key === "OLLAMA_API_URL" ? "http://ctx-ollama:11434" : null
    );

    await node.process({ getSecret, getSetting } as never);

    expect(h.ollamaConstruct).toHaveBeenCalledTimes(1);
    const [modelArg, optsArg] = h.ollamaConstruct.mock.calls[0] as [
      string,
      { secretResolver: (key: string) => Promise<string | null> }
    ];
    expect(modelArg).toBe("test-model");
    expect(typeof optsArg?.secretResolver).toBe("function");
    expect(await optsArg.secretResolver("OLLAMA_API_URL")).toBe(
      "http://ctx-ollama:11434"
    );
    expect(getSecret).toHaveBeenCalledWith("OLLAMA_API_URL");
    expect(getSetting).toHaveBeenCalledWith("OLLAMA_API_URL");
  });
});

describe("IndexStringNode", () => {
  it("flattens and passes metadata to collection.upsert", async () => {
    h.upsert.mockResolvedValue(undefined);
    const node = new IndexStringNode();
    node.assign({
      collection: { name: "c" },
      document_id: "doc-1",
      text: "hello world",
      metadata: {
        source: "wiki",
        page: 3,
        verified: true,
        ignored: null,
        extra: { tag: "x" }
      }
    });

    const out = await node.process();

    expect(out).toEqual({ output: { type: "collection", name: "c" } });
    expect(h.upsert).toHaveBeenCalledWith([
      {
        id: "doc-1",
        document: "hello world",
        metadata: {
          source: "wiki",
          page: 3,
          verified: true,
          extra: "[object Object]"
        }
      }
    ]);
  });

  it("omits metadata when empty or unset", async () => {
    h.upsert.mockResolvedValue(undefined);
    const node = new IndexStringNode();
    node.assign({
      collection: { name: "c" },
      document_id: "doc-2",
      text: "plain",
      metadata: {}
    });

    await node.process();

    expect(h.upsert).toHaveBeenCalledWith([
      { id: "doc-2", document: "plain" }
    ]);
  });
});

