/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";

import {
  EmptyState,
  TYPOGRAPHY,
  TabGroup,
  type TabItem,
  FlexColumn,
  CONTROL,
  SHADOW,
  Z_INDEX,
  reducedMotion,
  MOTION,
  SPACING,
  getSpacingPx,
  Drawer,
  PanelHeader,
  StatusDot,
  ResizeHandle
} from "../ui_primitives";
import {
  useResizeBottomPanel,
  bottomPanelHeight,
  BOTTOM_PANEL_MIN_DRAG_SIZE,
  BOTTOM_PANEL_MAX_SIZE
} from "../../hooks/handlers/useResizeBottomPanel";
import {
  BOTTOM_PANEL_GROUPS,
  BottomPanelView,
  useBottomPanelStore
} from "../../stores/BottomPanelStore";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import isEqual from "../../utils/isEqual";
import TracePanel from "./TracePanel";
import QueuePanel from "./jobs/QueuePanel";
import GenerationsPanel from "./generations/GenerationsPanel";
import WorkersPanel from "../workers/WorkersPanel";
import WorkerStatusIndicator from "../workers/WorkerStatusIndicator";
import {
  VersionHistoryPanel,
  type RestoredWorkflowTokens
} from "../version/VersionHistoryPanel";
import { useCombo } from "../../stores/KeyPressedStore";
import { useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";
import { useOnboardingStore } from "../../stores/OnboardingStore";
import {
  useWorkflowManager,
  useWorkflowManagerStore
} from "../../contexts/WorkflowManagerContext";
import { ContextMenuProvider } from "../../providers/ContextMenuProvider";
import ContextMenus from "../context_menus/ContextMenus";
import { WorkflowVersion } from "../../stores/ApiTypes";
import { useRunningJobs } from "../../hooks/useRunningJobs";
import { useGenerationActivityStore } from "../../stores/GenerationActivityStore";
import { useSystemStatsStore } from "../../stores/systemStatsHandler";
import { globalWebSocketManager } from "../../lib/websocket/GlobalWebSocketManager";
import { isCloudProfile } from "../../lib/runtimeConfig";
import { BASE_URL } from "../../stores/BASE_URL";
import type { NodeStoreState } from "../../stores/NodeStore";
import PanelErrorBoundary from "../common/PanelErrorBoundary";

// icons
import TimelineIcon from "@mui/icons-material/Timeline";
import ArticleIcon from "@mui/icons-material/Article";
import HistoryIcon from "@mui/icons-material/History";
import PlaylistPlayIcon from "@mui/icons-material/PlaylistPlay";
import MemoryIcon from "@mui/icons-material/Memory";
import AutoAwesomeOutlinedIcon from "@mui/icons-material/AutoAwesomeOutlined";

const HEADER_HEIGHT = CONTROL.height.md;

// Worker label derived from BASE_URL. Empty means this machine, which needs no
// label: 5 of 9 newcomers in UX study 17 could not say what "worker:local" was.
const workerLabel = (() => {
  if (!BASE_URL) return null;
  try {
    return `worker:${new URL(BASE_URL).hostname}`;
  } catch {
    return "worker:remote";
  }
})();

/**
 * The live connection as the status bar names it. The app opens the socket
 * the first time something needs it, so before that it is `idle`, not
 * `offline`: a first-time user reading "offline" on a working app takes it
 * as something to fix.
 */
export type WsStatus = "connected" | "connecting" | "offline" | "idle";

const readWsStatus = (): WsStatus => {
  if (globalWebSocketManager.isConnectionOpen()) return "connected";
  if (!globalWebSocketManager.hasConnectionStarted()) return "idle";
  return globalWebSocketManager.getConnectionState().isConnecting
    ? "connecting"
    : "offline";
};

export const useWsStatus = (): WsStatus => {
  const [status, setStatus] = useState(readWsStatus);
  useEffect(() => {
    const sync = () => setStatus(readWsStatus());
    const offOpen = globalWebSocketManager.subscribeEvent("open", sync);
    const offClose = globalWebSocketManager.subscribeEvent("close", sync);
    const offState = globalWebSocketManager.subscribeEvent("stateChange", sync);
    sync();
    return () => {
      offOpen();
      offClose();
      offState();
    };
  }, []);
  return status;
};

export const useGraphCounts = (
  workflowId: string | null | undefined
): { nodes: number; edges: number } => {
  const nodeStore = useWorkflowManager((state) =>
    workflowId ? state.nodeStores[workflowId] : undefined
  );
  const [counts, setCounts] = useState<{ nodes: number; edges: number }>(() => {
    if (!nodeStore) return { nodes: 0, edges: 0 };
    const s = nodeStore.getState();
    return { nodes: s.nodes.length, edges: s.edges.length };
  });

  useEffect(() => {
    if (!nodeStore) {
      setCounts({ nodes: 0, edges: 0 });
      return;
    }
    // Keep the previous object when the counts are unchanged. `nodes` gets a
    // new identity on every drag frame, and a fresh object would re-render
    // the whole bottom panel each time.
    const sync = (s: NodeStoreState) =>
      setCounts((prev) =>
        prev.nodes === s.nodes.length && prev.edges === s.edges.length
          ? prev
          : { nodes: s.nodes.length, edges: s.edges.length }
      );
    sync(nodeStore.getState());
    return nodeStore.subscribe((state: NodeStoreState, prev: NodeStoreState) => {
      if (state.nodes !== prev.nodes || state.edges !== prev.edges) {
        sync(state);
      }
    });
  }, [nodeStore]);

  return counts;
};

interface ViewSpec {
  id: BottomPanelView;
  label: string;
  icon: React.ReactNode;
}

const VIEW_SPECS = {
  logs: { id: "logs", icon: <ArticleIcon /> },
  queue: { id: "queue", icon: <PlaylistPlayIcon /> },
  generations: { id: "generations", icon: <AutoAwesomeOutlinedIcon /> },
  workers: { id: "workers", icon: <MemoryIcon /> },
  versions: { id: "versions", icon: <HistoryIcon /> },
  trace: { id: "trace", icon: <TimelineIcon /> }
} satisfies Record<BottomPanelView, Omit<ViewSpec, "label">>;

const PANEL_VIEWS = BOTTOM_PANEL_GROUPS.flatMap((g) => g.views);

const isPanelView = (value: string): value is BottomPanelView =>
  PANEL_VIEWS.some((view) => view === value);

/** Views that only show something for an open workflow. */
const WORKFLOW_VIEWS: readonly BottomPanelView[] = ["versions", "trace"];

/**
 * The status bar's tabs. Versions and Trace describe a workflow, so they show
 * only while one is the active tab, or while their panel is the one open.
 * Workers are remote runners the server provisions, which the cloud refuses.
 */
/**
 * Run tools that mean nothing before anything has run. UX study 26: 15 of 15
 * first looks could not explain Logs, Queue and Workers (study 25, C8).
 */
const RUN_TOOL_VIEWS: readonly BottomPanelView[] = ["logs", "queue", "workers"];

export const statusBarViews = ({
  workflowActive,
  openView,
  cloud,
  hasRun = true,
  hasMade = true
}: {
  workflowActive: boolean;
  openView: BottomPanelView | null;
  cloud: boolean;
  /** Something has run: Logs, Queue and Workers appear. */
  hasRun?: boolean;
  /** Something was made: Generations appears. */
  hasMade?: boolean;
}): BottomPanelView[] =>
  PANEL_VIEWS.filter((view) => {
    if (view === "workers" && cloud) {
      return false;
    }
    if (view !== openView) {
      if (RUN_TOOL_VIEWS.includes(view) && !hasRun) {
        return false;
      }
      if (view === "generations" && !hasMade) {
        return false;
      }
    }
    if (WORKFLOW_VIEWS.includes(view)) {
      return workflowActive || view === openView;
    }
    return true;
  });

/**
 * Width of the status bar below which the cpu/mem and node-count readout is
 * hidden. The tabs, the worker status and that readout need about this much
 * together. With a side panel docked at 1280 the bar is narrower, and the
 * readout used to cover the last tab ("Trace" cut to "T").
 */
export const STATUS_BAR_READOUT_MIN_WIDTH = 900;

export const styles = (theme: Theme) =>
  css({
    position: "fixed",
    bottom: "0",
    left: "0",
    right: "0",
    zIndex: Z_INDEX.sticky,
    ".panel-container": {
      flexShrink: 0,
      position: "relative",
      backgroundColor: theme.vars.palette.background.default
    },
    ".panel-content": {
      display: "flex",
      flexDirection: "column",
      flex: 1,
      height: "100%",
      border: "0",
      minHeight: 0
    },
    ".panel-tabbar": {
      height: `${HEADER_HEIGHT}px`,
      minHeight: `${HEADER_HEIGHT}px`,
      display: "flex",
      alignItems: "stretch",
      gap: 0,
      padding: 0,
      backgroundColor: theme.vars.palette.background.default,
      borderTop: `1px solid ${theme.vars.palette.divider}`,
      ...TYPOGRAPHY.sans.label,
      lineHeight: 1,
      color: theme.vars.palette.text.secondary,
      userSelect: "none",
      // Sized by the bar's own width, not the window's: a docked side panel
      // narrows the bar without narrowing the window.
      containerType: "inline-size",
      containerName: "statusbar",

      "& .status-cluster": {
        display: "inline-flex",
        alignItems: "center",
        gap: getSpacingPx(SPACING.md),
        padding: `0 ${getSpacingPx(SPACING.xl)}`, // was 0 14px
        flexShrink: 0,
        whiteSpace: "nowrap"
      },

      "& .sep": {
        color: theme.vars.palette.text.disabled,
        margin: `0 ${getSpacingPx(SPACING.micro)}`
      },

      "& .tab-rail": {
        flexShrink: 1,
        minWidth: 0,
        minHeight: 0,
        height: "100%",
        "& .MuiTab-root": {
          minHeight: 0,
          height: `${HEADER_HEIGHT}px`,
          paddingTop: 0,
          paddingBottom: 0
        },
        "& .MuiTab-iconWrapper": { color: theme.vars.palette.text.disabled },
        "& .Mui-selected .MuiTab-iconWrapper": {
          color: theme.vars.palette.primary.main
        }
      },

      "& .meta-cluster": {
        marginLeft: "auto",
        display: "inline-flex",
        alignItems: "center",
        gap: getSpacingPx(SPACING.lg),
        padding: `0 ${getSpacingPx(SPACING.lg)} 0 ${getSpacingPx(SPACING.xl)}`,
        flexShrink: 0,
        whiteSpace: "nowrap",
        fontVariantNumeric: "tabular-nums"
      },

      "& .meta-pair": {
        display: "inline-flex",
        alignItems: "center",
        gap: getSpacingPx(SPACING.sm)
      },

      "& .meta-key": {
        color: theme.vars.palette.text.disabled,
        textTransform: "lowercase"
      },

      "& .meta-value": {
        color: theme.vars.palette.text.secondary
      },

      // After the readout's own rule, so it wins at equal specificity.
      [`@container statusbar (max-width: ${STATUS_BAR_READOUT_MIN_WIDTH}px)`]: {
        "& .meta-cluster": { display: "none" }
      }
    },
    ".panel-body": {
      flex: 1,
      minHeight: 0,
      overflow: "hidden",
      display: "flex",
      flexDirection: "column"
    }
  });

export const PanelBodyContent = memo(function PanelBodyContent({
  activeView
}: {
  activeView: BottomPanelView;
}) {
  const { t } = useTranslation();
  const currentWorkflowId = useWorkspaceTabsStore((state) => {
    const tab = state.tabs.find((item) => item.id === state.activeTabId);
    return tab?.type === "workflow" ? tab.ref : null;
  });
  const activeNodeStore = useWorkflowManager((state) =>
    currentWorkflowId ? state.nodeStores[currentWorkflowId] : undefined
  );
  const workflowManagerStore = useWorkflowManagerStore();

  const handleRestoreVersion = useCallback(
    async (version: WorkflowVersion, restored: RestoredWorkflowTokens) => {
      if (!activeNodeStore || !currentWorkflowId) {
        return;
      }
      const { restoreWorkflowVersion } = await import(
        "./restoreWorkflowVersion"
      );
      const closedTabKeys = restoreWorkflowVersion(
        activeNodeStore,
        currentWorkflowId,
        version.graph
      );
      if (closedTabKeys.length > 0) {
        workflowManagerStore.setState((state) => {
          const nodeStores = { ...state.nodeStores };
          closedTabKeys.forEach((key) => delete nodeStores[key]);
          return { nodeStores };
        });
      }
      const storeState = activeNodeStore.getState();
      // The restore rewrote the row on the server. Without its new tokens
      // the next save fails as an optimistic-concurrency conflict.
      if (restored.updated_at) {
        storeState.setWorkflowUpdatedAt(restored.updated_at, restored.etag);
      }
      storeState.setWorkflowDirty(true);
    },
    [activeNodeStore, currentWorkflowId, workflowManagerStore]
  );

  const closeView = useBottomPanelStore((s) => s.closePanel);

  switch (activeView) {
    case "logs":
      return <PanelErrorBoundary panelName={t("i18n-next31.panels.runLogs")}><TracePanel view="logs" workflowId={currentWorkflowId} /></PanelErrorBoundary>;
    case "queue":
      return (
        <FlexColumn
          className="queue-panel"
          fullWidth
          fullHeight
          sx={{ overflow: "hidden" }}
        >
          <PanelHeader title={t("i18n-next31.panels.queue")} docsTopic="debugging" />
          <FlexColumn
            fullWidth
            sx={{
              flex: 1,
              minHeight: 0,
              overflow: "hidden",
              paddingInline: getSpacingPx(SPACING.lg)
            }}
          >
            <QueuePanel />
          </FlexColumn>
        </FlexColumn>
      );
    case "generations":
      return (
        <PanelErrorBoundary panelName={t("generations.title")}>
          <GenerationsPanel />
        </PanelErrorBoundary>
      );
    case "workers":
      return <WorkersPanel />;
    case "versions":
      return currentWorkflowId ? (
        <VersionHistoryPanel
          workflowId={currentWorkflowId}
          onRestore={handleRestoreVersion}
          onClose={closeView}
        />
      ) : (
        <EmptyState
          title={t("i18n-next31.panels.selectWorkflowVersions")}
          description={t("i18n-next31.panels.selectWorkflowVersionsDescription")}
        />
      );
    case "trace":
      return <PanelErrorBoundary panelName={t("i18n-next31.panels.runTrace")}><TracePanel workflowId={currentWorkflowId} /></PanelErrorBoundary>;
    default:
      return null;
  }
});

const PanelBottom: React.FC = () => {
  const { t } = useTranslation();
  const theme = useTheme();
  const cssStyles = useMemo(() => styles(theme), [theme]);
  const path = useLocation().pathname;
  const {
    ref: panelRef,
    size: panelSize,
    isVisible,
    isDragging,
    handleResizeStart,
    handleResize,
    handleResizeEnd,
    handlePanelToggle
  } = useResizeBottomPanel();

  const activeView = useBottomPanelStore((state) => state.panel.activeView);

  const wsStatus = useWsStatus();
  const isConnected = wsStatus === "connected";

  const currentWorkflowId = useWorkflowManager(
    (state) => state.currentWorkflowId
  );
  const { nodes: nodeCount, edges: edgeCount } = useGraphCounts(
    currentWorkflowId
  );

  const { data: allJobs } = useRunningJobs();
  const queuedCount = useMemo(
    () => allJobs?.filter((j) => j.status === "queued").length ?? 0,
    [allJobs]
  );

  // The tab counts what is still generating, so work started anywhere shows
  // in the status bar without opening a panel over the page.
  const generatingCount = useGenerationActivityStore((state) => {
    let count = 0;
    for (const generation of Object.values(state.generations)) {
      if (generation.status === "generating") {
        count += 1;
      }
    }
    return count;
  });

  const systemStats = useSystemStatsStore((state) => state.stats);

  // Clicking the open view's tab again collapses the panel.
  const handleTabToggle = useCallback(
    (view: string) => {
      if (isPanelView(view)) {
        handlePanelToggle(view);
      }
    },
    [handlePanelToggle]
  );

  const workflowActive = useWorkspaceTabsStore((state) => {
    const tab = state.tabs.find((item) => item.id === state.activeTabId);
    return tab?.type === "workflow";
  });
  const openView = isVisible ? activeView : null;
  const firstResult = useOnboardingStore((state) => state.firstResult);
  const onboardingDone = useOnboardingStore((state) => state.dismissed);
  const hasJobs = (allJobs?.length ?? 0) > 0;
  const hasRun = firstResult || onboardingDone || hasJobs;
  const hasMade = hasRun || generatingCount > 0;

  const visibleTabs = useMemo<TabItem[]>(
    () =>
      statusBarViews({
        workflowActive,
        openView,
        cloud: isCloudProfile(),
        hasRun,
        hasMade
      }).map((view) => {
        const spec = VIEW_SPECS[view];
        return {
          value: view,
          label: t(`i18n-next31.panels.view.${view}`),
          icon: spec.icon,
          count:
            view === "queue" && queuedCount > 0
              ? queuedCount
              : view === "generations" && generatingCount > 0
                ? generatingCount
                : undefined
        };
      }),
    [workflowActive, openView, queuedCount, generatingCount, hasRun, hasMade, t]
  );

  useCombo(["Control", "Shift", "T"], () => handlePanelToggle("trace"), false);
  const timelineEditing = useWorkspaceTabsStore((state) => {
    const tab = state.tabs.find((item) => item.id === state.activeTabId);
    return tab?.type === "timeline" && tab.mode === "edit";
  });
  useCombo(["l"], () => handlePanelToggle("logs"), false, !timelineEditing);

  // Shown in the legacy editor (/editor) and the unified workspace (/workspace).
  if (!path.startsWith("/editor") && !path.startsWith("/workspace")) {
    return null;
  }

  const openHeight =
    typeof window !== "undefined"
      ? bottomPanelHeight(isVisible, panelSize, window.innerHeight)
      : isVisible
        ? panelSize
        : HEADER_HEIGHT;

  return (
    <div
      css={cssStyles}
      className="panel-container"
      style={{
        height: `${openHeight}px`
      }}
    >
      <Drawer
        className="panel-bottom-drawer"
        PaperProps={{
          ref: panelRef,
          className: `panel panel-bottom ${isDragging ? "dragging" : ""}`,
          sx: { ...reducedMotion({ transition: MOTION.none }), transition: `height ${MOTION.normal}` },
          style: {
            height: `${openHeight}px`,
            // The workspace shell publishes the left rail's width. Legacy
            // layouts set no var and keep the panel full-width.
            left: "var(--workspace-content-left, 0px)",
            right: 0,
            width: "auto",
            borderTop: `1px solid ${theme.vars.palette.divider}`,
            backgroundColor: theme.vars.palette.background.default,
            boxShadow: isVisible
              ? SHADOW(theme).panelLeft
              : "none",
            overflow: "hidden"
          }
        }}
        variant="persistent"
        anchor="bottom"
        open={true}
      >
        {isVisible && (
          <ResizeHandle
            orientation="horizontal"
            edge="start"
            invert
            grip
            value={panelSize}
            min={BOTTOM_PANEL_MIN_DRAG_SIZE}
            max={BOTTOM_PANEL_MAX_SIZE}
            ariaLabel={t("i18n-next31.panels.resize")}
            onResize={handleResize}
            onResizeStart={handleResizeStart}
            onResizeEnd={handleResizeEnd}
            sx={{ top: getSpacingPx(-SPACING.xs), zIndex: Z_INDEX.overlay }}
          />
        )}
        <div className="panel-content">
          <div className="panel-tabbar">
            <div
              className="status-cluster"
              role="status"
              aria-label={t("i18n-next31.panels.workerStatus", { status: t(`i18n-next31.panels.connection.${wsStatus}`) })}
            >
              <StatusDot
                size="medium"
                sx={{
                  bgcolor: isConnected ? "success.main" : "text.disabled",
                  boxShadow: (theme) =>
                    isConnected ? SHADOW(theme).sm : "none"
                }}
              />
              <span>{t(`i18n-next31.panels.connection.${wsStatus}`)}</span>
              {workerLabel && (
                <>
                  <span className="sep" aria-hidden>·</span>
                  <span>{workerLabel}</span>
                </>
              )}
              <WorkerStatusIndicator />
            </div>
            <TabGroup
              className="tab-rail"
              size="small"
              aria-label={t("i18n-next31.panels.views")}
              tabs={visibleTabs}
              value={isVisible ? activeView : false}
              onChange={handleTabToggle}
              onReselect={handleTabToggle}
            />
            <div className="meta-cluster" aria-label={t("i18n-next31.panels.workflowStats")}>
              {/* The manager keeps the last workflow current after its tab
                  loses focus, so the counts follow the active tab instead. */}
              {workflowActive && currentWorkflowId && (
                <span className="meta-pair">
                  <span className="meta-value">{nodeCount}</span>
                  <span className="meta-key">{t("i18n-next31.panels.nodes", { count: nodeCount })}</span>
                  <span className="sep" aria-hidden>·</span>
                  <span className="meta-value">{edgeCount}</span>
                  <span className="meta-key">{t("i18n-next31.panels.edges", { count: edgeCount })}</span>
                </span>
              )}
              {systemStats && (
                <>
                  <span className="meta-pair">
                    <span className="meta-key">{t("i18n-next31.panels.cpu")}</span>
                    <span className="meta-value">
                      {Math.round(systemStats.cpu_percent)}%
                    </span>
                  </span>
                  <span className="meta-pair">
                    <span className="meta-key">{t("i18n-next31.panels.memory")}</span>
                    <span className="meta-value">
                      {systemStats.memory_used_gb !== undefined
                        ? `${systemStats.memory_used_gb.toFixed(1)}G`
                        : `${Math.round(systemStats.memory_percent)}%`}
                    </span>
                  </span>
                </>
              )}
            </div>
          </div>
          <div className="panel-body">
            {isVisible && (
              <ContextMenuProvider>
                <ContextMenus />
                <PanelBodyContent activeView={activeView} />
              </ContextMenuProvider>
            )}
          </div>
        </div>
      </Drawer>
    </div>
  );
};

PanelBottom.displayName = "PanelBottom";

export default memo(PanelBottom, isEqual);
