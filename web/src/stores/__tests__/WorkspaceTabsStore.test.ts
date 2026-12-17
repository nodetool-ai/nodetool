import {
  useWorkspaceTabsStore,
  creationProjectId,
  dropTargetIndex,
  gatherProjectTabs,
  isTabInScope,
  nextActiveAfterClose,
  seedTabsFromLegacy,
  tabId,
  LOOSE_PROJECT_ID,
  type WorkspaceTab
} from "../WorkspaceTabsStore";
import { useDocumentProposalStore } from "../DocumentProposalStore";

const tab = (
  type: WorkspaceTab["type"],
  ref: string,
  mode: WorkspaceTab["mode"] = "edit"
): WorkspaceTab => ({
  id: tabId(type, ref),
  type,
  ref,
  mode,
  title: ref
});

const reset = (
  tabs: WorkspaceTab[] = [],
  activeTabId: string | null = null
) => {
  useWorkspaceTabsStore.setState({
    tabs,
    activeTabId,
    activeProjectId: null,
    personalProjectId: null,
    projectSessions: {}
  });
};

beforeEach(() => {
  localStorage.clear();
  reset();
});

describe("tabId", () => {
  it("builds a stable id from type and ref", () => {
    expect(tabId("workflow", "abc")).toBe("workflow:abc");
    expect(tabId("image", "asset-1")).toBe("image:asset-1");
  });
});

describe("application instance navigation", () => {
  it("rejects invalid persisted instance navigation fields", async () => {
    localStorage.setItem(
      "workspace-tabs-storage",
      JSON.stringify({
        version: 3,
        state: {
          tabs: [
            {
              ...tab("application", "app", "view"),
              instanceId: 7,
              selectedRunId: { id: "run" }
            }
          ],
          activeTabId: tabId("application", "app"),
          projectSessions: {}
        }
      })
    );
    await useWorkspaceTabsStore.persist.rehydrate();
    expect(useWorkspaceTabsStore.getState().tabs[0]).not.toHaveProperty(
      "instanceId"
    );
    expect(useWorkspaceTabsStore.getState().tabs[0]).not.toHaveProperty(
      "selectedRunId"
    );
  });
  it("opens one application editor from either instance while preserving both working tabs", () => {
    const store = useWorkspaceTabsStore.getState();
    const a = store.openTab({
      type: "application",
      ref: "app",
      instanceId: "instance-a"
    });
    const b = store.openTab({
      type: "application",
      ref: "app",
      instanceId: "instance-b"
    });
    store.toggleMode(a);
    expect(useWorkspaceTabsStore.getState().activeTabId).toBe(
      tabId("application", "app")
    );
    store.setMode(b, "edit");
    expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(3);
    expect(
      useWorkspaceTabsStore.getState().tabs.find((tab) => tab.id === a)?.mode
    ).toBe("view");
    expect(
      useWorkspaceTabsStore.getState().tabs.find((tab) => tab.id === b)?.mode
    ).toBe("view");
    expect(
      useWorkspaceTabsStore
        .getState()
        .tabs.find((tab) => tab.id === tabId("application", "app"))?.mode
    ).toBe("edit");
    store.setMode(tabId("application", "app"), "view");
    expect(useWorkspaceTabsStore.getState().activeTabId).toBe(a);
    expect(
      useWorkspaceTabsStore
        .getState()
        .tabs.find((tab) => tab.id === tabId("application", "app"))?.mode
    ).toBe("edit");
  });
  it("keeps two instances distinct while focusing an already-open instance", () => {
    const store = useWorkspaceTabsStore.getState();
    const a = store.openTab({
      type: "application",
      ref: "app",
      instanceId: "instance-a",
      title: "A"
    });
    const b = store.openTab({
      type: "application",
      ref: "app",
      instanceId: "instance-b",
      title: "B"
    });
    expect(a).not.toBe(b);
    expect(
      store.openTab({
        type: "application",
        ref: "app",
        instanceId: "instance-a"
      })
    ).toBe(a);
    expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(2);
    expect(useWorkspaceTabsStore.getState().activeTabId).toBe(a);
    store.setTitle("app", "application", "Renamed A", "instance-a");
    expect(
      useWorkspaceTabsStore.getState().tabs.find((tab) => tab.id === b)?.title
    ).toBe("B");
    store.closeTab(a);
    expect(useWorkspaceTabsStore.getState().tabs.map((tab) => tab.id)).toEqual([
      b
    ]);
  });

  it("restores both instances and exact historical selection across reload and app-only project refresh", async () => {
    const store = useWorkspaceTabsStore.getState();
    const a = store.openTab({
      type: "application",
      ref: "app",
      instanceId: "instance-a",
      projectId: "project",
      title: "A"
    });
    const b = store.openTab({
      type: "application",
      ref: "app",
      instanceId: "instance-b",
      projectId: "project",
      title: "B"
    });
    store.setApplicationRunSelection(a, "historical-run");
    const saved = localStorage.getItem("workspace-tabs-storage");
    reset();
    localStorage.setItem("workspace-tabs-storage", saved!);
    await useWorkspaceTabsStore.persist.rehydrate();
    useWorkspaceTabsStore.getState().openProject({
      id: "project",
      name: "Project",
      documents: [{ type: "application", ref: "app", title: "App" }]
    });
    expect(useWorkspaceTabsStore.getState().tabs.map((tab) => tab.id)).toEqual([
      a,
      b
    ]);
    expect(
      useWorkspaceTabsStore.getState().tabs.find((tab) => tab.id === a)
        ?.selectedRunId
    ).toBe("historical-run");
    expect(useWorkspaceTabsStore.getState().activeTabId).toBe(b);
    useWorkspaceTabsStore.getState().setApplicationRunSelection(a, null);
    expect(
      useWorkspaceTabsStore.getState().tabs.find((tab) => tab.id === a)
    ).not.toHaveProperty("selectedRunId");
  });

  it("resolves a legacy working tab once while retaining a separate editor", () => {
    const store = useWorkspaceTabsStore.getState();
    const legacy = store.openTab({
      type: "application",
      ref: "app",
      mode: "view",
      projectId: "project"
    });
    store.setApplicationRunSelection(legacy, "old-run");
    const resolved = store.resolveApplicationInstance("app", "instance-a", "A");
    expect(useWorkspaceTabsStore.getState().activeTabId).toBe(resolved);
    expect(
      useWorkspaceTabsStore.getState().projectSessions.project.tabIds
    ).toEqual([resolved]);
    expect(
      useWorkspaceTabsStore.getState().projectSessions.project.activeTabId
    ).toBe(resolved);
    const editor = store.openTab({
      type: "application",
      ref: "app",
      mode: "edit"
    });
    store.resolveApplicationInstance("app", "instance-a");
    expect(
      useWorkspaceTabsStore.getState().tabs.find((tab) => tab.id === editor)
        ?.mode
    ).toBe("edit");
    expect(
      useWorkspaceTabsStore.getState().tabs.find((tab) => tab.id === resolved)
        ?.selectedRunId
    ).toBe("old-run");
  });
});

describe("nextActiveAfterClose", () => {
  const tabs = [tab("workflow", "a"), tab("image", "b"), tab("text", "c")];

  it("keeps the active tab when a different tab closes", () => {
    expect(nextActiveAfterClose(tabs, "image:b", "workflow:a")).toBe("image:b");
  });

  it("activates the right neighbour when the active tab closes", () => {
    expect(nextActiveAfterClose(tabs, "image:b", "image:b")).toBe("text:c");
  });

  it("falls back to the left neighbour when closing the last tab", () => {
    expect(nextActiveAfterClose(tabs, "text:c", "text:c")).toBe("image:b");
  });

  it("returns null when closing the only tab", () => {
    expect(
      nextActiveAfterClose([tab("text", "c")], "text:c", "text:c")
    ).toBeNull();
  });
});

describe("openTab", () => {
  it("opens a new tab and focuses it", () => {
    const id = useWorkspaceTabsStore.getState().openTab({
      type: "workflow",
      ref: "wf1",
      title: "Flow 1"
    });
    const state = useWorkspaceTabsStore.getState();
    expect(id).toBe("workflow:wf1");
    expect(state.tabs).toHaveLength(1);
    expect(state.activeTabId).toBe("workflow:wf1");
    expect(state.tabs[0]).toMatchObject({ mode: "edit", title: "Flow 1" });
  });

  it("focuses an existing tab instead of duplicating it", () => {
    const store = useWorkspaceTabsStore.getState();
    store.openTab({ type: "workflow", ref: "wf1", title: "Flow 1" });
    store.openTab({ type: "image", ref: "img1" });
    store.openTab({ type: "workflow", ref: "wf1", mode: "view" });

    const state = useWorkspaceTabsStore.getState();
    expect(state.tabs).toHaveLength(2);
    expect(state.activeTabId).toBe("workflow:wf1");
    expect(state.getActiveTab()).toMatchObject({
      mode: "view",
      title: "Flow 1" // preserved when reopened without a title
    });
  });

  it("preserves an existing tab's mode when reopened without a mode", () => {
    const store = useWorkspaceTabsStore.getState();
    store.openTab({ type: "workflow", ref: "wf1", mode: "view" });
    store.openTab({ type: "image", ref: "img1" });
    // Refocus without specifying a mode — must NOT flip back to "edit".
    store.openTab({ type: "workflow", ref: "wf1" });

    const state = useWorkspaceTabsStore.getState();
    expect(state.activeTabId).toBe("workflow:wf1");
    expect(state.getActiveTab()).toMatchObject({ mode: "view" });
  });
});

describe("mode", () => {
  it("toggles between edit and view", () => {
    const store = useWorkspaceTabsStore.getState();
    const id = store.openTab({ type: "workflow", ref: "wf1" });
    store.toggleMode(id);
    expect(useWorkspaceTabsStore.getState().getActiveTab()?.mode).toBe("view");
    store.toggleMode(id);
    expect(useWorkspaceTabsStore.getState().getActiveTab()?.mode).toBe("edit");
  });
});

describe("closeTab", () => {
  it("removes the tab and reassigns the active tab", () => {
    reset(
      [tab("workflow", "a"), tab("image", "b"), tab("text", "c")],
      "image:b"
    );
    useWorkspaceTabsStore.getState().closeTab("image:b");
    const state = useWorkspaceTabsStore.getState();
    expect(state.tabs.map((t) => t.id)).toEqual(["workflow:a", "text:c"]);
    expect(state.activeTabId).toBe("text:c");
  });

  it("does not activate another project's hidden tab", () => {
    reset(
      [
        { ...tab("workflow", "a"), projectId: "p1" },
        { ...tab("workflow", "b"), projectId: "p2" }
      ],
      "workflow:a"
    );
    useWorkspaceTabsStore.setState({ activeProjectId: "p1" });

    useWorkspaceTabsStore.getState().closeTab("workflow:a");

    expect(useWorkspaceTabsStore.getState().activeTabId).toBeNull();
    expect(useWorkspaceTabsStore.getState().activeProjectId).toBe("p1");
  });

  it("clears staged and queued document proposals when closing text tabs", () => {
    useDocumentProposalStore.setState({
      directApply: false,
      proposals: {},
      queuedProposals: {}
    });
    const makeDocProposal = (assetId: string, proposalId: string) => ({
      proposalId,
      assetId,
      threadId: "t-1",
      turnId: "turn-1",
      baseContent: "base",
      proposedContent: "proposed",
      draftContent: "proposed",
      receivedAt: 1700000000000
    });
    const proposalStore = useDocumentProposalStore.getState();
    proposalStore.setProposal(makeDocProposal("doc-a", "p-a1"));
    proposalStore.updateDraft("doc-a", "edited draft");
    proposalStore.setProposal(makeDocProposal("doc-a", "p-a2"));
    proposalStore.setProposal(makeDocProposal("doc-b", "p-b1"));
    proposalStore.setProposal(makeDocProposal("doc-c", "p-c1"));

    reset(
      [
        { ...tab("text", "doc-a"), projectId: "p1" },
        { ...tab("text", "doc-b"), projectId: "p1" },
        { ...tab("text", "doc-c"), projectId: "p2" }
      ],
      "text:doc-a"
    );
    useWorkspaceTabsStore.setState({ activeProjectId: "p1" });

    // Closing a single text tab clears both its active and queued proposals.
    useWorkspaceTabsStore.getState().closeTab("text:doc-a");
    expect(useDocumentProposalStore.getState().proposals["doc-a"]).toBeUndefined();
    expect(
      useDocumentProposalStore.getState().queuedProposals["doc-a"]
    ).toBeUndefined();
    expect(useDocumentProposalStore.getState().proposals["doc-b"]).toBeDefined();
    expect(useDocumentProposalStore.getState().proposals["doc-c"]).toBeDefined();

    // Closing other tabs in the same project clears closed sibling text tabs only.
    useWorkspaceTabsStore.getState().openTab({
      type: "workflow",
      ref: "wf-keep",
      projectId: "p1"
    });
    useWorkspaceTabsStore.getState().closeOthers("workflow:wf-keep");
    expect(useDocumentProposalStore.getState().proposals["doc-b"]).toBeUndefined();
    expect(useDocumentProposalStore.getState().proposals["doc-c"]).toBeDefined();

    // Closing a project clears proposals for its text tabs.
    useWorkspaceTabsStore.getState().closeProject("p2");
    expect(useDocumentProposalStore.getState().proposals["doc-c"]).toBeUndefined();
  });
});

describe("closing the last tab of a project", () => {
  it("keeps the project selected for the empty-tab state", () => {
    useWorkspaceTabsStore.getState().openProject({ id: "p1", name: "Aurora" });
    useWorkspaceTabsStore.getState().closeTab("project:p1");
    expect(useWorkspaceTabsStore.getState().activeProjectId).toBe("p1");
    expect(useWorkspaceTabsStore.getState().activeTabId).toBeNull();
  });

  it("keeps the project while another of its tabs is still open", () => {
    useWorkspaceTabsStore.getState().openProject({
      id: "p1",
      name: "Aurora",
      documents: [{ type: "storyboard", ref: "b1", title: "Board" }]
    });
    useWorkspaceTabsStore.getState().closeTab("project:p1");
    expect(useWorkspaceTabsStore.getState().activeProjectId).toBe("p1");
  });

  it("leaves the project when Close Others keeps a loose tab", () => {
    useWorkspaceTabsStore.getState().openTab({ type: "workflow", ref: "a" });
    useWorkspaceTabsStore.getState().openProject({ id: "p1", name: "Aurora" });
    useWorkspaceTabsStore.getState().closeOthers("workflow:a");
    expect(useWorkspaceTabsStore.getState().activeProjectId).toBeNull();
  });
});

describe("closeOthers", () => {
  it("keeps only the given tab", () => {
    reset(
      [tab("workflow", "a"), tab("image", "b"), tab("text", "c")],
      "workflow:a"
    );
    useWorkspaceTabsStore.getState().closeOthers("image:b");
    const state = useWorkspaceTabsStore.getState();
    expect(state.tabs.map((t) => t.id)).toEqual(["image:b"]);
    expect(state.activeTabId).toBe("image:b");
  });

  it("closes only sibling tabs in the same project", () => {
    reset([
      { ...tab("workflow", "a"), projectId: "p1" },
      { ...tab("image", "b"), projectId: "p1" },
      { ...tab("text", "c"), projectId: "p2" }
    ]);
    useWorkspaceTabsStore.setState({
      activeProjectId: "p1",
      projectSessions: {
        p1: {
          tabIds: ["workflow:a", "image:b"],
          activeTabId: "workflow:a",
          selectedChatThreadId: null
        },
        p2: {
          tabIds: ["text:c"],
          activeTabId: "text:c",
          selectedChatThreadId: null
        }
      }
    });

    useWorkspaceTabsStore.getState().closeOthers("image:b");

    expect(
      useWorkspaceTabsStore.getState().tabs.map((item) => item.id)
    ).toEqual(["image:b", "text:c"]);
    expect(useWorkspaceTabsStore.getState().projectSessions.p2.tabIds).toEqual([
      "text:c"
    ]);
  });
});

describe("moveTab", () => {
  it("reorders a tab to a new index", () => {
    reset([tab("workflow", "a"), tab("image", "b"), tab("text", "c")]);
    useWorkspaceTabsStore.getState().moveTab("text:c", 0);
    expect(useWorkspaceTabsStore.getState().tabs.map((t) => t.ref)).toEqual([
      "c",
      "a",
      "b"
    ]);
  });
});

describe("setTitle", () => {
  it("updates the title for a document", () => {
    reset([tab("workflow", "a")]);
    useWorkspaceTabsStore.getState().setTitle("a", "workflow", "Renamed");
    expect(useWorkspaceTabsStore.getState().tabs[0].title).toBe("Renamed");
  });
});

describe("seedTabsFromLegacy", () => {
  it("returns empty state when no workflows were open", () => {
    expect(seedTabsFromLegacy()).toEqual({ tabs: [], activeTabId: null });
  });

  it("seeds workflow tabs from openWorkflows and honours currentWorkflowId", () => {
    localStorage.setItem("openWorkflows", JSON.stringify(["a", "b", "c"]));
    localStorage.setItem("currentWorkflowId", "b");

    const seeded = seedTabsFromLegacy();
    expect(seeded.tabs.map((t) => t.id)).toEqual([
      "workflow:a",
      "workflow:b",
      "workflow:c"
    ]);
    expect(
      seeded.tabs.every((t) => t.type === "workflow" && t.mode === "edit")
    ).toBe(true);
    expect(seeded.activeTabId).toBe("workflow:b");
  });

  it("defaults the active tab to the first workflow when currentWorkflowId is unknown", () => {
    localStorage.setItem("openWorkflows", JSON.stringify(["a", "b"]));
    localStorage.setItem("currentWorkflowId", "missing");
    expect(seedTabsFromLegacy().activeTabId).toBe("workflow:a");
  });

  it("ignores malformed openWorkflows", () => {
    localStorage.setItem("openWorkflows", "{not json");
    expect(seedTabsFromLegacy()).toEqual({ tabs: [], activeTabId: null });
  });
});

describe("creationProjectId", () => {
  it("names the loose bucket while no project is open", () => {
    expect(creationProjectId()).toBe(LOOSE_PROJECT_ID);
  });

  it("uses the resolved Personal project when no named project is active", () => {
    useWorkspaceTabsStore.getState().resolvePersonalProject("personal:u1");
    expect(creationProjectId()).toBe("personal:u1");
  });

  it("replaces a stale personal activeProjectId from another user when Personal resolves", () => {
    useWorkspaceTabsStore.setState({
      activeProjectId: "personal:other-user",
      personalProjectId: "personal:u1"
    });
    useWorkspaceTabsStore.getState().resolvePersonalProject("personal:u1");
    expect(useWorkspaceTabsStore.getState().activeProjectId).toBe(
      "personal:u1"
    );
    expect(creationProjectId()).toBe("personal:u1");
  });

  it("does not turn Personal resolution alone into a saved session", () => {
    useWorkspaceTabsStore.getState().resolvePersonalProject("personal:u1");
    expect(
      useWorkspaceTabsStore.getState().projectSessions["personal:u1"]
    ).toBeUndefined();
    useWorkspaceTabsStore.getState().openProject({
      id: "personal:u1",
      name: "Personal"
    });
    expect(useWorkspaceTabsStore.getState().activeTabId).toBeNull();
  });

  it("follows the project that was opened after the caller was created", () => {
    const create = () => creationProjectId();
    useWorkspaceTabsStore.getState().setActiveProjectId("proj-1");
    expect(create()).toBe("proj-1");
    useWorkspaceTabsStore.getState().setActiveProjectId(null);
    expect(create()).toBe(LOOSE_PROJECT_ID);
  });

  it("keeps a loose document's tab in scope when its project is the loose bucket", () => {
    // Opening a document reads its project from the server, where the loose
    // bucket is spelled "default". A tab stores that bucket as no project, so
    // an active "default" would hide the tab it just opened.
    const store = useWorkspaceTabsStore.getState();
    store.setActiveProjectId(LOOSE_PROJECT_ID);
    const id = store.openTab({
      type: "workflow",
      ref: "wf-loose",
      mode: "edit",
      projectId: LOOSE_PROJECT_ID
    });

    const state = useWorkspaceTabsStore.getState();
    expect(state.activeProjectId).toBeNull();
    const opened = state.tabs.find((t) => t.id === id);
    expect(opened && isTabInScope(opened, state.activeProjectId)).toBe(true);
  });

  it("hides a background tab opened without a project while a project is active", () => {
    // How "Open the workflow that made this" used to open a workflow that was
    // not loaded yet: the tab became active but out of scope, so nothing showed.
    const store = useWorkspaceTabsStore.getState();
    store.setActiveProjectId("proj-other");
    const id = store.openTab({ type: "workflow", ref: "wf-asset", mode: "edit" });
    store.setActiveTab(id);

    const state = useWorkspaceTabsStore.getState();
    const opened = state.tabs.find((t) => t.id === id);
    expect(opened && isTabInScope(opened, state.activeProjectId)).toBe(false);
  });

  it("shows a foreground tab opened with its project from another project", () => {
    const store = useWorkspaceTabsStore.getState();
    store.setActiveProjectId("proj-other");
    const id = store.openForegroundTab({
      type: "workflow",
      ref: "wf-asset",
      mode: "edit",
      projectId: "proj-1"
    });

    const state = useWorkspaceTabsStore.getState();
    expect(state.activeProjectId).toBe("proj-1");
    const opened = state.tabs.find((t) => t.id === id);
    expect(opened && isTabInScope(opened, state.activeProjectId)).toBe(true);
  });

  it("clears a project tab when switching to Personal with no Personal tab", () => {
    useWorkspaceTabsStore.getState().openProject({
      id: "proj-1",
      name: "Aurora"
    });
    useWorkspaceTabsStore.getState().setActiveProjectId(null);
    expect(useWorkspaceTabsStore.getState().activeProjectId).toBeNull();
    expect(useWorkspaceTabsStore.getState().activeTabId).toBeNull();
  });
});

describe("openProject", () => {
  it("keeps several guided flow tabs and their targets across project switches", () => {
    const store = useWorkspaceTabsStore.getState();
    store.openProject({ id: "p1", name: "One", documents: [] });
    const first = {
      kind: "storyboard" as const,
      id: "board-1",
      projectId: "p1",
      name: "First board",
      ownsProject: false
    };
    const second = {
      kind: "storyboard" as const,
      id: "board-2",
      projectId: "p1",
      name: "Second board",
      ownsProject: false
    };
    store.openTab({
      type: "guided-flow",
      ref: "flow-1",
      title: first.name,
      projectId: "p1",
      setupTarget: first
    });
    store.openTab({
      type: "guided-flow",
      ref: "flow-2",
      title: second.name,
      projectId: "p1",
      setupTarget: second
    });
    store.setGuidedFlowTarget("flow-1", { ...first, name: "Revised board" });

    store.openProject({ id: "p2", name: "Two", documents: [] });
    store.openProject({ id: "p1", name: "One", documents: [] });

    expect(
      useWorkspaceTabsStore
        .getState()
        .tabs.filter((tab) => tab.type === "guided-flow")
    ).toEqual([
      expect.objectContaining({
        ref: "flow-1",
        title: "Revised board",
        setupTarget: expect.objectContaining({ id: "board-1" })
      }),
      expect.objectContaining({
        ref: "flow-2",
        title: "Second board",
        setupTarget: second
      })
    ]);
  });

  it("keeps A's chat and output session separate from B's upload through a round trip", () => {
    const store = useWorkspaceTabsStore.getState();
    store.openProject({
      id: "a",
      name: "Aurora",
      documents: []
    });
    store.openTab({
      type: "chat",
      ref: "a-chat",
      title: "A chat",
      projectId: "a"
    });
    store.openTab({
      type: "script",
      ref: "a-script",
      title: "A script",
      projectId: "a"
    });
    store.setActiveTab("chat:a-chat");
    store.openTab({
      type: "image",
      ref: "a-output",
      title: "A output",
      projectId: "a"
    });

    store.openProject({ id: "b", name: "Beacon" });
    store.openTab({
      type: "image",
      ref: "b-upload",
      title: "B upload",
      projectId: "b"
    });

    store.openProject({ id: "a", name: "Aurora" });

    const state = useWorkspaceTabsStore.getState();
    expect(state.activeProjectId).toBe("a");
    expect(state.projectSessions.a.selectedChatThreadId).toBe("a-chat");
    expect(state.projectSessions.a.tabIds).toEqual([
      "chat:a-chat",
      "script:a-script",
      "image:a-output"
    ]);
    expect(state.projectSessions.b.tabIds).toEqual(["image:b-upload"]);
    expect(
      state.tabs.find((tab) => tab.id === "image:a-output")?.projectId
    ).toBe("a");
    expect(
      state.tabs.find((tab) => tab.id === "image:b-upload")?.projectId
    ).toBe("b");
  });

  it("opens the project with editor home as its empty state", () => {
    useWorkspaceTabsStore.getState().openProject({
      id: "p1",
      name: "Aurora",
      documents: [
        { type: "storyboard", ref: "b1", title: "Board" },
        { type: "timeline", ref: "t1", title: "Cut" }
      ]
    });

    const state = useWorkspaceTabsStore.getState();
    expect(state.tabs.map((t) => t.id)).toEqual([]);
    expect(state.tabs.every((t) => t.projectId === "p1")).toBe(true);
    expect(state.activeTabId).toBeNull();
    expect(state.activeProjectId).toBe("p1");
  });

  it("restores a saved document without duplicating it, keeping its mode", () => {
    reset(
      [{ ...tab("timeline", "t1", "view"), title: "Cut", projectId: "p1" }],
      "timeline:t1"
    );
    useWorkspaceTabsStore.setState({
      projectSessions: {
        p1: {
          tabIds: ["timeline:t1"],
          activeTabId: "timeline:t1",
          selectedChatThreadId: null
        }
      }
    });

    useWorkspaceTabsStore.getState().openProject({
      id: "p1",
      name: "Aurora",
      documents: [{ type: "timeline", ref: "t1", title: "Cut v2" }]
    });

    const state = useWorkspaceTabsStore.getState();
    expect(state.tabs.map((t) => t.id)).toEqual(["timeline:t1"]);
    expect(state.tabs[0]).toMatchObject({
      mode: "view",
      title: "Cut",
      projectId: "p1"
    });
  });

  it("does not adopt project documents from the inventory", () => {
    reset([
      { ...tab("storyboard", "stray"), projectId: "p1" },
      tab("workflow", "a"),
      tab("storyboard", "b1")
    ]);

    useWorkspaceTabsStore.getState().openProject({
      id: "p1",
      name: "Aurora",
      documents: [{ type: "storyboard", ref: "b1", title: "Board" }]
    });

    const state = useWorkspaceTabsStore.getState();
    expect(state.tabs.map((t) => t.id)).toEqual([
      "workflow:a",
      "storyboard:b1"
    ]);
  });

  it("places the group where its first member already sat", () => {
    reset([tab("workflow", "a"), tab("storyboard", "b1"), tab("text", "c")]);

    useWorkspaceTabsStore.getState().openProject({
      id: "p1",
      name: "Aurora",
      documents: [{ type: "storyboard", ref: "b1", title: "Board" }]
    });

    expect(useWorkspaceTabsStore.getState().tabs.map((t) => t.id)).toEqual([
      "workflow:a",
      "storyboard:b1",
      "text:c"
    ]);
  });

  it("restores each project's active tab and order independently", () => {
    const store = useWorkspaceTabsStore.getState();
    store.openProject({
      id: "p1",
      name: "One",
      documents: []
    });
    store.openTab({
      type: "text",
      ref: "one",
      title: "One doc",
      projectId: "p1"
    });
    store.setActiveTab("text:one");
    store.openProject({
      id: "p2",
      name: "Two",
      documents: []
    });
    store.openTab({
      type: "text",
      ref: "two",
      title: "Two doc",
      projectId: "p2"
    });
    store.setActiveTab("text:two");

    store.openProject({ id: "p1", name: "One" });

    const state = useWorkspaceTabsStore.getState();
    expect(state.activeProjectId).toBe("p1");
    expect(state.activeTabId).toBe("text:one");
    expect(state.projectSessions.p1.tabIds).toEqual(["text:one"]);
    expect(state.projectSessions.p2.activeTabId).toBe("text:two");
    expect(state.tabs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "text:one" }),
        expect.objectContaining({ id: "text:two" })
      ])
    );
  });

  it("restores saved workflow and chat tabs without reopening closed documents", () => {
    const store = useWorkspaceTabsStore.getState();
    store.openProject({
      id: "p1",
      name: "One",
      documents: []
    });
    store.openTab({
      type: "chat",
      ref: "chat-one",
      title: "Chat",
      projectId: "p1"
    });
    store.openTab({
      type: "workflow",
      ref: "flow-one",
      title: "Flow",
      projectId: "p1"
    });
    store.openTab({
      type: "script",
      ref: "closed",
      title: "Closed",
      projectId: "p1"
    });
    store.closeTab("script:closed");
    store.setActiveTab("chat:chat-one");
    store.openProject({
      id: "p2",
      name: "Two",
      documents: [{ type: "text", ref: "kept", title: "Kept" }]
    });
    store.openTab({
      type: "text",
      ref: "kept",
      title: "Kept",
      projectId: "p2"
    });

    store.openProject({
      id: "p1",
      name: "One",
      documents: [
        { type: "chat", ref: "chat-one", title: "Chat" },
        { type: "workflow", ref: "flow-one", title: "Flow" }
      ]
    });

    const state = useWorkspaceTabsStore.getState();
    expect(state.activeTabId).toBe("chat:chat-one");
    expect(state.projectSessions.p1.selectedChatThreadId).toBe("chat-one");
    expect(state.tabs.some((tab) => tab.id === "workflow:flow-one")).toBe(true);
    expect(state.tabs.some((tab) => tab.id === "script:closed")).toBe(false);
    expect(state.tabs.some((tab) => tab.id === "text:kept")).toBe(true);
  });
});

describe("rehydration", () => {
  it("drops a persisted active project none of whose tabs survived", async () => {
    localStorage.setItem(
      "workspace-tabs-storage",
      JSON.stringify({
        state: {
          tabs: [tab("workflow", "a")],
          activeTabId: "workflow:a",
          activeProjectId: "dead-project"
        },
        version: 1
      })
    );

    await useWorkspaceTabsStore.persist.rehydrate();

    const state = useWorkspaceTabsStore.getState();
    expect(state.activeProjectId).toBeNull();
    expect(creationProjectId()).toBe(LOOSE_PROJECT_ID);
  });

  it("keeps the personal project active across a reload with no tabs", async () => {
    localStorage.setItem(
      "workspace-tabs-storage",
      JSON.stringify({
        state: {
          tabs: [],
          activeTabId: null,
          activeProjectId: "personal:1",
          personalProjectId: "personal:1",
          projectSessions: {}
        },
        version: 4
      })
    );

    await useWorkspaceTabsStore.persist.rehydrate();

    expect(useWorkspaceTabsStore.getState().activeProjectId).toBe("personal:1");
  });

  it("migrates the shared tab list into independent project sessions", async () => {
    localStorage.setItem(
      "workspace-tabs-storage",
      JSON.stringify({
        state: {
          tabs: [
            { ...tab("text", "personal") },
            { ...tab("text", "project-doc"), projectId: "p1" }
          ],
          activeTabId: "text:project-doc",
          activeProjectId: "p1"
        },
        version: 1
      })
    );

    await useWorkspaceTabsStore.persist.rehydrate();

    const state = useWorkspaceTabsStore.getState();
    expect(state.projectSessions.default.tabIds).toEqual(["text:personal"]);
    expect(state.projectSessions.p1).toMatchObject({
      tabIds: ["text:project-doc"],
      activeTabId: "text:project-doc"
    });
  });
});

describe("closeProject", () => {
  it("closes the group, leaves loose tabs, and clears the active project", () => {
    useWorkspaceTabsStore.getState().openTab({ type: "workflow", ref: "a" });
    useWorkspaceTabsStore.getState().openProject({
      id: "p1",
      name: "Aurora",
      documents: [{ type: "storyboard", ref: "b1", title: "Board" }]
    });

    useWorkspaceTabsStore.getState().closeProject("p1");

    const state = useWorkspaceTabsStore.getState();
    expect(state.tabs.map((t) => t.id)).toEqual(["workflow:a"]);
    expect(state.activeTabId).toBe("workflow:a");
    expect(state.activeProjectId).toBeNull();
  });

  it("keeps another project open", () => {
    useWorkspaceTabsStore.getState().openProject({ id: "p1", name: "One" });
    useWorkspaceTabsStore.getState().openProject({ id: "p2", name: "Two" });

    useWorkspaceTabsStore.getState().closeProject("p1");

    const state = useWorkspaceTabsStore.getState();
    expect(state.tabs.map((t) => t.id)).toEqual([]);
    expect(state.activeProjectId).toBe("p2");
  });
});

describe("openTab with a project", () => {
  it("reads the loose bucket as no project", () => {
    useWorkspaceTabsStore.getState().openTab({
      type: "storyboard",
      ref: "b1",
      projectId: LOOSE_PROJECT_ID
    });
    expect(useWorkspaceTabsStore.getState().tabs[0].projectId).toBeUndefined();
  });

  it("scopes to the opened tab's project so the active tab is drawn", () => {
    // QA round 8: after a reload with no project in scope, opening a saved
    // workflow from Home set it active but the tab bar did not draw it.
    reset([tab("workflow", "loose")], "workflow:loose");
    useWorkspaceTabsStore
      .getState()
      .openTab({ type: "workflow", ref: "w1", projectId: "personal:1" });
    const state = useWorkspaceTabsStore.getState();
    const opened = state.tabs.find((t) => t.id === state.activeTabId);
    expect(opened?.ref).toBe("w1");
    expect(opened && isTabInScope(opened, state.activeProjectId)).toBe(true);
  });

  it("leaves an existing tab's project alone when none is given", () => {
    useWorkspaceTabsStore
      .getState()
      .openTab({ type: "storyboard", ref: "b1", projectId: "p1" });
    useWorkspaceTabsStore.getState().openTab({ type: "storyboard", ref: "b1" });
    expect(useWorkspaceTabsStore.getState().tabs[0].projectId).toBe("p1");
  });
});

describe("setActiveTab", () => {
  it("switches the scope to the activated tab's project", () => {
    reset(
      [
        { ...tab("storyboard", "b1"), projectId: "p1" },
        { ...tab("timeline", "t2"), projectId: "p2" },
        tab("workflow", "loose")
      ],
      "storyboard:b1"
    );
    useWorkspaceTabsStore.setState({ activeProjectId: "p1" });

    useWorkspaceTabsStore.getState().setActiveTab("timeline:t2");
    expect(useWorkspaceTabsStore.getState().activeProjectId).toBe("p2");

    // A loose tab is not a project of its own: the scope stays.
    useWorkspaceTabsStore.getState().setActiveTab("workflow:loose");
    expect(useWorkspaceTabsStore.getState().activeProjectId).toBe("p2");
  });
});

const grouped = (ref: string): WorkspaceTab => ({
  ...tab("storyboard", ref),
  projectId: "p1"
});

describe("gatherProjectTabs", () => {
  it("leaves the order alone when no project is active", () => {
    const tabs = [grouped("b1"), tab("workflow", "a"), grouped("b2")];
    expect(gatherProjectTabs(tabs, null)).toBe(tabs);
  });

  it("gathers the group where its first member sits", () => {
    const tabs = [
      tab("workflow", "a"),
      grouped("b1"),
      tab("text", "c"),
      grouped("b2")
    ];
    expect(gatherProjectTabs(tabs, "p1").map((t) => t.ref)).toEqual([
      "a",
      "b1",
      "b2",
      "c"
    ]);
  });

  it("returns the same array when the group is already contiguous", () => {
    const tabs = [tab("workflow", "a"), grouped("b1"), grouped("b2")];
    expect(gatherProjectTabs(tabs, "p1")).toBe(tabs);
  });
});

// The tab bar renders `tabs` as they come and computes drop indices against
// them, so these exercise the one index space end to end: build the divergence
// the bar used to render around, then drop and close through it.
describe("store order is render order", () => {
  const g1 = grouped("g1");
  const g2 = grouped("g2");
  const l1 = tab("workflow", "l1");
  const l2 = tab("text", "l2");

  /** What the bar does on drop: index against the store, then move. */
  const drop = (
    sourceId: string,
    targetId: string,
    position: "left" | "right"
  ) => {
    const toIndex = dropTargetIndex(
      useWorkspaceTabsStore.getState().tabs,
      sourceId,
      targetId,
      position
    );
    if (toIndex !== null) {
      useWorkspaceTabsStore.getState().moveTab(sourceId, toIndex);
    }
  };

  const refs = () => useWorkspaceTabsStore.getState().tabs.map((t) => t.ref);

  beforeEach(() => {
    // A group split by two loose tabs — the shape the bar used to render as
    // [g1, g2, l1, l2] while the store still held this.
    reset([g1, l1, l2, g2], "storyboard:g2");
    useWorkspaceTabsStore.getState().setActiveProjectId("p1");
  });

  it("gathers the group into the store when the project becomes active", () => {
    expect(refs()).toEqual(["g1", "g2", "l1", "l2"]);
  });

  it("drops a loose tab where the indicator showed, just after the group", () => {
    // Indicator on the right edge of g2 — between the group and l1.
    drop("text:l2", "storyboard:g2", "right");
    expect(refs()).toEqual(["g1", "g2", "l2", "l1"]);
  });

  it("keeps the group contiguous when a tab is dropped inside it", () => {
    // Indicator between g1 and g2. No loose tab can live there, so l1 lands at
    // the near edge of the group — and never past l2, which is what the old
    // store-index arithmetic did.
    drop("workflow:l1", "storyboard:g2", "left");
    expect(refs()).toEqual(["g1", "g2", "l1", "l2"]);
  });

  it("reorders inside the group", () => {
    drop("storyboard:g2", "storyboard:g1", "left");
    expect(refs()).toEqual(["g2", "g1", "l1", "l2"]);
  });

  it("focuses the visually adjacent tab when the active tab closes", () => {
    useWorkspaceTabsStore.getState().closeTab("storyboard:g2");
    expect(refs()).toEqual(["g1", "l1", "l2"]);
    expect(useWorkspaceTabsStore.getState().activeTabId).toBe("storyboard:g1");
  });
});

describe("closeProject focus", () => {
  it("focuses the tab that slid into the group's place", () => {
    reset(
      [
        tab("image", "l0"),
        grouped("g1"),
        grouped("g2"),
        tab("workflow", "l1"),
        tab("text", "l2")
      ],
      "storyboard:g1"
    );
    useWorkspaceTabsStore.getState().setActiveProjectId("p1");

    useWorkspaceTabsStore.getState().closeProject("p1");

    const state = useWorkspaceTabsStore.getState();
    expect(state.tabs.map((t) => t.ref)).toEqual(["l0", "l1", "l2"]);
    expect(state.activeTabId).toBe("workflow:l1");
  });
});

describe("dropTargetIndex", () => {
  const tabs = [tab("workflow", "a"), tab("image", "b"), tab("text", "c")];

  it("is null for a drop on the dragged tab itself", () => {
    expect(dropTargetIndex(tabs, "image:b", "image:b", "left")).toBeNull();
  });

  it("is null when either tab is gone", () => {
    expect(dropTargetIndex(tabs, "text:gone", "image:b", "left")).toBeNull();
    expect(dropTargetIndex(tabs, "image:b", "text:gone", "left")).toBeNull();
  });

  it("accounts for the dragged tab leaving its slot", () => {
    // a moves to the right of c: removing a first shifts c down to index 1.
    expect(dropTargetIndex(tabs, "workflow:a", "text:c", "right")).toBe(2);
    // c moves to the left of a: nothing before it is removed.
    expect(dropTargetIndex(tabs, "text:c", "workflow:a", "left")).toBe(0);
  });
});

describe("isTabInScope", () => {
  const scoped = { ...tab("workflow", "a"), projectId: "p1" };
  const loose = tab("workflow", "b");
  const global = tab("project-list", "projects", "view");

  it("keeps a global tab in scope whichever project is active", () => {
    expect(isTabInScope(global, "p1")).toBe(true);
    expect(isTabInScope(global, null)).toBe(true);
  });

  it("scopes a document tab to its own project", () => {
    expect(isTabInScope(scoped, "p1")).toBe(true);
    expect(isTabInScope(scoped, "p2")).toBe(false);
    expect(isTabInScope(scoped, null)).toBe(false);
  });

  it("shows a loose tab only when no project is active", () => {
    expect(isTabInScope(loose, null)).toBe(true);
    expect(isTabInScope(loose, "p1")).toBe(false);
  });
});

describe("visible close successor", () => {
  it("skips loose documents when closing a global page in a project", () => {
    const workflow = { ...tab("workflow", "a"), projectId: "project-a" };
    reset(
      [workflow, tab("text", "loose"), tab("page", "settings")],
      "page:settings"
    );
    useWorkspaceTabsStore.setState({ activeProjectId: "project-a" });
    useWorkspaceTabsStore.getState().closeTab("page:settings");
    const state = useWorkspaceTabsStore.getState();
    expect(state.activeTabId).toBe(workflow.id);
    expect(
      isTabInScope(
        state.tabs.find((t) => t.id === state.activeTabId)!,
        state.activeProjectId
      )
    ).toBe(true);
  });
});

describe("foreground opening", () => {
  it("atomically switches ownership and activates an uncached cross-project document", () => {
    useWorkspaceTabsStore.setState({ activeProjectId: "a" });
    const updates: boolean[] = [];
    const unsubscribe = useWorkspaceTabsStore.subscribe((state) => {
      const active = state.tabs.find((tab) => tab.id === state.activeTabId);
      updates.push(
        Boolean(active && isTabInScope(active, state.activeProjectId))
      );
    });
    useWorkspaceTabsStore.getState().openForegroundTab({
      type: "chat",
      ref: "cold",
      projectId: "b",
      title: "Conversation"
    });
    unsubscribe();
    expect(useWorkspaceTabsStore.getState()).toMatchObject({
      activeProjectId: "b",
      activeTabId: "chat:cold"
    });
    expect(updates).toEqual([true]);
  });
  it("opens an explicitly loose document in visible scope", () => {
    useWorkspaceTabsStore.setState({ activeProjectId: "a" });
    useWorkspaceTabsStore.getState().openForegroundTab({
      type: "workflow",
      ref: "unsaved",
      projectId: LOOSE_PROJECT_ID
    });
    const state = useWorkspaceTabsStore.getState();
    expect(state.activeProjectId).toBeNull();
    expect(state.tabs[0].projectId).toBeUndefined();
    expect(isTabInScope(state.tabs[0], state.activeProjectId)).toBe(true);
  });
});

it("foreground opening an existing tab switches to its resolved owner", () => {
  const store = useWorkspaceTabsStore.getState();
  store.openTab({ type: "chat", ref: "existing", projectId: "b" });
  store.setActiveProjectId("a");
  store.openForegroundTab({ type: "chat", ref: "existing", projectId: "b" });
  const state = useWorkspaceTabsStore.getState();
  expect(state.activeProjectId).toBe("b");
  expect(state.activeTabId).toBe("chat:existing");
  expect(state.tabs).toHaveLength(1);
});

describe("use mode defaults", () => {
  it.each(["application", "game"] as const)(
    "opens and reopens %s in view mode",
    (type) => {
      useWorkspaceTabsStore.setState({ tabs: [], activeTabId: null });
      const store = useWorkspaceTabsStore.getState();
      const id = store.openTab({ type, ref: "document-1" });
      expect(useWorkspaceTabsStore.getState().getActiveTab()?.mode).toBe(
        "view"
      );
      store.setMode(id, "edit");
      store.openTab({ type, ref: "document-1" });
      expect(useWorkspaceTabsStore.getState().getActiveTab()?.mode).toBe(
        "view"
      );
      store.openTab({ type, ref: "document-1", mode: "edit" });
      expect(useWorkspaceTabsStore.getState().getActiveTab()?.mode).toBe(
        "edit"
      );
    }
  );

  it("opens timelines directly in edit mode by default (T8)", () => {
    useWorkspaceTabsStore.setState({ tabs: [], activeTabId: null });
    const store = useWorkspaceTabsStore.getState();
    store.openTab({ type: "timeline", ref: "seq-1" });
    expect(useWorkspaceTabsStore.getState().getActiveTab()?.mode).toBe("edit");
  });
});
