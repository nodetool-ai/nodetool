import { act, render, waitFor } from "@testing-library/react";
import {
  ALL_PROJECTS,
  AssetGridStoreProvider,
  ASSETS_ASSET_GRID_STORE_KEY,
  LIBRARY_ASSET_GRID_STORE_KEY,
  getSelectedAssetForExplorer,
  revealAssetInExplorer,
  syncLibraryFiltersToFullscreen,
  useAssetGridStore,
  useAssetGridStoreApi,
  type AssetGridStoreApi
} from "../AssetGridStore";
import { useEffect } from "react";
import { Asset } from "../ApiTypes";

const createMockAsset = (id: string, name: string = `Asset ${id}`): Asset => ({
  id,
  user_id: "user1",
  workflow_id: null,
  parent_id: "",
  name,
  content_type: "image/png",
  size: 1024,
  created_at: new Date().toISOString(),
  get_url: null,
  thumb_url: null,
  duration: null,
  metadata: null
});

describe("AssetGridStore", () => {
  beforeEach(() => {
    // Reset store to initial state
    useAssetGridStore.setState({
      selectedAssetIds: [],
      selectedAssets: [],
      filteredAssets: [],
      searchTerm: "",
      assetSearchTerm: null,
      viewMode: "grid",
      sizeFilter: "all",
      typeFilter: "all",
      assetItemSize: 2,
      isGlobalSearchMode: false,
      isGlobalSearchActive: false,
      globalSearchQuery: "",
      globalSearchResults: [],
      scopeProjectId: null,
      projectFilter: null,
      openAsset: null,
      currentAudioAsset: null,
      favoritesOnly: false,
      modelFilter: null
    });
  });

  it("consolidates legacy assets and library explorer aliases onto the Library store", async () => {
    const asset = createMockAsset("sidebar-video", "Beach scene");
    expect(ASSETS_ASSET_GRID_STORE_KEY).toBe(LIBRARY_ASSET_GRID_STORE_KEY);

    const SelectionWriter = () => {
      const setSelectedAssets = useAssetGridStore(
        (state) => state.setSelectedAssets
      );
      useEffect(() => setSelectedAssets([asset]), [setSelectedAssets]);
      return null;
    };

    render(
      <AssetGridStoreProvider persistKey={ASSETS_ASSET_GRID_STORE_KEY}>
        <SelectionWriter />
      </AssetGridStoreProvider>
    );

    await waitFor(() => {
      expect(getSelectedAssetForExplorer("library")).toEqual(asset);
    });
    expect(getSelectedAssetForExplorer("assets")).toEqual(asset);
  });

  it("updates both selectedAssets and selectedAssetIds in Library when revealing an asset", () => {
    const libraryRef: { current: AssetGridStoreApi | null } = { current: null };
    const CaptureLibrary = () => {
      libraryRef.current = useAssetGridStoreApi();
      return null;
    };
    const view = render(
      <AssetGridStoreProvider persistKey={LIBRARY_ASSET_GRID_STORE_KEY}>
        <CaptureLibrary />
      </AssetGridStoreProvider>
    );
    const asset = createMockAsset("revealed-clip", "Clip 1");

    act(() => {
      revealAssetInExplorer(asset, "library");
    });

    expect(libraryRef.current?.getState().selectedAssets).toEqual([asset]);
    expect(libraryRef.current?.getState().selectedAssetIds).toEqual(["revealed-clip"]);
    expect(getSelectedAssetForExplorer("library")).toEqual(asset);
    expect(getSelectedAssetForExplorer("assets")).toEqual(asset);
    view.unmount();
  });

  it("resets fullscreen selection, open asset, and global search when syncing a changed Library scope", () => {
    const libraryRef: { current: AssetGridStoreApi | null } = { current: null };
    const CaptureLibrary = () => {
      libraryRef.current = useAssetGridStoreApi();
      return null;
    };
    const view = render(
      <AssetGridStoreProvider persistKey={LIBRARY_ASSET_GRID_STORE_KEY}>
        <CaptureLibrary />
      </AssetGridStoreProvider>
    );

    const projectAAsset = createMockAsset("proj-a-1", "Project A Hero");
    const projectASearchHit = {
      ...projectAAsset,
      folder_path: "/project-a",
      folder_name: "Project A",
      folder_id: "folder-a"
    };
    const projectBSearchHit = {
      ...createMockAsset("proj-b-1", "Project B Clip"),
      folder_path: "/project-b",
      folder_name: "Project B",
      folder_id: "folder-b"
    };

    act(() => {
      useAssetGridStore.setState({
        scopeProjectId: "project-a",
        projectFilter: null,
        selectedAssetIds: [projectAAsset.id],
        selectedAssets: [projectAAsset],
        openAsset: projectAAsset,
        currentAudioAsset: projectAAsset,
        isGlobalSearchMode: true,
        isGlobalSearchActive: true,
        globalSearchQuery: "hero",
        globalSearchResults: [projectASearchHit]
      });

      libraryRef.current?.setState({
        scopeProjectId: "project-b",
        projectFilter: null,
        typeFilter: "image",
        favoritesOnly: true,
        viewMode: "list",
        searchTerm: "",
        assetSearchTerm: "poster",
        isGlobalSearchMode: false,
        isGlobalSearchActive: false,
        globalSearchQuery: "",
        globalSearchResults: []
      });

      syncLibraryFiltersToFullscreen();
    });

    const fullscreen = useAssetGridStore.getState();
    expect(fullscreen.scopeProjectId).toBe("project-b");
    expect(fullscreen.selectedAssetIds).toEqual([]);
    expect(fullscreen.selectedAssets).toEqual([]);
    expect(fullscreen.openAsset).toBeNull();
    expect(fullscreen.currentAudioAsset).toBeNull();
    expect(fullscreen.isGlobalSearchMode).toBe(false);
    expect(fullscreen.isGlobalSearchActive).toBe(false);
    expect(fullscreen.globalSearchQuery).toBe("");
    expect(fullscreen.globalSearchResults).toEqual([]);
    expect(fullscreen.typeFilter).toBe("image");
    expect(fullscreen.favoritesOnly).toBe(true);
    expect(fullscreen.viewMode).toBe("list");
    expect(fullscreen.assetSearchTerm).toBe("poster");

    // Deliberately transfers active scoped global search when Library has one.
    act(() => {
      libraryRef.current?.setState({
        scopeProjectId: ALL_PROJECTS,
        projectFilter: ALL_PROJECTS,
        isGlobalSearchMode: true,
        isGlobalSearchActive: true,
        globalSearchQuery: "clip",
        globalSearchResults: [projectBSearchHit]
      });
      syncLibraryFiltersToFullscreen();
    });

    const syncedSearch = useAssetGridStore.getState();
    expect(syncedSearch.scopeProjectId).toBe(ALL_PROJECTS);
    expect(syncedSearch.isGlobalSearchMode).toBe(true);
    expect(syncedSearch.isGlobalSearchActive).toBe(true);
    expect(syncedSearch.globalSearchQuery).toBe("clip");
    expect(syncedSearch.globalSearchResults).toEqual([projectBSearchHit]);
    view.unmount();
  });

  describe("initial state", () => {
    it("has default view settings", () => {
      const state = useAssetGridStore.getState();
      expect(state.viewMode).toBe("grid");
      expect(state.assetItemSize).toBe(2);
      expect(state.sizeFilter).toBe("all");
      expect(state.typeFilter).toBe("all");
    });

    it("has no selected assets initially", () => {
      const state = useAssetGridStore.getState();
      expect(state.selectedAssetIds).toEqual([]);
      expect(state.selectedAssets).toEqual([]);
    });

    it("has no global search active initially", () => {
      const state = useAssetGridStore.getState();
      expect(state.isGlobalSearchMode).toBe(false);
      expect(state.isGlobalSearchActive).toBe(false);
      expect(state.globalSearchQuery).toBe("");
    });
  });

  describe("view mode and settings", () => {
    it("sets view mode to list", () => {
      act(() => {
        useAssetGridStore.getState().setViewMode("list");
      });

      expect(useAssetGridStore.getState().viewMode).toBe("list");
    });

    it("sets view mode to grid", () => {
      act(() => {
        useAssetGridStore.getState().setViewMode("list");
        useAssetGridStore.getState().setViewMode("grid");
      });

      expect(useAssetGridStore.getState().viewMode).toBe("grid");
    });

    it("sets asset item size", () => {
      act(() => {
        useAssetGridStore.getState().setAssetItemSize(4);
      });

      expect(useAssetGridStore.getState().assetItemSize).toBe(4);
    });

    it("sets size filter", () => {
      act(() => {
        useAssetGridStore.getState().setSizeFilter("small");
      });

      expect(useAssetGridStore.getState().sizeFilter).toBe("small");
    });

    it("sets type filter", () => {
      act(() => {
        useAssetGridStore.getState().setTypeFilter("image");
      });

      expect(useAssetGridStore.getState().typeFilter).toBe("image");
    });

    it("resets type filter to all", () => {
      act(() => {
        useAssetGridStore.getState().setTypeFilter("video");
        useAssetGridStore.getState().setTypeFilter("all");
      });

      expect(useAssetGridStore.getState().typeFilter).toBe("all");
    });
  });

  describe("asset selection", () => {
    it("selects assets by IDs", () => {
      act(() => {
        useAssetGridStore.getState().setSelectedAssetIds(["1", "2", "3"]);
      });

      expect(useAssetGridStore.getState().selectedAssetIds).toEqual(["1", "2", "3"]);
    });

    it("sets selected assets", () => {
      const assets = [createMockAsset("1"), createMockAsset("2")];
      
      act(() => {
        useAssetGridStore.getState().setSelectedAssets(assets);
      });

      expect(useAssetGridStore.getState().selectedAssets).toEqual(assets);
    });

    it("selects all filtered assets and keeps selectedAssets in sync", () => {
      const assets = [
        createMockAsset("1"),
        createMockAsset("2"),
        createMockAsset("3")
      ];

      act(() => {
        useAssetGridStore.getState().setFilteredAssets(assets);
        useAssetGridStore.getState().handleSelectAllAssets();
      });

      expect(useAssetGridStore.getState().selectedAssetIds).toEqual(["1", "2", "3"]);
      expect(useAssetGridStore.getState().selectedAssets).toEqual(assets);
    });

    it("selects global search results when global search is active", () => {
      const filtered = [createMockAsset("filtered-1")];
      const searchHits = [
        {
          ...createMockAsset("search-1"),
          folder_path: "/hits",
          folder_name: "Hits",
          folder_id: "f-hits"
        }
      ];

      act(() => {
        useAssetGridStore.getState().setFilteredAssets(filtered);
        useAssetGridStore.getState().setIsGlobalSearchMode(true);
        useAssetGridStore.getState().setIsGlobalSearchActive(true);
        useAssetGridStore.getState().setGlobalSearchResults(searchHits);
        useAssetGridStore.getState().handleSelectAllAssets();
      });

      expect(useAssetGridStore.getState().selectedAssetIds).toEqual(["search-1"]);
      expect(useAssetGridStore.getState().selectedAssets).toEqual(searchHits);
    });

    it("deselects all assets and clears selectedAssets", () => {
      const assets = [createMockAsset("1"), createMockAsset("2")];

      act(() => {
        useAssetGridStore.getState().setFilteredAssets(assets);
        useAssetGridStore.getState().handleSelectAllAssets();
        useAssetGridStore.getState().handleDeselectAssets();
      });

      expect(useAssetGridStore.getState().selectedAssetIds).toEqual([]);
      expect(useAssetGridStore.getState().selectedAssets).toEqual([]);
    });

    it("derives selectedAssets from filteredAssets in setSelectedAssetIds", () => {
      const assets = [
        createMockAsset("1"),
        createMockAsset("2"),
        createMockAsset("3")
      ];

      act(() => {
        useAssetGridStore.getState().setFilteredAssets(assets);
        useAssetGridStore.getState().setSelectedAssetIds(["1", "3"]);
      });

      expect(useAssetGridStore.getState().selectedAssets).toEqual([
        assets[0],
        assets[2]
      ]);
    });

    it("clears selectedAssets when setSelectedAssetIds receives an empty list", () => {
      const assets = [createMockAsset("1")];

      act(() => {
        useAssetGridStore.getState().setFilteredAssets(assets);
        useAssetGridStore.getState().setSelectedAssetIds(["1"]);
        useAssetGridStore.getState().setSelectedAssetIds([]);
      });

      expect(useAssetGridStore.getState().selectedAssetIds).toEqual([]);
      expect(useAssetGridStore.getState().selectedAssets).toEqual([]);
    });
  });

  describe("search functionality", () => {
    it("sets search term", () => {
      act(() => {
        useAssetGridStore.getState().setSearchTerm("test search");
      });

      expect(useAssetGridStore.getState().searchTerm).toBe("test search");
    });

    it("sets asset search term", () => {
      act(() => {
        useAssetGridStore.getState().setAssetSearchTerm("asset search");
      });

      expect(useAssetGridStore.getState().assetSearchTerm).toBe("asset search");
    });
  });

  describe("global search", () => {
    it("activates global search mode", () => {
      act(() => {
        useAssetGridStore.getState().setIsGlobalSearchMode(true);
      });

      expect(useAssetGridStore.getState().isGlobalSearchMode).toBe(true);
    });

    it("sets global search query", () => {
      act(() => {
        useAssetGridStore.getState().setGlobalSearchQuery("global query");
      });

      expect(useAssetGridStore.getState().globalSearchQuery).toBe("global query");
    });

    it("sets global search active state", () => {
      act(() => {
        useAssetGridStore.getState().setIsGlobalSearchActive(true);
      });

      expect(useAssetGridStore.getState().isGlobalSearchActive).toBe(true);
    });

    it("sets global search results", () => {
      const results = [
        { ...createMockAsset("1"), folder_path: "/folder1", folder_name: "Folder 1", folder_id: "folder1" },
        { ...createMockAsset("2"), folder_path: "/folder2", folder_name: "Folder 2", folder_id: "folder2" }
      ];

      act(() => {
        useAssetGridStore.getState().setGlobalSearchResults(results);
      });

      expect(useAssetGridStore.getState().globalSearchResults).toEqual(results);
    });
  });

  describe("dialog states", () => {
    it("opens and closes delete dialog", () => {
      act(() => {
        useAssetGridStore.getState().setDeleteDialogOpen(true);
      });
      expect(useAssetGridStore.getState().deleteDialogOpen).toBe(true);

      act(() => {
        useAssetGridStore.getState().setDeleteDialogOpen(false);
      });
      expect(useAssetGridStore.getState().deleteDialogOpen).toBe(false);
    });

    it("opens and closes rename dialog", () => {
      act(() => {
        useAssetGridStore.getState().setRenameDialogOpen(true);
      });
      expect(useAssetGridStore.getState().renameDialogOpen).toBe(true);

      act(() => {
        useAssetGridStore.getState().setRenameDialogOpen(false);
      });
      expect(useAssetGridStore.getState().renameDialogOpen).toBe(false);
    });
  });

  describe("current audio asset", () => {
    it("sets current audio asset", () => {
      const audioAsset = createMockAsset("audio1", "Audio File");
      
      act(() => {
        useAssetGridStore.getState().setCurrentAudioAsset(audioAsset);
      });

      expect(useAssetGridStore.getState().currentAudioAsset).toEqual(audioAsset);
    });

    it("clears current audio asset", () => {
      act(() => {
        useAssetGridStore.getState().setCurrentAudioAsset(createMockAsset("audio1"));
        useAssetGridStore.getState().setCurrentAudioAsset(null);
      });

      expect(useAssetGridStore.getState().currentAudioAsset).toBeNull();
    });
  });

  describe("renaming state", () => {
    it("sets is renaming to asset ID", () => {
      act(() => {
        useAssetGridStore.getState().setIsRenaming("asset1");
      });

      expect(useAssetGridStore.getState().isRenaming).toBe("asset1");
    });

    it("clears is renaming", () => {
      act(() => {
        useAssetGridStore.getState().setIsRenaming("asset1");
        useAssetGridStore.getState().setIsRenaming(null);
      });

      expect(useAssetGridStore.getState().isRenaming).toBeNull();
    });
  });
});
