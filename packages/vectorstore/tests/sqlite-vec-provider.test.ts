import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unlinkSync } from "node:fs";

import { SqliteVecStore } from "../src/sqlite-vec-store.js";
import { SqliteVecProvider } from "../src/sqlite-vec-provider.js";
import {
  CollectionNotFoundError,
  UnsupportedFilterError,
  type EmbeddingFunction
} from "../src/index.js";

let provider: SqliteVecProvider;
let store: SqliteVecStore;
let dbPath: string;

const fakeEf: EmbeddingFunction = {
  async generate(texts) {
    // 3-dim deterministic embedding: char code sums in 3 buckets
    return texts.map((t) => {
      const v = [0, 0, 0];
      for (let i = 0; i < t.length; i++) v[i % 3] += t.charCodeAt(i);
      const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
      return v.map((x) => x / norm);
    });
  }
};

beforeEach(() => {
  dbPath = join(
    tmpdir(),
    `vec-prov-${Date.now()}-${Math.random().toString(36).slice(2)}.db`
  );
  store = new SqliteVecStore(dbPath);
  provider = new SqliteVecProvider({ store });
});

afterEach(() => {
  try {
    store.close();
  } catch {}
  for (const ext of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(dbPath + ext);
    } catch {}
  }
});

describe("SqliteVecProvider", () => {
  it("identifies as sqlite-vec", () => {
    expect(provider.name).toBe("sqlite-vec");
  });

  it("creates, lists, and deletes collections", async () => {
    await provider.createCollection({ name: "a", metadata: { foo: "bar" } });
    await provider.createCollection({ name: "b" });

    const cols = await provider.listCollections();
    expect(cols.map((c) => c.name).sort()).toEqual(["a", "b"]);
    expect(cols.find((c) => c.name === "a")?.metadata.foo).toBe("bar");

    await provider.deleteCollection("a");
    const after = await provider.listCollections();
    expect(after.map((c) => c.name)).toEqual(["b"]);
  });

  it("throws CollectionNotFoundError for missing collections", async () => {
    await expect(
      provider.getCollection({ name: "missing" })
    ).rejects.toBeInstanceOf(CollectionNotFoundError);
    await expect(provider.deleteCollection("missing")).rejects.toBeInstanceOf(
      CollectionNotFoundError
    );
  });

  it("getOrCreateCollection is idempotent", async () => {
    const a = await provider.getOrCreateCollection({ name: "x" });
    const b = await provider.getOrCreateCollection({ name: "x" });
    expect(a.name).toBe(b.name);
    const cols = await provider.listCollections();
    expect(cols.filter((c) => c.name === "x")).toHaveLength(1);
  });

  it("upserts and fetches records by id", async () => {
    const col = await provider.createCollection({
      name: "docs",
      embeddingFunction: fakeEf
    });

    await col.upsert([
      { id: "1", document: "hello world", metadata: { kind: "greeting" } },
      { id: "2", document: "foo bar baz", metadata: { kind: "filler" } }
    ]);

    expect(await col.count()).toBe(2);

    const got = await col.get({ ids: ["1"] });
    expect(got).toHaveLength(1);
    expect(got[0].id).toBe("1");
    expect(got[0].document).toBe("hello world");
    expect(got[0].metadata.kind).toBe("greeting");
  });

  it("returns stored vectors only when asked", async () => {
    const col = await provider.createCollection({ name: "vecs" });
    await col.upsert([{ id: "1", embedding: [0.5, -0.25, 1], metadata: {} }]);
    const [plain] = await col.get({ ids: ["1"] });
    expect(plain.embedding).toBeUndefined();
    const [withVector] = await col.get({ ids: ["1"], includeEmbeddings: true });
    expect(withVector.embedding).toEqual([0.5, -0.25, 1]);
  });

  it("queries by text using the embedding function", async () => {
    const col = await provider.createCollection({
      name: "docs",
      embeddingFunction: fakeEf
    });

    await col.upsert([
      { id: "a", document: "alpha alpha alpha" },
      { id: "b", document: "beta beta beta" },
      { id: "c", document: "gamma gamma gamma" }
    ]);

    const results = await col.query({ text: "alpha alpha alpha", topK: 2 });
    expect(results).toHaveLength(2);
    expect(results[0].id).toBe("a");
    expect(results[0].distance).toBeLessThanOrEqual(results[1].distance);
  });

  it("queries by raw embedding", async () => {
    const col = await provider.createCollection({ name: "docs" });

    const [eA] = await fakeEf.generate(["alpha"]);
    const [eB] = await fakeEf.generate(["beta"]);
    await col.upsert([
      { id: "a", document: "alpha", embedding: eA },
      { id: "b", document: "beta", embedding: eB }
    ]);

    const results = await col.query({ embedding: eA, topK: 1 });
    expect(results[0].id).toBe("a");
  });

  it("deletes records by id", async () => {
    const col = await provider.createCollection({
      name: "docs",
      embeddingFunction: fakeEf
    });
    await col.upsert([
      { id: "1", document: "x" },
      { id: "2", document: "y" }
    ]);
    await col.delete(["1"]);
    expect(await col.count()).toBe(1);
    const got = await col.get();
    expect(got.map((r) => r.id)).toEqual(["2"]);
  });

  it("rejects unsupported filter operators loudly", async () => {
    const col = await provider.createCollection({
      name: "docs",
      embeddingFunction: fakeEf
    });
    await col.upsert([{ id: "1", document: "hello" }]);

    await expect(
      col.query({ text: "hello", filter: { kind: "greeting" } })
    ).rejects.toBeInstanceOf(UnsupportedFilterError);

    // Mixed metadata + $document must not silently drop metadata predicates.
    await expect(
      col.query({
        text: "hello",
        filter: { $document: { $contains: "hello" }, kind: "greeting" }
      })
    ).rejects.toBeInstanceOf(UnsupportedFilterError);

    // $and / $or containing unsupported metadata predicates must throw.
    await expect(
      col.query({
        text: "hello",
        filter: {
          $and: [{ $document: { $contains: "hello" } }, { kind: "greeting" }]
        }
      })
    ).rejects.toBeInstanceOf(UnsupportedFilterError);

    await expect(
      col.query({
        text: "hello",
        filter: { $or: [{ kind: "greeting" }, { kind: "other" }] }
      })
    ).rejects.toBeInstanceOf(UnsupportedFilterError);

    await expect(
      col.query({
        text: "hello",
        filter: { $document: { $not_contains: "bye" } }
      })
    ).rejects.toBeInstanceOf(UnsupportedFilterError);

    await expect(
      col.query({ text: "hello", filter: { $or: [] } })
    ).rejects.toBeInstanceOf(UnsupportedFilterError);
  });

  it("supports document-text filters including $and and escapes LIKE wildcards", async () => {
    const col = await provider.createCollection({
      name: "docs",
      embeddingFunction: fakeEf
    });
    await col.upsert([
      { id: "1", document: "the quick brown fox" },
      { id: "2", document: "the quick red dog" },
      { id: "3", document: "save 100% on a_b\\c" },
      { id: "4", document: "save 1000 on axb\\c" }
    ]);

    const single = await col.query({
      text: "fox",
      topK: 5,
      filter: { $document: { $contains: "fox" } }
    });
    expect(single.map((r) => r.id)).toEqual(["1"]);

    const both = await col.query({
      text: "quick",
      topK: 5,
      filter: {
        $and: [
          { $document: { $contains: "quick" } },
          { $document: { $contains: "fox" } }
        ]
      }
    });
    expect(both.map((r) => r.id)).toEqual(["1"]);

    const pct = await col.query({
      text: "save",
      topK: 5,
      filter: { $document: { $contains: "100%" } }
    });
    expect(pct.map((r) => r.id)).toEqual(["3"]);

    const underscoreAndSlash = await col.query({
      text: "save",
      topK: 5,
      filter: { $document: { $contains: "a_b\\c" } }
    });
    expect(underscoreAndSlash.map((r) => r.id)).toEqual(["3"]);
  });

  it("preserves uri through upsert / get / query", async () => {
    const col = await provider.createCollection({
      name: "docs",
      embeddingFunction: fakeEf
    });
    await col.upsert([
      { id: "a", document: "alpha", uri: "file:///tmp/a.txt" },
      { id: "b", document: "beta", uri: "https://example.com/b" }
    ]);

    const got = await col.get({ ids: ["a", "b"] });
    const byId = Object.fromEntries(got.map((r) => [r.id, r]));
    expect(byId.a.uri).toBe("file:///tmp/a.txt");
    expect(byId.b.uri).toBe("https://example.com/b");

    const matches = await col.query({ text: "alpha", topK: 2 });
    const matchById = Object.fromEntries(matches.map((m) => [m.id, m]));
    expect(matchById.a.uri).toBe("file:///tmp/a.txt");
  });

  it("modify() updates name and metadata visible on the same handle", async () => {
    const col = await provider.createCollection({
      name: "before",
      metadata: { kind: "draft" }
    });

    await col.modify({ name: "after", metadata: { kind: "final", v: 2 } });

    expect(col.name).toBe("after");
    expect(col.metadata.kind).toBe("final");
    expect(col.metadata.v).toBe(2);

    const cols = await provider.listCollections();
    expect(cols.map((c) => c.name).sort()).toEqual(["after"]);
    expect(cols[0].metadata.kind).toBe("final");
  });
});
