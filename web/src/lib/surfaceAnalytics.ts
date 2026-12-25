/**
 * Records which document kinds, app pages and panels people open, for the
 * opt-in product analytics in `./analytics`. Each surface is reported at most
 * once per session, by kind only: never which document, project or page
 * content. See docs/analytics.md.
 *
 * Only opens the person makes count. The tab and panel state restored from
 * storage at launch is the baseline, so a restored tab is reported only when
 * it is opened again.
 */
import type { AppPage, DocumentKind, Panel } from "@nodetool-ai/analytics";
import { isPageTabKey } from "../components/workspace/pageTabs";
import {
  useBottomPanelStore,
  type BottomPanelView
} from "../stores/BottomPanelStore";
import { usePanelStore, type LeftPanelView } from "../stores/PanelStore";
import { useRightPanelStore } from "../stores/RightPanelStore";
import {
  useWorkspaceTabsStore,
  type WorkspaceTab,
  type WorkspaceTabType
} from "../stores/WorkspaceTabsStore";
import { currentViewport, trackProductEvent } from "./analytics";

/** Exhaustive, so a new tab type fails the type check until it is mapped. */
const DOCUMENT_KIND_BY_TAB_TYPE = {
  workflow: "workflow",
  image: "image",
  svg: "svg",
  sketch: "sketch",
  timeline: "timeline",
  storyboard: "storyboard",
  script: "script",
  jsscript: "jsscript",
  skill: "skill",
  model3d: "model3d",
  audio: "audio",
  text: "text",
  document: "document",
  application: "application",
  "example-app": "example_app",
  game: "game",
  chat: "chat",
  "workspace-file": "workspace_file",
  "project-list": "project_list",
  project: "project",
  "guided-flow": "guided_flow",
  "project-new": "project_new",
  create: "create",
  canvas: null,
  entity: null,
  page: null
} as const satisfies Record<WorkspaceTabType, DocumentKind | null>;

const APP_PAGE_VALUES: ReadonlySet<string> = new Set<AppPage>([
  "assets",
  "tutorials",
  "examples",
  "costs",
  "models",
  "packages",
  "collections",
  "entities",
  "lipsync",
  "effects",
  "memory",
  "settings",
  "admin"
]);

type SurfaceOpen =
  | { event: "document_opened"; documentKind: DocumentKind }
  | { event: "page_opened"; page: AppPage };

/** What opening this tab reports. Reads only the tab's type and page key. */
export const surfaceForTab = (tab: WorkspaceTab): SurfaceOpen => {
  if (tab.type === "page") {
    const page =
      isPageTabKey(tab.ref) && APP_PAGE_VALUES.has(tab.ref)
        ? (tab.ref as AppPage)
        : "other";
    return { event: "page_opened", page };
  }
  if (tab.type === "entity") {
    return { event: "page_opened", page: "entities" };
  }
  if (tab.type === "canvas") {
    return { event: "page_opened", page: "other" };
  }
  return {
    event: "document_opened",
    documentKind: DOCUMENT_KIND_BY_TAB_TYPE[tab.type]
  };
};

const reported = new Set<string>();

const reportOnce = (key: string, send: () => void): void => {
  if (reported.has(key)) {
    return;
  }
  reported.add(key);
  send();
};

const reportTab = (tab: WorkspaceTab): void => {
  const surface = surfaceForTab(tab);
  const viewport = currentViewport();
  if (surface.event === "page_opened") {
    reportOnce(`page:${surface.page}`, () =>
      trackProductEvent({
        event: "page_opened",
        properties: { page: surface.page, viewport }
      })
    );
    return;
  }
  reportOnce(`document:${surface.documentKind}`, () =>
    trackProductEvent({
      event: "document_opened",
      properties: { documentKind: surface.documentKind, viewport }
    })
  );
};

/** Exhaustive, so a new left panel view fails the type check until it is mapped. */
const PANEL_BY_LEFT_VIEW = {
  documents: "documents",
  workflows: "workflows",
  chats: "chats",
  sketches: "sketches",
  timelines: "timelines",
  storyboards: "storyboards",
  entities: "entities",
  examples: "examples",
  scripts: "scripts",
  jsscripts: "jsscripts",
  skills: "skills",
  apps: "apps",
  settings: "settings",
  history: "history",
  favorites: "favorites",
  assets: "assets",
  library: "library",
  files: "files",
  nodes: "nodes",
  more: "more"
} as const satisfies Record<LeftPanelView, Panel>;

const PANEL_BY_BOTTOM_VIEW = {
  activity: "activity",
  versions: "versions"
} as const satisfies Record<BottomPanelView, Panel>;

const reportPanel = (panel: Panel): void => {
  reportOnce(`panel:${panel}`, () =>
    trackProductEvent({
      event: "panel_opened",
      properties: { panel, viewport: currentViewport() }
    })
  );
};

interface PanelSnapshot<View extends string> {
  isVisible: boolean;
  activeView: View;
}

/** The view to report when a panel goes from `prev` to `next`, or null. */
export const openedPanelView = <View extends string>(
  prev: PanelSnapshot<View>,
  next: PanelSnapshot<View>
): View | null => {
  if (!next.isVisible) {
    return null;
  }
  if (!prev.isVisible || prev.activeView !== next.activeView) {
    return next.activeView;
  }
  return null;
};

let stopTracking: (() => void) | null = null;

/**
 * Start watching the workspace tabs and panels. Safe to call more than once.
 * Without consent every report is dropped by the analytics client.
 */
export const startSurfaceAnalytics = (): void => {
  if (stopTracking) {
    return;
  }
  try {
    const unsubscribers = [
      useWorkspaceTabsStore.subscribe((state, prev) => {
        if (!state.activeTabId || state.activeTabId === prev.activeTabId) {
          return;
        }
        const tab = state.tabs.find((t) => t.id === state.activeTabId);
        if (tab) {
          reportTab(tab);
        }
      }),
      usePanelStore.subscribe((state, prev) => {
        const view = openedPanelView(prev.panel, state.panel);
        if (view) {
          reportPanel(PANEL_BY_LEFT_VIEW[view]);
        }
      }),
      useBottomPanelStore.subscribe((state, prev) => {
        const view = openedPanelView(prev.panel, state.panel);
        if (view) {
          reportPanel(PANEL_BY_BOTTOM_VIEW[view]);
        }
      }),
      useRightPanelStore.subscribe((state, prev) => {
        if (openedPanelView(prev.panel, state.panel)) {
          reportPanel("inspector");
        }
      })
    ];
    stopTracking = () => {
      for (const unsubscribe of unsubscribers) {
        unsubscribe();
      }
    };
  } catch {
    // Analytics never affects the product.
  }
};

/** For tests: stop watching and forget what this session reported. */
export const resetSurfaceAnalyticsForTests = (): void => {
  stopTracking?.();
  stopTracking = null;
  reported.clear();
};
