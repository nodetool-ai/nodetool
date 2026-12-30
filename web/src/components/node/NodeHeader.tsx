import { useContextMenuActions } from "../../stores/ContextMenuStore";
import useLogsStore, { nodeLogKey } from "../../stores/LogStore";
import { shallow } from "zustand/shallow";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import isEqual from "../../utils/isEqual";
import { NodeData } from "../../stores/NodeData";
import { useNodes } from "../../contexts/NodeContext";
import { IconForType } from "../../config/IconForType";
import { ListAltIcon, OpenInNewIcon as OpenInNew } from "@nodetool-ai/ui/icons";
import { NodeLogsDialog } from "./NodeLogs";
import { Chip, FlexRow, Tooltip, ToolbarIconButton } from "../ui_primitives";
import "./NodeHeader.css";

interface NodeHeaderProps {
  id: string;
  metadataTitle: string;
  title?: string;
  hasParent?: boolean;
  showMenu?: boolean;
  data: NodeData;
  backgroundColor?: string;
  selected?: boolean;
  iconType?: string;
  iconBaseColor?: string;
  showIcon?: boolean;
  workflowId?: string;
  hideLogs?: boolean;
  externalLink?: string;
  externalLinkTitle?: string;
  isTitleEditable?: boolean;
  showCodeBadge?: boolean;
  codeBadgeTooltip?: string;
}

const ICON_BACKGROUND_STYLE = { background: "transparent" };

/** Height of the header row. Handle columns align their first dot to it. */
export const NODE_HEADER_MIN_HEIGHT = 24;

const NodeHeaderImpl: React.FC<NodeHeaderProps> = ({
  id,
  metadataTitle,
  title,
  hasParent,
  backgroundColor,
  iconType,
  showIcon = true,
  data,
  workflowId,
  hideLogs = false,
  externalLink,
  externalLinkTitle,
  isTitleEditable = false,
  showCodeBadge = false,
  codeBadgeTooltip
}: NodeHeaderProps) => {
  const { t } = useTranslation();
  const { openContextMenu } = useContextMenuActions();
  // Combine multiple useNodes subscriptions into a single selector with shallow equality
  // to reduce unnecessary re-renders when other parts of the node state change
  const { updateNode, updateNodeData, workflowId: nodeWorkflowId } =
    useNodes(
      (state) => ({
        updateNode: state.updateNode,
        updateNodeData: state.updateNodeData,
        workflowId: state.workflow?.id
      }),
      shallow
    );
  const targetWorkflowId = workflowId || nodeWorkflowId || "";
  // O(1) lookup via pre-keyed map, and a primitive (number) selector — avoids
  // re-rendering the header on every appended log line (which previously
  // subscribed to the log array itself, a new reference on every append).
  const logCount = useLogsStore(
    (state) => state.logsByNode[nodeLogKey(targetWorkflowId, id)]?.length ?? 0
  );
  const [logsDialogOpen, setLogsDialogOpen] = useState(false);
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [draftTitle, setDraftTitle] = useState(title ?? metadataTitle);

  useEffect(() => {
    if (!isEditingTitle) {
      setDraftTitle(title ?? metadataTitle);
    }
  }, [isEditingTitle, metadataTitle, title]);

  const handleHeaderContextMenu = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      openContextMenu(
        "node-context-menu",
        id,
        event.clientX,
        event.clientY,
        "node-header"
      );
    },
    [id, openContextMenu]
  );

  const handleHeaderClick = useCallback(() => {
    updateNode(id, { selected: true });
  }, [id, updateNode]);

  const handleOpenLogsDialog = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    setLogsDialogOpen(true);
  }, []);

  const handleCloseLogsDialog = useCallback(() => {
    setLogsDialogOpen(false);
  }, []);

  const commitTitleEdit = useCallback(() => {
    const trimmedTitle = draftTitle.trim();
    // A draft equal to the default stores nothing, so the title keeps
    // following the node's metadata.
    const nextTitle =
      trimmedTitle && trimmedTitle !== metadataTitle ? trimmedTitle : undefined;
    if (nextTitle !== (data.title?.trim() || undefined)) {
      updateNodeData(id, { title: nextTitle });
    }
    setIsEditingTitle(false);
  }, [data.title, draftTitle, id, metadataTitle, updateNodeData]);

  const handleTitleDoubleClick = useCallback(
    (event: React.MouseEvent<HTMLSpanElement>) => {
      if (isTitleEditable) {
        event.stopPropagation();
        setIsEditingTitle(true);
      }
    },
    [isTitleEditable]
  );

  const handleTitleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Enter") {
        event.preventDefault();
        commitTitleEdit();
      } else if (event.key === "Escape") {
        event.preventDefault();
        setDraftTitle(title ?? metadataTitle);
        setIsEditingTitle(false);
      }
    },
    [commitTitleEdit, metadataTitle, title]
  );

  const hasIcon = Boolean(iconType);
  const resolvedTitle = title ?? metadataTitle;

  // Neutral header — category color intentionally dropped to keep chrome quiet.
  const headerStyle: React.CSSProperties | undefined = useMemo(() => {
    if (backgroundColor === "transparent") {
      return { background: "transparent" } as React.CSSProperties;
    }
    return {
      background: "transparent",
      borderBottom: "none"
    } as React.CSSProperties;
  }, [backgroundColor]);

  const titlePaddingStyle = useMemo(() => ({
    paddingLeft: hasIcon ? 0 : undefined
  }), [hasIcon]);

  return (
    <FlexRow
      className={`node-drag-handle node-header ${hasParent ? "has-parent" : ""
        }`}
      gap={1}
      justify="space-between"
      align="center"
      onClick={handleHeaderClick}
      onContextMenu={handleHeaderContextMenu}
      style={headerStyle || { backgroundColor }}
    >
      <FlexRow className="header-left" gap={1} align="center">
        {hasIcon && showIcon && (
          <div
            className="node-icon node-drag-handle"
            style={ICON_BACKGROUND_STYLE}
          >
            <IconForType
              iconName={iconType!}
              showTooltip={false}
              iconSize="small"
            />
          </div>
        )}
        <span
          className="node-title"
          style={titlePaddingStyle}
          onDoubleClick={handleTitleDoubleClick}
        >
          {showCodeBadge && (
            <Tooltip
              title={
                codeBadgeTooltip ?? t("i18n-next39.nodeEditor.header.codeNode")
              }
              placement="top"
            >
              <span style={{ display: "inline-flex", flexShrink: 0 }}>
                <Chip compact label="C" />
              </span>
            </Tooltip>
          )}
          {isEditingTitle ? (
            <input
              className="node-title-input nodrag nopan"
              aria-label={t("i18n-next39.nodeEditor.header.nodeTitle")}
              autoFocus
              value={draftTitle}
              onBlur={commitTitleEdit}
              onClick={(event) => event.stopPropagation()}
              onChange={(event) => setDraftTitle(event.target.value)}
              onKeyDown={handleTitleKeyDown}
            />
          ) : (
            <span className="node-title-text">{resolvedTitle}</span>
          )}
        </span>
        {externalLink && (
          <ToolbarIconButton
            title={externalLinkTitle || t("i18n-next39.nodeEditor.header.openLink")}
            size="small"
            onClick={(e) => {
              e.stopPropagation();
              window.open(externalLink, "_blank", "noopener,noreferrer");
            }}
            className="nt-web-node-header-4f6096-sx-1"
          >
            <OpenInNew size="sm" />
          </ToolbarIconButton>
        )}
        {data.bypassed && (
          <Chip
            compact
            color="warning"
            className="bypass-badge"
            label={t("i18n-next39.nodeEditor.header.disabled")}
          />
        )}
        {logCount > 0 && !hideLogs && (
          <ToolbarIconButton
            title={t("i18n-next39.nodeEditor.header.logs", { count: logCount })}
            size="small"
            onClick={handleOpenLogsDialog}
            className="nt-web-node-header-4f6096-sx-2"
          >
            <ListAltIcon size="sm" />
          </ToolbarIconButton>
        )}
      </FlexRow>

      {logsDialogOpen && (
        <NodeLogsDialog
          id={id}
          workflowId={workflowId || nodeWorkflowId || ""}
          open={logsDialogOpen}
          onClose={handleCloseLogsDialog}
        />
      )}
    </FlexRow>
  );
};

export const NodeHeader = memo(NodeHeaderImpl, isEqual);
NodeHeader.displayName = "NodeHeader";
export default NodeHeader;
