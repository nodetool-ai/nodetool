import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import WorkflowDocumentBar from "../WorkflowDocumentBar";
import { useSettingsStore } from "../../../stores/SettingsStore";
import { useMiniMapStore } from "../../../stores/MiniMapStore";
import { usePanelStore } from "../../../stores/PanelStore";
import { useRightPanelStore } from "../../../stores/RightPanelStore";

const undo = jest.fn();
const openWorkflowApp = jest.fn();
const convertToJsScript = jest.fn();
let dirty = false;
let saveStates: Record<string, "saving" | "error"> = {};

interface NodeStateMock {
  workflowJSON: () => string;
  workflow: { name: string };
}
interface TemporalStateMock {
  undo: () => void;
  redo: () => void;
  pastStates: unknown[];
  futureStates: unknown[];
}
interface ManagerStateMock {
  workflowSaveStates: Record<string, "saving" | "error">;
  getWorkflow: () => void;
  saveWorkflow: () => void;
}

jest.mock("../../workflows/WorkflowForm", () => ({
  __esModule: true,
  default: ({ workflow }: { workflow: { name: string } }) => (
    <div data-testid="workflow-settings-form">{workflow.name}</div>
  )
}));

jest.mock("../WorkspaceDocumentBar", () => ({
  __esModule: true,
  default: ({
    tab,
    ...slots
  }: {
    tab: { title: string };
    status?: React.ReactNode;
    history?: React.ReactNode;
    mode?: React.ReactNode;
    view?: React.ReactNode;
    actions?: React.ReactNode;
  }) => (
    <div role="toolbar" aria-label={`${tab.title} document`}>
      {slots.status}
      {slots.history}
      {slots.mode}
      {slots.view}
      {slots.actions}
    </div>
  )
}));

jest.mock("../../../contexts/NodeContext", () => ({
  __esModule: true,
  useNodes: <T,>(selector: (s: NodeStateMock) => T) =>
    selector({ workflowJSON: () => "{}", workflow: { name: "Flow" } }),
  useTemporalNodes: <T,>(selector: (s: TemporalStateMock) => T) =>
    selector({ undo, redo: jest.fn(), pastStates: [1], futureStates: [] })
}));

jest.mock("../../../contexts/WorkflowManagerContext", () => ({
  __esModule: true,
  useWorkflowManager: <T,>(selector: (s: ManagerStateMock) => T) =>
    selector({
      workflowSaveStates: saveStates,
      getWorkflow: jest.fn(() => ({
        id: "wf-1",
        name: "Flow",
        graph: { nodes: [], edges: [] }
      })),
      saveWorkflow: jest.fn()
    })
}));

jest.mock("../../../hooks/useWorkflowDirty", () => ({
  useWorkflowDirty: () => dirty
}));

jest.mock("../../../hooks/useWorkflowApp", () => ({
  useWorkflowApp: () => ({ openWorkflowApp, hasApp: false, isPending: false })
}));

jest.mock("../../../hooks/useWorkflowScriptExport", () => ({
  useWorkflowScriptExport: () => ({
    convertToJsScript,
    downloadNodeScript: jest.fn(),
    isExporting: false
  })
}));

jest.mock("../../../hooks/useCanvasConversation", () => ({
  useCanvasConversation: () => ({ conversationCount: 2, chatBusy: false })
}));

const tab = {
  id: "workflow:wf-1",
  type: "workflow" as const,
  ref: "wf-1",
  mode: "edit" as const,
  title: "Flow"
};

const renderBar = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <WorkflowDocumentBar tab={tab} />
    </ThemeProvider>
  );

beforeEach(() => {
  dirty = false;
  saveStates = {};
  jest.clearAllMocks();
  act(() => {
    useSettingsStore.getState().setEditorViewMode("graph");
    useMiniMapStore.getState().setVisible(false);
  });
});

it("reads the autosave state", () => {
  const view = renderBar();
  expect(screen.getByText("Saved")).toBeInTheDocument();
  dirty = true;
  view.rerender(
    <ThemeProvider theme={mockTheme}>
      <WorkflowDocumentBar tab={{ ...tab, title: "Flow 2" }} />
    </ThemeProvider>
  );
  expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
  saveStates = { "wf-1": "saving" };
  view.rerender(
    <ThemeProvider theme={mockTheme}>
      <WorkflowDocumentBar tab={tab} />
    </ThemeProvider>
  );
  expect(screen.getByText("Saving…")).toBeInTheDocument();
});

it("undoes the graph history", async () => {
  renderBar();
  await userEvent.click(screen.getByRole("button", { name: /undo/i }));
  expect(undo).toHaveBeenCalled();
});

it("switches between graph and chain, with no mini map in the bar", async () => {
  renderBar();
  // The mini map toggle sits with the canvas zoom controls.
  expect(
    screen.queryByRole("button", { name: /mini map/i })
  ).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Chain" }));
  expect(useSettingsStore.getState().settings.editorViewMode).toBe("chain");
});

it("toggles Instant update from ⋮", async () => {
  const before = useSettingsStore.getState().settings.instantUpdate;
  renderBar();
  await userEvent.click(screen.getByRole("button", { name: "More actions" }));
  await userEvent.click(
    screen.getByRole("menuitemcheckbox", { name: /Instant update/ })
  );
  expect(useSettingsStore.getState().settings.instantUpdate).toBe(!before);
});

it("shows and hides the inspector", async () => {
  act(() => {
    useRightPanelStore.getState().closeInspector();
  });
  renderBar();
  const toggle = screen.getByRole("button", { name: "Toggle inspector" });
  await userEvent.click(toggle);
  expect(useRightPanelStore.getState().panel.isVisible).toBe(true);
  await userEvent.click(toggle);
  expect(useRightPanelStore.getState().panel.isVisible).toBe(false);
});

it("holds the app and the exports in ⋮", async () => {
  renderBar();
  await userEvent.click(screen.getByRole("button", { name: "More actions" }));
  const menu = screen.getByRole("menu");
  for (const name of [
    "Make app",
    "Download JSON",
    "Convert to JS script",
    "Download Node.js script"
  ]) {
    expect(within(menu).getByText(name)).toBeInTheDocument();
  }
  await userEvent.click(within(menu).getByText("Convert to JS script"));
  expect(convertToJsScript).toHaveBeenCalled();
});

it("anchors Workflow settings in the workflow toolbar popover", async () => {
  renderBar();
  const settingsBtn = screen.getByRole("button", { name: "Workflow settings" });
  expect(settingsBtn).toBeInTheDocument();

  await userEvent.click(settingsBtn);
  expect(screen.getByTestId("workflow-settings-form")).toHaveTextContent(
    "Flow"
  );
});

it("offsets the workflow bar to clear an open left drawer on desktop", () => {
  act(() => {
    usePanelStore.getState().setVisibility(true);
    usePanelStore.getState().setActiveView("files");
    usePanelStore.getState().setSize(372);
  });
  const { container } = renderBar();
  const wrapper = container.firstElementChild as HTMLElement;
  expect(wrapper.style.paddingLeft).toBe("300px");

  // Nodes drawer uses its wider 380px minimum so the bar clears it cleanly.
  act(() => {
    usePanelStore.getState().setActiveView("nodes");
  });
  expect(wrapper.style.paddingLeft).toBe("380px");

  act(() => {
    usePanelStore.getState().setVisibility(false);
  });
});
