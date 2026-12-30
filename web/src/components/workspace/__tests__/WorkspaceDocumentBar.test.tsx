import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../__mocks__/themeMock";
import {
  useWorkspaceTabsStore,
  type WorkspaceTab
} from "../../../stores/WorkspaceTabsStore";
import { useCloudSyncStatusStore } from "../../../stores/CloudSyncStatusStore";
import WorkspaceDocumentBar, {
  type WorkspaceDocumentBarProps
} from "../WorkspaceDocumentBar";

let phone = false;

jest.mock("../../../hooks/useMediaQuery", () => ({
  __esModule: true,
  default: () => phone,
  useMediaQuery: () => phone
}));

jest.mock("../../../hooks/useRenameDocument", () => ({
  useRenameDocument: () => jest.fn()
}));

let guestPage = false;
jest.mock("../../../lib/guestSession", () => ({
  ...jest.requireActual("../../../lib/guestSession"),
  isGuestPage: () => guestPage
}));

const defaultTab: WorkspaceTab = {
  id: "text:a",
  type: "text",
  ref: "a",
  mode: "edit",
  title: "Konzept B"
};

const renderBar = (
  tab: WorkspaceTab = defaultTab,
  props?: Partial<WorkspaceDocumentBarProps>
) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <WorkspaceDocumentBar tab={tab} status={<span>status</span>} {...props} />
    </ThemeProvider>
  );

describe("WorkspaceDocumentBar", () => {
  afterEach(() => {
    cleanup();
    phone = false;
    guestPage = false;
    useCloudSyncStatusStore.setState({ statuses: {} });
    useWorkspaceTabsStore.setState({ tabs: [], activeTabId: null });
  });

  it("shows the cloud window's synchronization status in place of the editor's save readout", () => {
    useCloudSyncStatusStore.getState().report("text:a", "changesWaiting");
    renderBar();

    expect(screen.getByRole("status")).toHaveTextContent("Changes waiting");
    expect(screen.queryByText("status")).toBeNull();
  });

  it("leaves the name to the tab on desktop", () => {
    renderBar();

    expect(
      screen.getByRole("toolbar", { name: "Konzept B document" })
    ).toBeInTheDocument();
    expect(screen.queryByText("Konzept B")).toBeNull();
    expect(screen.getByText("status")).toBeInTheDocument();
  });

  it("leaves the name to the document selector on phones", () => {
    phone = true;
    renderBar();

    expect(screen.queryByText("Konzept B")).toBeNull();
  });

  it("renders labeled View/Edit mode options on dual-mode document tabs and switches modes", async () => {
    const user = userEvent.setup();
    const docTab: WorkspaceTab = {
      id: "text:doc-1",
      type: "text",
      ref: "doc-1",
      mode: "view",
      title: "Notes"
    };
    useWorkspaceTabsStore.setState({ tabs: [docTab], activeTabId: docTab.id });

    const { rerender } = renderBar(docTab);

    expect(
      screen.getByRole("group", { name: "Document mode" })
    ).toBeInTheDocument();
    const viewButton = screen.getByRole("button", { name: "View" });
    const editButton = screen.getByRole("button", { name: "Edit" });
    expect(viewButton).toHaveTextContent("View");
    expect(editButton).toHaveTextContent("Edit");
    expect(viewButton).toHaveAttribute("aria-pressed", "true");
    expect(editButton).toHaveAttribute("aria-pressed", "false");

    await user.click(editButton);
    expect(useWorkspaceTabsStore.getState().tabs[0]?.mode).toBe("edit");

    const editTab: WorkspaceTab = { ...docTab, mode: "edit" };
    rerender(
      <ThemeProvider theme={mockTheme}>
        <WorkspaceDocumentBar tab={editTab} status={<span>status</span>} />
      </ThemeProvider>
    );
    expect(screen.getByRole("button", { name: "Edit" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    await user.click(screen.getByRole("button", { name: "View" }));
    expect(useWorkspaceTabsStore.getState().tabs[0]?.mode).toBe("view");
  });

  it("renders labeled Use/Edit mode options on application tabs and switches modes", async () => {
    const user = userEvent.setup();
    const appTab: WorkspaceTab = {
      id: "application:app-1",
      type: "application",
      ref: "app-1",
      mode: "view",
      title: "Translator"
    };
    useWorkspaceTabsStore.setState({ tabs: [appTab], activeTabId: appTab.id });

    const { rerender } = renderBar(appTab);

    expect(
      screen.getByRole("group", { name: "Document mode" })
    ).toBeInTheDocument();
    const useButton = screen.getByRole("button", { name: "Use" });
    const editButton = screen.getByRole("button", { name: "Edit" });
    expect(useButton).toHaveTextContent("Use");
    expect(editButton).toHaveTextContent("Edit");
    expect(screen.queryByRole("button", { name: "View" })).toBeNull();
    expect(useButton).toHaveAttribute("aria-pressed", "true");
    expect(editButton).toHaveAttribute("aria-pressed", "false");

    await user.click(editButton);
    expect(useWorkspaceTabsStore.getState().tabs[0]?.mode).toBe("edit");

    const editAppTab: WorkspaceTab = { ...appTab, mode: "edit" };
    rerender(
      <ThemeProvider theme={mockTheme}>
        <WorkspaceDocumentBar tab={editAppTab} status={<span>status</span>} />
      </ThemeProvider>
    );
    expect(screen.getByRole("button", { name: "Edit" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    await user.click(screen.getByRole("button", { name: "Use" }));
    expect(useWorkspaceTabsStore.getState().tabs[0]?.mode).toBe("view");
  });

  it("omits the mode switch on single-mode tabs and when mode is null", () => {
    const workflowTab: WorkspaceTab = {
      id: "workflow:wf-1",
      type: "workflow",
      ref: "wf-1",
      mode: "edit",
      title: "Pipeline"
    };
    const { rerender } = renderBar(workflowTab);

    expect(screen.queryByRole("group", { name: "Document mode" })).toBeNull();

    rerender(
      <ThemeProvider theme={mockTheme}>
        <WorkspaceDocumentBar tab={defaultTab} mode={null} />
      </ThemeProvider>
    );
    expect(screen.queryByRole("group", { name: "Document mode" })).toBeNull();
  });

  it("offers Share for a kind that can be shared, and mode and Share to no guest", () => {
    const board: WorkspaceTab = {
      ...defaultTab,
      id: "storyboard:b",
      type: "storyboard",
      ref: "b"
    };
    const share = () => screen.queryByRole("button", { name: "Share…" });
    const modes = () => screen.queryByRole("button", { name: "View" });

    renderBar(board, { actions: <button>Export</button> });
    expect(share()).toBeInTheDocument();
    expect(modes()).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export" })).toBeInTheDocument();
    cleanup();

    renderBar();
    expect(share()).toBeNull();
    cleanup();

    guestPage = true;
    renderBar(board, { actions: <button>Export</button> });
    expect(share()).toBeNull();
    expect(modes()).toBeNull();
    expect(screen.getByRole("button", { name: "Export" })).toBeInTheDocument();
  });
});
