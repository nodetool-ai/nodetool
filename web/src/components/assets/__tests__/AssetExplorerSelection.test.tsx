import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../__mocks__/themeMock";
import type { Asset } from "../../../stores/ApiTypes";
import { useAssetGridStore } from "../../../stores/AssetGridStore";
import { useSettingsStore } from "../../../stores/SettingsStore";
import { useWorkspaceTabsStore } from "../../../stores/WorkspaceTabsStore";

const mockRecursiveQuery = jest.fn();
const mockListQuery = jest.fn();
const mockShortcutCallbacks: Record<string, () => void> = {};

jest.mock("../../../trpc/client", () => ({
  trpcClient: {
    assets: {
      recursive: { query: (...args: unknown[]) => mockRecursiveQuery(...args) },
      list: { query: (...args: unknown[]) => mockListQuery(...args) }
    }
  }
}));

jest.mock("../../../stores/useAuth", () => ({
  __esModule: true,
  default: <T,>(selector: (state: { user: { id: string } }) => T) =>
    selector({ user: { id: "user-1" } })
}));

jest.mock("../../../stores/NotificationStore", () => ({
  useNotificationStore: <T,>(
    selector: (state: { addNotification: jest.Mock }) => T
  ) => selector({ addNotification: jest.fn() })
}));

jest.mock("../../../serverState/useAssetUpload", () => ({
  useAssetUpload: () => ({ uploadAsset: jest.fn(), isUploading: false })
}));

jest.mock("../../../lib/websocket/openProjectSignal", () => ({
  useOpenProjectConnection: jest.fn()
}));

jest.mock("../../../providers/ContextMenuProvider", () => ({
  ContextMenuProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  )
}));

jest.mock("../../../stores/ContextMenuStore", () => ({
  __esModule: true,
  default: <T,>(
    selector: (state: { openMenuType: null; openContextMenu: jest.Mock }) => T
  ) => selector({ openMenuType: null, openContextMenu: jest.fn() })
}));

jest.mock("../../../stores/KeyPressedStore", () => ({
  useKeyPressedStore: <T,>(
    selector: (state: { isKeyPressed: () => boolean }) => T
  ) => selector({ isKeyPressed: () => false }),
  useCombo: (
    keys: string[],
    callback: () => void,
    _preventDefault?: boolean,
    enabled?: boolean
  ) => {
    if (enabled) {
      mockShortcutCallbacks[keys.join("+")] = callback;
    }
  }
}));

jest.mock("../hooks/useClickOutsideDeselect", () => ({
  __esModule: true,
  default: jest.fn()
}));
jest.mock("../hooks/useImportModeChoice", () => ({
  useImportModeChoice: (onStart: (files: File[]) => void) => ({
    request: null,
    importFiles: onStart,
    choose: jest.fn(),
    cancel: jest.fn()
  })
}));
jest.mock("../AssetSearchInput", () => ({
  __esModule: true,
  default: () => <div data-testid="asset-search-input" />
}));
jest.mock("../AssetProjectFilter", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../StorageAnalytics", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../GlobalSearchResults", () => ({
  __esModule: true,
  default: ({ results }: { results: Asset[] }) => (
    <div data-testid="global-search-results">
      {results.map((item) => (
        <div key={item.id}>{item.name}</div>
      ))}
    </div>
  )
}));
jest.mock("../AssetItem", () => ({
  __esModule: true,
  default: ({ asset }: { asset: Asset }) => (
    <div data-testid="asset-tile">{asset.name}</div>
  )
}));
jest.mock("../AssetViewer", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../AssetDeleteConfirmation", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../AssetRenameConfirmation", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../ImageCompareDialog", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../TransformWithWorkflowDialog", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../AssetUploadOverlay", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../AssetImportDialog", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../OpenverseDialog", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../../context_menus/AssetItemContextMenu", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../../context_menus/AssetGridContextMenu", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../../audio/AudioPlayer", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../Dropzone", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>
}));
jest.mock("../../ui_primitives/PageLayout", () => ({
  PageLayout: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  )
}));
jest.mock("../../../hooks/useMediaQuery", () => ({
  __esModule: true,
  default: () => false,
  useMediaQuery: () => false
}));
jest.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 100,
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        key: index,
        index,
        start: index * 100,
        size: 100
      })),
    measure: jest.fn()
  })
}));

import AssetExplorer from "../AssetExplorer";

const makeAsset = (id: string, name: string, content_type: string): Asset => ({
  id,
  name,
  content_type,
  user_id: "user-1",
  parent_id: "user-1",
  workflow_id: null,
  size: 1024,
  created_at: "2026-12-14T00:00:00Z",
  get_url: `/assets/${id}`,
  thumb_url: null,
  duration: null,
  metadata: null
});

describe("AssetExplorer selection and scoped global search", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    for (const key of Object.keys(mockShortcutCallbacks)) {
      delete mockShortcutCallbacks[key];
    }
    useWorkspaceTabsStore.setState({
      activeProjectId: "project-a",
      personalProjectId: "personal:user-1"
    });
    useAssetGridStore.setState({
      scopeProjectId: "project-a",
      projectFilter: null,
      typeFilter: "all",
      sizeFilter: "all",
      assetSearchTerm: null,
      favoritesOnly: false,
      modelFilter: null,
      viewMode: "grid",
      selectedAssetIds: [],
      selectedAssets: [],
      openAsset: null,
      isGlobalSearchMode: false,
      isGlobalSearchActive: false,
      globalSearchQuery: "",
      globalSearchResults: []
    });
    useSettingsStore.setState((state) => ({
      ...state,
      settings: {
        ...state.settings,
        assetsOrder: "name",
        assetItemSize: 2
      }
    }));
  });

  it("Cmd+A and toolbar Select All select only filtered visible assets, never hidden types", async () => {
    const user = userEvent.setup();
    const imageAsset = makeAsset("img-1", "poster.png", "image/png");
    const videoAsset = makeAsset("vid-1", "reel.mp4", "video/mp4");
    mockRecursiveQuery.mockResolvedValue({
      assets: [imageAsset, videoAsset],
      next: null
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });

    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme={mockTheme}>
          <AssetExplorer />
        </ThemeProvider>
      </QueryClientProvider>
    );

    await screen.findByText("poster.png");
    expect(screen.getByText("reel.mp4")).toBeInTheDocument();

    // Filter to images only; video is hidden from the rendered grid.
    act(() => {
      useAssetGridStore.getState().setTypeFilter("image");
    });

    await waitFor(() => {
      expect(screen.queryByText("reel.mp4")).not.toBeInTheDocument();
    });
    expect(screen.getByText("poster.png")).toBeInTheDocument();

    // Fullscreen Cmd+A shortcut selects only the visible image.
    act(() => {
      mockShortcutCallbacks["meta+a"]?.();
    });
    expect(useAssetGridStore.getState().selectedAssetIds).toEqual(["img-1"]);
    expect(useAssetGridStore.getState().selectedAssets).toEqual([imageAsset]);

    // Clear selection, then click the toolbar Select All menu item.
    act(() => {
      useAssetGridStore.getState().handleDeselectAssets();
    });
    await user.click(screen.getByRole("button", { name: "Select all" }));

    expect(useAssetGridStore.getState().selectedAssetIds).toEqual(["img-1"]);
    expect(useAssetGridStore.getState().selectedAssets).toEqual([imageAsset]);
  });

  it("Cmd+A and toolbar Select All select active global search results when search is active", async () => {
    const user = userEvent.setup();
    const folderAsset = makeAsset("img-1", "folder-image.png", "image/png");
    const searchHit = {
      ...makeAsset("hit-1", "search-hit.png", "image/png"),
      folder_path: "/hits",
      folder_name: "Hits",
      folder_id: "folder-hits"
    };
    mockRecursiveQuery.mockResolvedValue({
      assets: [folderAsset],
      next: null
    });

    useAssetGridStore.setState({
      isGlobalSearchMode: true,
      isGlobalSearchActive: true,
      globalSearchQuery: "search-hit",
      globalSearchResults: [searchHit]
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });

    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme={mockTheme}>
          <AssetExplorer />
        </ThemeProvider>
      </QueryClientProvider>
    );

    await screen.findByText("search-hit.png");

    act(() => {
      mockShortcutCallbacks["meta+a"]?.();
    });
    expect(useAssetGridStore.getState().selectedAssetIds).toEqual(["hit-1"]);
    expect(useAssetGridStore.getState().selectedAssets).toEqual([searchHit]);

    act(() => {
      useAssetGridStore.getState().handleDeselectAssets();
    });
    await user.click(screen.getByRole("button", { name: "Select all" }));

    expect(useAssetGridStore.getState().selectedAssetIds).toEqual(["hit-1"]);
    expect(useAssetGridStore.getState().selectedAssets).toEqual([searchHit]);
  });
});
