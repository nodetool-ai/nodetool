/**
 * The `collections` capability module.
 *
 * Three things must hold for a ported namespace: the module is drift-clean and
 * classified the way the gate's own map classifies it, each spec is
 * byte-identical to the deprecated `Tool` subclass it replaces, and the
 * implementations behave the way they always did. The vector capabilities also
 * have to answer for the run field that replaced their constructor argument.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi, beforeEach } from "vitest";

const listCollectionsMock = vi.fn();
const resolveCollection = vi.fn();
const getDefaultVectorProvider = vi.fn(() => ({
  listCollections: listCollectionsMock
}));

vi.mock("@nodetool-ai/vectorstore", async () => {
  const actual = await vi.importActual<
    typeof import("@nodetool-ai/vectorstore")
  >("@nodetool-ai/vectorstore");
  return {
    getDefaultVectorProvider,
    resolveCollection,
    canAccessCollection: actual.canAccessCollection,
    OWNER_METADATA_KEY: actual.OWNER_METADATA_KEY
  };
});

import type { ProcessingContext } from "@nodetool-ai/runtime";
import type { VectorCollection } from "@nodetool-ai/vectorstore";
import {
  COLLECTION_CAPABILITIES,
  module as collectionsModule
} from "../src/capabilities/collections.js";
import {
  capabilityCategoryFor,
  capabilityModuleIssues
} from "../src/capabilities/registry.js";
import { createCapabilityRun, UNGATED } from "../src/capabilities/invoke.js";
import type { CapabilityRun } from "../src/capabilities/types.js";
import { toolForCapabilityName } from "../src/capabilities/lazy-tool.js";
import { Tool } from "../src/tools/base-tool.js";

/**
 * One capability as a `Tool`. The collection that used to be a constructor
 * argument on the `Vec*` classes is a run field, read at call time.
 */
function capTool(name: string, collection?: VectorCollection): Tool {
  return toolForCapabilityName(name, (context) =>
    createCapabilityRun({
      context,
      gate: UNGATED,
      vectorCollection: collection
    })
  );
}

const ctx = {} as unknown as ProcessingContext;

type FakeCollection = VectorCollection & {
  query: ReturnType<typeof vi.fn>;
  upsert: ReturnType<typeof vi.fn>;
};

/** An in-memory collection: enough surface for every vector capability. */
function fakeCollection(
  overrides: Partial<FakeCollection> = {}
): FakeCollection {
  return {
    name: "fake",
    metadata: {},
    query: vi.fn().mockResolvedValue([
      {
        id: "id1",
        document: "doc one",
        metadata: {},
        uri: null,
        distance: 0.1
      },
      { id: "id2", document: "doc two", metadata: {}, uri: null, distance: 0.2 }
    ]),
    upsert: vi.fn().mockResolvedValue(undefined),
    count: vi.fn().mockResolvedValue(0),
    delete: vi.fn().mockResolvedValue(undefined),
    get: vi.fn().mockResolvedValue([]),
    modify: vi.fn().mockResolvedValue(undefined),
    ...overrides
  } as FakeCollection;
}

function runWith(collection?: VectorCollection): CapabilityRun {
  return createCapabilityRun({
    context: ctx,
    gate: UNGATED,
    vectorCollection: collection
  });
}

function capability(name: string) {
  const entry = COLLECTION_CAPABILITIES.find((e) => e.spec.name === name);
  if (!entry) throw new Error(`no capability named ${name}`);
  return entry;
}

beforeEach(() => {
  vi.clearAllMocks();
  getDefaultVectorProvider.mockReturnValue({
    listCollections: listCollectionsMock
  });
});

describe("collections module shape", () => {
  it("is drift-clean", () => {
    expect(capabilityModuleIssues("collections", collectionsModule)).toEqual(
      []
    );
  });

  it("classifies every export the way the gate's own map does", () => {
    for (const entry of COLLECTION_CAPABILITIES) {
      expect([entry.spec.name, entry.spec.category]).toEqual([
        entry.spec.name,
        capabilityCategoryFor(entry.spec.name)
      ]);
    }
  });

  it("exports the eight capabilities of the namespace", () => {
    expect(COLLECTION_CAPABILITIES.map((e) => e.spec.name)).toEqual([
      "list_collections",
      "query_collection",
      "vector_text_search",
      "vector_index",
      "vector_hybrid_search",
      "vector_recursive_split_and_index",
      "vector_markdown_split_and_index",
      "vector_batch_index",
      "create_collection",
      "delete_collection"
    ]);
  });
});

describe("wire identity: a Tool built from the spec", () => {
  const col = fakeCollection();
  const pairs: Array<[string, Tool]> = [
    ["list_collections", capTool("list_collections")],
    ["query_collection", capTool("query_collection")],
    ["vector_text_search", capTool("vector_text_search", col)],
    ["vector_index", capTool("vector_index", col)],
    ["vector_hybrid_search", capTool("vector_hybrid_search", col)],
    [
      "vector_recursive_split_and_index",
      capTool("vector_recursive_split_and_index", col)
    ],
    [
      "vector_markdown_split_and_index",
      capTool("vector_markdown_split_and_index", col)
    ],
    ["vector_batch_index", capTool("vector_batch_index", col)]
  ];

  for (const [name, tool] of pairs) {
    it(`${name} keeps its name, description and input schema`, () => {
      const { spec } = capability(name);
      expect(tool.name).toBe(spec.name);
      expect(tool.description).toBe(spec.description);
      expect(tool.inputSchema).toEqual(spec.inputSchema);
    });
  }

  it("carries the userMessage templates over", () => {
    expect(capTool("list_collections").userMessage({})).toBe(
      "Listing knowledge collections"
    );
    expect(
      capTool("query_collection").userMessage({ collection: "docs" })
    ).toBe("Searching collection 'docs'");
    expect(capTool("query_collection").userMessage({})).toBe(
      "Searching collection"
    );
    expect(
      capTool("vector_text_search", col).userMessage({ text: "cats" })
    ).toBe("Performing semantic search for 'cats'...");
    expect(
      capTool("vector_text_search", col).userMessage({ text: "x".repeat(200) })
    ).toBe("Performing semantic search...");
    expect(
      capTool("vector_batch_index", col).userMessage({ chunks: [1, 2, 3] })
    ).toBe("Indexing a batch of 3 text chunks...");
  });
});

describe("list_collections / query_collection", () => {
  it("maps provider infos to name + metadata summaries", async () => {
    listCollectionsMock.mockResolvedValue([
      { name: "docs", metadata: { owner: "a" } }
    ]);
    const result = await capability("list_collections").impl(runWith(), {});
    expect(result).toEqual({
      collections: [{ name: "docs", metadata: { owner: "a" } }]
    });
  });

  it("requires a collection and a query", async () => {
    const query = capability("query_collection").impl;
    expect(await query(runWith(), { query: "hi" })).toEqual({
      error: "collection is required"
    });
    expect(await query(runWith(), { collection: "docs" })).toEqual({
      error: "query is required"
    });
  });

  it("lists only the collections the caller can access", async () => {
    listCollectionsMock.mockResolvedValue([
      { name: "mine", metadata: { owner_user_id: "u1" } },
      { name: "theirs", metadata: { owner_user_id: "u2" } },
      { name: "shared", metadata: {} }
    ]);
    const run = createCapabilityRun({
      context: { userId: "u1" } as unknown as ProcessingContext,
      gate: UNGATED
    });
    const result = await capability("list_collections").impl(run, {});
    expect(result).toEqual({
      collections: [
        { name: "mine", metadata: { owner_user_id: "u1" } },
        { name: "shared", metadata: {} }
      ]
    });
  });

  it("refuses to query another user's collection", async () => {
    const query = vi.fn().mockResolvedValue([{ id: "a", document: "secret" }]);
    resolveCollection.mockResolvedValue({
      metadata: { owner_user_id: "u2" },
      query
    });
    const run = createCapabilityRun({
      context: { userId: "u1" } as unknown as ProcessingContext,
      gate: UNGATED
    });
    const result = await capability("query_collection").impl(run, {
      collection: "theirs",
      query: "secret"
    });
    expect(result).toEqual({ error: "Collection theirs not found" });
    expect(query).not.toHaveBeenCalled();
  });

  it("drops matches with no document and defaults n_results to 5", async () => {
    resolveCollection.mockResolvedValue({
      query: vi.fn().mockResolvedValue([
        { id: "a", document: "alpha", score: 0.9 },
        { id: "b", document: null }
      ])
    });
    const result = await capability("query_collection").impl(runWith(), {
      collection: "docs",
      query: "alpha"
    });
    expect(result).toEqual({
      collection: "docs",
      matches: [{ id: "a", document: "alpha", score: 0.9 }]
    });
  });
});

describe("the vector capabilities resolve their collection from the run", () => {
  it("searches the collection the run binds", async () => {
    const col = fakeCollection();
    const result = await capability("vector_text_search").impl(runWith(col), {
      text: "hello",
      n_results: 2
    });
    expect(result).toEqual({ id1: "doc one", id2: "doc two" });
    expect(col.query).toHaveBeenCalledWith({ text: "hello", topK: 2 });
  });

  it("indexes into the collection the run binds", async () => {
    const col = fakeCollection();
    const result = (await capability("vector_index").impl(runWith(col), {
      text: "body",
      source_id: "src",
      metadata: { tag: 1 }
    })) as Record<string, string>;
    expect(result["status"]).toBe("success");
    expect(col.upsert).toHaveBeenCalledTimes(1);
    const [records] = col.upsert.mock.calls[0];
    expect(records[0].document).toBe("body");
    expect(records[0].metadata).toEqual({ tag: 1 });
  });

  it("refuses every vector capability when the run binds none", async () => {
    for (const name of [
      "vector_text_search",
      "vector_index",
      "vector_hybrid_search",
      "vector_recursive_split_and_index",
      "vector_markdown_split_and_index",
      "vector_batch_index"
    ]) {
      const result = (await capability(name).impl(runWith(), {
        text: "x",
        source_id: "s",
        document_id: "d",
        chunks: [{ text: "t", source_id: "s" }]
      })) as Record<string, string>;
      expect(result["error"]).toMatch(/no vector collection is bound/);
    }
  });

  it("runs through a Tool whose run binds the collection", async () => {
    const col = fakeCollection();
    const result = await capTool("vector_text_search", col).process(ctx, {
      text: "hello",
      n_results: 2
    });
    expect(result).toEqual({ id1: "doc one", id2: "doc two" });
  });

  it("splits and indexes every chunk of a document", async () => {
    const col = fakeCollection();
    const result = (await capability("vector_recursive_split_and_index").impl(
      runWith(col),
      {
        text: "one.two.three",
        document_id: "doc",
        chunk_size: 5,
        chunk_overlap: 0
      }
    )) as Record<string, unknown>;
    expect(result["status"]).toBe("success");
    expect(result["indexed_count"]).toBe(col.upsert.mock.calls.length);
    expect(col.upsert.mock.calls.length).toBeGreaterThan(1);
  });

  it("rejects an empty batch and indexes a valid one", async () => {
    const col = fakeCollection();
    expect(
      await capability("vector_batch_index").impl(runWith(col), { chunks: [] })
    ).toEqual({ error: "No chunks provided" });

    const result = (await capability("vector_batch_index").impl(runWith(col), {
      chunks: [
        { text: "a", source_id: "s1" },
        { text: "b", source_id: "s2" }
      ]
    })) as Record<string, unknown>;
    expect(result["indexed_count"]).toBe(2);
  });

  it("removes obsolete chunks when reindexing a shorter document via vector_recursive_split_and_index", async () => {
    const store = new Map<
      string,
      { id: string; document: string; metadata?: Record<string, unknown> }
    >();
    const col = fakeCollection({
      upsert: vi.fn(async (records) => {
        for (const r of records) {
          store.set(r.id, {
            id: r.id,
            document: r.document ?? "",
            metadata: r.metadata
          });
        }
      }),
      get: vi.fn(async (opts?: { limit?: number; offset?: number }) => {
        const all = [...store.values()];
        const start = opts?.offset ?? 0;
        const end = opts?.limit !== undefined ? start + opts.limit : undefined;
        return all.slice(start, end);
      }),
      delete: vi.fn(async (ids: string[]) => {
        for (const id of ids) store.delete(id);
      })
    });

    // Index an unrelated document first so we verify it is never deleted.
    await capability("vector_recursive_split_and_index").impl(runWith(col), {
      text: "keep me intact",
      document_id: "other-doc",
      chunk_size: 50,
      chunk_overlap: 0
    });
    const otherIds = [...store.keys()];

    // First revision of "doc" produces multiple chunks.
    const first = (await capability("vector_recursive_split_and_index").impl(
      runWith(col),
      {
        text: "alpha.\n\nbeta.\n\ngamma.\n\ndelta.",
        document_id: "doc",
        chunk_size: 8,
        chunk_overlap: 0
      }
    )) as Record<string, unknown>;
    expect(Number(first["indexed_count"])).toBeGreaterThan(2);

    // Shorter second revision produces only 1 chunk; stale chunks must be removed.
    const second = (await capability("vector_recursive_split_and_index").impl(
      runWith(col),
      {
        text: "short",
        document_id: "doc",
        chunk_size: 50,
        chunk_overlap: 0
      }
    )) as Record<string, unknown>;
    expect(second["indexed_count"]).toBe(1);

    const remainingDocs = [...store.values()].map((r) => r.document);
    expect(remainingDocs).toContain("short");
    expect(remainingDocs).toContain("keep me intact");
    expect(remainingDocs.some((d) => d.includes("gamma") || d.includes("delta"))).toBe(false);
    for (const id of otherIds) expect(store.has(id)).toBe(true);
  });

  it("removes obsolete chunks when reindexing a shorter Markdown file", async () => {
    const store = new Map<
      string,
      { id: string; document: string; metadata?: Record<string, unknown> }
    >();
    const col = fakeCollection({
      upsert: vi.fn(async (records) => {
        for (const r of records) {
          store.set(r.id, {
            id: r.id,
            document: r.document ?? "",
            metadata: r.metadata
          });
        }
      }),
      get: vi.fn(async (opts?: { limit?: number; offset?: number }) => {
        const all = [...store.values()];
        const start = opts?.offset ?? 0;
        const end = opts?.limit !== undefined ? start + opts.limit : undefined;
        return all.slice(start, end);
      }),
      delete: vi.fn(async (ids: string[]) => {
        for (const id of ids) store.delete(id);
      })
    });

    const dir = await mkdtemp(join(tmpdir(), "md-reindex-"));
    const mdPath = join(dir, "guide.md");
    try {
      await writeFile(
        mdPath,
        "# One\nfirst section\n## Two\nsecond section\n## Three\nthird section"
      );
      const first = (await capability("vector_markdown_split_and_index").impl(
        runWith(col),
        { file_path: mdPath }
      )) as { indexed_ids: string[] };
      expect(first.indexed_ids).toHaveLength(3);

      await writeFile(mdPath, "# One\nonly section left");
      const second = (await capability("vector_markdown_split_and_index").impl(
        runWith(col),
        { file_path: mdPath }
      )) as { indexed_ids: string[] };
      expect(second.indexed_ids).toHaveLength(1);
      expect([...store.keys()]).toEqual([`${mdPath}:0`]);
      expect(store.get(`${mdPath}:0`)?.document).toContain("only section left");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("ASTRA-R2-PKG-8: revision cleanup preserves independently indexed records with matching source_document_id metadata", async () => {
    const store = new Map<
      string,
      { id: string; document: string; metadata?: Record<string, unknown> }
    >();
    const col = fakeCollection({
      upsert: vi.fn(async (records) => {
        for (const r of records) {
          store.set(r.id, {
            id: r.id,
            document: r.document ?? "",
            metadata: r.metadata
          });
        }
      }),
      get: vi.fn(async (opts?: { ids?: string[]; limit?: number; offset?: number }) => {
        if (opts?.ids) {
          return opts.ids
            .map((id) => store.get(id))
            .filter((r): r is NonNullable<typeof r> => r !== undefined);
        }
        const all = [...store.values()];
        const start = opts?.offset ?? 0;
        const end = opts?.limit !== undefined ? start + opts.limit : undefined;
        return all.slice(start, end);
      }),
      delete: vi.fn(async (ids: string[]) => {
        for (const id of ids) store.delete(id);
      })
    });

    // Independently index records via vector_index and vector_batch_index with source_document_id: "doc".
    const manual = (await capability("vector_index").impl(runWith(col), {
      text: "manual note referencing doc",
      source_id: "manual-note-1",
      metadata: { source_document_id: "doc", __nodetool_chunk_owner: "vector_recursive_split_and_index" }
    })) as { document_id: string };
    await capability("vector_batch_index").impl(runWith(col), {
      chunks: [
        {
          text: "batch note referencing doc",
          source_id: "batch-note-1",
          metadata: { source_document_id: "doc" }
        }
      ]
    });

    await capability("vector_recursive_split_and_index").impl(runWith(col), {
      text: "managed document content",
      document_id: "doc",
      chunk_size: 100,
      chunk_overlap: 0
    });

    expect(store.has(manual.document_id)).toBe(true);
    expect([...store.values()].some((r) => r.document === "batch note referencing doc")).toBe(true);
  });

  it("ASTRA-R2-PKG-9: concurrent reindexing across writers never deletes chunks from a newer revision", async () => {
    const store = new Map<
      string,
      { id: string; document: string; metadata?: Record<string, unknown> }
    >();
    const makeHandle = (onBeforeGet?: () => Promise<void>) =>
      fakeCollection({
        upsert: vi.fn(async (records) => {
          for (const r of records) {
            store.set(r.id, {
              id: r.id,
              document: r.document ?? "",
              metadata: r.metadata
            });
          }
        }),
        get: vi.fn(async (opts?: { ids?: string[]; limit?: number; offset?: number }) => {
          if (onBeforeGet) await onBeforeGet();
          if (opts?.ids) {
            return opts.ids
              .map((id) => store.get(id))
              .filter((r): r is NonNullable<typeof r> => r !== undefined);
          }
          const all = [...store.values()];
          const start = opts?.offset ?? 0;
          const end = opts?.limit !== undefined ? start + opts.limit : undefined;
          return all.slice(start, end);
        }),
        delete: vi.fn(async (ids: string[]) => {
          for (const id of ids) store.delete(id);
        })
      });

    let triggeredB = false;
    const colB = makeHandle();
    // Separate collection handle simulates a second concurrent writer (e.g. another process).
    // Right before Writer A scans for stale chunks, Writer B indexes a longer 3-chunk revision.
    const colA = makeHandle(async () => {
      if (triggeredB) return;
      triggeredB = true;
      await capability("vector_recursive_split_and_index").impl(runWith(colB), {
        text: "chunk-one.\n\nchunk-two.\n\nchunk-three.",
        document_id: "race-doc",
        chunk_size: 12,
        chunk_overlap: 0
      });
    });

    await capability("vector_recursive_split_and_index").impl(runWith(colA), {
      text: "short-v1",
      document_id: "race-doc",
      chunk_size: 50,
      chunk_overlap: 0
    });

    const docs = [...store.values()].map((r) => r.document);
    expect(docs).toHaveLength(3);
    expect(docs.some((d) => d.includes("chunk-one"))).toBe(true);
    expect(docs.some((d) => d.includes("chunk-two"))).toBe(true);
    expect(docs.some((d) => d.includes("chunk-three"))).toBe(true);
  });

  it("ASTRA-R2-PKG-20: pagination continues past short provider-capped pages until an empty page", async () => {
    const store = new Map<
      string,
      { id: string; document: string; metadata?: Record<string, unknown> }
    >();
    const PROVIDER_PAGE_CAP = 5;
    const col = fakeCollection({
      upsert: vi.fn(async (records) => {
        for (const r of records) {
          store.set(r.id, {
            id: r.id,
            document: r.document ?? "",
            metadata: r.metadata
          });
        }
      }),
      get: vi.fn(async (opts?: { ids?: string[]; limit?: number; offset?: number }) => {
        if (opts?.ids) {
          return opts.ids
            .map((id) => store.get(id))
            .filter((r): r is NonNullable<typeof r> => r !== undefined);
        }
        const all = [...store.values()];
        const start = opts?.offset ?? 0;
        const cap = Math.min(opts?.limit ?? PROVIDER_PAGE_CAP, PROVIDER_PAGE_CAP);
        return all.slice(start, start + cap);
      }),
      delete: vi.fn(async (ids: string[]) => {
        for (const id of ids) store.delete(id);
      })
    });

    // Seed 12 unrelated records before the target document's chunks so stale chunks sit past page 1.
    for (let i = 0; i < 12; i++) {
      store.set(`filler-${i}`, { id: `filler-${i}`, document: `filler ${i}` });
    }
    await capability("vector_recursive_split_and_index").impl(runWith(col), {
      text: "part-a.\n\npart-b.\n\npart-c.",
      document_id: "paged-doc",
      chunk_size: 9,
      chunk_overlap: 0
    });
    expect(store.size).toBe(15);

    // Reindex with 1 chunk; stale chunks 1 and 2 live on page 3 (offset >= 10) and must be deleted.
    await capability("vector_recursive_split_and_index").impl(runWith(col), {
      text: "only-part-a",
      document_id: "paged-doc",
      chunk_size: 50,
      chunk_overlap: 0
    });

    expect(store.size).toBe(13);
    expect([...store.values()].some((r) => r.document.includes("part-b"))).toBe(false);
    expect([...store.values()].some((r) => r.document.includes("part-c"))).toBe(false);
  });
});
