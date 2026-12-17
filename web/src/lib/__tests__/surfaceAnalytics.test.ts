/**
 * Surface-open analytics: one event per surface per session, kinds only,
 * nothing before consent, and no report for state restored at launch.
 */
import {
  APP_PAGES,
  DOCUMENT_KINDS,
  type AnalyticsBatch,
  type AnalyticsEnvelope
} from "@nodetool-ai/analytics";

jest.mock("../env", () => ({ isElectron: false }));

jest.mock("../runtimeConfig", () => ({
  isCloudProfile: () => false,
  getRuntimeConfig: () => ({ version: "0.8.4" })
}));

import { initProductAnalytics, resetProductAnalyticsForTests } from "../analytics";
import {
  openedPanelView,
  resetSurfaceAnalyticsForTests,
  startSurfaceAnalytics,
  surfaceForTab
} from "../surfaceAnalytics";
import { useBottomPanelStore } from "../../stores/BottomPanelStore";
import { usePanelStore } from "../../stores/PanelStore";
import { useRightPanelStore } from "../../stores/RightPanelStore";
import {
  useWorkspaceTabsStore,
  type WorkspaceTabType
} from "../../stores/WorkspaceTabsStore";

const WORKFLOW_ID = "0123456789abcdef0123456789abcdef";
const SKETCH_ID = "fedcba9876543210fedcba9876543210";

type FetchMock = jest.Mock<Promise<Response>, [RequestInfo | URL, RequestInit?]>;

const okFetch = (): FetchMock =>
  jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async () => ({ ok: true, status: 202 }) as Response
  );

const sentEvents = (fetchMock: FetchMock): AnalyticsEnvelope[] =>
  fetchMock.mock.calls.flatMap(
    ([, init]) => (JSON.parse(init?.body as string) as AnalyticsBatch).events
  );

const surfaceEvents = (events: readonly AnalyticsEnvelope[]) =>
  events
    .filter((e) => e.event.endsWith("_opened"))
    .map((e) => ({ event: e.event, properties: e.properties }));

const resetStores = (): void => {
  useWorkspaceTabsStore.setState({
    tabs: [],
    activeTabId: null,
    activeProjectId: null,
    projectSessions: {}
  });
  usePanelStore.setState((s) => ({
    panel: { ...s.panel, isVisible: false, activeView: "documents" }
  }));
  useBottomPanelStore.setState((s) => ({
    panel: { ...s.panel, isVisible: false, activeView: "activity" }
  }));
  useRightPanelStore.setState((s) => ({
    panel: { ...s.panel, isVisible: false }
  }));
};

beforeEach(() => {
  window.localStorage.clear();
  resetSurfaceAnalyticsForTests();
  resetProductAnalyticsForTests();
  resetStores();
});

afterEach(() => {
  resetSurfaceAnalyticsForTests();
  resetProductAnalyticsForTests();
});

const grantedClient = async () => {
  const fetchMock = okFetch();
  const client = initProductAnalytics({ fetch: fetchMock });
  await client?.ready;
  await client?.setConsent("productAnalytics", "granted");
  return { client, fetchMock };
};

describe("surface analytics", () => {
  it("sends nothing before consent", async () => {
    const fetchMock = okFetch();
    const client = initProductAnalytics({ fetch: fetchMock });
    await client?.ready;
    startSurfaceAnalytics();
    useWorkspaceTabsStore.getState().openTab({ type: "workflow", ref: WORKFLOW_ID });
    usePanelStore.getState().setActiveView("assets");
    usePanelStore.getState().setVisibility(true);
    await client?.flush({ force: true });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(client?.recentEvents()).toEqual([]);
  });

  it("reports each document kind, page and panel once per session, by kind only", async () => {
    const { client, fetchMock } = await grantedClient();
    startSurfaceAnalytics();
    const tabs = useWorkspaceTabsStore.getState();
    const workflowTab = tabs.openTab({ type: "workflow", ref: WORKFLOW_ID });
    tabs.openTab({ type: "sketch", ref: SKETCH_ID });
    useWorkspaceTabsStore.getState().setActiveTab(workflowTab);
    tabs.openTab({ type: "page", ref: "settings" });

    usePanelStore.getState().setActiveView("assets");
    usePanelStore.getState().setVisibility(true);
    usePanelStore.getState().setVisibility(false);
    usePanelStore.getState().setVisibility(true);
    useBottomPanelStore.getState().setActiveView("activity");
    useBottomPanelStore.getState().setVisibility(true);
    useRightPanelStore.getState().openInspector();

    await client?.flush({ force: true });
    const events = sentEvents(fetchMock);
    expect(surfaceEvents(events)).toEqual([
      {
        event: "document_opened",
        properties: { documentKind: "workflow", viewport: "desktop" }
      },
      {
        event: "document_opened",
        properties: { documentKind: "sketch", viewport: "desktop" }
      },
      { event: "page_opened", properties: { page: "settings", viewport: "desktop" } },
      { event: "panel_opened", properties: { panel: "assets", viewport: "desktop" } },
      { event: "panel_opened", properties: { panel: "activity", viewport: "desktop" } },
      { event: "panel_opened", properties: { panel: "inspector", viewport: "desktop" } }
    ]);
    const serialized = JSON.stringify(events);
    for (const leaked of [WORKFLOW_ID, SKETCH_ID]) {
      expect(serialized).not.toContain(leaked);
    }
  });

  it("does not report the tab and panels restored at launch", async () => {
    const { client, fetchMock } = await grantedClient();
    useWorkspaceTabsStore.getState().openTab({ type: "workflow", ref: WORKFLOW_ID });
    usePanelStore.getState().setVisibility(true);
    startSurfaceAnalytics();
    await client?.flush({ force: true });
    expect(surfaceEvents(sentEvents(fetchMock))).toEqual([]);
  });
});

describe("surfaceForTab", () => {
  const ALL_TAB_TYPES: readonly WorkspaceTabType[] = [
    "workflow",
    "image",
    "svg",
    "sketch",
    "timeline",
    "storyboard",
    "script",
    "jsscript",
    "skill",
    "model3d",
    "audio",
    "text",
    "document",
    "application",
    "example-app",
    "game",
    "chat",
    "workspace-file",
    "page",
    "project-list",
    "project",
    "guided-flow",
    "project-new",
    "entity",
    "create"
  ];

  it("maps every tab type to an allowed value", () => {
    for (const type of ALL_TAB_TYPES) {
      const surface = surfaceForTab({ id: "t", type, ref: "settings", mode: "edit", title: "" });
      if (surface.event === "page_opened") {
        expect(APP_PAGES).toContain(surface.page);
      } else {
        expect(DOCUMENT_KINDS).toContain(surface.documentKind);
      }
    }
  });

  it("reports an unknown page key as other", () => {
    expect(
      surfaceForTab({ id: "t", type: "page", ref: "secret-page", mode: "view", title: "" })
    ).toEqual({ event: "page_opened", page: "other" });
  });
});

describe("openedPanelView", () => {
  it("reports a panel being shown or switched while shown", () => {
    const hidden = { isVisible: false, activeView: "assets" };
    const shown = { isVisible: true, activeView: "assets" };
    expect(openedPanelView(hidden, shown)).toBe("assets");
    expect(openedPanelView(shown, { isVisible: true, activeView: "files" })).toBe("files");
    expect(openedPanelView(shown, shown)).toBeNull();
    expect(openedPanelView(shown, hidden)).toBeNull();
  });
});
