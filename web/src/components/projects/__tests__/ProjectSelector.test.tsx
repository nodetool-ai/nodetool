/**
 * The selector is the top-level project boundary. These checks use the real
 * tab store so keyboard selection proves the selected scope changes before a
 * caller starts loading the project's saved session.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../__mocks__/themeMock";
import {
  creationProjectId,
  useWorkspaceTabsStore
} from "../../../stores/WorkspaceTabsStore";
import { ApiErrorCode } from "@nodetool-ai/protocol/api-schemas";

const defaultProjectsData: Array<{
  id: string;
  name: string;
  isPersonal: boolean;
  folder?: { workspace_id: string; path: string | null } | null;
}> = [
  { id: "personal:u1", name: "Personal", isPersonal: true },
  { id: "a", name: "Aurora", isPersonal: false },
  { id: "b", name: "Beacon", isPersonal: false }
];

const projects = {
  data: [...defaultProjectsData],
  isPending: false,
  error: null
};

const documentsQuery = jest.fn();
const menuDocuments = {
  data: [
    {
      type: "timeline",
      ref: "t1",
      name: "Beacon cut",
      updatedAt: "2026-10-02T00:00:00Z"
    },
    {
      type: "script",
      ref: "s1",
      name: "Beacon voiceover",
      updatedAt: "2026-10-03T00:00:00Z"
    }
  ],
  isPending: false,
  error: null
};
const menuChats = {
  data: {
    threads: [
      {
        id: "c1",
        title: "Beacon tagline ideas",
        kind: "chat",
        project_id: "b",
        updated_at: "2026-10-04T00:00:00Z"
      },
      {
        id: "c2",
        title: "",
        kind: "create",
        project_id: "b",
        updated_at: "2026-10-01T00:00:00Z"
      }
    ],
    next: "cursor"
  },
  isPending: false,
  error: null
};
const createProject = jest.fn();
const updateProject = jest.fn();
const restoreTabsQuery = jest.fn();
jest.mock("../../../trpc/client", () => {
  const invalidate = { invalidate: jest.fn() };
  return {
  trpc: {
    useUtils: () => ({
      projects: {
        list: { ...invalidate, setData: jest.fn() },
        archived: invalidate,
        summaries: invalidate,
        unassigned: invalidate,
        get: invalidate
      }
    }),
    threads: {
      list: { useQuery: () => ({ ...menuChats }) }
    },
    projects: {
      list: { useQuery: () => ({ ...projects }) },
      documents: { useQuery: () => ({ ...menuDocuments }) },
      create: {
        useMutation: () => ({ mutateAsync: createProject, isPending: false })
      }
    }
  },
  trpcClient: {
    projects: {
      documents: { query: (...args: unknown[]) => documentsQuery(...args) },
      update: { mutate: (...args: unknown[]) => updateProject(...args) },
      restoreTabs: { query: (...args: unknown[]) => restoreTabsQuery(...args) }
    }
  }
  };
});

import ProjectSelector from "../ProjectSelector";

const renderSelector = (inline = false, mobile = false) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <ProjectSelector inline={inline} mobile={mobile} />
    </ThemeProvider>
  );

beforeAll(() => {
  // jsdom has no layout, so it leaves out the scroll methods.
  Element.prototype.scrollIntoView = jest.fn();
  Element.prototype.scrollTo = jest.fn();
});

beforeEach(() => {
  jest.clearAllMocks();
  projects.data = [...defaultProjectsData];
  restoreTabsQuery.mockResolvedValue([]);
  documentsQuery.mockResolvedValue([
    { type: "script", ref: "a-script", name: "Aurora script" }
  ]);
  useWorkspaceTabsStore.setState({
    tabs: [],
    activeTabId: null,
    activeProjectId: null,
    personalProjectId: null,
    projectSessions: {}
  });
});

describe("ProjectSelector", () => {
  it("switches projects while keeping the home surface open in inline mode", async () => {
    const user = userEvent.setup();
    renderSelector(true);
    await user.click(screen.getByRole("button", { name: "Selected project: Personal" }));
    await user.click(screen.getByRole("menuitem", { name: "Aurora" }));

    await waitFor(() => {
      expect(useWorkspaceTabsStore.getState().activeProjectId).toBe("a");
      expect(useWorkspaceTabsStore.getState().activeTabId).toBe("project-new:new");
    });
    expect(screen.getByRole("button", { name: "Selected project: Aurora" })).toBeInTheDocument();
  });

  it("opens and selects a project with the keyboard", async () => {
    const user = userEvent.setup();
    renderSelector();

    const trigger = screen.getByRole("button", {
      name: "Select project"
    });
    trigger.focus();
    await user.keyboard("{Enter}");

    const aurora = await screen.findByRole("menuitem", { name: "Aurora" });
    aurora.focus();
    await user.keyboard("{Enter}");

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Select project" })
      ).toBeInTheDocument()
    );
    expect(documentsQuery).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("textbox", { name: "Search projects" })
    ).not.toBeInTheDocument();
  });

  it("renders Personal once and selects its real project id", async () => {
    const user = userEvent.setup();
    renderSelector();
    await user.click(
      screen.getByRole("button", { name: "Select project" })
    );
    expect(screen.getAllByRole("menuitem", { name: /Personal/ })).toHaveLength(
      1
    );
    await user.click(screen.getByRole("menuitem", { name: /Personal/ }));
    expect(useWorkspaceTabsStore.getState().activeProjectId).toBe(
      "personal:u1"
    );
    expect(useWorkspaceTabsStore.getState().personalProjectId).toBe(
      "personal:u1"
    );
    expect(useWorkspaceTabsStore.getState().activeTabId).toBeNull();
  });

  it("names the project and offers its home in the mobile header", async () => {
    const user = userEvent.setup();
    useWorkspaceTabsStore.getState().setActiveProjectId("b");
    renderSelector(false, true);

    await user.click(
      screen.getByRole("button", { name: "Selected project: Beacon" })
    );
    await user.click(screen.getByRole("menuitem", { name: "Project home" }));

    expect(useWorkspaceTabsStore.getState().activeTabId).toBe(
      "project-new:new"
    );
  });

  it("lists projects only on a phone, where the document sheet lists documents", async () => {
    const user = userEvent.setup();
    useWorkspaceTabsStore.getState().setActiveProjectId("b");
    renderSelector(false, true);

    await user.click(
      screen.getByRole("button", { name: "Selected project: Beacon" })
    );

    expect(screen.getByRole("menu", { name: "Projects" })).toBeInTheDocument();
    expect(
      screen.queryByRole("menu", { name: "Documents and chats" })
    ).not.toBeInTheDocument();
  });

  it("names the project in the app bar with a Home icon and opens its home on click", async () => {
    const user = userEvent.setup();
    useWorkspaceTabsStore.getState().setActiveProjectId("b");
    renderSelector();

    const home = screen.getByRole("button", {
      name: "Open project home: Beacon"
    });
    expect(home).toHaveTextContent("Beacon");
    expect(home.querySelector(".selector-home-icon")).not.toBeNull();
    await user.click(home);

    expect(useWorkspaceTabsStore.getState().activeTabId).toBe(
      "project-new:new"
    );
    expect(
      screen.getByRole("button", { name: "Open project home: Beacon" })
    ).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("names the app bar control Personal when no project is open", () => {
    renderSelector();

    expect(
      screen.getByRole("button", { name: "Open project home: Personal" })
    ).toBeInTheDocument();
  });

  it("renames the project on a double-click of its name", async () => {
    const user = userEvent.setup();
    updateProject.mockResolvedValue({
      id: "b",
      name: "Lighthouse",
      isPersonal: false
    });
    useWorkspaceTabsStore.getState().setActiveProjectId("b");
    renderSelector();

    await user.dblClick(
      screen.getByRole("button", { name: "Open project home: Beacon" })
    );
    const input = screen.getByRole("textbox", { name: "Project name" });
    await user.clear(input);
    await user.type(input, "Lighthouse{Enter}");

    expect(updateProject).toHaveBeenCalledWith({ id: "b", name: "Lighthouse" });
  });

  it("names and creates a project from the selector menu, then opens its home", async () => {
    const user = userEvent.setup();
    createProject.mockResolvedValue({ id: "c", name: "Comet" });
    renderSelector();
    await user.click(
      screen.getByRole("button", { name: "Select project" })
    );
    await user.click(screen.getByRole("menuitem", { name: "New project" }));
    expect(
      screen.getByRole("button", { name: "Create project" })
    ).toBeDisabled();

    await user.type(screen.getByLabelText("Project name"), "  Comet {Enter}");

    expect(createProject).toHaveBeenCalledWith({ name: "Comet" });
    await waitFor(() => {
      expect(useWorkspaceTabsStore.getState().activeProjectId).toBe("c");
      expect(useWorkspaceTabsStore.getState().activeTabId).toBe("project-new:new");
    });
  });

  it("keeps the dialog open with the error when creating fails", async () => {
    const user = userEvent.setup();
    createProject.mockRejectedValue(new Error("offline"));
    renderSelector();
    await user.click(
      screen.getByRole("button", { name: "Select project" })
    );
    await user.click(screen.getByRole("menuitem", { name: "New project" }));
    await user.type(screen.getByLabelText("Project name"), "Comet");
    await user.click(screen.getByRole("button", { name: "Create project" }));

    expect(
      await screen.findByText("Could not create the project: offline")
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Project name")).toHaveValue("Comet");
    expect(useWorkspaceTabsStore.getState().activeTabId).toBeNull();
  });

  it("puts the compact new-project action above the project list", async () => {
    const user = userEvent.setup();
    renderSelector();
    await user.click(
      screen.getByRole("button", { name: "Select project" })
    );
    const items = screen.getAllByRole("menuitem").map((item) => item.textContent);
    const start = items.findIndex((text) => text?.includes("New project"));
    const personal = items.findIndex((text) => text?.includes("Personal"));
    expect(start).toBe(0);
    expect(personal).toBeGreaterThan(start);
    expect(screen.queryByText("Manage projects")).toBeNull();
  });

  it("ends the project list with All projects, which opens the projects page", async () => {
    const user = userEvent.setup();
    renderSelector();
    await user.click(screen.getByRole("button", { name: "Select project" }));

    const projectList = screen.getByRole("menu", { name: "Projects" });
    const rows = Array.from(projectList.querySelectorAll("[role=menuitem]")).map(
      (item) => item.textContent ?? ""
    );
    expect(rows[rows.length - 1]).toContain("All projects");

    await user.click(screen.getByRole("menuitem", { name: /All projects/ }));

    const state = useWorkspaceTabsStore.getState();
    const active = state.tabs.find((tab) => tab.id === state.activeTabId);
    expect(active).toMatchObject({ type: "project-list" });
  });

  it("keeps the desktop popover focused on switching projects without duplicating documents or chats", async () => {
    const user = userEvent.setup();
    useWorkspaceTabsStore.getState().setActiveProjectId("b");
    renderSelector();
    await user.click(screen.getByRole("button", { name: "Select project" }));

    expect(screen.getByRole("menu", { name: "Projects" })).toBeInTheDocument();
    expect(
      screen.queryByRole("menu", { name: "Documents and chats" })
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Beacon cut")).not.toBeInTheDocument();
    expect(screen.queryByText("Beacon tagline ideas")).not.toBeInTheDocument();

    const search = screen.getByRole("textbox", { name: "Search projects" });
    // "a" starts "Aurora": the menu type-ahead must not move focus there.
    await user.type(search, "aur");
    expect(search).toHaveFocus();
    expect(search).toHaveValue("aur");
    expect(screen.getByRole("menuitem", { name: "Aurora" })).toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "Beacon" })
    ).not.toBeInTheDocument();
  });

  it("leads the phone menu with the project home, then the projects", async () => {
    const user = userEvent.setup();
    useWorkspaceTabsStore.getState().setActiveProjectId("b");
    renderSelector(false, true);
    await user.click(
      screen.getByRole("button", { name: "Selected project: Beacon" })
    );

    const items = screen
      .getAllByRole("menuitem")
      .map((item) => item.textContent ?? "");
    const home = items.findIndex((text) => text.includes("Project home"));
    const newProject = items.findIndex((text) => text.includes("New project"));
    expect(home).toBe(0);
    expect(newProject).toBeGreaterThan(home);
    expect(items.some((text) => text.includes("Beacon tagline ideas"))).toBe(
      false
    );
  });

  it("closes a stale persisted activeProjectId and falls back to Personal when the server reports NOT_FOUND", async () => {
    restoreTabsQuery.mockRejectedValueOnce({
      data: { apiCode: ApiErrorCode.NOT_FOUND }
    });
    useWorkspaceTabsStore.setState({
      tabs: [
        {
          id: "chat:stale-thread",
          type: "chat",
          ref: "stale-thread",
          mode: "view",
          title: "Old chat",
          projectId: "deleted-project"
        }
      ],
      activeTabId: "chat:stale-thread",
      activeProjectId: "deleted-project",
      personalProjectId: "personal:u1",
      projectSessions: {
        "deleted-project": {
          tabIds: ["chat:stale-thread"],
          activeTabId: "chat:stale-thread",
          selectedChatThreadId: "stale-thread"
        }
      }
    });

    renderSelector();

    await waitFor(() => {
      expect(useWorkspaceTabsStore.getState().activeProjectId).toBe(
        "personal:u1"
      );
    });
    expect(creationProjectId()).toBe("personal:u1");
    expect(useWorkspaceTabsStore.getState().tabs).toEqual([]);
    expect(
      useWorkspaceTabsStore.getState().projectSessions["deleted-project"]
    ).toBeUndefined();
  });

  it("keeps an activeProjectId outside the cached list when the server still finds it or verification fails transiently", async () => {
    useWorkspaceTabsStore.setState({
      activeProjectId: "archived-project",
      personalProjectId: "personal:u1"
    });
    const first = renderSelector();
    await waitFor(() =>
      expect(restoreTabsQuery).toHaveBeenCalledWith({
        id: "archived-project",
        tabs: []
      })
    );
    expect(useWorkspaceTabsStore.getState().activeProjectId).toBe(
      "archived-project"
    );
    first.unmount();

    restoreTabsQuery.mockRejectedValueOnce(new Error("offline"));
    useWorkspaceTabsStore.setState({
      activeProjectId: "offline-check-project",
      personalProjectId: "personal:u1"
    });
    renderSelector();
    await waitFor(() =>
      expect(restoreTabsQuery).toHaveBeenCalledWith({
        id: "offline-check-project",
        tabs: []
      })
    );
    expect(useWorkspaceTabsStore.getState().activeProjectId).toBe(
      "offline-check-project"
    );
  });

  describe("Show in folder action", () => {
    const showItemInFolder = jest.fn().mockResolvedValue(undefined);
    let originalApi: unknown;

    beforeEach(() => {
      originalApi = (window as { api?: unknown }).api;
      showItemInFolder.mockClear();
    });

    afterEach(() => {
      (window as { api?: unknown }).api = originalApi;
    });

    it("reveals the active project's local folder on desktop and closes the menu", async () => {
      const user = userEvent.setup();
      (window as { api?: unknown }).api = { showItemInFolder };
      projects.data = [
        { id: "personal:u1", name: "Personal", isPersonal: true },
        { id: "a", name: "Aurora", isPersonal: false },
        {
          id: "b",
          name: "Beacon",
          isPersonal: false,
          folder: { workspace_id: "ws-b", path: "/Users/me/NodeTool/Beacon" }
        }
      ];
      useWorkspaceTabsStore.getState().setActiveProjectId("b");

      renderSelector();
      await user.click(screen.getByRole("button", { name: "Select project" }));

      const revealItem = screen.getByRole("menuitem", {
        name: /Reveal in Finder|Show in File Explorer|Show in file manager/
      });
      await user.click(revealItem);

      expect(showItemInFolder).toHaveBeenCalledWith("/Users/me/NodeTool/Beacon");
      expect(screen.queryByRole("menu", { name: "Projects" })).toBeNull();
    });

    it("reveals the Personal project's local folder when no named project is selected", async () => {
      const user = userEvent.setup();
      (window as { api?: unknown }).api = { showItemInFolder };
      projects.data = [
        {
          id: "personal:u1",
          name: "Personal",
          isPersonal: true,
          folder: {
            workspace_id: "ws-personal",
            path: "/Users/me/NodeTool/Personal"
          }
        },
        { id: "a", name: "Aurora", isPersonal: false }
      ];

      renderSelector();
      await user.click(screen.getByRole("button", { name: "Select project" }));

      const revealItem = screen.getByRole("menuitem", {
        name: /Reveal in Finder|Show in File Explorer|Show in file manager/
      });
      await user.click(revealItem);

      expect(showItemInFolder).toHaveBeenCalledWith(
        "/Users/me/NodeTool/Personal"
      );
    });

    it("omits Show in folder when running in a browser without desktop IPC", async () => {
      const user = userEvent.setup();
      (window as { api?: unknown }).api = undefined;
      projects.data = [
        { id: "personal:u1", name: "Personal", isPersonal: true },
        {
          id: "b",
          name: "Beacon",
          isPersonal: false,
          folder: { workspace_id: "ws-b", path: "/Users/me/NodeTool/Beacon" }
        }
      ];
      useWorkspaceTabsStore.getState().setActiveProjectId("b");

      renderSelector();
      await user.click(screen.getByRole("button", { name: "Select project" }));

      expect(
        screen.queryByRole("menuitem", {
          name: /Reveal in Finder|Show in File Explorer|Show in file manager/
        })
      ).toBeNull();
    });

    it("omits Show in folder when the project has no local folder path", async () => {
      const user = userEvent.setup();
      (window as { api?: unknown }).api = { showItemInFolder };
      projects.data = [
        { id: "personal:u1", name: "Personal", isPersonal: true },
        {
          id: "b",
          name: "Beacon",
          isPersonal: false,
          folder: { workspace_id: "ws-cloud", path: null }
        }
      ];
      useWorkspaceTabsStore.getState().setActiveProjectId("b");

      renderSelector();
      await user.click(screen.getByRole("button", { name: "Select project" }));

      expect(
        screen.queryByRole("menuitem", {
          name: /Reveal in Finder|Show in File Explorer|Show in file manager/
        })
      ).toBeNull();
    });
  });
});
