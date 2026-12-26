/** NodeStore manages workflow graph state for a single editor tab. */

import { temporal } from "./temporal";
import type { TemporalState } from "./temporal";
import { create, StoreApi, UseBoundStore } from "zustand";
import { NodeMetadata, Workflow } from "./ApiTypes";
import { NodeData } from "./NodeData";
import {
  Connection,
  Edge,
  EdgeChange,
  Node,
  NodeChange,
  XYPosition,
  addEdge,
  OnNodesChange,
  OnEdgesChange,
  OnConnect,
  applyNodeChanges,
  applyEdgeChanges,
  Position,
  Viewport
} from "@xyflow/react";
import { customEquality } from "./customEquality";
import isEqual from "../utils/isEqual";

import { Node as GraphNode, Edge as GraphEdge } from "./ApiTypes";
import {
  EMPTY_DOCUMENT_HISTORY_SUMMARY,
  addGraphLink,
  migrateGraphNodeTypes,
  pruneGraphLinks,
  type DocumentHistorySummary,
  type GraphLink,
  type WorkflowDocumentDelta,
  type WorkflowOperation
} from "@nodetool-ai/protocol";
import { autoLayout } from "../core/graph";
import { isConnectable, isCollectType } from "../utils/TypeHandler";
import { findOutputHandle, findInputHandle } from "../utils/handleUtils";
import { isTypedSlot, normalizeDynamicSlots } from "../utils/dynamicSlots";
import { addExposedInput } from "../utils/exposedInputs";
import { WorkflowAttributes } from "./ApiTypes";
import { nodeTypeLookup, wouldCreateCycle } from "../utils/graphCycle";
import useMetadataStore from "./MetadataStore";
import useErrorStore from "./ErrorStore";
import useResultsStore from "./ResultsStore";
import {
  getContentCardDefaultSize,
  isContentCardNode
} from "../components/node_types/contentCardRegistry";
import {
  graphEdgeToReactFlowEdge,
  CONTROL_HANDLE_ID,
  isAgentNodeType
} from "./graphEdgeToReactFlowEdge";
import { graphNodeToReactFlowNode } from "./graphNodeToReactFlowNode";
import { reactFlowEdgeToGraphEdge } from "./reactFlowEdgeToGraphEdge";
import { reactFlowNodeToGraphNode } from "./reactFlowNodeToGraphNode";
import { isValidEdge, sanitizeGraph } from "../core/workflow/graphMapping";
import { GROUP_NODE_TYPE } from "../utils/nodeUtils";
import { withGroupContents } from "../utils/withGroupContents";
import { COMMENT_NODE_TYPE, PREVIEW_NODE_TYPE } from "../constants/nodeTypes";
import { BESPOKE_DEFAULT_HEIGHTS } from "../components/node_types/editing/bespokeNodeSizes";
import { DEFAULT_NODE_WIDTH } from "./nodeUiDefaults";
import { applyDefaultModels } from "../utils/applyDefaultModels";
import { reactFlowNodeChromeClassName } from "../utils/reactFlowNodeChromeClassName";
import { edgesFrom, edgesTargeting } from "../hooks/nodes/edgeIndex";
import { isFunction, isString } from "../utils/typePredicates";
import { rebaseDocumentSnapshots } from "./documentMerge";
import { workflowMergeAdapter, type WorkflowMergeDoc } from "./workflowMerge";
import {
  applyWorkflowDeltaToState,
  type WorkflowLiveOpOptions,
  type WorkflowLiveSession
} from "./workflowLiveSession";

// Preserve node object identity when the class doesn't actually change.
// React Flow skips re-adopting a node whose object identity is unchanged
// (see internal drag/measure paths), so handing back the same reference
// on every unrelated change batch (e.g. drag pointermove) is critical for
// avoiding O(N) re-renders of the whole canvas.
const syncReactFlowNodeChromeClass = (node: Node<NodeData>): Node<NodeData> => {
  const className = reactFlowNodeChromeClassName(node.data);
  return className === node.className ? node : { ...node, className };
};

const syncAllReactFlowNodeChromeClass = (
  nodes: Node<NodeData>[]
): Node<NodeData>[] => {
  let changed = false;
  const next = nodes.map((node) => {
    const synced = syncReactFlowNodeChromeClass(node);
    if (synced !== node) {
      changed = true;
    }
    return synced;
  });
  return changed ? next : nodes;
};

// Keys that only carry ReactFlow measurement state; an update setting all of
// them to `undefined` is a re-measure request, not a user edit.
const MEASUREMENT_RESET_KEYS = new Set(["height", "width", "measured"]);

/**
 * Generates a default name for input nodes based on their type.
 * For example, "nodetool.input.StringInput" becomes "string_input_1".
 * Takes the lowest suffix no other node's name uses: the name is the
 * parameter key, so two inputs sharing it collapse into one port.
 */
const generateInputNodeName = (
  nodeType: string,
  existingNodes: Node<NodeData>[]
): string => {
  // Extract the input type from the node type (e.g., "StringInput" from "nodetool.input.StringInput")
  const match = nodeType.match(/nodetool\.input\.(\w+)Input$/);
  // Handle special cases like Folder
  const folderMatch = match ? null : nodeType.match(/nodetool\.input\.(\w+)$/);
  const baseName = match
    ? `${match[1].toLowerCase()}_input`
    : folderMatch
      ? folderMatch[1].toLowerCase()
      : "input";

  const usedNames = new Set(
    existingNodes.map((n) => n.data.properties?.name).filter(isString)
  );
  let suffix = 1;
  while (usedNames.has(`${baseName}_${suffix}`)) {
    suffix += 1;
  }
  return `${baseName}_${suffix}`;
};

/** UUID v4, falling back to a manual implementation when crypto.randomUUID is absent. */
const generateUUID = (): string => {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }

  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(
    /[xy]/g,
    function (char) {
      const randomValue = (Math.random() * 16) | 0;
      const hexValue = char === "x" ? randomValue : (randomValue & 0x3) | 0x8;
      return hexValue.toString(16);
    }
  );
};

export { DEFAULT_NODE_WIDTH } from "./nodeUiDefaults";

type NodeSelection = {
  nodes: Node<NodeData>[];
  edges: Edge[];
};

const undo_limit = 1000;

export interface NodeStoreState {
  workflow: WorkflowAttributes;
  nodes: Node<NodeData>[];
  viewport: Viewport | null;
  setViewport: (viewport: Viewport) => void;
  /**
   * Transient local drag overlay positions updated at 60–120 FPS while
   * `dragging === true` with zero RPCs and zero WASM handle mutations.
   * Flushed as one atomic `moveNodes` op on pointer-up.
   */
  draftPositions: Record<string, XYPosition>;
  setDraftPositions: (positions: Record<string, XYPosition>) => void;
  commitDragPositions: (label?: string) => void;
  clearDraftPositions: () => void;
  /** Attached live WASM + OptimisticDocumentSession controller for server-backed workflows. */
  liveSession: WorkflowLiveSession | null;
  liveHistory: DocumentHistorySummary;
  liveRevision: number | null;
  attachLiveSession: (session: WorkflowLiveSession) => void;
  detachLiveSession: () => void;
  applyLiveDelta: (delta: WorkflowDocumentDelta) => void;
  applyLiveSnapshot: (workflow: Workflow, revision: number) => void;
  setLiveHistory: (history: DocumentHistorySummary) => void;
  setLiveRevision: (revision: number) => void;
  applyLiveOp: (
    op: WorkflowOperation,
    options?: WorkflowLiveOpOptions
  ) => void;
  applyLiveBatch: (
    ops: readonly WorkflowOperation[],
    options?: WorkflowLiveOpOptions
  ) => void;
  undo: () => void;
  redo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;
  hoveredNodes: string[];
  setHoveredNodes: (ids: string[]) => void;
  edges: Edge[];
  /**
   * Lineage links: drawn between nodes, saved with the graph, never read by
   * the runner. Kept out of `edges` so no data-flow code sees them.
   */
  links: GraphLink[];
  /** Ids of links selected on the canvas. Not saved and not in undo history. */
  selectedLinkIds: string[];
  /** Link two nodes. Returns the new or existing link, or null when refused. */
  addLink: (source: string, target: string) => GraphLink | null;
  setLinks: (links: GraphLink[]) => void;
  setLinkSelection: (ids: string[]) => void;
  edgeUpdateSuccessful: boolean;
  generateNodeId: () => string;
  generateNodeIds: (count: number) => string[];
  generateEdgeId: () => string;
  /** Read-only: the array is shared with every caller for this `edges` identity. */
  getInputEdges: (nodeId: string) => Edge[];
  /** Read-only: the array is shared with every caller for this `edges` identity. */
  getOutputEdges: (nodeId: string) => Edge[];
  getSelection: () => NodeSelection;
  getSelectedNodes: () => Node<NodeData>[];
  getSelectedNodeCount: () => number;
  setSelectedNodes: (nodes: Node<NodeData>[]) => void;
  selectNodesByType: (nodeType: string) => void;
  getSelectedNodeIds: () => string[];
  setEdgeUpdateSuccessful: (value: boolean) => void;
  setEdgeSelectionState: (edgeSelections: Record<string, boolean>) => void;
  onNodesChange: OnNodesChange<Node<NodeData>>;
  onEdgesChange: OnEdgesChange;
  onEdgeUpdate: (oldEdge: Edge, newConnection: Connection) => void;
  onConnect: OnConnect;
  connectionAttempted: boolean;
  setConnectionAttempted: (value: boolean) => void;
  addNode: (node: Node<NodeData>) => void;
  findNode: (id: string) => Node<NodeData> | undefined;
  updateNode: (id: string, node: Partial<Node<NodeData>>) => void;
  updateNodeData: (
    id: string,
    data: Partial<NodeData>,
    options?: { quiet?: boolean }
  ) => void;
  updateNodeProperties: (
    id: string,
    properties: Record<string, unknown>
  ) => void;
  updateNodesProperties: (
    ids: readonly string[],
    properties: Record<string, unknown>
  ) => void;
  deleteNode: (id: string) => void;
  deleteNodes: (ids: string[]) => void;
  findEdge: (id: string) => Edge | undefined;
  deleteEdge: (id: string) => void;
  deleteEdges: (ids: string[]) => void;
  addEdge: (edge: Edge) => void;
  updateEdge: (edge: Edge) => void;
  updateEdgeHandle: (
    nodeId: string,
    oldHandle: string,
    newHandle: string
  ) => void;
  setNodes: (
    nodesOrCallback:
      | Node<NodeData>[]
      | ((nodes: Node<NodeData>[]) => Node<NodeData>[])
  ) => void;
  setEdges: (edges: Edge[]) => void;
  getWorkflow: () => Workflow;
  setWorkflowDirty: (dirty: boolean) => void;
  /**
   * Adopt the server row's concurrency tokens after a save. Records no undo
   * entry and writes the tokens into every undo and redo snapshot, so undo
   * never brings back a token the server has already replaced.
   */
  setWorkflowUpdatedAt: (updatedAt: string, etag?: string | null) => void;
  /**
   * Replace the workflow attributes with the saved row, under the same rules
   * as `setWorkflowUpdatedAt`.
   */
  adoptSavedWorkflow: (workflow: WorkflowAttributes) => void;
  /**
   * Apply a graph merged with an external change. Records no undo entry and
   * leaves `workflowIsDirty` unchanged — the merged canvas still holds the
   * user's unsaved edits — while rolling the row's sync tokens so the next
   * save compares against the external write (ADR 0001).
   */
  applyExternalGraph: (
    nodes: Node<NodeData>[],
    edges: Edge[],
    token?: { etag?: string; updatedAt?: string },
    /** Links after the merge; omitted keeps the current links. */
    links?: GraphLink[]
  ) => void;
  validateConnection: (
    connection: Connection,
    srcNode: Node<NodeData>,
    targetNode: Node<NodeData>
  ) => boolean;
  workflowJSON: () => string;
  createNode: (
    metadata: NodeMetadata,
    position: XYPosition,
    properties?: Record<string, unknown>
  ) => Node<NodeData>;
  autoLayout: () => Promise<void>;
  workflowIsDirty: boolean;
  /**
   * Counts user edits: every `setWorkflowDirty(true)` call adds one, even when
   * the workflow is already dirty. A save compares it to tell an edit made
   * while the save was in flight from React Flow re-measuring nodes, which
   * replaces the node array without changing the workflow.
   */
  editGeneration: number;
  shouldFitToScreen: boolean;
  setShouldFitToScreen: (value: boolean) => void;
  selectAllNodes: () => void;
  cleanup: () => void;
  toggleBypass: (nodeId: string) => void;
  setBypass: (nodeId: string, bypassed: boolean) => void;
  toggleBypassSelected: () => void;
}

/** The server row's optimistic-concurrency tokens. */
interface ConcurrencyToken {
  etag?: string;
  updatedAt?: string;
}

const withTokens = <T extends WorkflowAttributes>(
  workflow: T,
  token: ConcurrencyToken
): T => {
  if (token.etag === undefined && token.updatedAt === undefined) {
    return workflow;
  }
  const next = { ...workflow };
  if (token.etag !== undefined) {
    next.etag = token.etag;
  }
  if (token.updatedAt !== undefined) {
    next.updated_at = token.updatedAt;
  }
  return next;
};

export type PartializedNodeStore = Pick<
  NodeStoreState,
  "workflow" | "nodes" | "edges" | "links"
>;

export type NodeStore = UseBoundStore<
  StoreApi<NodeStoreState> & {
    temporal: StoreApi<TemporalState<PartializedNodeStore>>;
  }
>;

/**
 * Creates a new node store instance with default values
 * Useful for testing or creating isolated stores
 */
export const createNodeStore = (
  workflow?: Workflow,
  state?: Partial<NodeStoreState>
): NodeStore =>
  create<NodeStoreState>()(
    temporal(
      (set, get, api) => {
        // SAFETY: the `temporal` middleware stamps `temporal` onto the store
        // api before this creator runs, but the generic `StoreApi` this
        // factory is typed against does not declare it. Optional so a store
        // built without the middleware simply skips history handling.
        const getTemporalApi = ():
          | StoreApi<TemporalState<PartializedNodeStore>>
          | undefined =>
          (
            api as unknown as {
              temporal?: StoreApi<TemporalState<PartializedNodeStore>>;
            }
          ).temporal;
        // Apply a change without an undo entry, then restore the tracking
        // state that was in effect: a drag or a text edit may have paused it.
        const withoutHistory = (apply: () => void): void => {
          const temporalApi = getTemporalApi();
          const wasTracking = temporalApi?.getState().isTracking ?? false;
          temporalApi?.getState().pause();
          try {
            apply();
          } finally {
            if (wasTracking) {
              temporalApi?.getState().resume();
            }
          }
        };
        // Apply several writes as one undo entry.
        const asOneUndoEntry = (apply: () => void): void => {
          const temporalApi = getTemporalApi();
          temporalApi?.getState().beginGroup();
          try {
            apply();
          } finally {
            temporalApi?.getState().endGroup();
          }
        };
        // Write the row's concurrency tokens into every undo and redo
        // snapshot, so restoring one keeps the tokens the server holds now.
        const rebaseHistoryTokens = (token: ConcurrencyToken): void => {
          const temporalApi = getTemporalApi();
          if (!temporalApi) {
            return;
          }
          const { pastStates, futureStates } = temporalApi.getState();
          const rebase = (
            snapshots: PartializedNodeStore[]
          ): PartializedNodeStore[] =>
            snapshots.map((snapshot) => ({
              ...snapshot,
              workflow: withTokens(snapshot.workflow, token)
            }));
          temporalApi.setState({
            pastStates: rebase(pastStates),
            futureStates: rebase(futureStates)
          });
        };

        // Saved original temporal methods while a server-backed liveSession
        // bypasses local zundo history and delegates undo/redo to WASM + server.
        let savedTemporalMethods: Pick<
          TemporalState<PartializedNodeStore>,
          "undo" | "redo" | "pause" | "resume" | "beginGroup" | "endGroup"
        > | null = null;
        const resizingNodeIds = new Set<string>();

        const dispatchLiveOp = (
          op: WorkflowOperation,
          options?: WorkflowLiveOpOptions
        ): boolean => {
          const session = get().liveSession;
          if (!session || session.isDisposed()) {
            return false;
          }
          const wasReady = session.isReady();
          const result = session.applyOp(op, options);
          if (wasReady && result?.ok) {
            return true;
          }
          return false;
        };

        const dispatchLiveBatch = (
          ops: readonly WorkflowOperation[],
          options?: WorkflowLiveOpOptions
        ): boolean => {
          if (ops.length === 0) {
            return false;
          }
          if (ops.length === 1) {
            return dispatchLiveOp(ops[0], options);
          }
          const session = get().liveSession;
          if (!session || session.isDisposed()) {
            return false;
          }
          const wasReady = session.isReady();
          const result = session.applyBatch(ops, options);
          if (wasReady && result?.ok) {
            return true;
          }
          return false;
        };

        const buildNodeDataOps = (
          existing: Node<NodeData>,
          data: Partial<NodeData>
        ): {
          ops: WorkflowOperation[];
          groupId?: string;
          label: string;
        } => {
          const ops: WorkflowOperation[] = [];
          let groupId: string | undefined;
          let label = "Update node";

          if ("title" in data) {
            ops.push({
              op: "renameNode",
              id: existing.id,
              title: data.title ?? ""
            });
            groupId = `title:${existing.id}`;
            label = "Rename node";
          }

          if ("color" in data) {
            const colorVal = data.color ?? null;
            if (existing.type === COMMENT_NODE_TYPE) {
              ops.push({
                op: "setCommentColor",
                id: existing.id,
                value: colorVal
              });
              label = "Change comment color";
            } else if (existing.type === GROUP_NODE_TYPE) {
              ops.push({
                op: "setGroupColor",
                id: existing.id,
                value: colorVal
              });
              label = "Change group color";
            }
          }

          if ("bypassed" in data) {
            ops.push({
              op: "setDisabled",
              ids: [existing.id],
              disabled: Boolean(data.bypassed)
            });
            label = "Toggle bypass";
          }

          if (data.properties) {
            const prevProps = existing.data.properties ?? {};
            const changedKeys = Object.keys(data.properties).filter(
              (key) => !isEqual(prevProps[key], data.properties![key])
            );
            for (const key of changedKeys) {
              const value = data.properties[key];
              if (
                existing.type === COMMENT_NODE_TYPE &&
                key === "comment" &&
                (typeof value === "string" ||
                  (typeof value === "object" &&
                    value !== null &&
                    "root" in value))
              ) {
                ops.push({
                  op: "setComment",
                  id: existing.id,
                  value: value as string | { root: Record<string, unknown> }
                });
              } else {
                ops.push({
                  op: "setProperty",
                  id: existing.id,
                  name: key,
                  value,
                  storage: "data"
                });
              }
            }
            if (changedKeys.length === 1 && ops.length === 1) {
              groupId = `prop:${existing.id}:${changedKeys[0]}`;
              label = "Edit property";
            }
          }

          if (data.dynamic_properties !== undefined) {
            ops.push({
              op: "setNodeField",
              id: existing.id,
              field: "dynamic_properties",
              value: data.dynamic_properties
            });
          }

          if (data.dynamic_inputs !== undefined) {
            ops.push({
              op: "setNodeField",
              id: existing.id,
              field: "dynamic_inputs",
              value: normalizeDynamicSlots(data.dynamic_inputs)
            });
          }

          if (data.dynamic_outputs !== undefined) {
            ops.push({
              op: "setNodeField",
              id: existing.id,
              field: "dynamic_outputs",
              value: data.dynamic_outputs
            });
          }

          if (data.dynamic_output_correlation !== undefined) {
            ops.push({
              op: "setNodeField",
              id: existing.id,
              field: "dynamic_output_correlation",
              value: data.dynamic_output_correlation
            });
          }

          const hasUiMetaKeys =
            "collapsed" in data ||
            "exposedInputs" in data ||
            "exposedInputsLabeled" in data ||
            "exposedInputsHidden" in data ||
            "model_id" in data ||
            "endpoint_id" in data ||
            "selected_generation" in data ||
            "selected_generations" in data ||
            "setupStepId" in data ||
            ("color" in data &&
              existing.type !== COMMENT_NODE_TYPE &&
              existing.type !== GROUP_NODE_TYPE);
          if (hasUiMetaKeys) {
            const mergedNode: Node<NodeData> = {
              ...existing,
              data: { ...existing.data, ...data }
            };
            const graphNode = reactFlowNodeToGraphNode(mergedNode);
            ops.push({
              op: "setNodeField",
              id: existing.id,
              field: "ui_properties",
              value: graphNode.ui_properties
            });
          }

          return {
            ops,
            groupId: ops.length === 1 ? groupId : undefined,
            label
          };
        };

        const connectEdge = (connection: Connection): void => {
          const { source, target, sourceHandle, targetHandle } = connection;
          if (!targetHandle) {
            return;
          }
          const srcNode = get().findNode(source);
          const targetNode = get().findNode(target);
          if (!srcNode || !targetNode) {
            return;
          }

          const isControlEdge =
            targetHandle === CONTROL_HANDLE_ID ||
            sourceHandle === CONTROL_HANDLE_ID;

          const isDynamicProperty =
            targetNode.data.dynamic_properties[targetHandle] !== undefined;
          // A *typed* dynamic slot is gated like a static handle; only
          // undeclared (legacy) slots keep the promiscuous bypass.
          const isUntypedDynamicProperty =
            isDynamicProperty &&
            !isTypedSlot(targetNode.data.dynamic_inputs?.[targetHandle]);

          if (
            !isUntypedDynamicProperty &&
            !isControlEdge &&
            !get().validateConnection(connection, srcNode, targetNode)
          ) {
            return;
          }
          // Control edges skip `validateConnection`, so their own gate — the
          // source has to be an Agent node — is checked here.
          if (isControlEdge && !isAgentNodeType(srcNode.type)) {
            return;
          }

          const targetMetadata = useMetadataStore
            .getState()
            .getMetadata(targetNode.type || "");

          // A "collect" handle (list[T]) takes more than one incoming edge.
          // Every other handle keeps only the newest, so the edges already
          // landing on it are dropped.
          const targetInput =
            targetMetadata && !isControlEdge
              ? findInputHandle(targetNode, targetHandle, targetMetadata)
              : undefined;
          const isCollectHandle =
            !!targetInput && isCollectType(targetInput.type);

          const filteredEdges = isCollectHandle
            ? get().edges
            : get().edges.filter(
                (edge) =>
                  !(
                    edge.target === target &&
                    edge.targetHandle === targetHandle
                  )
              );

          if (
            wouldCreateCycle(filteredEdges, source, target, {
              targetHandle,
              nodeTypeOf: nodeTypeLookup(get().nodes)
            })
          ) {
            return;
          }

          const newEdge: Edge = {
            ...connection,
            id: get().generateEdgeId(),
            sourceHandle: sourceHandle || null,
            targetHandle
          };
          if (isControlEdge) {
            newEdge.type = "control";
            newEdge.data = { edge_type: "control" };
          }

          if (
            dispatchLiveOp(
              {
                op: "addEdge",
                edge: reactFlowEdgeToGraphEdge(newEdge)
              },
              { label: "Connect nodes" }
            )
          ) {
            return;
          }

          // Edge comparison and serialization expect null, not undefined.
          const normalizedEdges = filteredEdges.map((edge) => ({
            ...edge,
            sourceHandle: edge.sourceHandle || null,
            targetHandle: edge.targetHandle || null
          }));

          set({
            edges: addEdge(newEdge, normalizedEdges)
          });

          // Connect-time type inference: an undeclared dynamic slot adopts
          // the source output's type, so most slots end up typed with no
          // user effort. Slots that already carry a declaration are left be.
          if (isUntypedDynamicProperty && !isControlEdge && sourceHandle) {
            const srcMetadata = useMetadataStore
              .getState()
              .getMetadata(srcNode.type || "");
            const srcHandle = srcMetadata
              ? findOutputHandle(srcNode, sourceHandle, srcMetadata)
              : undefined;
            if (srcHandle && srcHandle.type.type !== "any") {
              get().updateNodeData(targetNode.id, {
                dynamic_inputs: {
                  ...normalizeDynamicSlots(targetNode.data.dynamic_inputs),
                  [targetHandle]: { type: srcHandle.type }
                }
              });
            }
          }

          // Persist the target as an exposed input so its handle survives
          // disconnection. Skipped for dynamic props and control edges
          // (those have their own surfaces) and for properties already
          // declared as a handle by metadata (`input_fields` / inline rows
          // render their own handle).
          const isMetadataHandle =
            (targetMetadata?.inline_fields ?? []).includes(targetHandle) ||
            (targetMetadata?.input_fields ?? []).includes(targetHandle);
          if (
            !isDynamicProperty &&
            !isControlEdge &&
            targetMetadata &&
            !isMetadataHandle
          ) {
            const next = addExposedInput(
              targetNode.data.exposedInputs,
              targetHandle
            );
            if (next !== targetNode.data.exposedInputs) {
              get().updateNodeData(targetNode.id, { exposedInputs: next });
            }
          }

          get().setWorkflowDirty(true);
        };

        const metadata = useMetadataStore.getState().metadata;
        const nodeTypes = useMetadataStore.getState().nodeTypes;
        const addUnknownNodeTypes =
          useMetadataStore.getState().addUnknownNodeTypes;

        // Rewrite removed node types (e.g. FormatText -> Prompt) so legacy
        // workflows load into the editor as their replacements.
        const migratedGraph = workflow?.graph
          ? migrateGraphNodeTypes(workflow.graph)
          : undefined;
        const unsanitizedNodes =
          workflow && migratedGraph
            ? (migratedGraph.nodes || []).map((n: GraphNode) =>
                graphNodeToReactFlowNode(workflow, n)
              )
            : [];
        const unsanitizedEdges =
          workflow && migratedGraph
            ? (migratedGraph.edges || []).map((e: GraphEdge) =>
                graphEdgeToReactFlowEdge(e)
              )
            : [];

        const { nodes: sanitizedNodes, edges: sanitizedEdges } = sanitizeGraph(
          unsanitizedNodes,
          unsanitizedEdges,
          metadata
        );
        const initialLinks = pruneGraphLinks(
          new Set(sanitizedNodes.map((node) => node.id)),
          migratedGraph?.links ?? []
        );

        // Record missing node types by name in one call. The surfaces that
        // build ReactFlow's `nodeTypes` prop map them to `PlaceholderNode`;
        // registering the component from here would pull the whole node-body
        // tree into every bundle that touches this store. `addUnknownNodeTypes`
        // keeps the array identity when nothing is new, since those surfaces
        // memoize the prop on it and a fresh identity remounts the canvas.
        // An empty registry means metadata hasn't loaded yet, not that every
        // type in the graph is gone — recording them here would mark the whole
        // workflow missing.
        const registryLoaded = Object.keys(nodeTypes).length > 0;
        const missingNodeTypes = registryLoaded
          ? sanitizedNodes
              .map((node) => node.type)
              .filter((type): type is string => !!type && !nodeTypes[type])
          : [];
        if (missingNodeTypes.length > 0) {
          addUnknownNodeTypes(missingNodeTypes);
        }

        // Store the unsubscribe function for cleanup
        let unsubscribeMetadata: (() => void) | null = null;

        // Subscribe to metadata changes to re-sanitize edges when metadata loads
        unsubscribeMetadata = useMetadataStore.subscribe((state) => {
          // Re-sanitize edges when metadata becomes available
          const currentState = get();
          const metadataCount = Object.keys(state.metadata).length;
          const edgeCount = currentState.edges.length;

          if (metadataCount > 0 && edgeCount > 0) {
            const { edges: sanitizedEdges } = sanitizeGraph(
              currentState.nodes,
              currentState.edges,
              state.metadata
            );
            // Sanitizing is a non-trivial structural pass; avoid replacing
            // the edges array identity (and invalidating memoized consumers)
            // when nothing actually changed.
            const changed =
              sanitizedEdges.length !== currentState.edges.length ||
              sanitizedEdges.some(
                (e, i) =>
                  e !== currentState.edges[i] &&
                  !isEqual(e, currentState.edges[i])
              );
            if (changed) {
              set({ edges: sanitizedEdges });
            }
          }
        });

        let lastNodesForById: Node<NodeData>[] | null = null;
        let nodesById: Map<string, Node<NodeData>> = new Map();

        let lastNodesForSelectionCount: Node<NodeData>[] | null = null;
        let lastSelectionCount = 0;
        let lastNodesForSelection: Node<NodeData>[] | null = null;
        let lastSelectedNodes: Node<NodeData>[] = [];
        let lastNodesForSelectionIds: Node<NodeData>[] | null = null;
        let lastSelectedNodeIdsArray: string[] = [];
        let lastNodesForGetSelection: Node<NodeData>[] | null = null;
        let lastEdgesForGetSelection: Edge[] | null = null;
        let lastSelection: NodeSelection = { nodes: [], edges: [] };

        return {
          viewport: null,
          draftPositions: {},
          setDraftPositions: (positions: Record<string, XYPosition>): void => {
            withoutHistory(() => {
              set({ draftPositions: positions });
            });
          },
          clearDraftPositions: (): void => {
            if (Object.keys(get().draftPositions).length === 0) {
              return;
            }
            withoutHistory(() => {
              set({ draftPositions: {} });
            });
          },
          commitDragPositions: (label = "Move nodes"): void => {
            const draft = get().draftPositions;
            const entries = Object.entries(draft);
            if (entries.length === 0) {
              return;
            }
            const positions: Record<string, XYPosition> = {};
            for (const [id, pos] of entries) {
              positions[id] = { x: pos.x, y: pos.y };
            }
            withoutHistory(() => {
              set({ draftPositions: {} });
            });
            dispatchLiveOp(
              {
                op: "moveNodes",
                positions,
                space: "relative"
              },
              { label }
            );
          },
          liveSession: null,
          liveHistory: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY },
          liveRevision: null,
          attachLiveSession: (session: WorkflowLiveSession): void => {
            const prev = get().liveSession;
            if (prev && prev !== session) {
              prev.dispose();
            }
            const temporalApi = getTemporalApi();
            if (temporalApi) {
              const tState = temporalApi.getState();
              if (!savedTemporalMethods) {
                savedTemporalMethods = {
                  undo: tState.undo,
                  redo: tState.redo,
                  pause: tState.pause,
                  resume: tState.resume,
                  beginGroup: tState.beginGroup,
                  endGroup: tState.endGroup
                };
              }
              tState.pause();
              tState.clear();
              const noop = (): void => {};
              temporalApi.setState({
                isTracking: false,
                pastStates: [],
                futureStates: [],
                undo: () => {
                  const active = get().liveSession;
                  if (active && !active.isDisposed()) {
                    active.undo();
                  }
                },
                redo: () => {
                  const active = get().liveSession;
                  if (active && !active.isDisposed()) {
                    active.redo();
                  }
                },
                pause: noop,
                resume: noop,
                beginGroup: noop,
                endGroup: noop
              });
            }
            set({
              liveSession: session,
              liveHistory: session.getHistorySummary(),
              liveRevision: session.getConfirmedRevision()
            });
          },
          detachLiveSession: (): void => {
            const current = get().liveSession;
            if (current) {
              current.dispose();
            }
            const temporalApi = getTemporalApi();
            if (temporalApi && savedTemporalMethods) {
              temporalApi.setState({
                ...savedTemporalMethods,
                isTracking: true
              });
              savedTemporalMethods = null;
            }
            if (current !== null) {
              set({
                liveSession: null,
                liveHistory: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY },
                liveRevision: null
              });
            }
          },
          applyLiveDelta: (delta: WorkflowDocumentDelta): void => {
            const current = get();
            const patched = applyWorkflowDeltaToState(
              {
                workflow: current.workflow,
                nodes: current.nodes,
                edges: current.edges,
                links: current.links,
                draftPositions: current.draftPositions
              },
              delta
            );
            withoutHistory(() => {
              set({
                workflow: patched.workflow,
                nodes: syncAllReactFlowNodeChromeClass(patched.nodes),
                edges: patched.edges,
                links: patched.links
              });
            });
          },
          applyLiveSnapshot: (
            nextWorkflow: Workflow,
            revision: number
          ): void => {
            const migrated = nextWorkflow.graph
              ? migrateGraphNodeTypes(nextWorkflow.graph)
              : undefined;
            const rawNodes = (migrated?.nodes ?? []).map((n: GraphNode) =>
              graphNodeToReactFlowNode(nextWorkflow, n)
            );
            const rawEdges = (migrated?.edges ?? []).map((e: GraphEdge) =>
              graphEdgeToReactFlowEdge(e)
            );
            const currentNodesById = new Map(
              get().nodes.map((n) => [n.id, n])
            );
            const draftPositions = get().draftPositions;
            const mergedNodes = rawNodes.map((n) => {
              const prev = currentNodesById.get(n.id);
              const draftPos = draftPositions[n.id];
              return prev
                ? {
                    ...n,
                    selected: prev.selected,
                    dragging: prev.dragging,
                    resizing: prev.resizing,
                    measured: prev.measured,
                    position: draftPos ?? n.position
                  }
                : draftPos
                  ? { ...n, position: draftPos }
                  : n;
            });
            const meta = useMetadataStore.getState().metadata;
            const { nodes: nextSanitizedNodes, edges: nextSanitizedEdges } =
              sanitizeGraph(mergedNodes, rawEdges, meta);
            const nextLinks = pruneGraphLinks(
              new Set(nextSanitizedNodes.map((n) => n.id)),
              migrated?.links ?? []
            );
            withoutHistory(() => {
              set({
                workflow: nextWorkflow,
                nodes: syncAllReactFlowNodeChromeClass(nextSanitizedNodes),
                edges: nextSanitizedEdges,
                links: nextLinks,
                liveRevision: revision
              });
            });
          },
          setLiveHistory: (history: DocumentHistorySummary): void => {
            withoutHistory(() => {
              set({ liveHistory: history });
            });
          },
          setLiveRevision: (revision: number): void => {
            withoutHistory(() => {
              set({ liveRevision: revision });
            });
          },
          applyLiveOp: (
            op: WorkflowOperation,
            options?: WorkflowLiveOpOptions
          ): void => {
            dispatchLiveOp(op, options);
          },
          applyLiveBatch: (
            ops: readonly WorkflowOperation[],
            options?: WorkflowLiveOpOptions
          ): void => {
            dispatchLiveBatch(ops, options);
          },
          undo: (): void => {
            const session = get().liveSession;
            if (session && !session.isDisposed()) {
              session.undo();
              return;
            }
            getTemporalApi()?.getState().undo();
          },
          redo: (): void => {
            const session = get().liveSession;
            if (session && !session.isDisposed()) {
              session.redo();
              return;
            }
            getTemporalApi()?.getState().redo();
          },
          canUndo: (): boolean => {
            const session = get().liveSession;
            if (session && !session.isDisposed()) {
              return get().liveHistory.canUndo;
            }
            return (getTemporalApi()?.getState().pastStates.length ?? 0) > 0;
          },
          canRedo: (): boolean => {
            const session = get().liveSession;
            if (session && !session.isDisposed()) {
              return get().liveHistory.canRedo;
            }
            return (getTemporalApi()?.getState().futureStates.length ?? 0) > 0;
          },
          workflow: workflow
            ? workflow
            : {
                id: "",
                name: "",
                access: "private",
                description: "",
                thumbnail: "",
                tags: [],
                run_mode: "workflow",
                settings: {},
                updated_at: new Date().toISOString(),
                created_at: new Date().toISOString()
              },
          workflowIsDirty: false,
          editGeneration: 0,
          nodes: sanitizedNodes,
          edges: sanitizedEdges,
          links: initialLinks,
          selectedLinkIds: [],
          addLink: (source: string, target: string): GraphLink | null => {
            const result = addGraphLink(
              new Set(get().nodes.map((node) => node.id)),
              get().links,
              { source, target },
              () => generateUUID().replace(/-/g, "")
            );
            if (!result.ok) {
              console.warn(`Cannot link ${source} to ${target}: ${result.error}`);
              return null;
            }
            if (result.value.links.length !== get().links.length) {
              if (
                dispatchLiveOp(
                  {
                    op: "addLink",
                    link: {
                      id: result.value.link.id,
                      source: result.value.link.source,
                      target: result.value.link.target,
                      label: result.value.link.label ?? null,
                      kind: result.value.link.kind ?? null
                    }
                  },
                  { label: "Link nodes" }
                )
              ) {
                return result.value.link;
              }
              set({ links: result.value.links });
              get().setWorkflowDirty(true);
            }
            return result.value.link;
          },
          setLinks: (links: GraphLink[]): void => {
            const pruned = pruneGraphLinks(
              new Set(get().nodes.map((node) => node.id)),
              links
            );
            const currentLinks = get().links;
            const currentIds = new Set(currentLinks.map((l) => l.id));
            const nextIds = new Set(pruned.map((l) => l.id));
            const linkOps: WorkflowOperation[] = [];
            for (const link of currentLinks) {
              if (!nextIds.has(link.id)) {
                linkOps.push({ op: "removeLink", id: link.id });
              }
            }
            for (const link of pruned) {
              if (!currentIds.has(link.id)) {
                linkOps.push({
                  op: "addLink",
                  link: {
                    id: link.id,
                    source: link.source,
                    target: link.target,
                    label: link.label ?? null,
                    kind: link.kind ?? null
                  }
                });
              }
            }
            if (
              linkOps.length > 0 &&
              dispatchLiveBatch(linkOps, { label: "Update links" })
            ) {
              return;
            }
            set({
              links: pruned
            });
            get().setWorkflowDirty(true);
          },
          setLinkSelection: (ids: string[]): void => {
            const current = get().selectedLinkIds;
            if (
              ids.length === current.length &&
              ids.every((id, index) => id === current[index])
            ) {
              return;
            }
            set({ selectedLinkIds: ids });
          },
          edgeUpdateSuccessful: false,
          hoveredNodes: [],
          shouldFitToScreen: state?.shouldFitToScreen ?? true,
          connectionAttempted: false,
          setConnectionAttempted: (value: boolean): void =>
            set({ connectionAttempted: value }),
          setHoveredNodes: (ids: string[]): void => set({ hoveredNodes: ids }),
          generateNodeId: (): string => {
            return generateUUID();
          },
          generateNodeIds: (count: number): string[] => {
            return Array.from({ length: count }, () => generateUUID());
          },
          generateEdgeId: (): string => {
            return generateUUID();
          },
          getInputEdges: (nodeId: string): Edge[] =>
            edgesTargeting(get().edges, nodeId),
          getOutputEdges: (nodeId: string): Edge[] =>
            edgesFrom(get().edges, nodeId),
          getSelection: (): NodeSelection => {
            const state = get();
            if (
              state.nodes === lastNodesForGetSelection &&
              state.edges === lastEdgesForGetSelection
            ) {
              return lastSelection;
            }
            const nodes = state.nodes.filter((node) => node.selected);
            const nodeIds: Record<string, boolean> = {};
            for (const node of nodes) {
              nodeIds[node.id] = true;
            }
            const edges = state.edges.filter(
              (edge) => edge.source in nodeIds && edge.target in nodeIds
            );

            lastNodesForGetSelection = state.nodes;
            lastEdgesForGetSelection = state.edges;
            lastSelection = { nodes, edges };
            return lastSelection;
          },
          getSelectedNodes: (): Node<NodeData>[] => {
            const nodes = get().nodes;
            if (nodes === lastNodesForSelection) {
              return lastSelectedNodes;
            }
            lastNodesForSelection = nodes;
            lastSelectedNodes = nodes.filter((node) => node.selected);
            return lastSelectedNodes;
          },
          getSelectedNodeCount: (): number => {
            const nodes = get().nodes;
            if (nodes === lastNodesForSelectionCount) {
              return lastSelectionCount;
            }

            lastNodesForSelectionCount = nodes;
            let count = 0;
            for (const node of nodes) {
              if (node.selected) {
                count++;
              }
            }
            lastSelectionCount = count;
            return count;
          },
          setSelectedNodes: (nodes: Node<NodeData>[]): void => {
            const nodesToSelectIds = new Set(nodes.map((n) => n.id));
            let changed = false;
            const nextNodes = get().nodes.map((node) => {
              const shouldBeSelected = nodesToSelectIds.has(node.id);
              if (node.selected !== shouldBeSelected) {
                changed = true;
                return { ...node, selected: shouldBeSelected };
              }
              return node;
            });
            if (changed) {
              set({ nodes: nextNodes });
            }
          },
          selectNodesByType: (nodeType: string): void => {
            const nodes = get().nodes;
            const matchingCount = nodes.filter((node) => {
              const currentType = node.type;
              const originalType = node.data?.originalType;
              return (
                currentType === nodeType ||
                (!!originalType && originalType === nodeType)
              );
            }).length;
            console.info(
              "[NodeStore] selectNodesByType",
              nodeType,
              "matching",
              matchingCount
            );
            if (matchingCount === 0) {
              return;
            }
            let changed = false;
            const nextNodes = nodes.map((node) => {
              const currentType = node.type;
              const originalType = node.data?.originalType;
              const isMatch =
                currentType === nodeType ||
                (!!originalType && originalType === nodeType);
              if (node.selected !== isMatch) {
                changed = true;
                return { ...node, selected: isMatch };
              }
              return node;
            });
            if (changed) {
              set({ nodes: nextNodes });
            }
          },
          getSelectedNodeIds: (): string[] => {
            const nodes = get().nodes;
            if (nodes === lastNodesForSelectionIds) {
              return lastSelectedNodeIdsArray;
            }

            const ids: string[] = [];
            for (const node of nodes) {
              if (node.selected) {
                ids.push(node.id);
              }
            }

            lastNodesForSelectionIds = nodes;
            lastSelectedNodeIdsArray = ids;
            return ids;
          },
          setEdgeUpdateSuccessful: (value: boolean): void =>
            set({ edgeUpdateSuccessful: value }),
          onNodesChange: (changes: NodeChange<Node<NodeData>>[]): void => {
            const liveSession = get().liveSession;
            const hasLiveSession =
              liveSession !== null && !liveSession.isDisposed();

            // `resizing: true` is React Flow's signal for an active user resize
            // via NodeResizer/NodeResizeControl. The `setAttributes` field is
            // unreliable here because it also fires on initial measurement when
            // a node has no explicit height, which would dirty every workflow
            // on app start.
            const hasUserResize = changes.some(
              (change) =>
                change.type === "dimensions" &&
                "resizing" in change &&
                change.resizing === true
            );

            // Treat as internal anything that React Flow emits without an explicit
            // user drag (`dragging: true`). Position changes with `dragging: false`
            // are drag-end frames; with `dragging: undefined` they come from
            // programmatic adjustments like extent constraints or initial measurement
            // and must not mark the workflow dirty.
            const isOnlyInternalChanges =
              !hasUserResize &&
              changes.every(
                (change) =>
                  change.type === "dimensions" ||
                  change.type === "select" ||
                  (change.type === "position" && change.dragging !== true)
              );

            // Filter out selection changes for group nodes that have selectable: false
            // This prevents groups from being selected during drag selection when they shouldn't be
            const currentNodes = get().nodes;

            // Optimization: Lazily initialize Map only if we encounter selection changes
            // to avoid O(N) allocation on hot paths like dragging.
            let lazyNodeMap: Map<string, Node<NodeData>> | null = null;

            const removedIds: string[] = [];
            const dragActiveUpdates: Record<string, XYPosition> = {};
            const dragEndedIds: string[] = [];
            const resizeEndedIds: string[] = [];

            const filteredChanges = changes.filter((change) => {
              if (change.type === "select" && change.selected) {
                if (!lazyNodeMap) {
                  lazyNodeMap = new Map(currentNodes.map((n) => [n.id, n]));
                }
                const node = lazyNodeMap.get(change.id);
                // If node is a group and has selectable: false, don't allow selection
                if (
                  node &&
                  (node.type === GROUP_NODE_TYPE ||
                    node.data?.originalType === GROUP_NODE_TYPE) &&
                  node.selectable === false
                ) {
                  return false;
                }
              }
              if (change.type === "position") {
                if (change.dragging === true && change.position) {
                  dragActiveUpdates[change.id] = {
                    x: change.position.x,
                    y: change.position.y
                  };
                } else if (change.dragging === false) {
                  if (change.position) {
                    dragActiveUpdates[change.id] = {
                      x: change.position.x,
                      y: change.position.y
                    };
                  }
                  dragEndedIds.push(change.id);
                }
              } else if (change.type === "dimensions" && "resizing" in change) {
                if (change.resizing === true) {
                  resizingNodeIds.add(change.id);
                } else if (
                  change.resizing === false &&
                  resizingNodeIds.has(change.id)
                ) {
                  resizingNodeIds.delete(change.id);
                  resizeEndedIds.push(change.id);
                }
              } else if (hasLiveSession && change.type === "remove") {
                removedIds.push(change.id);
                return false;
              }
              return true;
            });

            const rawNodes =
              filteredChanges.length > 0
                ? applyNodeChanges(filteredChanges, currentNodes)
                : currentNodes;
            const nodes = syncAllReactFlowNodeChromeClass(
              rawNodes ?? currentNodes
            );

            // Track 60–120 FPS interactive drag overlay in `draftPositions`
            // with zero RPCs and zero DocumentHandle mutations until pointer-up.
            const hasDragActive = Object.keys(dragActiveUpdates).length > 0;
            if (hasDragActive && dragEndedIds.length === 0) {
              const nextDraft = {
                ...get().draftPositions,
                ...dragActiveUpdates
              };
              if (hasLiveSession) {
                withoutHistory(() => {
                  set({ nodes, draftPositions: nextDraft });
                });
              } else {
                set({ nodes, draftPositions: nextDraft });
              }
            } else if (dragEndedIds.length > 0) {
              const nextDraft = {
                ...get().draftPositions,
                ...dragActiveUpdates
              };
              // Ensure every ended node ID carries its final ReactFlow position.
              for (const id of dragEndedIds) {
                if (!nextDraft[id]) {
                  const endedNode = nodes.find((n) => n.id === id);
                  if (endedNode) {
                    nextDraft[id] = {
                      x: endedNode.position.x,
                      y: endedNode.position.y
                    };
                  }
                }
              }
              if (hasLiveSession) {
                withoutHistory(() => {
                  set({ nodes, draftPositions: {} });
                });
                if (Object.keys(nextDraft).length > 0) {
                  dispatchLiveOp(
                    {
                      op: "moveNodes",
                      positions: nextDraft,
                      space: "relative"
                    },
                    { label: "Move nodes" }
                  );
                }
              } else {
                set({ nodes, draftPositions: {} });
              }
            } else if (filteredChanges.length > 0) {
              if (hasLiveSession) {
                withoutHistory(() => {
                  set({ nodes });
                });
              } else {
                set({ nodes });
              }
            }

            if (hasLiveSession && resizeEndedIds.length > 0) {
              const resizeOps: WorkflowOperation[] = [];
              for (const id of resizeEndedIds) {
                const resized = get().nodes.find((n) => n.id === id);
                if (resized) {
                  const graphNode = reactFlowNodeToGraphNode(resized);
                  resizeOps.push({
                    op: "setNodeField",
                    id,
                    field: "ui_properties",
                    value: graphNode.ui_properties
                  });
                }
              }
              if (resizeOps.length > 0) {
                dispatchLiveBatch(resizeOps, { label: "Resize node" });
              }
            }

            if (hasLiveSession && removedIds.length > 0) {
              get().deleteNodes(removedIds);
            }

            // Only mark as dirty if there are actual user changes, not just internal React Flow updates
            if (!isOnlyInternalChanges && !hasLiveSession) {
              get().setWorkflowDirty(true);
            }
          },
          onEdgesChange: (changes: EdgeChange[]): void => {
            const liveSession = get().liveSession;
            const hasLiveSession =
              liveSession !== null && !liveSession.isDisposed();

            // Check if changes are only selection-related
            const isOnlySelectionChanges = changes.every(
              (change) => change.type === "select"
            );

            if (hasLiveSession) {
              const removedIds: string[] = [];
              const localChanges = changes.filter((change) => {
                if (change.type === "remove") {
                  removedIds.push(change.id);
                  return false;
                }
                return true;
              });
              if (localChanges.length > 0) {
                withoutHistory(() => {
                  set({
                    edges: applyEdgeChanges(localChanges, get().edges)
                  });
                });
              }
              if (removedIds.length > 0) {
                get().deleteEdges(removedIds);
              }
              return;
            }

            set({
              edges: applyEdgeChanges(changes, get().edges)
            });

            // Only mark as dirty if there are actual edge modifications, not just selection changes
            if (!isOnlySelectionChanges) {
              get().setWorkflowDirty(true);
            }
          },
          setEdgeSelectionState: (
            edgeSelections: Record<string, boolean>
          ): void => {
            const selectionEntries = Object.entries(edgeSelections);
            if (selectionEntries.length === 0) {
              return;
            }

            const currentEdges = get().edges;
            let changed = false;

            const updatedEdges = currentEdges.map((edge) => {
              if (edge.id in edgeSelections) {
                const shouldSelect = edgeSelections[edge.id];
                const isSelected = Boolean(edge.selected);
                if (isSelected !== shouldSelect) {
                  changed = true;
                  return { ...edge, selected: shouldSelect };
                }
              }
              return edge;
            });

            if (changed) {
              set({ edges: updatedEdges });
            }
          },
          onEdgeUpdate: (oldEdge: Edge, newConnection: Connection): void => {
            // A reconnect onto a handle was attempted — mark it successful
            // immediately (canonical xyflow pattern) so onEdgeUpdateEnd never
            // deletes the edge. If validation fails below, the original edge
            // is left unchanged.
            get().setEdgeUpdateSuccessful(true);
            const edge = get().edges.find((e) => e.id === oldEdge.id);
            if (edge) {
              const isUnchanged =
                edge.source === newConnection.source &&
                edge.target === newConnection.target &&
                (edge.sourceHandle ?? null) ===
                  (newConnection.sourceHandle ?? null) &&
                (edge.targetHandle ?? null) ===
                  (newConnection.targetHandle ?? null);
              if (isUnchanged) {
                // Dropped back on the original handle — successful no-op.
                // (validateConnection would reject it as a duplicate since
                // the dragged edge itself is still in the edges array.)
                return;
              }
              const srcNode = get().findNode(newConnection.source);
              const targetNode = get().findNode(newConnection.target);
              if (
                srcNode &&
                targetNode &&
                get().validateConnection(newConnection, srcNode, targetNode)
              ) {
                const newEdge = {
                  ...edge,
                  source: newConnection.source,
                  target: newConnection.target,
                  sourceHandle: newConnection.sourceHandle || null,
                  targetHandle: newConnection.targetHandle || null
                };
                if (
                  newEdge.sourceHandle &&
                  newEdge.targetHandle &&
                  dispatchLiveOp(
                    {
                      op: "reconnectEdge",
                      id: oldEdge.id,
                      connection: {
                        source: newEdge.source,
                        sourceHandle: newEdge.sourceHandle,
                        target: newEdge.target,
                        targetHandle: newEdge.targetHandle
                      }
                    },
                    { label: "Reconnect edge" }
                  )
                ) {
                  return;
                }
                // Same replacement rule as onConnect: only a collect handle
                // (list[T]) keeps the edges already landing on it.
                const isControlEdge =
                  newEdge.targetHandle === CONTROL_HANDLE_ID ||
                  newEdge.sourceHandle === CONTROL_HANDLE_ID;
                const targetMetadata = useMetadataStore
                  .getState()
                  .getMetadata(targetNode.type || "");
                const targetInput =
                  targetMetadata && !isControlEdge && newEdge.targetHandle
                    ? findInputHandle(
                        targetNode,
                        newEdge.targetHandle,
                        targetMetadata
                      )
                    : undefined;
                const isCollectHandle =
                  !!targetInput && isCollectType(targetInput.type);
                set({
                  edges: get()
                    .edges.filter(
                      (e) =>
                        e.id === oldEdge.id ||
                        isCollectHandle ||
                        !(
                          e.target === newEdge.target &&
                          e.targetHandle === newEdge.targetHandle
                        )
                    )
                    .map((e) => (e.id === oldEdge.id ? newEdge : e))
                });
                get().setWorkflowDirty(true);
              }
            }
          },
          // The wire, the slot's inferred type and the exposed input are one
          // undo step.
          onConnect: (connection: Connection): void => {
            asOneUndoEntry(() => connectEdge(connection));
          },
          findNode: (id: string): Node<NodeData> | undefined => {
            const nodes = get().nodes;
            if (nodes !== lastNodesForById) {
              lastNodesForById = nodes;
              nodesById = new Map(nodes.map((n) => [n.id, n]));
            }
            return nodesById.get(id);
          },
          findEdge: (id: string): Edge | undefined =>
            get().edges.find((e) => e.id === id),
          addNode: (node: Node<NodeData>): void => {
            if (get().findNode(node.id)) {
              console.warn(`Node with id ${node.id} already exists`);
              return;
            }
            const newNode = {
              ...node,
              expandParent: true,
              data: { ...node.data, workflow_id: get().workflow.id }
            };
            if (
              dispatchLiveOp(
                {
                  op: "addNode",
                  node: reactFlowNodeToGraphNode(newNode)
                },
                { label: "Add node" }
              )
            ) {
              return;
            }
            set({
              nodes: [...get().nodes, syncReactFlowNodeChromeClass(newNode)]
            });
            get().setWorkflowDirty(true);
          },
          updateNode: (
            id: string,
            nodeUpdate: Partial<Node<NodeData>>
          ): void => {
            // Check if this is only a selection change. `selectable` is
            // toggled by groups while Alt/Option is held, which is not an edit.
            const isOnlySelectionChange = Object.keys(nodeUpdate).every(
              (key) => key === "selected" || key === "selectable"
            );
            const isOnlySelectableChange =
              Object.keys(nodeUpdate).length === 1 &&
              "selectable" in nodeUpdate;

            // Check if this is only a measurement reset (e.g. BaseNode forcing
            // a re-measure via `{ height: undefined, measured: undefined }`
            // when a result overlay appears) — never a user edit, so it
            // shouldn't dirty the workflow / trigger autosave.
            const isOnlyMeasurementReset = Object.keys(nodeUpdate).every(
              (key) =>
                MEASUREMENT_RESET_KEYS.has(key) &&
                (nodeUpdate as Record<string, unknown>)[key] === undefined
            );

            if (!isOnlySelectionChange && !isOnlyMeasurementReset) {
              const existing = get().findNode(id);
              const session = get().liveSession;
              if (existing && session && !session.isDisposed()) {
                const ops: WorkflowOperation[] = [];
                let groupId: string | undefined;
                let label = "Update node";

                if ("parentId" in nodeUpdate) {
                  ops.push({
                    op: "setNodeField",
                    id,
                    field: "parent_id",
                    value: nodeUpdate.parentId ?? null
                  });
                }
                if (nodeUpdate.position) {
                  ops.push({
                    op: "moveNodes",
                    positions: {
                      [id]: {
                        x: nodeUpdate.position.x,
                        y: nodeUpdate.position.y
                      }
                    },
                    space: "relative"
                  });
                  label = "Move node";
                }
                if (nodeUpdate.data) {
                  const built = buildNodeDataOps(existing, nodeUpdate.data);
                  ops.push(...built.ops);
                  if (ops.length === built.ops.length) {
                    groupId = built.groupId;
                    label = built.label;
                  }
                }
                if (
                  "width" in nodeUpdate ||
                  "height" in nodeUpdate ||
                  "style" in nodeUpdate ||
                  "zIndex" in nodeUpdate
                ) {
                  const merged: Node<NodeData> = {
                    ...existing,
                    ...nodeUpdate,
                    data: nodeUpdate.data
                      ? { ...existing.data, ...nodeUpdate.data }
                      : existing.data
                  };
                  const graphNode = reactFlowNodeToGraphNode(merged);
                  ops.push({
                    op: "setNodeField",
                    id,
                    field: "ui_properties",
                    value: graphNode.ui_properties
                  });
                }
                if (
                  ops.length > 0 &&
                  dispatchLiveBatch(ops, {
                    label,
                    groupId: ops.length === 1 ? groupId : undefined
                  })
                ) {
                  return;
                }
              }
            }

            const applyUpdate = (): void => set((state) => {
              const nodeIndex = state.nodes.findIndex((n) => n.id === id);
              if (nodeIndex === -1) {
                return state;
              }

              const newNodes = [...state.nodes];
              const updatedNode = { ...newNodes[nodeIndex], ...nodeUpdate };
              updatedNode.className = reactFlowNodeChromeClassName(
                updatedNode.data
              );
              newNodes[nodeIndex] = updatedNode;

              // If parentId is being set or changed, reorder nodes
              if (nodeUpdate.parentId !== undefined) {
                // Remove the node from its current position
                newNodes.splice(nodeIndex, 1);

                const parentIndex = newNodes.findIndex(
                  (n) => n.id === nodeUpdate.parentId
                );

                if (
                  nodeUpdate.parentId === null ||
                  nodeUpdate.parentId === undefined
                ) {
                  // If removing parentId, add to the end (or handle as per existing logic for no parent)
                  newNodes.push(updatedNode);
                } else if (parentIndex !== -1) {
                  // Insert after the parent
                  newNodes.splice(parentIndex + 1, 0, updatedNode);
                } else {
                  // Parent not found (should not happen if data is consistent), add to end
                  // Or, if parentId is set but parent is not in the list yet,
                  // this might still cause issues.
                  // For safety, add child to the end if parent not found.
                  // React Flow might still complain if parent isn't rendered.
                  newNodes.push(updatedNode);
                }
              }
              return { ...state, nodes: newNodes };
            });
            // A measurement reset clears `height`, which undo compares.
            if (isOnlyMeasurementReset || isOnlySelectableChange) {
              withoutHistory(applyUpdate);
            } else {
              applyUpdate();
            }

            // Only mark as dirty if this is not just a selection change or a
            // measurement reset
            if (!isOnlySelectionChange && !isOnlyMeasurementReset) {
              get().setWorkflowDirty(true);
            }
          },
          updateNodeData: (
            id: string,
            data: Partial<NodeData>,
            options?: { quiet?: boolean }
          ): void => {
            if (!options?.quiet) {
              const existing = get().findNode(id);
              const session = get().liveSession;
              if (existing && session && !session.isDisposed()) {
                const { ops, groupId, label } = buildNodeDataOps(
                  existing,
                  data
                );
                if (
                  ops.length > 0 &&
                  dispatchLiveBatch(ops, { label, groupId })
                ) {
                  return;
                }
              }
            }

            set((state) => {
              const index = state.nodes.findIndex((n) => n.id === id);
              if (index === -1) {
                return state;
              }
              const nodes = state.nodes.slice();
              const target = nodes[index];
              const mergedData = { ...target.data, ...data };
              nodes[index] = {
                ...target,
                data: mergedData,
                className: reactFlowNodeChromeClassName(mergedData)
              };
              return { ...state, nodes };
            });
            if (!options?.quiet) {
              get().setWorkflowDirty(true);
            }
          },
          updateNodeProperties: (
            id: string,
            properties: Record<string, unknown>
          ): void => {
            const existing = get().findNode(id);
            const session = get().liveSession;
            if (existing && session && !session.isDisposed()) {
              const keys = Object.keys(properties);
              const ops: WorkflowOperation[] = keys.map((key) => {
                const value = properties[key];
                if (
                  existing.type === COMMENT_NODE_TYPE &&
                  key === "comment" &&
                  (typeof value === "string" ||
                    (typeof value === "object" &&
                      value !== null &&
                      "root" in value))
                ) {
                  return {
                    op: "setComment",
                    id,
                    value: value as string | { root: Record<string, unknown> }
                  };
                }
                return {
                  op: "setProperty",
                  id,
                  name: key,
                  value,
                  storage: "data"
                };
              });
              const groupId =
                keys.length === 1 ? `prop:${id}:${keys[0]}` : undefined;
              if (
                ops.length > 0 &&
                dispatchLiveBatch(ops, {
                  label: "Edit property",
                  groupId
                })
              ) {
                return;
              }
            }

            const workflow_id = get().workflow.id;
            set((state) => {
              const index = state.nodes.findIndex((n) => n.id === id);
              if (index === -1) {
                return state;
              }
              const nodes = state.nodes.slice();
              const target = nodes[index];
              nodes[index] = {
                ...target,
                data: {
                  ...target.data,
                  workflow_id,
                  properties: {
                    ...target.data.properties,
                    ...properties
                  }
                }
              };
              return { ...state, nodes };
            });
            get().setWorkflowDirty(true);
          },
          updateNodesProperties: (
            ids: readonly string[],
            properties: Record<string, unknown>
          ): void => {
            if (ids.length === 0) {
              return;
            }
            const session = get().liveSession;
            if (session && !session.isDisposed()) {
              const keys = Object.keys(properties);
              const ops: WorkflowOperation[] = [];
              for (const id of ids) {
                if (!get().findNode(id)) continue;
                for (const key of keys) {
                  ops.push({
                    op: "setProperty",
                    id,
                    name: key,
                    value: properties[key],
                    storage: "data"
                  });
                }
              }
              if (
                ops.length > 0 &&
                dispatchLiveBatch(ops, { label: "Update properties" })
              ) {
                return;
              }
            }

            const idsToUpdate = new Set(ids);
            const workflow_id = get().workflow.id;
            let changed = false;
            set((state) => ({
              ...state,
              nodes: state.nodes.map((node) => {
                if (!idsToUpdate.has(node.id)) {
                  return node;
                }
                changed = true;
                return {
                  ...node,
                  data: {
                    ...node.data,
                    workflow_id,
                    properties: {
                      ...node.data.properties,
                      ...properties
                    }
                  }
                };
              })
            }));
            if (changed) {
              get().setWorkflowDirty(true);
            }
          },
          deleteNode: (id: string): void => {
            get().deleteNodes([id]);
          },
          deleteNodes: (ids: string[]): void => {
            if (ids.length === 0) {
              return;
            }

            const existingNodes = get().nodes;
            // A group goes with everything inside it.
            const foundIds = withGroupContents(ids, existingNodes).map(
              (node) => node.id
            );

            if (foundIds.length === 0) {
              console.warn(`Node(s) not found: ${ids.join(", ")}`);
              return;
            }

            // Results stay: undoing the delete brings the node back with its
            // output. Node ids are never reused, so nothing else reads them.
            useErrorStore
              .getState()
              .clearErrors(get().workflow.id, new Set(foundIds));

            if (
              dispatchLiveOp(
                {
                  op: "removeNodes",
                  ids,
                  cascadeChildren: true
                },
                { label: "Delete nodes" }
              )
            ) {
              return;
            }

            // Note: the Delete/Backspace-while-typing guard lives in the
            // keyboard layer (KeyPressedStore suppresses those combos when an
            // editable element is focused), so programmatic callers (ui tools,
            // context menus, grouping) always work here.
            const foundIdSet = new Set(foundIds);
            const nodes = existingNodes.filter(
              (node) => !foundIdSet.has(node.id)
            );

            const remainingIds = new Set(nodes.map((node) => node.id));
            set({
              nodes,
              edges: get().edges.filter(
                (edge) =>
                  !foundIdSet.has(edge.source) && !foundIdSet.has(edge.target)
              ),
              links: pruneGraphLinks(remainingIds, get().links)
            });
            get().setWorkflowDirty(true);
          },
          // A link id is accepted too: the canvas, the edge context menu and
          // Delete-selected treat a link like any other connection.
          deleteEdge: (id: string): void => {
            get().deleteEdges([id]);
          },
          deleteEdges: (ids: string[]): void => {
            if (ids.length === 0) {
              return;
            }
            const idSet = new Set(ids);
            const { edges, links, selectedLinkIds } = get();

            const session = get().liveSession;
            if (session && !session.isDisposed()) {
              const ops: WorkflowOperation[] = [];
              for (const edge of edges) {
                if (idSet.has(edge.id)) {
                  ops.push({ op: "removeEdge", id: edge.id });
                }
              }
              for (const link of links) {
                if (idSet.has(link.id)) {
                  ops.push({ op: "removeLink", id: link.id });
                }
              }
              if (
                ops.length > 0 &&
                dispatchLiveBatch(ops, { label: "Delete connections" })
              ) {
                const nextSelectedLinks = selectedLinkIds.filter(
                  (id) => !idSet.has(id)
                );
                if (nextSelectedLinks.length !== selectedLinkIds.length) {
                  withoutHistory(() => {
                    set({ selectedLinkIds: nextSelectedLinks });
                  });
                }
                return;
              }
            }

            const nextLinks = links.filter((link) => !idSet.has(link.id));
            // One `set`, so a delete is one undo step.
            const next: Partial<NodeStoreState> = {
              edges: edges.filter((edge) => !idSet.has(edge.id))
            };
            if (nextLinks.length !== links.length) {
              next.links = nextLinks;
              next.selectedLinkIds = selectedLinkIds.filter(
                (id) => !idSet.has(id)
              );
            }
            set(next);
            get().setWorkflowDirty(true);
          },
          addEdge: (edge: Edge): void => {
            // Validate the edge before adding it
            const sourceNode = get().findNode(edge.source);
            const targetNode = get().findNode(edge.target);

            if (!sourceNode || !targetNode) {
              console.warn(
                `Cannot add edge ${edge.id}: source or target node not found`
              );
              return;
            }

            // Validate the edge properly using the same validation logic
            const metadata = useMetadataStore.getState().metadata;
            const nodeMap = new Map(get().nodes.map((n) => [n.id, n]));

            if (!isValidEdge(edge, nodeMap, metadata)) {
              console.warn(
                `Cannot add edge ${edge.id}: edge validation failed`,
                edge
              );
              return;
            }

            // Ensure handles are properly set
            const sanitizedEdge = {
              ...edge,
              sourceHandle: edge.sourceHandle || null,
              targetHandle: edge.targetHandle || null
            };

            if (
              dispatchLiveOp(
                {
                  op: "addEdge",
                  edge: reactFlowEdgeToGraphEdge(sanitizedEdge)
                },
                { label: "Add edge" }
              )
            ) {
              return;
            }

            set({ edges: [...get().edges, sanitizedEdge] });
            get().setWorkflowDirty(true);
          },
          updateEdge: (edge: Edge): void => {
            if (
              edge.sourceHandle &&
              edge.targetHandle &&
              dispatchLiveOp(
                {
                  op: "reconnectEdge",
                  id: edge.id,
                  connection: {
                    source: edge.source,
                    sourceHandle: edge.sourceHandle,
                    target: edge.target,
                    targetHandle: edge.targetHandle
                  }
                },
                { label: "Update edge" }
              )
            ) {
              return;
            }
            set({
              edges: [...get().edges.filter((e) => e.id !== edge.id), edge]
            });
            get().setWorkflowDirty(true);
          },
          updateEdgeHandle: (
            nodeId: string,
            oldHandle: string,
            newHandle: string
          ): void => {
            const session = get().liveSession;
            if (session && !session.isDisposed()) {
              const ops: WorkflowOperation[] = [];
              for (const edge of get().edges) {
                if (
                  edge.target === nodeId &&
                  edge.targetHandle === oldHandle &&
                  edge.sourceHandle
                ) {
                  ops.push({
                    op: "reconnectEdge",
                    id: edge.id,
                    connection: {
                      source: edge.source,
                      sourceHandle: edge.sourceHandle,
                      target: edge.target,
                      targetHandle: newHandle
                    }
                  });
                }
              }
              if (
                ops.length > 0 &&
                dispatchLiveBatch(ops, { label: "Update edge handle" })
              ) {
                return;
              }
            }
            set({
              edges: get().edges.map((edge) =>
                edge.target === nodeId && edge.targetHandle === oldHandle
                  ? { ...edge, targetHandle: newHandle }
                  : edge
              )
            });
            get().setWorkflowDirty(true);
          },
          getWorkflow: (): Workflow => {
            const workflow = get().workflow;
            const edges = get().edges;
            // Preserve inline `node.data[prop]` values even on connected inputs
            // so disconnecting restores the prior value consistently across
            // Web, Native, and agents (D4 §1).
            const nodes = get().nodes;
            const settings = workflow.settings || {};
            const links = pruneGraphLinks(
              new Set(nodes.map((node) => node.id)),
              get().links
            );

            const graph: Workflow["graph"] = {
              edges: edges.map(reactFlowEdgeToGraphEdge),
              nodes: nodes.map(reactFlowNodeToGraphNode)
            };
            if (links.length > 0) {
              graph.links = links;
            }
            return { ...workflow, settings, graph };
          },
          setWorkflowDirty: (dirty: boolean): void => {
            if (dirty) {
              set((state) => ({
                editGeneration: state.editGeneration + 1,
                workflowIsDirty: true
              }));
              return;
            }
            if (get().workflowIsDirty) {
              set({ workflowIsDirty: false });
            }
          },
          setWorkflowUpdatedAt: (
            updatedAt: string,
            etag?: string | null
          ): void => {
            const token = { updatedAt, etag: etag ?? undefined };
            rebaseHistoryTokens(token);
            withoutHistory(() => {
              set((state) => ({
                workflow: withTokens(state.workflow, token)
              }));
            });
          },
          adoptSavedWorkflow: (workflow: WorkflowAttributes): void => {
            rebaseHistoryTokens({
              updatedAt: workflow.updated_at,
              etag: workflow.etag ?? undefined
            });
            withoutHistory(() => {
              set({ workflow });
            });
          },
          applyExternalGraph: (nodes, edges, token, links) => {
            const temporalApi = getTemporalApi();
            const current = get();
            const before: WorkflowMergeDoc = {
              nodes: current.nodes,
              edges: current.edges
            };
            const after: WorkflowMergeDoc = { nodes, edges };
            const temporalState = temporalApi?.getState();
            if (temporalApi && temporalState) {
              const rebaseGraphs = (
                snapshots: readonly PartializedNodeStore[]
              ): PartializedNodeStore[] => {
                const rebased = rebaseDocumentSnapshots(
                  snapshots.map((snapshot) => ({
                    nodes: snapshot.nodes,
                    edges: snapshot.edges
                  })),
                  before,
                  after,
                  workflowMergeAdapter
                );
                return snapshots.map((snapshot, index) => {
                  const graph = rebased[index];
                  if (!graph) return snapshot;
                  // A user may have deleted an edge while an external write
                  // removed one of its endpoint nodes. The edge is absent
                  // from the current before/after delta, but older history
                  // can still contain it. Preserve the graph invariant in
                  // every rebased checkpoint.
                  // SAFETY: the workflow adapter preserves ReactFlow node and
                  // edge values while the generic merge engine exposes them
                  // as unknown units.
                  const typedGraph = graph as unknown as Pick<
                    PartializedNodeStore,
                    "nodes" | "edges"
                  >;
                  const nodeIds = new Set(
                    typedGraph.nodes.map((node) => node.id)
                  );
                  const edges = typedGraph.edges.filter(
                    (edge) =>
                      nodeIds.has(edge.source) && nodeIds.has(edge.target)
                  );
                  return {
                    ...snapshot,
                    nodes: typedGraph.nodes,
                    edges,
                    links: pruneGraphLinks(nodeIds, snapshot.links ?? []),
                    workflow: withTokens(snapshot.workflow, token ?? {})
                  };
                });
              };
              temporalApi.setState({
                pastStates: rebaseGraphs(temporalState.pastStates),
                futureStates: rebaseGraphs(temporalState.futureStates)
              });
            }
            withoutHistory(() => {
              set({
                nodes,
                edges,
                links: pruneGraphLinks(
                  new Set(nodes.map((node) => node.id)),
                  links ?? current.links
                )
              });
              if (!token?.etag && !token?.updatedAt) return;
              set((state) => {
                const workflow = { ...state.workflow };
                if (token.etag) workflow.etag = token.etag;
                if (token.updatedAt) workflow.updated_at = token.updatedAt;
                return { workflow };
              });
            });
          },
          autoLayout: async (): Promise<void> => {
            const allNodes = get().nodes;
            let selectedNodes = allNodes.filter((node) => node.selected);
            const edges = get().edges;
            if (selectedNodes.length <= 1) {
              selectedNodes = allNodes;
            }

            // Optimization: Calculate bounds in single pass instead of 4 separate iterations
            const getBounds = (nodes: Node<NodeData>[]) => {
              // Note: In practice, this is never called with empty arrays since autoLayout
              // only runs when there are nodes. Return zero bounds for consistency.
              if (nodes.length === 0) {
                return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
              }

              let minX = Infinity;
              let minY = Infinity;
              let maxX = -Infinity;
              let maxY = -Infinity;

              for (const node of nodes) {
                const nodeX = node.position.x;
                const nodeY = node.position.y;
                const width = node.measured?.width ?? node.width ?? 100;
                const height = node.measured?.height ?? node.height ?? 100;

                if (nodeX < minX) {
                  minX = nodeX;
                }
                if (nodeY < minY) {
                  minY = nodeY;
                }
                if (nodeX + width > maxX) {
                  maxX = nodeX + width;
                }
                if (nodeY + height > maxY) {
                  maxY = nodeY + height;
                }
              }

              return { minX, minY, maxX, maxY };
            };

            // Children keep group-relative positions from ELK, so the offset
            // is measured and applied on top-level nodes only.
            const isTopLevel = (node: Node<NodeData>): boolean =>
              !node.parentId;
            const originalBounds = getBounds(selectedNodes.filter(isTopLevel));
            const layoutedNodes = await autoLayout(edges, selectedNodes);
            const layoutBounds = getBounds(layoutedNodes.filter(isTopLevel));
            const resizedGroupIds = new Set(
              selectedNodes.flatMap((node) =>
                node.parentId ? [node.parentId] : []
              )
            );

            const dx = originalBounds.minX - layoutBounds.minX;
            const dy = originalBounds.minY - layoutBounds.minY;

            // Optimization: Use Map for O(1) lookups instead of O(n) find operations
            const layoutedNodeMap = new Map(
              layoutedNodes.map((n) => [n.id, n])
            );

            // Re-read nodes after the await: merge only layout-computed
            // positions into the current state so concurrent edits (added,
            // removed, or changed nodes) are preserved.
            const updatedNodes = get().nodes.map((node) => {
              const layoutedNode = layoutedNodeMap.get(node.id);
              if (!layoutedNode) {
                return node;
              }
              const offset = isTopLevel(node) ? { x: dx, y: dy } : { x: 0, y: 0 };
              const laidOut = {
                ...node,
                position: {
                  x: layoutedNode.position.x + offset.x,
                  y: layoutedNode.position.y + offset.y
                }
              };
              return resizedGroupIds.has(node.id)
                ? {
                    ...laidOut,
                    width: layoutedNode.width,
                    height: layoutedNode.height,
                    measured: layoutedNode.measured
                  }
                : laidOut;
            });

            const session = get().liveSession;
            if (session && !session.isDisposed()) {
              const positions: Record<string, XYPosition> = {};
              const layoutOps: WorkflowOperation[] = [];
              for (const node of updatedNodes) {
                if (!layoutedNodeMap.has(node.id)) continue;
                positions[node.id] = {
                  x: node.position.x,
                  y: node.position.y
                };
                if (resizedGroupIds.has(node.id)) {
                  const graphNode = reactFlowNodeToGraphNode(node);
                  layoutOps.push({
                    op: "setNodeField",
                    id: node.id,
                    field: "ui_properties",
                    value: graphNode.ui_properties
                  });
                }
              }
              if (Object.keys(positions).length > 0) {
                layoutOps.unshift({
                  op: "moveNodes",
                  positions,
                  space: "relative"
                });
              }
              if (
                layoutOps.length > 0 &&
                dispatchLiveBatch(layoutOps, { label: "Auto layout" })
              ) {
                set({ shouldFitToScreen: true });
                return;
              }
            }

            get().setNodes(updatedNodes);
            set({ shouldFitToScreen: true });
          },
          setShouldFitToScreen: (value: boolean): void => {
            set({ shouldFitToScreen: value });
          },
          setNodes: (
            nodesOrCallback:
              | Node<NodeData>[]
              | ((nodes: Node<NodeData>[]) => Node<NodeData>[])
          ): void => {
            const nextNodes = isFunction(nodesOrCallback)
              ? syncAllReactFlowNodeChromeClass(
                  nodesOrCallback(get().nodes) ?? get().nodes
                )
              : syncAllReactFlowNodeChromeClass(nodesOrCallback);
            const session = get().liveSession;
            if (session && !session.isDisposed()) {
              const nextNodeIds = new Set(nextNodes.map((n) => n.id));
              const links = pruneGraphLinks(nextNodeIds, get().links);
              const graph: Workflow["graph"] = {
                nodes: nextNodes.map(reactFlowNodeToGraphNode),
                edges: get().edges.map(reactFlowEdgeToGraphEdge),
                ...(links.length > 0 && { links })
              };
              if (
                dispatchLiveOp(
                  { op: "replaceGraph", graph },
                  { label: "Update graph" }
                )
              ) {
                return;
              }
            }
            set({ nodes: nextNodes });
            get().setWorkflowDirty(true);
          },
          setEdges: (edges: Edge[]): void => {
            const metadata = useMetadataStore.getState().metadata;
            const nodes = get().nodes;

            // Only sanitize if metadata is available and edges have actually changed
            const nextEdges =
              Object.keys(metadata).length > 0
                ? sanitizeGraph(nodes, edges, metadata).edges
                : edges;

            const session = get().liveSession;
            if (session && !session.isDisposed()) {
              const links = pruneGraphLinks(
                new Set(nodes.map((n) => n.id)),
                get().links
              );
              const graph: Workflow["graph"] = {
                nodes: nodes.map(reactFlowNodeToGraphNode),
                edges: nextEdges.map(reactFlowEdgeToGraphEdge),
                ...(links.length > 0 && { links })
              };
              if (
                dispatchLiveOp(
                  { op: "replaceGraph", graph },
                  { label: "Update edges" }
                )
              ) {
                return;
              }
            }

            set({ edges: nextEdges });
            get().setWorkflowDirty(true);
          },
          validateConnection: (
            connection: Connection,
            srcNode: Node<NodeData>,
            targetNode: Node<NodeData>
          ): boolean => {
            // Basic validation: ensure handles are provided
            if (!connection.sourceHandle || !connection.targetHandle) {
              return false;
            }

            // Control edge validation: only Agent nodes can create control edges
            if (
              connection.targetHandle === CONTROL_HANDLE_ID ||
              connection.sourceHandle === CONTROL_HANDLE_ID
            ) {
              if (!isAgentNodeType(srcNode.type)) {
                return false;
              }
              // Check for existing control connection between same source and target
              const edges = get().edges;
              const existingConnection = edges.find(
                (edge) =>
                  edge.source === connection.source &&
                  edge.target === connection.target &&
                  edge.targetHandle === CONTROL_HANDLE_ID
              );
              if (existingConnection) {
                return false;
              }
              return !wouldCreateCycle(
                edges,
                connection.source,
                connection.target
              );
            }

            const srcMetadata = srcNode.type
              ? useMetadataStore.getState().getMetadata(srcNode.type)
              : undefined;
            const targetMetadata = targetNode.type
              ? useMetadataStore.getState().getMetadata(targetNode.type)
              : undefined;

            // If either node doesn't have metadata (placeholder nodes), allow connection
            if (!srcMetadata || !targetMetadata) {
              return true;
            }

            // Check for existing connection
            const edges = get().edges;
            const existingConnection = edges.find(
              (edge) =>
                edge.source === connection.source &&
                edge.sourceHandle === connection.sourceHandle &&
                edge.target === connection.target &&
                edge.targetHandle === connection.targetHandle
            );
            if (existingConnection) {
              return false;
            }

            // Validate source handle exists
            const srcHandle = findOutputHandle(
              srcNode,
              connection.sourceHandle,
              srcMetadata
            );
            if (!srcHandle) {
              return false;
            }

            // Validate target handle exists
            const targetHandle = findInputHandle(
              targetNode,
              connection.targetHandle,
              targetMetadata
            );
            if (!targetHandle) {
              return false;
            }

            if (
              wouldCreateCycle(
                get().edges,
                connection.source,
                connection.target,
                {
                  targetHandle: connection.targetHandle,
                  nodeTypeOf: nodeTypeLookup(get().nodes)
                }
              )
            ) {
              return false;
            }

            // Validate type compatibility
            return isConnectable(srcHandle.type, targetHandle.type);
          },
          workflowJSON: (): string => {
            const workflow = get().getWorkflow();
            workflow.id = "";
            return JSON.stringify(workflow, null, 2);
          },
          createNode: (
            metadata: NodeMetadata,
            position: XYPosition,
            properties?: Record<string, unknown>
          ): Node<NodeData> => {
            const defaults: Record<string, unknown> = {};
            if (metadata.properties) {
              for (const property of metadata.properties) {
                if (property.name) {
                  defaults[property.name] = property.default;
                }
              }
            }
            if (properties) {
              for (const key in properties) {
                defaults[key] = properties[key];
              }
            }

            // Apply user's default models for empty model properties
            const withModelDefaults = applyDefaultModels(
              defaults,
              metadata.properties,
              metadata.node_type
            );
            Object.assign(defaults, withModelDefaults);

            // Generate default name for input nodes if name property exists but is empty
            const isInputNode =
              metadata.node_type.startsWith("nodetool.input.");
            if (isInputNode && "name" in defaults && !defaults.name) {
              defaults.name = generateInputNodeName(
                metadata.node_type,
                get().nodes
              );
            }

            const nodeId = get().generateNodeId();
            useResultsStore
              .getState()
              .clearResults(get().workflow.id, new Set([nodeId]));

            // Set default size for nodes that host rich previews so content
            // fills a stable box instead of driving the initial layout.
            const isPreviewNode = metadata.node_type === PREVIEW_NODE_TYPE;
            const isCompareImagesNode =
              metadata.node_type === "nodetool.compare.CompareImages";
            const isModel3DConstantNode =
              metadata.node_type === "nodetool.constant.Model3D";
            const isContentCard = isContentCardNode(metadata);
            // Agent-style content cards use {{variable}} templating, not
            // media preview — they should size like regular nodes (auto
            // height) instead of inheriting the text variant's 320×220.
            const isAgentStyle =
              metadata.node_type === "nodetool.agents.Agent" ||
              metadata.node_type === "openai.agents.RealtimeAgent" ||
              metadata.node_type === "openai.agents.LiveAgent";
            let defaultStyle: { width: number; height?: number };
            if (isPreviewNode) {
              defaultStyle = { width: 400, height: 300 };
            } else if (isCompareImagesNode) {
              defaultStyle = { width: 450, height: 350 };
            } else if (isModel3DConstantNode) {
              defaultStyle = { width: 320, height: 320 };
            } else if (isAgentStyle) {
              defaultStyle = { width: DEFAULT_NODE_WIDTH };
            } else if (metadata.node_type in BESPOKE_DEFAULT_HEIGHTS) {
              defaultStyle = {
                width: DEFAULT_NODE_WIDTH,
                height: BESPOKE_DEFAULT_HEIGHTS[metadata.node_type]
              };
            } else if (isContentCard) {
              defaultStyle = getContentCardDefaultSize(metadata);
            } else {
              defaultStyle = { width: DEFAULT_NODE_WIDTH };
            }

            const defaultTitle =
              metadata.node_type === GROUP_NODE_TYPE
                ? metadata.title || "Group"
                : undefined;

            return {
              id: nodeId,
              type: metadata.node_type,
              style: defaultStyle,
              data: {
                properties: defaults,
                collapsed: false,
                selectable: true,
                workflow_id: get().workflow.id,
                dynamic_properties: {},
                dynamic_inputs: {},
                title: defaultTitle
              },
              targetPosition: Position.Left,
              position: position
            };
          },
          selectAllNodes: (): void => {
            let changed = false;
            const nextNodes = get().nodes.map((node) => {
              if (!node.selected) {
                changed = true;
                return { ...node, selected: true };
              }
              return node;
            });
            if (changed) {
              set({ nodes: nextNodes });
            }
          },
          toggleBypass: (nodeId: string): void => {
            const existing = get().findNode(nodeId);
            if (!existing) {
              return;
            }
            const newBypassed = !existing.data.bypassed;
            if (
              dispatchLiveOp(
                {
                  op: "setDisabled",
                  ids: [nodeId],
                  disabled: newBypassed
                },
                { label: "Toggle bypass" }
              )
            ) {
              return;
            }
            set((state) => {
              const index = state.nodes.findIndex((n) => n.id === nodeId);
              if (index === -1) {
                return state;
              }
              const node = state.nodes[index];
              const newNodes = [...state.nodes];
              newNodes[index] = {
                ...node,
                className: reactFlowNodeChromeClassName({
                  ...node.data,
                  bypassed: newBypassed
                }),
                data: { ...node.data, bypassed: newBypassed }
              };
              return { nodes: newNodes };
            });
            get().setWorkflowDirty(true);
          },
          setBypass: (nodeId: string, bypassed: boolean): void => {
            if (!get().findNode(nodeId)) {
              return;
            }
            if (
              dispatchLiveOp(
                {
                  op: "setDisabled",
                  ids: [nodeId],
                  disabled: bypassed
                },
                { label: bypassed ? "Disable node" : "Enable node" }
              )
            ) {
              return;
            }
            set((state) => {
              const index = state.nodes.findIndex((n) => n.id === nodeId);
              if (index === -1) {
                return state;
              }
              const node = state.nodes[index];
              const newNodes = [...state.nodes];
              newNodes[index] = {
                ...node,
                className: reactFlowNodeChromeClassName({
                  ...node.data,
                  bypassed
                }),
                data: { ...node.data, bypassed }
              };
              return { nodes: newNodes };
            });
            get().setWorkflowDirty(true);
          },
          toggleBypassSelected: (): void => {
            // The kernel bypasses only runnable nodes, so a flagged group or
            // comment would look disabled while its contents still run.
            const isBypassable = (n: Node<NodeData>): boolean =>
              n.type !== GROUP_NODE_TYPE && n.type !== COMMENT_NODE_TYPE;
            const selectedNodes = get()
              .getSelectedNodes()
              .filter(isBypassable);
            if (selectedNodes.length === 0) {
              return;
            }

            // Determine if we should bypass or enable based on majority
            const bypassedCount = selectedNodes.filter(
              (n) => n.data.bypassed
            ).length;
            const shouldBypass = bypassedCount < selectedNodes.length / 2;

            if (
              dispatchLiveOp(
                {
                  op: "setDisabled",
                  ids: selectedNodes.map((n) => n.id),
                  disabled: shouldBypass
                },
                { label: "Toggle bypass" }
              )
            ) {
              return;
            }

            set((state) => ({
              nodes: state.nodes.map((n) =>
                n.selected && isBypassable(n)
                  ? {
                      ...n,
                      className: reactFlowNodeChromeClassName({
                        ...n.data,
                        bypassed: shouldBypass
                      }),
                      data: { ...n.data, bypassed: shouldBypass }
                    }
                  : n
              )
            }));
            get().setWorkflowDirty(true);
          },
          cleanup: () => {
            if (unsubscribeMetadata) {
              unsubscribeMetadata();
              unsubscribeMetadata = null;
            }
            get().detachLiveSession();
          },
          setViewport: (viewport: Viewport): void => {
            set({ viewport: viewport });
          },
          ...state
        };
      },
      {
        limit: undo_limit,
        equality: customEquality,
        // An undo or redo changes the graph the server holds, so it must be
        // saved like any other edit.
        onRestore: (state) => state.setWorkflowDirty(true),
        partialize: (state): PartializedNodeStore => {
          const { workflow, nodes, edges, links } = state;
          return { workflow, nodes, edges, links };
        }
      }
    )
  );
