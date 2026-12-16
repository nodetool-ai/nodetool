/**
 * The app bar holds only app-scope controls. Document controls (View/Edit and
 * the rest) live in each document's own bar.
 */
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../__mocks__/themeMock";
import {
  useWorkspaceTabsStore,
  type WorkspaceTabType
} from "../../../stores/WorkspaceTabsStore";
import { useNewTabMenuStore } from "../../../stores/NewTabMenuStore";
import { useSettingsStore } from "../../../stores/SettingsStore";
import { SUPPORTS_BOTH_MODES } from "../WorkspaceDocumentBar";

let mockIsMobile = false;

jest.mock("@mui/material", () => {
  const actual = jest.requireActual("@mui/material");
  return {
    ...actual,
    useMediaQuery: () => mockIsMobile
  };
});

jest.mock("../../../contexts/WorkflowManagerContext", () => ({
  useWorkflowManagerStore: () => ({ getState: () => ({ openWorkflows: [] }) })
}));
jest.mock("../../../hooks/useRenameDocument", () => ({
  useRenameDocument: () => jest.fn()
}));
jest.mock("../../../hooks/useWorkspaceDocumentClose", () => ({
  useWorkspaceDocumentClose: () => ({
    closeDocument: jest.fn(),
    closeOtherDocuments: jest.fn(),
    closeAllDocuments: jest.fn()
  })
}));
jest.mock("../../projects/ProjectSelector", () => ({
  __esModule: true,
  default: () => <button type="button">Project control</button>
}));
jest.mock("../OpenMenu", () => ({
  __esModule: true,
  default: ({ open }: { open: boolean }) =>
    open ? <div role="menu" aria-label="New menu" /> : null
}));
jest.mock("../WorkspaceTabItem", () => ({
  __esModule: true,
  default: ({
    tab,
    isActive
  }: {
    tab: { title: string };
    isActive: boolean;
  }) => (
    <div role="tab" className={isActive ? "tab active" : "tab"}>
      {tab.title}
    </div>
  )
}));
jest.mock("../../panels/NotificationButton", () => ({
  __esModule: true,
  default: () => <button type="button">Notifications</button>
}));
jest.mock("../../panels/SettingsHeaderButton", () => ({
  __esModule: true,
  default: () => <button type="button">Settings</button>
}));
jest.mock("../../panels/MobileRailLauncher", () => ({
  __esModule: true,
  default: () => <button type="button">Browse</button>
}));
jest.mock("../../timeline/ActivityIndicator", () => ({
  ActivityIndicator: () => null
}));

import WorkspaceTabBar from "../WorkspaceTabBar";

const TAB_TYPES = Object.keys(SUPPORTS_BOTH_MODES) as WorkspaceTabType[];

describe("WorkspaceTabBar", () => {
  beforeEach(() => {
    mockIsMobile = false;
    useNewTabMenuStore.setState({ open: false });
    useSettingsStore.getState().setWorkbenchLayout(false);
  });

  it.each(TAB_TYPES)("renders no document controls for a %s tab", (type) => {
    const tab = {
      id: `${type}:doc`,
      type,
      ref: "doc",
      mode: "edit" as const,
      title: "Doc"
    };
    useWorkspaceTabsStore.setState({
      tabs: [tab],
      activeTabId: tab.id,
      activeProjectId: null
    });

    const { container } = render(
      <ThemeProvider theme={mockTheme}>
        <WorkspaceTabBar />
      </ThemeProvider>
    );

    expect(screen.queryByRole("button", { name: "View" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Document mode" })).toBeNull();
    const rightEdge = container.querySelector(".right-actions") as HTMLElement;
    expect(
      within(rightEdge)
        .getAllByRole("button")
        .map((button) => button.textContent)
    ).toEqual(["Notifications", "Settings"]);
  });

  it("puts a labeled + New button after the last tab with an open state", async () => {
    const user = userEvent.setup();
    useSettingsStore.getState().setWorkbenchLayout(true);
    const tabs = ["a", "b"].map((ref) => ({
      id: `text:${ref}`,
      type: "text" as const,
      ref,
      mode: "view" as const,
      title: ref.toUpperCase()
    }));
    useWorkspaceTabsStore.setState({
      tabs,
      activeTabId: tabs[0].id,
      activeProjectId: null
    });

    render(
      <ThemeProvider theme={mockTheme}>
        <WorkspaceTabBar />
      </ThemeProvider>
    );

    const newTab = screen.getByRole("button", { name: "Open or create a tab" });
    expect(newTab).toHaveTextContent("New");
    expect(newTab).toHaveClass("MuiButton-outlined");
    expect(newTab).toHaveAttribute("aria-expanded", "false");
    const lastTab = screen.getAllByRole("tab").at(-1) as HTMLElement;
    expect(
      lastTab.compareDocumentPosition(newTab) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    await user.click(newTab);
    expect(newTab).toHaveAttribute("aria-expanded", "true");
    expect(newTab).toHaveClass("is-open");
  });

  it("scrolls a newly active tab into view", () => {
    useSettingsStore.getState().setWorkbenchLayout(true);
    const scrollIntoView = jest.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      const tabs = ["a", "b", "c"].map((ref) => ({
        id: `text:${ref}`,
        type: "text" as const,
        ref,
        mode: "view" as const,
        title: ref.toUpperCase()
      }));
      useWorkspaceTabsStore.setState({
        tabs,
        activeTabId: tabs[0].id,
        activeProjectId: null
      });
      render(
        <ThemeProvider theme={mockTheme}>
          <WorkspaceTabBar />
        </ThemeProvider>
      );
      scrollIntoView.mockClear();

      act(() => {
        useWorkspaceTabsStore.setState({ activeTabId: tabs[2].id });
      });

      expect(scrollIntoView).toHaveBeenCalledWith({
        block: "nearest",
        inline: "nearest"
      });
      const scrolled = scrollIntoView.mock.instances.at(-1) as HTMLElement;
      expect(scrolled.classList.contains("active")).toBe(true);
      expect(scrolled.textContent).toContain("C");
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it("hides the tab strip outside Edit when Workbench layout is off and shows it inside Edit", () => {
    const viewTab = {
      id: "application:app-1",
      type: "application" as const,
      ref: "app-1",
      mode: "view" as const,
      title: "Vary Image"
    };
    const editTab = {
      id: "workflow:wf-1",
      type: "workflow" as const,
      ref: "wf-1",
      mode: "edit" as const,
      title: "Vary Image"
    };
    useWorkspaceTabsStore.setState({
      tabs: [viewTab, editTab],
      activeTabId: viewTab.id,
      activeProjectId: null
    });

    render(
      <ThemeProvider theme={mockTheme}>
        <WorkspaceTabBar />
      </ThemeProvider>
    );

    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.getByRole("button", { name: "Home" })).toBeInTheDocument();

    act(() => {
      useWorkspaceTabsStore.setState({ activeTabId: editTab.id });
    });

    expect(screen.getAllByRole("tab")).toHaveLength(2);
  });

  describe("mobile header", () => {
    beforeEach(() => {
      mockIsMobile = true;
    });

    it("renders a single header row without ProjectSelector or MobileDocumentSelector", () => {
      const tab = {
        id: "workflow:wf-1",
        type: "workflow" as const,
        ref: "wf-1",
        mode: "edit" as const,
        title: "Batch Thumbnail Upscaler"
      };
      useWorkspaceTabsStore.setState({
        tabs: [tab],
        activeTabId: tab.id,
        activeProjectId: null
      });

      const { container } = render(
        <ThemeProvider theme={mockTheme}>
          <WorkspaceTabBar />
        </ThemeProvider>
      );

      expect(container.querySelectorAll(".mobile-row")).toHaveLength(1);
      expect(screen.queryByText("Project control")).toBeNull();
      expect(container.querySelector(".document-selector")).toBeNull();
      expect(screen.getByRole("button", { name: "Browse" })).toBeInTheDocument();

      const titleEl = screen.getByText("Batch Thumbnail Upscaler");
      expect(titleEl).toBeInTheDocument();
      expect(titleEl.closest("button")).toBeNull();
      expect(container.querySelector(".mobile-title-glyph")).toBeNull();

      expect(
        screen.getByRole("button", { name: "Open or create a tab" })
      ).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Settings" })).toBeInTheDocument();
    });

    it("renders entity tab titles cleanly without an unexplained colored dot", () => {
      const entityTab = {
        id: "entity:ent-1",
        type: "entity" as const,
        ref: "ent-1",
        mode: "edit" as const,
        title: "Marta"
      };
      useWorkspaceTabsStore.setState({
        tabs: [entityTab],
        activeTabId: entityTab.id,
        activeProjectId: null
      });

      const { container } = render(
        <ThemeProvider theme={mockTheme}>
          <WorkspaceTabBar />
        </ThemeProvider>
      );

      expect(screen.getByText("Marta")).toBeInTheDocument();
      expect(container.querySelector(".mobile-title-glyph")).toBeNull();
    });

    it("shows Home when no document tab is active and toggles the New menu from +", async () => {
      const user = userEvent.setup();
      useWorkspaceTabsStore.setState({
        tabs: [],
        activeTabId: null,
        activeProjectId: null
      });

      render(
        <ThemeProvider theme={mockTheme}>
          <WorkspaceTabBar />
        </ThemeProvider>
      );

      expect(screen.getByText("Home")).toBeInTheDocument();

      await user.click(
        screen.getByRole("button", { name: "Open or create a tab" })
      );
      expect(screen.getByRole("menu", { name: "New menu" })).toBeInTheDocument();
    });
  });
});
