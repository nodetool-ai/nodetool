// Store creation for workflow management, kept separate from the React context
// so Fast Refresh keeps working.

import { create, StoreApi, UseBoundStore } from "zustand";
import { NodeStore, NodeStoreState, createNodeStore } from "./NodeStore";
import {
  Workflow,
  WorkflowAttributes,
  WorkflowList,
  WorkflowRequest
} from "./ApiTypes";
import { trpcClient } from "../trpc/client";
import { debounce, omit } from "../utils/lodashAlternatives";
import { createErrorMessage } from "../utils/errorHandling";
import { fetchLiveFalPricing } from "../utils/fetchLiveFalPricing";
import { fetchLiveKiePricing } from "../utils/fetchLiveKiePricing";
import useMetadataStore from "./MetadataStore";
import { QueryClient } from "@tanstack/react-query";
import {
  fetchWorkflowById,
  workflowQueryKey
} from "../serverState/useWorkflow";
import {
  subscribeToWorkflowUpdates,
  unsubscribeFromWorkflowUpdates
} from "./workflowUpdates";
import {
  disposeWorkflowRunnerStore,
  getWorkflowRunnerStore
} from "./WorkflowRunner";
import {
  startRunReconciliation,
  stopRunReconciliation
} from "./runReconciliation";
import {
  disposeAppRuntimeStore,
  workflowInstanceId
} from "../components/appbuilder/runtime/appRuntimeStore";
import useResultsStore from "./ResultsStore";
import useErrorStore from "./ErrorStore";
import useStatusStore from "./StatusStore";
import useExecutionTimeStore from "./ExecutionTimeStore";
import usePropertyValidationStore from "./PropertyValidationStore";
import useWorkflowRunsStore from "./WorkflowRunsStore";
import { useFavoriteWorkflowsStore } from "./FavoriteWorkflowsStore";
import { useWorkflowAssetStore } from "./WorkflowAssetStore";
import { useSubgraphTabsStore } from "./SubgraphTabsStore";
import { setWorkflowResourceReloader } from "./resourceChangeHandler";
import { shouldApplyWorkflowRefresh } from "./workflowRefreshPolicy";
import { isRecord, isString } from "../utils/typePredicates";
import {
  addGraphLink,
  mergeGraphLinks,
  pruneGraphLinks,
  type DocumentOp,
  type GraphLink,
  type WorkflowOperation
} from "@nodetool-ai/protocol";
import { mergeWorkflowDocuments } from "./workflowMerge";
import {
  createWorkflowLiveSession,
  type DocumentsLiveTrpcClient
} from "./workflowLiveSession";
import { useNotificationStore } from "./NotificationStore";
import { requestConfirm } from "./ConfirmStore";
import { requestFitNode } from "../hooks/useFitNodeEvent";
import { graphNodeToReactFlowNode } from "./graphNodeToReactFlowNode";
import { graphEdgeToReactFlowEdge } from "./graphEdgeToReactFlowEdge";
import { reactFlowNodeToGraphNode } from "./reactFlowNodeToGraphNode";
import { reactFlowNodeChromeClassName } from "../utils/reactFlowNodeChromeClassName";
import { normalizeDynamicSlots } from "../utils/dynamicSlots";
import { findInputHandle } from "../utils/handleUtils";
import { isCollectType } from "../utils/TypeHandler";
import { orderParentsFirst } from "../core/workflow/graphMapping";
import { reportDocumentConflicts } from "./documentConflictReporter";
import { noteWorkflowCreatedHere } from "./workflowsCreatedHere";
import { trackProductEvent } from "../lib/analytics";
import { editingInstanceFor } from "../lib/editingInstance";
import type { Node, Edge } from "@xyflow/react";
import type { NodeData } from "./NodeData";

export type BufferedWorkflowInitAction =
  | {
      readonly kind: "op";
      readonly op: WorkflowOperation;
      readonly options?: { readonly label?: string };
    }
  | {
      readonly kind: "batch";
      readonly ops: readonly WorkflowOperation[];
      readonly options?: { readonly label?: string };
    }
  | {
      readonly kind: "undo";
      readonly allowCrossUserUndo?: boolean;
    }
  | {
      readonly kind: "redo";
    }
  | {
      readonly kind: "remote";
      readonly event: unknown;
    };

export interface BufferedWorkflowReplayFailure {
  readonly index: number;
  readonly kind: BufferedWorkflowInitAction["kind"];
  readonly label: string;
  readonly ops: readonly WorkflowOperation[];
  readonly reason: string;
}

export interface BufferedWorkflowReplayResult {
  readonly appliedCount: number;
  readonly failed: readonly BufferedWorkflowReplayFailure[];
}

interface FallbackGraphState {
  workflow: WorkflowAttributes;
  nodes: Node<NodeData>[];
  edges: Edge[];
  links: GraphLink[];
}

function generateFallbackHexId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().replace(/-/g, "");
  }
  return `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`.padEnd(32, "0").slice(0, 32);
}

function absoluteNodePosition(
  node: Node<NodeData>,
  byId: ReadonlyMap<string, Node<NodeData>>
): { x: number; y: number } {
  let x = node.position.x;
  let y = node.position.y;
  let parentId = node.parentId;
  const visited = new Set<string>([node.id]);
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) break;
    x += parent.position.x;
    y += parent.position.y;
    parentId = parent.parentId;
  }
  return { x, y };
}

function applyWorkflowOpToFallbackState(
  state: FallbackGraphState,
  op: WorkflowOperation
): { readonly ok: true; readonly next: FallbackGraphState } | { readonly ok: false; readonly reason: string } {
  const findNodeIndex = (id: string): number =>
    state.nodes.findIndex((node) => node.id === id);

  switch (op.op) {
    case "setProperty": {
      const idx = findNodeIndex(op.id);
      if (idx === -1) {
        return { ok: false, reason: `node "${op.id}" not found` };
      }
      const target = state.nodes[idx]!;
      const nextNodes = state.nodes.slice();
      if (op.storage === "dynamic_properties") {
        nextNodes[idx] = {
          ...target,
          data: {
            ...target.data,
            dynamic_properties: {
              ...(target.data.dynamic_properties ?? {}),
              [op.name]: op.value
            }
          }
        };
      } else {
        nextNodes[idx] = {
          ...target,
          data: {
            ...target.data,
            workflow_id: state.workflow.id,
            properties: {
              ...(target.data.properties ?? {}),
              [op.name]: op.value
            }
          }
        };
      }
      return { ok: true, next: { ...state, nodes: nextNodes } };
    }
    case "removeProperty": {
      const idx = findNodeIndex(op.id);
      if (idx === -1) {
        return { ok: false, reason: `node "${op.id}" not found` };
      }
      const target = state.nodes[idx]!;
      const nextNodes = state.nodes.slice();
      if (op.storage === "dynamic_properties") {
        const nextDyn = { ...(target.data.dynamic_properties ?? {}) };
        delete nextDyn[op.name];
        nextNodes[idx] = {
          ...target,
          data: { ...target.data, dynamic_properties: nextDyn }
        };
      } else {
        const nextProps = { ...(target.data.properties ?? {}) };
        delete nextProps[op.name];
        nextNodes[idx] = {
          ...target,
          data: { ...target.data, properties: nextProps }
        };
      }
      return { ok: true, next: { ...state, nodes: nextNodes } };
    }
    case "renameNode": {
      const idx = findNodeIndex(op.id);
      if (idx === -1) {
        return { ok: false, reason: `node "${op.id}" not found` };
      }
      const target = state.nodes[idx]!;
      const nextNodes = state.nodes.slice();
      nextNodes[idx] = {
        ...target,
        data: { ...target.data, title: op.title }
      };
      return { ok: true, next: { ...state, nodes: nextNodes } };
    }
    case "setDisabled": {
      const targetIds = new Set(op.ids);
      const existingIds = new Set(state.nodes.map((node) => node.id));
      for (const id of targetIds) {
        if (!existingIds.has(id)) {
          return { ok: false, reason: `node "${id}" not found` };
        }
      }
      const nextNodes = state.nodes.map((node) =>
        targetIds.has(node.id)
          ? {
              ...node,
              className: reactFlowNodeChromeClassName({
                ...node.data,
                bypassed: op.disabled
              }),
              data: { ...node.data, bypassed: op.disabled }
            }
          : node
      );
      return { ok: true, next: { ...state, nodes: nextNodes } };
    }
    case "moveNodes": {
      const byId = new Map(state.nodes.map((node) => [node.id, node]));
      for (const id of Object.keys(op.positions)) {
        if (!byId.has(id)) {
          return { ok: false, reason: `node "${id}" not found` };
        }
      }
      const isAbsolute = op.space === "absolute";
      const nextNodes = state.nodes.map((node) => {
        const pos = op.positions[node.id];
        if (!pos) return node;
        if (isAbsolute && node.parentId) {
          const parent = byId.get(node.parentId);
          if (parent) {
            const parentAbs = absoluteNodePosition(parent, byId);
            return {
              ...node,
              position: { x: pos.x - parentAbs.x, y: pos.y - parentAbs.y }
            };
          }
        }
        return { ...node, position: { x: pos.x, y: pos.y } };
      });
      return { ok: true, next: { ...state, nodes: nextNodes } };
    }
    case "setComment": {
      const idx = findNodeIndex(op.id);
      if (idx === -1) {
        return { ok: false, reason: `node "${op.id}" not found` };
      }
      const target = state.nodes[idx]!;
      const nextNodes = state.nodes.slice();
      nextNodes[idx] = {
        ...target,
        data: {
          ...target.data,
          properties: {
            ...(target.data.properties ?? {}),
            comment: op.value
          }
        }
      };
      return { ok: true, next: { ...state, nodes: nextNodes } };
    }
    case "setCommentColor":
    case "setGroupColor": {
      const idx = findNodeIndex(op.id);
      if (idx === -1) {
        return { ok: false, reason: `node "${op.id}" not found` };
      }
      const target = state.nodes[idx]!;
      const nextNodes = state.nodes.slice();
      nextNodes[idx] = {
        ...target,
        data: {
          ...target.data,
          color: op.value ?? undefined
        }
      };
      return { ok: true, next: { ...state, nodes: nextNodes } };
    }
    case "patchChatData": {
      const idx = findNodeIndex(op.id);
      if (idx === -1) {
        return { ok: false, reason: `node "${op.id}" not found` };
      }
      const target = state.nodes[idx]!;
      const nextNodes = state.nodes.slice();
      nextNodes[idx] = {
        ...target,
        data: {
          ...target.data,
          properties: {
            ...(target.data.properties ?? {}),
            ...op.data
          }
        }
      };
      return { ok: true, next: { ...state, nodes: nextNodes } };
    }
    case "setNodeField": {
      const idx = findNodeIndex(op.id);
      if (idx === -1) {
        return { ok: false, reason: `node "${op.id}" not found` };
      }
      const target = state.nodes[idx]!;
      const nextNodes = state.nodes.slice();
      switch (op.field) {
        case "parent_id":
          nextNodes[idx] = {
            ...target,
            parentId: isString(op.value) && op.value.length > 0 ? op.value : undefined
          };
          return {
            ok: true,
            next: { ...state, nodes: orderParentsFirst(nextNodes) }
          };
        case "dynamic_properties":
          if (!isRecord(op.value)) {
            return { ok: false, reason: "invalid dynamic_properties payload" };
          }
          nextNodes[idx] = {
            ...target,
            data: { ...target.data, dynamic_properties: { ...op.value } }
          };
          return { ok: true, next: { ...state, nodes: nextNodes } };
        case "dynamic_inputs":
          if (!isRecord(op.value)) {
            return { ok: false, reason: "invalid dynamic_inputs payload" };
          }
          nextNodes[idx] = {
            ...target,
            data: {
              ...target.data,
              dynamic_inputs: normalizeDynamicSlots(
                op.value as Parameters<typeof normalizeDynamicSlots>[0]
              )
            }
          };
          return { ok: true, next: { ...state, nodes: nextNodes } };
        case "dynamic_outputs":
          if (!isRecord(op.value)) {
            return { ok: false, reason: "invalid dynamic_outputs payload" };
          }
          nextNodes[idx] = {
            ...target,
            data: {
              ...target.data,
              dynamic_outputs: op.value as NodeData["dynamic_outputs"]
            }
          };
          return { ok: true, next: { ...state, nodes: nextNodes } };
        case "dynamic_output_correlation":
          if (!isRecord(op.value)) {
            return {
              ok: false,
              reason: "invalid dynamic_output_correlation payload"
            };
          }
          nextNodes[idx] = {
            ...target,
            data: {
              ...target.data,
              dynamic_output_correlation:
                op.value as NodeData["dynamic_output_correlation"]
            }
          };
          return { ok: true, next: { ...state, nodes: nextNodes } };
        case "ui_properties": {
          const graphNode = reactFlowNodeToGraphNode(target);
          const rebuilt = graphNodeToReactFlowNode(state.workflow, {
            ...graphNode,
            ui_properties: (isRecord(op.value) ? op.value : undefined) as typeof graphNode.ui_properties
          });
          nextNodes[idx] = {
            ...rebuilt,
            selected: target.selected
          };
          return { ok: true, next: { ...state, nodes: nextNodes } };
        }
        default:
          return { ok: false, reason: `unsupported node field "${String(op.field)}"` };
      }
    }
    case "addNode": {
      const nodeId = op.node.id ?? generateFallbackHexId();
      if (findNodeIndex(nodeId) !== -1) {
        return { ok: false, reason: `node "${nodeId}" already exists` };
      }
      const created = graphNodeToReactFlowNode(state.workflow, {
        ...(op.node as Parameters<typeof graphNodeToReactFlowNode>[1]),
        id: nodeId
      });
      return {
        ok: true,
        next: {
          ...state,
          nodes: orderParentsFirst([...state.nodes, created])
        }
      };
    }
    case "removeNodes": {
      const byId = new Map(state.nodes.map((node) => [node.id, node]));
      const toRemove = new Set(op.ids);
      if (op.cascadeChildren !== false) {
        let grew = true;
        while (grew) {
          grew = false;
          for (const node of state.nodes) {
            if (node.parentId && toRemove.has(node.parentId) && !toRemove.has(node.id)) {
              toRemove.add(node.id);
              grew = true;
            }
          }
        }
      }
      const nextNodes = state.nodes
        .filter((node) => !toRemove.has(node.id))
        .map((node) => {
          if (node.parentId && toRemove.has(node.parentId)) {
            return {
              ...node,
              parentId: undefined,
              position: absoluteNodePosition(node, byId)
            };
          }
          return node;
        });
      const survivingIds = new Set(nextNodes.map((node) => node.id));
      const nextEdges = state.edges.filter(
        (edge) => survivingIds.has(edge.source) && survivingIds.has(edge.target)
      );
      const nextLinks = pruneGraphLinks(survivingIds, state.links);
      return {
        ok: true,
        next: {
          ...state,
          nodes: nextNodes,
          edges: nextEdges,
          links: nextLinks
        }
      };
    }
    case "setDynamicInputType": {
      const idx = findNodeIndex(op.id);
      if (idx === -1) {
        return { ok: false, reason: `node "${op.id}" not found` };
      }
      const target = state.nodes[idx]!;
      const existingSlots = normalizeDynamicSlots(target.data.dynamic_inputs);
      const existingSlot = existingSlots[op.name];
      const nextSlots = normalizeDynamicSlots({
        ...existingSlots,
        [op.name]: {
          ...(existingSlot ?? {}),
          type: op.type
        }
      });
      const nextNodes = state.nodes.slice();
      nextNodes[idx] = {
        ...target,
        data: {
          ...target.data,
          dynamic_inputs: nextSlots
        }
      };
      return { ok: true, next: { ...state, nodes: nextNodes } };
    }
    case "addEdge": {
      const nodeIds = new Set(state.nodes.map((node) => node.id));
      if (!nodeIds.has(op.edge.source) || !nodeIds.has(op.edge.target)) {
        return {
          ok: false,
          reason: `edge endpoints "${op.edge.source}" -> "${op.edge.target}" missing`
        };
      }
      const edgeId = op.edge.id ?? generateFallbackHexId();
      const created = graphEdgeToReactFlowEdge({
        ...op.edge,
        id: edgeId
      } as Parameters<typeof graphEdgeToReactFlowEdge>[0]);
      const targetNode = state.nodes.find((node) => node.id === created.target);
      const targetMetadata = targetNode
        ? useMetadataStore.getState().getMetadata(targetNode.type || "")
        : undefined;
      const isControlEdge =
        created.type === "control" ||
        (created.data as { edge_type?: string } | undefined)?.edge_type ===
          "control";
      const targetHandle = created.targetHandle ?? null;
      const targetInput =
        targetNode && targetMetadata && !isControlEdge && targetHandle
          ? findInputHandle(targetNode, targetHandle, targetMetadata)
          : undefined;
      const isCollectHandle = Boolean(
        targetInput && isCollectType(targetInput.type)
      );
      const filteredEdges = isCollectHandle
        ? state.edges.filter((edge) => edge.id !== edgeId)
        : state.edges.filter(
            (edge) =>
              edge.id !== edgeId &&
              !(
                edge.target === created.target &&
                (edge.targetHandle ?? null) === targetHandle
              )
          );
      const nextEdges = [...filteredEdges, created];
      return { ok: true, next: { ...state, edges: nextEdges } };
    }
    case "removeEdge": {
      const exists = state.edges.some((edge) => edge.id === op.id);
      if (!exists) {
        return { ok: false, reason: `edge "${op.id}" not found` };
      }
      return {
        ok: true,
        next: {
          ...state,
          edges: state.edges.filter((edge) => edge.id !== op.id)
        }
      };
    }
    case "reconnectEdge": {
      const idx = state.edges.findIndex((edge) => edge.id === op.id);
      if (idx === -1) {
        return { ok: false, reason: `edge "${op.id}" not found` };
      }
      const nodeIds = new Set(state.nodes.map((node) => node.id));
      if (
        !nodeIds.has(op.connection.source) ||
        !nodeIds.has(op.connection.target)
      ) {
        return {
          ok: false,
          reason: `reconnected endpoints "${op.connection.source}" -> "${op.connection.target}" missing`
        };
      }
      const existing = state.edges[idx]!;
      const reconnected: Edge = {
        ...existing,
        source: op.connection.source,
        sourceHandle: op.connection.sourceHandle,
        target: op.connection.target,
        targetHandle: op.connection.targetHandle
      };
      const targetNode = state.nodes.find(
        (node) => node.id === reconnected.target
      );
      const targetMetadata = targetNode
        ? useMetadataStore.getState().getMetadata(targetNode.type || "")
        : undefined;
      const isControlEdge =
        reconnected.type === "control" ||
        (reconnected.data as { edge_type?: string } | undefined)?.edge_type ===
          "control";
      const targetHandle = reconnected.targetHandle ?? null;
      const targetInput =
        targetNode && targetMetadata && !isControlEdge && targetHandle
          ? findInputHandle(targetNode, targetHandle, targetMetadata)
          : undefined;
      const isCollectHandle = Boolean(
        targetInput && isCollectType(targetInput.type)
      );
      const nextEdges = state.edges
        .filter((edge) => {
          if (edge.id === op.id) return true;
          if (isCollectHandle) return true;
          return !(
            edge.target === reconnected.target &&
            (edge.targetHandle ?? null) === targetHandle
          );
        })
        .map((edge) => (edge.id === op.id ? reconnected : edge));
      return { ok: true, next: { ...state, edges: nextEdges } };
    }
    case "addLink":
    case "linkNodes": {
      const source = op.op === "addLink" ? op.link.source : op.ids[0];
      const target = op.op === "addLink" ? op.link.target : op.ids[1];
      const explicitId = op.op === "addLink" ? op.link.id : op.id;
      const label = op.op === "addLink" ? op.link.label : op.label;
      const kind = op.op === "addLink" ? op.link.kind : op.kind;
      const nodeIds = new Set(state.nodes.map((node) => node.id));
      const added = addGraphLink(
        nodeIds,
        state.links,
        {
          source,
          target,
          label: label ?? null,
          kind: kind ?? null
        },
        () => explicitId ?? generateFallbackHexId()
      );
      if (!added.ok) {
        return { ok: false, reason: added.error };
      }
      return { ok: true, next: { ...state, links: added.value.links } };
    }
    case "removeLink": {
      const exists = state.links.some((link) => link.id === op.id);
      if (!exists) {
        return { ok: false, reason: `link "${op.id}" not found` };
      }
      return {
        ok: true,
        next: {
          ...state,
          links: state.links.filter((link) => link.id !== op.id)
        }
      };
    }
    case "setWorkflowMeta": {
      const nextWorkflow: WorkflowAttributes = { ...state.workflow };
      if (op.name !== undefined) nextWorkflow.name = op.name;
      if (op.description !== undefined) {
        nextWorkflow.description = op.description ?? "";
      }
      if (op.tags !== undefined) nextWorkflow.tags = op.tags ?? [];
      if (op.settings !== undefined) {
        nextWorkflow.settings = (op.settings ?? {}) as WorkflowAttributes["settings"];
      }
      if (op.access !== undefined) nextWorkflow.access = op.access;
      return { ok: true, next: { ...state, workflow: nextWorkflow } };
    }
    case "replaceGraph": {
      const nodes = orderParentsFirst(
        (op.graph.nodes ?? []).map((node) =>
          graphNodeToReactFlowNode(
            state.workflow,
            node as Parameters<typeof graphNodeToReactFlowNode>[1]
          )
        )
      );
      const nodeIds = new Set(nodes.map((node) => node.id));
      const edges = (op.graph.edges ?? [])
        .map((edge) =>
          graphEdgeToReactFlowEdge(
            edge as Parameters<typeof graphEdgeToReactFlowEdge>[0]
          )
        )
        .filter((edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target));
      const links = pruneGraphLinks(nodeIds, op.graph.links ?? []);
      return {
        ok: true,
        next: { ...state, nodes, edges, links }
      };
    }
    case "detachNodes": {
      const byId = new Map(state.nodes.map((node) => [node.id, node]));
      const targetIds = new Set(op.ids);
      const nextNodes = state.nodes.map((node) => {
        if (!targetIds.has(node.id) || !node.parentId) return node;
        return {
          ...node,
          parentId: undefined,
          position: absoluteNodePosition(node, byId)
        };
      });
      return { ok: true, next: { ...state, nodes: nextNodes } };
    }
    case "ungroupNodes": {
      const byId = new Map(state.nodes.map((node) => [node.id, node]));
      const groupIds = new Set(op.ids);
      const nextNodes = state.nodes
        .filter((node) => !groupIds.has(node.id))
        .map((node) => {
          if (node.parentId && groupIds.has(node.parentId)) {
            return {
              ...node,
              parentId: undefined,
              position: absoluteNodePosition(node, byId)
            };
          }
          return node;
        });
      const survivingIds = new Set(nextNodes.map((node) => node.id));
      return {
        ok: true,
        next: {
          ...state,
          nodes: nextNodes,
          edges: state.edges.filter(
            (edge) =>
              survivingIds.has(edge.source) && survivingIds.has(edge.target)
          ),
          links: pruneGraphLinks(survivingIds, state.links)
        }
      };
    }
    default:
      return {
        ok: false,
        reason: `operation "${op.op}" cannot be replayed in fallback mode`
      };
  }
}

/**
 * Replays buffered live-session operations into a detached fallback NodeStore
 * in original order while preserving batch atomicity. Any action that cannot be
 * safely replayed is returned as an explicit failure without mutating the store
 * for that batch.
 */
export function replayBufferedWorkflowActions(
  nodeStore: NodeStore,
  bufferedActions: readonly BufferedWorkflowInitAction[]
): BufferedWorkflowReplayResult {
  let appliedCount = 0;
  const failed: BufferedWorkflowReplayFailure[] = [];

  for (let index = 0; index < bufferedActions.length; index += 1) {
    const action = bufferedActions[index]!;
    if (action.kind === "remote") {
      continue;
    }
    if (action.kind === "undo") {
      const temporal = nodeStore.temporal?.getState();
      if (temporal && temporal.pastStates.length > 0) {
        temporal.undo();
        appliedCount += 1;
      } else {
        failed.push({
          index,
          kind: "undo",
          label: "Undo",
          ops: [],
          reason: "no local undo history available"
        });
      }
      continue;
    }
    if (action.kind === "redo") {
      const temporal = nodeStore.temporal?.getState();
      if (temporal && temporal.futureStates.length > 0) {
        temporal.redo();
        appliedCount += 1;
      } else {
        failed.push({
          index,
          kind: "redo",
          label: "Redo",
          ops: [],
          reason: "no local redo history available"
        });
      }
      continue;
    }

    const ops: readonly WorkflowOperation[] =
      action.kind === "op" ? [action.op] : action.ops;
    const label =
      action.options?.label ||
      (ops.length === 1 ? ops[0]!.op : `Batch (${ops.length} operations)`);
    if (ops.length === 0) {
      continue;
    }

    const current = nodeStore.getState();
    let working: FallbackGraphState = {
      workflow: current.workflow,
      nodes: current.nodes,
      edges: current.edges,
      links: current.links
    };
    let batchFailure: string | null = null;
    for (const op of ops) {
      const outcome = applyWorkflowOpToFallbackState(working, op);
      if (!outcome.ok) {
        batchFailure = outcome.reason;
        break;
      }
      working = outcome.next;
    }
    if (batchFailure !== null) {
      failed.push({
        index,
        kind: action.kind,
        label,
        ops,
        reason: batchFailure
      });
      continue;
    }
    nodeStore.setState({
      workflow: working.workflow,
      nodes: working.nodes,
      edges: working.edges,
      links: working.links
    });
    nodeStore.getState().setWorkflowDirty(true);
    appliedCount += 1;
  }

  return { appliedCount, failed };
}

/**
 * Merge one external graph write into a dirty canvas: run the engine against
 * the last known server copy, apply without an undo entry or dirty-flag
 * change, roll the sync tokens, and list what the draft refused.
 *
 * The base rolls wholly to `fresh`, so a refused node stays refused silently
 * until the next write changes it again — the per-unit base the document
 * surfaces keep (`MergeResult.nextBase`) is not used here. Reaching it would
 * mean converting merged ReactFlow units back to graph shape, and that round
 * trip is lossy: it made the *second* agent write to an untouched node read
 * as a contest, which "takes a second agent write to a node the draft never
 * touched" pins.
 */
function mergeExternalGraph(
  store: NodeStore,
  workflowId: string,
  baseWorkflow: Workflow,
  fresh: Workflow,
  ops: DocumentOp[]
): void {
  const state = store.getState();
  // SAFETY: `Workflow["graph"]` types its arrays with the generated API
  // shapes, which the two converters accept in their own (structurally
  // identical) spellings. `never[]` lets each element adopt the converter's
  // parameter type; the runtime values are the graph the server sent.
  const convertNodes = (wf: Workflow) =>
    ((wf.graph?.nodes ?? []) as never[]).map((node) =>
      graphNodeToReactFlowNode(wf, node)
    );
  const convertEdges = (wf: Workflow) =>
    ((wf.graph?.edges ?? []) as never[]).map((edge) =>
      graphEdgeToReactFlowEdge(edge)
    );

  const { doc: merged, conflicts } = mergeWorkflowDocuments(
    {
      nodes: convertNodes(baseWorkflow),
      edges: convertEdges(baseWorkflow)
    },
    { nodes: state.nodes, edges: state.edges },
    { nodes: convertNodes(fresh), edges: convertEdges(fresh) },
    ops
  );

  state.applyExternalGraph(
    // A group the server added sits at its server index, which can be after
    // a draft node the same write moved into it.
    orderParentsFirst(merged.nodes as Node<NodeData>[]),
    merged.edges as Edge[],
    { etag: fresh.etag ?? undefined, updatedAt: fresh.updated_at },
    mergeGraphLinks(
      baseWorkflow.graph?.links ?? [],
      state.links,
      fresh.graph?.links ?? []
    )
  );

  const listed = conflicts.map((conflict) =>
    conflict.unit.id
      ? conflict
      : { ...conflict, unit: { ...conflict.unit, id: conflict.unit.kind } }
  );
  reportDocumentConflicts(`workflow:${workflowId}`, listed, {
    onAccept: (unitId) => {
      const conflict = listed.find((c) => c.unit.id === unitId);
      if (!conflict) return;
      const s = store.getState();
      if (conflict.reason === "deleted" && conflict.external === null) {
        if (conflict.unit.kind === "node") s.deleteNode(conflict.unit.id);
        else s.deleteEdge(conflict.unit.id);
        return;
      }
      if (conflict.unit.kind === "node" && conflict.external != null) {
        const incoming = conflict.external as Node<NodeData>;
        if (s.findNode(incoming.id)) {
          s.updateNode(incoming.id, {
            position: incoming.position,
            data: incoming.data
          });
        } else {
          s.addNode(incoming);
        }
        return;
      }
      if (conflict.unit.kind === "edge" && conflict.external != null) {
        const incoming = conflict.external as Edge;
        if (s.edges.some((edge) => edge.id === incoming.id)) {
          s.updateEdge(incoming);
        } else {
          s.addEdge(incoming);
        }
      }
    },
    onDiscard: () => {}
  });
}

/**
 * Swap one workflow's node store for the server's copy: the clean-reload
 * path and a `replaced` conflict accept both land here.
 */
function replaceWorkflowFromServer(
  get: StoreApi<WorkflowManagerState>["getState"],
  set: StoreApi<WorkflowManagerState>["setState"],
  workflowId: string,
  freshWorkflow: Workflow,
  mergeBases: Map<string, Workflow>
): void {
  mergeBases.set(workflowId, freshWorkflow);
  const currentStore = get().nodeStores[workflowId];
  if (!currentStore) return;
  const replacement = createNodeStore(freshWorkflow);
  currentStore.getState().cleanup();
  set((state) => ({
    nodeStores: {
      ...state.nodeStores,
      [workflowId]: replacement
    },
    openWorkflows: state.openWorkflows.map((workflow) =>
      workflow.id === workflowId ? omit(freshWorkflow, "graph") : workflow
    )
  }));
  get().queryClient?.setQueryData(workflowQueryKey(workflowId), freshWorkflow);
}

/** The etag of the graph currently in one node store, if it has loaded. */
const currentWorkflowEtag = (store: NodeStore): string | undefined =>
  store.getState().getWorkflow().etag ?? undefined;

/**
 * An external-change notice that arrived while a save was in flight. Only the
 * save response's etag says whether it is that save echoing back, so the
 * notice waits for the response instead of being dropped.
 */
interface HeldChangeNotice {
  etag?: string;
  ops?: DocumentOp[];
}

/**
 * A manual save's input, with the node store's state references at call time.
 * Every NodeStore mutation produces new `nodes`/`edges`/`workflow`
 * references, so reference equality after the save tells whether the user
 * edited the graph after asking to save.
 */
interface SaveInput {
  workflow: Workflow;
  nodeStoreBefore: NodeStore | undefined;
  stateBefore: NodeStoreState | undefined;
  /** Whether this save also records a version row. */
  snapshot: boolean;
}

interface PendingSave {
  input: SaveInput;
  promise: Promise<void>;
}

const isWorkflowNotFoundError = (err: unknown): boolean => {
  if (!isRecord(err)) return false;
  if (isRecord(err.data)) {
    if (err.data.code === "NOT_FOUND") return true;
    if (err.data.apiCode === "WORKFLOW_NOT_FOUND") return true;
  }
  if (isString(err.message)) {
    return /not found/i.test(err.message);
  }
  return false;
};

const STORAGE_KEYS = {
  CURRENT_WORKFLOW: "currentWorkflowId",
  OPEN_WORKFLOWS: "openWorkflows"
} as const;

// localStorage holds whatever an older build left there, so a non-string entry
// yields nothing rather than an `undefined` id flowing into routing.
const readOpenWorkflowIds = (): string[] => {
  const parsed: unknown = JSON.parse(
    localStorage.getItem(STORAGE_KEYS.OPEN_WORKFLOWS) || "[]"
  );
  return Array.isArray(parsed)
    ? parsed.filter((id): id is string => typeof id === "string")
    : [];
};

// localStorage utilities with debounced writes.
const storage = {
  getCurrentWorkflow: () => localStorage.getItem(STORAGE_KEYS.CURRENT_WORKFLOW),

  getOpenWorkflows: readOpenWorkflowIds,

  setCurrentWorkflow: debounce((workflowId: string) => {
    localStorage.setItem(STORAGE_KEYS.CURRENT_WORKFLOW, workflowId);
  }, 100),

  setOpenWorkflows: debounce((workflowIds: string[]) => {
    localStorage.setItem(
      STORAGE_KEYS.OPEN_WORKFLOWS,
      JSON.stringify(workflowIds)
    );
  }, 100)
};

export const getOpenWorkflowsFromStorage = readOpenWorkflowIds;

/**
 * Determines the next active workflow ID when a workflow is removed.
 *
 * @param openWorkflows - The list of currently open workflows.
 * @param closingWorkflowId - The ID of the workflow being closed.
 * @param currentWorkflowId - The ID of the currently active workflow.
 * @returns The ID of the next workflow to be activated, or null if none are left.
 */
const determineNextWorkflowId = (
  openWorkflows: WorkflowAttributes[],
  closingWorkflowId: string,
  currentWorkflowId: string | null
): string | null => {
  if (currentWorkflowId !== closingWorkflowId) {
    return currentWorkflowId;
  }

  const remainingWorkflows = openWorkflows.filter(
    (w) => w.id !== closingWorkflowId
  );
  if (remainingWorkflows.length === 0) {
    return null;
  }

  const closingIndex = openWorkflows.findIndex(
    (w) => w.id === closingWorkflowId
  );

  // Try to select the next tab, then the previous one, then the first one.
  const nextWorkflow =
    remainingWorkflows[closingIndex] ||
    remainingWorkflows[closingIndex - 1] ||
    remainingWorkflows[0];

  return nextWorkflow.id;
};

export type WorkflowManagerState = {
  nodeStores: Record<string, NodeStore>;
  currentWorkflowId: string | null;
  openWorkflows: WorkflowAttributes[];
  queryClient: QueryClient;
  // Workflows created in memory (createNew) that the server has never seen.
  // Their first save must not send expected_updated_at — the client-fabricated
  // timestamp makes the server's update route refuse the create-on-first-save
  // upsert with "Workflow not found".
  unsavedWorkflowIds: Record<string, true>;
  /**
   * Workflows with a write running ("saving") or whose last write threw
   * ("error"). A workflow absent here is idle after a good write.
   */
  workflowSaveStates: Record<string, "saving" | "error">;
  getWorkflow: (workflowId: string) => Workflow | undefined;
  refreshWorkflow: (
    workflowId: string,
    etag?: string,
    ops?: DocumentOp[]
  ) => Promise<void>;
  addWorkflow: (workflow: Workflow) => void;
  removeWorkflow: (workflowId: string) => void;
  getNodeStore: (workflowId: string) => NodeStore | undefined;
  reorderWorkflows: (sourceIndex: number, targetIndex: number) => void;
  updateWorkflow: (workflow: WorkflowAttributes) => void;
  isSavingWorkflow: (workflowId: string) => boolean;
  /**
   * Saves the workflow. `snapshot: false` skips the version row, for a save
   * that only records progress on a change an earlier save already captured.
   */
  saveWorkflow: (
    workflow: Workflow,
    options?: { snapshot?: boolean }
  ) => Promise<void>;
  /**
   * Run a write of this workflow (an autosave or checkpoint) after any save
   * already queued for it, holding external-change notices until it ends.
   * `task` resolves to the etag the server assigned, so the write's own echo
   * is recognized; undefined when it wrote nothing.
   */
  queueWorkflowSave: (
    workflowId: string,
    task: () => Promise<string | undefined>
  ) => Promise<void>;
  getCurrentWorkflow: () => Workflow | undefined;
  setCurrentWorkflowId: (workflowId: string) => void;
  fetchWorkflow: (
    workflowId: string,
    options?: { makeCurrent?: boolean; throwOnError?: boolean }
  ) => Promise<Workflow | undefined>;
  newWorkflow: (projectId?: string) => Workflow;
  createNew: (
    projectId?: string,
    init?: Pick<Partial<Workflow>, "name" | "graph" | "run_mode">
  ) => Promise<Workflow>;
  create: (
    workflow: WorkflowRequest,
    fromExamplePackage?: string,
    fromExampleName?: string
  ) => Promise<Workflow>;
  /** Lists workflows; `projectId` limits them to one project, undefined lists every project. */
  load: (
    cursor?: string,
    limit?: number,
    projectId?: string
  ) => Promise<WorkflowList>;
  loadTemplates: () => Promise<WorkflowList>;
  searchTemplates: (query: string) => Promise<WorkflowList>;
  copy: (originalWorkflow: Workflow) => Promise<Workflow>;
  delete: (workflow: Workflow) => Promise<void>;
};

// Defines the Zustand store type for workflow management.
export type WorkflowManagerStore = UseBoundStore<
  StoreApi<WorkflowManagerState>
>;

/** Drop a restored workflow id when the server no longer has it. */
const pruneStaleWorkflowReference = (
  set: StoreApi<WorkflowManagerState>["setState"],
  workflowId: string
): void => {
  const previousOpenIds = storage.getOpenWorkflows();
  const openIds = previousOpenIds.filter((id) => id !== workflowId);
  if (openIds.length !== previousOpenIds.length) {
    storage.setOpenWorkflows.cancel();
    localStorage.setItem(STORAGE_KEYS.OPEN_WORKFLOWS, JSON.stringify(openIds));
  }

  set((state) => {
    const filtered = state.openWorkflows.filter((w) => w.id !== workflowId);
    if (
      filtered.length === state.openWorkflows.length &&
      state.currentWorkflowId !== workflowId
    ) {
      return state;
    }

    const newCurrentId =
      state.currentWorkflowId === workflowId
        ? determineNextWorkflowId(
            state.openWorkflows,
            workflowId,
            state.currentWorkflowId
          )
        : state.currentWorkflowId;

    if (newCurrentId) {
      storage.setCurrentWorkflow(newCurrentId);
    } else {
      storage.setCurrentWorkflow.cancel();
      localStorage.removeItem(STORAGE_KEYS.CURRENT_WORKFLOW);
    }

    return {
      openWorkflows: filtered,
      currentWorkflowId: newCurrentId
    };
  });
};

// Per-workflow MetadataStore subscriptions waiting for metadata to load so
// live fal/kie pricing can be fetched. Tracked so removeWorkflow can release
// them if metadata never loads while the workflow is open.
const pricingMetadataUnsubs = new Map<string, Array<() => void>>();

const registerPricingUnsub = (workflowId: string, unsub: () => void): void => {
  const list = pricingMetadataUnsubs.get(workflowId) ?? [];
  list.push(unsub);
  pricingMetadataUnsubs.set(workflowId, list);
};

const releasePricingUnsubs = (workflowId: string): void => {
  const list = pricingMetadataUnsubs.get(workflowId);
  if (list) {
    for (const unsub of list) {
      unsub();
    }
    pricingMetadataUnsubs.delete(workflowId);
  }
};

/**
 * Creates a new Zustand store for managing workflows.
 * @param {QueryClient} queryClient The React Query client instance
 * @returns {WorkflowManagerStore} The configured workflow manager store
 */
export const createWorkflowManagerStore = (queryClient: QueryClient) => {
  /**
   * The server copy each open draft diverged from — the three-way merge base.
   * Deliberately not the query cache: a `resource_change` invalidates the
   * workflow query, and with an active observer that refetch can land before
   * `refreshWorkflow`'s own fetch. The base would then equal the server copy
   * and the external change would vanish with neither a merge nor a conflict.
   * Rolled on load, on a successful save, and after a merge.
   */
  const mergeBases = new Map<string, Workflow>();

  /**
   * Workflows with a save in flight, holding the external notices that
   * arrived meanwhile. Released when the save response lands: a notice whose
   * etag is the response's is this save echoing back, the rest go through
   * `refreshWorkflow` as usual.
   */
  const savesInFlight = new Map<string, HeldChangeNotice[]>();

  /**
   * The tail of each workflow's save queue. Writes of one workflow run one at
   * a time: a second write sent while the first is in flight carries the same
   * expected_updated_at and the server rejects it as a conflict.
   */
  const saveQueues = new Map<string, Promise<void>>();

  /**
   * A manual save waiting behind another write. A newer `saveWorkflow` call
   * replaces its input, so repeated Ctrl+S sends one request.
   */
  const pendingSaves = new Map<string, PendingSave>();

  /** Per-workflow load generation invalidated when removed/deleted (ASTRA-DOC-WEB-28). */
  const loadGenerations = new Map<string, number>();
  const bumpLoadGeneration = (workflowId: string): number => {
    const next = (loadGenerations.get(workflowId) ?? 0) + 1;
    loadGenerations.set(workflowId, next);
    return next;
  };

  const store = create<WorkflowManagerState>()((set, get) => {
    const runQueuedSave = (
      workflowId: string,
      task: () => Promise<string | undefined>
    ): Promise<void> => {
      const setSaveState = (value: "saving" | "error" | null) =>
        set((state) => {
          const { [workflowId]: _previous, ...rest } = state.workflowSaveStates;
          return {
            workflowSaveStates: value ? { ...rest, [workflowId]: value } : rest
          };
        });
      const start = async (): Promise<void> => {
        savesInFlight.set(workflowId, []);
        setSaveState("saving");
        // The etag the server assigns this write. Every notice held while it
        // runs is judged against it: equal means our own write.
        let savedEtag: string | undefined;
        let failed = true;
        try {
          savedEtag = await task();
          failed = false;
        } finally {
          setSaveState(failed ? "error" : null);
          const held = savesInFlight.get(workflowId) ?? [];
          savesInFlight.delete(workflowId);
          for (const notice of held) {
            // Our own write echoing back — the save already applied it. An
            // autosave leaves the cached server copy behind, so mark it stale
            // without refetching: the editor holds this graph, and the next
            // reader that needs the server copy fetches it.
            if (savedEtag && notice.etag === savedEtag) {
              void get().queryClient?.invalidateQueries({
                queryKey: workflowQueryKey(workflowId),
                exact: true,
                refetchType: "none"
              });
              continue;
            }
            void get().refreshWorkflow(workflowId, notice.etag, notice.ops);
          }
        }
      };
      // With nothing queued the write starts now, so notices arriving from
      // this tick on are already held.
      const previous = saveQueues.get(workflowId);
      const run = previous ? previous.then(start) : start();
      const settled = run.catch(() => undefined);
      saveQueues.set(workflowId, settled);
      void settled.then(() => {
        if (saveQueues.get(workflowId) === settled) {
          saveQueues.delete(workflowId);
        }
      });
      return run;
    };

    const captureSave = (
      workflow: Workflow,
      options?: { snapshot?: boolean }
    ): SaveInput => {
      const nodeStoreBefore = get().nodeStores[workflow.id];
      return {
        workflow,
        nodeStoreBefore,
        stateBefore: nodeStoreBefore?.getState(),
        snapshot: options?.snapshot !== false
      };
    };

    const attachLiveSessionIfEligible = (
      workflowId: string,
      storeForWorkflow: NodeStore,
      initialWorkflow: Workflow
    ): void => {
      const liveTrpcClient = (
        trpcClient as unknown as {
          documents?: { live?: DocumentsLiveTrpcClient };
        }
      ).documents?.live;
      if (
        workflowId.length === 0 ||
        get().unsavedWorkflowIds[workflowId] ||
        !liveTrpcClient ||
        typeof storeForWorkflow.getState().attachLiveSession !== "function"
      ) {
        return;
      }
      const existingSession = storeForWorkflow.getState().liveSession;
      if (existingSession && !existingSession.isDisposed()) {
        return;
      }
      const liveSession = createWorkflowLiveSession({
        workflowId,
        initialWorkflow,
        trpcLiveClient: liveTrpcClient,
        fetchInitialSnapshot: true,
        getNodes: () => storeForWorkflow.getState().nodes,
        onDelta: (delta) => {
          storeForWorkflow.getState().applyLiveDelta(delta);
        },
        onSnapshotReset: (doc, revision) => {
          storeForWorkflow.getState().applyLiveSnapshot(doc, revision);
        },
        onHistoryChange: (history) => {
          storeForWorkflow.getState().setLiveHistory(history);
        },
        onRevisionChange: (revision) => {
          const prevRevision = storeForWorkflow.getState().liveRevision;
          storeForWorkflow.getState().setLiveRevision(revision);
          if (prevRevision !== null && revision !== prevRevision) {
            get().queryClient?.invalidateQueries({
              queryKey: workflowQueryKey(workflowId),
              exact: true
            });
          }
        },
        onStateChange: (runtime) => {
          storeForWorkflow.getState().setLiveRuntimeState?.(runtime);
        },
        onConflict: (notice) => {
          reportDocumentConflicts(
            `workflow:${workflowId}`,
            [
              {
                unit: {
                  kind: "document",
                  id: notice.mutationId || workflowId,
                  label: notice.label || "Live edit"
                },
                external: { reason: notice.reason, message: notice.message },
                reason: "replaced"
              }
            ],
            {
              onAccept: () => {
                void liveSession.reconcile();
              },
              onDiscard: () => {
                liveSession.clearFailedMutations();
              }
            }
          );
          useNotificationStore.getState().addNotification({
            type: "error",
            alert: true,
            content: notice.message || `Failed to save "${notice.label}"`
          });
        },
        onRecoveryError: (error) => {
          useNotificationStore.getState().addNotification({
            type: "error",
            alert: true,
            content: `Sync paused for workflow: ${error.message}`
          });
        },
        onQueueLimit: (error) => {
          useNotificationStore.getState().addNotification({
            type: "warning",
            alert: true,
            content: error.message
          });
        },
        onInitError: (error, bufferedActions) => {
          // Detach the failed session so legacy persistence/history resumes,
          // replay buffered local operations into the fallback store before
          // releasing ownership, and report any edit that could not be replayed
          // safely (ASTRA-DOC-WEB-14, ASTRA-WEB-ST-5).
          const state = storeForWorkflow.getState();
          if (state.liveSession === liveSession) {
            state.detachLiveSession();
          }
          const replay = replayBufferedWorkflowActions(
            storeForWorkflow,
            bufferedActions
          );
          if (replay.appliedCount > 0) {
            get().updateWorkflow(storeForWorkflow.getState().workflow);
          }
          if (replay.failed.length > 0) {
            reportDocumentConflicts(
              `workflow:${workflowId}`,
              replay.failed.map((failure) => ({
                unit: {
                  kind: "document",
                  id: `init-replay-failed:${failure.index}`,
                  label: failure.label
                },
                external: {
                  reason: failure.reason,
                  ops: failure.ops
                },
                reason: "replaced"
              })),
              {
                onAccept: () => {
                  void get().refreshWorkflow(workflowId);
                },
                onDiscard: () => {}
              }
            );
            const summary = replay.failed
              .map((failure) => `${failure.label} (${failure.reason})`)
              .join(", ");
            useNotificationStore.getState().addNotification({
              type: "error",
              alert: true,
              content: `Live sync unavailable (${error.message}). Could not replay buffered edits: ${summary}.`
            });
            return;
          }
          useNotificationStore.getState().addNotification({
            type: "error",
            alert: true,
            content: `Live sync unavailable (${error.message}). Falling back to local save.`
          });
        },
        onCrossUserUndoRequired: (prompt) => {
          const capturedHistory = liveSession.getHistorySummary();
          void requestConfirm({
            title: "Undo another user's edit?",
            content: prompt.message,
            confirmText: "Undo edit",
            cancelText: "Cancel",
            destructive: true
          }).then((confirmed) => {
            if (!confirmed || liveSession.isDisposed()) {
              return;
            }
            const currentStore = get().nodeStores[workflowId];
            if (currentStore?.getState().liveSession !== liveSession) {
              return;
            }
            const latest = liveSession.getHistorySummary();
            if (
              (prompt.topUndoSeq !== undefined &&
                latest.topUndoSeq !== prompt.topUndoSeq) ||
              (prompt.topUndoMutationId !== undefined &&
                latest.topUndoMutationId !== prompt.topUndoMutationId) ||
              (capturedHistory.topUndoSeq !== undefined &&
                latest.topUndoSeq !== capturedHistory.topUndoSeq)
            ) {
              useNotificationStore.getState().addNotification({
                type: "info",
                alert: false,
                content:
                  "The edit history changed before confirmation; undo was cancelled."
              });
              return;
            }
            prompt.confirm();
          });
        },
        onUiHint: (hint) => {
          if (hint.hintType === "focus_nodes") {
            const rawIds = hint.payload["node_ids"] ?? hint.payload["nodeIds"];
            if (Array.isArray(rawIds)) {
              const ids = rawIds.filter(isString);
              if (ids.length > 0) {
                const nodeState = storeForWorkflow.getState();
                const found = ids.flatMap((id) => {
                  const n = nodeState.findNode(id);
                  return n ? [n] : [];
                });
                if (found.length > 0) {
                  nodeState.setSelectedNodes(found);
                  const foundIds = found.map((n) => n.id);
                  requestFitNode({
                    nodeId: foundIds[0],
                    nodeIds: foundIds,
                    workflowId
                  });
                }
              }
            }
          } else if (hint.hintType === "switch_tab") {
            get().setCurrentWorkflowId(workflowId);
          }
        }
      });
      storeForWorkflow.getState().attachLiveSession(liveSession);
    };

    /** Sends one manual save and returns the etag the server assigned. */
    const performSave = async (
      { workflow: requested, nodeStoreBefore, stateBefore, snapshot }: SaveInput,
      waited: boolean
    ): Promise<string | undefined> => {
      // A save that waited behind another write must send the token that
      // write left in the editor, not the one current when it was queued.
      const tokenSource = waited
        ? get().nodeStores[requested.id]?.getState().workflow
        : undefined;
      const workflow: Workflow = tokenSource
        ? {
            ...requested,
            updated_at: tokenSource.updated_at,
            etag: tokenSource.etag
          }
        : requested;
      let savedEtag: string | undefined;
      // A never-persisted workflow only has a client-fabricated updated_at;
      // sending it as expected_updated_at makes the server refuse the
      // create-on-first-save upsert with "Workflow not found".
      const neverPersisted = Boolean(get().unsavedWorkflowIds[workflow.id]);

      // Server-backed workflows attached to a live WASM OptimisticDocumentSession
      // commit edits incrementally via `documents.live.*`, so Save flushes the
      // optimistic queue and records a checkpoint rather than overwriting the
      // whole graph with `workflows.update` + `workflowMerge.ts`.
      const liveStore = get().nodeStores[workflow.id];
      const activeLiveSession = liveStore?.getState().liveSession;
      if (!neverPersisted && activeLiveSession && !activeLiveSession.isDisposed()) {
        // Persist changed live-supported workflow metadata via `setWorkflowMeta`
        // before checkpointing (ASTRA-DOC-WEB-3).
        const currentWorkflow = liveStore.getState().workflow;
        const optimisticDoc = activeLiveSession.getOptimisticDoc();
        const baseForMeta = optimisticDoc ?? mergeBases.get(workflow.id);
        const metaPatch: {
          name?: string;
          description?: string | null;
          tags?: string[] | null;
          settings?: Record<string, unknown> | null;
          access?: "public" | "private";
        } = {};
        let hasMetaChange = false;
        const nextName = currentWorkflow.name ?? workflow.name;
        if (baseForMeta && nextName !== baseForMeta.name) {
          metaPatch.name = nextName;
          hasMetaChange = true;
        }
        const nextDescription =
          currentWorkflow.description ?? workflow.description;
        if (
          baseForMeta &&
          (nextDescription ?? null) !== (baseForMeta.description ?? null)
        ) {
          metaPatch.description = nextDescription ?? null;
          hasMetaChange = true;
        }
        const nextTags = currentWorkflow.tags ?? workflow.tags;
        if (
          baseForMeta &&
          JSON.stringify(nextTags ?? null) !==
            JSON.stringify(baseForMeta.tags ?? null)
        ) {
          metaPatch.tags = nextTags ?? null;
          hasMetaChange = true;
        }
        const nextSettings = currentWorkflow.settings ?? workflow.settings;
        if (
          baseForMeta &&
          JSON.stringify(nextSettings ?? null) !==
            JSON.stringify(baseForMeta.settings ?? null)
        ) {
          metaPatch.settings = (nextSettings ?? null) as Record<
            string,
            unknown
          > | null;
          hasMetaChange = true;
        }
        const nextAccess = currentWorkflow.access ?? workflow.access;
        if (
          baseForMeta &&
          (nextAccess === "public" || nextAccess === "private") &&
          nextAccess !== baseForMeta.access
        ) {
          metaPatch.access = nextAccess;
          hasMetaChange = true;
        }
        if (hasMetaChange) {
          const metaResult = activeLiveSession.applyOp(
            { op: "setWorkflowMeta", ...metaPatch },
            { label: "Update workflow settings" }
          );
          if (metaResult && !metaResult.ok) {
            throw new Error(metaResult.message);
          }
        }

        // Refuse to mask unresolved failed mutations behind a checkpoint
        // (ASTRA-DOC-WEB-13).
        const failed = activeLiveSession.getFailedMutations();
        if (failed.length > 0) {
          throw new Error(
            failed[failed.length - 1]?.message ||
              "Some edits were rejected and could not be saved."
          );
        }

        const outcome = await activeLiveSession.checkpoint({
          name: nextName,
          saveType: snapshot ? "manual" : "autosave"
        });

        // Check for failures that occurred during the flush before checkpointing.
        const postFlushFailed = activeLiveSession.getFailedMutations();
        if (postFlushFailed.length > 0) {
          throw new Error(
            postFlushFailed[postFlushFailed.length - 1]?.message ||
              "Some edits were rejected and could not be saved."
          );
        }

        // Persist attributes outside the `setWorkflowMeta` contract via a
        // revision-aware update when they changed.
        const priorBase = mergeBases.get(workflow.id) ?? optimisticDoc;
        const extraKeysChanged =
          priorBase &&
          ((currentWorkflow.thumbnail ?? workflow.thumbnail) !==
            priorBase.thumbnail ||
            (currentWorkflow.thumbnail_url ?? workflow.thumbnail_url) !==
              priorBase.thumbnail_url ||
            (currentWorkflow.run_mode ?? workflow.run_mode) !==
              priorBase.run_mode ||
            (currentWorkflow.tool_name ?? workflow.tool_name) !==
              priorBase.tool_name ||
            (currentWorkflow.package_name ?? workflow.package_name) !==
              priorBase.package_name ||
            JSON.stringify(currentWorkflow.html_app ?? workflow.html_app) !==
              JSON.stringify(priorBase.html_app) ||
            (currentWorkflow.project_id ?? workflow.project_id) !==
              priorBase.project_id);

        let finalUpdatedAt = outcome.updatedAt;
        let finalEtag: string | undefined;
        if (extraKeysChanged) {
          const updatePayload: Parameters<
            typeof trpcClient.workflows.update.mutate
          >[0] = {
            id: workflow.id,
            name: nextName,
            access: currentWorkflow.access ?? workflow.access ?? "private",
            thumbnail: currentWorkflow.thumbnail ?? workflow.thumbnail,
            thumbnail_url:
              currentWorkflow.thumbnail_url ?? workflow.thumbnail_url,
            run_mode: currentWorkflow.run_mode ?? workflow.run_mode,
            tool_name: currentWorkflow.tool_name ?? workflow.tool_name,
            package_name: currentWorkflow.package_name ?? workflow.package_name,
            html_app: currentWorkflow.html_app ?? workflow.html_app,
            expected_updated_at: outcome.updatedAt,
            editing_instance: editingInstanceFor("workflow", workflow.id)
          };
          const projectId = currentWorkflow.project_id || workflow.project_id;
          if (projectId) {
            updatePayload.project_id = projectId;
          }
          const updatedRow = (await trpcClient.workflows.update.mutate(
            updatePayload
          )) as Workflow;
          finalUpdatedAt = updatedRow.updated_at ?? finalUpdatedAt;
          finalEtag = updatedRow.etag ?? undefined;
          mergeBases.set(workflow.id, {
            ...currentWorkflow,
            ...updatedRow,
            graph: updatedRow.graph ?? liveStore.getState().getWorkflow().graph
          });
        } else {
          mergeBases.set(workflow.id, {
            ...currentWorkflow,
            updated_at: finalUpdatedAt,
            graph: liveStore.getState().getWorkflow().graph
          });
        }

        liveStore.getState().setWorkflowUpdatedAt(finalUpdatedAt, finalEtag);
        liveStore.getState().setLiveRevision(outcome.revision);
        liveStore.getState().setWorkflowDirty(false);
        get().queryClient?.invalidateQueries({
          queryKey: workflowQueryKey(workflow.id),
          exact: true
        });
        get().queryClient?.invalidateQueries({
          queryKey: ["workflow", workflow.id, "versions"]
        });
        return finalEtag;
      }

      let data: Workflow;
      try {
        const graph = workflow.graph ?? { nodes: [], edges: [] };
        const updateInput: Parameters<
          typeof trpcClient.workflows.update.mutate
        >[0] = {
          id: workflow.id,
          name: workflow.name,
          access: workflow.access ?? "private",
          graph,
          tool_name: workflow.tool_name,
          description: workflow.description,
          tags: workflow.tags,
          package_name: workflow.package_name,
          thumbnail: workflow.thumbnail,
          thumbnail_url: workflow.thumbnail_url,
          settings: workflow.settings,
          run_mode: workflow.run_mode,
          html_app: workflow.html_app,
          expected_updated_at: neverPersisted
            ? undefined
            : workflow.updated_at ?? undefined,
          editing_instance: editingInstanceFor("workflow", workflow.id)
        };
        if (workflow.project_id) {
          updateInput.project_id = workflow.project_id;
        }
        data = (await trpcClient.workflows.update.mutate(
          updateInput
        )) as Workflow;
      } catch (err) {
        // The row was deleted outside the editor (REST, MCP). Name the gone
        // document instead of surfacing a bare "not found".
        if (!neverPersisted && isWorkflowNotFoundError(err)) {
          throw new Error(
            `Workflow "${workflow.name}" was deleted and can no longer be saved`
          );
        }
        throw createErrorMessage(err, "Failed to save workflow");
      }

      if (neverPersisted) {
        set((state) => {
          const { [workflow.id]: _saved, ...rest } = state.unsavedWorkflowIds;
          return { unsavedWorkflowIds: rest };
        });
      }

      // Version snapshot is best-effort — the main save already succeeded.
      if (snapshot) {
        try {
          await trpcClient.workflows.versions.create.mutate({
            id: workflow.id,
            name: workflow.name,
            description: `Manual save: ${new Date().toISOString()}`
          });
        } catch (err) {
          console.warn(
            "[saveWorkflow] Workflow saved but version snapshot failed:",
            err
          );
        }
      }

      const persistedWorkflow: Workflow = {
        ...data,
        run_mode: workflow.run_mode ?? data.run_mode
      };
      savedEtag = persistedWorkflow.etag ?? undefined;

      // The server now holds the graph this save sent, so it is the base
      // the next external change merges against. The update response may
      // omit the graph; what we sent is what the row holds.
      mergeBases.set(persistedWorkflow.id, {
        ...persistedWorkflow,
        graph: persistedWorkflow.graph ?? workflow.graph
      });

      if (window.api) {
        window.api.onUpdateWorkflow(persistedWorkflow);
      }

      let shouldAttachLiveSession = false;
      set((state) => {
        const nodeStore = state.nodeStores[persistedWorkflow.id];
        if (nodeStore) {
          const current = nodeStore.getState();
          const editedDuringSave =
            nodeStore !== nodeStoreBefore ||
            !stateBefore ||
            current.editGeneration !== stateBefore.editGeneration ||
            current.workflow !== stateBefore.workflow;
          // Only mark the store clean (and adopt the server's workflow
          // attributes) when nothing changed during the save. If the user
          // edited meanwhile, keep the dirty flag and their attribute
          // edits — the next autosave persists them.
          if (!editedDuringSave) {
            nodeStore.getState().adoptSavedWorkflow(persistedWorkflow);
            nodeStore.getState().setWorkflowDirty(false);
            shouldAttachLiveSession =
              !current.liveSession || current.liveSession.isDisposed();
          } else {
            // The save itself succeeded, so the server row now carries this
            // response's updated_at and etag. Adopt both as the concurrency
            // tokens — keeping the old ones makes every later save and
            // autosave fail with an optimistic-concurrency conflict.
            nodeStore
              .getState()
              .setWorkflowUpdatedAt(
                persistedWorkflow.updated_at,
                persistedWorkflow.etag
              );
          }
        }

        const index = state.openWorkflows.findIndex(
          (w) => w.id === persistedWorkflow.id
        );
        if (index === -1) return state;

        const newWorkflows = [...state.openWorkflows];
        newWorkflows[index] = omit(persistedWorkflow, ["graph"]);

        return {
          openWorkflows: newWorkflows
        };
      });

      if (shouldAttachLiveSession) {
        const persistedStore = get().nodeStores[persistedWorkflow.id];
        if (persistedStore) {
          attachLiveSessionIfEligible(persistedWorkflow.id, persistedStore, {
            ...persistedWorkflow,
            graph: persistedWorkflow.graph ?? workflow.graph
          });
        }
      } else if (neverPersisted) {
        // An edit occurred during first persistence: attach after saving the
        // remaining draft changes on the follow-up pass so persisted workflows
        // never stay permanently unattached (ASTRA-DOC-WEB-26).
        const persistedStore = get().nodeStores[persistedWorkflow.id];
        if (
          persistedStore &&
          (!persistedStore.getState().liveSession ||
            persistedStore.getState().liveSession?.isDisposed())
        ) {
          const latestDraft = persistedStore.getState().getWorkflow();
          attachLiveSessionIfEligible(persistedWorkflow.id, persistedStore, {
            ...persistedWorkflow,
            graph: persistedWorkflow.graph ?? workflow.graph
          });
          // Replay any difference between persistedWorkflow and latestDraft.
          const liveNow = persistedStore.getState().liveSession;
          if (liveNow && !liveNow.isDisposed()) {
            const persistedGraph = persistedWorkflow.graph ?? workflow.graph;
            if (
              JSON.stringify(latestDraft.graph) !==
              JSON.stringify(persistedGraph)
            ) {
              liveNow.applyOp(
                { op: "replaceGraph", graph: latestDraft.graph ?? { nodes: [], edges: [] } },
                { label: "Apply edits from initial save" }
              );
            }
          }
        }
      }

      get().queryClient?.setQueryData(
        workflowQueryKey(persistedWorkflow.id),
        persistedWorkflow
      );
      get().queryClient?.invalidateQueries({ queryKey: ["workflows"] });
      get().queryClient?.invalidateQueries({
        queryKey: ["workflow", persistedWorkflow.id]
      });
      get().queryClient?.invalidateQueries({ queryKey: ["workflow-tools"] });
      get().queryClient?.invalidateQueries({
        queryKey: ["workflow", persistedWorkflow.id, "versions"]
      });
      return savedEtag;
    };

    return {
      nodeStores: {},
      openWorkflows: [],
      unsavedWorkflowIds: {},
      workflowSaveStates: {},
      currentWorkflowId: storage.getCurrentWorkflow() || null,
      queryClient: queryClient,

      /**
       * Creates a new workflow with default properties.
       * The workflow is only saved when saveWorkflow() is called for the first time.
       * @returns {Workflow} A new workflow object with default values
       */
      newWorkflow: (projectId?: string) => {
        const data: Workflow = {
          id: crypto.randomUUID(),
          name: "New Workflow",
          description: "",
          access: "private",
          thumbnail: "",
          updated_at: new Date().toISOString(),
          created_at: new Date().toISOString(),
          graph: {
            nodes: [],
            edges: []
          },
          settings: {
            hide_ui: false
          },
          run_mode: "workflow"
        };
        if (projectId) {
          data.project_id = projectId;
        }
        // Centralize unsaved registration so callers using newWorkflow() +
        // addWorkflow() (e.g. ui_new_workflow) do not attach a live session
        // against a nonexistent server row (ASTRA-DOC-WEB-15).
        set((state) => ({
          unsavedWorkflowIds: {
            ...state.unsavedWorkflowIds,
            [data.id]: true
          }
        }));
        return data;
      },

      /**
       * Saves the workflow and creates a version entry.
       * A workflow the server has never seen (created via createNew) is
       * created on this first save — the server's update route upserts when
       * no expected_updated_at is sent.
       * @param {Workflow} workflow - The workflow to save
       * @returns {Promise<void>}
       * @throws {Error} If the save operation fails
       */
      isSavingWorkflow: (workflowId) =>
        savesInFlight.has(workflowId) || saveQueues.has(workflowId),
      saveWorkflow: (workflow: Workflow, options?: { snapshot?: boolean }) => {
        // Capture the editor's state now: an edit made after this call, even
        // while the save waits its turn, must keep the workflow dirty.
        const input = captureSave(workflow, options);
        const pending = pendingSaves.get(workflow.id);
        if (pending) {
          // The coalesced save records a version if any caller asked for one.
          pending.input = {
            ...input,
            snapshot: input.snapshot || pending.input.snapshot
          };
          return pending.promise;
        }
        if (!saveQueues.has(workflow.id)) {
          return runQueuedSave(workflow.id, () => performSave(input, false));
        }
        const entry: PendingSave = { input, promise: Promise.resolve() };
        entry.promise = runQueuedSave(workflow.id, () => {
          pendingSaves.delete(workflow.id);
          return performSave(entry.input, true);
        });
        pendingSaves.set(workflow.id, entry);
        return entry.promise;
      },
      queueWorkflowSave: (workflowId, task) => runQueuedSave(workflowId, task),

      /**
       * Creates a new workflow in memory only.
       * Does not save to server until saveWorkflow() is explicitly called.
       * @returns {Promise<Workflow>} The created workflow
       */
      createNew: async (projectId, init) => {
        const workflow = { ...get().newWorkflow(projectId), ...init };
        // Mark the workflow unsaved BEFORE addWorkflow so it does not attach a
        // live session and fire a doomed 404 documents.live.getSnapshot/applyOp
        // before the first save persists the row on the server.
        set((state) => ({
          unsavedWorkflowIds: {
            ...state.unsavedWorkflowIds,
            [workflow.id]: true
          }
        }));
        get().addWorkflow(workflow);
        get().setCurrentWorkflowId(workflow.id);
        trackProductEvent({ event: "workflow_created", properties: {} });
        return workflow;
      },

      /**
       * Creates a workflow based on the provided request object.
       * @param {WorkflowRequest} workflow The workflow request data
       * @param {string} [fromExamplePackage] The package name for creating from example
       * @param {string} [fromExampleName] The example name for creating from example
       * @returns {Promise<Workflow>} The created workflow
       * @throws {Error} If the API call fails
       */
      create: async (
        workflow: WorkflowRequest,
        fromExamplePackage?: string,
        fromExampleName?: string
      ) => {
        let data: Workflow;
        try {
          const graph = workflow.graph ?? { nodes: [], edges: [] };
          const createInput: Parameters<
            typeof trpcClient.workflows.create.mutate
          >[0] = {
            name: workflow.name,
            access: workflow.access ?? "private",
            graph,
            tool_name: workflow.tool_name,
            description: workflow.description,
            tags: workflow.tags,
            package_name: workflow.package_name,
            thumbnail: workflow.thumbnail,
            thumbnail_url: workflow.thumbnail_url,
            settings: workflow.settings,
            run_mode: workflow.run_mode,
              html_app: workflow.html_app,
            from_example_package: fromExamplePackage,
            from_example_name: fromExampleName
          };
          if (workflow.project_id) {
            createInput.project_id = workflow.project_id;
          }
          data = (await trpcClient.workflows.create.mutate(
            createInput
          )) as Workflow;
        } catch (err) {
          throw createErrorMessage(err, "Failed to create workflow");
        }
        noteWorkflowCreatedHere(data.id);
        trackProductEvent({ event: "workflow_created", properties: {} });
        if (data.tags === undefined) {
          data.tags = [];
        }
        get().addWorkflow(data);
        get().setCurrentWorkflowId(data.id);

        // Refresh workflows query cache.
        get().queryClient?.invalidateQueries({ queryKey: ["workflows"] });
        // Refresh workflow tools list reactively
        get().queryClient?.invalidateQueries({ queryKey: ["workflow-tools"] });

        if (window.api) {
          window.api.onCreateWorkflow(data);
        }

        return data;
      },

      load: async (cursor?: string, limit?: number, projectId?: string) => {
        try {
          const data = await trpcClient.workflows.list.query({
            limit: limit ?? 100,
            cursor: cursor || undefined,
            project_id: projectId
          });
          return data as WorkflowList;
        } catch (err) {
          throw createErrorMessage(err, "Failed to load workflows");
        }
      },

      // Loads template workflows.
      loadTemplates: async () => {
        try {
          const data = await trpcClient.workflows.examples.query({});
          return data as WorkflowList;
        } catch (err) {
          throw createErrorMessage(err, "Failed to load templates");
        }
      },

      // Searches template workflows using the backend search API.
      searchTemplates: async (query: string) => {
        try {
          const data = await trpcClient.workflows.examples.query({ query });
          return data as WorkflowList;
        } catch (err) {
          console.error("[WorkflowManagerStore] searchTemplates error:", err);
          throw createErrorMessage(err, "Failed to search templates");
        }
      },

      /**
       * Creates a copy of an existing workflow.
       * @param {Workflow} originalWorkflow The workflow to copy
       * @returns {Promise<Workflow>} The copied workflow
       */
      copy: async (originalWorkflow: Workflow) => {
        // A workflow that is not open in the editor is read from the server.
        const workflow =
          get().getWorkflow(originalWorkflow.id) ??
          (await fetchWorkflowById(originalWorkflow.id));
        const copiedWorkflow: Workflow = {
          id: crypto.randomUUID(),
          name: workflow.name,
          description: workflow.description,
          thumbnail: workflow.thumbnail,
          thumbnail_url: workflow.thumbnail_url,
          tags: workflow.tags,
          access: "private",
          graph: structuredClone(workflow.graph),
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          settings: workflow.settings,
          run_mode: workflow.run_mode,
          tool_name: workflow.tool_name,
          html_app: workflow.html_app,
          app_doc: workflow.app_doc
        };
        if (workflow.project_id) {
          copiedWorkflow.project_id = workflow.project_id;
        }
        return copiedWorkflow;
      },

      /**
       * Deletes a workflow by ID.
       * @param {string} id The ID of the workflow to delete
       * @returns {Promise<void>}
       * @throws {Error} If the deletion fails
       */
      delete: async (workflow: Workflow) => {
        try {
          await trpcClient.workflows.delete.mutate({ id: workflow.id });
        } catch (err) {
          throw createErrorMessage(err, "Failed to delete workflow");
        }
        if (window.api) {
          window.api.onDeleteWorkflow(workflow);
        }

        // Drop any registered store and live session for the deleted workflow
        // so direct close-and-delete callers never leak orphaned sessions
        // (ASTRA-DOC-WEB-28).
        if (get().nodeStores[workflow.id]) {
          get().removeWorkflow(workflow.id);
        } else {
          bumpLoadGeneration(workflow.id);
        }

        // Drop the favorite entry so the deleted workflow doesn't keep
        // appearing in the favorites UI as a stale id.
        useFavoriteWorkflowsStore.getState().removeFavorite(workflow.id);

        // Invalidate cache for workflows and the specific workflow.
        get().queryClient?.invalidateQueries({ queryKey: ["workflows"] });
        get().queryClient?.invalidateQueries({
          queryKey: ["workflow", workflow.id]
        });
        // Invalidate workflow tools reactively
        get().queryClient?.invalidateQueries({ queryKey: ["workflow-tools"] });
      },

      /**
       * Sets the current workflow ID and syncs it to localStorage.
       * @param {string} workflowId The ID of the workflow to set as current
       */
      setCurrentWorkflowId: (workflowId: string) => {
        set({ currentWorkflowId: workflowId });
        storage.setCurrentWorkflow(workflowId);
      },

      // Retrieves the current workflow using its node store.
      getCurrentWorkflow: () => {
        const id = get().currentWorkflowId;
        return id ? get().getWorkflow(id) : undefined;
      },

      // Returns a workflow from its node store using the workflow id.
      getWorkflow: (workflowId: string) => {
        const store = get().nodeStores[workflowId];
        return store ? store.getState().getWorkflow() : undefined;
      },

      refreshWorkflow: async (
        workflowId: string,
        etag?: string,
        ops?: DocumentOp[]
      ) => {
        const storeBefore = get().nodeStores[workflowId];
        if (!storeBefore) return;

        // Live-session server-backed workflows reconcile incremental deltas
        // directly through `OptimisticDocumentSession` without `workflowMerge.ts`.
        const activeSession = storeBefore.getState().liveSession;
        if (activeSession && !activeSession.isDisposed()) {
          await activeSession.reconcile();
          return;
        }

        // Read the merge base before the first await. Anything read after the
        // await may already be the server copy. While this store is open the
        // notice leaves the workflow query to this function, which keeps it
        // current below.
        const baseWorkflow = mergeBases.get(workflowId);

        // A save is in flight: nothing yet says whether this notice is that
        // save echoing back. Hold it — the response decides (see saveWorkflow).
        const held = savesInFlight.get(workflowId);
        if (held) {
          held.push({ etag, ops });
          return;
        }

        let freshWorkflow: Workflow;
        try {
          freshWorkflow = await fetchWorkflowById(workflowId);
        } catch (err) {
          // Deleted outside the editor: drop a clean tab so it cannot stay
          // focused. A dirty draft stays open and its save reports the delete.
          if (
            isWorkflowNotFoundError(err) &&
            !get().unsavedWorkflowIds[workflowId] &&
            !storeBefore.getState().workflowIsDirty
          ) {
            get().removeWorkflow(workflowId);
            return;
          }
          console.warn(
            `[WorkflowManager] Failed to refresh workflow ${workflowId}`,
            err
          );
          void get().queryClient?.invalidateQueries({
            queryKey: workflowQueryKey(workflowId),
            exact: true,
            refetchType: "none"
          });
          return;
        }

        // The cache holds the server copy whichever way the editor takes it.
        get().queryClient?.setQueryData(
          workflowQueryKey(workflowId),
          freshWorkflow
        );

        const currentStore = get().nodeStores[workflowId];
        const dirty = currentStore.getState().workflowIsDirty;

        if (!ops && etag && currentWorkflowEtag(currentStore) === etag) return;

        // A write with no ops is a whole-document replacement: a dirty draft
        // keeps everything and offers the server copy through one conflict.
        // Accepting it takes the server graph (the same swap a clean reload
        // performs); discarding keeps the draft.
        if (dirty && !ops) {
          reportDocumentConflicts(`workflow:${workflowId}`, [
            {
              unit: { kind: "document", id: "document", label: "document" },
              external: freshWorkflow,
              reason: "replaced"
            }
          ], {
            onAccept: (unitId) => {
              // Only ever offered for the document unit; re-check anyway so a
              // stale callback cannot wipe the canvas.
              if (unitId !== "document") return;
              replaceWorkflowFromServer(
                get,
                set,
                workflowId,
                freshWorkflow,
                mergeBases
              );
            },
            onDiscard: () => {}
          });
          return;
        }

        if (dirty && ops) {
          if (baseWorkflow) {
            mergeExternalGraph(
              currentStore,
              workflowId,
              baseWorkflow,
              freshWorkflow,
              ops
            );
            mergeBases.set(workflowId, freshWorkflow);
          } else {
            reportDocumentConflicts(`workflow:${workflowId}`, [
              {
                unit: { kind: "document", id: "document", label: "document" },
                external: freshWorkflow,
                reason: "replaced"
              }
            ], {
              onAccept: (unitId) => {
                if (unitId !== "document") return;
                replaceWorkflowFromServer(
                  get,
                  set,
                  workflowId,
                  freshWorkflow,
                  mergeBases
                );
              },
              onDiscard: () => {}
            });
          }
          return;
        }

        if (
          !shouldApplyWorkflowRefresh(
            storeBefore,
            currentStore,
            freshWorkflow.updated_at
          )
        ) {
          return;
        }

        replaceWorkflowFromServer(
                get,
                set,
                workflowId,
                freshWorkflow,
                mergeBases
              );
      },

      /**
       * Adds a workflow to the store and updates open workflows.
       * @param {Workflow} workflow The workflow to add
       */
      addWorkflow: (workflow: Workflow) => {
        const existingStore = get().getNodeStore(workflow.id);
        if (existingStore) {
          console.warn(
            `[WorkflowManager] A store for workflow ${workflow.id} already exists. Skipping creation.`
          );
          return;
        }

        // The copy the editor opens on is the merge base until it saves or
        // merges again.
        mergeBases.set(workflow.id, workflow);

        const newStore = createNodeStore(workflow);
        attachLiveSessionIfEligible(workflow.id, newStore, workflow);
        const workflowAttributes = omit(workflow, "graph");
        const newOpenWorkflows = [...get().openWorkflows, workflowAttributes];

        set((state) => ({
          nodeStores: { ...state.nodeStores, [workflow.id]: newStore },
          openWorkflows: newOpenWorkflows
        }));
        storage.setOpenWorkflows(newOpenWorkflows.map((w) => w.id));

        const runnerStore = getWorkflowRunnerStore(workflow.id);
        subscribeToWorkflowUpdates(
          workflow.id,
          workflow,
          runnerStore,
          get().getNodeStore
        );

        // A server run survives a page reload (the run detaches from its
        // socket and keeps executing), but the reloaded client no longer
        // remembers it. Reattach any in-flight run and replay its frames so
        // the canvas reconciles from the server instead of coming back blank.
        startRunReconciliation(workflow.id, workflow, runnerStore);

        // Refresh live FAL pricing for the FAL nodes in this workflow.
        // Subscribes to MetadataStore so we still fire once metadata loads
        // (workflows restored from localStorage open before metadata fetch).
        const falNodeTypes = [
          ...new Set(
            (workflow.graph?.nodes ?? [])
              .map((n) => n.type)
              .filter((t): t is string => typeof t === "string")
          )
        ].filter((t) => t.startsWith("fal."));

        if (falNodeTypes.length > 0) {
          // Returns true once metadata has loaded (the map is populated in one
          // bulk setMetadata), whether or not any pricing was found — so the
          // fallback subscription below always terminates after one real
          // attempt instead of living forever when pricing never appears.
          const doFetch = (): boolean => {
            const meta = useMetadataStore.getState().metadata;
            if (Object.keys(meta).length === 0) return false;
            const endpointIds = falNodeTypes
              .map((t) => meta[t]?.fal_unit_pricing?.endpoint_id)
              .filter((id): id is string => Boolean(id));
            if (endpointIds.length > 0) {
              fetchLiveFalPricing(meta, endpointIds)
                .then((updatedPricing) => {
                  if (!updatedPricing) return;
                  // Re-read the live map — metadata may have been reloaded
                  // while the fetch was in flight; merge the fresh pricing
                  // into cloned entries so per-node selectors re-render.
                  const store = useMetadataStore.getState();
                  const merged = { ...store.metadata };
                  let changed = false;
                  for (const [nodeType, pricing] of Object.entries(
                    updatedPricing
                  )) {
                    const base = merged[nodeType];
                    if (!base) continue;
                    merged[nodeType] = { ...base, fal_unit_pricing: pricing };
                    changed = true;
                  }
                  if (changed) store.setMetadata(merged);
                })
                .catch(() => {
                  // surfaced as console.error inside fetchLiveFalPricing
                });
            }
            return true;
          };

          if (!doFetch()) {
            const unsub = useMetadataStore.subscribe(() => {
              if (doFetch()) unsub();
            });
            registerPricingUnsub(workflow.id, unsub);
          }
        }

        const kieNodeTypes = [
          ...new Set((workflow.graph?.nodes ?? []).map((n) => n.type))
        ].filter((t) => t.startsWith("kie."));

        if (kieNodeTypes.length > 0) {
          // Same termination contract as the FAL block above: true once
          // metadata is loaded, regardless of whether pricing was found.
          const doFetchKie = (): boolean => {
            const meta = useMetadataStore.getState().metadata;
            if (Object.keys(meta).length === 0) {
              return false;
            }
            const modelIds = kieNodeTypes
              .map((t) => meta[t]?.kie_unit_pricing?.model_id)
              .filter((id): id is string => Boolean(id));
            if (modelIds.length > 0) {
              fetchLiveKiePricing(meta, modelIds)
                .then((updatedPricing) => {
                  if (!updatedPricing) return;
                  const store = useMetadataStore.getState();
                  const merged = { ...store.metadata };
                  let changed = false;
                  for (const [nodeType, pricing] of Object.entries(
                    updatedPricing
                  )) {
                    const base = merged[nodeType];
                    if (!base) continue;
                    merged[nodeType] = { ...base, kie_unit_pricing: pricing };
                    changed = true;
                  }
                  if (changed) store.setMetadata(merged);
                })
                .catch(() => {
                  // surfaced as console.error inside fetchLiveKiePricing
                });
            }
            return true;
          };

          if (!doFetchKie()) {
            const unsub = useMetadataStore.subscribe(() => {
              if (doFetchKie()) unsub();
            });
            registerPricingUnsub(workflow.id, unsub);
          }
        }
      },

      /**
       * Removes a workflow from state and localStorage.
       * @param {string} workflowId The ID of the workflow to remove
       */
      removeWorkflow: (workflowId: string) => {
        bumpLoadGeneration(workflowId);
        mergeBases.delete(workflowId);
        savesInFlight.delete(workflowId);
        stopRunReconciliation(workflowId);
        unsubscribeFromWorkflowUpdates(workflowId);
        releasePricingUnsubs(workflowId);

        const {
          nodeStores,
          openWorkflows,
          currentWorkflowId,
          unsavedWorkflowIds
        } = get();

        // Tear down the per-workflow NodeStore (releases its metadata
        // subscription) and the WorkflowRunner store before we drop the
        // reference, otherwise both leak forever.
        const departingNodeStore = nodeStores[workflowId];
        if (departingNodeStore) {
          try {
            departingNodeStore.getState().cleanup();
          } catch (err) {
            console.warn(
              `[WorkflowManager] NodeStore cleanup failed for ${workflowId}`,
              err
            );
          }
        }
        disposeWorkflowRunnerStore(workflowId);
        disposeAppRuntimeStore(workflowInstanceId(workflowId));

        // Drop per-workflow keyed entries from singleton stores so they
        // don't accumulate forever in long-lived sessions.
        useResultsStore.getState().clearResults(workflowId);
        useResultsStore.getState().clearEdges(workflowId);
        useErrorStore.getState().clearErrors(workflowId);
        useStatusStore.getState().clearStatuses(workflowId);
        useExecutionTimeStore.getState().clearTimings(workflowId);
        usePropertyValidationStore.getState().clearWorkflow(workflowId);
        useWorkflowRunsStore.getState().clearWorkflow(workflowId);
        useWorkflowAssetStore.getState().clearWorkflowAssets(workflowId);
        // Close the workflow's subgraph tabs (cleans up their NodeStores).
        useSubgraphTabsStore.getState().closeForWorkflow(workflowId);

        const newOpenWorkflows = openWorkflows.filter(
          (w) => w.id !== workflowId
        );
        const newStores = { ...nodeStores };
        delete newStores[workflowId];
        // Subgraph tab stores are registered under `${workflowId}:${nodeId}`.
        for (const key of Object.keys(newStores)) {
          if (key.startsWith(`${workflowId}:`)) {
            delete newStores[key];
          }
        }

        const newUnsaved = { ...unsavedWorkflowIds };
        delete newUnsaved[workflowId];

        const newCurrentId = determineNextWorkflowId(
          openWorkflows,
          workflowId,
          currentWorkflowId
        );

        set({
          nodeStores: newStores,
          openWorkflows: newOpenWorkflows,
          currentWorkflowId: newCurrentId,
          unsavedWorkflowIds: newUnsaved
        });

        storage.setOpenWorkflows(newOpenWorkflows.map((w) => w.id));

        if (newCurrentId) {
          storage.setCurrentWorkflow(newCurrentId);
        } else {
          localStorage.removeItem(STORAGE_KEYS.CURRENT_WORKFLOW);
        }
      },

      // Returns the node store for a given workflow Id.
      getNodeStore: (workflowId: string) => get().nodeStores[workflowId],

      /**
       * Reorders workflows in the list.
       * @param {number} sourceIndex Original position
       * @param {number} targetIndex New position
       */
      reorderWorkflows: (sourceIndex: number, targetIndex: number) => {
        set((state) => {
          const reordered = [...state.openWorkflows];
          if (
            sourceIndex < 0 ||
            sourceIndex >= reordered.length ||
            targetIndex < 0 ||
            targetIndex >= reordered.length
          ) {
            return state;
          }
          const [moved] = reordered.splice(sourceIndex, 1);
          reordered.splice(targetIndex, 0, moved);

          // nodeStores also holds subgraph stores keyed
          // `${workflowId}:${nodeId}`, so it is left as is.
          return { openWorkflows: reordered };
        });
      },

      /**
       * Updates a workflow's properties and refreshes the list.
       * @param {WorkflowAttributes} workflow The workflow attributes to update
       */
      updateWorkflow: (workflow: WorkflowAttributes) => {
        set((state) => {
          const index = state.openWorkflows.findIndex(
            (w) => w.id === workflow.id
          );
          if (index === -1) return state;

          const merged = { ...state.openWorkflows[index], ...workflow };
          const newWorkflows = [...state.openWorkflows];
          newWorkflows[index] = merged;

          // Keep the underlying NodeStore's `workflow` attribute in sync —
          // otherwise the store and openWorkflows drift apart for fields
          // like name/description/tags.
          const nodeStore = state.nodeStores[workflow.id];
          if (nodeStore) {
            const current = nodeStore.getState().workflow;
            nodeStore.setState({ workflow: { ...current, ...workflow } });
          }

          return { openWorkflows: newWorkflows };
        });
      },

      // Fetches the workflow data by its ID, using QueryClient cache and adds the workflow store.
      // Pass { makeCurrent: false } for background loads (startup tab restore,
      // sub-workflow lookups) so parallel fetches can't race to scramble the
      // active tab.
      fetchWorkflow: async (
        workflowId: string,
        options?: { makeCurrent?: boolean; throwOnError?: boolean }
      ) => {
        const makeCurrent = options?.makeCurrent ?? true;
        // Assets are non-critical to opening the workflow: log and continue
        // instead of misreporting an asset failure as a workflow-load failure.
        const loadAssetsNonFatal = async (id: string): Promise<void> => {
          try {
            await useWorkflowAssetStore.getState().loadWorkflowAssets(id);
          } catch (err) {
            console.warn(
              `[WorkflowManager] Failed to load assets for workflow ${id}`,
              err
            );
          }
        };

        // If already have a NodeStore, just set current. The query cache
        // holds only server state, so the in-memory draft (which may carry
        // unsaved edits) is never written into it.
        const existing = get().getWorkflow(workflowId);
        if (existing) {
          if (makeCurrent) {
            get().setCurrentWorkflowId(workflowId);
          }
          return existing;
        }

        const loadGen = bumpLoadGeneration(workflowId);
        // fetchQuery returns fresh cached data and refetches stale or
        // invalidated entries, so a deleted workflow is not loaded from cache.
        // It also deduplicates in-flight requests.
        // retry: false — NOT_FOUND is permanent; the caller falls back to createNew.
        try {
          const data = await get().queryClient?.fetchQuery({
            queryKey: workflowQueryKey(workflowId),
            queryFn: () => fetchWorkflowById(workflowId),
            staleTime: 60 * 1000,
            retry: false
          });
          if (!data || loadGenerations.get(workflowId) !== loadGen) {
            return undefined;
          }
          get().addWorkflow(data);
          if (makeCurrent && loadGenerations.get(workflowId) === loadGen) {
            get().setCurrentWorkflowId(data.id);
          }
          await loadAssetsNonFatal(data.id);
          if (loadGenerations.get(workflowId) !== loadGen) {
            return undefined;
          }
          return data;
        } catch (e: unknown) {
          if (isWorkflowNotFoundError(e)) {
            pruneStaleWorkflowReference(set, workflowId);
          } else {
            console.error(
              `[WorkflowManager] fetchWorkflow error for ${workflowId}`,
              e
            );
            if (options?.throwOnError) {
              throw e;
            }
          }
          return undefined;
        }
      }
    };
  });

  setWorkflowResourceReloader((workflowId, etag, ops) => {
    if (!store.getState().nodeStores[workflowId]) {
      return false;
    }
    void store.getState().refreshWorkflow(workflowId, etag, ops);
    return true;
  });

  return store;
};
