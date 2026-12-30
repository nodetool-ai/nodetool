import { useMediaQuery } from "../../hooks/useMediaQuery";
import Inspector from "../Inspector";
import { useResizeRightPanel } from "../../hooks/handlers/useResizeRightPanel";
import { useRightPanelStore } from "../../stores/RightPanelStore";
import { memo, useCallback } from "react";
import isEqual from "../../utils/isEqual";
import { NodeContext } from "../../contexts/NodeContext";
import { useWorkflowManager } from "../../contexts/WorkflowManagerContext";
import { useShallow } from "zustand/react/shallow";
import { useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useBottomPanelStore } from "../../stores/BottomPanelStore";
import {
  BOTTOM_PANEL_STRIP_HEIGHT,
  useBottomStripVisible
} from "../../hooks/handlers/useResizeBottomPanel";
import { ContextMenuProvider } from "../../providers/ContextMenuProvider";
import { ReactFlowProvider } from "@xyflow/react";
import FrontendToolRuntimeSync from "./FrontendToolRuntimeSync";
import { WorkflowCostEstimatePanel } from "../costs/WorkflowCostEstimatePanel";
import { useSubgraphTabsStore } from "../../stores/SubgraphTabsStore";

import { HEADER_HEIGHT } from "../../config/constants";
import ContextMenus from "../context_menus/ContextMenus";
import {
  MobileBottomSheet,
  FlexColumn,
  ResizeHandle
} from "../ui_primitives";
import "./PanelRight.css";

const PanelRight: React.FC = () => {
  const { t } = useTranslation();
  const isMobile = useMediaQuery((t) => t.breakpoints.down("sm"));
  const {
    ref: panelRef,
    size: panelSize,
    isVisible,
    isDragging
  } = useResizeRightPanel("right");

  const closeInspector = useRightPanelStore((state) => state.closeInspector);
  const setPanelSize = useRightPanelStore((state) => state.setSize);
  const setPanelDragging = useRightPanelStore((state) => state.setIsDragging);
  const setPanelHasDragged = useRightPanelStore((state) => state.setHasDragged);
  const handlePanelResize = useCallback(
    (delta: number) => {
      setPanelSize(panelSize + delta);
      setPanelHasDragged(true);
    },
    [panelSize, setPanelHasDragged, setPanelSize]
  );

  const { pathname } = useLocation();
  const { bottomPanelSize, bottomPanelVisible } = useBottomPanelStore(
    useShallow((state) => ({
      bottomPanelSize: state.panel.panelSize,
      bottomPanelVisible: state.panel.isVisible
    }))
  );
  const bottomStripVisible = useBottomStripVisible();
  // Mirror PanelBottom: it mounts under /editor and /workspace, collapsing to
  // 0px when empty or the header strip when status content is present.
  // Subtract whatever it actually occupies so the inspector's bottom isn't covered.
  const editorChrome =
    pathname.startsWith("/editor") || pathname.startsWith("/workspace");
  const bottomOffset = !editorChrome
    ? 0
    : bottomPanelVisible
      ? bottomPanelSize
      : bottomStripVisible
        ? BOTTOM_PANEL_STRIP_HEIGHT
        : 0;

  const currentWorkflowId = useWorkflowManager(
    (state) => state.currentWorkflowId
  );
  // Tab keys are `${workflowId}:${nodeId}`, nested ones `${parentKey}:${nodeId}`
  // — so the prefix says whether the open subgraph belongs to the workflow on
  // screen. Without it, switching workflow tabs leaves the inspector pointed at
  // the other workflow's subgraph.
  const activeSubgraphTab = useSubgraphTabsStore((state) =>
    state.activeKey && state.activeKey.startsWith(`${currentWorkflowId}:`)
      ? state.tabs.find((t) => t.key === state.activeKey)
      : undefined
  );
  const workflowNodeStore = useWorkflowManager((state) =>
    state.currentWorkflowId
      ? state.nodeStores[state.currentWorkflowId]
      : undefined
  );
  const activeNodeStore = activeSubgraphTab?.store ?? workflowNodeStore;

  const handleMobileSheetClose = useCallback(
    () => closeInspector(),
    [closeInspector]
  );

  const inspectorBody = activeNodeStore ? (
    <ContextMenuProvider>
      <ReactFlowProvider>
        <NodeContext.Provider value={activeNodeStore}>
          <ContextMenus />
          <Inspector />
        </NodeContext.Provider>
      </ReactFlowProvider>
    </ContextMenuProvider>
  ) : null;

  if (isMobile) {
    return (
      <>
        <FrontendToolRuntimeSync />
        <MobileBottomSheet
          open={isVisible}
          onClose={handleMobileSheetClose}
          title={t("i18n-next58.panels.inspector")}
          ariaLabel={t("i18n-next58.panels.inspectorPanel")}
        >
          <FlexColumn
            className="nt-web-panel-right-5e7b21-sx-1"
          >
            {inspectorBody}
          </FlexColumn>
        </MobileBottomSheet>
      </>
    );
  }

  return (
    <>
      <FrontendToolRuntimeSync />
      <div
        className={`panel-right-container${isVisible ? " is-visible" : ""}`}
        style={{
          top: `var(--workspace-header-height, ${HEADER_HEIGHT}px)`,
          height: `calc(100vh - var(--workspace-header-height, ${HEADER_HEIGHT}px) - ${bottomOffset}px)`
        }}
        aria-hidden={!isVisible}
        inert={!isVisible}
      >
        <div
          ref={panelRef}
          className={`drawer-content ${isDragging ? "dragging" : ""}`}
          style={{ width: `${panelSize}px` }}
        >
          <ResizeHandle
            orientation="vertical"
            edge="start"
            value={panelSize}
            min={130}
            max={600}
            invert
            ariaLabel={t("i18n-next58.panels.resizeInspectorPanel")}
            onResize={handlePanelResize}
            onResizeStart={() => setPanelDragging(true)}
            onResizeEnd={() => {
              setPanelDragging(false);
              setPanelHasDragged(false);
            }}
          />
          <div className="panel-inner-content">
            <div className="inspector-region">{inspectorBody}</div>
            {currentWorkflowId && (
              <div className="cost-region">
                <WorkflowCostEstimatePanel workflowId={currentWorkflowId} compact />
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
};

PanelRight.displayName = "PanelRight";

export default memo(PanelRight, isEqual);
