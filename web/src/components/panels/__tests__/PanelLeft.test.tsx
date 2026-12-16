import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

import PanelLeft from "../PanelLeft";
import mockTheme from "../../../__mocks__/themeMock";
import type { Asset } from "../../../stores/ApiTypes";
import { usePanelStore } from "../../../stores/PanelStore";
import {
  ALL_PROJECTS,
  AssetGridStoreProvider,
  LIBRARY_ASSET_GRID_STORE_KEY,
  useAssetGridStore,
  useAssetGridStoreApi
} from "../../../stores/AssetGridStore";
import { useSettingsStore } from "../../../stores/SettingsStore";

const mockRecursiveQuery = jest.fn();
const mockListQuery = jest.fn();

jest.mock("../../../trpc/client", () => ({
  trpcClient: {
    assets: {
      recursive: { query: (...args: unknown[]) => mockRecursiveQuery(...args) },
      list: { query: (...args: unknown[]) => mockListQuery(...args) }
    }
  }
}));

jest.mock("../../../stores/useAuth", () => {
  const useAuth = <T,>(selector: (state: { user: { id: string } }) => T) =>
    selector({ user: { id: "user-1" } });
  return {
    __esModule: true,
    default: useAuth,
    useAuth
  };
});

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

jest.mock("../../../serverState/useAdminUsers", () => ({
  useIsAdmin: () => false
}));
jest.mock("@mui/material/useMediaQuery", () => () => false);

jest.mock("react-router-dom", () => ({
  useNavigate: () => jest.fn(),
  useLocation: () => ({ pathname: "/workspace" })
}));

jest.mock("../../../hooks/useProjectFolder", () => ({
  useProjectFolder: () => ({
    folder: null,
    projectName: "Project A",
    isLoading: false
  })
}));

jest.mock("../../../hooks/useProjects", () => ({
  useProjects: () => ({ data: [] }),
  useOpenProject: () => jest.fn(),
  useOpenNewProjectTab: () => jest.fn()
}));

const mockCreateNewThread = jest.fn().mockResolvedValue("thread-new-1");
jest.mock("../../../stores/GlobalChatStore", () => ({
  __esModule: true,
  default: <T,>(
    selector: (state: { createNewThread: typeof mockCreateNewThread }) => T
  ) => selector({ createNewThread: mockCreateNewThread })
}));

const mockOpenTab = jest.fn();
let mockTabs: Array<{
  id: string;
  type: string;
  ref: string;
  mode: string;
  title: string;
}> = [];
let mockActiveTabId: string | null = null;
let mockActiveProjectId = "project-a";

jest.mock("../../../stores/WorkspaceTabsStore", () => {
  const getState = () => ({
    tabs: mockTabs,
    activeTabId: mockActiveTabId,
    activeProjectId: mockActiveProjectId,
    personalProjectId: "personal-project",
    openTab: mockOpenTab,
    setActiveProjectId: (id: string) => {
      mockActiveProjectId = id;
    }
  });
  return {
    useWorkspaceTabsStore: Object.assign(
      <T,>(selector: (state: ReturnType<typeof getState>) => T) =>
        selector(getState()),
      { getState }
    ),
    LOOSE_PROJECT_ID: "default"
  };
});

const mockOpenPageTab = jest.fn();
jest.mock("../../workspace/openPageTab", () => ({
  openPageTab: (key: string) => mockOpenPageTab(key)
}));

jest.mock("../AppShortcuts", () => () => null);
jest.mock("../HidePanelOnAssetOpen", () => () => null);
jest.mock("../../context_menus/ContextMenus", () => () => null);
jest.mock("../../assets/AssetItem", () => ({
  __esModule: true,
  default: ({ asset }: { asset: Asset }) => (
    <div data-testid="asset-tile">{asset.name}</div>
  )
}));
jest.mock("../../assets/AssetViewer", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../../assets/AssetDeleteConfirmation", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../../assets/AssetRenameConfirmation", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../../assets/ImageCompareDialog", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../../assets/TransformWithWorkflowDialog", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../../assets/AssetUploadOverlay", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../../assets/AssetImportDialog", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../../assets/OpenverseDialog", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../../context_menus/AssetItemContextMenu", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../../context_menus/AssetGridContextMenu", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../../audio/AudioPlayer", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../../assets/Dropzone", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>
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
jest.mock("../../node_menu/NodeLibrary", () => () => (
  <div data-testid="node-library" />
));
jest.mock("../../chat/ChatListPanel", () => ({
  __esModule: true,
  default: () => <div data-testid="chat-list" />
}));
jest.mock("../../skills/SkillListPanel", () => ({
  __esModule: true,
  default: () => <div data-testid="skill-list" />
}));
jest.mock("../../workspaces/WorkspaceTree", () => () => (
  <div data-testid="workspace-tree" />
));
jest.mock("../../projects/ProjectFolderNotice", () => ({
  __esModule: true,
  default: () => null,
  ProjectFolderNoticeById: () => null
}));
jest.mock("../../projects/NewProjectDialog", () => () => null);

const makeAsset = (
  id: string,
  name: string,
  contentType: string,
  workflowId: string | null = null
): Asset => ({
  id,
  name,
  content_type: contentType,
  user_id: "user-1",
  parent_id: "user-1",
  workflow_id: workflowId,
  size: 1024,
  created_at: "2026-12-14T00:00:00Z",
  get_url: `/assets/${id}`,
  thumb_url: null,
  duration: null,
  metadata: null
});

const renderPanel = (queryClient?: QueryClient) => {
  const client =
    queryClient ??
    new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider theme={mockTheme}>
        <PanelLeft />
      </ThemeProvider>
    </QueryClientProvider>
  );
};

const resetLibraryStore = () => {
  let reset: (() => void) | null = null;
  const ResetStore = () => {
    const api = useAssetGridStoreApi();
    reset = () => {
      api.setState({
        scopeProjectId: null,
        projectFilter: null,
        typeFilter: "all",
        sizeFilter: "all",
        viewMode: "grid",
        searchTerm: "",
        assetSearchTerm: null,
        favoritesOnly: false,
        modelFilter: null,
        selectedAssetIds: [],
        selectedAssets: [],
        openAsset: null,
        isGlobalSearchActive: false,
        isGlobalSearchMode: false,
        globalSearchQuery: "",
        globalSearchResults: []
      });
    };
    return null;
  };
  const view = render(
    <AssetGridStoreProvider persistKey={LIBRARY_ASSET_GRID_STORE_KEY}>
      <ResetStore />
    </AssetGridStoreProvider>
  );
  act(() => {
    reset?.();
  });
  view.unmount();
};

describe("PanelLeft desktop rail", () => {
  beforeEach(() => {
    mockOpenTab.mockClear();
    mockOpenPageTab.mockClear();
    mockCreateNewThread.mockClear();
    mockRecursiveQuery.mockReset();
    mockListQuery.mockReset();
    mockRecursiveQuery.mockResolvedValue({ assets: [], next: null });
    mockListQuery.mockResolvedValue({ assets: [], next: null });
    mockTabs = [];
    mockActiveTabId = null;
    mockActiveProjectId = "project-a";
    usePanelStore.getState().setVisibility(false);
    usePanelStore.getState().setActiveView("files");
    useSettingsStore.setState((state) => ({
      ...state,
      settings: {
        ...state.settings,
        assetsOrder: "name",
        assetItemSize: 2,
        workbenchLayout: false
      }
    }));
    resetLibraryStore();
  });

  it("opens Library scoped to the active project regardless of the open workflow and switches between This project and All projects", async () => {
    const user = userEvent.setup();
    const projectAStandalone = makeAsset(
      "proj-a-1",
      "project-a-photo.png",
      "image/png",
      null
    );
    const projectAOtherWorkflow = makeAsset(
      "proj-a-2",
      "other-workflow-render.png",
      "image/png",
      "wf-other"
    );
    const projectBAsset = makeAsset(
      "proj-b-1",
      "project-b-clip.mp4",
      "video/mp4",
      null
    );

    // An open workflow tab is active in Project A.
    mockTabs = [
      {
        id: "workflow:wf-1",
        type: "workflow",
        ref: "wf-1",
        mode: "edit",
        title: "Workflow 1"
      }
    ];
    mockActiveTabId = "workflow:wf-1";

    mockRecursiveQuery.mockImplementation(
      async (input: { id: string; project_id?: string }) => {
        if (input.project_id === "project-a") {
          return {
            assets: [projectAStandalone, projectAOtherWorkflow],
            next: null
          };
        }
        if (input.project_id === undefined) {
          return {
            assets: [projectAStandalone, projectAOtherWorkflow, projectBAsset],
            next: null
          };
        }
        return { assets: [], next: null };
      }
    );

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });
    const view = renderPanel(queryClient);
    const { container } = view;

    const libraryButton = screen.getByRole("button", { name: "Library" });
    expect(libraryButton).toHaveAttribute("aria-pressed", "false");

    await user.click(libraryButton);

    expect(mockOpenTab).not.toHaveBeenCalled();
    expect(mockOpenPageTab).not.toHaveBeenCalled();
    expect(usePanelStore.getState().panel.isVisible).toBe(true);
    expect(usePanelStore.getState().panel.activeView).toBe("library");
    expect(libraryButton).toHaveAttribute("aria-pressed", "true");
    const panelHeader = container.querySelector(".panel-header") as HTMLElement;
    expect(panelHeader).not.toBeNull();
    expect(within(panelHeader).getByText("Library")).toBeInTheDocument();
    const thisProjectButton = within(panelHeader).getByRole("button", {
      name: "This project"
    });
    const allProjectsButton = within(panelHeader).getByRole("button", {
      name: "All projects"
    });
    expect(thisProjectButton).toHaveAttribute("aria-pressed", "true");
    expect(allProjectsButton).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByText("Library · Project A")).not.toBeInTheDocument();

    // Real grid renders Project A assets created outside wf-1 and requests project-a scope.
    expect(await screen.findByText("project-a-photo.png")).toBeInTheDocument();
    expect(screen.getByText("other-workflow-render.png")).toBeInTheDocument();
    expect(screen.queryByText("project-b-clip.mp4")).not.toBeInTheDocument();
    expect(mockRecursiveQuery).toHaveBeenCalledWith({
      id: "user-1",
      project_id: "project-a",
      page_size: 200
    });
    expect(mockListQuery).not.toHaveBeenCalled();

    // Toggle to All projects: requests unscoped listing and reveals Project B asset.
    mockRecursiveQuery.mockClear();
    await user.click(allProjectsButton);
    expect(allProjectsButton).toHaveAttribute("aria-pressed", "true");
    expect(thisProjectButton).toHaveAttribute("aria-pressed", "false");
    expect(await screen.findByText("project-b-clip.mp4")).toBeInTheDocument();
    expect(screen.getByText("project-a-photo.png")).toBeInTheDocument();
    expect(mockRecursiveQuery).toHaveBeenCalledWith({
      id: "user-1",
      page_size: 200
    });

    // Toggle back to This project: restores project-a scope and hides Project B asset.
    await user.click(thisProjectButton);
    expect(thisProjectButton).toHaveAttribute("aria-pressed", "true");
    expect(allProjectsButton).toHaveAttribute("aria-pressed", "false");
    await waitFor(() => {
      expect(screen.queryByText("project-b-clip.mp4")).not.toBeInTheDocument();
    });
    expect(screen.getByText("project-a-photo.png")).toBeInTheDocument();
    expect(screen.getByText("other-workflow-render.png")).toBeInTheDocument();
    expect(mockListQuery).not.toHaveBeenCalled();

    // Changing the open workflow keeps the active project's assets visible.
    mockTabs = [
      {
        id: "workflow:wf-2",
        type: "workflow",
        ref: "wf-2",
        mode: "edit",
        title: "Workflow 2"
      }
    ];
    mockActiveTabId = "workflow:wf-2";
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme={mockTheme}>
          <PanelLeft />
        </ThemeProvider>
      </QueryClientProvider>
    );
    expect(screen.getByText("project-a-photo.png")).toBeInTheDocument();
    expect(screen.getByText("other-workflow-render.png")).toBeInTheDocument();
    expect(mockListQuery).not.toHaveBeenCalled();

    await user.click(libraryButton);
    expect(usePanelStore.getState().panel.isVisible).toBe(false);
    expect(libraryButton).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps a persisted Library view and remaps legacy assets to Library", () => {
    usePanelStore.getState().setVisibility(true);
    usePanelStore.getState().setActiveView("library");
    const { container } = renderPanel();

    expect(usePanelStore.getState().panel.activeView).toBe("library");
    expect(container.querySelector(".asset-grid-container")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Library" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    act(() => {
      usePanelStore.getState().setActiveView("assets");
    });

    expect(usePanelStore.getState().panel.activeView).toBe("library");
    expect(container.querySelector(".asset-grid-container")).toBeInTheDocument();
  });

  it("opens Docs and Refs tabs and always closes any open drawer", async () => {
    const user = userEvent.setup();
    usePanelStore.getState().setVisibility(true);
    usePanelStore.getState().setActiveView("more");
    renderPanel();

    expect(usePanelStore.getState().panel.isVisible).toBe(true);

    await user.click(screen.getByRole("button", { name: "Docs" }));
    expect(mockOpenPageTab).toHaveBeenCalledWith("documents");
    expect(usePanelStore.getState().panel.isVisible).toBe(false);

    // Open a drawer again, then click Refs -> closes drawer too
    await user.click(screen.getByRole("button", { name: "Chats" }));
    expect(usePanelStore.getState().panel.isVisible).toBe(true);

    await user.click(screen.getByRole("button", { name: "Refs" }));
    expect(mockOpenPageTab).toHaveBeenCalledWith("entities");
    expect(usePanelStore.getState().panel.isVisible).toBe(false);
  });

  it("keeps the active page highlighted on the rail when opening a drawer", async () => {
    const user = userEvent.setup();
    mockTabs = [
      {
        id: "page:documents",
        type: "page",
        ref: "documents",
        mode: "view",
        title: "Documents"
      }
    ];
    mockActiveTabId = "page:documents";
    const { container } = renderPanel();

    const toolbar = container.querySelector(".vertical-toolbar") as HTMLElement;
    const documentsBtn = screen.getByRole("button", { name: "Docs" });
    const chatsBtn = screen.getByRole("button", { name: "Chats" });

    // No drawer open -> Docs tab rail button is highlighted
    expect(toolbar).toHaveAttribute("data-active-page", "documents");
    expect(toolbar).not.toHaveAttribute("data-drawer-open");
    expect(documentsBtn).toHaveAttribute("aria-pressed", "true");
    expect(chatsBtn).toHaveAttribute("aria-pressed", "false");

    // Open Chats drawer -> Chats gets drawer-open state while Docs stays marked as active page
    await user.click(chatsBtn);
    expect(toolbar).toHaveAttribute("data-active-page", "documents");
    expect(toolbar).toHaveAttribute("data-drawer-open", "true");
    expect(chatsBtn).toHaveAttribute("aria-pressed", "true");
  });

  it("opens Chats directly from the rail with project name in header and New chat action", async () => {
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole("button", { name: "Chats" }));
    expect(usePanelStore.getState().panel.isVisible).toBe(true);
    expect(usePanelStore.getState().panel.activeView).toBe("chats");
    expect(screen.getByText("Chats · Project A")).toBeInTheDocument();
    expect(screen.getByTestId("chat-list")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "New chat" }));
    expect(mockCreateNewThread).toHaveBeenCalledWith(undefined, undefined, {
      projectId: "project-a"
    });
    expect(mockOpenTab).toHaveBeenCalledWith({
      type: "chat",
      ref: "thread-new-1",
      mode: "view",
      title: "New chat",
      projectId: "project-a"
    });
    expect(usePanelStore.getState().panel.isVisible).toBe(false);
  });

  it("hides Files and Skills inside More when Workbench layout is off and falls back from persisted Files view", async () => {
    const user = userEvent.setup();
    usePanelStore.getState().setVisibility(true);
    usePanelStore.getState().setActiveView("files");
    renderPanel();

    expect(usePanelStore.getState().panel.activeView).toBe("more");
    expect(screen.queryByTestId("workspace-tree")).toBeNull();
    expect(screen.queryByRole("button", { name: /Files/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Skills/ })).toBeNull();

    await user.click(screen.getByRole("button", { name: /^Examples$/ }));
    expect(mockOpenPageTab).toHaveBeenCalledWith("examples");
    expect(usePanelStore.getState().panel.isVisible).toBe(false);
  });

  it("opens More, navigates to Files and Skills with Back to More buttons, and opens Examples tab when Workbench layout is on", async () => {
    useSettingsStore.getState().setWorkbenchLayout(true);
    const user = userEvent.setup();
    renderPanel();

    // Files lives inside More rather than on the primary desktop rail.
    expect(screen.queryByRole("button", { name: "Files" })).toBeNull();

    const moreButton = screen.getByRole("button", { name: "More" });
    await user.click(moreButton);
    expect(usePanelStore.getState().panel.isVisible).toBe(true);
    expect(usePanelStore.getState().panel.activeView).toBe("more");
    expect(moreButton).toHaveAttribute("aria-pressed", "true");

    // Open Files from More -> More rail icon stays lit and Back to More appears
    await user.click(screen.getByRole("button", { name: /Files/ }));
    expect(usePanelStore.getState().panel.isVisible).toBe(true);
    expect(usePanelStore.getState().panel.activeView).toBe("files");
    expect(screen.getByTestId("workspace-tree")).toBeInTheDocument();
    expect(moreButton).toHaveAttribute("aria-pressed", "true");

    await user.click(screen.getByRole("button", { name: "Back to More" }));
    expect(usePanelStore.getState().panel.activeView).toBe("more");

    // Open Skills from More -> More rail icon stays lit and Back to More appears
    await user.click(screen.getByRole("button", { name: /Skills/ }));
    expect(usePanelStore.getState().panel.isVisible).toBe(true);
    expect(usePanelStore.getState().panel.activeView).toBe("skills");
    expect(screen.getByTestId("skill-list")).toBeInTheDocument();
    expect(moreButton).toHaveAttribute("aria-pressed", "true");

    // Click Back to More -> returns to More drawer
    await user.click(screen.getByRole("button", { name: "Back to More" }));
    expect(usePanelStore.getState().panel.isVisible).toBe(true);
    expect(usePanelStore.getState().panel.activeView).toBe("more");

    // Click Examples -> opens examples page tab & closes drawer
    await user.click(screen.getByRole("button", { name: /^Examples$/ }));
    expect(mockOpenPageTab).toHaveBeenCalledWith("examples");
    expect(usePanelStore.getState().panel.isVisible).toBe(false);
  });

  it("renders concise visible 1-word labels under each desktop rail icon", () => {
    renderPanel();

    for (const label of ["Docs", "Refs", "Chats", "Library", "More"]) {
      const button = screen.getByRole("button", { name: label });
      expect(within(button).getByText(label, { exact: true })).toBeVisible();
    }
  });

  it("shows contextual Nodes only in workflow and game edit tabs", () => {
    mockTabs = [
      {
        id: "game:g-1",
        type: "game",
        ref: "g-1",
        mode: "edit",
        title: "Runner"
      }
    ];
    mockActiveTabId = "game:g-1";
    renderPanel();

    expect(screen.getByRole("button", { name: "Nodes" })).toBeInTheDocument();
  });

  it("opens the Library full-page tab titled Library, preserves Library filters, and clears stale fullscreen state from another project", async () => {
    const user = userEvent.setup();
    const staleAsset = makeAsset("stale-a", "stale-project-a.png", "image/png");
    const staleSearchHit = {
      ...staleAsset,
      folder_path: "/project-a",
      folder_name: "Project A",
      folder_id: "folder-a"
    };
    useAssetGridStore.setState({
      scopeProjectId: "project-a",
      projectFilter: null,
      typeFilter: "all",
      viewMode: "grid",
      searchTerm: "",
      selectedAssetIds: [staleAsset.id],
      selectedAssets: [staleAsset],
      openAsset: staleAsset,
      isGlobalSearchMode: true,
      isGlobalSearchActive: true,
      globalSearchQuery: "stale",
      globalSearchResults: [staleSearchHit]
    });

    let setLibraryFilters: (() => void) | null = null;
    const SeedLibraryStore = () => {
      const api = useAssetGridStoreApi();
      setLibraryFilters = () => {
        api.setState({
          scopeProjectId: ALL_PROJECTS,
          projectFilter: ALL_PROJECTS,
          typeFilter: "audio",
          viewMode: "list",
          searchTerm: "podcast"
        });
      };
      return null;
    };
    const seedView = render(
      <AssetGridStoreProvider persistKey={LIBRARY_ASSET_GRID_STORE_KEY}>
        <SeedLibraryStore />
      </AssetGridStoreProvider>
    );
    act(() => {
      setLibraryFilters?.();
    });
    seedView.unmount();

    usePanelStore.getState().setVisibility(true);
    usePanelStore.getState().setActiveView("library");
    renderPanel();

    await user.click(
      screen.getByRole("button", { name: "Open library in full page" })
    );

    expect(mockOpenTab).toHaveBeenCalledWith({
      type: "page",
      ref: "assets",
      mode: "view",
      title: "Library"
    });
    const fullscreen = useAssetGridStore.getState();
    expect(fullscreen.projectFilter).toBe(ALL_PROJECTS);
    expect(fullscreen.typeFilter).toBe("audio");
    expect(fullscreen.viewMode).toBe("list");
    expect(fullscreen.searchTerm).toBe("podcast");
    expect(fullscreen.selectedAssetIds).toEqual([]);
    expect(fullscreen.selectedAssets).toEqual([]);
    expect(fullscreen.openAsset).toBeNull();
    expect(fullscreen.isGlobalSearchActive).toBe(false);
    expect(fullscreen.isGlobalSearchMode).toBe(false);
    expect(fullscreen.globalSearchResults).toEqual([]);
  });
});
