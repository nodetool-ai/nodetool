import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

import PanelLeft from "../PanelLeft";
import mockTheme from "../../../__mocks__/themeMock";
import { usePanelStore } from "../../../stores/PanelStore";
import {
  ALL_PROJECTS,
  AssetGridStoreProvider,
  LIBRARY_ASSET_GRID_STORE_KEY,
  useAssetGridStore,
  useAssetGridStoreApi
} from "../../../stores/AssetGridStore";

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

jest.mock("../../../stores/WorkspaceTabsStore", () => {
  const getState = () => ({
    tabs: mockTabs,
    activeTabId: mockActiveTabId,
    activeProjectId: "project-a",
    personalProjectId: "personal-project",
    openTab: mockOpenTab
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
jest.mock("../../assets/AssetGrid", () => ({
  __esModule: true,
  default: ({ forceGlobalAssets }: { forceGlobalAssets?: boolean }) => (
    <div
      data-testid="asset-grid"
      data-force-global={String(Boolean(forceGlobalAssets))}
    />
  )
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

const renderPanel = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <PanelLeft />
    </ThemeProvider>
  );

const resetLibraryProjectFilter = () => {
  let reset: (() => void) | null = null;
  const ResetStore = () => {
    const api = useAssetGridStoreApi();
    reset = () => {
      api.setState({ projectFilter: null });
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
    mockTabs = [];
    mockActiveTabId = null;
    usePanelStore.getState().setVisibility(false);
    usePanelStore.getState().setActiveView("files");
    resetLibraryProjectFilter();
  });

  it("opens Library scoped to the active project by default and toggles to All projects", async () => {
    const user = userEvent.setup();
    const { container } = renderPanel();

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
    expect(
      within(panelHeader).getByRole("button", { name: "This project" })
    ).toBeInTheDocument();
    expect(
      within(panelHeader).getByRole("button", { name: "All projects" })
    ).toBeInTheDocument();
    expect(screen.queryByText("Library · Project A")).not.toBeInTheDocument();
    // The project scope must not also narrow to the open workflow, which
    // left the Library empty in a project whose assets no workflow made.
    expect(screen.getByTestId("asset-grid")).toHaveAttribute(
      "data-force-global",
      "true"
    );

    // Toggle to All projects in the segmented scope switcher
    await user.click(screen.getByRole("button", { name: "All projects" }));
    expect(screen.getByTestId("asset-grid")).toHaveAttribute(
      "data-force-global",
      "true"
    );

    // Toggle back to the active project via explicit "This project" label
    await user.click(screen.getByRole("button", { name: "This project" }));
    expect(screen.getByTestId("asset-grid")).toHaveAttribute(
      "data-force-global",
      "true"
    );

    await user.click(libraryButton);
    expect(usePanelStore.getState().panel.isVisible).toBe(false);
    expect(libraryButton).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps a persisted Library view and remaps legacy assets to Library", () => {
    usePanelStore.getState().setVisibility(true);
    usePanelStore.getState().setActiveView("library");
    renderPanel();

    expect(usePanelStore.getState().panel.activeView).toBe("library");
    expect(screen.getByTestId("asset-grid")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Library" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    act(() => {
      usePanelStore.getState().setActiveView("assets");
    });

    expect(usePanelStore.getState().panel.activeView).toBe("library");
    expect(screen.getByTestId("asset-grid")).toBeInTheDocument();
  });

  it("opens Documents and References tabs and always closes any open drawer", async () => {
    const user = userEvent.setup();
    usePanelStore.getState().setVisibility(true);
    usePanelStore.getState().setActiveView("files");
    renderPanel();

    expect(usePanelStore.getState().panel.isVisible).toBe(true);

    await user.click(screen.getByRole("button", { name: "Documents" }));
    expect(mockOpenPageTab).toHaveBeenCalledWith("documents");
    expect(usePanelStore.getState().panel.isVisible).toBe(false);

    // Open a drawer again, then click References -> closes drawer too
    await user.click(screen.getByRole("button", { name: "Chats" }));
    expect(usePanelStore.getState().panel.isVisible).toBe(true);

    await user.click(screen.getByRole("button", { name: "References" }));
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
    const documentsBtn = screen.getByRole("button", { name: "Documents" });
    const chatsBtn = screen.getByRole("button", { name: "Chats" });

    // No drawer open -> Documents tab rail button is highlighted
    expect(toolbar).toHaveAttribute("data-active-page", "documents");
    expect(toolbar).not.toHaveAttribute("data-drawer-open");
    expect(documentsBtn).toHaveAttribute("aria-pressed", "true");
    expect(chatsBtn).toHaveAttribute("aria-pressed", "false");

    // Open Chats drawer -> Chats gets drawer-open state while Documents stays marked as active page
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

  it("opens More, navigates to Files and Skills with Back to More buttons, and opens Examples tab", async () => {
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

  it("opens the Library full-page tab titled Library and preserves Library filters", async () => {
    const user = userEvent.setup();
    useAssetGridStore.setState({
      projectFilter: null,
      typeFilter: "all",
      viewMode: "grid",
      searchTerm: ""
    });

    let setLibraryFilters: (() => void) | null = null;
    const SeedLibraryStore = () => {
      const api = useAssetGridStoreApi();
      setLibraryFilters = () => {
        api.setState({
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
    expect(useAssetGridStore.getState().projectFilter).toBe(ALL_PROJECTS);
    expect(useAssetGridStore.getState().typeFilter).toBe("audio");
    expect(useAssetGridStore.getState().viewMode).toBe("list");
    expect(useAssetGridStore.getState().searchTerm).toBe("podcast");
  });
});
