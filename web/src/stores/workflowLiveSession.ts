/**
 * Live optimistic workflow session for the Web UI (`NodeStore.ts`).
 *
 * Wraps lazy-loaded `@nodetool-ai/document-cores-wasm` (`workflow.wasm`) inside
 * an `OptimisticDocumentHandle<Workflow>` paired with `OptimisticDocumentSession`
 * (`@nodetool-ai/document-services/optimistic`), connected to `documents.live.*`
 * tRPC endpoints and WebSocket `ResourceChangeBus` events.
 *
 * Initial page load stays code-split: `@nodetool-ai/document-cores-wasm` is only
 * loaded via dynamic `import()` when a server-backed workflow session starts.
 */
import type { Edge, Node, XYPosition } from "@xyflow/react";
import type {
  WorkflowCoreModule,
  WorkflowDocumentHandle
} from "@nodetool-ai/document-cores-wasm";
import {
  EMPTY_DOCUMENT_HISTORY_SUMMARY,
  documentConflictCodeSchema,
  isLoopFeedbackHandle,
  pruneGraphLinks,
  type ApplyDocumentBatchRequest,
  type ApplyDocumentOpRequest,
  type CommitDocumentPatchRequest,
  type DocumentChangeEvent,
  type DocumentCheckpointOutcome,
  type DocumentCheckpointRequest,
  type DocumentConflictCode,
  type DocumentDelta,
  type DocumentDeltasSinceResult,
  type DocumentHistorySummary,
  type DocumentMutationOutcome,
  type DocumentOperation,
  type DocumentSnapshotResult,
  type DocumentUiHintEvent,
  type DocumentUiHintRequest,
  type DocumentUiHintType,
  type DocumentUndoRequest,
  type GraphLink,
  type LiveDocumentKind,
  type NodeTypeContract,
  type WorkflowDocumentDelta,
  type WorkflowOperation
} from "@nodetool-ai/protocol";
import {
  DocumentBackendError,
  DocumentConflictError,
  DocumentForbiddenError,
  DocumentNotFoundError,
  DocumentPayloadTooLargeError,
  DocumentUnavailableError,
  DocumentUnsupportedError,
  DocumentValidationError,
  OptimisticDocumentSession,
  isDocumentBackendError,
  type CrossUserUndoPrompt,
  type DocumentErrorDetails,
  type OptimisticApplyResult,
  type OptimisticConflictNotice,
  type OptimisticConfirmedDeltaResult,
  type OptimisticDocumentHandle,
  type OptimisticHandleApplyResult,
  type OptimisticInFlightSpec,
  type OptimisticSessionStateSnapshot,
  type OptimisticUndoRedoResult
} from "@nodetool-ai/document-services/optimistic";
import type { DocumentBackend } from "@nodetool-ai/document-services/backend";
import type {
  Edge as GraphEdge,
  Node as GraphNode,
  NodeMetadata,
  ResourceChangeUpdate,
  Workflow,
  WorkflowAttributes
} from "./ApiTypes";
import type { NodeData } from "./NodeData";
import { graphNodeToReactFlowNode } from "./graphNodeToReactFlowNode";
import { graphEdgeToReactFlowEdge } from "./graphEdgeToReactFlowEdge";
import { orderParentsFirst } from "../core/workflow/graphMapping";
import { trpcClient } from "../trpc/client";
import { editingInstanceFor } from "../lib/editingInstance";
import useMetadataStore from "./MetadataStore";
import { isCollectType } from "../utils/TypeHandler";
import { isRecord, isString } from "../utils/typePredicates";

const NT_DOC_STATUS_OK = 0;
const NT_DOC_STATUS_OUT_OF_MEMORY = 2;

// ── Lazy Code-Split WASM Loader ─────────────────────────────────────────────

let cachedWorkflowWasmPromise: Promise<WorkflowCoreModule> | null = null;

/**
 * Dynamically imports `@nodetool-ai/document-cores-wasm` and instantiates the
 * code-split `workflow.wasm` module once per page.
 */
export async function loadWorkflowWasmModule(): Promise<WorkflowCoreModule> {
  if (!cachedWorkflowWasmPromise) {
    cachedWorkflowWasmPromise = import("@nodetool-ai/document-cores-wasm").then(
      (mod) => mod.loadWorkflowWasmCore()
    );
  }
  return cachedWorkflowWasmPromise;
}

// ── NodeTypeContract Construction from MetadataStore ────────────────────────

function cloneJsonSafeValue(
  value: unknown,
  ancestors: Set<object> = new Set()
): unknown {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value !== "object") {
    return undefined;
  }
  if (ancestors.has(value)) {
    return undefined;
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const result: unknown[] = [];
      for (const item of value) {
        const cloned = cloneJsonSafeValue(item, ancestors);
        result.push(cloned === undefined ? null : cloned);
      }
      return result;
    }
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(
      value as Record<string, unknown>
    )) {
      const cloned = cloneJsonSafeValue(entry, ancestors);
      if (cloned !== undefined) {
        result[key] = cloned;
      }
    }
    return result;
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Converts a client `NodeMetadata` entry into the compact `NodeTypeContract`
 * expected by `nodetool_workflow_core` for metadata-dependent ops.
 */
export function buildNodeTypeContract(meta: NodeMetadata): NodeTypeContract {
  const properties = (meta.properties ?? []).map((prop) => {
    const clonedDefault =
      prop.default !== undefined
        ? cloneJsonSafeValue(prop.default)
        : undefined;
    const clonedType = cloneJsonSafeValue(prop.type);
    return {
      name: prop.name,
      type: (isRecord(clonedType) || isString(clonedType)
        ? clonedType
        : {}) as Record<string, unknown>,
      ...(clonedDefault !== undefined && { default: clonedDefault }),
      collectsEdges: isCollectType(prop.type)
    };
  });

  const outputs = (meta.outputs ?? []).map((out) => {
    const clonedType = cloneJsonSafeValue(out.type);
    return {
      name: out.name,
      type: (isRecord(clonedType) || isString(clonedType)
        ? clonedType
        : {}) as Record<string, unknown>
    };
  });

  const loopFeedbackPorts = properties
    .map((p) => p.name)
    .filter((name) => isLoopFeedbackHandle(meta.node_type, name));

  const extra = meta as unknown as Record<string, unknown>;
  const allowedDynamic = Array.isArray(extra["allowed_dynamic_slot_types"])
    ? extra["allowed_dynamic_slot_types"].filter(isString)
    : undefined;

  return {
    type: meta.node_type,
    properties,
    outputs,
    ...(meta.inline_fields !== undefined && {
      inline_fields: [...meta.inline_fields]
    }),
    ...(meta.input_fields !== undefined && {
      input_fields: [...meta.input_fields]
    }),
    supports_dynamic_inputs: Boolean(meta.supports_dynamic_inputs),
    supports_dynamic_outputs: Boolean(meta.supports_dynamic_outputs),
    ...(allowedDynamic !== undefined && {
      allowed_dynamic_slot_types: allowedDynamic
    }),
    static_input_names: properties.map((p) => p.name),
    static_output_names: outputs.map((o) => o.name),
    ...(loopFeedbackPorts.length > 0 && {
      loop_feedback_ports: loopFeedbackPorts
    })
  };
}

const REROUTE_NODE_TYPE = "nodetool.control.Reroute";
const GROUP_CONTRACT_TYPE = "nodetool.workflows.base_node.Group";

/**
 * Collects `NodeTypeContract` entries from `metadata` for every node type
 * referenced by `ops` or by existing nodes targeted by `ops`.
 */
export function collectNodeTypeContracts(
  ops: readonly WorkflowOperation[],
  nodes: ReadonlyArray<{ id: string; type?: string }>,
  metadata: Readonly<Record<string, NodeMetadata>> = useMetadataStore.getState()
    .metadata
): Readonly<Record<string, NodeTypeContract>> | undefined {
  const nodeTypeById = new Map<string, string>();
  for (const node of nodes) {
    if (node.type) {
      nodeTypeById.set(node.id, node.type);
    }
  }

  const touchedTypes = new Set<string>();
  const addNodeType = (id: string | undefined): void => {
    if (!id) return;
    const nodeType = nodeTypeById.get(id);
    if (nodeType) {
      touchedTypes.add(nodeType);
    }
  };

  for (const op of ops) {
    switch (op.op) {
      case "addNode":
        if (op.node.type) {
          touchedTypes.add(op.node.type);
          if (op.node.id) {
            nodeTypeById.set(op.node.id, op.node.type);
          }
        }
        break;
      case "addEdge":
        addNodeType(op.edge.source);
        addNodeType(op.edge.target);
        break;
      case "reconnectEdge":
        addNodeType(op.connection.source);
        addNodeType(op.connection.target);
        break;
      case "insertReroute":
        touchedTypes.add(REROUTE_NODE_TYPE);
        for (const node of nodes) {
          if (node.type) touchedTypes.add(node.type);
        }
        break;
      case "groupNodes":
        touchedTypes.add(GROUP_CONTRACT_TYPE);
        for (const id of op.ids) addNodeType(id);
        break;
      case "addDynamicInput":
      case "renameDynamicInput":
      case "removeDynamicInput":
      case "setDynamicInputType":
      case "addDynamicOutput":
      case "renameDynamicOutput":
      case "removeDynamicOutput":
      case "setChildGraph":
      case "setChildSnapshot":
      case "setProperty":
      case "removeProperty":
      case "patchChatData":
        addNodeType(op.id);
        break;
      case "paste":
        for (const n of op.fragment.nodes ?? []) {
          if (isString(n.type)) touchedTypes.add(n.type);
        }
        break;
      case "replaceGraph":
        for (const n of op.graph.nodes ?? []) {
          if (isString(n.type)) touchedTypes.add(n.type);
        }
        break;
      default:
        break;
    }
  }

  if (touchedTypes.size === 0) {
    return undefined;
  }

  const contracts: Record<string, NodeTypeContract> = {};
  let count = 0;
  for (const nodeType of touchedTypes) {
    const meta = metadata[nodeType];
    if (meta) {
      contracts[nodeType] = buildNodeTypeContract(meta);
      count += 1;
    }
  }
  return count > 0 ? contracts : undefined;
}

// ── WASM OptimisticDocumentHandle Adapter ───────────────────────────────────

function parseJsonRecord(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function extractIdMap(
  raw: unknown
): Readonly<Record<string, string>> | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const result: Record<string, string> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (isString(value)) {
      result[key] = value;
      count += 1;
    }
  }
  return count > 0 ? result : undefined;
}

function parseCoreError(
  status: number,
  envelope: Record<string, unknown> | null
): Extract<OptimisticHandleApplyResult, { ok: false }> {
  const errObj =
    envelope && isRecord(envelope["error"]) ? envelope["error"] : null;
  const rawCode =
    errObj && isString(errObj["code"]) && errObj["code"].length > 0
      ? errObj["code"]
      : status === NT_DOC_STATUS_OUT_OF_MEMORY
        ? "out_of_memory"
        : "validation";
  const message =
    errObj && isString(errObj["message"]) && errObj["message"].length > 0
      ? errObj["message"]
      : `Workflow core call failed with status ${status} (${rawCode})`;
  const failedIndex =
    errObj &&
    typeof errObj["failedIndex"] === "number" &&
    Number.isInteger(errObj["failedIndex"])
      ? errObj["failedIndex"]
      : undefined;
  const parsedConflict = documentConflictCodeSchema.safeParse(rawCode);
  return {
    ok: false,
    code: parsedConflict.success ? parsedConflict.data : "validation",
    message,
    ...(failedIndex !== undefined && { failedIndex })
  };
}

function stableJson(value: unknown): string {
  return JSON.stringify(value);
}

/**
 * Computes a minimal `WorkflowDocumentDelta` between two workflow snapshots.
 * Used exclusively by `finishReplay()` after a remote rebase or conflict drop
 * so ReactFlow patches only changed units without resetting `viewport`.
 */
export function diffWorkflowDocuments(
  prevDoc: Workflow,
  nextDoc: Workflow
): WorkflowDocumentDelta | undefined {
  const prevNodes = prevDoc.graph?.nodes ?? [];
  const nextNodes = nextDoc.graph?.nodes ?? [];
  const prevEdges = prevDoc.graph?.edges ?? [];
  const nextEdges = nextDoc.graph?.edges ?? [];
  const prevLinks = prevDoc.graph?.links ?? [];
  const nextLinks = nextDoc.graph?.links ?? [];

  const diffCollection = <T extends { id?: string | null }>(
    prevItems: readonly T[],
    nextItems: readonly T[]
  ): { removed: string[]; upserted: Record<string, unknown>[] } | undefined => {
    const prevById = new Map<string, string>();
    for (const item of prevItems) {
      if (isString(item.id) && item.id.length > 0) {
        prevById.set(item.id, stableJson(item));
      }
    }
    const nextIds = new Set<string>();
    const upserted: Record<string, unknown>[] = [];
    for (const item of nextItems) {
      if (!isString(item.id) || item.id.length === 0) continue;
      nextIds.add(item.id);
      const serialized = stableJson(item);
      if (prevById.get(item.id) !== serialized) {
        upserted.push(item as unknown as Record<string, unknown>);
      }
    }
    const removed: string[] = [];
    for (const id of prevById.keys()) {
      if (!nextIds.has(id)) {
        removed.push(id);
      }
    }
    if (removed.length === 0 && upserted.length === 0) {
      return undefined;
    }
    return { removed, upserted };
  };

  const nodesDelta = diffCollection(prevNodes, nextNodes);
  const edgesDelta = diffCollection(prevEdges, nextEdges);
  const linksDelta = diffCollection(prevLinks, nextLinks);

  const metaKeys = [
    "name",
    "description",
    "tags",
    "settings",
    "access",
    "thumbnail",
    "thumbnail_url",
    "run_mode"
  ] as const;
  const metaSet: Record<string, unknown> = {};
  const metaUnset: string[] = [];
  const prevRecord = prevDoc as unknown as Record<string, unknown>;
  const nextRecord = nextDoc as unknown as Record<string, unknown>;
  for (const key of metaKeys) {
    const prevVal = prevRecord[key];
    const nextVal = nextRecord[key];
    if (stableJson(prevVal) !== stableJson(nextVal)) {
      if (nextVal === undefined) {
        metaUnset.push(key);
      } else {
        metaSet[key] = nextVal;
      }
    }
  }
  const metaDelta =
    Object.keys(metaSet).length > 0 || metaUnset.length > 0
      ? { set: metaSet, unset: metaUnset }
      : undefined;

  if (!nodesDelta && !edgesDelta && !linksDelta && !metaDelta) {
    return undefined;
  }

  return {
    kind: "workflow",
    ...(nodesDelta && { nodes: nodesDelta }),
    ...(edgesDelta && { edges: edgesDelta }),
    ...(linksDelta && { links: linksDelta }),
    ...(metaDelta && { meta: metaDelta })
  };
}

/**
 * `OptimisticDocumentHandle<Workflow>` backed by two `WorkflowDocumentHandle`
 * instances in WASM linear memory (`confirmedHandle` and `optimisticHandle`).
 *
 * Normal edits (`applyOptimisticMutation`, `applyOptimisticDelta`,
 * `applyConfirmedDelta`) stay strictly inside WASM linear memory and cross the
 * JS/WASM boundary only with compact ops and incremental `WorkflowDocumentDelta`
 * payloads — never re-serializing the whole graph per edit.
 */
export class WasmWorkflowOptimisticHandle
  implements OptimisticDocumentHandle<Workflow>
{
  private readonly core: WorkflowCoreModule;
  private confirmedHandle: WorkflowDocumentHandle;
  private optimisticHandle: WorkflowDocumentHandle;
  private replayPrevDoc: Workflow | null = null;
  private postInFlightSnapshotJson: string | null = null;
  private _disposed = false;

  constructor(core: WorkflowCoreModule, initialDocument: Workflow) {
    this.core = core;
    const initialJson = JSON.stringify(initialDocument);
    this.confirmedHandle = core.createWorkflowHandle(initialJson);
    try {
      this.optimisticHandle = core.createWorkflowHandle(initialJson);
    } catch (error) {
      this.confirmedHandle.dispose();
      throw error;
    }
  }

  get disposed(): boolean {
    return this._disposed;
  }

  private readSnapshot(handle: WorkflowDocumentHandle): Workflow {
    const res = handle.getSnapshot(0);
    const envelope = parseJsonRecord(res.json);
    if (res.status !== NT_DOC_STATUS_OK || !envelope || envelope["ok"] !== true) {
      throw new Error(`Failed to read workflow snapshot from WASM: ${res.json}`);
    }
    if (isString(envelope["snapshot"])) {
      const parsed = parseJsonRecord(envelope["snapshot"]);
      if (parsed) {
        return parsed as unknown as Workflow;
      }
    }
    if (isRecord(envelope["document"])) {
      return envelope["document"] as unknown as Workflow;
    }
    throw new Error(`Failed to read workflow snapshot from WASM: ${res.json}`);
  }

  getConfirmedDoc(): Workflow {
    this.assertNotDisposed();
    return this.readSnapshot(this.confirmedHandle);
  }

  getOptimisticDoc(): Workflow {
    this.assertNotDisposed();
    return this.readSnapshot(this.optimisticHandle);
  }

  resetConfirmed(doc: Workflow): void {
    this.assertNotDisposed();
    const json = JSON.stringify(doc);
    const nextConfirmed = this.core.createWorkflowHandle(json);
    let nextOptimistic: WorkflowDocumentHandle;
    try {
      nextOptimistic = this.core.createWorkflowHandle(json);
    } catch (error) {
      nextConfirmed.dispose();
      throw error;
    }
    this.confirmedHandle.dispose();
    this.optimisticHandle.dispose();
    this.confirmedHandle = nextConfirmed;
    this.optimisticHandle = nextOptimistic;
    this.postInFlightSnapshotJson = null;
  }

  applyConfirmedDelta(delta: DocumentDelta): OptimisticConfirmedDeltaResult {
    this.assertNotDisposed();
    const res = this.confirmedHandle.applyDelta(JSON.stringify(delta));
    const envelope = parseJsonRecord(res.json);
    if (res.status !== NT_DOC_STATUS_OK || !envelope || envelope["ok"] !== true) {
      throw new Error(`Failed to apply confirmed workflow delta: ${res.json}`);
    }
    const inverseDelta = isRecord(envelope["inverseDelta"])
      ? (envelope["inverseDelta"] as DocumentDelta)
      : undefined;
    return { ...(inverseDelta !== undefined && { inverseDelta }) };
  }

  promotePostInFlightToConfirmed(
    spec: OptimisticInFlightSpec
  ): OptimisticConfirmedDeltaResult {
    this.assertNotDisposed();

    if (spec.deltas && spec.deltas.length > 0) {
      let lastInverse: DocumentDelta | undefined;
      for (const delta of spec.deltas) {
        const res = this.applyConfirmedDelta(delta);
        if (res.inverseDelta) {
          lastInverse = res.inverseDelta;
        }
      }
      this.postInFlightSnapshotJson = null;
      return { ...(lastInverse !== undefined && { inverseDelta: lastInverse }) };
    }

    const contractsJson = spec.nodeTypeContracts
      ? JSON.stringify(spec.nodeTypeContracts)
      : "";
    if (spec.kind === "op" && spec.op && spec.idSeed) {
      const res = this.confirmedHandle.applyOp(
        JSON.stringify(spec.op),
        spec.idSeed,
        0,
        contractsJson
      );
      const envelope = parseJsonRecord(res.json);
      this.postInFlightSnapshotJson = null;
      if (res.status === NT_DOC_STATUS_OK && envelope && envelope["ok"] === true) {
        const inverseDelta = isRecord(envelope["inverseDelta"])
          ? (envelope["inverseDelta"] as DocumentDelta)
          : undefined;
        return { ...(inverseDelta !== undefined && { inverseDelta }) };
      }
    } else if (spec.kind === "batch" && spec.ops && spec.idSeed) {
      const res = this.confirmedHandle.applyBatch(
        JSON.stringify(spec.ops),
        spec.idSeed,
        contractsJson
      );
      const envelope = parseJsonRecord(res.json);
      this.postInFlightSnapshotJson = null;
      if (res.status === NT_DOC_STATUS_OK && envelope && envelope["ok"] === true) {
        const inverseDelta = isRecord(envelope["inverseDelta"])
          ? (envelope["inverseDelta"] as DocumentDelta)
          : undefined;
        return { ...(inverseDelta !== undefined && { inverseDelta }) };
      }
    }

    if (this.postInFlightSnapshotJson !== null) {
      const nextConfirmed = this.core.createWorkflowHandle(
        this.postInFlightSnapshotJson
      );
      this.confirmedHandle.dispose();
      this.confirmedHandle = nextConfirmed;
      this.postInFlightSnapshotJson = null;
    }
    return {};
  }

  applyOptimisticMutation(args: {
    readonly kind: "op" | "batch";
    readonly op?: DocumentOperation;
    readonly ops?: readonly DocumentOperation[];
    readonly idSeed: string;
    readonly nodeTypeContracts?: Readonly<Record<string, NodeTypeContract>>;
  }): OptimisticHandleApplyResult {
    this.assertNotDisposed();
    const contractsJson = args.nodeTypeContracts
      ? JSON.stringify(args.nodeTypeContracts)
      : "";
    const res =
      args.kind === "op"
        ? this.optimisticHandle.applyOp(
            JSON.stringify(args.op),
            args.idSeed,
            0,
            contractsJson
          )
        : this.optimisticHandle.applyBatch(
            JSON.stringify(args.ops ?? []),
            args.idSeed,
            contractsJson
          );
    const envelope = parseJsonRecord(res.json);
    if (res.status !== NT_DOC_STATUS_OK || !envelope || envelope["ok"] !== true) {
      return parseCoreError(res.status, envelope);
    }
    const delta = isRecord(envelope["delta"])
      ? (envelope["delta"] as DocumentDelta)
      : undefined;
    const inverseDelta = isRecord(envelope["inverseDelta"])
      ? (envelope["inverseDelta"] as DocumentDelta)
      : undefined;
    const idMap = extractIdMap(envelope["idMap"]);
    return {
      ok: true,
      changed: envelope["changed"] === true,
      ...(delta !== undefined && { delta }),
      ...(inverseDelta !== undefined && { inverseDelta }),
      ...(idMap !== undefined && { idMap })
    };
  }

  applyOptimisticDelta(delta: DocumentDelta): OptimisticHandleApplyResult {
    this.assertNotDisposed();
    const res = this.optimisticHandle.applyDelta(JSON.stringify(delta));
    const envelope = parseJsonRecord(res.json);
    if (res.status !== NT_DOC_STATUS_OK || !envelope || envelope["ok"] !== true) {
      return parseCoreError(res.status, envelope);
    }
    const inverseDelta = isRecord(envelope["inverseDelta"])
      ? (envelope["inverseDelta"] as DocumentDelta)
      : undefined;
    return {
      ok: true,
      changed: envelope["changed"] === true,
      delta,
      ...(inverseDelta !== undefined && { inverseDelta })
    };
  }

  beginReplayFromConfirmed(): void {
    this.assertNotDisposed();
    this.replayPrevDoc = this.readSnapshot(this.optimisticHandle);
    const confirmedDoc = this.readSnapshot(this.confirmedHandle);
    const nextOptimistic = this.core.createWorkflowHandle(
      JSON.stringify(confirmedDoc)
    );
    this.optimisticHandle.dispose();
    this.optimisticHandle = nextOptimistic;
    this.postInFlightSnapshotJson = null;
  }

  markPostInFlightRoot(): void {
    // Only capture a snapshot fallback lazily when needed; normal promotions
    // apply `spec.deltas` or `spec.op`/`spec.ops` directly inside WASM.
    this.postInFlightSnapshotJson = null;
  }

  finishReplay(): DocumentDelta | undefined {
    this.assertNotDisposed();
    const prevDoc = this.replayPrevDoc;
    this.replayPrevDoc = null;
    if (!prevDoc) {
      return undefined;
    }
    const nextDoc = this.readSnapshot(this.optimisticHandle);
    return diffWorkflowDocuments(prevDoc, nextDoc);
  }

  /** Idempotent disposal (safe across React StrictMode double-unmount). */
  dispose(): void {
    if (this._disposed) {
      return;
    }
    this._disposed = true;
    this.replayPrevDoc = null;
    this.postInFlightSnapshotJson = null;
    this.confirmedHandle.dispose();
    this.optimisticHandle.dispose();
  }

  private assertNotDisposed(): void {
    if (this._disposed) {
      throw new Error("WasmWorkflowOptimisticHandle has been disposed");
    }
  }
}

// ── tRPC `documents.live.*` DocumentBackend Adapter ─────────────────────────

/** Minimal structural subset of `trpcClient.documents.live` used by Web sessions. */
export interface DocumentsLiveTrpcClient {
  readonly getSnapshot: {
    query(input: {
      kind: LiveDocumentKind;
      id: string;
      scope?: { projects: "*" | string[] };
    }): Promise<DocumentSnapshotResult>;
  };
  readonly getDeltasSince: {
    query(input: {
      kind: LiveDocumentKind;
      id: string;
      fromRevision: number;
      scope?: { projects: "*" | string[] };
    }): Promise<DocumentDeltasSinceResult>;
  };
  readonly applyOp: {
    mutate(
      input: Omit<ApplyDocumentOpRequest, "userId" | "scope"> & {
        scope?: { projects: "*" | string[] };
      }
    ): Promise<DocumentMutationOutcome>;
  };
  readonly applyBatch: {
    mutate(
      input: Omit<ApplyDocumentBatchRequest, "userId" | "scope"> & {
        scope?: { projects: "*" | string[] };
      }
    ): Promise<DocumentMutationOutcome>;
  };
  readonly commitPatch: {
    mutate(
      input: Omit<CommitDocumentPatchRequest, "userId" | "scope"> & {
        scope?: { projects: "*" | string[] };
      }
    ): Promise<DocumentMutationOutcome>;
  };
  readonly undo: {
    mutate(
      input: Omit<DocumentUndoRequest, "userId" | "scope"> & {
        scope?: { projects: "*" | string[] };
      }
    ): Promise<DocumentMutationOutcome>;
  };
  readonly redo: {
    mutate(
      input: Omit<DocumentUndoRequest, "userId" | "scope"> & {
        scope?: { projects: "*" | string[] };
      }
    ): Promise<DocumentMutationOutcome>;
  };
  readonly checkpoint: {
    mutate(
      input: Omit<DocumentCheckpointRequest, "userId" | "scope"> & {
        scope?: { projects: "*" | string[] };
      }
    ): Promise<DocumentCheckpointOutcome>;
  };
  readonly uiHint: {
    mutate(
      input: Omit<DocumentUiHintRequest, "userId" | "scope"> & {
        scope?: { projects: "*" | string[] };
      }
    ): Promise<{ ok: true }>;
  };
}

function toMutableScope(
  scope: { readonly projects: "*" | readonly string[] } | undefined
): { projects: "*" | string[] } | undefined {
  if (!scope) return undefined;
  return {
    projects: scope.projects === "*" ? "*" : [...scope.projects]
  };
}

interface TrpcErrorDataShape {
  readonly code?: unknown;
  readonly apiCode?: unknown;
  readonly conflictCode?: unknown;
  readonly currentRevision?: unknown;
  readonly currentUpdatedAt?: unknown;
  readonly failedIndex?: unknown;
  readonly details?: unknown;
}

/**
 * Normalizes a tRPC `documents.live.*` error shape into a typed error
 * consumable by `OptimisticDocumentSession` (preserving `conflictCode`,
 * `currentRevision`, `failedIndex`, and `details`).
 */
export function extractTrpcLiveErrorMeta(error: unknown): {
  readonly trpcCode?: string;
  readonly conflictCode?: DocumentConflictCode;
  readonly currentRevision?: number;
  readonly currentUpdatedAt?: string;
  readonly failedIndex?: number;
  readonly details?: Record<string, unknown>;
  readonly message: string;
} {
  const message = error instanceof Error ? error.message : String(error);
  if (!isRecord(error)) {
    return { message };
  }
  const data = isRecord(error["data"])
    ? (error["data"] as TrpcErrorDataShape)
    : undefined;
  if (!data) {
    return { message };
  }
  const trpcCode = isString(data.code) ? data.code : undefined;
  const parsedConflict = documentConflictCodeSchema.safeParse(data.conflictCode);
  const currentRevision =
    typeof data.currentRevision === "number" ? data.currentRevision : undefined;
  const currentUpdatedAt = isString(data.currentUpdatedAt)
    ? data.currentUpdatedAt
    : undefined;
  const failedIndex =
    typeof data.failedIndex === "number" ? data.failedIndex : undefined;
  const details = isRecord(data.details) ? data.details : undefined;
  return {
    trpcCode,
    conflictCode: parsedConflict.success ? parsedConflict.data : undefined,
    currentRevision,
    currentUpdatedAt,
    failedIndex,
    details,
    message
  };
}

/**
 * Maps a tRPC `documents.live.*` client error into the typed `DocumentBackendError`
 * subclass that `OptimisticDocumentSession` expects for 409 rebase, cross-user
 * undo prompts, 400 validation rollback, and 503 retry backoff.
 */
export function mapTrpcLiveError(error: unknown): Error {
  if (isDocumentBackendError(error)) {
    return error;
  }
  const meta = extractTrpcLiveErrorMeta(error);
  const details = meta.details as DocumentErrorDetails | undefined;
  const baseOptions = {
    ...(meta.currentRevision !== undefined && {
      currentRevision: meta.currentRevision
    }),
    ...(meta.currentUpdatedAt !== undefined && {
      currentUpdatedAt: meta.currentUpdatedAt
    }),
    ...(meta.failedIndex !== undefined && { failedIndex: meta.failedIndex }),
    ...(details !== undefined && { details }),
    cause: error
  };

  if (meta.conflictCode !== undefined || meta.trpcCode === "CONFLICT") {
    return new DocumentConflictError(
      meta.conflictCode ?? "revision_conflict",
      meta.message,
      baseOptions
    );
  }
  switch (meta.trpcCode) {
    case "BAD_REQUEST":
      return new DocumentValidationError(meta.message, baseOptions);
    case "FORBIDDEN":
    case "UNAUTHORIZED":
      return new DocumentForbiddenError(meta.message, baseOptions);
    case "NOT_FOUND":
      return new DocumentNotFoundError(meta.message, baseOptions);
    case "PAYLOAD_TOO_LARGE":
      return new DocumentPayloadTooLargeError(meta.message, baseOptions);
    case "NOT_IMPLEMENTED":
      return new DocumentUnsupportedError(meta.message, baseOptions);
    case "SERVICE_UNAVAILABLE":
    case "TIMEOUT":
    case "INTERNAL_SERVER_ERROR":
      return new DocumentUnavailableError(meta.message, baseOptions);
    default:
      return error instanceof Error ? error : new DocumentBackendError("unavailable", meta.message, baseOptions);
  }
}

/**
 * Error mapper hook so callers can map tRPC client errors into
 * `@nodetool-ai/document-services` error classes cleanly.
 */
export type TrpcErrorMapper = (error: unknown) => Error;

/**
 * Creates a `DocumentBackend` backed by `trpcClient.documents.live.*`.
 */
export function createTrpcDocumentBackend(
  liveClient?: DocumentsLiveTrpcClient,
  mapError: TrpcErrorMapper = mapTrpcLiveError
): DocumentBackend {
  const resolveClient = (): DocumentsLiveTrpcClient => {
    if (liveClient) {
      return liveClient;
    }
    const client = trpcClient as unknown as {
      documents?: { live?: DocumentsLiveTrpcClient };
    };
    if (!client.documents?.live) {
      throw new Error("tRPC documents.live client is unavailable");
    }
    return client.documents.live;
  };

  const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (error) {
      if (mapError) {
        throw mapError(error);
      }
      throw error;
    }
  };

  return {
    getSnapshot<TDoc = unknown>(req: {
      userId: string;
      kind: LiveDocumentKind;
      id: string;
      scope?: { readonly projects: "*" | readonly string[] };
    }): Promise<DocumentSnapshotResult<TDoc>> {
      return wrap(async () => {
        const result = await resolveClient().getSnapshot.query({
          kind: req.kind,
          id: req.id,
          scope: toMutableScope(req.scope)
        });
        return result as DocumentSnapshotResult<TDoc>;
      });
    },

    getDeltasSince(req): Promise<DocumentDeltasSinceResult> {
      return wrap(() =>
        resolveClient().getDeltasSince.query({
          kind: req.kind,
          id: req.id,
          fromRevision: req.fromRevision,
          scope: toMutableScope(req.scope)
        })
      );
    },

    applyOp(req): Promise<DocumentMutationOutcome> {
      const { userId: _userId, scope, ...rest } = req;
      return wrap(() =>
        resolveClient().applyOp.mutate({
          ...rest,
          scope: toMutableScope(scope)
        })
      );
    },

    applyBatch(req): Promise<DocumentMutationOutcome> {
      const { userId: _userId, scope, ...rest } = req;
      return wrap(() =>
        resolveClient().applyBatch.mutate({
          ...rest,
          scope: toMutableScope(scope)
        })
      );
    },

    commitPatch(req): Promise<DocumentMutationOutcome> {
      const { userId: _userId, scope, ...rest } = req;
      return wrap(() =>
        resolveClient().commitPatch.mutate({
          ...rest,
          scope: toMutableScope(scope)
        })
      );
    },

    undo(req): Promise<DocumentMutationOutcome> {
      const { userId: _userId, scope, ...rest } = req;
      return wrap(() =>
        resolveClient().undo.mutate({
          ...rest,
          scope: toMutableScope(scope)
        })
      );
    },

    redo(req): Promise<DocumentMutationOutcome> {
      const { userId: _userId, scope, ...rest } = req;
      return wrap(() =>
        resolveClient().redo.mutate({
          ...rest,
          scope: toMutableScope(scope)
        })
      );
    },

    checkpoint(req): Promise<DocumentCheckpointOutcome> {
      const { userId: _userId, scope, ...rest } = req;
      return wrap(() =>
        resolveClient().checkpoint.mutate({
          ...rest,
          scope: toMutableScope(scope)
        })
      );
    },

    async emitUiHint(req): Promise<void> {
      const { userId: _userId, scope, ...rest } = req;
      await wrap(() =>
        resolveClient().uiHint.mutate({
          ...rest,
          scope: toMutableScope(scope)
        })
      );
    },

    saveLegacy(): Promise<never> {
      return Promise.reject(
        new Error("saveLegacy is unsupported on trpc live DocumentBackend")
      );
    }
  };
}

// ── Incremental Delta -> ReactFlow In-Place Patcher ─────────────────────────

export interface WorkflowPatchableState {
  readonly workflow: WorkflowAttributes;
  readonly nodes: Node<NodeData>[];
  readonly edges: Edge[];
  readonly links: GraphLink[];
  readonly draftPositions?: Readonly<Record<string, XYPosition>>;
}

export interface WorkflowPatchedState {
  readonly workflow: WorkflowAttributes;
  readonly nodes: Node<NodeData>[];
  readonly edges: Edge[];
  readonly links: GraphLink[];
}

/**
 * Patches ReactFlow `nodes`, `edges`, `links`, and `workflow` attributes in
 * place from an incremental `WorkflowDocumentDelta` while preserving:
 * - ReactFlow `viewport` (untouched by this patch)
 * - Transient runtime state (`selected`, `dragging`, `resizing`, `measured`)
 * - Active `draftPositions` during an interactive drag gesture
 * - Reference identity of untouched nodes and edges
 */
export function applyWorkflowDeltaToState(
  state: WorkflowPatchableState,
  delta: WorkflowDocumentDelta
): WorkflowPatchedState {
  let nextWorkflow = state.workflow;
  if (delta.meta) {
    const updated: Record<string, unknown> = {
      ...(nextWorkflow as unknown as Record<string, unknown>)
    };
    let metaChanged = false;
    for (const [key, value] of Object.entries(delta.meta.set)) {
      updated[key] = value;
      metaChanged = true;
    }
    for (const key of delta.meta.unset) {
      if (key in updated) {
        delete updated[key];
        metaChanged = true;
      }
    }
    if (metaChanged) {
      nextWorkflow = updated as unknown as WorkflowAttributes;
    }
  }

  let nextNodes = state.nodes;
  if (
    delta.nodes &&
    (delta.nodes.removed.length > 0 || delta.nodes.upserted.length > 0)
  ) {
    const removedSet = new Set(delta.nodes.removed);
    const upsertedMap = new Map<string, GraphNode>();
    for (const rawNode of delta.nodes.upserted) {
      if (isString(rawNode["id"]) && rawNode["id"].length > 0) {
        upsertedMap.set(rawNode["id"], rawNode as unknown as GraphNode);
      }
    }

    const updatedNodes: Node<NodeData>[] = [];
    const seenIds = new Set<string>();
    const workflowRef = { id: nextWorkflow.id };

    for (const existing of state.nodes) {
      if (removedSet.has(existing.id)) {
        continue;
      }
      const incoming = upsertedMap.get(existing.id);
      if (!incoming) {
        updatedNodes.push(existing);
        seenIds.add(existing.id);
        continue;
      }
      const converted = graphNodeToReactFlowNode(workflowRef, incoming);
      const draftPos = state.draftPositions?.[existing.id];
      const patched: Node<NodeData> = {
        ...converted,
        selected: existing.selected,
        dragging: existing.dragging,
        resizing: existing.resizing,
        measured: existing.measured,
        position: draftPos ?? converted.position
      };
      updatedNodes.push(patched);
      seenIds.add(existing.id);
    }

    for (const [id, incoming] of upsertedMap.entries()) {
      if (seenIds.has(id) || removedSet.has(id)) {
        continue;
      }
      const converted = graphNodeToReactFlowNode(workflowRef, incoming);
      const draftPos = state.draftPositions?.[id];
      updatedNodes.push(
        draftPos ? { ...converted, position: draftPos } : converted
      );
      seenIds.add(id);
    }

    nextNodes = orderParentsFirst(updatedNodes);
  }

  let nextEdges = state.edges;
  if (
    delta.edges &&
    (delta.edges.removed.length > 0 || delta.edges.upserted.length > 0)
  ) {
    const removedSet = new Set(delta.edges.removed);
    const upsertedMap = new Map<string, GraphEdge>();
    for (const rawEdge of delta.edges.upserted) {
      if (isString(rawEdge["id"]) && rawEdge["id"].length > 0) {
        upsertedMap.set(rawEdge["id"], rawEdge as unknown as GraphEdge);
      }
    }

    const updatedEdges: Edge[] = [];
    const seenIds = new Set<string>();
    for (const existing of state.edges) {
      if (removedSet.has(existing.id)) {
        continue;
      }
      const incoming = upsertedMap.get(existing.id);
      if (!incoming) {
        updatedEdges.push(existing);
        seenIds.add(existing.id);
        continue;
      }
      const converted = graphEdgeToReactFlowEdge(incoming);
      updatedEdges.push({
        ...converted,
        selected: existing.selected
      });
      seenIds.add(existing.id);
    }

    for (const [id, incoming] of upsertedMap.entries()) {
      if (seenIds.has(id) || removedSet.has(id)) {
        continue;
      }
      updatedEdges.push(graphEdgeToReactFlowEdge(incoming));
      seenIds.add(id);
    }

    nextEdges = updatedEdges;
  }

  let nextLinks = state.links;
  if (
    delta.links &&
    (delta.links.removed.length > 0 || delta.links.upserted.length > 0)
  ) {
    const removedSet = new Set(delta.links.removed);
    const upsertedMap = new Map<string, GraphLink>();
    for (const rawLink of delta.links.upserted) {
      if (isString(rawLink["id"]) && rawLink["id"].length > 0) {
        upsertedMap.set(rawLink["id"], rawLink as unknown as GraphLink);
      }
    }
    const updatedLinks: GraphLink[] = [];
    const seenIds = new Set<string>();
    for (const existing of state.links) {
      if (removedSet.has(existing.id)) {
        continue;
      }
      const incoming = upsertedMap.get(existing.id);
      updatedLinks.push(incoming ?? existing);
      seenIds.add(existing.id);
    }
    for (const [id, incoming] of upsertedMap.entries()) {
      if (!seenIds.has(id) && !removedSet.has(id)) {
        updatedLinks.push(incoming);
        seenIds.add(id);
      }
    }
    nextLinks = pruneGraphLinks(
      new Set(nextNodes.map((n) => n.id)),
      updatedLinks
    );
  } else if (nextNodes !== state.nodes) {
    const pruned = pruneGraphLinks(
      new Set(nextNodes.map((n) => n.id)),
      state.links
    );
    if (pruned.length !== state.links.length) {
      nextLinks = pruned;
    }
  }

  return {
    workflow: nextWorkflow,
    nodes: nextNodes,
    edges: nextEdges,
    links: nextLinks
  };
}

// ── ResourceChangeUpdate -> DocumentChangeEvent Translation ─────────────────

/**
 * Translates a WebSocket `resource_change` workflow frame into the canonical
 * `DocumentChangeEvent` expected by `OptimisticDocumentSession.handleChangeEvent`.
 */
export function resourceChangeToDocumentChangeEvent(
  update: ResourceChangeUpdate
): DocumentChangeEvent | null {
  if (update.resource_type !== "workflow" || !isString(update.resource?.id)) {
    return null;
  }
  if (update.event !== "updated" && update.event !== "ui_hint") {
    return null;
  }

  const hasLiveFields =
    typeof update.revision === "number" ||
    typeof update.base_revision === "number" ||
    isString(update.mutation_id) ||
    update.delta !== undefined ||
    update.delta_omitted === true ||
    update.history !== undefined ||
    update.ui_hint !== undefined;

  if (!hasLiveFields) {
    return null;
  }

  const revision = typeof update.revision === "number" ? update.revision : 0;
  const baseRevision =
    typeof update.base_revision === "number"
      ? update.base_revision
      : Math.max(0, revision - 1);

  return {
    kind: "workflow",
    id: update.resource.id,
    revision,
    baseRevision,
    ...(isString(update.mutation_id) && { mutationId: update.mutation_id }),
    ...(isString(update.writer_instance) && {
      writerInstance: update.writer_instance
    }),
    ...(update.delta !== undefined && {
      delta: update.delta as DocumentDelta
    }),
    ...(update.delta_omitted === true && { deltaOmitted: true }),
    ...(update.history !== undefined && { history: update.history }),
    ...(update.ui_hint !== undefined && { uiHint: update.ui_hint })
  };
}

// ── WorkflowLiveSession Controller ──────────────────────────────────────────

export interface WorkflowLiveOpOptions {
  readonly label?: string;
  readonly groupId?: string;
  readonly allowIndependent?: boolean;
  readonly requiresMutationId?: string;
  readonly nodeTypeContracts?: Readonly<Record<string, NodeTypeContract>>;
}

export interface WorkflowLiveSessionOptions {
  readonly workflowId: string;
  readonly initialWorkflow: Workflow;
  readonly initialRevision?: number;
  readonly initialHistory?: DocumentHistorySummary;
  readonly userId?: string;
  readonly editingInstance?: string;
  readonly backend?: DocumentBackend;
  readonly trpcLiveClient?: DocumentsLiveTrpcClient;
  readonly mapTrpcError?: TrpcErrorMapper;
  readonly loadWorkflowCore?: () => Promise<WorkflowCoreModule>;
  readonly getMetadata?: () => Readonly<Record<string, NodeMetadata>>;
  readonly getNodes?: () => ReadonlyArray<{ id: string; type?: string }>;
  readonly fetchInitialSnapshot?: boolean;
  readonly onDelta?: (delta: WorkflowDocumentDelta) => void;
  readonly onSnapshotReset?: (doc: Workflow, revision: number) => void;
  readonly onHistoryChange?: (history: DocumentHistorySummary) => void;
  readonly onRevisionChange?: (revision: number) => void;
  readonly onConflict?: (notice: OptimisticConflictNotice) => void;
  readonly onCrossUserUndoRequired?: (prompt: CrossUserUndoPrompt) => void;
  readonly onUiHint?: (hint: DocumentUiHintEvent) => void;
}

type BufferedAction =
  | {
      readonly kind: "op";
      readonly op: WorkflowOperation;
      readonly options?: WorkflowLiveOpOptions;
    }
  | {
      readonly kind: "batch";
      readonly ops: readonly WorkflowOperation[];
      readonly options?: WorkflowLiveOpOptions;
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
      readonly event: DocumentChangeEvent;
    };

export class WorkflowLiveSession {
  readonly workflowId: string;
  readonly editingInstance: string;
  readonly ready: Promise<void>;

  private readonly userId: string;
  private readonly backend: DocumentBackend;
  private readonly getMetadata: () => Readonly<Record<string, NodeMetadata>>;
  private readonly getNodes?: () => ReadonlyArray<{ id: string; type?: string }>;
  private readonly nodeTypeCache = new Map<string, string>();
  private readonly onDelta?: (delta: WorkflowDocumentDelta) => void;
  private readonly onSnapshotReset?: (doc: Workflow, revision: number) => void;
  private readonly onHistoryChange?: (history: DocumentHistorySummary) => void;
  private readonly onRevisionChange?: (revision: number) => void;
  private readonly onConflict?: (notice: OptimisticConflictNotice) => void;
  private readonly onCrossUserUndoRequired?: (prompt: CrossUserUndoPrompt) => void;
  private readonly onUiHint?: (hint: DocumentUiHintEvent) => void;

  private handle: WasmWorkflowOptimisticHandle | null = null;
  private session: OptimisticDocumentSession<Workflow> | null = null;
  private bufferedActions: BufferedAction[] = [];
  private latestHistory: DocumentHistorySummary;
  private latestRevision: number;
  private unregisterRegistry: (() => void) | null = null;
  private disposed = false;

  constructor(options: WorkflowLiveSessionOptions) {
    this.workflowId = options.workflowId;
    this.userId = options.userId ?? "current";
    this.editingInstance =
      options.editingInstance ??
      editingInstanceFor("workflow", options.workflowId);
    this.backend =
      options.backend ??
      createTrpcDocumentBackend(options.trpcLiveClient, options.mapTrpcError);
    this.getMetadata =
      options.getMetadata ?? (() => useMetadataStore.getState().metadata);
    this.getNodes = options.getNodes;
    for (const node of options.initialWorkflow.graph?.nodes ?? []) {
      if (isString(node.id) && isString(node.type)) {
        this.nodeTypeCache.set(node.id, node.type);
      }
    }
    this.onDelta = options.onDelta;
    this.onSnapshotReset = options.onSnapshotReset;
    this.onHistoryChange = options.onHistoryChange;
    this.onRevisionChange = options.onRevisionChange;
    this.onConflict = options.onConflict;
    this.onCrossUserUndoRequired = options.onCrossUserUndoRequired;
    this.onUiHint = options.onUiHint;

    const initialRevFromDoc = (
      options.initialWorkflow as unknown as { revision?: unknown }
    ).revision;
    this.latestRevision =
      options.initialRevision ??
      (typeof initialRevFromDoc === "number" ? initialRevFromDoc : 0);
    this.latestHistory = options.initialHistory
      ? { ...options.initialHistory }
      : { ...EMPTY_DOCUMENT_HISTORY_SUMMARY };

    this.unregisterRegistry = registerWorkflowLiveSession(
      this.workflowId,
      this
    );

    const loadCore = options.loadWorkflowCore ?? loadWorkflowWasmModule;
    this.ready = this.initialize(
      loadCore,
      options.initialWorkflow,
      options.fetchInitialSnapshot ?? false
    );
  }

  private async initialize(
    loadCore: () => Promise<WorkflowCoreModule>,
    initialWorkflow: Workflow,
    fetchInitialSnapshot: boolean
  ): Promise<void> {
    let baseDoc = initialWorkflow;
    let baseRevision = this.latestRevision;
    let baseHistory = this.latestHistory;

    const [core, snapshot] = await Promise.all([
      loadCore(),
      fetchInitialSnapshot
        ? this.backend
            .getSnapshot<Workflow>({
              userId: this.userId,
              kind: "workflow",
              id: this.workflowId
            })
            .catch(() => null)
        : Promise.resolve(null)
    ]);

    if (this.disposed) {
      return;
    }

    if (
      snapshot &&
      isRecord(snapshot.document) &&
      typeof snapshot.revision === "number"
    ) {
      baseDoc = snapshot.document;
      baseRevision = snapshot.revision;
      baseHistory = snapshot.history
        ? { ...snapshot.history }
        : { ...EMPTY_DOCUMENT_HISTORY_SUMMARY };
      this.latestRevision = baseRevision;
      this.latestHistory = baseHistory;
      this.nodeTypeCache.clear();
      for (const node of baseDoc.graph?.nodes ?? []) {
        if (isString(node.id) && isString(node.type)) {
          this.nodeTypeCache.set(node.id, node.type);
        }
      }
      this.onSnapshotReset?.(baseDoc, baseRevision);
      this.onRevisionChange?.(baseRevision);
      this.onHistoryChange?.(baseHistory);
    }

    const handle = new WasmWorkflowOptimisticHandle(core, baseDoc);
    if (this.disposed) {
      handle.dispose();
      return;
    }

    const session = new OptimisticDocumentSession<Workflow>({
      backend: this.backend,
      handle,
      kind: "workflow",
      id: this.workflowId,
      userId: this.userId,
      editingInstance: this.editingInstance,
      initialRevision: baseRevision,
      initialHistory: baseHistory,
      onDelta: (delta) => {
        if (this.disposed) return;
        const rev = session.getConfirmedRevision();
        if (rev !== this.latestRevision) {
          this.latestRevision = rev;
          this.onRevisionChange?.(rev);
        }
        if (delta.kind === "workflow") {
          const wfDelta = delta as WorkflowDocumentDelta;
          this.updateNodeTypeCacheFromDelta(wfDelta);
          this.onDelta?.(wfDelta);
        }
      },
      onHistoryChange: (history) => {
        if (this.disposed) return;
        this.latestHistory = history;
        const rev = session.getConfirmedRevision();
        if (rev !== this.latestRevision) {
          this.latestRevision = rev;
          this.onRevisionChange?.(rev);
        }
        this.onHistoryChange?.(history);
      },
      onConflict: (notice) => {
        if (!this.disposed) {
          this.onConflict?.(notice);
        }
      },
      onCrossUserUndoRequired: (prompt) => {
        if (!this.disposed) {
          this.onCrossUserUndoRequired?.(prompt);
        }
      },
      onUiHint: (hint) => {
        if (!this.disposed) {
          this.onUiHint?.(hint);
        }
      }
    });

    this.handle = handle;
    this.session = session;

    const queued = this.bufferedActions.splice(0, this.bufferedActions.length);
    for (const action of queued) {
      if (this.disposed) break;
      switch (action.kind) {
        case "op":
          this.applyOp(action.op, action.options);
          break;
        case "batch":
          this.applyBatch(action.ops, action.options);
          break;
        case "undo":
          this.undo({ allowCrossUserUndo: action.allowCrossUserUndo });
          break;
        case "redo":
          this.redo();
          break;
        case "remote":
          this.onRemoteEvent(action.event);
          break;
      }
    }
  }

  isReady(): boolean {
    return this.session !== null && !this.disposed;
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  getConfirmedRevision(): number {
    return this.session?.getConfirmedRevision() ?? this.latestRevision;
  }

  getHistorySummary(): DocumentHistorySummary {
    return this.session?.getHistorySummary() ?? this.latestHistory;
  }

  getStateSnapshot(): OptimisticSessionStateSnapshot | null {
    return this.session?.getStateSnapshot() ?? null;
  }

  getOptimisticDoc(): Workflow | null {
    return this.session ? this.session.getOptimisticDoc() : null;
  }

  getConfirmedDoc(): Workflow | null {
    return this.session ? this.session.getConfirmedDoc() : null;
  }

  private updateNodeTypeCacheFromDelta(delta: WorkflowDocumentDelta): void {
    if (!delta.nodes) return;
    for (const id of delta.nodes.removed) {
      this.nodeTypeCache.delete(id);
    }
    for (const rawNode of delta.nodes.upserted) {
      if (isString(rawNode["id"]) && isString(rawNode["type"])) {
        this.nodeTypeCache.set(rawNode["id"], rawNode["type"]);
      }
    }
  }

  private resolveContracts(
    ops: readonly WorkflowOperation[],
    explicit?: Readonly<Record<string, NodeTypeContract>>
  ): Readonly<Record<string, NodeTypeContract>> | undefined {
    if (explicit) {
      return explicit;
    }
    const currentNodes: ReadonlyArray<{ id: string; type?: string }> = this
      .getNodes
      ? this.getNodes()
      : Array.from(this.nodeTypeCache.entries(), ([id, type]) => ({
          id,
          type
        }));
    return collectNodeTypeContracts(ops, currentNodes, this.getMetadata());
  }

  /** Apply a single canonical workflow op optimistically in 0 ms. */
  applyOp(
    op: WorkflowOperation,
    options?: WorkflowLiveOpOptions
  ): OptimisticApplyResult | null {
    if (this.disposed) {
      return null;
    }
    if (!this.session) {
      this.bufferedActions.push({ kind: "op", op, options });
      return null;
    }
    const nodeTypeContracts = this.resolveContracts(
      [op],
      options?.nodeTypeContracts
    );
    return this.session.applyOp({
      op,
      label: options?.label,
      groupId: options?.groupId,
      allowIndependent: options?.allowIndependent,
      requiresMutationId: options?.requiresMutationId,
      nodeTypeContracts
    });
  }

  /** Apply an atomic batch of canonical workflow ops optimistically in 0 ms. */
  applyBatch(
    ops: readonly WorkflowOperation[],
    options?: WorkflowLiveOpOptions
  ): OptimisticApplyResult | null {
    if (this.disposed || ops.length === 0) {
      return null;
    }
    if (!this.session) {
      this.bufferedActions.push({ kind: "batch", ops: [...ops], options });
      return null;
    }
    const nodeTypeContracts = this.resolveContracts(
      ops,
      options?.nodeTypeContracts
    );
    return this.session.applyBatch({
      ops,
      label: options?.label,
      groupId: options?.groupId,
      nodeTypeContracts
    });
  }

  /** Optimistic Cmd+Z undo routed through `OptimisticDocumentSession`. */
  undo(
    options: { readonly allowCrossUserUndo?: boolean } = {}
  ): OptimisticUndoRedoResult | null {
    if (this.disposed) {
      return null;
    }
    if (!this.session) {
      this.bufferedActions.push({
        kind: "undo",
        allowCrossUserUndo: options.allowCrossUserUndo
      });
      return null;
    }
    return this.session.undo(options);
  }

  /** Optimistic Cmd+Shift+Z redo routed through `OptimisticDocumentSession`. */
  redo(): OptimisticUndoRedoResult | null {
    if (this.disposed) {
      return null;
    }
    if (!this.session) {
      this.bufferedActions.push({ kind: "redo" });
      return null;
    }
    return this.session.redo();
  }

  /** Route a remote `DocumentChangeEvent` into `OptimisticDocumentSession`. */
  onRemoteEvent(event: DocumentChangeEvent): void {
    if (this.disposed) {
      return;
    }
    if (!this.session) {
      this.bufferedActions.push({ kind: "remote", event });
      return;
    }
    this.session.handleChangeEvent(event);
    const rev = this.session.getConfirmedRevision();
    if (rev !== this.latestRevision) {
      this.latestRevision = rev;
      this.onRevisionChange?.(rev);
    }
  }

  /** Route a WebSocket `ResourceChangeUpdate` into `onRemoteEvent`. */
  handleResourceChange(update: ResourceChangeUpdate): boolean {
    const event = resourceChangeToDocumentChangeEvent(update);
    if (!event || event.id !== this.workflowId) {
      return false;
    }
    this.onRemoteEvent(event);
    return true;
  }

  /** Flush queued edits and create a server checkpoint via `documents.live.checkpoint`. */
  async checkpoint(
    options: {
      readonly name?: string;
      readonly saveType?: "autosave" | "manual" | "checkpoint";
    } = {}
  ): Promise<DocumentCheckpointOutcome> {
    await this.ready;
    if (this.disposed) {
      throw new Error("WorkflowLiveSession has been disposed");
    }
    await this.flush();
    return this.backend.checkpoint({
      userId: this.userId,
      kind: "workflow",
      id: this.workflowId,
      expectedRevision: this.getConfirmedRevision(),
      name: options.name,
      saveType: options.saveType
    });
  }

  /** Emit an ephemeral advisory `uiHint` (never persisted or buffered in Feed). */
  async emitUiHint(
    hintType: DocumentUiHintType,
    payload: Readonly<Record<string, unknown>>
  ): Promise<void> {
    if (this.disposed) {
      return;
    }
    await this.backend.emitUiHint({
      userId: this.userId,
      kind: "workflow",
      id: this.workflowId,
      hintType,
      payload,
      editingInstance: this.editingInstance
    });
  }

  /** Wait until initialization and all queued RPCs / catch-up requests settle. */
  async flush(): Promise<void> {
    await this.ready;
    if (this.disposed || !this.session) {
      return;
    }
    await this.session.flush();
  }

  /** Idempotent disposal safe across React StrictMode mount/unmount cycles. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.bufferedActions.length = 0;
    this.unregisterRegistry?.();
    this.unregisterRegistry = null;
    this.session?.dispose();
    this.session = null;
    this.handle?.dispose();
    this.handle = null;
  }
}

export function createWorkflowLiveSession(
  options: WorkflowLiveSessionOptions
): WorkflowLiveSession {
  return new WorkflowLiveSession(options);
}

// ── Active Live Workflow Session Registry (for ResourceChangeBus WS routing) ─

const activeWorkflowLiveSessions = new Map<string, WorkflowLiveSession>();

export function registerWorkflowLiveSession(
  workflowId: string,
  session: WorkflowLiveSession
): () => void {
  activeWorkflowLiveSessions.set(workflowId, session);
  return () => {
    if (activeWorkflowLiveSessions.get(workflowId) === session) {
      activeWorkflowLiveSessions.delete(workflowId);
    }
  };
}

export function getWorkflowLiveSession(
  workflowId: string
): WorkflowLiveSession | undefined {
  return activeWorkflowLiveSessions.get(workflowId);
}

/**
 * Routes an incoming WebSocket `resource_change` event to an active
 * `WorkflowLiveSession`, returning `true` when the live session handled it
 * (bypassing `workflowMerge.ts` and full-workflow reloads).
 */
export function dispatchWorkflowLiveResourceChange(
  update: ResourceChangeUpdate
): boolean {
  if (update.resource_type !== "workflow" || !isString(update.resource?.id)) {
    return false;
  }
  const session = activeWorkflowLiveSessions.get(update.resource.id);
  if (!session || session.isDisposed()) {
    return false;
  }
  return session.handleResourceChange(update);
}
