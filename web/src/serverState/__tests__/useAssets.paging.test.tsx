import React from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ASSET_PAGE_SIZE, useAssets } from "../useAssets";
import type { Asset } from "../../stores/ApiTypes";

const mockLoad = jest.fn();
const mockListQuery = jest.fn();

const gridState = {
  assetSearchTerm: "",
  sizeFilter: "all",
  typeFilter: "all",
  workflowFilter: null as string | null,
  favoritesOnly: false,
  modelFilter: null,
  scopeProjectId: "project-1" as string | null,
  resetForProject: jest.fn()
};

jest.mock("../../stores/useAuth", () => ({
  __esModule: true,
  default: (selector: (state: unknown) => unknown) =>
    selector({ user: { id: "user-1" } })
}));

jest.mock("../../stores/AssetStore", () => ({
  useAssetStore: (selector: (state: unknown) => unknown) =>
    selector({ load: mockLoad, update: jest.fn(), delete: jest.fn() })
}));

jest.mock("../../stores/SettingsStore", () => ({
  useSettingsStore: (selector: (state: unknown) => unknown) =>
    selector({ settings: { assetsOrder: "date" } })
}));

jest.mock("../../stores/AssetGridStore", () => ({
  useAssetGridStore: (selector: (state: unknown) => unknown) =>
    selector(gridState)
}));

jest.mock("../../stores/NotificationStore", () => ({
  useNotificationStore: (selector: (state: unknown) => unknown) =>
    selector({ addNotification: jest.fn() })
}));

jest.mock("../../hooks/assets/useAssetProjectScope", () => ({
  useAssetProjectScope: () => ({
    projectId: "project-1",
    scopeKey: "project-1",
    activeProjectId: "project-1"
  })
}));

jest.mock("../../trpc/client", () => ({
  trpcClient: {
    assets: { list: { query: (...args: unknown[]) => mockListQuery(...args) } }
  }
}));

jest.mock("../../utils/normalizeAsset", () => ({
  normalizeAssetList: (assets: unknown[]) => assets
}));

const asset = (id: string, created_at: string): Asset =>
  ({
    id,
    user_id: "user-1",
    parent_id: "user-1",
    workflow_id: null,
    name: `${id}.png`,
    content_type: "image/png",
    created_at,
    get_url: null,
    thumb_url: null
  }) as Asset;

const wrapper = ({ children }: { children: React.ReactNode }) => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } }
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
};

describe("useAssets paging", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    gridState.workflowFilter = null;
    gridState.favoritesOnly = false;
  });

  it("shows the first page, then loads the remaining pages behind it", async () => {
    let releaseSecond: () => void = () => {};
    const secondPage = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    mockLoad.mockImplementation(async (query: { cursor?: string }) => {
      if (query.cursor === undefined) {
        return { assets: [asset("new", "2026-02-01")], next: "c1" };
      }
      await secondPage;
      return { assets: [asset("old", "2026-01-01")], next: null };
    });

    const { result } = renderHook(() => useAssets(), { wrapper });

    await waitFor(() =>
      expect(result.current.folderFiles.map((a) => a.id)).toEqual(["new"])
    );
    expect(result.current.isLoading).toBe(false);
    expect(result.current.isLoadingMore).toBe(true);

    releaseSecond();
    await waitFor(() =>
      expect(result.current.folderFiles.map((a) => a.id)).toEqual([
        "new",
        "old"
      ])
    );
    expect(result.current.isLoadingMore).toBe(false);
    expect(mockLoad).toHaveBeenCalledTimes(2);
    expect(mockLoad).toHaveBeenNthCalledWith(1, {
      parent_id: "user-1",
      recursive: true,
      page_size: ASSET_PAGE_SIZE,
      project_id: "project-1"
    });
    expect(mockLoad).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ cursor: "c1", page_size: ASSET_PAGE_SIZE })
    );
  });

  it("stops after a failed page and keeps the pages it has", async () => {
    mockLoad.mockImplementation(async (query: { cursor?: string }) => {
      if (query.cursor === undefined) {
        return { assets: [asset("new", "2026-02-01")], next: "c1" };
      }
      throw new Error("boom");
    });

    const { result } = renderHook(() => useAssets(), { wrapper });

    await waitFor(() => expect(mockLoad).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.isLoadingMore).toBe(false));
    expect(result.current.folderFiles.map((a) => a.id)).toEqual(["new"]);
    expect(mockLoad).toHaveBeenCalledTimes(2);
  });

  it("pages the favorites listing through assets.list", async () => {
    gridState.favoritesOnly = true;
    mockListQuery.mockImplementation(async (input: { cursor?: string }) =>
      input.cursor === undefined
        ? { assets: [asset("a", "2026-02-01")], next: "a" }
        : { assets: [asset("b", "2026-01-01")], next: null }
    );

    const { result } = renderHook(() => useAssets(), { wrapper });

    await waitFor(() =>
      expect(result.current.folderFiles.map((a) => a.id)).toEqual(["a", "b"])
    );
    expect(mockListQuery).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        favorite: true,
        project_id: "project-1",
        page_size: ASSET_PAGE_SIZE
      })
    );
    expect(mockListQuery).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ cursor: "a" })
    );
    expect(mockLoad).not.toHaveBeenCalled();
  });
});
