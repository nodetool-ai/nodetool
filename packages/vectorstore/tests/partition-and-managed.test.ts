import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sqlitePragmaSimple } from "@nodetool-ai/models-core/node-sqlite";
import {
  canAccessCollection,
  isManagedCollection,
  MANAGED_COLLECTION_PREFIX,
  SqliteVecProvider,
  validateCollectionName
} from "../src/index.js";

let provider: SqliteVecProvider;

beforeEach(() => {
  provider = new SqliteVecProvider({ dbPath: ":memory:" });
});

afterEach(() => {
  provider.close();
});

describe("sqlite-vec partition key", () => {
  it("answers a query from one partition only", async () => {
    const collection = await provider.createCollection({ name: "parts", partitionKey: "project_id" });
    await collection.upsert([
      { id: "a1", embedding: [1, 0], metadata: { project_id: "a" } },
      { id: "b1", embedding: [1, 0.05], metadata: { project_id: "b" } },
      { id: "a2", embedding: [0, 1], metadata: { project_id: "a" } }
    ]);
    const inA = await collection.query({ embedding: [1, 0], topK: 5, partition: "a" });
    expect(inA.map((match) => match.id)).toEqual(["a1", "a2"]);
    const everywhere = await collection.query({ embedding: [1, 0], topK: 5 });
    expect(everywhere.map((match) => match.id)).toEqual(["a1", "b1", "a2"]);
  });

  it("refuses a partition on a collection without a partition key", async () => {
    const collection = await provider.createCollection({ name: "flat" });
    await collection.upsert([{ id: "x", embedding: [1, 0], document: "hello", uri: "file:///a" }]);
    await expect(collection.query({ embedding: [1, 0], partition: "a" })).rejects.toThrow(/no partition key/);
    await expect(collection.query({ text: "hello", partition: "a" })).rejects.toThrow(/no partition key/);
    await expect(collection.query({ uri: "file:///", partition: "a" })).rejects.toThrow(/no partition key/);
  });

  it("enforces partition isolation on keyword search without embeddings", async () => {
    const collection = await provider.createCollection({ name: "kw-parts", partitionKey: "project_id" });
    await collection.upsert([
      { id: "b1", document: "shared keyword alpha", metadata: { project_id: "b" } },
      { id: "b2", document: "shared keyword beta", metadata: { project_id: "b" } },
      { id: "a1", document: "shared keyword gamma", metadata: { project_id: "a" } },
      { id: "num1", document: "shared keyword delta", metadata: { project_id: 42 } },
      { id: "empty1", document: "shared keyword epsilon", metadata: {} }
    ]);

    const inA = await collection.query({ text: "shared keyword", topK: 1, partition: "a" });
    expect(inA.map((m) => m.id)).toEqual(["a1"]);

    const inNum = await collection.query({ text: "shared keyword", topK: 5, partition: "42" });
    expect(inNum.map((m) => m.id)).toEqual(["num1"]);

    const inEmpty = await collection.query({ text: "shared keyword", topK: 5, partition: "" });
    expect(inEmpty.map((m) => m.id)).toEqual(["empty1"]);
  });

  it("enforces partition isolation and document filters on URI search", async () => {
    const collection = await provider.createCollection({ name: "uri-parts", partitionKey: "project_id" });
    await collection.upsert([
      { id: "b1", document: "cat note", uri: "file:///shared/1.txt", metadata: { project_id: "b" } },
      { id: "a1", document: "cat note", uri: "file:///shared/2.txt", metadata: { project_id: "a" } },
      { id: "a2", document: "dog note", uri: "file:///shared/3.txt", metadata: { project_id: "a" } }
    ]);

    const inA = await collection.query({ uri: "file:///shared/", topK: 5, partition: "a" });
    expect(inA.map((m) => m.id)).toEqual(["a1", "a2"]);

    const filteredInA = await collection.query({
      uri: "file:///shared/",
      topK: 5,
      partition: "a",
      filter: { $document: { $contains: "dog" } }
    });
    expect(filteredInA.map((m) => m.id)).toEqual(["a2"]);
  });
});

describe("sqlite-vec dimension", () => {
  it("records the dimension and rejects vectors of another size", async () => {
    const collection = await provider.createCollection({ name: "dims" });
    await collection.upsert([{ id: "x", embedding: [1, 0, 0] }]);
    const [info] = await provider.listCollections();
    expect(info?.dimension).toBe(3);
    await expect(collection.upsert([{ id: "y", embedding: [1, 0] }])).rejects.toThrow(/3-dimension/);
    await expect(
      collection.upsert([
        { id: "p", embedding: [1, 0, 0] },
        { id: "q", embedding: [1, 0] }
      ])
    ).rejects.toThrow(/differ in dimension/);
  });

  it("sets a busy timeout so a second process can write", () => {
    expect(sqlitePragmaSimple<number>(provider.rawStore.db, "busy_timeout")).toBe(5000);
  });
});

describe("managed collections", () => {
  it("are recognized by name or metadata and closed to every user", () => {
    expect(isManagedCollection(`${MANAGED_COLLECTION_PREFIX}abc`)).toBe(true);
    expect(isManagedCollection("notes", { managed: "library" })).toBe(true);
    expect(isManagedCollection("notes", {})).toBe(false);
    expect(canAccessCollection({ managed: "library", owner_user_id: "u1" }, "u1")).toBe(false);
    expect(canAccessCollection({ owner_user_id: "u1" }, "u1")).toBe(true);
    expect(validateCollectionName(`${MANAGED_COLLECTION_PREFIX}mine`)).toMatch(/reserved/);
    expect(validateCollectionName("mine")).toBeNull();
  });
});
