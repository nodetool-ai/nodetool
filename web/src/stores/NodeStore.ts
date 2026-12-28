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
import {
  rebaseDocumentSnapshots,
  type DocumentMergeAdapter
} from "./documentMerge";
import { workflowMergeAdapter, type WorkflowMergeDoc } from "./workflowMerge";

type WorkflowHistoryMergeDoc = WorkflowMergeDoc & { links: GraphLink[] };

const workflowHistoryRebaseAdapter: DocumentMergeAdapter<WorkflowHistoryMergeDoc> =
  {
    collections: [
      ...workflowMergeAdapter.collections.map((collection) => ({
        ...collection,
        read: (doc: WorkflowHistoryMergeDoc) => collection.read(doc),
        write: (doc: WorkflowHistoryMergeDoc, items: unknown[]) => ({
          ...collection.write(doc, items),
          links: doc.links
        })
      })),
      {
        kind: "link",
        read: (doc) => doc.links,
        write: (doc, links) => ({ ...doc, links: links as GraphLink[] }),
        unitId: (unit) => String((unit as { id?: unknown }).id ?? ""),
        unitLabel: (unit) => {
          const link = unit as GraphLink;
          return `${link.source} → ${link.target}`;
        }
      }
    ],
    unitsTouchedByOp: workflowMergeAdapter.unitsTouchedByOp
  };
import {
  applyWorkflowDeltaToState,
  normalizeWorkflowForLive,
  type WorkflowLiveOpOptions,
  type WorkflowLiveSession
} from "./workflowLiveSession";
import { useNotificationStore } from "./NotificationStore";

const MAX_LIVE_BATCH_SIZE = 64;

type LiveDispatchOutcome = "dispatched" | "unattached" | "rejected";

function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function edgeSignature(edge: Edge): string {
  return JSON.stringify({
    source: edge.source,
    sourceHandle: edge.sourceHandle ?? null,
    target: edge.target,
    targetHandle: edge.targetHandle ?? null,
    type: edge.type ?? null,
    data: edge.data ?? null
  });
}

function linkEquals(a: GraphLink, b: GraphLink): boolean {
  return (
    a.source === b.source &&
    a.target === b.target &&
    (a.label ?? null) === (b.label ?? null) &&
    (a.kind ?? null) === (b.kind ?? null)
  );
}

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
  /** Parent coordinate space active when each `draftPositions` entry was captured. */
  draftParentIds: Record<string, string | null>;
  setDraftPositions: (positions: Record<string, XYPosition>) => void;
  commitDragPositions: (label?: string) => void;
  clearDraftPositions: () => void;
  /** Attached live WASM + OptimisticDocumentSession controller for server-backed workflows. */
  liveSession: WorkflowLiveSession | null;
  liveHistory: DocumentHistorySummary;
  liveRevision: number | null;
  liveHasPendingMutations: boolean;
  liveFailedCount: number;
  liveRecoveryError: string | null;
  setLiveRuntimeState: (state: {
    hasPendingMutations: boolean;
    failedCount: number;
    recoveryError: string | null;
  }) => void;
  hasUnsavedChanges: () => boolean;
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
  convertNodeType: (
    id: string,
    targetType: string,
    properties?: Record<string, unknown>
  ) => boolean;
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
  /**
   * Monotonic counter incremented when live-session optimistic deltas,
   * snapshots, or pending/failed/recovery runtime states change.
   */
  liveEditGeneration: number;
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
        const pendingExpandParentIds = new Set<string>();

        // Live transaction buffer (ASTRA-DOC-WEB-41): when `temporal.beginGroup()`
        // is called on an attached workflow, collect ops and flush one atomic batch
        // on the matching `endGroup()`.
        let liveGroupDepth = 0;
        let liveGroupOps: WorkflowOperation[] = [];
        let liveGroupLabel: string | undefined;
        let liveGroupOptions: WorkflowLiveOpOptions | undefined;
        let pendingSelectedNodes: Map<string, boolean> | null = null;
        let pendingSelectedEdges: Map<string, boolean> | null = null;
        let pendingGroupNodes: Node<NodeData>[] | null = null;
        let pendingGroupEdges: Edge[] | null = null;

        const applyDesiredNodeSelection = (
          desiredSelected: Map<string, boolean>
        ): void => {
          withoutHistory(() => {
            set((state) => ({
              nodes: state.nodes.map((n) => {
                const nextSel = desiredSelected.get(n.id);
                if (nextSel === undefined || Boolean(n.selected) === nextSel) {
                  return n;
                }
                return { ...n, selected: nextSel };
              })
            }));
          });
        };

        const applyDesiredEdgeSelection = (
          desiredSelected: Map<string, boolean>
        ): void => {
          withoutHistory(() => {
            set((state) => ({
              edges: state.edges.map((e) => {
                const nextSel = desiredSelected.get(e.id);
                if (nextSel === undefined || Boolean(e.selected) === nextSel) {
                  return e;
                }
                return { ...e, selected: nextSel };
              })
            }));
          });
        };

        const notifyLiveRejection = (message: string): void => {
          useNotificationStore.getState().addNotification({
            type: "error",
            alert: true,
            content: message
          });
        };

        const flushLiveChunkedOps = (
          session: WorkflowLiveSession,
          ops: readonly WorkflowOperation[],
          options?: WorkflowLiveOpOptions
        ): LiveDispatchOutcome => {
          if (ops.length === 0) {
            return "dispatched";
          }
          const chunks =
            ops.length <= MAX_LIVE_BATCH_SIZE
              ? [ops]
              : chunkArray(ops, MAX_LIVE_BATCH_SIZE);
          let anyDispatched = false;
          for (const chunk of chunks) {
            const wasReady = session.isReady();
            const result =
              chunk.length === 1
                ? session.applyOp(chunk[0], options)
                : session.applyBatch(chunk, options);
            if (!wasReady) {
              // Buffered before WASM initialized: owned by live session.
              anyDispatched = true;
              continue;
            }
            if (result?.ok) {
              anyDispatched = true;
              continue;
            }
            const message =
              result && !result.ok
                ? result.message
                : "Live edit could not be applied.";
            notifyLiveRejection(message);
            return anyDispatched ? "dispatched" : "rejected";
          }
          return "dispatched";
        };

        const dispatchLiveOp = (
          op: WorkflowOperation,
          options?: WorkflowLiveOpOptions
        ): LiveDispatchOutcome => {
          const session = get().liveSession;
          if (!session || session.isDisposed()) {
            return "unattached";
          }
          if (liveGroupDepth > 0) {
            liveGroupOps.push(op);
            if (!liveGroupLabel && options?.label) {
              liveGroupLabel = options.label;
            }
            if (!liveGroupOptions && options) {
              liveGroupOptions = options;
            }
            return "dispatched";
          }
          return flushLiveChunkedOps(session, [op], options);
        };

        const dispatchLiveBatch = (
          ops: readonly WorkflowOperation[],
          options?: WorkflowLiveOpOptions
        ): LiveDispatchOutcome => {
          const session = get().liveSession;
          if (!session || session.isDisposed()) {
            return "unattached";
          }
          if (ops.length === 0) {
            return "dispatched";
          }
          if (liveGroupDepth > 0) {
            liveGroupOps.push(...ops);
            if (!liveGroupLabel && options?.label) {
              liveGroupLabel = options.label;
            }
            if (!liveGroupOptions && options) {
              liveGroupOptions = options;
            }
            return "dispatched";
          }
          return flushLiveChunkedOps(session, ops, options);
        };

        const beginLiveGroup = (): void => {
          liveGroupDepth += 1;
        };

        const endLiveGroup = (): void => {
          if (liveGroupDepth === 0) {
            return;
          }
          liveGroupDepth -= 1;
          if (liveGroupDepth > 0) {
            return;
          }
          const collected = liveGroupOps;
          const label = liveGroupLabel;
          const options = liveGroupOptions;
          const desiredNodes = pendingSelectedNodes;
          const desiredEdges = pendingSelectedEdges;
          liveGroupOps = [];
          liveGroupLabel = undefined;
          liveGroupOptions = undefined;
          pendingSelectedNodes = null;
          pendingSelectedEdges = null;
          pendingGroupNodes = null;
          pendingGroupEdges = null;
          const session = get().liveSession;
          if (collected.length > 0 && session && !session.isDisposed()) {
            const outcome = flushLiveChunkedOps(session, collected, {
              ...options,
              ...(label !== undefined && { label })
            });
            if (outcome === "dispatched") {
              if (desiredNodes) {
                applyDesiredNodeSelection(desiredNodes);
              }
              if (desiredEdges) {
                applyDesiredEdgeSelection(desiredEdges);
              }
            }
            return;
          }
          if (desiredNodes) {
            applyDesiredNodeSelection(desiredNodes);
          }
          if (desiredEdges) {
            applyDesiredEdgeSelection(desiredEdges);
          }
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
            const nextProps = data.properties;
            const changedKeys = Object.keys(nextProps).filter(
              (key) => !isEqual(prevProps[key], nextProps[key])
            );
            const removedKeys = Object.keys(prevProps).filter(
              (key) => !(key in nextProps)
            );
            for (const key of removedKeys) {
              ops.push({
                op: "removeProperty",
                id: existing.id,
                name: key,
                storage: "data"
              });
            }
            for (const key of changedKeys) {
              const value = nextProps[key];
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
            if (changedKeys.length === 1 && removedKeys.length === 0 && ops.length === 1) {
              groupId = `prop:${existing.id}:${changedKeys[0]}`;
              label = "Edit property";
            } else if (removedKeys.length > 0 && ops.length === removedKeys.length) {
              label = "Remove property";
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

        const buildNodePatchOps = (
          prev: Node<NodeData>,
          next: Node<NodeData>
        ): WorkflowOperation[] => {
          const ops: WorkflowOperation[] = [];
          if ((prev.parentId ?? null) !== (next.parentId ?? null)) {
            ops.push({
              op: "setNodeField",
              id: next.id,
              field: "parent_id",
              value: next.parentId ?? null
            });
          }
          if (
            prev.position.x !== next.position.x ||
            prev.position.y !== next.position.y
          ) {
            ops.push({
              op: "moveNodes",
              positions: {
                [next.id]: { x: next.position.x, y: next.position.y }
              },
              space: "relative"
            });
          }
          const dataDiff: Partial<NodeData> = {};
          let hasDataDiff = false;
          if ((prev.data.title ?? "") !== (next.data.title ?? "")) {
            dataDiff.title = next.data.title;
            hasDataDiff = true;
          }
          if ((prev.data.color ?? null) !== (next.data.color ?? null)) {
            dataDiff.color = next.data.color;
            hasDataDiff = true;
          }
          if (Boolean(prev.data.bypassed) !== Boolean(next.data.bypassed)) {
            dataDiff.bypassed = next.data.bypassed;
            hasDataDiff = true;
          }
          if (!isEqual(prev.data.properties ?? {}, next.data.properties ?? {})) {
            dataDiff.properties = next.data.properties ?? {};
            hasDataDiff = true;
          }
          if (
            !isEqual(
              prev.data.dynamic_properties ?? {},
              next.data.dynamic_properties ?? {}
            )
          ) {
            dataDiff.dynamic_properties = next.data.dynamic_properties ?? {};
            hasDataDiff = true;
          }
          if (
            !isEqual(
              prev.data.dynamic_inputs ?? {},
              next.data.dynamic_inputs ?? {}
            )
          ) {
            dataDiff.dynamic_inputs = next.data.dynamic_inputs ?? {};
            hasDataDiff = true;
          }
          if (
            !isEqual(
              prev.data.dynamic_outputs ?? {},
              next.data.dynamic_outputs ?? {}
            )
          ) {
            dataDiff.dynamic_outputs = next.data.dynamic_outputs ?? {};
            hasDataDiff = true;
          }
          if (
            !isEqual(
              prev.data.dynamic_output_correlation ?? {},
              next.data.dynamic_output_correlation ?? {}
            )
          ) {
            dataDiff.dynamic_output_correlation =
              next.data.dynamic_output_correlation ?? {};
            hasDataDiff = true;
          }
          if (hasDataDiff) {
            ops.push(...buildNodeDataOps(prev, dataDiff).ops);
          }
          const prevGraph = reactFlowNodeToGraphNode(prev);
          const nextGraph = reactFlowNodeToGraphNode(next);
          const {
            position: _prevPos,
            selected: _prevSel,
            ...prevUiWithoutLocal
          } = prevGraph.ui_properties ?? {};
          const {
            position: _nextPos,
            selected: _nextSel,
            ...nextUiWithoutLocal
          } = nextGraph.ui_properties ?? {};
          if (
            !isEqual(prevUiWithoutLocal, nextUiWithoutLocal) &&
            !ops.some(
              (op) => op.op === "setNodeField" && op.field === "ui_properties"
            )
          ) {
            ops.push({
              op: "setNodeField",
              id: next.id,
              field: "ui_properties",
              value: nextGraph.ui_properties
            });
          }
          return ops;
        };

        const buildGraphDiffOps = (
          prevNodes: readonly Node<NodeData>[],
          nextNodes: readonly Node<NodeData>[],
          prevEdges: readonly Edge[],
          nextEdges: readonly Edge[]
        ): WorkflowOperation[] => {
          const ops: WorkflowOperation[] = [];
          const prevNodeById = new Map(prevNodes.map((n) => [n.id, n]));
          const nextNodeById = new Map(nextNodes.map((n) => [n.id, n]));
          const prevEdgeById = new Map(prevEdges.map((e) => [e.id, e]));
          const nextEdgeById = new Map(nextEdges.map((e) => [e.id, e]));

          const removedNodeIds: string[] = [];
          for (const prev of prevNodes) {
            if (!nextNodeById.has(prev.id)) {
              removedNodeIds.push(prev.id);
            }
          }
          if (removedNodeIds.length > 0) {
            ops.push({
              op: "removeNodes",
              ids: removedNodeIds,
              cascadeChildren: false
            });
          }

          for (const prev of prevEdges) {
            if (!nextEdgeById.has(prev.id)) {
              ops.push({ op: "removeEdge", id: prev.id });
            }
          }

          const movedPositions: Record<string, XYPosition> = {};
          const addedNodes: Node<NodeData>[] = [];
          for (const next of nextNodes) {
            const prev = prevNodeById.get(next.id);
            if (!prev) {
              addedNodes.push(next);
              continue;
            }
            if (prev.type !== next.type) {
              ops.push({
                op: "removeNodes",
                ids: [prev.id],
                cascadeChildren: false
              });
              addedNodes.push(next);
              continue;
            }
            const patchOps = buildNodePatchOps(prev, next);
            for (const op of patchOps) {
              if (op.op === "moveNodes") {
                Object.assign(movedPositions, op.positions);
              } else {
                ops.push(op);
              }
            }
          }

          // Add parents before children so parent_id references validate.
          const addedIdSet = new Set(addedNodes.map((n) => n.id));
          const orderedAdded: Node<NodeData>[] = [];
          const visited = new Set<string>();
          const pushNode = (node: Node<NodeData>): void => {
            if (visited.has(node.id)) return;
            if (node.parentId && addedIdSet.has(node.parentId)) {
              const parent = nextNodeById.get(node.parentId);
              if (parent) pushNode(parent);
            }
            visited.add(node.id);
            orderedAdded.push(node);
          };
          for (const node of addedNodes) {
            pushNode(node);
          }
          for (const node of orderedAdded) {
            ops.push({ op: "addNode", node: reactFlowNodeToGraphNode(node) });
          }

          if (Object.keys(movedPositions).length > 0) {
            ops.push({
              op: "moveNodes",
              positions: movedPositions,
              space: "relative"
            });
          }

          for (const next of nextEdges) {
            const prev = prevEdgeById.get(next.id);
            if (!prev) {
              ops.push({ op: "addEdge", edge: reactFlowEdgeToGraphEdge(next) });
            } else if (edgeSignature(prev) !== edgeSignature(next)) {
              if (
                prev.source !== next.source ||
                prev.target !== next.target ||
                (prev.sourceHandle ?? null) !== (next.sourceHandle ?? null) ||
                (prev.targetHandle ?? null) !== (next.targetHandle ?? null)
              ) {
                if (next.sourceHandle && next.targetHandle) {
                  ops.push({
                    op: "reconnectEdge",
                    id: next.id,
                    connection: {
                      source: next.source,
                      sourceHandle: next.sourceHandle,
                      target: next.target,
                      targetHandle: next.targetHandle
                    }
                  });
                }
              } else {
                ops.push({ op: "removeEdge", id: next.id });
                ops.push({
                  op: "addEdge",
                  edge: reactFlowEdgeToGraphEdge(next)
                });
              }
            }
          }

          return ops;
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

          // Connect-time type inference and exposed-input persistence are
          // computed BEFORE dispatch so everything commits in one atomic batch.
          // `setDynamicInputType` MUST precede `addEdge` because the core
          // refuses changing a dynamic input's type once connected.
          const connectOps: WorkflowOperation[] = [];
          const shouldInferDynamicType =
            isUntypedDynamicProperty && !isControlEdge && Boolean(sourceHandle);
          let inferredDynamicInputs: ReturnType<typeof normalizeDynamicSlots> | null =
            null;
          if (shouldInferDynamicType && sourceHandle) {
            const srcMetadata = useMetadataStore
              .getState()
              .getMetadata(srcNode.type || "");
            const srcHandle = srcMetadata
              ? findOutputHandle(srcNode, sourceHandle, srcMetadata)
              : undefined;
            if (srcHandle && srcHandle.type.type !== "any") {
              inferredDynamicInputs = {
                ...normalizeDynamicSlots(targetNode.data.dynamic_inputs),
                [targetHandle]: { type: srcHandle.type }
              };
              connectOps.push({
                op: "setDynamicInputType",
                id: targetNode.id,
                name: targetHandle,
                type: srcHandle.type
              });
            }
          }
          connectOps.push({
            op: "addEdge",
            edge: reactFlowEdgeToGraphEdge(newEdge)
          });
          const isMetadataHandle =
            (targetMetadata?.inline_fields ?? []).includes(targetHandle) ||
            (targetMetadata?.input_fields ?? []).includes(targetHandle);
          const nextExposedInputs =
            !isDynamicProperty &&
            !isControlEdge &&
            targetMetadata &&
            !isMetadataHandle
              ? addExposedInput(targetNode.data.exposedInputs, targetHandle)
              : targetNode.data.exposedInputs;
          if (nextExposedInputs !== targetNode.data.exposedInputs) {
            const mergedNode: Node<NodeData> = {
              ...targetNode,
              data: { ...targetNode.data, exposedInputs: nextExposedInputs }
            };
            connectOps.push({
              op: "setNodeField",
              id: targetNode.id,
              field: "ui_properties",
              value: reactFlowNodeToGraphNode(mergedNode).ui_properties
            });
          }

          const liveOutcome = dispatchLiveBatch(connectOps, {
            label: "Connect nodes"
          });
          if (liveOutcome !== "unattached") {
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

          if (inferredDynamicInputs) {
            get().updateNodeData(targetNode.id, {
              dynamic_inputs: inferredDynamicInputs
            });
          }

          if (nextExposedInputs !== targetNode.data.exposedInputs) {
            get().updateNodeData(targetNode.id, {
              exposedInputs: nextExposedInputs
            });
          }

          get().setWorkflowDirty(true);
        };

        const metadata = useMetadataStore.getState().metadata;
        const nodeTypes = useMetadataStore.getState().nodeTypes;
        const addUnknownNodeTypes =
          useMetadataStore.getState().addUnknownNodeTypes;

        // Rewrite removed node types (e.g. FormatText -> Prompt) and assign
        // stable IDs to legacy ID-less edges so canvas, WASM, and persistence
        // share one canonical graph representation.
        const normalizedWorkflow = workflow
          ? normalizeWorkflowForLive(workflow).workflow
          : undefined;
        const migratedGraph = normalizedWorkflow?.graph;
        const unsanitizedNodes =
          normalizedWorkflow && migratedGraph
            ? (migratedGraph.nodes || []).map((n: GraphNode) =>
                graphNodeToReactFlowNode(normalizedWorkflow, n)
              )
            : [];
        const unsanitizedEdges =
          normalizedWorkflow && migratedGraph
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

        // Subscribe to metadata changes to re-sanitize edges when metadata loads.
        // While a live session owns the graph, avoid deleting temporarily
        // unresolved edges from client state so unrelated edits never persist
        // their removal (ASTRA-DOC-WEB-37).
        unsubscribeMetadata = useMetadataStore.subscribe((state) => {
          const currentState = get();
          const liveSession = currentState.liveSession;
          if (liveSession && !liveSession.isDisposed()) {
            return;
          }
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
          draftParentIds: {},
          setDraftPositions: (positions: Record<string, XYPosition>): void => {
            const currentNodes = get().nodes;
            const nodeById = new Map(currentNodes.map((n) => [n.id, n]));
            const nextParents: Record<string, string | null> = {};
            const filteredPositions: Record<string, XYPosition> = {};
            for (const [id, pos] of Object.entries(positions)) {
              const node = nodeById.get(id);
              if (!node) continue;
              filteredPositions[id] = pos;
              nextParents[id] = node.parentId ?? null;
            }
            withoutHistory(() => {
              set({
                draftPositions: filteredPositions,
                draftParentIds: nextParents
              });
            });
          },
          clearDraftPositions: (): void => {
            if (
              Object.keys(get().draftPositions).length === 0 &&
              Object.keys(get().draftParentIds).length === 0
            ) {
              return;
            }
            withoutHistory(() => {
              set({ draftPositions: {}, draftParentIds: {} });
            });
          },
          commitDragPositions: (label = "Move nodes"): void => {
            const draft = get().draftPositions;
            const draftParents = get().draftParentIds;
            const currentNodes = get().nodes;
            const nodeById = new Map(currentNodes.map((n) => [n.id, n]));
            const positions: Record<string, XYPosition> = {};
            for (const [id, pos] of Object.entries(draft)) {
              const existing = nodeById.get(id);
              if (!existing) {
                // Prune nodes deleted remotely during drag (ASTRA-DOC-WEB-38).
                continue;
              }
              const currentParent = existing.parentId ?? null;
              const recordedParent =
                id in draftParents ? draftParents[id] : currentParent;
              // If the node was reparented while dragging, use its current
              // coordinate in the new parent space (ASTRA-DOC-WEB-39).
              positions[id] =
                recordedParent === currentParent
                  ? { x: pos.x, y: pos.y }
                  : { x: existing.position.x, y: existing.position.y };
            }
            const expandedGroupOps: WorkflowOperation[] = [];
            for (const groupId of pendingExpandParentIds) {
              const group = nodeById.get(groupId);
              if (group) {
                expandedGroupOps.push({
                  op: "setNodeField",
                  id: groupId,
                  field: "ui_properties",
                  value: reactFlowNodeToGraphNode(group).ui_properties
                });
              }
            }
            pendingExpandParentIds.clear();
            withoutHistory(() => {
              set({ draftPositions: {}, draftParentIds: {} });
            });
            const ops: WorkflowOperation[] = [];
            if (Object.keys(positions).length > 0) {
              ops.push({
                op: "moveNodes",
                positions,
                space: "relative"
              });
            }
            ops.push(...expandedGroupOps);
            if (ops.length === 0) {
              return;
            }
            const outcome = dispatchLiveBatch(ops, { label });
            if (outcome === "rejected") {
              // Restore surviving positions from WASM/confirmed state when available.
              const session = get().liveSession;
              const confirmed = session?.getOptimisticDoc();
              if (confirmed && session) {
                get().applyLiveSnapshot(confirmed, session.getConfirmedRevision());
              }
            }
          },
          liveSession: null,
          liveHistory: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY },
          liveRevision: null,
          liveHasPendingMutations: false,
          liveFailedCount: 0,
          liveRecoveryError: null,
          liveEditGeneration: 0,
          setLiveRuntimeState: (state): void => {
            withoutHistory(() => {
              set((prev) => {
                const changed =
                  prev.liveHasPendingMutations !== state.hasPendingMutations ||
                  prev.liveFailedCount !== state.failedCount ||
                  prev.liveRecoveryError !== state.recoveryError;
                return {
                  liveHasPendingMutations: state.hasPendingMutations,
                  liveFailedCount: state.failedCount,
                  liveRecoveryError: state.recoveryError,
                  ...(changed && {
                    liveEditGeneration: prev.liveEditGeneration + 1
                  })
                };
              });
            });
          },
          hasUnsavedChanges: (): boolean => {
            const state = get();
            const session = state.liveSession;
            if (session && !session.isDisposed()) {
              return (
                state.workflowIsDirty ||
                state.liveHasPendingMutations ||
                state.liveFailedCount > 0 ||
                state.liveRecoveryError !== null ||
                session.hasUnsavedChanges()
              );
            }
            return state.workflowIsDirty;
          },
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
                beginGroup: beginLiveGroup,
                endGroup: endLiveGroup
              });
            }
            set({
              liveSession: session,
              liveHistory: session.getHistorySummary(),
              liveRevision: session.getConfirmedRevision(),
              liveHasPendingMutations: session.hasPendingMutations(),
              liveFailedCount: session.getFailedMutations().length,
              liveRecoveryError: session.getRecoveryError()?.message ?? null
            });
          },
          detachLiveSession: (): void => {
            liveGroupDepth = 0;
            liveGroupOps = [];
            liveGroupLabel = undefined;
            liveGroupOptions = undefined;
            pendingSelectedNodes = null;
            pendingSelectedEdges = null;
            pendingGroupNodes = null;
            pendingGroupEdges = null;
            pendingExpandParentIds.clear();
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
                liveRevision: null,
                liveHasPendingMutations: false,
                liveFailedCount: 0,
                liveRecoveryError: null
              });
            }
          },
          applyLiveDelta: (delta: WorkflowDocumentDelta): void => {
            const current = get();
            let nextDraftPositions = current.draftPositions;
            let nextDraftParentIds = current.draftParentIds;
            const removedIds = delta.nodes?.removed ?? [];
            if (
              removedIds.length > 0 &&
              Object.keys(nextDraftPositions).length > 0
            ) {
              const filteredPos: Record<string, XYPosition> = {
                ...nextDraftPositions
              };
              const filteredParents: Record<string, string | null> = {
                ...nextDraftParentIds
              };
              let pruned = false;
              for (const id of removedIds) {
                if (id in filteredPos) {
                  delete filteredPos[id];
                  pruned = true;
                }
                if (id in filteredParents) {
                  delete filteredParents[id];
                  pruned = true;
                }
              }
              if (pruned) {
                nextDraftPositions = filteredPos;
                nextDraftParentIds = filteredParents;
              }
            }
            // Drop drafts whose parent changed remotely so the old parent-relative
            // coordinate is never applied or committed (ASTRA-DOC-WEB-39).
            if (
              delta.nodes?.upserted &&
              delta.nodes.upserted.length > 0 &&
              Object.keys(nextDraftPositions).length > 0
            ) {
              const existingById = new Map(
                current.nodes.map((n) => [n.id, n])
              );
              let prunedParents = false;
              let copiedPos = nextDraftPositions;
              let copiedParents = nextDraftParentIds;
              for (const rawNode of delta.nodes.upserted) {
                const id = rawNode["id"];
                if (!isString(id) || !(id in copiedPos)) continue;
                const existing = existingById.get(id);
                const incomingParent = isString(rawNode["parent_id"])
                  ? rawNode["parent_id"]
                  : null;
                const prevParent =
                  id in copiedParents
                    ? copiedParents[id]
                    : existing?.parentId ?? null;
                if (prevParent !== incomingParent) {
                  if (!prunedParents) {
                    copiedPos = { ...copiedPos };
                    copiedParents = { ...copiedParents };
                    prunedParents = true;
                  }
                  delete copiedPos[id];
                  delete copiedParents[id];
                }
              }
              if (prunedParents) {
                nextDraftPositions = copiedPos;
                nextDraftParentIds = copiedParents;
              }
            }
            const patched = applyWorkflowDeltaToState(
              {
                workflow: current.workflow,
                nodes: current.nodes,
                edges: current.edges,
                links: current.links,
                draftPositions: nextDraftPositions,
                draftParentIds: nextDraftParentIds
              },
              delta
            );
            withoutHistory(() => {
              set((prev) => ({
                workflow: patched.workflow,
                nodes: syncAllReactFlowNodeChromeClass(patched.nodes),
                edges: patched.edges,
                links: patched.links,
                liveEditGeneration: prev.liveEditGeneration + 1,
                ...(nextDraftPositions !== current.draftPositions && {
                  draftPositions: nextDraftPositions
                }),
                ...(nextDraftParentIds !== current.draftParentIds && {
                  draftParentIds: nextDraftParentIds
                })
              }));
            });
          },
          applyLiveSnapshot: (
            nextWorkflow: Workflow,
            revision: number
          ): void => {
            const normalized = normalizeWorkflowForLive(nextWorkflow).workflow;
            const migrated = normalized.graph;
            const rawNodes = (migrated?.nodes ?? []).map((n: GraphNode) =>
              graphNodeToReactFlowNode(normalized, n)
            );
            const rawEdges = (migrated?.edges ?? []).map((e: GraphEdge) =>
              graphEdgeToReactFlowEdge(e)
            );
            const currentNodesById = new Map(
              get().nodes.map((n) => [n.id, n])
            );
            const currentEdgesById = new Map(
              get().edges.map((e) => [e.id, e])
            );
            const draftPositions = get().draftPositions;
            const draftParentIds = get().draftParentIds;
            const mergedNodes = rawNodes.map((n) => {
              const prev = currentNodesById.get(n.id);
              const draftPos = draftPositions[n.id];
              const recordedParent =
                n.id in draftParentIds
                  ? draftParentIds[n.id]
                  : prev?.parentId ?? null;
              const keepDraft =
                draftPos !== undefined &&
                recordedParent === (n.parentId ?? null);
              return prev
                ? {
                    ...n,
                    selected: prev.selected,
                    dragging: prev.dragging,
                    resizing: prev.resizing,
                    measured: prev.measured,
                    position: keepDraft ? draftPos : n.position
                  }
                : keepDraft
                  ? { ...n, position: draftPos }
                  : n;
            });
            const mergedEdges = rawEdges.map((e) => {
              const prev = currentEdgesById.get(e.id);
              return prev ? { ...e, selected: prev.selected } : e;
            });
            const meta = useMetadataStore.getState().metadata;
            const { nodes: nextSanitizedNodes, edges: nextSanitizedEdges } =
              sanitizeGraph(mergedNodes, mergedEdges, meta);
            const nextLinks = pruneGraphLinks(
              new Set(nextSanitizedNodes.map((n) => n.id)),
              migrated?.links ?? []
            );
            const prevWorkflow = get().workflow;
            const mergedWorkflow: WorkflowAttributes = {
              ...prevWorkflow,
              ...normalized
            };
            withoutHistory(() => {
              set((prev) => ({
                workflow: mergedWorkflow,
                nodes: syncAllReactFlowNodeChromeClass(nextSanitizedNodes),
                edges: nextSanitizedEdges,
                links: nextLinks,
                liveRevision: revision,
                liveEditGeneration: prev.liveEditGeneration + 1
              }));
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
              const outcome = dispatchLiveOp(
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
              );
              if (outcome !== "unattached") {
                return outcome === "dispatched" ? result.value.link : null;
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
            const currentById = new Map(currentLinks.map((l) => [l.id, l]));
            const nextById = new Map(pruned.map((l) => [l.id, l]));
            const linkOps: WorkflowOperation[] = [];
            for (const link of currentLinks) {
              const next = nextById.get(link.id);
              if (!next) {
                linkOps.push({ op: "removeLink", id: link.id });
              } else if (!linkEquals(link, next)) {
                // Content changed under an existing ID (ASTRA-DOC-WEB-43).
                linkOps.push({ op: "removeLink", id: link.id });
                linkOps.push({
                  op: "addLink",
                  link: {
                    id: next.id,
                    source: next.source,
                    target: next.target,
                    label: next.label ?? null,
                    kind: next.kind ?? null
                  }
                });
              }
            }
            for (const link of pruned) {
              if (!currentById.has(link.id)) {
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
            const session = get().liveSession;
            if (session && !session.isDisposed()) {
              if (linkOps.length > 0) {
                dispatchLiveBatch(linkOps, { label: "Update links" });
              }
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
            const currentNodeById = new Map(currentNodes.map((n) => [n.id, n]));
            const autoExpandedGroupIds = new Set<string>();
            const hasDragOrDraft =
              Object.keys(get().draftPositions).length > 0 ||
              changes.some((c) => c.type === "position" && c.dragging !== undefined);

            const filteredChanges = changes.filter((change) => {
              if (change.type === "select" && change.selected) {
                if (!lazyNodeMap) {
                  lazyNodeMap = currentNodeById;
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
                } else if (
                  hasLiveSession &&
                  hasDragOrDraft &&
                  change.position
                ) {
                  const targetNode = currentNodeById.get(change.id);
                  if (
                    targetNode &&
                    (targetNode.type === GROUP_NODE_TYPE ||
                      targetNode.data?.originalType === GROUP_NODE_TYPE)
                  ) {
                    // Compensating position emitted by ReactFlow automatic parent expansion.
                    dragActiveUpdates[change.id] = {
                      x: change.position.x,
                      y: change.position.y
                    };
                    autoExpandedGroupIds.add(change.id);
                  }
                }
              } else if (change.type === "dimensions") {
                if ("resizing" in change && change.resizing === true) {
                  resizingNodeIds.add(change.id);
                } else if (
                  "resizing" in change &&
                  change.resizing === false &&
                  resizingNodeIds.has(change.id)
                ) {
                  resizingNodeIds.delete(change.id);
                  resizeEndedIds.push(change.id);
                } else if (
                  hasLiveSession &&
                  "setAttributes" in change &&
                  change.setAttributes === true &&
                  change.dimensions
                ) {
                  // ReactFlow expandParent emits setAttributes: true dimensions
                  // without resizing: true/false (ASTRA-DOC-WEB-40).
                  const targetNode = currentNodeById.get(change.id);
                  if (
                    targetNode &&
                    (targetNode.type === GROUP_NODE_TYPE ||
                      targetNode.data?.originalType === GROUP_NODE_TYPE)
                  ) {
                    const prevW = targetNode.width ?? targetNode.measured?.width;
                    const prevH = targetNode.height ?? targetNode.measured?.height;
                    if (
                      prevW !== change.dimensions.width ||
                      prevH !== change.dimensions.height
                    ) {
                      autoExpandedGroupIds.add(change.id);
                    }
                  }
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
            const nextNodeById = new Map(nodes.map((n) => [n.id, n]));

            for (const groupId of autoExpandedGroupIds) {
              pendingExpandParentIds.add(groupId);
            }

            // Track 60–120 FPS interactive drag overlay in `draftPositions`
            // with zero RPCs and zero DocumentHandle mutations until pointer-up.
            const hasDragActive = Object.keys(dragActiveUpdates).length > 0;
            if (hasDragActive && dragEndedIds.length === 0) {
              const nextDraft: Record<string, XYPosition> = {
                ...get().draftPositions,
                ...dragActiveUpdates
              };
              const nextDraftParents: Record<string, string | null> = {
                ...get().draftParentIds
              };
              for (const id of Object.keys(dragActiveUpdates)) {
                const n = nextNodeById.get(id) ?? currentNodeById.get(id);
                if (n) {
                  nextDraftParents[id] = n.parentId ?? null;
                }
              }
              if (hasLiveSession) {
                withoutHistory(() => {
                  set({
                    nodes,
                    draftPositions: nextDraft,
                    draftParentIds: nextDraftParents
                  });
                });
              } else {
                set({
                  nodes,
                  draftPositions: nextDraft,
                  draftParentIds: nextDraftParents
                });
              }
            } else if (dragEndedIds.length > 0) {
              const combinedDraft: Record<string, XYPosition> = {
                ...get().draftPositions,
                ...dragActiveUpdates
              };
              const combinedParents: Record<string, string | null> = {
                ...get().draftParentIds
              };
              // Ensure every ended node ID carries its final ReactFlow position.
              for (const id of dragEndedIds) {
                const endedNode = nextNodeById.get(id);
                if (!combinedDraft[id] && endedNode) {
                  combinedDraft[id] = {
                    x: endedNode.position.x,
                    y: endedNode.position.y
                  };
                }
                if (endedNode && !(id in combinedParents)) {
                  combinedParents[id] = endedNode.parentId ?? null;
                }
              }
              if (hasLiveSession) {
                // Intersect with existing nodes and honor current parent space
                // (ASTRA-DOC-WEB-38 / ASTRA-DOC-WEB-39).
                const finalPositions: Record<string, XYPosition> = {};
                for (const [id, pos] of Object.entries(combinedDraft)) {
                  const existing = nextNodeById.get(id);
                  if (!existing) continue;
                  const currentParent = existing.parentId ?? null;
                  const recordedParent =
                    id in combinedParents ? combinedParents[id] : currentParent;
                  finalPositions[id] =
                    recordedParent === currentParent
                      ? pos
                      : { x: existing.position.x, y: existing.position.y };
                }
                const expandedOps: WorkflowOperation[] = [];
                for (const groupId of pendingExpandParentIds) {
                  const group = nextNodeById.get(groupId);
                  if (group) {
                    expandedOps.push({
                      op: "setNodeField",
                      id: groupId,
                      field: "ui_properties",
                      value: reactFlowNodeToGraphNode(group).ui_properties
                    });
                  }
                }
                pendingExpandParentIds.clear();
                withoutHistory(() => {
                  set({ nodes, draftPositions: {}, draftParentIds: {} });
                });
                const moveAndExpandOps: WorkflowOperation[] = [];
                if (Object.keys(finalPositions).length > 0) {
                  moveAndExpandOps.push({
                    op: "moveNodes",
                    positions: finalPositions,
                    space: "relative"
                  });
                }
                moveAndExpandOps.push(...expandedOps);
                if (moveAndExpandOps.length > 0) {
                  const outcome = dispatchLiveBatch(moveAndExpandOps, {
                    label: "Move nodes"
                  });
                  if (outcome === "rejected") {
                    const session = get().liveSession;
                    const doc = session?.getOptimisticDoc();
                    if (doc && session) {
                      get().applyLiveSnapshot(
                        doc,
                        session.getConfirmedRevision()
                      );
                    }
                  }
                }
              } else {
                set({ nodes, draftPositions: {}, draftParentIds: {} });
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

            if (
              hasLiveSession &&
              dragEndedIds.length === 0 &&
              Object.keys(dragActiveUpdates).length === 0 &&
              pendingExpandParentIds.size > 0
            ) {
              const expandOps: WorkflowOperation[] = [];
              for (const groupId of pendingExpandParentIds) {
                const group = nextNodeById.get(groupId);
                if (group) {
                  expandOps.push({
                    op: "setNodeField",
                    id: groupId,
                    field: "ui_properties",
                    value: reactFlowNodeToGraphNode(group).ui_properties
                  });
                }
              }
              pendingExpandParentIds.clear();
              if (expandOps.length > 0) {
                dispatchLiveBatch(expandOps, { label: "Resize group" });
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
                  ) !== "unattached"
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
              ) !== "unattached"
            ) {
              return;
            }
            set({
              nodes: [...get().nodes, syncReactFlowNodeChromeClass(newNode)]
            });
            get().setWorkflowDirty(true);
          },
          convertNodeType: (
            id: string,
            targetType: string,
            properties?: Record<string, unknown>
          ): boolean => {
            const existing = get().findNode(id);
            if (!existing) {
              return false;
            }
            const nextProperties = properties
              ? { ...properties }
              : { ...(existing.data.properties ?? {}) };
            const convertedNode: Node<NodeData> = {
              ...existing,
              type: targetType,
              data: {
                ...existing.data,
                properties: nextProperties
              }
            };
            const targetMeta = useMetadataStore
              .getState()
              .getMetadata(targetType);
            const nodeMap = new Map(get().nodes.map((n) => [n.id, n]));
            nodeMap.set(id, convertedNode);
            const metadata = useMetadataStore.getState().metadata;
            const compatibleEdges = get()
              .edges.filter(
                (edge) =>
                  (edge.source === id || edge.target === id) &&
                  (!targetMeta || isValidEdge(edge, nodeMap, metadata))
              )
              .map(reactFlowEdgeToGraphEdge);

            const session = get().liveSession;
            if (session && !session.isDisposed()) {
              const ops: WorkflowOperation[] = [
                {
                  op: "removeNodes",
                  ids: [id],
                  cascadeChildren: false
                },
                {
                  op: "addNode",
                  node: reactFlowNodeToGraphNode(convertedNode)
                },
                ...compatibleEdges.map(
                  (edge): WorkflowOperation => ({ op: "addEdge", edge })
                )
              ];
              return (
                dispatchLiveBatch(ops, { label: "Convert node type" }) ===
                "dispatched"
              );
            }

            set((state) => ({
              nodes: state.nodes.map((n) =>
                n.id === id
                  ? {
                      ...convertedNode,
                      className: reactFlowNodeChromeClassName(
                        convertedNode.data
                      )
                    }
                  : n
              ),
              edges: state.edges.filter((edge) => {
                if (edge.source !== id && edge.target !== id) {
                  return true;
                }
                return !targetMeta || isValidEdge(edge, nodeMap, metadata);
              })
            }));
            get().setWorkflowDirty(true);
            return true;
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
                // Type conversion requires an atomic replace of the node +
                // compatible edges (ASTRA-DOC-WEB-6).
                if (nodeUpdate.type && nodeUpdate.type !== existing.type) {
                  get().convertNodeType(
                    id,
                    nodeUpdate.type,
                    nodeUpdate.data?.properties
                  );
                  return;
                }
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
                if (ops.length > 0) {
                  const outcome = dispatchLiveBatch(ops, {
                    label,
                    groupId: ops.length === 1 ? groupId : undefined
                  });
                  if (
                    outcome === "dispatched" &&
                    ("parentId" in nodeUpdate || "position" in nodeUpdate)
                  ) {
                    // Keep active drag draft parent coordinates aligned on reparent.
                    const draft = get().draftPositions;
                    if (id in draft) {
                      const nextDraft = { ...draft };
                      const nextParents = { ...get().draftParentIds };
                      if ("parentId" in nodeUpdate) {
                        nextParents[id] = nodeUpdate.parentId ?? null;
                      }
                      if (nodeUpdate.position) {
                        nextDraft[id] = {
                          x: nodeUpdate.position.x,
                          y: nodeUpdate.position.y
                        };
                      }
                      withoutHistory(() => {
                        set({
                          draftPositions: nextDraft,
                          draftParentIds: nextParents
                        });
                      });
                    }
                  }
                  if (outcome !== "unattached") {
                    if ("selected" in nodeUpdate) {
                      withoutHistory(() => {
                        set((state) => ({
                          nodes: state.nodes.map((n) =>
                            n.id === id
                              ? { ...n, selected: nodeUpdate.selected }
                              : n
                          )
                        }));
                      });
                    }
                    return;
                  }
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
                  dispatchLiveBatch(ops, { label, groupId }) !== "unattached"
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
                }) !== "unattached"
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
                dispatchLiveBatch(ops, { label: "Update properties" }) !==
                  "unattached"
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
              ) !== "unattached"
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
              if (ops.length > 0) {
                const outcome = dispatchLiveBatch(ops, {
                  label: "Delete connections"
                });
                if (outcome === "dispatched") {
                  const nextSelectedLinks = selectedLinkIds.filter(
                    (id) => !idSet.has(id)
                  );
                  if (nextSelectedLinks.length !== selectedLinkIds.length) {
                    withoutHistory(() => {
                      set({ selectedLinkIds: nextSelectedLinks });
                    });
                  }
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
              ) !== "unattached"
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
              ) !== "unattached"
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
                dispatchLiveBatch(ops, { label: "Update edge handle" }) !==
                  "unattached"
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
            const nextLinks = pruneGraphLinks(
              new Set(nodes.map((node) => node.id)),
              links ?? current.links
            );
            const before: WorkflowHistoryMergeDoc = {
              nodes: current.nodes,
              edges: current.edges,
              links: current.links
            };
            const after: WorkflowHistoryMergeDoc = {
              nodes,
              edges,
              links: nextLinks
            };
            const temporalState = temporalApi?.getState();
            if (temporalApi && temporalState) {
              const rebaseGraphs = (
                snapshots: readonly PartializedNodeStore[]
              ): PartializedNodeStore[] => {
                const rebased = rebaseDocumentSnapshots(
                  snapshots.map((snapshot) => ({
                    nodes: snapshot.nodes,
                    edges: snapshot.edges,
                    links: snapshot.links ?? []
                  })),
                  before,
                  after,
                  workflowHistoryRebaseAdapter
                );
                return snapshots.map((snapshot, index) => {
                  const graph = rebased[index];
                  if (!graph) return snapshot;
                  // A user may have deleted an edge while an external write
                  // removed one of its endpoint nodes. The edge is absent
                  // from the current before/after delta, but older history
                  // can still contain it. Preserve the graph invariant in
                  // every rebased checkpoint.
                  // SAFETY: the workflow adapter preserves ReactFlow node,
                  // edge, and link values while the generic merge engine
                  // exposes them as unknown units.
                  const typedGraph = graph as unknown as Pick<
                    PartializedNodeStore,
                    "nodes" | "edges" | "links"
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
                    links: pruneGraphLinks(nodeIds, typedGraph.links ?? []),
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
                links: nextLinks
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
                dispatchLiveBatch(layoutOps, { label: "Auto layout" }) !==
                  "unattached"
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
            const prevNodes = pendingGroupNodes ?? get().nodes;
            const nextNodes = isFunction(nodesOrCallback)
              ? syncAllReactFlowNodeChromeClass(
                  nodesOrCallback(prevNodes) ?? prevNodes
                )
              : syncAllReactFlowNodeChromeClass(nodesOrCallback);
            const session = get().liveSession;
            if (session && !session.isDisposed()) {
              // Generate targeted ops against the current graph instead of
              // submitting a stale whole-graph replaceGraph (ASTRA-DOC-WEB-1).
              const currentEdges = pendingGroupEdges ?? get().edges;
              const ops = buildGraphDiffOps(
                prevNodes,
                nextNodes,
                currentEdges,
                currentEdges
              );
              const selectionChanged =
                nextNodes.length !== prevNodes.length ||
                nextNodes.some((n, i) => n.selected !== prevNodes[i]?.selected);
              const outcome =
                ops.length > 0
                  ? dispatchLiveBatch(ops, { label: "Update nodes" })
                  : "dispatched";
              if (outcome === "dispatched") {
                if (liveGroupDepth > 0) {
                  pendingGroupNodes = nextNodes;
                }
                if (selectionChanged) {
                  const desiredSelected = new Map(
                    nextNodes.map((n) => [n.id, Boolean(n.selected)])
                  );
                  if (liveGroupDepth > 0) {
                    pendingSelectedNodes = desiredSelected;
                  } else {
                    applyDesiredNodeSelection(desiredSelected);
                  }
                }
              }
              return;
            }
            set({ nodes: nextNodes });
            get().setWorkflowDirty(true);
          },
          setEdges: (edges: Edge[]): void => {
            const metadata = useMetadataStore.getState().metadata;
            const nodes = pendingGroupNodes ?? get().nodes;
            const prevEdges = pendingGroupEdges ?? get().edges;

            // Only sanitize if metadata is available and edges have actually changed
            const nextEdges =
              Object.keys(metadata).length > 0
                ? sanitizeGraph(nodes, edges, metadata).edges
                : edges;

            const session = get().liveSession;
            if (session && !session.isDisposed()) {
              const ops = buildGraphDiffOps(nodes, nodes, prevEdges, nextEdges);
              const selectionChanged =
                nextEdges.length !== prevEdges.length ||
                nextEdges.some((e, i) => e.selected !== prevEdges[i]?.selected);
              const outcome =
                ops.length > 0
                  ? dispatchLiveBatch(ops, { label: "Update edges" })
                  : "dispatched";
              if (outcome === "dispatched") {
                if (liveGroupDepth > 0) {
                  pendingGroupEdges = nextEdges;
                }
                if (selectionChanged) {
                  const desiredSelected = new Map(
                    nextEdges.map((e) => [e.id, Boolean(e.selected)])
                  );
                  if (liveGroupDepth > 0) {
                    pendingSelectedEdges = desiredSelected;
                  } else {
                    applyDesiredEdgeSelection(desiredSelected);
                  }
                }
              }
              return;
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
              ) !== "unattached"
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
              ) !== "unattached"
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
              ) !== "unattached"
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
