/**
 * PanelLeft — mobile bottom sheet tests
 *
 * The sheet's tab row is the only way to reach a left-panel view on a phone,
 * so it must offer the same top-level views the desktop rail does, minus the
 * ones that only make sense while a workflow is open for editing.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

import PanelLeft from "../PanelLeft";
import mockTheme from "../../../__mocks__/themeMock";
import { usePanelStore } from "../../../stores/PanelStore";
import { LEFT_PANEL_TOP_LEVEL } from "../../../config/quickAccessCategories";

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
    isVisible: true,
    isDragging: false,
    handleResizeStart: jest.fn(),
    handleResize: jest.fn(),
    handleResizeEnd: jest.fn(),
    handlePanelToggle: (view: string) =>
      usePanelStore.getState().setActiveView(view as never)
  })
}));

jest.mock("../../../contexts/WorkflowManagerContext", () => ({
  useWorkflowManager: () => null
}));

let mockActiveProject = "project-a";

jest.mock("../../../hooks/useProjectFolder", () => ({
  useProjectFolder: (projectId: string) => ({
    folder: null,
    projectName: { "project-a": "Project A", "project-b": "Project B" }[
      projectId
    ] ?? null,
    isLoading: false
  })
}));

jest.mock("../../../stores/WorkspaceTabsStore", () => ({
  useWorkspaceTabsStore: <T,>(
    selector: (state: {
      tabs: unknown[];
      activeTabId: string | null;
      activeProjectId: string;
      personalProjectId: string;
      openTab: jest.Mock;
    }) => T
  ) =>
    selector({
      tabs: [],
      activeTabId: null,
      activeProjectId: mockActiveProject,
      personalProjectId: "personal-project",
      openTab: jest.fn()
    }),
  LOOSE_PROJECT_ID: "default"
}));

jest.mock("../../assets/AssetGrid", () => () => (
  <div data-testid="asset-grid" />
));
jest.mock(
  "../../workflows/WorkflowList",
  () => (props: { projectId?: string }) => (
    <div data-testid="workflow-list" data-project-id={props.projectId} />
  )
);
jest.mock("../../workflows/WorkflowForm", () => () => (
  <div data-testid="workflow-form" />
));
jest.mock(
  "../../workflows/CreateWorkflowButton",
  () => (props: { projectId?: string }) => (
    <div data-testid="create-workflow" data-project-id={props.projectId} />
  )
);
jest.mock("../../node_menu/NodeLibrary", () => () => (
  <div data-testid="node-library" />
));
jest.mock("../../node_menu/HistoryTilesPanel", () => () => (
  <div data-testid="history-tiles" />
));
jest.mock("../../node_menu/FavoritesTiles", () => () => (
  <div data-testid="favorites-tiles" />
));
const mockOpenPageTab = jest.fn();
jest.mock("../../workspace/openPageTab", () => ({
  openPageTab: (key: string) => mockOpenPageTab(key)
}));
jest.mock("../../content/Help/Help", () => () => null);
jest.mock("../../ui/ThemeToggle", () => () => (
  <div data-testid="theme-toggle" />
));
jest.mock("../../context_menus/ContextMenus", () => () => (
  <div data-testid="context-menus" />
));

jest.mock("../../timeline/TimelineListPanel", () => ({
  __esModule: true,
  default: (props: { projectId?: string }) => (
    <div data-testid="timeline-list" data-project-id={props.projectId} />
  ),
  CreateTimelineButton: () => <div data-testid="create-timeline" />
}));
jest.mock("../../sketch/SketchListPanel", () => ({
  __esModule: true,
  default: (props: { projectId?: string }) => (
    <div data-testid="sketch-list" data-project-id={props.projectId} />
  ),
  CreateSketchButton: () => <div data-testid="create-sketch" />
}));
jest.mock("../../storyboard/StoryboardListPanel", () => ({
  __esModule: true,
  default: (props: { projectId?: string }) => (
    <div data-testid="storyboard-list" data-project-id={props.projectId} />
  ),
  CreateStoryboardButton: () => <div data-testid="create-storyboard" />
}));
jest.mock("../../script/ScriptListPanel", () => ({
  __esModule: true,
  default: (props: { projectId?: string }) => (
    <div data-testid="script-list" data-project-id={props.projectId} />
  ),
  CreateScriptButton: () => <div data-testid="create-script" />
}));
jest.mock("../../chat/ChatListPanel", () => ({
  __esModule: true,
  default: (props: { projectId?: string }) => (
    <div data-testid="chat-list" data-project-id={props.projectId} />
  ),
  CreateChatButton: (props: { projectId?: string }) => (
    <div data-testid="create-chat" data-project-id={props.projectId} />
  )
}));
jest.mock("../../applications/ApplicationListPanel", () => ({
  __esModule: true,
  default: (props: { projectId?: string }) => (
    <div data-testid="application-list" data-project-id={props.projectId} />
  ),
  CreateApplicationButton: () => <div data-testid="create-application" />,
  CreateApplicationFromWorkflowButton: () => (
    <div data-testid="create-application-from-workflow" />
  )
}));
jest.mock("../../entities/EntityListPanel", () => ({
  __esModule: true,
  default: (props: { projectId?: string }) => (
    <div data-testid="entity-list" data-project-id={props.projectId} />
  ),
  CreateEntityButton: (props: { projectId?: string }) => (
    <div data-testid="create-entity" data-project-id={props.projectId} />
  )
}));
jest.mock("../../jsScript/JsScriptListPanel", () => ({
  __esModule: true,
  default: (props: { projectId?: string }) => (
    <div data-testid="jsscript-list" data-project-id={props.projectId} />
  ),
  CreateJsScriptButton: () => <div data-testid="create-jsscript" />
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
jest.mock("../DocumentsTree", () => ({
  __esModule: true,
  default: (props: { projectId?: string }) => (
    <div data-testid="documents-tree" data-project-id={props.projectId} />
  )
}));

const WORKFLOW_EDIT_ONLY = ["nodes", "settings", "history", "favorites"];

const renderPanel = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <PanelLeft />
    </ThemeProvider>
  );

beforeEach(() => {
  mockActiveProject = "project-a";
  usePanelStore.getState().setVisibility(true);
  usePanelStore.getState().setActiveView("workflows");
});

it("offers every non-workflow-edit top-level view as a tab", () => {
  renderPanel();

  for (const category of LEFT_PANEL_TOP_LEVEL) {
    const tab = screen.queryByLabelText(category.label);
    if (WORKFLOW_EDIT_ONLY.includes(category.id)) {
      expect(tab).not.toBeInTheDocument();
    } else {
      expect(tab).toBeInTheDocument();
    }
  }
});

it("keeps the consolidated document tree and utility views in the mobile tab row", () => {
  renderPanel();

  const groups = Array.from(document.querySelectorAll(".mobile-tab-group"));
  expect(groups).toHaveLength(1);
  expect(
    groups.map((group) =>
      Array.from(group.querySelectorAll("button")).map((button) =>
        button.getAttribute("aria-label")
      )
    )
  ).toEqual([
    [
      "Projects",
      "Chats",
      "Project files",
      "Library",
      "References",
      "Examples",
      "More"
    ]
  ]);
  expect(screen.queryByLabelText("Workflows")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Apps")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Sketches")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Assets")).not.toBeInTheDocument();
});

it("offers Projects in the workspace shell", async () => {
  const user = userEvent.setup();
  renderPanel();

  const projects = screen.getByLabelText("Projects");
  expect(projects).toBeInTheDocument();

  await user.click(projects);
});

it("reaches files directly and utility pages through More", async () => {
  const user = userEvent.setup();
  renderPanel();

  expect(screen.getByLabelText("Project files")).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  await user.click(screen.getByLabelText("More"));

  // Downloads, Help and Tutorials live in More. Settings has the gear,
  // Examples the rail icon, and the asset library the Library panel.
  expect(screen.getByText("Downloads")).toBeInTheDocument();
  expect(screen.getByText("Help")).toBeInTheDocument();
  expect(screen.getByText("Tutorials")).toBeInTheDocument();
  expect(screen.queryByText("Settings")).not.toBeInTheDocument();
  expect(screen.queryByText("Assets")).not.toBeInTheDocument();
  // The tab row's Examples icon has a label, not text: no More row is named so.
  expect(screen.queryByText("Examples")).not.toBeInTheDocument();
  expect(screen.queryByText(/workspace/i)).not.toBeInTheDocument();
  expect(screen.queryByTestId("workflow-list")).not.toBeInTheDocument();
  expect(screen.queryByTestId("create-workflow")).not.toBeInTheDocument();

  await user.click(screen.getByLabelText("Project files"));
  expect(screen.getByTestId("workspace-tree")).toBeInTheDocument();
  expect(screen.queryByText("Downloads")).not.toBeInTheDocument();
});

it("searches nested panels and application destinations together", async () => {
  const user = userEvent.setup();
  renderPanel();

  await user.click(screen.getByLabelText("More"));
  await user.type(
    screen.getByRole("textbox", { name: "Search all panels" }),
    "downloads"
  );

  expect(screen.getByText("Downloads")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Favorite nodes/ })).toBeNull();
  expect(screen.queryByText("Workflow tools")).toBeNull();
});

it("opens the Examples tab from the Examples icon and closes the sheet", async () => {
  const user = userEvent.setup();
  mockOpenPageTab.mockClear();
  renderPanel();

  await user.click(screen.getByLabelText("Examples"));

  expect(mockOpenPageTab).toHaveBeenCalledWith("examples");
  expect(usePanelStore.getState().panel.activeView).not.toBe("examples");
  expect(usePanelStore.getState().panel.isVisible).toBe(false);
});

it("shows Chats in place of a persisted Examples panel view", () => {
  usePanelStore.getState().setActiveView("examples");
  renderPanel();

  expect(screen.getByTestId("chat-list")).toBeInTheDocument();
  expect(usePanelStore.getState().panel.activeView).toBe("chats");
});

it("switches the sheet to the view whose tab was tapped", async () => {
  const user = userEvent.setup();
  renderPanel();

  await user.click(screen.getByLabelText("Chats"));
  expect(usePanelStore.getState().panel.activeView).toBe("chats");
  expect(screen.getByTestId("chat-list")).toHaveAttribute(
    "data-project-id",
    "project-a"
  );
  expect(screen.queryByTestId("create-chat")).not.toBeInTheDocument();

  await user.click(screen.getByLabelText("Project files"));
  expect(usePanelStore.getState().panel.activeView).toBe("files");
  expect(screen.getByTestId("workspace-tree")).toBeInTheDocument();
});

it("opens global skills from More without a create control", async () => {
  const user = userEvent.setup();
  renderPanel();

  await user.click(screen.getByLabelText("More"));
  await user.click(screen.getByRole("button", { name: /^Skills\b/ }));

  expect(screen.getByTestId("skill-list")).toBeInTheDocument();
  expect(screen.queryByTestId("create-skill")).not.toBeInTheDocument();
});

it("scopes the workspace tree to the active project", async () => {
  const user = userEvent.setup();
  renderPanel();

  await user.click(screen.getByLabelText("Project files"));
  expect(screen.getByTestId("workspace-tree")).toHaveAttribute(
    "data-project-id",
    "project-a"
  );
});

describe("project sections", () => {
  const sections = [
    { tab: "Chats", testId: "chat-list" },
    { tab: "Project files", testId: "workspace-tree" }
  ];

  it.each(sections)(
    "shows the project name above $tab",
    async ({ tab, testId }) => {
      const user = userEvent.setup();
      renderPanel();

      await user.click(screen.getByLabelText(tab));

      expect(
        screen.getByRole("heading", { name: "Project A" })
      ).toBeInTheDocument();
      expect(screen.getByTestId(testId)).toHaveAttribute(
        "data-project-id",
        "project-a"
      );
    }
  );

  it("switches both sections to the other project", async () => {
    const user = userEvent.setup();
    const view = renderPanel();

    mockActiveProject = "project-b";
    view.rerender(
      <ThemeProvider theme={mockTheme}>
        <PanelLeft key="b" />
      </ThemeProvider>
    );

    for (const { tab, testId } of sections) {
      await user.click(screen.getByLabelText(tab));
      expect(
        screen.getByRole("heading", { name: "Project B" })
      ).toBeInTheDocument();
      expect(screen.getByTestId(testId)).toHaveAttribute(
        "data-project-id",
        "project-b"
      );
    }
  });

  it("leaves views outside the project sections without the name", async () => {
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByLabelText("Library"));

    expect(
      screen.queryByRole("heading", { name: "Project A" })
    ).not.toBeInTheDocument();
  });
});

it("lists the active project's entities from the rail", async () => {
  const user = userEvent.setup();
  renderPanel();

  await user.click(screen.getByLabelText("References"));
  expect(screen.getByTestId("entity-list")).toHaveAttribute(
    "data-project-id",
    "project-a"
  );
  expect(screen.queryByTestId("documents-tree")).not.toBeInTheDocument();
});

it("maps a legacy document view to the files tree", () => {
  usePanelStore.getState().setActiveView("storyboards");
  renderPanel();

  expect(screen.getByTestId("workspace-tree")).toBeInTheDocument();
  expect(screen.queryByTestId("storyboard-list")).not.toBeInTheDocument();
});
