import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../__mocks__/themeMock";
import type { Asset } from "../../../stores/ApiTypes";
import { useAssetGridStore } from "../../../stores/AssetGridStore";
import { useSettingsStore } from "../../../stores/SettingsStore";
import { useWorkspaceTabsStore } from "../../../stores/WorkspaceTabsStore";

const mockRecursiveQuery = jest.fn();
const mockListQuery = jest.fn();
let mockCurrentWorkflowId: string | null = "workflow-a";

jest.mock("../../../trpc/client", () => ({
  trpcClient: {
    assets: {
      recursive: { query: (...args: unknown[]) => mockRecursiveQuery(...args) },
      list: { query: (...args: unknown[]) => mockListQuery(...args) }
    }
  }
}));

jest.mock("../../../contexts/WorkflowManagerContext", () => ({
  useWorkflowManager: <T,>(
    selector: (state: { currentWorkflowId: string | null }) => T
  ) => selector({ currentWorkflowId: mockCurrentWorkflowId })
}));

jest.mock("../../../stores/NotificationStore", () => ({
  useNotificationStore: <T,>(
    selector: (state: { addNotification: jest.Mock }) => T
  ) => selector({ addNotification: jest.fn() })
}));

jest.mock("../../../stores/useAuth", () => ({
  __esModule: true,
  default: <T,>(selector: (state: { user: { id: string } }) => T) =>
    selector({ user: { id: "user-1" } })
}));

jest.mock("../../../lib/websocket/openProjectSignal", () => ({
  useOpenProjectConnection: jest.fn()
}));

jest.mock("../AssetActionsMenu", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../AssetViewer", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../AssetDeleteConfirmation", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../AssetRenameConfirmation", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../AssetUploadOverlay", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../AssetImportDialog", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../ImageCompareDialog", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../TransformWithWorkflowDialog", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../AssetItem", () => ({
  __esModule: true,
  default: ({ asset }: { asset: Asset }) => (
    <div data-testid="asset-tile">{asset.name}</div>
  )
}));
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
jest.mock("../../../serverState/useAssetUpload", () => ({
  useAssetUpload: () => ({ uploadAsset: jest.fn(), isUploading: false })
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
  ) => selector({ isKeyPressed: () => false })
}));
jest.mock("../../../hooks/assets/useAssetGridShortcuts", () => ({
  useAssetGridShortcuts: jest.fn()
}));
jest.mock("../hooks/useClickOutsideDeselect", () => ({
  __esModule: true,
  default: jest.fn()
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

import AssetGrid from "../AssetGrid";

const makeAsset = (
  id: string,
  name: string,
  contentType: string,
  workflowId: string | null
): Asset => ({
  id,
  name,
  content_type: contentType,
  user_id: "user-1",
  parent_id: "user-1",
  workflow_id: workflowId,
  size: 2048,
  created_at: "2026-12-14T00:00:00Z",
  get_url: `/assets/${id}`,
  thumb_url: null,
  duration: null,
  metadata: null
});

describe("AssetGrid project initialization", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCurrentWorkflowId = "workflow-a";
    useWorkspaceTabsStore.setState({
      activeProjectId: "project-a",
      personalProjectId: null,
      tabs: [
        {
          id: "workflow:workflow-a",
          type: "workflow",
          ref: "workflow-a",
          mode: "edit",
          title: "Workflow A",
          projectId: "project-a"
        }
      ],
      activeTabId: "workflow:workflow-a"
    });
    useAssetGridStore.setState({
      scopeProjectId: null,
      projectFilter: null,
      typeFilter: "all",
      sizeFilter: "all",
      assetSearchTerm: null,
      favoritesOnly: false,
      modelFilter: null,
      viewMode: "grid",
      selectedAssetIds: [],
      selectedAssets: [],
      isGlobalSearchActive: false,
      isGlobalSearchMode: false,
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

  it("renders project assets created outside the open workflow and preserves them when changing workflows", async () => {
    const projectAAssets = [
      makeAsset("a-upload", "uploaded-still.png", "image/png", null),
      makeAsset("a-other-wf", "other-workflow-render.png", "image/png", "workflow-other")
    ];
    const projectBAssets = [
      makeAsset("b-upload", "project-b-still.png", "image/png", null)
    ];

    mockRecursiveQuery.mockImplementation(
      async (input: { id: string; project_id?: string }) => {
        if (input.project_id === "project-a") {
          return { assets: projectAAssets, next: null };
        }
        if (input.project_id === "project-b") {
          return { assets: projectBAssets, next: null };
        }
        return { assets: [], next: null };
      }
    );

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });

    const view = render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme={mockTheme}>
          <AssetGrid />
        </ThemeProvider>
      </QueryClientProvider>
    );

    // Assets from Project A created outside workflow-a are rendered.
    expect(await screen.findByText("uploaded-still.png")).toBeInTheDocument();
    expect(screen.getByText("other-workflow-render.png")).toBeInTheDocument();
    expect(screen.queryByText("project-b-still.png")).not.toBeInTheDocument();

    expect(mockRecursiveQuery).toHaveBeenCalledWith({
      id: "user-1",
      project_id: "project-a",
      page_size: 200
    });
    expect(mockListQuery).not.toHaveBeenCalled();

    // Switching the open workflow does not narrow or hide project assets.
    mockCurrentWorkflowId = "workflow-b";
    act(() => {
      useWorkspaceTabsStore.setState({
        tabs: [
          {
            id: "workflow:workflow-b",
            type: "workflow",
            ref: "workflow-b",
            mode: "edit",
            title: "Workflow B",
            projectId: "project-a"
          }
        ],
        activeTabId: "workflow:workflow-b"
      });
    });
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme={mockTheme}>
          <AssetGrid />
        </ThemeProvider>
      </QueryClientProvider>
    );

    expect(screen.getByText("uploaded-still.png")).toBeInTheDocument();
    expect(screen.getByText("other-workflow-render.png")).toBeInTheDocument();
    expect(mockListQuery).not.toHaveBeenCalled();

    // Switching active project loads Project B's assets and removes Project A's.
    act(() => {
      useWorkspaceTabsStore.setState({ activeProjectId: "project-b" });
    });

    expect(await screen.findByText("project-b-still.png")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByText("uploaded-still.png")).not.toBeInTheDocument();
    });
    expect(mockRecursiveQuery).toHaveBeenCalledWith({
      id: "user-1",
      project_id: "project-b",
      page_size: 200
    });
  });
});
