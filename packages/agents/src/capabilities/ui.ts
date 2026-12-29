/**
 * The `ui` capability module — the nine workflow-document tools.
 *
 * Wire names, descriptions, schemas and categories are unchanged. Each
 * capability's identity is a Zod schema (`uiToolSchemas`), so `inputSchema` is
 * derived with `zodToJsonSchema` from the `zodSchema` its spec carries, and
 * the argument check runs once per entrance in `validateCapabilityArgs`
 * (`./args.ts`) — never here.
 *
 * Routing order:
 * 1. `run.client` (live frontend renderer bridge, when present).
 * 2. `DocumentBackend` (`run.documentBackend` or process-wide resolver wired
 *    by `@nodetool-ai/websocket` / `@nodetool-ai/cli-execution`), translating
 *    all nine `ui_*` tools into canonical `documents.live.v1` ops (`applyOp`
 *    or atomic `applyBatch` labeled `"Agent edit"` for `ui_apply_graph_patch`,
 *    explicit `cascadeChildren: false` for group deletes, `nodeTypeContracts`
 *    from `run.nodeRegistry`, deterministic `idSeed`, returning integer
 *    `revision` alongside `document_revision`).
 * 3. Legacy fallback (`getWorkflow` / `applyWorkflowDocumentTool` /
 *    `updateWorkflow`) when a standalone test harness does not wire a
 *    `DocumentBackend`.
 */

import {
  isShortResourceId,
  workflowDocumentRevision,
  type DocumentDelta,
  type DocumentOperation,
  type NodeTypeContract,
  type WorkflowOperation
} from "@nodetool-ai/protocol";
import type { NodeMetadata, TypeMetadata } from "@nodetool-ai/node-sdk";
import {
  applyWorkflowDocumentTool,
  WORKFLOW_DOCUMENT_TOOL_NAMES,
  type WorkflowDocumentToolName
} from "@nodetool-ai/node-sdk";
import {
  graph as workflowGraphSchema,
  type Graph
} from "@nodetool-ai/protocol/api-schemas/workflows.js";
import { userIdOf } from "../tools/mcp-tool-support.js";
import { workflowDocumentSpec } from "./ui.specs.js";
import type {
  CapabilityExport,
  CapabilityImpl,
  CapabilityModule,
  CapabilityRun,
  WorkflowDocumentBackendPort
} from "./types.js";
import {
  requireCapabilityMethod,
  resolveCapabilityMethod
} from "./store-port.js";
import { isRecord, isString } from "../utils/type-guards.js";

export type DocumentBackendPortResolver = (
  userId: string
) => WorkflowDocumentBackendPort | null;

let installedBackendResolver: DocumentBackendPortResolver | null = null;

/**
 * Install (or clear) the process-wide `DocumentBackend` port resolver used by
 * headless `ui_*` workflow capabilities (wired by `@nodetool-ai/websocket`
 * and `@nodetool-ai/cli-execution`).
 */
export function setDocumentBackendPortResolver(
  resolver: DocumentBackendPortResolver | null
): void {
  installedBackendResolver = resolver;
}

/** Resolve the active headless `DocumentBackend` port for `userId`, or `null`. */
export function getDocumentBackendPort(
  userId: string
): WorkflowDocumentBackendPort | null {
  return installedBackendResolver ? installedBackendResolver(userId) : null;
}

const DYNAMIC_NODE_DATA_FIELDS = new Set([
  "dynamic_properties",
  "dynamic_inputs",
  "dynamic_outputs"
]);

const UI_NODE_DATA_FIELDS = new Set([
  "title",
  "color",
  "collapsed",
  "bypassed",
  "model_id",
  "endpoint_id",
  "selected_generation",
  "selected_generations"
]);

const AGENT_EDIT_LABEL = "Agent edit";

function newHex32Id(): string {
  return globalThis.crypto.randomUUID().replace(/-/g, "");
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function normalizePosition(
  value: unknown,
  fallbackIndex: number
): { x: number; y: number } {
  if (isRecord(value) && isFiniteNumber(value["x"]) && isFiniteNumber(value["y"])) {
    return { x: value["x"], y: value["y"] };
  }
  if (isString(value)) {
    const trimmed = value.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        return normalizePosition(JSON.parse(trimmed), fallbackIndex);
      } catch {
        // Fall through to the numeric-pair parser.
      }
    }
    const pair = trimmed.match(/-?\d+(?:\.\d+)?/g);
    if (pair && pair.length >= 2) {
      const x = Number(pair[0]);
      const y = Number(pair[1]);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        return { x, y };
      }
    }
  }
  return {
    x: 120 + (fallbackIndex % 6) * 240,
    y: 120 + Math.floor(fallbackIndex / 6) * 160
  };
}

function formatTypeMetadata(meta: TypeMetadata): string {
  const base = meta.type || "any";
  if (!Array.isArray(meta.type_args) || meta.type_args.length === 0) {
    return base;
  }
  return `${base}[${meta.type_args.map(formatTypeMetadata).join(", ")}]`;
}

function nodeTypeContractFromMetadata(meta: NodeMetadata): NodeTypeContract {
  const properties = meta.properties.map((prop) => ({
    name: prop.name,
    type: { ...prop.type } as Record<string, unknown>,
    ...(Object.hasOwn(prop, "default") && { default: prop.default })
  }));
  const outputs = meta.outputs.map((out) => ({
    name: out.name,
    type: { ...out.type } as Record<string, unknown>
  }));
  const staticInputNames = meta.properties.map((prop) => prop.name);
  const staticOutputNames = meta.outputs.map((out) => out.name);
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
    ...(meta.supports_dynamic_inputs === true && {
      supports_dynamic_inputs: true
    }),
    ...(meta.supports_dynamic_outputs === true && {
      supports_dynamic_outputs: true
    }),
    ...(meta.allowed_dynamic_slot_types !== undefined && {
      allowed_dynamic_slot_types:
        meta.allowed_dynamic_slot_types.map(formatTypeMetadata)
    }),
    static_input_names: staticInputNames,
    static_output_names: staticOutputNames,
    ...(meta.node_type === "nodetool.control.Loop" && {
      loop_feedback_ports: ["next", "condition"]
    })
  };
}

function collectContract(
  run: CapabilityRun,
  contracts: Record<string, NodeTypeContract>,
  nodeType: string | undefined
): void {
  if (!nodeType || Object.hasOwn(contracts, nodeType)) {
    return;
  }
  const meta = run.nodeRegistry?.resolveMetadata(nodeType);
  if (meta) {
    contracts[nodeType] = nodeTypeContractFromMetadata(meta);
  }
}

function extractGraphFromSnapshot(document: unknown): unknown {
  if (isRecord(document) && isRecord(document["graph"])) {
    return document["graph"];
  }
  return document;
}

function computeDocumentRevision(workflowId: string, graph: Graph): string {
  const projected = applyWorkflowDocumentTool(graph, "ui_get_graph", {}, {
    workflowId,
    resolveMetadata: () => undefined
  }).result;
  return workflowDocumentRevision(
    workflowId,
    Array.isArray(projected.nodes) ? projected.nodes : [],
    Array.isArray(projected.edges) ? projected.edges : []
  );
}

function applyWorkflowDeltaToGraph(base: Graph, delta: DocumentDelta): Graph {
  if (delta["kind"] !== "workflow") {
    return base;
  }
  let nodes = base.nodes.map((n) => structuredClone(n));
  let edges = base.edges.map((e) => structuredClone(e));

  const nodesDelta = delta["nodes"];
  if (isRecord(nodesDelta)) {
    if (Array.isArray(nodesDelta["removed"]) && nodesDelta["removed"].length > 0) {
      const removedSet = new Set(
        nodesDelta["removed"].filter((id): id is string => typeof id === "string")
      );
      nodes = nodes.filter((node) => !removedSet.has(node.id));
    }
    if (Array.isArray(nodesDelta["upserted"])) {
      for (const raw of nodesDelta["upserted"]) {
        if (!isRecord(raw) || typeof raw["id"] !== "string") continue;
        const parsedNode = raw as unknown as Graph["nodes"][number];
        const idx = nodes.findIndex((n) => n.id === parsedNode.id);
        if (idx >= 0) {
          nodes[idx] = parsedNode;
        } else {
          nodes.push(parsedNode);
        }
      }
    }
  }

  const edgesDelta = delta["edges"];
  if (isRecord(edgesDelta)) {
    if (Array.isArray(edgesDelta["removed"]) && edgesDelta["removed"].length > 0) {
      const removedSet = new Set(
        edgesDelta["removed"].filter((id): id is string => typeof id === "string")
      );
      edges = edges.filter(
        (edge) => typeof edge.id !== "string" || !removedSet.has(edge.id)
      );
    }
    if (Array.isArray(edgesDelta["upserted"])) {
      for (const raw of edgesDelta["upserted"]) {
        if (!isRecord(raw) || typeof raw["id"] !== "string") continue;
        const parsedEdge = raw as unknown as Graph["edges"][number];
        const idx = edges.findIndex((e) => e.id === parsedEdge.id);
        if (idx >= 0) {
          edges[idx] = parsedEdge;
        } else {
          edges.push(parsedEdge);
        }
      }
    }
  }

  return { ...base, nodes, edges };
}

interface BackendErrorShape {
  code?: unknown;
  currentRevision?: unknown;
  failedIndex?: unknown;
  message?: unknown;
}

function asBackendError(error: unknown): BackendErrorShape | null {
  if (typeof error !== "object" || error === null) {
    return null;
  }
  return error as BackendErrorShape;
}

function buildUpdateNodeOps(
  graph: Graph,
  nodeId: string,
  updateRaw: unknown
): WorkflowOperation[] {
  const node = graph.nodes.find((candidate) => candidate.id === nodeId);
  if (!node) {
    throw new Error(`Node not found: ${nodeId}`);
  }
  const update = isRecord(updateRaw) ? updateRaw : {};
  const { properties, title, ...rest } = update;
  const unknown = Object.keys(rest).filter(
    (key) => !DYNAMIC_NODE_DATA_FIELDS.has(key) && !UI_NODE_DATA_FIELDS.has(key)
  );
  if (unknown.length > 0) {
    throw new Error(
      `ui_update_node_data: unknown data keys ${unknown.join(", ")}. ` +
        "Node property values go under data.properties " +
        `(data: {properties: {${unknown[0]}: …}}). data also accepts: ` +
        `${[...UI_NODE_DATA_FIELDS, ...DYNAMIC_NODE_DATA_FIELDS].join(", ")}.`
    );
  }

  const ops: WorkflowOperation[] = [];
  if (isRecord(properties)) {
    for (const [propName, propValue] of Object.entries(properties)) {
      ops.push({
        op: "setProperty",
        id: nodeId,
        name: propName,
        value: propValue
      });
    }
  }

  const uiPatch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rest)) {
    if (DYNAMIC_NODE_DATA_FIELDS.has(key)) {
      ops.push({
        op: "setNodeField",
        id: nodeId,
        field: key as
          | "dynamic_properties"
          | "dynamic_inputs"
          | "dynamic_outputs",
        value
      });
    } else if (UI_NODE_DATA_FIELDS.has(key)) {
      uiPatch[key] = value;
    }
  }

  if (Object.keys(uiPatch).length > 0) {
    const existingUi = isRecord(node.ui_properties) ? node.ui_properties : {};
    ops.push({
      op: "setNodeField",
      id: nodeId,
      field: "ui_properties",
      value: { ...existingUi, ...uiPatch }
    });
  }

  if (isString(title)) {
    ops.push({
      op: "renameNode",
      id: nodeId,
      title
    });
  }

  return ops;
}

interface TranslatedStep {
  readonly opKey?: string;
  readonly ops: readonly WorkflowOperation[];
  readonly summary: Record<string, unknown>;
  readonly warnings?: readonly string[];
  readonly isEdgeAdd?: boolean;
  readonly edgeConnection?: {
    source: string;
    sourceHandle: string;
    target: string;
    targetHandle: string;
  };
}

function translateSingleTool(
  run: CapabilityRun,
  name: WorkflowDocumentToolName,
  params: Record<string, unknown>,
  graph: Graph,
  nodeTypes: Map<string, string>,
  contracts: Record<string, NodeTypeContract>,
  nodeCount: number
): TranslatedStep {
  if (name === "ui_add_node") {
    const id = String(params["id"]);
    const type = String(params["type"]);
    collectContract(run, contracts, type);
    const meta = run.nodeRegistry?.resolveMetadata(type);
    const provided = isRecord(params["properties"]) ? params["properties"] : {};
    const warnings: string[] = [];
    if (meta) {
      for (const property of meta.properties) {
        const value = Object.hasOwn(provided, property.name)
          ? provided[property.name]
          : property.default;
        if (
          property.required &&
          !Object.hasOwn(provided, property.name) &&
          (value === null || value === undefined || value === "")
        ) {
          warnings.push(
            `Required property '${property.name}' is not set. Use ui_update_node_data to set it.`
          );
        }
      }
    }
    nodeTypes.set(id, type);
    const nodePayload = {
      id,
      type,
      data: { ...provided },
      ui_properties: {
        position: normalizePosition(params["position"], nodeCount),
        zIndex: 0,
        width: 200,
        selectable: true
      },
      dynamic_properties: {},
      dynamic_outputs: {}
    };
    return {
      ops: [{ op: "addNode", node: nodePayload }],
      summary: { node_id: id },
      ...(warnings.length > 0 && { warnings })
    };
  }

  if (name === "ui_connect_nodes") {
    const source = String(params["source_node_id"]);
    const target = String(params["target_node_id"]);
    const sourceHandle = String(params["source_handle"]);
    const targetHandle = String(params["target_handle"]);
    collectContract(run, contracts, nodeTypes.get(source));
    collectContract(run, contracts, nodeTypes.get(target));
    return {
      ops: [
        {
          op: "addEdge",
          edge: { source, sourceHandle, target, targetHandle }
        }
      ],
      summary: {},
      isEdgeAdd: true,
      edgeConnection: { source, sourceHandle, target, targetHandle }
    };
  }

  if (name === "ui_delete_edge") {
    const edgeId = String(params["edge_id"]);
    return {
      ops: [{ op: "removeEdge", id: edgeId }],
      summary: { edge_id: edgeId }
    };
  }

  if (name === "ui_delete_node") {
    const nodeId = String(params["node_id"]);
    // Explicitly preserve group children when agents delete a group frame.
    return {
      ops: [{ op: "removeNodes", ids: [nodeId], cascadeChildren: false }],
      summary: { node_id: nodeId }
    };
  }

  if (name === "ui_move_node") {
    const nodeId = String(params["node_id"]);
    const position = normalizePosition(params["position"], 0);
    return {
      ops: [
        {
          op: "moveNodes",
          positions: { [nodeId]: position },
          space: "absolute"
        }
      ],
      summary: { node_id: nodeId, position: params["position"] }
    };
  }

  if (name === "ui_set_node_title") {
    const nodeId = String(params["node_id"]);
    const title = String(params["title"]);
    return {
      ops: [{ op: "renameNode", id: nodeId, title }],
      summary: { node_id: nodeId, title }
    };
  }

  if (name === "ui_update_node_data") {
    const nodeId = String(params["node_id"]);
    collectContract(run, contracts, nodeTypes.get(nodeId));
    const ops = buildUpdateNodeOps(graph, nodeId, params["data"]);
    return {
      ops,
      summary: { node_id: nodeId }
    };
  }

  throw new Error(`Unsupported workflow document tool: ${name}`);
}

function applyTranslatedOpsToWorkingGraph(
  graph: Graph,
  ops: readonly WorkflowOperation[]
): void {
  for (const op of ops) {
    if (op.op === "addNode") {
      const node = op.node as unknown as Graph["nodes"][number];
      const idx = graph.nodes.findIndex((n) => n.id === node.id);
      if (idx >= 0) {
        graph.nodes[idx] = structuredClone(node);
      } else {
        graph.nodes.push(structuredClone(node));
      }
      continue;
    }
    if (op.op === "removeNodes") {
      const removeSet = new Set(op.ids);
      graph.nodes = graph.nodes.filter((n) => !removeSet.has(n.id));
      graph.edges = graph.edges.filter(
        (e) => !removeSet.has(e.source) && !removeSet.has(e.target)
      );
      continue;
    }
    if (op.op === "removeEdge") {
      graph.edges = graph.edges.filter((e) => e.id !== op.id);
      continue;
    }
    if (op.op === "addEdge") {
      const edge = op.edge as unknown as Graph["edges"][number];
      const exists = graph.edges.some(
        (e) =>
          e.source === edge.source &&
          e.sourceHandle === edge.sourceHandle &&
          e.target === edge.target &&
          e.targetHandle === edge.targetHandle
      );
      if (!exists) {
        graph.edges.push(structuredClone(edge));
      }
      continue;
    }
    if (op.op === "setProperty") {
      const node = graph.nodes.find((n) => n.id === op.id);
      if (node) {
        const data = isRecord(node.data) ? { ...node.data } : {};
        data[op.name] = structuredClone(op.value);
        node.data = data;
      }
      continue;
    }
    if (op.op === "setNodeField") {
      const node = graph.nodes.find((n) => n.id === op.id);
      if (node) {
        (node as unknown as Record<string, unknown>)[op.field] = structuredClone(
          op.value
        );
      }
      continue;
    }
    if (op.op === "renameNode") {
      const node = graph.nodes.find((n) => n.id === op.id);
      if (node) {
        const uiProps = isRecord(node.ui_properties)
          ? { ...node.ui_properties }
          : {};
        uiProps["title"] = op.title;
        node.ui_properties = uiProps;
      }
      continue;
    }
    if (op.op === "moveNodes") {
      for (const [nodeId, position] of Object.entries(op.positions)) {
        const node = graph.nodes.find((n) => n.id === nodeId);
        if (!node) continue;
        const uiProps = isRecord(node.ui_properties)
          ? { ...node.ui_properties }
          : {};
        uiProps["position"] = { x: position.x, y: position.y };
        node.ui_properties = uiProps;
      }
    }
  }
}

async function resolveWorkflowIdForLiveBackend(
  run: CapabilityRun,
  userId: string,
  workflowId: string
): Promise<string | { error: string }> {
  if (!isShortResourceId(workflowId)) {
    return workflowId;
  }
  const getWorkflowFn = await resolveCapabilityMethod(run, "getWorkflow");
  if (getWorkflowFn) {
    try {
      const stored = await getWorkflowFn({ userId, id: workflowId });
      if (stored?.id) {
        return stored.id;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/ambiguous|multiple/i.test(message)) {
        return { error: message };
      }
      throw error;
    }
  }
  return workflowId;
}

const PATCH_STEPS = [
  ["delete_edge_ids", "ui_delete_edge", (value: unknown) => ({ edge_id: value })],
  ["delete_node_ids", "ui_delete_node", (value: unknown) => ({ node_id: value })],
  ["add_nodes", "ui_add_node", (value: unknown) => value],
  ["update_nodes", "ui_update_node_data", (value: unknown) => value],
  ["move_nodes", "ui_move_node", (value: unknown) => value],
  ["add_edges", "ui_connect_nodes", (value: unknown) => value]
] as const;

function resolveEdgeIdFromOutcome(
  conn: {
    source: string;
    sourceHandle: string;
    target: string;
    targetHandle: string;
  },
  idMap: Readonly<Record<string, string>> | undefined,
  delta: DocumentDelta | undefined,
  opIndex: number,
  fallbackGraph: Graph
): string | undefined {
  const fromDelta = delta && isRecord(delta["edges"]) && Array.isArray(delta["edges"]["upserted"])
    ? delta["edges"]["upserted"].find(
        (raw) =>
          isRecord(raw) &&
          raw["source"] === conn.source &&
          raw["sourceHandle"] === conn.sourceHandle &&
          raw["target"] === conn.target &&
          raw["targetHandle"] === conn.targetHandle &&
          typeof raw["id"] === "string"
      )
    : undefined;
  if (fromDelta && isRecord(fromDelta) && typeof fromDelta["id"] === "string") {
    return fromDelta["id"];
  }
  const existing = fallbackGraph.edges.find(
    (edge) =>
      edge.source === conn.source &&
      edge.sourceHandle === conn.sourceHandle &&
      edge.target === conn.target &&
      edge.targetHandle === conn.targetHandle
  );
  if (existing && typeof existing.id === "string") {
    return existing.id;
  }
  if (idMap) {
    return (
      idMap[`edge:${opIndex}`] ??
      idMap[`edges.${opIndex}`] ??
      idMap["edge"] ??
      Object.values(idMap)[0]
    );
  }
  return undefined;
}

async function executeViaDocumentBackend(
  backend: WorkflowDocumentBackendPort,
  run: CapabilityRun,
  name: WorkflowDocumentToolName,
  params: Record<string, unknown>,
  workflowId: string,
  userId: string
): Promise<unknown> {
  let snapshot;
  try {
    snapshot = await backend.getSnapshot({
      userId,
      kind: "workflow",
      id: workflowId
    });
  } catch (error) {
    const err = asBackendError(error);
    if (err?.code === "not_found") {
      return { error: `Workflow ${workflowId} was not found.` };
    }
    throw error;
  }

  const parsedGraph = workflowGraphSchema.safeParse(
    extractGraphFromSnapshot(snapshot.document)
  );
  if (!parsedGraph.success) {
    return { error: "Workflow has an invalid graph" };
  }

  const currentDocRevision = computeDocumentRevision(workflowId, parsedGraph.data);

  if (name === "ui_get_graph") {
    const projected = applyWorkflowDocumentTool(parsedGraph.data, "ui_get_graph", {}, {
      workflowId,
      resolveMetadata: () => undefined
    }).result;
    return {
      ...projected,
      source: "server",
      revision: snapshot.revision,
      document_revision: currentDocRevision,
      history: snapshot.history,
      updated_at: snapshot.updatedAt
    };
  }

  if (
    params["based_on_revision"] !== undefined &&
    params["based_on_revision"] !== currentDocRevision
  ) {
    return {
      error: "document_revision_conflict",
      source: "server",
      revision: snapshot.revision,
      document_revision: currentDocRevision,
      message:
        "The saved graph differs from the revision you read. Read ui_get_graph again and retry."
    };
  }

  const nodeTypes = new Map<string, string>();
  for (const node of parsedGraph.data.nodes) {
    nodeTypes.set(node.id, node.type);
  }
  const contracts: Record<string, NodeTypeContract> = {};
  const ops: WorkflowOperation[] = [];
  const stepMeta: Array<{
    opKey?: string;
    sourceIndex?: number;
    opIndex: number;
    summary: Record<string, unknown>;
    isEdgeAdd?: boolean;
    edgeConnection?: TranslatedStep["edgeConnection"];
  }> = [];
  let warnings: string[] = [];

  if (name === "ui_apply_graph_patch") {
    const workingGraph: Graph = structuredClone(parsedGraph.data);
    let simulatedCount = workingGraph.nodes.length;
    for (const [key, toolName, toArgs] of PATCH_STEPS) {
      const entries = params[key];
      if (entries === undefined) continue;
      if (!Array.isArray(entries)) {
        throw new Error(`${key} must be an array.`);
      }
      for (let index = 0; index < entries.length; index += 1) {
        const entryArgs = toArgs(entries[index]);
        if (!isRecord(entryArgs)) {
          throw new Error(`${key}[${index}] must be an object.`);
        }
        try {
          const translated = translateSingleTool(
            run,
            toolName,
            entryArgs,
            workingGraph,
            nodeTypes,
            contracts,
            simulatedCount
          );
          applyTranslatedOpsToWorkingGraph(workingGraph, translated.ops);
          if (toolName === "ui_add_node") {
            simulatedCount += 1;
          } else if (toolName === "ui_delete_node") {
            nodeTypes.delete(String(entryArgs["node_id"]));
          }
          const opIndex = ops.length;
          ops.push(...translated.ops);
          stepMeta.push({
            opKey: key,
            sourceIndex: index,
            opIndex,
            summary: { ...translated.summary },
            ...(translated.isEdgeAdd && { isEdgeAdd: true }),
            ...(translated.edgeConnection && {
              edgeConnection: translated.edgeConnection
            })
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          throw new Error(`${key}[${index}]: ${message} No change was applied.`);
        }
      }
    }
  } else {
    // Fast no-op check for duplicate edge on standalone ui_connect_nodes so we
    // return the exact existing edge_id and note without allocating a mutation.
    if (name === "ui_connect_nodes") {
      const source = String(params["source_node_id"]);
      const target = String(params["target_node_id"]);
      const sourceHandle = String(params["source_handle"]);
      const targetHandle = String(params["target_handle"]);
      const duplicate = parsedGraph.data.edges.find(
        (edge) =>
          edge.source === source &&
          edge.sourceHandle === sourceHandle &&
          edge.target === target &&
          edge.targetHandle === targetHandle
      );
      if (duplicate) {
        return {
          ok: true,
          edge_id: duplicate.id,
          note: "edge already exists",
          source: "server",
          revision: snapshot.revision,
          document_revision: currentDocRevision,
          history: snapshot.history,
          updated_at: snapshot.updatedAt
        };
      }
    }
    const translated = translateSingleTool(
      run,
      name,
      params,
      parsedGraph.data,
      nodeTypes,
      contracts,
      parsedGraph.data.nodes.length
    );
    ops.push(...translated.ops);
    stepMeta.push({
      opIndex: 0,
      summary: { ...translated.summary },
      ...(translated.isEdgeAdd && { isEdgeAdd: true }),
      ...(translated.edgeConnection && {
        edgeConnection: translated.edgeConnection
      })
    });
    if (translated.warnings) {
      warnings = [...translated.warnings];
    }
  }

  if (ops.length === 0) {
    return {
      ok: true,
      ...(name === "ui_apply_graph_patch" ? { applied: [] } : stepMeta[0]?.summary),
      source: "server",
      revision: snapshot.revision,
      document_revision: currentDocRevision,
      history: snapshot.history,
      updated_at: snapshot.updatedAt
    };
  }

  const mutationId = newHex32Id();
  const hasContracts = Object.keys(contracts).length > 0;
  let outcome;
  try {
    if (name === "ui_apply_graph_patch" || ops.length > 1) {
      outcome = await backend.applyBatch({
        userId,
        kind: "workflow",
        id: workflowId,
        ops: ops as readonly DocumentOperation[],
        expectedRevision: snapshot.revision,
        mutationId,
        idSeed: mutationId,
        label: AGENT_EDIT_LABEL,
        ...(hasContracts && { nodeTypeContracts: contracts })
      });
    } else {
      outcome = await backend.applyOp({
        userId,
        kind: "workflow",
        id: workflowId,
        op: ops[0] as DocumentOperation,
        expectedRevision: snapshot.revision,
        mutationId,
        idSeed: mutationId,
        label: AGENT_EDIT_LABEL,
        ...(hasContracts && { nodeTypeContracts: contracts })
      });
    }
  } catch (error) {
    const err = asBackendError(error);
    if (err?.code === "conflict") {
      return {
        error: "document_revision_conflict",
        source: "server",
        ...(typeof err.currentRevision === "number" && {
          revision: err.currentRevision
        }),
        message:
          typeof err.message === "string"
            ? err.message
            : "Workflow was modified since last read — re-read it and retry."
      };
    }
    if (name === "ui_apply_graph_patch" && typeof err?.failedIndex === "number") {
      let failedStep = stepMeta[0];
      for (let i = stepMeta.length - 1; i >= 0; i -= 1) {
        if (stepMeta[i]!.opIndex <= err.failedIndex) {
          failedStep = stepMeta[i];
          break;
        }
      }
      const prefix = failedStep?.opKey ?? "patch";
      const reportedIndex = failedStep?.sourceIndex ?? err.failedIndex;
      const message = typeof err.message === "string" ? err.message : String(error);
      throw new Error(
        `${prefix}[${reportedIndex}]: ${message} No change was applied.`
      );
    }
    throw error;
  }

  let nextDocRevision = currentDocRevision;
  if (outcome.delta && !outcome.deltaOmitted) {
    const nextGraph = applyWorkflowDeltaToGraph(parsedGraph.data, outcome.delta);
    nextDocRevision = computeDocumentRevision(workflowId, nextGraph);
  } else if (outcome.deltaOmitted) {
    const refreshed = await backend.getSnapshot({
      userId,
      kind: "workflow",
      id: workflowId
    });
    const refreshedGraph = workflowGraphSchema.safeParse(
      extractGraphFromSnapshot(refreshed.document)
    );
    if (refreshedGraph.success) {
      nextDocRevision = computeDocumentRevision(workflowId, refreshedGraph.data);
    }
  }

  if (name === "ui_apply_graph_patch") {
    const applied = stepMeta.map((step) => {
      const summary: Record<string, unknown> = {
        op: step.opKey,
        ...step.summary
      };
      if (step.isEdgeAdd && step.edgeConnection) {
        const edgeId = resolveEdgeIdFromOutcome(
          step.edgeConnection,
          outcome.idMap,
          outcome.delta,
          step.opIndex,
          parsedGraph.data
        );
        if (edgeId) {
          summary["edge_id"] = edgeId;
        }
      }
      return summary;
    });
    return {
      ok: true,
      applied,
      source: "server",
      revision: outcome.revision,
      document_revision: nextDocRevision,
      history: outcome.history,
      updated_at: outcome.updatedAt,
      ...(outcome.idMap !== undefined && { id_map: outcome.idMap })
    };
  }

  const single = stepMeta[0];
  const resultPayload: Record<string, unknown> = {
    ok: true,
    ...single?.summary,
    ...(warnings.length > 0 && { warnings })
  };
  if (single?.isEdgeAdd && single.edgeConnection) {
    const edgeId = resolveEdgeIdFromOutcome(
      single.edgeConnection,
      outcome.idMap,
      outcome.delta,
      single.opIndex,
      parsedGraph.data
    );
    if (edgeId) {
      resultPayload["edge_id"] = edgeId;
    }
  }
  return {
    ...resultPayload,
    source: "server",
    revision: outcome.revision,
    document_revision: nextDocRevision,
    history: outcome.history,
    updated_at: outcome.updatedAt,
    ...(outcome.idMap !== undefined && { id_map: outcome.idMap })
  };
}

/** Apply one document op to the workflow (live `DocumentBackend` or legacy fallback). */
function documentCore(name: WorkflowDocumentToolName): CapabilityImpl {
  return async (run, params) => {
    const client = run.client;
    if (client) return client.execute(name, params);

    const workflowId = isString(params["workflow_id"])
      ? params["workflow_id"]
      : run.context.workflowId;
    if (!workflowId) {
      return {
        error: "workflow_id_required",
        message:
          "workflow_id is required: this call was served from saved workflows " +
          "and no editor tab is reachable. Pass workflow_id, or open the " +
          "workflow with ui_open_workflow({workflow_id}) first."
      };
    }

    const userId = userIdOf(run.context);
    const backend = run.documentBackend ?? getDocumentBackendPort(userId);
    if (backend) {
      const resolvedId = await resolveWorkflowIdForLiveBackend(
        run,
        userId,
        workflowId
      );
      if (typeof resolvedId !== "string") {
        return resolvedId;
      }
      return executeViaDocumentBackend(
        backend,
        run,
        name,
        params,
        resolvedId,
        userId
      );
    }

    // Legacy fallback when a test harness does not wire a DocumentBackend.
    const getWorkflowFn = await requireCapabilityMethod(run, "getWorkflow");
    const stored = await getWorkflowFn(
      name === "ui_get_graph"
        ? { userId, id: workflowId }
        : { userId, id: workflowId, forEdit: true }
    );
    if (!stored) return { error: `Workflow ${workflowId} was not found.` };
    const parsedGraph = workflowGraphSchema.safeParse(stored.graph);
    if (!parsedGraph.success) {
      return { error: "Workflow has an invalid graph" };
    }

    const read = applyWorkflowDocumentTool(
      parsedGraph.data,
      "ui_get_graph",
      {},
      {
        workflowId: stored.id,
        resolveMetadata: () => undefined
      }
    ).result;
    const documentRevision = workflowDocumentRevision(
      stored.id,
      Array.isArray(read.nodes) ? read.nodes : [],
      Array.isArray(read.edges) ? read.edges : []
    );
    if (
      name !== "ui_get_graph" &&
      params["based_on_revision"] !== undefined &&
      params["based_on_revision"] !== documentRevision
    ) {
      return {
        error: "document_revision_conflict",
        source: "server",
        document_revision: documentRevision,
        message:
          "The saved graph differs from the revision you read. Read ui_get_graph again and retry."
      };
    }

    const metadataByType = new Map<string, NodeMetadata>();
    const loadMetadata = async (nodeType: string): Promise<void> => {
      const local = run.nodeRegistry?.resolveMetadata(nodeType);
      if (local) metadataByType.set(nodeType, local);
    };

    if (name === "ui_add_node" && isString(params["type"])) {
      await loadMetadata(params["type"]);
    } else if (name === "ui_connect_nodes") {
      const sourceId = String(params["source_node_id"]);
      const targetId = String(params["target_node_id"]);
      const source = parsedGraph.data.nodes.find((node) => node.id === sourceId);
      const target = parsedGraph.data.nodes.find((node) => node.id === targetId);
      await Promise.all(
        [source?.type, target?.type]
          .filter((type): type is string => typeof type === "string")
          .map(loadMetadata)
      );
    }

    const applied = applyWorkflowDocumentTool(parsedGraph.data, name, params, {
      workflowId: stored.id,
      resolveMetadata: (nodeType) => metadataByType.get(nodeType)
    });
    if (!applied.changed) {
      return {
        ...applied.result,
        source: "server",
        document_revision: documentRevision
      };
    }

    const updateWorkflowFn = await requireCapabilityMethod(
      run,
      "updateWorkflow"
    );
    const persisted = await updateWorkflowFn({
      userId,
      id: stored.id,
      patch: {
        graph: applied.graph,
        baseUpdatedAt: stored.updated_at ?? undefined
      }
    });
    if (!persisted) {
      return {
        error:
          "Workflow was modified since last read (optimistic concurrency " +
          "conflict) — re-read it and retry."
      };
    }
    const after = applyWorkflowDocumentTool(
      applied.graph,
      "ui_get_graph",
      {},
      {
        workflowId: stored.id,
        resolveMetadata: () => undefined
      }
    ).result;
    return {
      ...applied.result,
      source: "server",
      document_revision: workflowDocumentRevision(
        stored.id,
        Array.isArray(after.nodes) ? after.nodes : [],
        Array.isArray(after.edges) ? after.edges : []
      ),
      updated_at: persisted.updated_at,
      etag: persisted.etag ?? ""
    };
  };
}

const SPEC_BY_NAME = new Map<WorkflowDocumentToolName, CapabilityExport>();

for (const name of WORKFLOW_DOCUMENT_TOOL_NAMES) {
  SPEC_BY_NAME.set(name, {
    spec: workflowDocumentSpec(name),
    impl: documentCore(name)
  });
}

/** One document capability, spec plus validated implementation. */
export function workflowDocumentCapability(
  name: WorkflowDocumentToolName
): CapabilityExport {
  const entry = SPEC_BY_NAME.get(name);
  if (!entry) {
    throw new Error(`no workflow document capability named "${name}"`);
  }
  return entry;
}

/** Every document capability, in the order the tool names are declared. */
export const UI_CAPABILITIES: readonly CapabilityExport[] =
  WORKFLOW_DOCUMENT_TOOL_NAMES.map((name) => workflowDocumentCapability(name));

export const module: CapabilityModule = {
  module: "ui",
  exports: UI_CAPABILITIES
};
