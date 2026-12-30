/**
 * DemoPlayer — renders the real NodeTool graph UI for a cast at a given time.
 *
 * This is the single rendering surface shared by both demo harnesses:
 *   - Remotion composition (direct embed): renders <DemoPlayer> inline and
 *     drives `timeMs` from the current frame, so Remotion's deterministic clock
 *     also drives the node UI's CSS animations (running rings, progress).
 *   - The standalone preview/record page (web/src/demo-entry): drives `timeMs`
 *     from a scrubber for authoring and capturing casts.
 *
 * It is self-contained: it brings its own theme, query client, and the same
 * provider stack the editor uses, and reuses the production BaseNode / Preview /
 * Output components so the graph looks exactly like the product.
 */
import React, { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  BackgroundVariant,
  useReactFlow,
  useNodesInitialized,
  type NodeTypes,
  type EdgeTypes,
} from "@xyflow/react";
import { useStore } from "zustand";

import { ThemeRoot } from "../components/ui_primitives";
import { MemoryRouter } from "react-router-dom";
import { TRPCProvider } from "../trpc/Provider";
import { queryClient } from "../queryClient";
import { useMediaReadiness, type PendingMediaHandler } from "./mediaReadiness";

// Global side-effect styles so the graph renders identically to the editor.
// bootstrap.css establishes canonical @layer order, --nt-* tokens, layered
// React Flow vendor styles, and vars.css before node-editor stylesheets.
import "../styles/bootstrap.css";
import "../styles/base.css";
import "../styles/nodes.css";
import "../styles/properties.css";
import "../styles/interactions.css";
import "../styles/special_nodes.css";
import "../styles/handle_edge_tooltip.css";

import ThemeNodetool from "../components/themes/ThemeNodetool";
import { DATA_TYPES } from "../config/data_types";
import useMetadataStore from "../stores/MetadataStore";

// Real node + edge components (registered so the canvas matches production).
import BaseNode from "../components/node/BaseNode";
import GroupNode from "../components/node/GroupNode";
import CommentNode from "../components/node/CommentNode";
import PreviewNode from "../components/node/PreviewNode/PreviewNode";
import { OutputNode } from "../components/node/OutputNode";
import SketchNode, {
  SKETCH_NODE_TYPE,
} from "../components/node/SketchNode/SketchNode";
import PlaceholderNode from "../components/node_types/PlaceholderNode";
import CustomEdge from "../components/node_editor/CustomEdge";
import ControlEdge from "../components/node_editor/ControlEdge";
import {
  GROUP_NODE_TYPE,
  COMMENT_NODE_TYPE,
  PREVIEW_NODE_TYPE,
} from "../constants/nodeTypes";

import { NodeContext } from "../contexts/NodeContext";
import { WorkflowManagerProvider } from "../contexts/WorkflowManagerContext";
import { MenuProvider } from "../providers/MenuProvider";
import { ContextMenuProvider } from "../providers/ContextMenuProvider";

import type { DemoCast } from "./castTypes";
import { DemoEngine } from "./demoEngine";

const EDGE_TYPES: EdgeTypes = { default: CustomEdge, control: ControlEdge };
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

/** Build the node-type → component map exactly like the editor's canvas. */
function useDemoNodeTypes(): NodeTypes {
  const metadata = useMetadataStore((s) => s.metadata);
  return useMemo(() => {
    const map: NodeTypes = {};
    for (const nodeType of Object.keys(metadata)) {
      map[nodeType] = BaseNode as NodeTypes[string];
    }
    return {
      ...map,
      [GROUP_NODE_TYPE]: GroupNode,
      [COMMENT_NODE_TYPE]: CommentNode,
      [PREVIEW_NODE_TYPE]: PreviewNode,
      "nodetool.workflows.base_node.Output": OutputNode,
      "nodetool.output.Output": OutputNode,
      [SKETCH_NODE_TYPE]: SketchNode,
      default: PlaceholderNode,
    } as NodeTypes;
  }, [metadata]);
}

interface DemoCanvasProps {
  engine: DemoEngine;
  cast: DemoCast;
  timeMs: number;
  /** Controlled camera; when set, overrides cast.viewport / fitView so a host
   *  (e.g. a Remotion composition) can animate zoom/pan per frame. */
  viewport?: { x: number; y: number; zoom: number };
}

function DemoCanvas({
  engine,
  cast,
  timeMs,
  viewport,
}: DemoCanvasProps): React.JSX.Element {
  const nodeTypes = useDemoNodeTypes();
  const nodes = useStore(engine.nodeStore, (s) => s.nodes);
  const edges = useStore(engine.nodeStore, (s) => s.edges);
  const { fitView } = useReactFlow();
  const nodesInitialized = useNodesInitialized();
  const didFit = useRef(false);
  const controlled = viewport != null;
  const fixedViewport = viewport ?? cast.viewport;

  // Drive the replay synchronously before paint so each frame's DOM reflects
  // exactly the cast state at `timeMs`.
  useLayoutEffect(() => {
    engine.seekToTime(timeMs);
  }, [engine, timeMs]);

  // Fit the graph once when neither a controlled nor a recorded viewport is set.
  useEffect(() => {
    if (fixedViewport || didFit.current || nodes.length === 0) return;
    const timer = setTimeout(
      () => {
        fitView({ padding: 0.15 });
        didFit.current = true;
      },
      nodesInitialized ? 50 : 600
    );
    return () => clearTimeout(timer);
  }, [fixedViewport, fitView, nodes.length, nodesInitialized]);

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={EDGE_TYPES}
      // Controlled viewport (animated) takes precedence; otherwise fall back to
      // the cast's recorded camera, or fit the graph when neither is present.
      {...(controlled
        ? { viewport: fixedViewport }
        : { defaultViewport: cast.viewport ?? undefined, fitView: !cast.viewport })}
      fitViewOptions={{ padding: 0.15 }}
      nodesDraggable={false}
      nodesConnectable={false}
      elementsSelectable={false}
      panOnDrag={false}
      zoomOnScroll={false}
      zoomOnPinch={false}
      zoomOnDoubleClick={false}
      proOptions={{ hideAttribution: true }}
      minZoom={0.05}
      maxZoom={4}
      colorMode="dark"
      deleteKeyCode={null}
    >
      <Background
        gap={100}
        offset={4}
        size={8}
        color="rgba(255,255,255,0.04)"
        lineWidth={1}
        variant={BackgroundVariant.Cross}
      />
    </ReactFlow>
  );
}

export interface DemoPlayerProps {
  cast: DemoCast;
  /** Elapsed time into the cast, in milliseconds. */
  timeMs: number;
  /** Maps a pinned asset file name to a host URL (Vite public, staticFile, …). */
  resolveAssetUrl: (file: string) => string;
  /** Canvas size; defaults to filling the parent. */
  style?: React.CSSProperties;
  /** Controlled camera; when set, overrides the cast's recorded viewport so a
   *  host can animate zoom/pan (e.g. a Remotion composition driving the clock). */
  viewport?: { x: number; y: number; zoom: number };
  /** Called with a promise per not-yet-decoded video so a frame renderer can
   *  block the capture until media is paintable (see mediaReadiness.ts). */
  onPendingMedia?: PendingMediaHandler;
}

/**
 * Self-contained demo surface. Create one per cast; `timeMs` may change every
 * frame. Memoizes the engine on `cast.id` so seeking is incremental.
 */
export function DemoPlayer({
  cast,
  timeMs,
  resolveAssetUrl,
  style,
  viewport,
  onPendingMedia,
}: DemoPlayerProps): React.JSX.Element {
  const resolveRef = useRef(resolveAssetUrl);
  resolveRef.current = resolveAssetUrl;
  const rootRef = useRef<HTMLDivElement>(null);
  useMediaReadiness(rootRef, timeMs, onPendingMedia);

  const engine = useMemo(
    () => new DemoEngine(cast, { resolveAssetUrl: (f) => resolveRef.current(f) }),
    // Rebuild only when the cast identity changes.
    [cast.id]
  );

  useLayoutEffect(() => {
    ensureDataTypeStyles();
  }, []);

  useEffect(() => () => engine.dispose(), [engine]);

  return (
    // Some node components (e.g. ApiKeyValidation) call react-router hooks like
    // useNavigate; a MemoryRouter supplies the required Router context.
    <MemoryRouter>
      <TRPCProvider>
        <ThemeRoot theme={ThemeNodetool}>
          <MenuProvider>
            <WorkflowManagerProvider queryClient={queryClient}>
              <ContextMenuProvider active={false}>
                <NodeContext.Provider value={engine.nodeStore}>
                  <ReactFlowProvider>
                    {/* `node-editor` class + generateCSS mirror NodeEditor's
                        wrapper so per-data-type handle/edge colors resolve
                        the same way they do in the live editor. */}
                    <div
                      ref={rootRef}
                      data-demo-player
                      className="node-editor"
                      style={{ width: "100%", height: "100%", ...style }}
                    >
                      <DemoCanvas
                        engine={engine}
                        cast={cast}
                        timeMs={timeMs}
                        viewport={viewport}
                      />
                    </div>
                  </ReactFlowProvider>
                </NodeContext.Provider>
              </ContextMenuProvider>
            </WorkflowManagerProvider>
          </MenuProvider>
        </ThemeRoot>
      </TRPCProvider>
    </MemoryRouter>
  );
}

export default DemoPlayer;
