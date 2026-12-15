import { createStore, useStore, type StoreApi } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import {
  createContext,
  createElement,
  useContext,
  type ReactNode
} from "react";
import { Asset, AssetWithPath } from "./ApiTypes";
import { SizeFilterKey, TypeFilterKey } from "../utils/formatUtils";

interface AssetGridState {
  assetItemSize: number;
  assetSearchTerm: string | null;
  sizeFilter: SizeFilterKey;
  typeFilter: TypeFilterKey;
  viewMode: "grid" | "list";
  currentAudioAsset: Asset | null;
  deleteDialogOpen: boolean;
  renameDialogOpen: boolean;
  filteredAssets: Asset[];
  handleDeselectAssets: () => void;
  handleSelectAllAssets: () => void;
  openAsset: Asset | null;
  searchTerm: string;
  selectedAssetIds: string[];
  selectedAssets: Asset[];
  setAssetItemSize: (size: number) => void;
  setAssetSearchTerm: (term: string) => void;
  setSizeFilter: (filter: SizeFilterKey) => void;
  setTypeFilter: (filter: TypeFilterKey) => void;
  setViewMode: (mode: "grid" | "list") => void;
  setCurrentAudioAsset: (asset: Asset | null) => void;
  setDeleteDialogOpen: (open: boolean) => void;
  setFilteredAssets: (assets: Asset[]) => void;
  setOpenAsset: (asset: Asset | null) => void;
  setRenameDialogOpen: (open: boolean) => void;
  setSearchTerm: (term: string) => void;
  setSelectedAssetIds: (assetIds: string[]) => void;
  setSelectedAssets: (assets: Asset[]) => void;



  /** Type groups the user collapsed in the grid and list views. */
  collapsedAssetGroups: string[];
  toggleAssetGroupCollapsed: (group: string) => void;
  setCollapsedAssetGroups: (groups: string[]) => void;

  isRenaming: string | null;
  setIsRenaming: (isRenaming: string | null) => void;

  // Image comparison
  compareAssets: [Asset, Asset] | null;
  openCompareView: (a: Asset, b: Asset) => void;
  closeCompareView: () => void;

  // "Transform with workflow" dialog
  transformAsset: Asset | null;
  openTransformDialog: (asset: Asset) => void;
  closeTransformDialog: () => void;

  // Global search properties
  globalSearchResults: AssetWithPath[];
  isGlobalSearchActive: boolean;
  globalSearchQuery: string;
  isGlobalSearchMode: boolean;

  // Global search actions
  setGlobalSearchResults: (results: AssetWithPath[]) => void;
  setIsGlobalSearchActive: (active: boolean) => void;
  setGlobalSearchQuery: (query: string) => void;
  setIsGlobalSearchMode: (mode: boolean) => void;

  /** Project whose selection state this explorer currently represents. */
  scopeProjectId: string | null;
  resetForProject: (projectId: string) => void;
  /**
   * Project the explorer lists instead of the workspace's active project.
   * Null follows the active project, {@link ALL_PROJECTS} lists every project.
   */
  projectFilter: string | null;
  setProjectFilter: (projectId: string | null) => void;

  /** Show only starred assets. */
  favoritesOnly: boolean;
  setFavoritesOnly: (favoritesOnly: boolean) => void;
  /** Model id from the asset's generation metadata; null shows every asset. */
  modelFilter: string | null;
  setModelFilter: (model: string | null) => void;
}

export type AssetGridStoreApi = StoreApi<AssetGridState>;

const PERSIST_VERSION = 1;

/** {@link AssetGridState.projectFilter} value that lists every project. */
export const ALL_PROJECTS = "*all";

const RESET_SCOPE_STATE = {
  assetSearchTerm: null,
  currentAudioAsset: null,
  filteredAssets: [] as Asset[],
  globalSearchResults: [] as AssetWithPath[],
  globalSearchQuery: "",
  isGlobalSearchActive: false,
  isGlobalSearchMode: false,
  openAsset: null,
  selectedAssetIds: [] as string[],
  selectedAssets: [] as Asset[],
  compareAssets: null as [Asset, Asset] | null,
  transformAsset: null as Asset | null,
  isRenaming: null as string | null,
  deleteDialogOpen: false,
  renameDialogOpen: false,
  favoritesOnly: false,
  modelFilter: null as string | null
};

/**
 * Build a fresh AssetGrid store bound to its own persistence key. Each surface
 * that wants independent state (selection, filters, view
 * mode) gets its own instance; `persistName` keeps their persisted display
 * prefs from colliding in localStorage.
 */
const createAssetGridStore = (
  persistName: string
): AssetGridStoreApi =>
  createStore<AssetGridState>()(
    persist(
      (set, get) => ({
  assetItemSize: 2,
  sizeFilter: "all",
  typeFilter: "all",
  viewMode: "grid",
  deleteDialogOpen: false,
  filteredAssets: [],
  openAsset: null,
  renameDialogOpen: false,
  searchTerm: "",
  selectedAssetIds: [],
  selectedAssets: [],
  setAssetItemSize: (size) => set({ assetItemSize: size }),
  setDeleteDialogOpen: (open) => set({ deleteDialogOpen: open }),
  setFilteredAssets: (assets) => set({ filteredAssets: assets }),
  setOpenAsset: (asset) => set({ openAsset: asset }),
  setRenameDialogOpen: (open) => set({ renameDialogOpen: open }),
  setSearchTerm: (term) => set({ searchTerm: term }),

  assetSearchTerm: null,
  setAssetSearchTerm: (term: string) => set({ assetSearchTerm: term }),
  setSizeFilter: (filter: SizeFilterKey) => set({ sizeFilter: filter }),
  setTypeFilter: (filter: TypeFilterKey) => set({ typeFilter: filter }),
  setViewMode: (mode: "grid" | "list") => set({ viewMode: mode }),

  // AUDIO ASSET
  currentAudioAsset: null,
  setCurrentAudioAsset: (asset) => set({ currentAudioAsset: asset }),

  handleSelectAllAssets: () => {
    const {
      filteredAssets,
      globalSearchResults,
      isGlobalSearchMode,
      isGlobalSearchActive
    } = get();
    const selectableAssets =
      isGlobalSearchMode && isGlobalSearchActive
        ? globalSearchResults
        : filteredAssets;
    set({
      selectedAssetIds: selectableAssets.map((asset) => asset.id),
      selectedAssets: selectableAssets
    });
  },

  handleDeselectAssets: () => set({ selectedAssetIds: [], selectedAssets: [] }),
  setSelectedAssetIds: (ids) => {
    // Keep `selectedAssets` in sync so the two can't desync: resolve each id
    // against the asset lists available in the store, falling back to the
    // previous selection for ids whose assets aren't in the current view.
    const { filteredAssets, globalSearchResults, selectedAssets } = get();
    const byId = new Map<string, Asset>();
    for (const asset of selectedAssets) {
      byId.set(asset.id, asset);
    }
    for (const asset of globalSearchResults) {
      byId.set(asset.id, asset);
    }
    for (const asset of filteredAssets) {
      byId.set(asset.id, asset);
    }
    set({
      selectedAssetIds: ids,
      selectedAssets: ids
        .map((id) => byId.get(id))
        .filter((asset): asset is Asset => asset !== undefined)
    });
  },
  setSelectedAssets: (assets) => {
    set({ selectedAssets: assets });
  },


  collapsedAssetGroups: [],
  toggleAssetGroupCollapsed: (group) =>
    set((state) => ({
      collapsedAssetGroups: state.collapsedAssetGroups.includes(group)
        ? state.collapsedAssetGroups.filter((g) => g !== group)
        : [...state.collapsedAssetGroups, group]
    })),
  setCollapsedAssetGroups: (groups) => set({ collapsedAssetGroups: groups }),
  isRenaming: null,
  setIsRenaming: (isRenaming) => set({ isRenaming }),

  // Image comparison
  compareAssets: null,
  openCompareView: (a, b) => set({ compareAssets: [a, b] }),
  closeCompareView: () => set({ compareAssets: null }),

  transformAsset: null,
  openTransformDialog: (asset) => set({ transformAsset: asset }),
  closeTransformDialog: () => set({ transformAsset: null }),

  // Global search initial state
  globalSearchResults: [],
  isGlobalSearchActive: false,
  globalSearchQuery: "",
  isGlobalSearchMode: false,

  // Global search actions
  setGlobalSearchResults: (results) => set({ globalSearchResults: results }),
  setIsGlobalSearchActive: (active) => set({ isGlobalSearchActive: active }),
  setGlobalSearchQuery: (query) => set({ globalSearchQuery: query }),
  setIsGlobalSearchMode: (mode) => set({ isGlobalSearchMode: mode }),

  scopeProjectId: null,
  resetForProject: (projectId) =>
    set((state) =>
      state.scopeProjectId === projectId
        ? state
        : {
            ...RESET_SCOPE_STATE,
            scopeProjectId: projectId
          }
    ),
  projectFilter: null,
  setProjectFilter: (projectId) => set({ projectFilter: projectId }),

  favoritesOnly: false,
  setFavoritesOnly: (favoritesOnly) => set({ favoritesOnly }),
  modelFilter: null,
  setModelFilter: (model) => set({ modelFilter: model })
}),
      {
        name: persistName,
        version: PERSIST_VERSION,
        storage: createJSONStorage(() => localStorage),
        partialize: (state) => ({
          collapsedAssetGroups: state.collapsedAssetGroups,
          viewMode: state.viewMode,
          typeFilter: state.typeFilter,
          sizeFilter: state.sizeFilter,
          assetItemSize: state.assetItemSize
        })
      }
    )
  );

// Stores are cached by key at module scope so each surface keeps a stable,
// independent instance across mounts — switching left-panel tabs unmounts and
// remounts the panel, and we don't want that to reset selection and filters.
const storeCache = new Map<string, AssetGridStoreApi>();
const getOrCreateStore = (key: string): AssetGridStoreApi => {
  let store = storeCache.get(key);
  if (!store) {
    store = createAssetGridStore(key);
    storeCache.set(key, store);
  }
  return store;
};

// The app-wide singleton. Cross-cutting consumers (property widgets, clipboard
// and drag handlers, output renderer, the fullscreen assets page) and every
// static `useAssetGridStore.getState()` caller resolve to this instance. The
// scoped left-panel surfaces override it via AssetGridStoreProvider.
const SINGLETON_ASSET_GRID_STORE_KEY = "asset-grid-storage";
const singletonStore = getOrCreateStore(SINGLETON_ASSET_GRID_STORE_KEY);

// The sidebar Library panel (PanelLeft).
export const LIBRARY_ASSET_GRID_STORE_KEY = "asset-grid-storage:library";

const libraryStore = getOrCreateStore(LIBRARY_ASSET_GRID_STORE_KEY);

/**
 * Copy the Library sidebar's active filters and view mode into the fullscreen
 * explorer store so expanding Library into a full tab keeps the user's view.
 */
export const syncLibraryFiltersToFullscreen = (): void => {
  const source = libraryStore.getState();
  const target = singletonStore.getState();
  if (source.scopeProjectId !== null) {
    target.resetForProject(source.scopeProjectId);
  } else if (
    target.scopeProjectId !== null ||
    target.projectFilter !== source.projectFilter
  ) {
    singletonStore.setState({
      ...RESET_SCOPE_STATE,
      scopeProjectId: null
    });
  }
  const hasScopedGlobalSearch =
    source.isGlobalSearchMode && source.isGlobalSearchActive;
  singletonStore.setState({
    projectFilter: source.projectFilter,
    typeFilter: source.typeFilter,
    sizeFilter: source.sizeFilter,
    viewMode: source.viewMode,
    searchTerm: source.searchTerm,
    assetSearchTerm: source.assetSearchTerm,
    favoritesOnly: source.favoritesOnly,
    modelFilter: source.modelFilter,
    isGlobalSearchMode: hasScopedGlobalSearch
      ? source.isGlobalSearchMode
      : false,
    isGlobalSearchActive: hasScopedGlobalSearch
      ? source.isGlobalSearchActive
      : false,
    globalSearchQuery: hasScopedGlobalSearch ? source.globalSearchQuery : "",
    globalSearchResults: hasScopedGlobalSearch ? source.globalSearchResults : []
  });
};

/**
 * Legacy alias for the retired `"assets"` sidebar explorer. Both `"assets"` and
 * `"library"` now resolve to the single Library explorer store.
 */
export const ASSETS_ASSET_GRID_STORE_KEY = LIBRARY_ASSET_GRID_STORE_KEY;

export const useAssetsSelectedAsset = (): Asset | null =>
  useStore(libraryStore, (state) => state.selectedAssets.at(-1) ?? null);

export const useLibrarySelectedAsset = (): Asset | null =>
  useStore(libraryStore, (state) => state.selectedAssets.at(-1) ?? null);

export const getSelectedAssetForExplorer = (
  _explorer: "assets" | "library" = "library"
): Asset | null => libraryStore.getState().selectedAssets.at(-1) ?? null;

/**
 * Select `asset` in the Library sidebar explorer, the way Premiere's Reveal
 * in Project finds a clip's media in its bin.
 */
export const revealAssetInExplorer = (
  asset: Asset,
  _explorer: "assets" | "library" = "library"
): void => {
  libraryStore.setState({
    selectedAssets: [asset],
    selectedAssetIds: [asset.id]
  });
};

const AssetGridStoreContext =
  createContext<AssetGridStoreApi>(singletonStore);

/**
 * Provide a scoped AssetGrid store to a subtree. Everything below that reads via
 * the `useAssetGridStore` hook or `useAssetGridStoreApi()` gets this instance
 * instead of the singleton, so sibling surfaces stay independent.
 */
export const AssetGridStoreProvider = ({
  persistKey,
  children
}: {
  persistKey: string;
  children: ReactNode;
}): ReactNode =>
  createElement(
    AssetGridStoreContext.Provider,
    { value: getOrCreateStore(persistKey) },
    children
  );

/** The store API for the nearest provider (or the singleton). Use when you need
 * imperative `getState()` access rather than a reactive selector. */
export const useAssetGridStoreApi = (): AssetGridStoreApi =>
  useContext(AssetGridStoreContext);

function useAssetGridStoreHook<T>(selector: (state: AssetGridState) => T): T {
  return useStore(useContext(AssetGridStoreContext), selector);
}

/**
 * Reactive selector hook, context-aware: resolves to the nearest
 * AssetGridStoreProvider's store, or the singleton when there is none. The
 * static `getState`/`setState`/`subscribe` always target the singleton (for
 * cross-cutting imperative callers and tests).
 */
export const useAssetGridStore = Object.assign(useAssetGridStoreHook, {
  getState: singletonStore.getState,
  setState: singletonStore.setState,
  subscribe: singletonStore.subscribe,
  getInitialState: singletonStore.getInitialState
});
