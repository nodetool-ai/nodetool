import { memo, useMemo, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { shallow } from "zustand/shallow";
import { Tooltip, Text, EditorButton, PanelHeader, Box } from "../ui_primitives";
import { OpenInNewIcon } from "@nodetool-ai/ui/icons";
import { useReactFlow, useViewport, type Node } from "@xyflow/react";
import useNodeMenuStore from "../../stores/NodeMenuStore";
import useMetadataStore from "../../stores/MetadataStore";
import { useInspectedNodeStore } from "../../stores/InspectedNodeStore";
import { useNodes } from "../../contexts/NodeContext";
import { formatNodeDocumentation } from "../../stores/formatNodeDocumentation";
import { nodeErrorToDisplayString } from "../../stores/ErrorStore";
import { useNodeError } from "../../hooks/nodes/useNodeExecState";
import type { NodeData } from "../../stores/NodeData";
import { absoluteNodePosition } from "../../utils/absoluteNodePosition";
import "./NodeInfoPanel.css";

const PrettyNamespace = memo<{ namespace: string }>(({ namespace }) => {
  const parts = namespace.split(".");
  let prefix = "";
  return (
    <div className="pretty-namespace">
      {parts.map((part) => {
        prefix = prefix ? `${prefix}.${part}` : part;
        const isLast = prefix === namespace;
        return (
          <Text
            key={prefix}
            component="span"
            className={isLast ? "namespace-part-last" : "namespace-part"}
          >
            {part.replace("huggingface", "HF").replace("nodetool", "NT")}
            {!isLast && "."}
          </Text>
        );
      })}
    </div>
  );
});

PrettyNamespace.displayName = "PrettyNamespace";

interface NodeInfo {
  id: string;
  label: string;
  type: string;
  namespace: string;
  description: string | undefined;
  position: { x: number; y: number };
  errorMessage: string;
}

const PANEL_WIDTH = 320;
const PANEL_GAP = 16;
const VIEWPORT_MARGIN = 16;
const MIN_PANEL_HEIGHT = 200;

/**
 * Renders the panel body for the currently inspected node. Mounted only
 * while a node is inspected, so the `useViewport` subscription (needed to
 * reposition the panel while panning/zooming) doesn't re-render anything
 * when the panel is hidden.
 */
/** A node's canvas position, adding the offsets of its ancestor groups. */
const canvasPosition = (
  node: Node<NodeData>,
  findNode: (id: string) => Node<NodeData> | undefined
): { x: number; y: number } => {
  const lookup = new Map<string, Node<NodeData>>();
  let parentId = node.parentId;
  while (parentId && !lookup.has(parentId)) {
    const parent = findNode(parentId);
    if (!parent) {
      break;
    }
    lookup.set(parentId, parent);
    parentId = parent.parentId;
  }
  return absoluteNodePosition(node, lookup);
};

const NodeInfoPanelContent: React.FC<{ inspectedNodeId: string }> = memo(
  ({ inspectedNodeId }) => {
  const { t } = useTranslation();
  const { setCenter, flowToScreenPosition } = useReactFlow();
  const { x: viewportX, y: viewportY, zoom } = useViewport();
  const setInspectedNodeId = useInspectedNodeStore((state) => state.setInspectedNodeId);
  const getMetadata = useMetadataStore((state) => state.getMetadata);

  const inspectedNodeBounds = useNodes((state) => {
    if (!inspectedNodeId) {
      return null;
    }
    const node = state.findNode(inspectedNodeId);
    if (!node) {
      return null;
    }
    const position = canvasPosition(node, state.findNode);
    return {
      x: position.x,
      y: position.y,
      width: node.measured?.width ?? node.width ?? 200,
      height: node.measured?.height ?? node.height ?? 100
    };
  }, shallow);

  const [windowSize, setWindowSize] = useState(() => ({
    width: typeof window === "undefined" ? 1920 : window.innerWidth,
    height: typeof window === "undefined" ? 1080 : window.innerHeight
  }));

  useEffect(() => {
    const handleResize = () => {
      setWindowSize({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  const panelStyle = useMemo<React.CSSProperties | undefined>(() => {
    if (!inspectedNodeBounds) {
      return undefined;
    }
    const { x, y, width } = inspectedNodeBounds;
    const topRight = flowToScreenPosition({ x: x + width, y });
    const topLeft = flowToScreenPosition({ x, y });
    const { width: vw, height: vh } = windowSize;

    let left = topRight.x + PANEL_GAP;
    if (left + PANEL_WIDTH + VIEWPORT_MARGIN > vw) {
      left = topLeft.x - PANEL_GAP - PANEL_WIDTH;
    }
    left = Math.max(
      VIEWPORT_MARGIN,
      Math.min(left, vw - PANEL_WIDTH - VIEWPORT_MARGIN)
    );

    let top = topRight.y;
    top = Math.max(
      VIEWPORT_MARGIN,
      Math.min(top, vh - MIN_PANEL_HEIGHT - VIEWPORT_MARGIN)
    );
    const maxHeight = vh - top - VIEWPORT_MARGIN;

    return {
      left: `${left}px`,
      top: `${top}px`,
      maxHeight: `${maxHeight}px`
    };
  }, [
    inspectedNodeBounds,
    flowToScreenPosition,
    viewportX,
    viewportY,
    zoom,
    windowSize
  ]);

  // Subscribed, so a move, a type change or a deletion reaches the panel.
  const inspectedNode = useNodes((state) => {
    const node = state.findNode(inspectedNodeId);
    if (!node) {
      return null;
    }
    const position = canvasPosition(node, state.findNode);
    return {
      id: node.id,
      type: node.type || "unknown",
      workflowId: node.data.workflow_id,
      x: position.x,
      y: position.y
    };
  }, shallow);
  const nodeError = useNodeError(
    inspectedNode?.workflowId ?? "",
    inspectedNodeId
  );

  useEffect(() => {
    if (!inspectedNode) {
      setInspectedNodeId(null);
    }
  }, [inspectedNode, setInspectedNodeId]);

  const nodeInfo = useMemo((): NodeInfo | null => {
    if (!inspectedNode) {
      return null;
    }
    const metadata = getMetadata(inspectedNode.type);
    return {
      id: inspectedNode.id,
      label: metadata?.title || "",
      type: inspectedNode.type,
      namespace: metadata?.namespace || "",
      description: metadata?.description || undefined,
      position: { x: inspectedNode.x, y: inspectedNode.y },
      errorMessage: nodeErrorToDisplayString(nodeError)
    };
  }, [inspectedNode, getMetadata, nodeError]);

  const parsedDescription = useMemo(() => {
    if (!nodeInfo?.description) {
      return null;
    }
    return formatNodeDocumentation(nodeInfo.description);
  }, [nodeInfo?.description]);

  const handleClose = useCallback(() => {
    setInspectedNodeId(null);
  }, [setInspectedNodeId]);

  const handleNamespaceClick = useCallback(() => {
    if (!nodeInfo) {
      return;
    }
    useNodeMenuStore.getState().openNodeMenu({
      x: 500,
      y: 200,
      dropType: nodeInfo.namespace,
      selectedPath: nodeInfo.namespace.split(".")
    });
  }, [nodeInfo]);

  const handleTagClick = useCallback((event: React.MouseEvent<HTMLElement>) => {
    const tag = event.currentTarget.dataset.tag;
    if (!tag) {
      return;
    }
    useNodeMenuStore.getState().openNodeMenu({
      x: 500,
      y: 200
    });
    useNodeMenuStore.getState().setSearchTerm(tag.trim());
  }, []);

  const handleFocusClick = useCallback(() => {
    if (!nodeInfo) {
      return;
    }
    setCenter(nodeInfo.position.x, nodeInfo.position.y, { zoom: 1.5, duration: 300 });
  }, [nodeInfo, setCenter]);

  if (!nodeInfo) {
    return null;
  }

  return (
    <Box className="node-info-panel" style={panelStyle}>
      <PanelHeader title={nodeInfo.label} onClose={handleClose} />
      <Box className="panel-content">

        <Tooltip
          title={
            <span>
              <Text
                component="span"
                className="nt-web-node-info-panel-9d191c-sx-1"
              >
                {nodeInfo.namespace}
              </Text>
              <Text component="span" className="nt-web-node-info-panel-9d191c-sx-2">
                {t("nodeInfoPanel.clickToShowInNodeMenu")}
              </Text>
            </span>
          }
          placement="bottom-start"
        >
          <EditorButton
            tabIndex={0}
            className="namespace-button"
            onClick={handleNamespaceClick}
          >
            <PrettyNamespace namespace={nodeInfo.namespace} />
          </EditorButton>
        </Tooltip>

        {parsedDescription && (
          <>
            <Text className="node-description">
              {parsedDescription.description}
            </Text>
            {parsedDescription.tags.length > 0 && (
              <div className="node-tags">
                {parsedDescription.tags.map((tag) => (
                  <span
                    key={tag}
                    data-tag={tag}
                    role="button"
                    tabIndex={0}
                    onClick={handleTagClick}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        const t = e.currentTarget.dataset.tag;
                        if (t) {
                          useNodeMenuStore.getState().openNodeMenu({ x: 500, y: 200 });
                          useNodeMenuStore.getState().setSearchTerm(t.trim());
                        }
                      }
                    }}
                  >
                    {tag}
                  </span>
                ))}
              </div>
            )}
            {parsedDescription.useCases.raw && (
              <div className="node-use-cases">
                <h5>{t("nodeInfoPanel.useCases")}</h5>
                <ul>
                  {parsedDescription.useCases.raw.split("\n").map((useCase) => (
                    <li key={useCase}>{useCase}</li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}

        {nodeInfo.errorMessage && (
          <Box className="error-message">
            <Text className="error-text">{nodeInfo.errorMessage}</Text>
          </Box>
        )}

        <EditorButton
          className="action-button"
          size="small"
          startIcon={<OpenInNewIcon />}
          onClick={handleFocusClick}
        >
          {t("nodeInfoPanel.focus")}
        </EditorButton>
      </Box>
    </Box >
  );
  }
);

NodeInfoPanelContent.displayName = "NodeInfoPanelContent";

/**
 * Gate component: subscribes only to `inspectedNodeId` (no viewport hook),
 * so it stays inert while nothing is inspected. Mounts `NodeInfoPanelContent`
 * — which owns the `useViewport` subscription needed to reposition the panel
 * while panning/zooming — only once a node is actually inspected.
 */
const NodeInfoPanel: React.FC = memo(() => {
  const inspectedNodeId = useInspectedNodeStore(
    (state) => state.inspectedNodeId
  );

  if (!inspectedNodeId) {
    return null;
  }

  return <NodeInfoPanelContent inspectedNodeId={inspectedNodeId} />;
});

NodeInfoPanel.displayName = "NodeInfoPanel";

export default NodeInfoPanel;
