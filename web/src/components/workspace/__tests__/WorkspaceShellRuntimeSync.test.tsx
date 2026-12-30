import { act, render, screen } from "@testing-library/react";

const workspaceTabsState = {
  tabs: [],
  activeTabId: null,
  activeProjectId: null,
  setTitle: jest.fn()
};
jest.mock("../../../stores/WorkspaceTabsStore", () => ({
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

const panelState = {
  panel: { isVisible: false, isDragging: false, panelSize: 0 }
};
const panelListeners = new Set<() => void>();
jest.mock("../../../stores/PanelStore", () => ({
  usePanelStore: Object.assign(
    (selector: (state: typeof panelState) => unknown) => selector(panelState),
    {
      getState: () => panelState,
      subscribe: (listener: () => void) => {
        panelListeners.add(listener);
        return () => panelListeners.delete(listener);
      }
    }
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
jest.mock("../../panels/FrontendToolRuntimeSync", () => ({
  __esModule: true,
  default: () => <div data-testid="frontend-tool-runtime-sync" />
}));
jest.mock("../WorkspaceTabBar", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../WorkspaceTabLayer", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children
}));
jest.mock("../TabContent", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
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
jest.mock("../../node_editor/Alert", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);

import WorkspaceShell from "../WorkspaceShell";
import { TOOLBAR_WIDTH } from "../../../config/constants";

// First in the file: the lazy home surface suspends only until it has loaded once.
describe("WorkspaceShell first load", () => {
  it("shows a loading indicator while the home surface loads", async () => {
    render(<WorkspaceShell />);

    expect(screen.getByRole("status", { name: "Loading" })).toBeInTheDocument();
    expect(await screen.findByText("New project")).toBeInTheDocument();
    expect(
      screen.queryByRole("status", { name: "Loading" })
    ).not.toBeInTheDocument();
  });
});

describe("WorkspaceShell frontend tool runtime", () => {
  it("initializes the runtime while the New Project surface is active", async () => {
    render(<WorkspaceShell />);

    expect(await screen.findByText("New project")).toBeInTheDocument();
    expect(
      screen.getByTestId("frontend-tool-runtime-sync")
    ).toBeInTheDocument();
  });
});

describe("WorkspaceShell drawer gutter", () => {
  it("publishes the left drawer's width for guided flows and follows resizes", () => {
    const { container } = render(<WorkspaceShell />);
    const shell = container.querySelector<HTMLElement>(".workspace-shell");

    expect(shell?.style.getPropertyValue("--workspace-drawer-gutter")).toBe(
      `${TOOLBAR_WIDTH}px`
    );

    act(() => {
      panelState.panel = { isVisible: true, isDragging: false, panelSize: 600 };
      panelListeners.forEach((listener) => listener());
    });

    expect(shell?.style.getPropertyValue("--workspace-drawer-gutter")).toBe(
      "600px"
    );
  });
});
