/**
 * PanelLeft — unified mobile Browse bottom sheet tests
 *
 * On mobile, tapping Browse opens ONE unified navigation surface containing:
 * - Active project switcher (+ New project)
 * - Current project destinations (Home, Documents, References, Chats, Library, Files, Examples)
 * - More (Skills, Tutorials, Costs, Model manager, Settings, etc.)
 * Tapping a tab destination closes the sheet cleanly; tapping a drawer
 * destination drills in with a Back to Browse button.
 */

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

import PanelLeft from "../PanelLeft";
import mockTheme from "../../../__mocks__/themeMock";
import { usePanelStore } from "../../../stores/PanelStore";
import { useSettingsStore } from "../../../stores/SettingsStore";

jest.mock("../../../serverState/useAdminUsers", () => ({
  useIsAdmin: () => false
}));
jest.mock("@mui/material/useMediaQuery", () => () => true);

jest.mock("react-router-dom", () => ({
  useNavigate: () => jest.fn(),
  useLocation: () => ({ pathname: "/workspace" })
}));

jest.mock("../../../hooks/handlers/useResizePanel", () => ({
  useResizePanel: () => ({
    ref: { current: null },
    size: 300,
    isVisible: usePanelStore((s) => s.panel.isVisible),
    isDragging: false,
    handleResizeStart: jest.fn(),
    handleResize: jest.fn(),
    handleResizeEnd: jest.fn(),
    handlePanelToggle: (view: string) =>
      usePanelStore.getState().setActiveView(view as never)
  })
}));

let mockActiveProject = "project-a";
const mockOpenProject = jest.fn().mockResolvedValue(true);
const mockOpenNewProjectTab = jest.fn();

jest.mock("../../../hooks/useProjectFolder", () => ({
  useProjectFolder: (projectId: string) => ({
    folder: null,
    projectName:
      { "project-a": "Project A", "project-b": "Project B" }[projectId] ?? null,
    isLoading: false
  })
}));

jest.mock("../../../hooks/useProjects", () => ({
  useProjects: () => ({
    data: [
      { id: "project-a", name: "Project A", isPersonal: false },
      { id: "project-b", name: "Project B", isPersonal: false },
      { id: "personal-project", name: "Personal", isPersonal: true }
    ]
  }),
  useOpenProject: () => mockOpenProject,
  useOpenNewProjectTab: () => mockOpenNewProjectTab
}));

jest.mock("../../../stores/GlobalChatStore", () => ({
  __esModule: true,
  default: <T,>(selector: (state: { createNewThread: jest.Mock }) => T) =>
    selector({ createNewThread: jest.fn().mockResolvedValue("chat-1") })
}));

const mockOpenTab = jest.fn();
const mockResolvePersonalProject = jest.fn();
jest.mock("../../../stores/WorkspaceTabsStore", () => {
  const getState = () => ({
    tabs: [],
    activeTabId: null,
    activeProjectId: mockActiveProject,
    personalProjectId: "personal-project",
    openTab: mockOpenTab,
    resolvePersonalProject: mockResolvePersonalProject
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

jest.mock("../../assets/AssetGrid", () => ({
  __esModule: true,
  default: () => <div data-testid="asset-grid" />
}));
jest.mock("../../node_menu/NodeLibrary", () => () => (
  <div data-testid="node-library" />
));
jest.mock("../../context_menus/ContextMenus", () => () => (
  <div data-testid="context-menus" />
));
jest.mock("../../chat/ChatListPanel", () => ({
  __esModule: true,
  default: (props: { projectId?: string }) => (
    <div data-testid="chat-list" data-project-id={props.projectId} />
  )
}));
jest.mock("../../skills/SkillListPanel", () => ({
  __esModule: true,
  default: () => <div data-testid="skill-list" />
}));
jest.mock("../../workspaces/WorkspaceTree", () => ({
  __esModule: true,
  default: (props: { projectId?: string }) => (
    <div data-testid="workspace-tree" data-project-id={props.projectId} />
  )
}));
jest.mock("../../projects/ProjectFolderNotice", () => ({
  __esModule: true,
  default: () => null,
  ProjectFolderNoticeById: (props: { projectId?: string }) => (
    <div data-testid="project-folder-notice" data-project-id={props.projectId} />
  )
}));
jest.mock("../../projects/NewProjectDialog", () => ({
  __esModule: true,
  default: ({ open }: { open: boolean }) =>
    open ? <div data-testid="new-project-dialog" /> : null
}));

const renderPanel = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <PanelLeft />
    </ThemeProvider>
  );

beforeEach(() => {
  mockActiveProject = "project-a";
  mockOpenTab.mockClear();
  mockResolvePersonalProject.mockClear();
  mockOpenPageTab.mockClear();
  mockOpenProject.mockClear();
  mockOpenNewProjectTab.mockClear();
  usePanelStore.getState().setVisibility(true);
  usePanelStore.getState().setActiveView("files");
  useSettingsStore.getState().setWorkbenchLayout(false);
});

it("renders the unified Browse sheet with a collapsed project switcher and hides Files and Skills under More when Workbench layout is off", async () => {
  const user = userEvent.setup();
  renderPanel();

  expect(screen.getByText("Browse")).toBeInTheDocument();

  // Active project switcher starts collapsed so Home sits immediately near top.
  expect(screen.getByText("Project")).toBeInTheDocument();
  const switcher = screen.getByRole("button", { name: /Project A/ });
  expect(switcher).toBeInTheDocument();
  expect(screen.getByText("Switch")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Project B/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /New project/ })).toBeNull();

  // No redundant "In Project A" heading; Home is marked active by highlight only (no extra status dot).
  expect(screen.queryByText("In Project A")).toBeNull();
  const homeBtn = screen.getByRole("button", { name: /^Home$/ });
  expect(homeBtn).toHaveClass("Mui-selected");
  expect(homeBtn.querySelector('[role="status"]')).toBeNull();
  expect(
    screen.getByRole("button", { name: /^Documents$/ })
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: /^References$/ })
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /^Chats$/ })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /^Library$/ })).toBeInTheDocument();

  // Global More section hides Files and Skills when Workbench layout is off,
  // while keeping Examples, Tutorials, Costs, Settings.
  const moreHeading = screen.getByText("More");
  expect(moreHeading).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Files$/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Skills$/ })).toBeNull();
  expect(
    screen.getByRole("button", { name: /^Examples$/ })
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: /^Tutorials$/ })
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /^Costs$/ })).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: /^Settings$/ })
  ).toBeInTheDocument();

  // Expanding the project switcher reveals all projects and New project.
  await user.click(switcher);
  expect(screen.getByText("Active")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Project B/ })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /New project/ })).toBeInTheDocument();
});

it("shows Files and Skills under More on mobile when Workbench layout is on", () => {
  useSettingsStore.getState().setWorkbenchLayout(true);
  renderPanel();

  const moreHeading = screen.getByText("More");
  const filesBtn = screen.getByRole("button", { name: /^Files$/ });
  expect(filesBtn).toBeInTheDocument();
  expect(
    moreHeading.compareDocumentPosition(filesBtn) &
      Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Skills$/ })).toBeInTheDocument();
});

it("switches projects and closes the sheet cleanly", async () => {
  const user = userEvent.setup();
  renderPanel();

  await user.click(screen.getByRole("button", { name: /Project A/ }));
  await user.click(screen.getByRole("button", { name: /Project B/ }));
  expect(mockOpenProject).toHaveBeenCalledWith({
    id: "project-b",
    name: "Project B"
  });
  expect(usePanelStore.getState().panel.isVisible).toBe(false);
});

it("opens New project dialog from the project switcher section", async () => {
  const user = userEvent.setup();
  renderPanel();

  await user.click(screen.getByRole("button", { name: /Project A/ }));
  await user.click(screen.getByRole("button", { name: /New project/ }));
  expect(usePanelStore.getState().panel.isVisible).toBe(false);
  expect(screen.getByTestId("new-project-dialog")).toBeInTheDocument();
});

it("closes the sheet when tapping Home, Documents, References, Examples, or Settings", async () => {
  const user = userEvent.setup();
  renderPanel();

  await user.click(screen.getByRole("button", { name: /^Documents$/ }));
  expect(mockOpenPageTab).toHaveBeenCalledWith("documents");
  expect(usePanelStore.getState().panel.isVisible).toBe(false);

  act(() => {
    usePanelStore.getState().setVisibility(true);
  });
  await user.click(screen.getByRole("button", { name: /^References$/ }));
  expect(mockOpenPageTab).toHaveBeenCalledWith("entities");
  expect(usePanelStore.getState().panel.isVisible).toBe(false);

  act(() => {
    usePanelStore.getState().setVisibility(true);
  });
  await user.click(screen.getByRole("button", { name: /^Home$/ }));
  expect(mockOpenNewProjectTab).toHaveBeenCalled();
  expect(usePanelStore.getState().panel.isVisible).toBe(false);

  act(() => {
    usePanelStore.getState().setVisibility(true);
  });
  await user.click(screen.getByRole("button", { name: /^Settings$/ }));
  expect(mockOpenPageTab).toHaveBeenCalledWith("settings");
  expect(usePanelStore.getState().panel.isVisible).toBe(false);
});

it("highlights Personal as active and resolves the personal project on mobile when activeProjectId is loose/unset", async () => {
  const user = userEvent.setup();
  mockActiveProject = "default";
  renderPanel();

  expect(mockResolvePersonalProject).toHaveBeenCalledWith("personal-project");
  expect(screen.queryByText("In Personal")).toBeNull();
  await user.click(screen.getByRole("button", { name: /Personal/ }));
  expect(screen.getByText("Active")).toBeInTheDocument();
});

it("drills into Library, Chats, Files, and Skills with a Back to Browse button when Workbench layout is on", async () => {
  useSettingsStore.getState().setWorkbenchLayout(true);
  const user = userEvent.setup();
  renderPanel();

  await user.click(screen.getByRole("button", { name: /^Library$/ }));
  expect(screen.getByTestId("asset-grid")).toBeInTheDocument();
  expect(usePanelStore.getState().panel.isVisible).toBe(true);

  await user.click(screen.getByRole("button", { name: "Back to Browse" }));
  expect(screen.getByRole("button", { name: /^Home$/ })).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: /^Files$/ }));
  expect(screen.getByTestId("workspace-tree")).toHaveAttribute(
    "data-project-id",
    "project-a"
  );

  await user.click(screen.getByRole("button", { name: "Back to Browse" }));
  await user.click(screen.getByRole("button", { name: /^Skills$/ }));
  expect(screen.getByTestId("skill-list")).toBeInTheDocument();
});
