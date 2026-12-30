import { render, screen } from "@testing-library/react";

const globalTab = (type: string, ref: string, title: string) => ({
  id: `${type}:${ref}`,
  type,
  ref,
  mode: "view",
  title
});

const workspaceTabsState = {
  tabs: [] as ReturnType<typeof globalTab>[],
  activeTabId: null as string | null,
  activeProjectId: null as string | null,
  setTitle: jest.fn()
};
jest.mock("../../../stores/WorkspaceTabsStore", () => ({
  ...jest.requireActual("../../../stores/WorkspaceTabsStore"),
  useWorkspaceTabsStore: (
    selector: (state: typeof workspaceTabsState) => unknown
  ) => selector(workspaceTabsState)
}));

const workflowManagerState = {
  setCurrentWorkflowId: jest.fn(),
  openWorkflows: []
};
jest.mock("../../../contexts/WorkflowManagerContext", () => ({
  useWorkflowManager: (
    selector: (state: typeof workflowManagerState) => unknown
  ) => selector(workflowManagerState)
}));

const mockSetPanelVisibility = jest.fn();
const panelState = {
  panel: { isVisible: false, isDragging: false, panelSize: 0 },
  setVisibility: mockSetPanelVisibility
};
jest.mock("../../../stores/PanelStore", () => ({
  usePanelStore: Object.assign(
    (selector: (state: typeof panelState) => unknown) => selector(panelState),
    { getState: () => panelState, subscribe: () => () => undefined }
  )
}));

jest.mock("../../../hooks/useWorkspaceMenuShortcuts", () => ({
  useWorkspaceMenuShortcuts: jest.fn()
}));
jest.mock("../../../hooks/useMediaQuery", () => ({
  __esModule: true,
  default: () => false,
  useMediaQuery: () => false
}));
jest.mock("@mui/material/styles", () => ({
  ...jest.requireActual("@mui/material/styles"),
  useTheme: () => ({
    breakpoints: { down: () => "@media(max-width: 600px)" },
    shape: { borderRadius: 8 },
    spacing: (factor: number) => `${factor * 8}px`,
    vars: {
      palette: {
        action: { hover: "#f5f5f5" },
        c_app_header: "#ffffff",
        divider: "#dddddd",
        text: { primary: "#111111" }
      }
    }
  })
}));

// The real spinner styles itself from theme fields the mocked theme lacks.
jest.mock("../../ui_primitives", () => ({
  ...jest.requireActual("../../ui_primitives"),
  LoadingSpinner: () => <div role="status" aria-label="Loading" />
}));
jest.mock("../../panels/FrontendToolRuntimeSync", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../WorkspaceTabBar", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../TabContent", () => ({
  __esModule: true,
  default: () => <div>Tab surface</div>
}));
jest.mock("../../projects/NewProjectSurface", () => ({
  __esModule: true,
  default: () => <div>New project</div>
}));
jest.mock("../../panels/PanelLeft", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../../panels/PanelRight", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../../panels/PanelBottom", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../../node_editor/Alert", () => ({
  __esModule: true,
  default: () => <div>Notification popups</div>
}));

import WorkspaceShell from "../WorkspaceShell";

describe("WorkspaceShell global tabs", () => {
  // A global tab carries no project, so a project-scoped visible set dropped
  // it and the empty state rendered its New Project surface underneath the
  // active tab's layer — both are `position: absolute; inset: 0`.
  it.each([
    ["project-list", "projects", "Projects"],
    ["project-new", "new", "New project"]
  ])(
    "renders no empty state behind an active %s tab inside a project",
    async (type, ref, title) => {
      const tab = globalTab(type, ref, title);
      workspaceTabsState.tabs = [tab];
      workspaceTabsState.activeTabId = tab.id;
      workspaceTabsState.activeProjectId = "project-1";

      const { container } = render(<WorkspaceShell />);

      expect(await screen.findByText("Tab surface")).toBeInTheDocument();
      expect(container.querySelector(".workspace-empty")).toBeNull();
    }
  );

  it("mounts notification popups on a tab that is not a workflow editor", async () => {
    const tab = globalTab("project-list", "projects", "Projects");
    workspaceTabsState.tabs = [tab];
    workspaceTabsState.activeTabId = tab.id;
    workspaceTabsState.activeProjectId = "project-1";

    render(<WorkspaceShell />);

    expect(await screen.findByText("Notification popups")).toBeInTheDocument();
  });

  it("still shows the empty state when the active project has no tabs", async () => {
    workspaceTabsState.tabs = [];
    workspaceTabsState.activeTabId = null;
    workspaceTabsState.activeProjectId = "project-1";

    render(<WorkspaceShell />);

    expect(await screen.findByText("New project")).toBeInTheDocument();
  });

  it("auto-collapses any open left drawer when switching to the Settings page tab", () => {
    mockSetPanelVisibility.mockClear();
    panelState.panel.isVisible = true;
    const docsTab = globalTab("page", "documents", "Documents");
    const settingsTab = globalTab("page", "settings", "Settings");
    workspaceTabsState.tabs = [docsTab, settingsTab];
    workspaceTabsState.activeTabId = docsTab.id;
    workspaceTabsState.activeProjectId = "project-1";

    const { rerender } = render(<WorkspaceShell />);
    expect(mockSetPanelVisibility).not.toHaveBeenCalled();

    workspaceTabsState.activeTabId = settingsTab.id;
    rerender(<WorkspaceShell />);
    expect(mockSetPanelVisibility).toHaveBeenCalledWith(false);
  });
});
