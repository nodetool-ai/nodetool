import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore
} from "react";
import { useAssetStore } from "../stores/AssetStore";
import * as AssetGridStoreModule from "../stores/AssetGridStore";
import { AssetSearchResult } from "../stores/ApiTypes";
import { useAssetProjectScope } from "../hooks/assets/useAssetProjectScope";

export const GLOBAL_SEARCH_PAGE_SIZE = 100;

export interface GlobalSearchPaginationState {
  query: string;
  scopeKey: string;
  nextCursor: string | null;
  totalCount: number | null;
  isSearching: boolean;
  isLoadingMore: boolean;
}

const EMPTY_PAGINATION: GlobalSearchPaginationState = {
  query: "",
  scopeKey: "",
  nextCursor: null,
  totalCount: null,
  isSearching: false,
  isLoadingMore: false
};

interface PaginationStore {
  state: GlobalSearchPaginationState;
  listeners: Set<() => void>;
}

interface FallbackStoreKey {
  readonly fallback: true;
}

type PaginationStoreKey =
  | AssetGridStoreModule.AssetGridStoreApi
  | FallbackStoreKey;

const paginationStores = new WeakMap<PaginationStoreKey, PaginationStore>();
const DEFAULT_STORE_KEY: FallbackStoreKey = { fallback: true };

const getPaginationStore = (key: PaginationStoreKey): PaginationStore => {
  let store = paginationStores.get(key);
  if (!store) {
    store = { state: EMPTY_PAGINATION, listeners: new Set() };
    paginationStores.set(key, store);
  }
  return store;
};

const updatePaginationStore = (
  key: PaginationStoreKey,
  updater: (prev: GlobalSearchPaginationState) => GlobalSearchPaginationState
): void => {
  const store = getPaginationStore(key);
  const next = updater(store.state);
  if (next === store.state) {
    return;
  }
  store.state = next;
  for (const listener of store.listeners) {
    listener();
  }
};

// Keep hook call unconditional: tests that mock AssetGridStore without
// `useAssetGridStoreApi` fall back cleanly to the module-level key.
const useGridStoreKey: () => PaginationStoreKey =
  typeof (
    AssetGridStoreModule as {
      useAssetGridStoreApi?: () => PaginationStoreKey;
    }
  ).useAssetGridStoreApi === "function"
    ? (
        AssetGridStoreModule as {
          useAssetGridStoreApi: () => PaginationStoreKey;
        }
      ).useAssetGridStoreApi
    : () => DEFAULT_STORE_KEY;

export const useAssetSearch = () => {
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const projectAbortControllerRef = useRef(new AbortController());
  const latestRequestIdRef = useRef(0);
  const search = useAssetStore((state) => state.search);
  const { projectId, scopeKey } = useAssetProjectScope();
  const storeKey = useGridStoreKey();

  const pagination = useSyncExternalStore(
    useCallback(
      (listener: () => void) => {
        const store = getPaginationStore(storeKey);
        store.listeners.add(listener);
        return () => {
          store.listeners.delete(listener);
        };
      },
      [storeKey]
    ),
    () => getPaginationStore(storeKey).state,
    () => EMPTY_PAGINATION
  );

  useEffect(() => {
    const abortController = new AbortController();
    projectAbortControllerRef.current.abort();
    projectAbortControllerRef.current = abortController;
    updatePaginationStore(storeKey, (prev) =>
      prev.scopeKey && prev.scopeKey !== scopeKey ? EMPTY_PAGINATION : prev
    );
    return () => abortController.abort();
  }, [projectId, scopeKey, storeKey]);

  const setGlobalSearchPagination = useCallback(
    (update: {
      query: string;
      nextCursor: string | null;
      totalCount: number | null;
    }) => {
      updatePaginationStore(storeKey, (prev) => ({
        ...prev,
        query: update.query,
        scopeKey,
        nextCursor: update.nextCursor,
        totalCount: update.totalCount,
        isLoadingMore: false
      }));
    },
    [scopeKey, storeKey]
  );

  const setGlobalSearchSearching = useCallback(
    (searching: boolean) => {
      updatePaginationStore(storeKey, (prev) =>
        prev.isSearching === searching
          ? prev
          : { ...prev, isSearching: searching }
      );
    },
    [storeKey]
  );

  const setGlobalSearchLoadingMore = useCallback(
    (loadingMore: boolean) => {
      updatePaginationStore(storeKey, (prev) =>
        prev.isLoadingMore === loadingMore
          ? prev
          : { ...prev, isLoadingMore: loadingMore }
      );
    },
    [storeKey]
  );

  const clearGlobalSearchPagination = useCallback(() => {
    updatePaginationStore(storeKey, () => EMPTY_PAGINATION);
  }, [storeKey]);

  const searchAssets = useCallback(
    async (
      query: string,
      contentType?: string,
      pageSize: number = GLOBAL_SEARCH_PAGE_SIZE,
      cursor?: string,
      signal?: AbortSignal
    ): Promise<AssetSearchResult | null> => {
      if (query.trim().length < 2) {
        setSearchError("Search query must be at least 2 characters long");
        return null;
      }

      const projectSignal = projectAbortControllerRef.current.signal;
      const requestSignal = signal
        ? AbortSignal.any([signal, projectSignal])
        : projectSignal;
      if (requestSignal.aborted) {
        return null;
      }

      const requestId = latestRequestIdRef.current + 1;
      latestRequestIdRef.current = requestId;
      setIsSearching(true);
      setSearchError(null);

      try {
        const result = await search(
          {
            query: query.trim(),
            content_type: contentType,
            page_size: pageSize,
            cursor,
            project_id: projectId
          },
          requestSignal
        );

        if (requestSignal.aborted) {
          return null;
        }

        return result;
      } catch (error) {
        // Aborted requests are expected — surface no error
        if (requestSignal.aborted) {
          return null;
        }

        const errorMessage =
          error instanceof Error
            ? error.message
            : "An error occurred while searching assets";
        setSearchError(errorMessage);
        return null;
      } finally {
        if (latestRequestIdRef.current === requestId) {
          setIsSearching(false);
        }
      }
    },
    [projectId, search]
  );

  const clearError = useCallback(() => {
    setSearchError(null);
  }, []);

  return {
    searchAssets,
    isSearching,
    searchError,
    clearError,
    scopeKey,
    pagination,
    setGlobalSearchPagination,
    setGlobalSearchSearching,
    setGlobalSearchLoadingMore,
    clearGlobalSearchPagination
  };
};

export default useAssetSearch;
