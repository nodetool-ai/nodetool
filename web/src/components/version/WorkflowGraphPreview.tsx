/**
 * Workflow Graph Preview Component
 *
 * Renders a workflow graph with the real ReactFlow node components,
 * read-only and zoomed out to fit. Used in the version history panel
 * to show exactly what a workflow version looks like.
 */

import React, { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { DATA_TYPES } from "../../config/data_types";
// Editor node styles — same set NodeEditor.tsx imports, so the preview
// renders identically even if the editor itself was never mounted.
import "../../styles/base.css";
import "../../styles/nodes.css";
import "../../styles/properties.css";
import "../../styles/special_nodes.css";
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  BackgroundVariant,
  Node,
  Edge,
  useReactFlow,
  useNodesInitialized
} from "@xyflow/react";
import { Box, FlexRow } from "../ui_primitives";
import useMetadataStore from "../../stores/MetadataStore";
import { NodeData } from "../../stores/NodeData";
import { createReadOnlyNodeStore } from "../../stores/readOnlyNodeStore";
import { graphNodeToReactFlowNode } from "../../stores/graphNodeToReactFlowNode";
import { graphEdgeToReactFlowEdge } from "../../stores/graphEdgeToReactFlowEdge";
import { NodeContext } from "../../contexts/NodeContext";
import { ContextMenuProvider } from "../../providers/ContextMenuProvider";
import type { Graph, Workflow } from "../../stores/ApiTypes";
import GroupNode from "../node/GroupNode";
import CommentNode from "../node/CommentNode";
import PlaceholderNode from "../node_types/PlaceholderNode";
import CustomEdge from "../node_editor/CustomEdge";
import ControlEdge from "../node_editor/ControlEdge";
import { GROUP_NODE_TYPE, COMMENT_NODE_TYPE } from "../../constants/nodeTypes";
import { usePlaceholderNodeTypes } from "../node_types/usePlaceholderNodeTypes";
import { useIsDarkMode } from "../../hooks/useIsDarkMode";
import "./WorkflowGraphPreview.css";

interface WorkflowGraphPreviewProps {
  graph: Graph | null | undefined;
  workflowId: string;
  width?: number | string;
  height?: number | string;
}

const DATA_TYPE_STYLE_ID = "nt-node-editor-data-type-styles";

const ensureDataTypeStyles = (): void => {
  if (typeof document === "undefined" || document.getElementById(DATA_TYPE_STYLE_ID)) {
    return;
  }
  let rules =
    ".react-flow__edge.selected .react-flow__edge-path, .react-flow__edge:focus .react-flow__edge-path, .react-flow__edge:focus-visible .react-flow__edge-path { stroke: #fff; }";
  for (const key in DATA_TYPES) {
    const { color, textColor, slug } = DATA_TYPES[key];
    rules += `
      .node-menu ul li.${slug} { border-left: 4px solid ${color}; }
      .react-flow g.custom-connection-line path.${slug} { stroke-width: 2; stroke: ${color}; }
      .react-flow g.custom-connection-line rect.${slug} { stroke-width: 2; fill: ${color}; }
      .react-flow .react-flow__edge.${slug} .react-flow__edge-path { stroke-width: 2; }
      .react-flow .react-flow__edge.${slug} .react-flow__edge-textwrapper .react-flow__edge-textbg { fill: ${color}; }
      .react-flow__edge.${slug} .react-flow__edge-textwrapper .react-flow__edge-text { stroke-width: 2; fill: ${textColor}; }
      .react-flow__handle-left.${slug}, .react-flow__handle-right.${slug} { background-color: ${color}; }
    `;
  }
  const style = document.createElement("style");
  style.id = DATA_TYPE_STYLE_ID;
  style.textContent = rules;
  document.head.appendChild(style);
};

const edgeTypes = { default: CustomEdge, control: ControlEdge };

const FIT_VIEW_OPTIONS = { padding: 0.1 };

const GraphPreviewInner: React.FC<{
  nodes: Node<NodeData>[];
  edges: Edge[];
}> = ({ nodes, edges }) => {
  const { fitView } = useReactFlow();
  const nodesInitialized = useNodesInitialized();
  const isDarkMode = useIsDarkMode();

  const baseNodeTypes = useMetadataStore((state) => state.nodeTypes);
  const placeholderNodeTypes = usePlaceholderNodeTypes();
  const nodeTypes = useMemo(
    () => ({
      ...baseNodeTypes,
      ...placeholderNodeTypes,
      [GROUP_NODE_TYPE]: GroupNode,
      [COMMENT_NODE_TYPE]: CommentNode,
      default: PlaceholderNode
    }),
    [baseNodeTypes, placeholderNodeTypes]
  );

  // Refit whenever a different version's nodes are shown
  useEffect(() => {
    if (nodesInitialized && nodes.length > 0) {
      const timer = setTimeout(() => {
        fitView(FIT_VIEW_OPTIONS);
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [nodesInitialized, nodes, fitView]);

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      fitView
      fitViewOptions={FIT_VIEW_OPTIONS}
      nodesDraggable={false}
      nodesConnectable={false}
      nodesFocusable={false}
      edgesFocusable={false}
      elementsSelectable={false}
      zoomOnDoubleClick={false}
      proOptions={{ hideAttribution: true }}
      minZoom={0.02}
      maxZoom={1.5}
      deleteKeyCode={null}
      // Without it ReactFlow applies its light defaults to nodes and the
      // canvas, so a dark-mode preview drew white nodes on a black canvas.
      colorMode={isDarkMode ? "dark" : "light"}
    >
      <Background
        gap={25}
        offset={1}
        size={3}
        color="var(--palette-c_editor_grid_color, var(--nt-color-divider))"
        lineWidth={1}
        style={{ backgroundColor: "var(--palette-c_editor_bg_color, var(--nt-color-bg))" }}
        variant={BackgroundVariant.Cross}
      />
    </ReactFlow>
  );
};

export const WorkflowGraphPreview: React.FC<WorkflowGraphPreviewProps> = ({
  graph,
  workflowId,
  width = "100%",
  height = 320
}) => {
  const { t } = useTranslation("translation", { keyPrefix: "batch2_9" });
  useEffect(() => {
    ensureDataTypeStyles();
  }, []);
  const data = useMemo(() => {
    const graphNodes = graph?.nodes || [];
    const graphEdges = graph?.edges || [];
    // graphNodeToReactFlowNode only reads workflow.id
    const workflow = { id: workflowId } as Workflow;
    const nodes = graphNodes.map((n) =>
      graphNodeToReactFlowNode(workflow, n)
    );
    const edges = graphEdges.map(graphEdgeToReactFlowEdge);
    const store = createReadOnlyNodeStore(nodes, edges, workflow);
    return { nodes, edges, store };
  }, [graph, workflowId]);

  if (data.nodes.length === 0) {
    return (
      <FlexRow
        align="center"
        justify="center"
        style={{ width, height }}
        className="nt-web-workflow-graph-preview-02eba1-sx-1"
      >
          {t("versionHistory.emptyWorkflow")}
      </FlexRow>
    );
  }

  return (
    <Box
      style={{ width, height }}
      className="nt-web-workflow-graph-preview-02eba1-sx-2"
    >
      {/* Same class + data-type CSS as NodeEditor's wrapper, so
          node/handle/edge colors resolve identically in the preview. The
          .node-editor rules force 100% sizing, hence the sized Box above. */}
      <div className="node-editor">
        <NodeContext.Provider value={data.store}>
          <ReactFlowProvider>
            <ContextMenuProvider active={false}>
              <GraphPreviewInner nodes={data.nodes} edges={data.edges} />
            </ContextMenuProvider>
          </ReactFlowProvider>
        </NodeContext.Provider>
      </div>
    </Box>
  );
};

export default React.memo(WorkflowGraphPreview);
