import { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { useShallow } from "zustand/react/shallow";
import { ConfirmDialog, Tooltip, Text, ToolbarIconButton } from "../ui_primitives";
import { ClearIcon } from "@nodetool-ai/ui/icons";
import { NOTIFICATION_TIMEOUT_MEDIUM } from "../../config/constants";
import useNodeMenuStore from "../../stores/NodeMenuStore";
import useMetadataStore from "../../stores/MetadataStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import usePendingNodeCreateStore from "../../stores/PendingNodeCreateStore";
import { useNodeTileDrag } from "../../hooks/nodes/useNodeTileDrag";
import { useRecentNodesStore } from "../../stores/RecentNodesStore";
import { QUICK_ACTION_BUTTONS } from "./QuickActionTiles.constants";
import { colorForType } from "../../config/data_types";
import { IconForType } from "../../config/IconForType";
import "./RecentNodesTiles.css";

const QUICK_ACTION_NODE_TYPES = new Set<string>(
  QUICK_ACTION_BUTTONS.map((action) => action.nodeType)
);

const RecentNodesTiles = memo(function RecentNodesTiles() {
  const { t } = useTranslation();

  const { recentNodes, clearRecentNodes } = useRecentNodesStore(
    useShallow((state) => ({
      recentNodes: state.recentNodes,
      clearRecentNodes: state.clearRecentNodes
    }))
  );

  const setHoveredNode = useNodeMenuStore((state) => state.setHoveredNode);

  const getMetadata = useMetadataStore((state) => state.getMetadata);
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );

  // Route click-to-add via PendingNodeCreateStore so this component can be
  // rendered outside the workflow editor's ReactFlowProvider (e.g. from the
  // left-panel Search view). The `<NodeCreateBridge />` inside the active
  // tab's ReactFlowProvider consumes the request.
  const requestCreate = usePendingNodeCreateStore((s) => s.requestCreate);

  // Use data attributes to avoid creating new function references on each render
  // This is more efficient than curried handlers which create new closures
  const { handleDragStart, handleDragEnd } = useNodeTileDrag();

  const handleTileClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      const nodeType = event.currentTarget.dataset.nodeType;
      if (!nodeType) {
        return;
      }

      const metadata = getMetadata(nodeType);
      if (!metadata) {
        console.warn(`Metadata not found for node type: ${nodeType}`);
        addNotification({
          type: "warning",
          content: t("i18n-next50-node-menu.quickActions.metadataMissing", {
            name: nodeType
          }),
          timeout: NOTIFICATION_TIMEOUT_MEDIUM
        });
        return;
      }

      requestCreate(metadata);
    },
    [getMetadata, addNotification, requestCreate]
  );

  const handleTileMouseEnter = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      const nodeType = event.currentTarget.dataset.nodeType;
      if (!nodeType) {
        return;
      }

      const metadata = getMetadata(nodeType);
      if (metadata) {
        setHoveredNode(metadata);
      }
    },
    [getMetadata, setHoveredNode]
  );

  const handleTileKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        const nodeTypeKey = e.currentTarget.dataset.nodeType;
        if (!nodeTypeKey) return;
        const meta = getMetadata(nodeTypeKey);
        if (meta) requestCreate(meta);
      }
    },
    [getMetadata, requestCreate]
  );

  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);

  const handleClearRecent = useCallback(() => {
    clearRecentNodes();
  }, [clearRecentNodes]);

  // Filter out nodes that are already shown in Quick Actions
  const filteredRecentNodes = useMemo(
    () =>
      recentNodes.filter((node) => !QUICK_ACTION_NODE_TYPES.has(node.nodeType)),
    [recentNodes]
  );

  const nodeDisplayNames = useMemo(
    () => {
      const names = new Map<string, string>();
      filteredRecentNodes.forEach((recentNode) => {
        const { nodeType } = recentNode;
        const metadata = getMetadata(nodeType);
        if (metadata) {
          names.set(
            nodeType,
            metadata.title || metadata.node_type.split(".").pop() || nodeType
          );
        } else {
          names.set(
            nodeType,
            nodeType.split(".").pop() || nodeType
          );
        }
      });
      return names;
    },
    [filteredRecentNodes, getMetadata]
  );

  if (filteredRecentNodes.length === 0) {
    return null;
  }

  return (
    <div className="nt-recent-nodes-tiles">
      <div className="tiles-header">
        <Text size="normal" weight={600}>{t("i18n-next50-node-menu.recent.title")}</Text>
        <ToolbarIconButton
          icon={<ClearIcon fontSize="small" />}
          tooltip={t("i18n-next50-node-menu.recent.clear")}
          tooltipPlacement="top"
          size="small"
          className="clear-button"
          onClick={() => setClearConfirmOpen(true)}
          aria-label={t("i18n-next50-node-menu.recent.clear")}
        />
      </div>
      <div className="tiles-container">
        {filteredRecentNodes.map((recentNode) => {
          const { nodeType } = recentNode;
          const metadata = getMetadata(nodeType);
          const displayName = nodeDisplayNames.get(nodeType) || nodeType;
          const outputType = metadata?.outputs?.[0]?.type?.type || "notype";
          const iconColor = colorForType(outputType);

          return (
            <Tooltip
              key={nodeType}
              title={
                <div>
                  <div>{nodeType}</div>
                  <div className="nt-recent-nodes-tooltip-hint">
                    {t("i18n-next50-node-menu.common.placeHint")}
                  </div>
                </div>
              }
              placement="top"
            >
              <div
                className="recent-tile"
                role="button"
                tabIndex={0}
                draggable
                onDragStart={handleDragStart}
                onDragEnd={handleDragEnd}
                onClick={handleTileClick}
                onKeyDown={handleTileKeyDown}
                onMouseEnter={handleTileMouseEnter}
                data-node-type={nodeType}
              >
                <div className="tile-icon" style={{ color: iconColor }}>
                  <IconForType
                    iconName={outputType}
                    showTooltip={false}
                    iconSize="small"
                    svgProps={{ style: { color: iconColor } }}
                  />
                </div>
                <Text className="tile-label">{displayName}</Text>
              </div>
            </Tooltip>
          );
        })}
      </div>
      <ConfirmDialog
        open={clearConfirmOpen}
        onClose={() => setClearConfirmOpen(false)}
        onConfirm={handleClearRecent}
        title={t("i18n-next50-node-menu.recent.clearConfirmTitle")}
        content={t("i18n-next50-node-menu.recent.clearConfirmContent")}
        confirmText={t("i18n-next50-node-menu.recent.clear")}
        destructive
        cancelText={t("i18n-next50-node-menu.common.cancel")}
        notificationMessage={t("i18n-next50-node-menu.recent.clearedNotification")}
        notificationType="success"
      />
    </div>
  );
});

export default memo(RecentNodesTiles);
