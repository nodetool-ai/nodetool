// WorkspaceTabsStore.ts
// -----------------------------------------------------------------
// The unified tab registry for the tabbed-document workspace.
//
// A workspace tab is a document or an application instance opened in a `mode`
// (view | edit). This store owns ONLY the tab list, the active tab,
// and each tab's mode — the navigation state. Document *content*
// stays in its existing store (WorkflowManagerStore for workflows,
// SketchSessionStore for sketches, asset queries for media, …), keyed
// by `ref`. Opening/closing a tab coordinates with those stores at the
// call site, not here, so this store stays pure and testable.
// -----------------------------------------------------------------

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { useAuth } from "./useAuth";
import { useDocumentProposalStore } from "./DocumentProposalStore";

export type WorkspaceTabType =
  | "workflow"
  | "image"
  // SVG assets. `ref` is an asset id; the surface previews the vector and
  // edits its markup, which is why it is not an `image` tab.
  | "svg"
  | "sketch"
  | "timeline"
  | "storyboard"
  | "script"
  // JS script documents. `ref` is a js_scripts id (trpc.jsScripts.*).
  | "jsscript"
  | "skill"
  | "model3d"
  | "audio"
  | "text"
  // Uploaded or external documents. `ref` is a durable media locator.
  | "document"
  // Mini apps. `ref` is an application id (trpc.applications.*).
  | "application"
  // A shipped example app, run without installing it. `ref` is its slug.
  | "example-app"
  // Native games. `ref` is a games row id (trpc.games.*).
  | "game"
  // Chat conversations. `ref` is a chat thread id (GlobalChatStore).
  | "chat"
  // Files inside a run workspace. `ref` is `${workspaceId}::${path}` — see
  // components/workspace/workspaceFileRef.ts.
  | "workspace-file"
  // App pages (Settings, Costs, Model Manager, …) opened from the More panel.
  // `ref` is a PageTabKey; these have no edit mode.
  | "page"
  // The projects list. One per workspace — `ref` is the constant below.
  | "project-list"
  // A project's overview. `ref` is a project id (trpc.projects.*).
  | "project"
  // An in-progress guided flow. Its draft document and target travel with the tab.
  | "guided-flow"
  // The surface a project is started from. One per workspace — `ref` is the
  // constant below, and the tab closes once the project it described exists.
  | "project-new"
  // Reusable reference (character, location, style, prop). `ref` is the
  // entity's asset id.
  | "entity"
  // A Create tab: a prompt bar over a grid of image, video and audio takes.
  // `ref` is the Create session's thread id (kind "create"), filed in a
  // project like a chat. The Create view opened before sessions existed has
  // `ref` `CREATE_REF`, records nothing, and stays global.
  | "create"
  // A Creative Canvas tab: a free spatial board for media, notes, ink, and
  // live-linked assets and documents.
  | "canvas";

export type WorkspaceTabMode = "view" | "edit";

export interface WorkspaceTab {
  /** Stable document or application instance navigation identity. */
  id: string;
  type: WorkspaceTabType;
  /** Document id: workflowId, sequenceId, assetId, sketchDocumentId, … */
  ref: string;
  instanceId?: string;
  selectedRunId?: string;
  mode: WorkspaceTabMode;
  title: string;
  /**
   * The project this tab belongs to, when it belongs to one. Tabs sharing the
   * active project render as one group in the tab bar. Absent means loose —
   * the {@link LOOSE_PROJECT_ID} bucket is spelled as absence here, so a tab
   * never claims membership in a project that does not exist.
   */
  projectId?: string;
  setupTarget?: GuidedFlowTarget | null;
}

export interface GuidedFlowTarget {
  kind:
    | "entity"
    | "storyboard"
    | "video"
    | "script"
    | "workflow"
    | "game"
    | "app";
  id: string;
  projectId: string;
  name: string;
  ownsProject: boolean;
  initialAssetId?: string;
  initialDescriptor?: string;
  /**
   * What the composer held beside the prompt when the entry card was clicked.
   * "Change flow" puts it back in the composer, so the next card gets the same
   * references and entities. Only durable `asset://` references are kept.
   */
  carried?: GuidedFlowCarry;
}

/** One composer reference, as a durable locator. */
export interface GuidedFlowReference {
  uri: string;
  name: string;
  type: string;
}

export interface GuidedFlowCarry {
  references: GuidedFlowReference[];
  entityIds: string[];
}

export const isGlobalWorkspaceTab = (tab: WorkspaceTab): boolean =>
  tab.type === "page" ||
  tab.type === "project-list" ||
  tab.type === "project-new" ||
  (tab.type === "create" && tab.ref === CREATE_REF) ||
  tab.type === "example-app" ||
  tab.type === "skill";

/**
 * Whether a tab belongs to the scope currently on screen. A global tab carries
 * no project and stays visible whichever project is active, so scoping by
 * `projectId` alone would hide the Projects list from its own tab bar and drop
 * it out of the shell's visible set while it is the active tab.
 */
export const isTabInScope = (
  tab: WorkspaceTab,
  activeProjectId: string | null
): boolean =>
  isGlobalWorkspaceTab(tab) ||
  (activeProjectId
    ? tab.projectId === activeProjectId
    : tab.projectId === undefined);

export interface OpenTabInput {
  type: WorkspaceTabType;
  ref: string;
  instanceId?: string;
  selectedRunId?: string;
  /**
   * Apps and games default to "view". Other new tabs (including timelines) default
   * to "edit". Explicit modes override these defaults.
   */
  mode?: WorkspaceTabMode;
  title?: string;
  /**
   * The project the document belongs to. `LOOSE_PROJECT_ID` reads as no
   * project, so a creation site can pass {@link creationProjectId} straight
   * through. Omitted leaves an existing tab's project alone.
   */
  projectId?: string;
  setupTarget?: GuidedFlowTarget;
}

/** A saved tab reference that the server validated before restoration. */
export interface ProjectTabDocument {
  type: WorkspaceTabType;
  ref: string;
  title: string;
  instanceId?: string;
  selectedRunId?: string;
}

export interface OpenProjectInput {
  id: string;
  name: string;
  documents?: readonly ProjectTabDocument[];
}

export interface ProjectSession {
  /** The tabs shown by this project, in tab-bar order. */
  tabIds: string[];
  /** The document restored when this project is selected again. */
  activeTabId: string | null;
  /** The last chat selected from this project's session. */
  selectedChatThreadId: string | null;
}

export const tabsToCloseOthers = (
  tabs: readonly WorkspaceTab[],
  keepId: string
): WorkspaceTab[] => {
  const kept = tabs.find((tab) => tab.id === keepId);
  return kept
    ? tabs.filter(
        (tab) => tab.projectId === kept.projectId && tab.id !== keepId
      )
    : [];
};

interface WorkspaceTabsState {
  /**
   * The tabs, in the order the bar renders them: the active project's tabs are
   * always one contiguous run. See {@link gatherProjectTabs}.
   */
  tabs: WorkspaceTab[];
  activeTabId: string | null;
  /**
   * The project new documents are created into. Null means none is open, and
   * a creation then lands in the loose bucket ({@link LOOSE_PROJECT_ID}).
   */
  activeProjectId: string | null;
  /** The server-resolved project that owns the user's Personal workspace. */
  personalProjectId: string | null;
  /** Independent navigation state for each project, including Personal. */
  projectSessions: Record<string, ProjectSession>;

  /**
   * Open a document tab. If a tab for the same `(type, ref)` already
   * exists it is focused (and its mode updated when one is given) rather
   * than duplicated. Returns the tab id.
   */
  openTab: (input: OpenTabInput) => string;
  /** Foreground navigation requires resolved ownership and updates visible scope atomically. */
  openForegroundTab: (input: OpenTabInput & { projectId: string }) => string;
  closeTab: (id: string) => void;
  closeOthers: (id: string) => void;
  setActiveTab: (id: string) => void;
  setMode: (id: string, mode: WorkspaceTabMode) => void;
  toggleMode: (id: string) => void;
  setTitle: (ref: string, type: WorkspaceTabType, title: string, instanceId?: string) => void;
  resolveApplicationInstance: (ref: string, instanceId: string, title?: string) => string;
  setApplicationRunSelection: (id: string, runId: string | null) => void;
  setGuidedFlowTarget: (ref: string, target: GuidedFlowTarget | null) => void;
  moveTab: (id: string, toIndex: number) => void;
  getActiveTab: () => WorkspaceTab | null;
  setActiveProjectId: (projectId: string | null) => void;
  resolvePersonalProject: (projectId: string) => void;
  setSelectedChatThread: (projectId: string | null, threadId: string) => void;
  /**
   * Make `input.id` active and restore its saved tabs, narrowed by validated
   * `documents`. Guided tabs keep their own draft targets in the session.
   */
  openProject: (input: OpenProjectInput) => void;
  /** Close every tab belonging to a project, and leave it if it was active. */
  closeProject: (projectId: string) => void;
}

/** The project id documents carry when no project is open. */
export const LOOSE_PROJECT_ID = "default";

/** The projects list is one tab, so its `ref` is a constant. */
export const PROJECT_LIST_REF = "projects";

/** The new-project surface is one tab, so its `ref` is a constant too. */
export const PROJECT_NEW_REF = "new";

/** The Create view opened before sessions existed. New Create tabs name a thread. */
export const CREATE_REF = "create";

export const tabId = (type: WorkspaceTabType, ref: string, instanceId?: string): string =>
  type === "application" && instanceId ? `${type}:${ref}:instance:${instanceId}` : `${type}:${ref}`;

const restoreInstanceFields = (tab: WorkspaceTab): WorkspaceTab => {
  const { instanceId, selectedRunId, ...documentTab } = tab;
  if (tab.type !== "application") { return documentTab; }
  const restored: WorkspaceTab = { ...documentTab };
  if (typeof instanceId === "string" && instanceId.length > 0) {
    restored.instanceId = instanceId;
    restored.mode = "view";
    restored.id = tabId(tab.type, tab.ref, instanceId);
  }
  if (typeof selectedRunId === "string" && selectedRunId.length > 0) {
    restored.selectedRunId = selectedRunId;
  }
  return restored;
};

/** A tab's project, with the loose bucket read as no project. */
const projectOf = (projectId: string | undefined): string | undefined =>
  projectId && projectId !== LOOSE_PROJECT_ID ? projectId : undefined;

const sessionKey = (projectId: string | undefined): string =>
  projectId ?? LOOSE_PROJECT_ID;

const emptySession = (): ProjectSession => ({
  tabIds: [],
  activeTabId: null,
  selectedChatThreadId: null
});

const sessionFor = (
  sessions: Record<string, ProjectSession>,
  projectId: string | undefined
): ProjectSession => sessions[sessionKey(projectId)] ?? emptySession();

const sessionFromTabs = (
  tabs: WorkspaceTab[],
  activeTabId: string | null
): Record<string, ProjectSession> => {
  const sessions: Record<string, ProjectSession> = {};
  for (const tab of tabs) {
    const key = sessionKey(tab.projectId);
    const session = sessions[key] ?? emptySession();
    sessions[key] = { ...session, tabIds: [...session.tabIds, tab.id] };
  }
  for (const [key, session] of Object.entries(sessions)) {
    const active = session.tabIds.includes(activeTabId ?? "")
      ? activeTabId
      : (session.tabIds[0] ?? null);
    sessions[key] = { ...session, activeTabId: active };
  }
  return sessions;
};

const updateSession = (
  sessions: Record<string, ProjectSession>,
  projectId: string | undefined,
  update: (session: ProjectSession) => ProjectSession
): Record<string, ProjectSession> => {
  const key = sessionKey(projectId);
  return { ...sessions, [key]: update(sessionFor(sessions, projectId)) };
};

/**
 * The active project, unless closing tabs left none of it open. A project
 * nothing on screen belongs to must not keep catching new documents.
 */
const stillOpen = (
  tabs: WorkspaceTab[],
  activeProjectId: string | null
): string | null =>
  activeProjectId && tabs.some((t) => t.projectId === activeProjectId)
    ? activeProjectId
    : null;

/**
 * The store's tab order, canonicalized: the active project's tabs gathered
 * into one contiguous run, at the position of the first of them. Every other
 * tab keeps its place.
 *
 * This is the store invariant, not a view transform — `tabs` is what the bar
 * renders, so a tab's index in `tabs` is its index on screen and drag-and-drop
 * and close-focus arithmetic need no translation. Every action that can break
 * contiguity (opening a tab, moving one, switching project scope) runs its
 * result through this.
 *
 * Returns the input array unchanged when the order already holds, so an action
 * that reorders nothing does not churn subscribers.
 */
export const gatherProjectTabs = (
  tabs: WorkspaceTab[],
  activeProjectId: string | null
): WorkspaceTab[] => {
  if (!activeProjectId) {
    return tabs;
  }
  const grouped = tabs.filter((t) => t.projectId === activeProjectId);
  if (grouped.length < 2) {
    return tabs;
  }
  const rest = tabs.filter((t) => t.projectId !== activeProjectId);
  // Everything before the first group member is loose, so its index is also
  // how many loose tabs precede the group.
  const head = tabs.findIndex((t) => t.projectId === activeProjectId);
  const gathered = [...rest.slice(0, head), ...grouped, ...rest.slice(head)];
  return gathered.every((t, i) => t === tabs[i]) ? tabs : gathered;
};

/**
 * The index `moveTab` must be given to drop `sourceId` on the `position` side
 * of `targetId`. Null when either tab is gone or the drop is a no-op.
 *
 * Indices are store indices, which are also screen indices — see
 * {@link gatherProjectTabs}.
 */
export const dropTargetIndex = (
  tabs: WorkspaceTab[],
  sourceId: string,
  targetId: string,
  position: "left" | "right"
): number | null => {
  if (sourceId === targetId) {
    return null;
  }
  const sourceIndex = tabs.findIndex((t) => t.id === sourceId);
  const targetIndex = tabs.findIndex((t) => t.id === targetId);
  if (sourceIndex === -1 || targetIndex === -1) {
    return null;
  }
  const insertAt = position === "right" ? targetIndex + 1 : targetIndex;
  return sourceIndex < insertAt ? insertAt - 1 : insertAt;
};

/**
 * Pick the tab that should become active after `closingId` is removed: the tab
 * to the right, else the tab to the left, else null. `tabs` is in store order,
 * which is screen order, so the neighbour is the visible one.
 */
export const nextActiveAfterClose = (
  tabs: WorkspaceTab[],
  activeTabId: string | null,
  closingId: string
): string | null => {
  if (activeTabId !== closingId) {
    return activeTabId;
  }
  const index = tabs.findIndex((t) => t.id === closingId);
  if (index === -1) {
    return activeTabId;
  }
  const next = tabs[index + 1] ?? tabs[index - 1];
  return next ? next.id : null;
};

const clampIndex = (index: number, length: number): number =>
  Math.max(0, Math.min(index, length - 1));

// -----------------------------------------------------------------
// Legacy seeding — adopt workflows the user already had open so the
// upgrade to the workspace shell never drops their tabs.
// -----------------------------------------------------------------

const readLegacyOpenWorkflows = (): string[] => {
  try {
    const raw = localStorage.getItem("openWorkflows");
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
};

export const seedTabsFromLegacy = (): Pick<
  WorkspaceTabsState,
  "tabs" | "activeTabId"
> => {
  const workflowIds = readLegacyOpenWorkflows();
  const tabs: WorkspaceTab[] = workflowIds.map((ref) => ({
    id: tabId("workflow", ref),
    type: "workflow",
    ref,
    mode: "edit",
    title: "Loading…"
  }));

  let activeTabId: string | null = tabs.length > 0 ? tabs[0].id : null;
  try {
    const currentWorkflowId = localStorage.getItem("currentWorkflowId");
    if (currentWorkflowId) {
      const seededId = tabId("workflow", currentWorkflowId);
      if (tabs.some((t) => t.id === seededId)) {
        activeTabId = seededId;
      }
    }
  } catch {
    // Ignore storage failures; fall back to the first tab.
  }

  return { tabs, activeTabId };
};

export const useWorkspaceTabsStore = create<WorkspaceTabsState>()(
  persist(
    (set, get) => {
      const openTab = (
        { type, ref, mode, title, projectId, setupTarget, instanceId, selectedRunId }: OpenTabInput,
        foreground = false
      ): string => {
        mode ??= type === "application" || type === "game"
          ? "view" : undefined;
        if (type === "application" && instanceId) { mode = "view"; }
        const id = tabId(type, ref, instanceId);
        const existing = get().tabs.find((t) => t.id === id);
        const project =
          projectId === undefined ? existing?.projectId : projectOf(projectId);
        // The opened tab becomes the active one, so the scope follows its
        // project as `setActiveTab` does. Keeping the old scope left an active
        // tab the tab bar does not draw: Home lost its highlight and the
        // workflow loaded with no tab to show it.
        const activeProjectId = foreground
          ? (project ?? null)
          : (project ?? get().activeProjectId);
        if (existing) {
          set((state) => {
            const movedBetweenProjects = existing.projectId !== project;
            let projectSessions = updateSession(
              state.projectSessions,
              project,
              (session) => ({
                ...session,
                tabIds: session.tabIds.includes(id)
                  ? session.tabIds
                  : [...session.tabIds, id],
                activeTabId: id,
                selectedChatThreadId:
                  type === "chat" ? ref : session.selectedChatThreadId
              })
            );
            if (movedBetweenProjects) {
              projectSessions = updateSession(
                projectSessions,
                existing.projectId,
                (session) => ({
                  ...session,
                  tabIds: session.tabIds.filter((tabId) => tabId !== id),
                  activeTabId:
                    session.activeTabId === id
                      ? (session.tabIds.find((tabId) => tabId !== id) ?? null)
                      : session.activeTabId
                })
              );
            }
            return {
              activeTabId: id,
              activeProjectId,
              projectSessions,
              tabs: gatherProjectTabs(
                state.tabs.map((t) =>
                  t.id === id
                    ? {
                        ...t,
                        mode: mode ?? t.mode,
                        title: title ?? t.title,
                        setupTarget: setupTarget ?? t.setupTarget,
                        selectedRunId: selectedRunId ?? t.selectedRunId,
                        projectId:
                          projectId === undefined ? t.projectId : project
                      }
                    : t
                ),
                activeProjectId
              )
            };
          });
          return id;
        }
        const tab: WorkspaceTab = {
          id,
          type,
          ref,
          mode: mode ?? "edit",
          title: title ?? "Untitled"
        };
        if (project) {
          tab.projectId = project;
        }
        if (type === "application" && instanceId) { tab.instanceId = instanceId; }
        if (type === "application" && selectedRunId) { tab.selectedRunId = selectedRunId; }
        if (setupTarget) {
          tab.setupTarget = setupTarget;
        }
        set((state) => ({
          tabs: gatherProjectTabs([...state.tabs, tab], activeProjectId),
          activeProjectId,
          activeTabId: id,
          projectSessions: updateSession(
            state.projectSessions,
            project,
            (session) => ({
              ...session,
              tabIds: [...session.tabIds, id],
              activeTabId: id,
              selectedChatThreadId:
                type === "chat" ? ref : session.selectedChatThreadId
            })
          )
        }));
        return id;
      };
      return {
      ...seedTabsFromLegacy(),
      activeProjectId: null,
      personalProjectId: null,
      projectSessions: {},

      openTab,
      openForegroundTab: (input) => openTab(input, true),

      closeTab: (id) => {
        const closedTab = get().tabs.find((tab) => tab.id === id);
        set((state) => {
          const tabs = state.tabs.filter((t) => t.id !== id);
          const closed = state.tabs.find((tab) => tab.id === id);
          const activeProjectId = state.activeProjectId;
          const scopedTabs = state.tabs.filter((tab) =>
            isTabInScope(tab, activeProjectId)
          );
          const nextActiveTabId = nextActiveAfterClose(
            scopedTabs,
            state.activeTabId,
            id
          );
          return {
            tabs: gatherProjectTabs(tabs, activeProjectId),
            activeTabId: nextActiveTabId,
            activeProjectId,
            projectSessions: closed
              ? updateSession(
                  state.projectSessions,
                  closed.projectId,
                  (session) => ({
                    ...session,
                    tabIds: session.tabIds.filter((tabId) => tabId !== id),
                    activeTabId:
                      session.activeTabId === id
                        ? (session.tabIds.find(
                            (tabId) =>
                              tabId !== id &&
                              tabs.some(
                                (tab) =>
                                  tab.id === tabId &&
                                  tab.projectId === closed.projectId
                              )
                          ) ?? null)
                        : session.activeTabId,
                    selectedChatThreadId:
                      session.selectedChatThreadId === closed.ref &&
                      closed.type === "chat"
                        ? null
                        : session.selectedChatThreadId
                  })
                )
              : state.projectSessions
          };
        });
        if (closedTab?.type === "text") {
          useDocumentProposalStore.getState().clearProposal(closedTab.ref);
        }
      },

      closeOthers: (id) => {
        const closingTabs = tabsToCloseOthers(get().tabs, id);
        set((state) => {
          const keptTab = state.tabs.find((tab) => tab.id === id);
          if (!keptTab) return state;
          const closingIds = new Set(
            tabsToCloseOthers(state.tabs, id).map((tab) => tab.id)
          );
          const kept = state.tabs.filter((tab) => !closingIds.has(tab.id));
          const projectSessions = updateSession(
            state.projectSessions,
            keptTab.projectId,
            (session) => ({
              ...session,
              tabIds: [id],
              activeTabId: id,
              selectedChatThreadId:
                keptTab.type === "chat" ? keptTab.ref : null
            })
          );
          return {
            tabs: kept,
            activeTabId: id,
            activeProjectId: keptTab.projectId ?? null,
            projectSessions
          };
        });
        const proposalStore = useDocumentProposalStore.getState();
        for (const tab of closingTabs) {
          if (tab.type === "text") {
            proposalStore.clearProposal(tab.ref);
          }
        }
      },

      // Activating a tab that belongs to a project switches the scope to it;
      // a loose tab leaves the open project alone, so reading a scratch note
      // does not close the group the user is working in.
      setActiveTab: (id) =>
        set((state) => {
          const tab = state.tabs.find((t) => t.id === id);
          const project = tab?.projectId;
          const activeProjectId = project ?? state.activeProjectId;
          return {
            activeTabId: id,
            activeProjectId,
            projectSessions: updateSession(
              state.projectSessions,
              project,
              (session) => ({
                ...session,
                activeTabId: id,
                selectedChatThreadId:
                  tab?.type === "chat"
                    ? tab.ref
                    : session.selectedChatThreadId
              })
            ),
            tabs: gatherProjectTabs(state.tabs, activeProjectId)
          };
        }),

      setMode: (id, mode) => {
        const tab = get().tabs.find((entry) => entry.id === id);
        if (mode === "view" && tab?.type === "application" && !tab.instanceId) {
          const workingTab = get().tabs.find((entry) => entry.type === "application" && entry.ref === tab.ref && entry.instanceId);
          if (workingTab) {
            get().setActiveTab(workingTab.id);
            return;
          }
        }
        if (
          mode === "edit" &&
          tab?.type === "application" &&
          tab.instanceId
        ) {
          openTab({
            type: "application",
            ref: tab.ref,
            mode: "edit",
            projectId: tab.projectId
          });
          return;
        }
        set((state) => ({
          tabs: state.tabs.map((t) => (t.id === id ? { ...t, mode } : t))
        }));
      },

      toggleMode: (id) => {
        const tab = get().tabs.find((entry) => entry.id === id);
        if (tab) {
          get().setMode(id, tab.mode === "edit" ? "view" : "edit");
        }
      },

      setTitle: (ref, type, title, instanceId) =>
        set((state) => {
          const id = tabId(type, ref, instanceId);
          const existing = state.tabs.find((t) => t.id === id);
          if (!existing || existing.title === title) return state;
          return {
            tabs: state.tabs.map((t) => (t.id === id ? { ...t, title } : t))
          };
        }),

      resolveApplicationInstance: (ref, instanceId, title) => {
        const oldId = tabId("application", ref);
        const id = tabId("application", ref, instanceId);
        set((state) => {
          const legacy = state.tabs.find((tab) => tab.id === oldId && tab.mode === "view");
          if (!legacy) { return state; }
          const existing = state.tabs.find((tab) => tab.id === id);
          const tabs = existing
            ? state.tabs.filter((tab) => tab.id !== oldId)
            : state.tabs.map((tab) => tab.id === oldId ? { ...tab, id, instanceId, title: title ?? tab.title } : tab);
          return {
            tabs,
            activeTabId: state.activeTabId === oldId ? id : state.activeTabId,
            projectSessions: Object.fromEntries(Object.entries(state.projectSessions).map(([key, session]) => [key, {
              ...session,
              tabIds: [...new Set(session.tabIds.map((savedId) => savedId === oldId ? id : savedId))],
              activeTabId: session.activeTabId === oldId ? id : session.activeTabId
            }]))
          };
        });
        return id;
      },

      setApplicationRunSelection: (id, runId) => set((state) => ({
        tabs: state.tabs.map((tab) => {
          if (tab.id !== id || tab.type !== "application") { return tab; }
          if (runId) { return { ...tab, selectedRunId: runId }; }
          const { selectedRunId: _selectedRunId, ...workingTab } = tab;
          return workingTab;
        })
      })),

      setGuidedFlowTarget: (ref, target) =>
        set((state) => ({
          tabs: state.tabs.map((tab) =>
            tab.type === "guided-flow" && tab.ref === ref
              ? {
                  ...tab,
                  setupTarget: target,
                  title: target?.name ?? "New flow"
                }
              : tab
          )
        })),

      moveTab: (id, toIndex) =>
        set((state) => {
          const from = state.tabs.findIndex((t) => t.id === id);
          if (from === -1) {
            return state;
          }
          const tabs = [...state.tabs];
          const [movedTab] = tabs.splice(from, 1);
          tabs.splice(clampIndex(toIndex, tabs.length + 1), 0, movedTab);
          // A drop that would break the group is pulled back to the nearest
          // order that keeps it contiguous — the bar can show no other.
          const moved = state.tabs[from];
          const sessionTabIds = tabs
            .filter((tab) => tab.projectId === moved.projectId)
            .map((tab) => tab.id);
          return {
            tabs: gatherProjectTabs(tabs, state.activeProjectId),
            projectSessions: updateSession(
              state.projectSessions,
              moved.projectId,
              (session) => ({ ...session, tabIds: sessionTabIds })
            )
          };
        }),

      getActiveTab: () => {
        const { tabs, activeTabId } = get();
        return tabs.find((t) => t.id === activeTabId) ?? null;
      },

      setActiveProjectId: (requestedProjectId) =>
        set((state) => {
          // Tabs spell the loose bucket as no project, so an active "default"
          // would put every loose tab out of scope.
          const projectId = projectOf(requestedProjectId ?? undefined) ?? null;
          const session = sessionFor(
            state.projectSessions,
            projectId ?? undefined
          );
          const currentTab = state.tabs.find(
            (tab) => tab.id === state.activeTabId
          );
          const fallbackTab = state.tabs.find((tab) =>
            projectId
              ? tab.projectId === projectId
              : tab.projectId === undefined
          );
          const activeTabId =
            session.activeTabId ??
            (currentTab &&
            (projectId
              ? currentTab.projectId === projectId
              : currentTab.projectId === undefined)
              ? currentTab.id
              : fallbackTab?.id) ??
            null;
          return {
            activeProjectId: projectId,
            activeTabId,
            tabs: gatherProjectTabs(state.tabs, projectId)
          };
        }),

      resolvePersonalProject: (projectId) =>
        set((state) => {
          const stalePersonalActive =
            state.activeProjectId !== null &&
            state.activeProjectId.startsWith("personal:") &&
            state.activeProjectId !== projectId;
          if (state.personalProjectId === projectId && !stalePersonalActive) {
            return state;
          }
          const looseSession = sessionFor(state.projectSessions, undefined);
          const existingSession = sessionFor(
            state.projectSessions,
            projectId
          );
          const migratedTabs = state.tabs.map((tab) =>
            tab.projectId === undefined && !isGlobalWorkspaceTab(tab)
              ? { ...tab, projectId }
              : tab
          );
          const looseTabIds = migratedTabs
            .filter((tab) => tab.projectId === projectId)
            .map((tab) => tab.id);
          const mergedIds = Array.from(
            new Set([...existingSession.tabIds, ...looseTabIds])
          );
          const projectSessions = { ...state.projectSessions };
          delete projectSessions[LOOSE_PROJECT_ID];
          const hadSession = Object.prototype.hasOwnProperty.call(
            state.projectSessions,
            projectId
          );
          const hadLooseSession = Object.prototype.hasOwnProperty.call(
            state.projectSessions,
            LOOSE_PROJECT_ID
          );
          if (hadSession || hadLooseSession || mergedIds.length > 0) {
            projectSessions[projectId] = {
              tabIds: mergedIds,
              activeTabId:
                existingSession.activeTabId ??
                (looseSession.activeTabId &&
                mergedIds.includes(looseSession.activeTabId)
                  ? looseSession.activeTabId
                  : null),
              selectedChatThreadId:
                existingSession.selectedChatThreadId ??
                looseSession.selectedChatThreadId
            };
          }
          const activeProjectId =
            state.activeProjectId === null ||
            state.activeProjectId === LOOSE_PROJECT_ID ||
            state.activeProjectId === state.personalProjectId ||
            stalePersonalActive
              ? projectId
              : state.activeProjectId;
          return {
            tabs: gatherProjectTabs(migratedTabs, activeProjectId),
            activeTabId: stalePersonalActive
              ? (projectSessions[projectId]?.activeTabId ?? null)
              : state.activeTabId,
            activeProjectId,
            personalProjectId: projectId,
            projectSessions
          };
        }),

      setSelectedChatThread: (projectId, threadId) =>
        set((state) => ({
          projectSessions: updateSession(
            state.projectSessions,
            projectId ?? undefined,
            (session) => ({ ...session, selectedChatThreadId: threadId })
          )
        })),

      openProject: ({ id, documents }) =>
        set((state) => {
          const previous = sessionFor(state.projectSessions, id);
          const hasSession = Object.prototype.hasOwnProperty.call(
            state.projectSessions,
            id
          );
          const owned = new Map(
            state.tabs
              .filter((tab) => tab.projectId === id)
              .map((tab) => [tab.id, tab] as const)
          );
          const available = new Map(
            (documents ?? []).map((document) => [
              tabId(document.type, document.ref, document.instanceId),
              document
            ])
          );
          const restored = hasSession
            ? previous.tabIds
                .map((savedTabId) =>
                  documents === undefined
                    ? owned.get(savedTabId)
                    : owned.get(savedTabId)?.type === "guided-flow" ||
                        owned.get(savedTabId)?.type === "entity" ||
                        available.has(savedTabId) ||
                        (owned.get(savedTabId)?.type === "application" &&
                          available.has(tabId("application", owned.get(savedTabId)?.ref ?? "")))
                      ? owned.get(savedTabId)
                      : undefined
                )
                .filter(
                  (tab): tab is WorkspaceTab =>
                    tab !== undefined && tab.type !== "project"
                )
            : [];
          const finalProjectTabs = restored;
          const finalIds = new Set(finalProjectTabs.map((tab) => tab.id));
          const others = state.tabs.filter(
            (t) =>
              t.type !== "project" &&
              t.projectId !== id &&
              !finalIds.has(t.id)
          );
          // The group lands where its first member already sat, so opening a
          // project the user has tabs from does not reshuffle the bar.
          const at = state.tabs.findIndex((t) => finalIds.has(t.id));
          const head =
            at === -1 ? others.length : Math.min(at, others.length);
          const activeTabId =
            previous.activeTabId && finalIds.has(previous.activeTabId)
              ? previous.activeTabId
              : null;
          return {
            tabs: gatherProjectTabs(
              [
                ...others.slice(0, head),
                ...finalProjectTabs,
                ...others.slice(head)
              ],
              id
            ),
            activeTabId,
            activeProjectId: id,
            projectSessions: {
              ...state.projectSessions,
              [id]: {
                tabIds: finalProjectTabs.map((tab) => tab.id),
                activeTabId,
                selectedChatThreadId:
                  previous.selectedChatThreadId &&
                  finalProjectTabs.some(
                    (tab) =>
                      tab.type === "chat" &&
                      tab.ref === previous.selectedChatThreadId
                  )
                    ? previous.selectedChatThreadId
                    : null
              }
            }
          };
        }),

      closeProject: (projectId) => {
        const closingTabs = get().tabs.filter(
          (tab) => tab.projectId === projectId
        );
        set((state) => {
          const tabs = state.tabs.filter((t) => t.projectId !== projectId);
          const activeStillOpen = tabs.some(
            (t) => t.id === state.activeTabId
          );
          // Focus what the group left behind: the tab that slid into its
          // place, else the one just before it. All tabs before `at` survive
          // the filter, so `tabs[at]` is the first survivor past the group's
          // first member — contiguous or not.
          const at = state.tabs.findIndex((t) => t.projectId === projectId);
          const neighbour = tabs[at] ?? tabs[at - 1] ?? tabs[tabs.length - 1];
          const activeProjectId =
            state.activeProjectId === projectId
              ? null
              : state.activeProjectId;
          const projectSessions = { ...state.projectSessions };
          delete projectSessions[projectId];
          return {
            tabs: gatherProjectTabs(tabs, activeProjectId),
            activeTabId: activeStillOpen
              ? state.activeTabId
              : (neighbour?.id ?? null),
            activeProjectId,
            projectSessions
          };
        });
        const proposalStore = useDocumentProposalStore.getState();
        for (const tab of closingTabs) {
          if (tab.type === "text") {
            proposalStore.clearProposal(tab.ref);
          }
        }
      }
    };
    },
    {
      name: "workspace-tabs-storage",
      version: 4,
      partialize: (state) => ({
        tabs: state.tabs,
        activeTabId: state.activeTabId,
        activeProjectId: state.activeProjectId,
        personalProjectId: state.personalProjectId,
        projectSessions: state.projectSessions
      }),
      // State persisted before the store kept its tabs gathered (or edited by
      // hand) is canonicalized on the way in, so the invariant holds from the
      // first render.
      merge: (persisted, current) => {
        // Safety: the persisted blob is whatever `partialize` wrote, and any
        // field it is missing falls back to `current`.
        const merged = {
          ...current,
          ...(persisted as Partial<WorkspaceTabsState> | undefined)
        };
        merged.tabs = (merged.tabs ?? []).map(restoreInstanceFields);
        const projectSessions =
          merged.projectSessions &&
          Object.keys(merged.projectSessions).length > 0
            ? merged.projectSessions
            : sessionFromTabs(merged.tabs ?? [], merged.activeTabId ?? null);
        // An explicitly selected project remains selected after its last tab
        // is closed, so a new document still belongs to that project. The
        // personal project always exists, so it survives a reload even before
        // it has a tab; dropping it renamed its home tab to "Home".
        const persistedProjectId = merged.activeProjectId ?? null;
        const activeProjectId =
          persistedProjectId &&
          (persistedProjectId === merged.personalProjectId ||
            Object.prototype.hasOwnProperty.call(
              projectSessions,
              persistedProjectId
            ))
            ? persistedProjectId
            : stillOpen(merged.tabs ?? [], persistedProjectId);
        return {
          ...merged,
          projectSessions,
          activeProjectId,
          personalProjectId: merged.personalProjectId ?? null,
          tabs: gatherProjectTabs(merged.tabs ?? [], activeProjectId)
        };
      },
      migrate: (persisted, version) => {
        const state = persisted as Partial<WorkspaceTabsState>;
        return {
          tabs: (state.tabs ?? []).map(restoreInstanceFields),
          activeTabId: state.activeTabId ?? null,
          activeProjectId: state.activeProjectId ?? null,
          personalProjectId: state.personalProjectId ?? null,
          projectSessions:
            version < 2 || !state.projectSessions
              ? sessionFromTabs(state.tabs ?? [], state.activeTabId ?? null)
              : state.projectSessions
        };
      }
    }
  )
);

/**
 * The project a newly created document belongs to. Read outside React — every
 * creation site is inside a mutation callback, not a render — so a project
 * opened after the component mounted is still the one that counts.
 */
export const creationProjectId = (): string => {
  const state = useWorkspaceTabsStore.getState();
  const userId = useAuth.getState().user?.id;
  return (
    state.activeProjectId ??
    state.personalProjectId ??
    (userId ? `personal:${userId}` : LOOSE_PROJECT_ID)
  );
};
