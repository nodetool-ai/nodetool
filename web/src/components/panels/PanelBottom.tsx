/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";

import {
  Box,
  EditorButton,
  EmptyState,
  ButtonSpinner,
  TYPOGRAPHY,
  CONTROL,
  SHADOW,
  Z_INDEX,
  reducedMotion,
  MOTION,
  SPACING,
  getSpacingPx,
  StatusDot,
  ResizeHandle
} from "../ui_primitives";
import {
  useResizeBottomPanel,
  bottomPanelHeight,
  setBottomStripVisible,
  BOTTOM_PANEL_MIN_DRAG_SIZE,
  BOTTOM_PANEL_MAX_SIZE
} from "../../hooks/handlers/useResizeBottomPanel";
import {
  BottomPanelView,
  useBottomPanelStore
} from "../../stores/BottomPanelStore";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import isEqual from "../../utils/isEqual";
import ActivityPanel from "./activity/ActivityPanel";
import {
  useActivityStatus,
  type ActivityStatus
} from "./activity/useActivityStatus";
import WorkerStatusIndicator from "../workers/WorkerStatusIndicator";
import { useActiveWorker } from "../../hooks/useWorkers";
import {
  VersionHistoryPanel,
  type RestoredWorkflowTokens
} from "../version/VersionHistoryPanel";
import { useCombo } from "../../stores/KeyPressedStore";
import { useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";
import {
  useWorkflowManager,
  useWorkflowManagerStore
} from "../../contexts/WorkflowManagerContext";
import { ContextMenuProvider } from "../../providers/ContextMenuProvider";
import ContextMenus from "../context_menus/ContextMenus";
import { WorkflowVersion } from "../../stores/ApiTypes";
import useTraceStore from "../../stores/TraceStore";
import { globalWebSocketManager } from "../../lib/websocket/GlobalWebSocketManager";
import { BASE_URL } from "../../stores/BASE_URL";
import type { NodeStoreState } from "../../stores/NodeStore";
import PanelErrorBoundary from "../common/PanelErrorBoundary";

// icons
import { CheckIcon, ErrorOutlineIcon, PlaylistPlayIcon } from "@nodetool-ai/ui/icons";
import "./PanelBottom.css";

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

/**
 * Whether the bar names the connection. "Connected" was on every screen and
 * only meant something when false; 6 people in UX study 18 read it as their
 * own ComfyUI (study-18-I2). The bar now speaks up only after a working
 * connection dropped, or once the app is offline.
 */
export const connectionNotice = (
  status: WsStatus,
  wasConnected: boolean
): "reconnecting" | "offline" | null => {
  if (status === "offline") {
    return "offline";
  }
  if (status === "connecting" && wasConnected) {
    return "reconnecting";
  }
  return null;
};

/** The Activity control's label for its state. */
export const activityLabelKey = (status: ActivityStatus): string => {
  switch (status.state) {
    case "running":
      return "i18n-next31.panels.activity.running";
    case "failed":
      return "i18n-next31.panels.activity.failed";
    case "done":
      return "i18n-next31.panels.activity.done";
    default:
      return "i18n-next31.panels.activity.title";
  }
};

/**
 * Width of the status bar below which the node-count readout is hidden, so it
 * never crowds the Activity control on a narrow bar.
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

      "& .activity-button": {
        alignSelf: "center",
        marginLeft: getSpacingPx(SPACING.md),
        whiteSpace: "nowrap",
        color: theme.vars.palette.text.secondary,
        "&.is-open": { color: theme.vars.palette.text.primary },
        "&.is-failed": { color: theme.vars.palette.error.main }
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
    case "activity":
      return (
        <PanelErrorBoundary panelName={t("i18n-next31.panels.activity.title")}>
          <ActivityPanel workflowId={currentWorkflowId} />
        </PanelErrorBoundary>
      );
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
  const wasConnected = useRef(false);
  if (wsStatus === "connected") {
    wasConnected.current = true;
  }
  const notice = connectionNotice(wsStatus, wasConnected.current);

  const currentWorkflowId = useWorkflowManager(
    (state) => state.currentWorkflowId
  );
  const { nodes: nodeCount, edges: edgeCount } = useGraphCounts(
    currentWorkflowId
  );

  const workflowActive = useWorkspaceTabsStore((state) => {
    const tab = state.tabs.find((item) => item.id === state.activeTabId);
    return tab?.type === "workflow";
  });
  const activityOpen = isVisible && activeView === "activity";
  const activity = useActivityStatus(activityOpen);
  const activeWorker = useActiveWorker();

  const openActivity = useCallback(
    (view?: "logs" | "trace") => {
      if (view) {
        useTraceStore.getState().setView(view);
      }
      handlePanelToggle("activity");
    },
    [handlePanelToggle]
  );

  useCombo(["Control", "Shift", "T"], () => openActivity("trace"), false);
  const timelineEditing = useWorkspaceTabsStore((state) => {
    const tab = state.tabs.find((item) => item.id === state.activeTabId);
    return tab?.type === "timeline" && tab.mode === "edit";
  });
  useCombo(["l"], () => openActivity("logs"), false, !timelineEditing);

  const onChromeRoute =
    path.startsWith("/editor") || path.startsWith("/workspace");
  const hasStripContent = Boolean(
    notice ||
      workerLabel ||
      activeWorker ||
      activity.visible ||
      (workflowActive && currentWorkflowId)
  );

  useEffect(() => {
    setBottomStripVisible(onChromeRoute && hasStripContent);
    return () => setBottomStripVisible(false);
  }, [onChromeRoute, hasStripContent]);

  // Shown in the legacy editor (/editor) and the unified workspace (/workspace).
  // Collapse completely when closed and no status/activity/workflow readout is shown.
  if (!onChromeRoute || (!isVisible && !hasStripContent)) {
    return null;
  }

  const openHeight =
    typeof window !== "undefined"
      ? bottomPanelHeight(
          isVisible,
          panelSize,
          window.innerHeight,
          hasStripContent
        )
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
      <Box className="panel-bottom-drawer" sx={{ flex: "0 0 auto" }}>
        <Box
          ref={panelRef}
          className={`panel panel-bottom ${isDragging ? "dragging" : ""}`}
          sx={{
            position: "fixed",
            bottom: 0,
            zIndex: Z_INDEX.sticky,
            display: "flex",
            flexDirection: "column",
            outline: 0,
            ...reducedMotion({ transition: MOTION.none }),
            transition: `height ${MOTION.normal}`
          }}
          style={{
            height: `${openHeight}px`,
            // The workspace shell publishes the rail and drawer width. The
            // canvas lets the drawer float over it, but the bar starts beside
            // the drawer everywhere so the drawer never covers its controls.
            // Legacy layouts set no var and keep the panel full-width.
            left: "var(--workspace-drawer-gutter, var(--workspace-content-left, 0px))",
            right: 0,
            width: "auto",
            borderTop: `1px solid ${theme.vars.palette.divider}`,
            backgroundColor: theme.vars.palette.background.default,
            boxShadow: isVisible
              ? SHADOW(theme).panelLeft
              : "none",
            overflow: "hidden"
          }}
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
            sx={{ top: getSpacingPx(-SPACING.xs) }} className="nt-web-panel-bottom-3246ac-sx-1"
          />
        )}
        <div className="panel-content">
          <div className="panel-tabbar">
            {(notice || workerLabel) && (
              <div
                className="status-cluster"
                role="status"
                aria-label={t("i18n-next31.panels.workerStatus", { status: t(`i18n-next31.panels.connection.${wsStatus}`) })}
              >
                {notice && (
                  <>
                    <StatusDot
                      size="medium"
                      sx={{ bgcolor: notice === "offline" ? "error.main" : "warning.main" }}
                    />
                    <span>{t(`i18n-next31.panels.connection.${notice}`)}</span>
                  </>
                )}
                {notice && workerLabel && (
                  <span className="sep" aria-hidden>·</span>
                )}
                {workerLabel && <span>{workerLabel}</span>}
              </div>
            )}
            <WorkerStatusIndicator />
            {activity.visible && (
              <EditorButton
                density="compact"
                variant="text"
                className={`activity-button${activityOpen ? " is-open" : ""}${activity.state === "failed" ? " is-failed" : ""}`}
                aria-pressed={activityOpen}
                tooltip={t("i18n-next31.panels.activity.tooltip")}
                startIcon={
                  activity.state === "running" ? (
                    <ButtonSpinner size="small" />
                  ) : activity.state === "failed" ? (
                    <ErrorOutlineIcon fontSize="small" />
                  ) : activity.state === "done" ? (
                    <CheckIcon fontSize="small" />
                  ) : (
                    <PlaylistPlayIcon fontSize="small" />
                  )
                }
                onClick={() => openActivity()}
              >
                {t(activityLabelKey(activity), {
                  count: activity.state === "failed" ? activity.failed : activity.running
                })}
              </EditorButton>
            )}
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
        </Box>
      </Box>
    </div>
  );
};

PanelBottom.displayName = "PanelBottom";

export default memo(PanelBottom, isEqual);
