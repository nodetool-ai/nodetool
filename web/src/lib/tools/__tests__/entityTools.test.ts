/**
 * @jest-environment jsdom
 */
import { injectEntities, type Entity } from "@nodetool-ai/protocol";

const mockAsset = {
  id: "asset-1",
  user_id: "u",
  parent_id: null,
  name: "Mara",
  content_type: "image/png",
  size: null,
  metadata: {
    nodetool_entity: {
      kind: "character",
      name: "Mara",
      descriptor: "a tall woman with red hair"
    }
  },
  sketch_document_id: null,
  workflow_id: null,
  node_id: null,
  job_id: null,
  timeline_id: null,
  created_at: "",
  get_url: "http://example/a.png",
  thumb_url: null
};

const mockStyleAsset = {
  ...mockAsset,
  id: "b".repeat(32),
  name: "Noir",
  metadata: {
    nodetool_entity: {
      kind: "style",
      name: "Noir",
      descriptor: "high-contrast monochrome film noir"
    }
  }
};

jest.mock("../../../trpc/client", () => ({
  trpcClient: {
    assets: {
      get: {
        query: jest.fn(async ({ id }: { id: string }) => {
          if (id === mockAsset.id) {
            return mockAsset;
          }
          if (id === mockStyleAsset.id || id === mockStyleAsset.id.slice(0, 12)) {
            return mockStyleAsset;
          }
          throw new Error("Asset not found");
        })
      },
      search: {
        query: jest.fn(async () => ({
          assets: [mockAsset],
          next_cursor: null,
          total_count: 1,
          is_global_search: true
        }))
      }
    }
  }
}));

import "../builtin/entities";
import { FrontendToolRegistry } from "../frontendTools";
import { trpcClient } from "../../../trpc/client";

const mockGetQuery = trpcClient.assets.get.query as jest.Mock;
const mockSearchQuery = trpcClient.assets.search.query as jest.Mock;

const noopCtx = {
  abortSignal: new AbortController().signal,
  getState: () => ({}) as never
};

describe("injectEntities", () => {
  it("appends the descriptor and collects reference asset ids", () => {
    const entities: Entity[] = [
      {
        type: "entity",
        id: "asset-1",
        kind: "character",
        name: "Mara",
        descriptor: "a tall woman with red hair",
        reference_images: [
          { type: "image", asset_id: "asset-1", uri: "http://example/a.png" }
        ]
      }
    ];
    const result = injectEntities("Mara walks into the room", entities);
    expect(result.prompt).toContain("a tall woman with red hair");
    expect(result.referenceAssetIds).toEqual(["asset-1"]);
  });

  it("does not inject when the name is absent and no ids are given", () => {
    const entities: Entity[] = [
      {
        type: "entity",
        id: "asset-1",
        kind: "character",
        name: "Rex",
        descriptor: "a golden retriever",
        reference_images: []
      }
    ];
    const result = injectEntities("A quiet street", entities);
    expect(result.prompt).toBe("A quiet street");
    expect(result.referenceAssetIds).toEqual([]);
  });
});

describe("ui_entity_list and ui_entity_apply tools", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSearchQuery.mockResolvedValue({
      assets: [mockAsset],
      next_cursor: null,
      total_count: 1,
      is_global_search: true
    });
  });

  it("ui_entity_list queries kind='entity' across cursor pages", async () => {
    mockSearchQuery
      .mockResolvedValueOnce({
        assets: [mockAsset],
        next_cursor: "cursor-2",
        total_count: 2,
        is_global_search: true
      })
      .mockResolvedValueOnce({
        assets: [mockStyleAsset],
        next_cursor: null,
        total_count: 2,
        is_global_search: true
      });

    const result = (await FrontendToolRegistry.call(
      "ui_entity_list",
      {},
      "call_list",
      noopCtx
    )) as { ok: boolean; entities: Array<{ id: string; name: string }> };

    expect(result.ok).toBe(true);
    expect(result.entities.map((e) => e.name)).toEqual(["Mara", "Noir"]);
    expect(mockSearchQuery).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ query: "", kind: "entity", page_size: 200 }),
      { signal: expect.any(AbortSignal) }
    );
    expect(mockSearchQuery).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        query: "",
        kind: "entity",
        page_size: 200,
        cursor: "cursor-2"
      }),
      { signal: expect.any(AbortSignal) }
    );
  });

  it("ui_entity_apply resolves explicit entityIds directly via assets.get", async () => {
    const shortStyleId = mockStyleAsset.id.slice(0, 12);
    const result = (await FrontendToolRegistry.call(
      "ui_entity_apply",
      { text: "Rainy alley", entityIds: [shortStyleId] },
      "call_1",
      noopCtx
    )) as { prompt: string; referenceAssetIds: string[] };

    expect(result.prompt).toContain("high-contrast monochrome film noir");
    expect(result.referenceAssetIds).toEqual([mockStyleAsset.id]);
    expect(mockGetQuery).toHaveBeenCalledWith(
      { id: shortStyleId },
      { signal: expect.any(AbortSignal) }
    );
    expect(mockSearchQuery).not.toHaveBeenCalled();
  });

  it("ui_entity_apply walks entity pages when entityIds are omitted", async () => {
    mockSearchQuery
      .mockResolvedValueOnce({
        assets: [],
        next_cursor: "page-2",
        total_count: 1,
        is_global_search: true
      })
      .mockResolvedValueOnce({
        assets: [mockAsset],
        next_cursor: null,
        total_count: 1,
        is_global_search: true
      });

    const result = (await FrontendToolRegistry.call(
      "ui_entity_apply",
      { text: "Mara walks" },
      "call_2",
      noopCtx
    )) as { prompt: string; referenceAssetIds: string[] };

    expect(result.prompt).toContain("a tall woman with red hair");
    expect(result.referenceAssetIds).toEqual(["asset-1"]);
    expect(mockSearchQuery).toHaveBeenCalledTimes(2);
  });
});
