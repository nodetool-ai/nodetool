/** @jsxImportSource @emotion/react */
import { useTranslation } from "react-i18next";
/**
 * Standalone workflow graph viewer for screenshots.
 *
 * Routes:
 *   /graph/:workflowId          — fetch from API
 *   /graph/json?data=<base64>   — inline workflow JSON (base64-encoded)
 *
 * Query params:
 *   bg       — background color (default: #1a1a2e)
 *   padding  — fit-view padding percentage (default: 60)
 *   width    — viewport width hint (for puppeteer)
 *   height   — viewport height hint (for puppeteer)
 *
 * Sets data-ready="true" on the container once the graph is laid out,
 * so headless Chrome can `waitForSelector('[data-ready="true"]')`.
 */
import { useEffect, useState, useMemo } from "react";
import { useParams, useSearchParams } from "react-router-dom";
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
import "../../styles/vendor/reactflow.css";
import "../../styles/collapsed.css";

import { fetchWorkflowById } from "../../serverState/useWorkflow";
import { graphNodeToReactFlowNode } from "../../stores/graphNodeToReactFlowNode";
import { graphEdgeToReactFlowEdge } from "../../stores/graphEdgeToReactFlowEdge";
import { autoLayout } from "../../core/graph";
import { NodeData } from "../../stores/NodeData";
import useMetadataStore from "../../stores/MetadataStore";
import PlaceholderNode from "../node_types/PlaceholderNode";
import GroupNode from "../node/GroupNode";
import CommentNode from "../node/CommentNode";
import SketchNode, {
  SKETCH_NODE_TYPE
} from "../node/SketchNode/SketchNode";
import { GROUP_NODE_TYPE, COMMENT_NODE_TYPE } from "../../constants/nodeTypes";
import CustomEdge from "../node_editor/CustomEdge";
import ControlEdge from "../node_editor/ControlEdge";
import type { Workflow } from "../../stores/ApiTypes";
import { usePlaceholderNodeTypes } from "../node_types/usePlaceholderNodeTypes";

const edgeTypes = { default: CustomEdge, control: ControlEdge };

/**
 * What this read-only viewer reads off a workflow: the id every node conversion
 * is stamped with, the name in the header, and the graph it draws. A `?data=`
 * payload supplies these three and nothing else.
 */
type WorkflowView = Pick<Workflow, "id" | "name" | "graph">;

/**
 * Parse a workflow-like JSON object into ReactFlow nodes and edges.
 * Accepts either a full Workflow (with graph.nodes/graph.edges) or
 * the simplified format from team-workflow.json (with top-level nodes/edges).
 */
function parseWorkflowJSON(raw: unknown, fallbackName: string) {
  const obj = raw as Record<string, unknown>;

  // Simplified format: { nodes: [...], edges: [...] }
  if (Array.isArray(obj.nodes) && !obj.graph) {
    const nodes = (obj.nodes as Array<Record<string, unknown>>).map(
      (n, i) => ({
        id: (n.id as string) || `node_${i}`,
        type: (n.type as string) || "default",
        data: n.properties || n.data || {},
        ui_properties: (n.ui_properties as Record<string, unknown>) || {
          x: i * 350,
          y: 0,
          width: 300
        }
      })
    );
    const edges = ((obj.edges as Array<Record<string, unknown>>) || []).map(
      (e, i) => ({
        id: (e.id as string) || `edge_${i}`,
        source: e.source as string,
        sourceHandle: (e.sourceHandle as string) || "output",
        target: e.target as string,
        targetHandle: (e.targetHandle as string) || "input"
      })
    );
    return {
      workflow: {
        id: "inline",
        name: (obj.name as string) || fallbackName,
        graph: { nodes, edges }
      }
    };
  }

  // Full Workflow format. SAFETY: the payload is a workflow document the
  // caller base64'd into `?data=`; the three fields read below are taken from
  // it as they arrive, exactly as before, and a payload missing one renders
  // the same empty canvas it always did.
  return {
    workflow: {
      id: obj.id as string,
      name: obj.name as string,
      graph: obj.graph as Workflow["graph"]
    }
  };
}

function GraphInner() {
  const { t } = useTranslation();
  const { workflowId } = useParams<{ workflowId: string }>();
  const [searchParams] = useSearchParams();
  const bgColor = searchParams.get("bg") || "#1a1a2e";
  const padding = Number(searchParams.get("padding") || "60");

  const [nodes, setNodes] = useState<Node<NodeData>[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [workflowName, setWorkflowName] = useState("");

  const { fitView } = useReactFlow();
  const nodesInitialized = useNodesInitialized();

  const baseNodeTypes = useMetadataStore((state) => state.nodeTypes);
  const placeholderNodeTypes = usePlaceholderNodeTypes();
  const nodeTypes = useMemo(
    () => ({
      ...baseNodeTypes,
      ...placeholderNodeTypes,
      [GROUP_NODE_TYPE]: GroupNode,
      [COMMENT_NODE_TYPE]: CommentNode,
      [SKETCH_NODE_TYPE]: SketchNode,
      default: PlaceholderNode
    }),
    [baseNodeTypes, placeholderNodeTypes]
  );

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setReady(false);

    (async () => {
      try {
        let workflow: WorkflowView;

        // Check for inline JSON via ?data= (base64)
        const dataParam = searchParams.get("data");
        if (dataParam) {
          const json: unknown = JSON.parse(atob(dataParam));
          ({ workflow } = parseWorkflowJSON(json, t("screen_editor.workflowFallback")));
        } else if (workflowId && workflowId !== "json") {
          workflow = await fetchWorkflowById(workflowId);
        } else {
          if (!cancelled) {
            setError(t("screen_editor.missingWorkflowData"));
          }
          return;
        }

        if (cancelled) {
          return;
        }

        setWorkflowName(workflow.name || "");

        const graphNodes = (workflow.graph?.nodes || []).map((n) =>
          graphNodeToReactFlowNode(workflow, n)
        );
        const graphEdges = (workflow.graph?.edges || []).map((e) =>
          graphEdgeToReactFlowEdge(e)
        );

        const layoutedNodes = await autoLayout(graphEdges, graphNodes);
        if (cancelled) {
          return;
        }
        setNodes(layoutedNodes);
        setEdges(graphEdges);
      } catch (err) {
        if (!cancelled) {
          setError(String(err));
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [workflowId, searchParams, t]);

  // Fit view once nodes are initialized
  useEffect(() => {
    if (nodesInitialized && nodes.length > 0) {
      const readyTimeoutRef: { current: ReturnType<typeof setTimeout> | null } = { current: null };
      const fitViewTimeout = setTimeout(() => {
        fitView({ padding: padding / 100 });
        readyTimeoutRef.current = setTimeout(() => setReady(true), 300);
      }, 200);

      return () => {
        clearTimeout(fitViewTimeout);
        if (readyTimeoutRef.current) {
          clearTimeout(readyTimeoutRef.current);
        }
      };
    }
  }, [nodesInitialized, nodes.length, fitView, padding]);

  if (error) {
    return (
      <div
        data-ready="error"
        style={{
          width: "100vw",
          height: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: bgColor,
          color: "var(--palette-error-main)",
          fontFamily: "var(--fontFamily2)",
          fontSize: 18
        }}
      >
        {t("screen_editor.errorPrefix")}{error}
      </div>
    );
  }

  return (
    <div
      data-ready={ready ? "true" : "false"}
      data-workflow-name={workflowName}
      style={{
        width: "100vw",
        height: "100vh",
        background: bgColor
      }}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        panOnDrag={false}
        zoomOnScroll={false}
        zoomOnPinch={false}
        zoomOnDoubleClick={false}
        proOptions={{ hideAttribution: true }}
        minZoom={0.1}
        maxZoom={4}
      >
        <Background
          gap={100}
          size={8}
          color="var(--palette-c_overlay)"
          lineWidth={1}
          variant={BackgroundVariant.Cross}
        />
      </ReactFlow>
    </div>
  );
}

export default function WorkflowGraphView() {
  return (
    <ReactFlowProvider>
      <GraphInner />
    </ReactFlowProvider>
  );
}
