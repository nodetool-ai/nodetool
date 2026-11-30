/**
 * The reconcile reads items and sources in two statements. A row created
 * between them, with its item written inline, must survive the sweep.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Asset, closeDb, initTestDb, ModelObserver } from "@nodetool-ai/models";

const hooks = vi.hoisted(() => ({
  afterSourceRead: null as (() => Promise<void>) | null
}));

vi.mock("../src/sources.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/sources.js")>();
  return {
    ...actual,
    listSourceVersions: async (...args: Parameters<typeof actual.listSourceVersions>) => {
      const sources = await actual.listSourceVersions(...args);
      if (args[0] === "asset" && hooks.afterSourceRead) {
        const run = hooks.afterSourceRead;
        hooks.afterSourceRead = null;
        await run();
      }
      return sources;
    }
  };
});

import {
  flushLibraryIndexWrites,
  reconcileLibraryIndex,
  searchLibrary,
  setLibraryIndexMaintained,
  startLibraryIndexWrites,
  stopLibraryIndexWrites
} from "../src/index.js";

const USER = "user-1";

afterEach(async () => {
  hooks.afterSourceRead = null;
  stopLibraryIndexWrites();
  setLibraryIndexMaintained(false);
  ModelObserver.clear();
  await closeDb();
});

describe("reconcile racing an inline write", () => {
  it("keeps the item of an asset created after the source rows were read", async () => {
    initTestDb();
    startLibraryIndexWrites();
    // The host's sweep owns reconciling, so the query below reads the index as the sweep left it.
    setLibraryIndexMaintained(true);
    const first = await Asset.create({ user_id: USER, name: "first-lighthouse.png", content_type: "image/png" });
    await flushLibraryIndexWrites();

    let created: Asset | null = null;
    hooks.afterSourceRead = async () => {
      created = await Asset.create({ user_id: USER, name: "second-lighthouse.png", content_type: "image/png" });
      await flushLibraryIndexWrites();
    };
    const result = await reconcileLibraryIndex();
    expect(created).not.toBeNull();
    expect(result.removed).toBe(0);

    const found = await searchLibrary({ userId: USER, query: "lighthouse" });
    expect(found.hits.map((hit) => hit.resourceId).sort()).toEqual([first.id, created!.id].sort());
  });

  it("still removes an item whose source row is gone", async () => {
    initTestDb();
    startLibraryIndexWrites();
    setLibraryIndexMaintained(true);
    const asset = await Asset.create({ user_id: USER, name: "gone-lighthouse.png", content_type: "image/png" });
    await flushLibraryIndexWrites();
    stopLibraryIndexWrites();
    await asset.delete();

    const result = await reconcileLibraryIndex();
    expect(result.removed).toBe(1);
    expect((await searchLibrary({ userId: USER, query: "lighthouse" })).hits).toEqual([]);
  });
});
