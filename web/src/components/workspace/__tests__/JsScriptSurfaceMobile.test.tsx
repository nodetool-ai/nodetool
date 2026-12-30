/**
 * JsScriptSurface — mobile layout
 *
 * On a phone the editor, run console, script settings, and assistant collapse
 * to one pane behind a segmented switcher. Every pane stays mounted so Monaco's
 * model and the console output survive a switch; only one is displayed.
 */

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { EditorHostProvider } from "@nodetool-ai/editor-kit/host";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { useJsScriptBindings } from "../../../editor_host/jsScript/useJsScriptBindings";

import JsScriptSurface from "../JsScriptSurface";
import mockTheme from "../../../__mocks__/themeMock";

jest.mock("../../../hooks/useMediaQuery", () => ({
  __esModule: true,
  default: () => true,
  useMediaQuery: () => true
}));

jest.mock("../WorkspaceDocumentBar", () => ({
  __esModule: true,
  default: ({ tab }: { tab: { title: string } }) => (
    <div role="toolbar" aria-label={`${tab.title} document`} />
  )
}));

const tab = {
  id: "jsscript:script-1",
  type: "jsscript" as const,
  ref: "script-1",
  mode: "edit" as const,
  title: "My script"
};

jest.mock("../../../editor_host/jsScript/useJsScriptBindings", () => ({
  useJsScriptBindings: jest.fn(() => ({ host: {}, sync: {} }))
}));
jest.mock("@nodetool-ai/jsscript-editor", () => ({
  ...jest.requireActual("@nodetool-ai/jsscript-editor/store"),
  JsScriptEditor: ({
    instance,
    documentId,
    slots
  }: import("@nodetool-ai/jsscript-editor").JsScriptEditorProps) => {
    const { JsScriptProvider } = jest.requireActual(
      "@nodetool-ai/jsscript-editor/store"
    );
    const Layout = slots!.layout!;
    return (
      <JsScriptProvider instance={instance}>
        <Layout
          instance={instance!}
          documentId={documentId}
          readOnly={false}
          loadState="ready"
        />
      </JsScriptProvider>
    );
  }
}));
jest.mock("../../../editor_host/jsScript/useJsScriptAgentBridge", () => ({
  useJsScriptAgentBridge: jest.fn()
}));
jest.mock("../../../hooks/useDocumentUndoShortcuts", () => ({
  useDocumentUndoShortcuts: jest.fn()
}));

jest.mock("@nodetool-ai/jsscript-editor/JsScriptEditorPane", () => () => (
  <div data-testid="editor-pane" />
));
jest.mock("../../../editor_host/jsScript/JsScriptRunConsole", () => () => (
  <div data-testid="run-console" />
));
jest.mock("@nodetool-ai/jsscript-editor/JsScriptSettingsPanel", () => () => (
  <div data-testid="settings-panel" />
));
jest.mock("../../../editor_host/jsScript/JsScriptAgentPanel", () => () => (
  <div data-testid="agent-panel" />
));

jest.mock("../../../stores/WorkspaceTabsStore", () => ({
  creationProjectId: () => "mobile",
  useWorkspaceTabsStore: (
    selector: (state: { setTitle: jest.Mock }) => unknown
  ) => selector({ setTitle: jest.fn() })
}));

const renderSurface = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <JsScriptSurface refId="script-1" mode="edit" active tab={tab} />
    </ThemeProvider>
  );

/** The pane wrapper is the displayed ancestor of the mocked child. */
const paneOf = (testId: string): HTMLElement =>
  screen.getByTestId(testId).parentElement as HTMLElement;

describe("JsScriptSurface on mobile", () => {
  it("isolates pending run results when another project opens the same script ID", () => {
    const first = createMemoryHost({ projectId: "first" });
    const second = createMemoryHost({ projectId: "second" });
    const page = (host: typeof first) => (
      <EditorHostProvider host={host}>
        <ThemeProvider theme={mockTheme}>
          <JsScriptSurface refId={tab.ref} mode="edit" active tab={tab} />
        </ThemeProvider>
      </EditorHostProvider>
    );
    const view = render(page(first));
    try {
      const bindings = jest.mocked(useJsScriptBindings);
      const source = bindings.mock.calls.at(-1)![1];
      view.rerender(page(second));
      const target = bindings.mock.calls.at(-1)![1];
      act(() =>
        source.store.getState().setLastRun(tab.ref, {
          ok: true,
          logs: [],
          duration_ms: 10,
          outputs: { result: "source only" }
        })
      );
      expect(source.store.getState().lastRun[tab.ref]).toBeDefined();
      expect(target.store.getState().lastRun[tab.ref]).toBeUndefined();
    } finally {
      view.unmount();
      first.dispose();
      second.dispose();
    }
  });

  it("keeps every pane mounted and shows the code pane first", () => {
    renderSurface();

    expect(screen.getByTestId("editor-pane")).toBeInTheDocument();
    expect(screen.getByTestId("run-console")).toBeInTheDocument();
    expect(screen.getByTestId("settings-panel")).toBeInTheDocument();
    expect(screen.getByTestId("agent-panel")).toBeInTheDocument();

    expect(paneOf("editor-pane")).toHaveStyle({ display: "flex" });
    expect(paneOf("run-console")).toHaveStyle({ display: "none" });
  });

  it("switches the displayed pane without unmounting the editor", async () => {
    const user = userEvent.setup();
    renderSurface();

    await user.click(screen.getByRole("tab", { name: /run/i }));

    expect(screen.getByTestId("editor-pane")).toBeInTheDocument();
    expect(paneOf("editor-pane")).toHaveStyle({ display: "none" });
    expect(paneOf("run-console")).toHaveStyle({ display: "flex" });
  });

  it("does not render the desktop side dock", () => {
    renderSurface();

    expect(
      screen.queryByLabelText("Resize JS script assistant")
    ).not.toBeInTheDocument();
  });
});
