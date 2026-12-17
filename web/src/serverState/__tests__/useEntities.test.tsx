/**
 * Entity tagging across projects. The library holds one asset pool; filing an
 * entity under a project is a membership write, so the read that precedes it
 * must find the asset wherever it currently lives.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

jest.mock("../../trpc/client", () => ({
  trpcClient: {
    assets: {
      get: { query: jest.fn() },
      update: { mutate: jest.fn() },
      search: { query: jest.fn() }
    },
    projects: {
      assignDocument: { mutate: jest.fn() }
    }
  }
}));

let activeProjectId: string | null = "project-a";
const mockSetTitle = jest.fn();
const mockCloseTab = jest.fn();
jest.mock("../../stores/WorkspaceTabsStore", () => ({
  LOOSE_PROJECT_ID: "default",
  tabId: (type: string, ref: string) => `${type}:${ref}`,
  useWorkspaceTabsStore: Object.assign(
    <T,>(selector: (s: { activeProjectId: string | null }) => T): T =>
      selector({ activeProjectId }),
    {
      getState: () => ({
        activeProjectId,
        setTitle: mockSetTitle,
        closeTab: mockCloseTab
      })
    }
  )
}));

import type { Asset } from "../../stores/ApiTypes";
import { asMock } from "../../test-utils/doubles";
import { trpcClient } from "../../trpc/client";
import {
  assetToEntity,
  fetchEntitiesByIds,
  fetchProjectEntities,
  useDeleteEntity,
  useEntities,
  useSaveEntity
} from "../useEntities";

const getQuery = asMock(trpcClient.assets.get.query);
const updateMutate = asMock(trpcClient.assets.update.mutate);
const assignDocument = asMock(trpcClient.projects.assignDocument.mutate);
const searchQuery = asMock(trpcClient.assets.search.query);

const asset = {
  id: "6b3cf9b582a144a58464b510a3fd934a",
  user_id: "u1",
  name: "Untitled.png",
  content_type: "image/png",
  parent_id: "u1",
  project_id: "default",
  metadata: null,
  created_at: "2026-09-19T00:00:00Z"
};

/** The server scopes `assets.get` to a project when the input names one. */
const serverGet = ({
  id,
  project_id
}: {
  id: string;
  project_id?: string;
}): Promise<typeof asset> => {
  if (id !== asset.id) {
    return Promise.reject(new Error("Asset not found"));
  }
  if (project_id !== undefined && project_id !== asset.project_id) {
    return Promise.reject(new Error("Asset not found"));
  }
  return Promise.resolve(asset);
};

const wrapper = ({ children }: { children: ReactNode }) => {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false }
    }
  });
  return (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
};

beforeEach(() => {
  jest.clearAllMocks();
  activeProjectId = "project-a";
  getQuery.mockImplementation(serverGet);
  updateMutate.mockImplementation(
    ({ id, metadata }: { id: string; metadata: Record<string, unknown> }) =>
      Promise.resolve({ ...asset, id, metadata })
  );
  assignDocument.mockResolvedValue({ ok: true });
});

describe("useEntities", () => {
  const entityAsset = (id: string, name: string) => ({
    ...asset,
    id,
    project_id: "project-a",
    metadata: {
      nodetool_entity: { kind: "character", name, descriptor: `${name}.` }
    }
  });

  it("asks only for entity rows and reads every page with abort signal", async () => {
    searchQuery
      .mockResolvedValueOnce({
        assets: [entityAsset("a".repeat(32), "Ada")],
        next_cursor: "200"
      })
      .mockResolvedValueOnce({
        assets: [entityAsset("b".repeat(32), "Bo")],
        next_cursor: null
      });

    const { result } = renderHook(() => useEntities("project-a"), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.map((entity) => entity.name)).toEqual([
      "Ada",
      "Bo"
    ]);
    expect(searchQuery).toHaveBeenNthCalledWith(
      1,
      {
        query: "",
        kind: "entity",
        page_size: 200,
        project_id: "project-a"
      },
      { signal: expect.any(AbortSignal) }
    );
    expect(searchQuery).toHaveBeenNthCalledWith(
      2,
      {
        query: "",
        kind: "entity",
        page_size: 200,
        project_id: "project-a",
        cursor: "200"
      },
      { signal: expect.any(AbortSignal) }
    );
  });

  it("follows cursors past 10 pages without truncating at 2,000 entities", async () => {
    for (let page = 0; page < 12; page += 1) {
      const id = page.toString(16).padStart(32, "0");
      searchQuery.mockResolvedValueOnce({
        assets: [entityAsset(id, `Entity ${page}`)],
        next_cursor: page < 11 ? `cursor-${page + 1}` : null
      });
    }

    const { result } = renderHook(() => useEntities("project-a"), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toHaveLength(12);
    expect(result.current.data?.[11].name).toBe("Entity 11");
    expect(searchQuery).toHaveBeenCalledTimes(12);
  });

  it("stops on a repeated cursor and deduplicates entities across pages", async () => {
    const idA = "a".repeat(32);
    const idB = "b".repeat(32);
    searchQuery
      .mockResolvedValueOnce({
        assets: [entityAsset(idA, "Ada"), entityAsset(idB, "Bo")],
        next_cursor: "cursor-1"
      })
      .mockResolvedValueOnce({
        assets: [entityAsset(idB, "Bo")],
        next_cursor: "cursor-1"
      });

    const entities = await fetchProjectEntities("project-a");

    expect(entities.map((entity) => entity.id)).toEqual([idA, idB]);
    expect(searchQuery).toHaveBeenCalledTimes(2);
  });

  it("stops fetching subsequent pages when aborted", async () => {
    const controller = new AbortController();
    searchQuery.mockImplementationOnce(
      async (_input: unknown, opts?: { signal?: AbortSignal }) => {
        expect(opts?.signal).toBe(controller.signal);
        controller.abort(new Error("cancelled"));
        return {
          assets: [entityAsset("a".repeat(32), "Ada")],
          next_cursor: "cursor-2"
        };
      }
    );

    await expect(
      fetchProjectEntities("project-a", { signal: controller.signal })
    ).rejects.toThrow("cancelled");
    expect(searchQuery).toHaveBeenCalledTimes(1);
  });

  it("resolves explicit entity ids directly and skips missing ones", async () => {
    const idA = "a".repeat(32);
    const missing = "f".repeat(32);
    getQuery.mockImplementation(async ({ id }: { id: string }) => {
      if (id === idA) {
        return entityAsset(idA, "Ada");
      }
      throw new Error("Asset not found");
    });

    const resolved = await fetchEntitiesByIds([idA, missing, idA]);

    expect(resolved.map((entity) => entity.id)).toEqual([idA]);
    expect(getQuery).toHaveBeenCalledTimes(2);
  });
});

describe("useSaveEntity", () => {
  it("tags an asset that is not yet in the destination project", async () => {
    const { result } = renderHook(() => useSaveEntity(), { wrapper });

    const entity = await result.current.mutateAsync({
      assetId: asset.id,
      createOnly: true,
      projectId: "project-a",
      kind: "character",
      name: "Ada",
      descriptor: "A tinkerer in a brass coat."
    });

    expect(entity?.id).toBe(asset.id);
    expect(entity?.project_id).toBe("project-a");
    expect(assignDocument).toHaveBeenCalledWith({
      projectId: "project-a",
      type: "entity",
      ref: asset.id
    });
  });

  it("undoes a create whose project filing failed, so a retry succeeds", async () => {
    let stored: Record<string, unknown> | null = null;
    getQuery.mockImplementation(async () => ({ ...asset, metadata: stored }));
    updateMutate.mockImplementation(
      async ({ metadata }: { metadata: Record<string, unknown> }) => {
        stored = metadata;
        return { ...asset, metadata };
      }
    );
    assignDocument.mockRejectedValueOnce(new Error("Project not found"));
    const { result } = renderHook(() => useSaveEntity(), { wrapper });
    const input = {
      assetId: asset.id,
      createOnly: true,
      projectId: "project-a",
      kind: "character" as const,
      name: "Ada",
      descriptor: "A tinkerer in a brass coat."
    };

    await expect(result.current.mutateAsync(input)).rejects.toThrow(
      "Project not found"
    );
    const entity = await result.current.mutateAsync(input);

    expect(entity?.name).toBe("Ada");
    expect(entity?.project_id).toBe("project-a");
  });
});

describe("useDeleteEntity", () => {
  it("untags an entity that lives outside the active project", async () => {
    const { result } = renderHook(() => useDeleteEntity(), { wrapper });

    await result.current.mutateAsync(asset.id);

    await waitFor(() => expect(updateMutate).toHaveBeenCalled());
    expect(updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: asset.id })
    );
  });
});

describe("assetToEntity", () => {
  const preset = {
    kind: "style",
    name: "Flat / Vector",
    descriptor: "flat shapes",
    system: true,
    preset_id: "flat-vector",
    thumbnail: "package://nodetool-base/styles/flat-vector.jpg"
  };
  const withMarker = (marker: Record<string, unknown>): Asset => ({
    ...asset,
    workflow_id: null,
    get_url: null,
    thumb_url: null,
    metadata: { nodetool_entity: marker }
  });

  it("shows a system preset's package thumbnail, not its empty marker asset", () => {
    expect(assetToEntity(withMarker(preset))?.reference_images).toEqual([
      { type: "image", uri: "package://nodetool-base/styles/flat-vector.jpg" }
    ]);
  });

  it("prefers a swapped picture over the thumbnail", () => {
    expect(
      assetToEntity(withMarker({ ...preset, reference_asset_id: "a9" }))
        ?.reference_images?.[0]?.asset_id
    ).toBe("a9");
  });

  it("ignores a thumbnail on an ordinary entity or one that is not a package URI", () => {
    const { system: _system, ...ordinary } = preset;
    for (const marker of [
      ordinary,
      { ...preset, thumbnail: "https://example.com/a.jpg" }
    ]) {
      expect(assetToEntity(withMarker(marker))?.reference_images?.[0]).toEqual(
        expect.objectContaining({ asset_id: asset.id })
      );
    }
  });
});
