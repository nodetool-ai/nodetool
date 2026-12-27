/**
 * Tests for headless `ui_*` workflow capabilities routed through `DocumentBackend`:
 * - integer `revision` alongside `document_revision`
 * - `NodeTypeContract` attached from live `NodeRegistry`
 * - `ui_delete_node` passes explicit `cascadeChildren: false`
 * - `ui_apply_graph_patch` wraps as one atomic `applyBatch` labeled `"Agent edit"`
 * - deterministic `idSeed` passed to backend
 * - conflict & batch rollback error mapping
 * - graceful legacy fallback when no `DocumentBackend` is wired
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProcessingContext } from "@nodetool-ai/runtime";
import {
  EMPTY_DOCUMENT_HISTORY_SUMMARY,
  type ApplyDocumentBatchRequest,
  type ApplyDocumentOpRequest,
  type DocumentMutationOutcome,
  type DocumentSnapshotResult
} from "@nodetool-ai/protocol";
import { NodeRegistry, type NodeMetadata } from "@nodetool-ai/node-sdk";
import {
  setDocumentBackendPortResolver,
  type WorkflowDocumentBackendPort
} from "../src/index.js";
import { workflowDocumentCapability } from "../src/capabilities/ui.js";
import type { CapabilityRun } from "../src/capabilities/types.js";

const USER_ID = "agent-live-user";
const WF_ID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const GROUP_ID = "11111111111111111111111111111111";
const NODE_A = "22222222222222222222222222222222";
const NODE_B = "33333333333333333333333333333333";
const EDGE_ID = "44444444444444444444444444444444";

const TEXT_META: NodeMetadata = {
  node_type: "nodetool.text.Text",
  title: "Text",
  description: "Text node",
  namespace: "nodetool.text",
  properties: [
    { name: "text", type: { type: "str", type_args: [] }, default: "default-text" }
  ],
  outputs: [{ name: "output", type: { type: "str", type_args: [] } }],
  inline_fields: ["text"],
  supports_dynamic_inputs: false
};

function makeRegistry(): NodeRegistry {
  const registry = new NodeRegistry();
  vi.spyOn(registry, "resolveMetadata").mockImplementation((nodeType) =>
    nodeType === TEXT_META.node_type ? TEXT_META : undefined
  );
  return registry;
}

function makeRun(
  documentBackend: WorkflowDocumentBackendPort,
  nodeRegistry: NodeRegistry = makeRegistry()
): CapabilityRun {
  return {
    context: new ProcessingContext({ userId: USER_ID, jobId: "ui-live-test" }),
    gate: {} as CapabilityRun["gate"],
    documentBackend,
    nodeRegistry,
    invoke: async () => {
      throw new Error("not used");
    }
  };
}

function makeSnapshot(revision = 4): DocumentSnapshotResult {
  return {
    kind: "workflow",
    id: WF_ID,
    projectId: "proj-1",
    revision,
    updatedAt: "2026-12-26T00:00:04.000Z",
    schemaVersion: 1,
    history: {
      ...EMPTY_DOCUMENT_HISTORY_SUMMARY,
      canUndo: true,
      undoLabel: "Prev",
      undoDepth: 2
    },
    document: {
      id: WF_ID,
      name: "Live WF",
      graph: {
        nodes: [
          {
            id: GROUP_ID,
            type: "nodetool.workflows.base_node.Group",
            data: { headline: "G" },
            ui_properties: { position: { x: 0, y: 0 } }
          },
          {
            id: NODE_A,
            type: "nodetool.text.Text",
            parent_id: GROUP_ID,
            data: { text: "hello" },
            ui_properties: { position: { x: 20, y: 30 } }
          },
          {
            id: NODE_B,
            type: "nodetool.text.Text",
            data: { text: "world" },
            ui_properties: { position: { x: 200, y: 0 } }
          }
        ],
        edges: [
          {
            id: EDGE_ID,
            source: NODE_A,
            sourceHandle: "output",
            target: NODE_B,
            targetHandle: "text"
          }
        ]
      }
    }
  };
}

function makeOutcome(
  baseRevision: number,
  overrides: Partial<DocumentMutationOutcome> = {}
): DocumentMutationOutcome {
  return {
    kind: "workflow",
    id: WF_ID,
    baseRevision,
    revision: baseRevision + 1,
    updatedAt: "2026-12-26T00:00:05.000Z",
    delta: { kind: "workflow" },
    history: {
      ...EMPTY_DOCUMENT_HISTORY_SUMMARY,
      canUndo: true,
      undoLabel: "Agent edit",
      undoDepth: 3
    },
    replayed: false,
    ...overrides
  };
}

afterEach(() => {
  setDocumentBackendPortResolver(null);
});

describe("ui_* headless DocumentBackend wiring", () => {
  it("returns integer revision alongside document_revision on ui_get_graph", async () => {
    const backend: WorkflowDocumentBackendPort = {
      getSnapshot: vi.fn().mockResolvedValue(makeSnapshot(7)),
      applyOp: vi.fn(),
      applyBatch: vi.fn()
    };
    const res = (await workflowDocumentCapability("ui_get_graph").impl(
      makeRun(backend),
      { workflow_id: WF_ID }
    )) as Record<string, unknown>;

    expect(res["ok"]).toBe(true);
    expect(res["source"]).toBe("server");
    expect(res["revision"]).toBe(7);
    expect(typeof res["document_revision"]).toBe("string");
    expect(res["nodes"]).toHaveLength(3);
  });

  it("attaches NodeTypeContract and deterministic idSeed on ui_add_node", async () => {
    let captured: ApplyDocumentOpRequest | undefined;
    const backend: WorkflowDocumentBackendPort = {
      getSnapshot: vi.fn().mockResolvedValue(makeSnapshot(4)),
      applyOp: vi.fn(async (req: ApplyDocumentOpRequest) => {
        captured = req;
        return makeOutcome(4, {
          delta: {
            kind: "workflow",
            nodes: {
              removed: [],
              upserted: [
                {
                  id: "55555555555555555555555555555555",
                  type: "nodetool.text.Text",
                  data: { text: "hi" },
                  ui_properties: { position: { x: 10, y: 20 } }
                }
              ]
            }
          }
        });
      }),
      applyBatch: vi.fn()
    };

    const res = (await workflowDocumentCapability("ui_add_node").impl(
      makeRun(backend),
      {
        workflow_id: WF_ID,
        id: "55555555555555555555555555555555",
        type: "nodetool.text.Text",
        position: { x: 10, y: 20 },
        properties: { text: "hi" }
      }
    )) as Record<string, unknown>;

    expect(res["ok"]).toBe(true);
    expect(res["revision"]).toBe(5);
    expect(typeof res["document_revision"]).toBe("string");
    expect(captured?.expectedRevision).toBe(4);
    expect(captured?.idSeed).toMatch(/^[0-9a-f]{32}$/);
    expect(captured?.idSeed).toBe(captured?.mutationId);
    expect(captured?.nodeTypeContracts?.["nodetool.text.Text"]).toMatchObject({
      type: "nodetool.text.Text",
      inline_fields: ["text"],
      static_input_names: ["text"],
      static_output_names: ["output"]
    });
  });

  it("explicitly passes cascadeChildren: false when deleting a group node", async () => {
    let captured: ApplyDocumentOpRequest | undefined;
    const backend: WorkflowDocumentBackendPort = {
      getSnapshot: vi.fn().mockResolvedValue(makeSnapshot(2)),
      applyOp: vi.fn(async (req: ApplyDocumentOpRequest) => {
        captured = req;
        return makeOutcome(2);
      }),
      applyBatch: vi.fn()
    };

    const res = (await workflowDocumentCapability("ui_delete_node").impl(
      makeRun(backend),
      { workflow_id: WF_ID, node_id: GROUP_ID }
    )) as Record<string, unknown>;

    expect(res["ok"]).toBe(true);
    expect(res["revision"]).toBe(3);
    expect(captured?.op).toEqual({
      op: "removeNodes",
      ids: [GROUP_ID],
      cascadeChildren: false
    });
  });

  it("wraps ui_apply_graph_patch as one atomic applyBatch labeled 'Agent edit' with cascadeChildren: false", async () => {
    let captured: ApplyDocumentBatchRequest | undefined;
    const newNodeId = "66666666666666666666666666666666";
    const backend: WorkflowDocumentBackendPort = {
      getSnapshot: vi.fn().mockResolvedValue(makeSnapshot(9)),
      applyOp: vi.fn(),
      applyBatch: vi.fn(async (req: ApplyDocumentBatchRequest) => {
        captured = req;
        return makeOutcome(9, {
          delta: {
            kind: "workflow",
            edges: {
              removed: [EDGE_ID],
              upserted: [
                {
                  id: "77777777777777777777777777777777",
                  source: newNodeId,
                  sourceHandle: "output",
                  target: NODE_B,
                  targetHandle: "text"
                }
              ]
            }
          }
        });
      })
    };

    const res = (await workflowDocumentCapability("ui_apply_graph_patch").impl(
      makeRun(backend),
      {
        workflow_id: WF_ID,
        delete_edge_ids: [EDGE_ID],
        delete_node_ids: [GROUP_ID],
        add_nodes: [
          {
            id: newNodeId,
            type: "nodetool.text.Text",
            position: { x: 100, y: 100 }
          }
        ],
        add_edges: [
          {
            source_node_id: newNodeId,
            source_handle: "output",
            target_node_id: NODE_B,
            target_handle: "text"
          }
        ]
      }
    )) as Record<string, unknown>;

    expect(res["ok"]).toBe(true);
    expect(res["revision"]).toBe(10);
    expect(captured?.label).toBe("Agent edit");
    expect(captured?.expectedRevision).toBe(9);
    expect(captured?.idSeed).toBe(captured?.mutationId);
    expect(captured?.ops).toEqual([
      { op: "removeEdge", id: EDGE_ID },
      { op: "removeNodes", ids: [GROUP_ID], cascadeChildren: false },
      expect.objectContaining({ op: "addNode" }),
      {
        op: "addEdge",
        edge: {
          source: newNodeId,
          sourceHandle: "output",
          target: NODE_B,
          targetHandle: "text"
        }
      }
    ]);
    expect(captured?.nodeTypeContracts?.["nodetool.text.Text"]).toBeDefined();
    expect(res["applied"]).toEqual([
      { op: "delete_edge_ids", edge_id: EDGE_ID },
      { op: "delete_node_ids", node_id: GROUP_ID },
      { op: "add_nodes", node_id: newNodeId },
      { op: "add_edges", edge_id: "77777777777777777777777777777777" }
    ]);
  });

  it("maps revision conflicts and uses process-wide resolver when installed", async () => {
    const backend: WorkflowDocumentBackendPort = {
      getSnapshot: vi.fn().mockResolvedValue(makeSnapshot(1)),
      applyOp: vi.fn().mockRejectedValue({
        code: "conflict",
        currentRevision: 5,
        message: "Stale revision"
      }),
      applyBatch: vi.fn()
    };
    setDocumentBackendPortResolver((userId) =>
      userId === USER_ID ? backend : null
    );
    const runWithoutExplicitBackend: CapabilityRun = {
      context: new ProcessingContext({ userId: USER_ID, jobId: "resolver-test" }),
      gate: {} as CapabilityRun["gate"],
      invoke: async () => {
        throw new Error("not used");
      }
    };
    const res = (await workflowDocumentCapability("ui_set_node_title").impl(
      runWithoutExplicitBackend,
      { workflow_id: WF_ID, node_id: NODE_A, title: "New" }
    )) as Record<string, unknown>;

    expect(res).toMatchObject({
      error: "document_revision_conflict",
      source: "server",
      revision: 5
    });
  });

  it("surfaces failedIndex on ui_apply_graph_patch rollback", async () => {
    const backend: WorkflowDocumentBackendPort = {
      getSnapshot: vi.fn().mockResolvedValue(makeSnapshot(1)),
      applyOp: vi.fn(),
      applyBatch: vi.fn().mockRejectedValue({
        code: "validation",
        failedIndex: 1,
        message: "Node not found"
      })
    };

    await expect(
      workflowDocumentCapability("ui_apply_graph_patch").impl(makeRun(backend), {
        workflow_id: WF_ID,
        delete_edge_ids: [EDGE_ID],
        delete_node_ids: ["99999999999999999999999999999999"]
      })
    ).rejects.toThrow(/delete_node_ids\[0\]: Node not found No change was applied\./);
  });

  it("translates later graph patch steps against prior staged mutations (ASTRA-DOC-BE-48)", async () => {
    const newNodeId = "88888888888888888888888888888888";
    let captured: ApplyDocumentBatchRequest | undefined;
    const backend: WorkflowDocumentBackendPort = {
      getSnapshot: vi.fn().mockResolvedValue(makeSnapshot(2)),
      applyOp: vi.fn(),
      applyBatch: vi.fn(async (req: ApplyDocumentBatchRequest) => {
        captured = req;
        return makeOutcome(2);
      })
    };

    const res = (await workflowDocumentCapability("ui_apply_graph_patch").impl(
      makeRun(backend),
      {
        workflow_id: WF_ID,
        add_nodes: [
          {
            id: newNodeId,
            type: "nodetool.text.Text",
            position: { x: 20, y: 30 }
          }
        ],
        update_nodes: [
          {
            node_id: newNodeId,
            data: { color: "#ff0000" }
          },
          {
            node_id: newNodeId,
            data: { collapsed: true }
          }
        ]
      }
    )) as Record<string, unknown>;

    expect(res["ok"]).toBe(true);
    expect(captured?.ops).toEqual([
      expect.objectContaining({ op: "addNode" }),
      expect.objectContaining({
        op: "setNodeField",
        id: newNodeId,
        field: "ui_properties",
        value: expect.objectContaining({ color: "#ff0000" })
      }),
      expect.objectContaining({
        op: "setNodeField",
        id: newNodeId,
        field: "ui_properties",
        value: expect.objectContaining({ color: "#ff0000", collapsed: true })
      })
    ]);
  });

  it("uses absolute coordinates for ui_move_node standalone and inside patches (ASTRA-DOC-BE-49)", async () => {
    const opsCaptured: unknown[] = [];
    const backend: WorkflowDocumentBackendPort = {
      getSnapshot: vi.fn().mockResolvedValue(makeSnapshot(1)),
      applyOp: vi.fn(async (req) => {
        opsCaptured.push(req.op);
        return makeOutcome(1);
      }),
      applyBatch: vi.fn(async (req) => {
        opsCaptured.push(...req.ops);
        return makeOutcome(1);
      })
    };

    await workflowDocumentCapability("ui_move_node").impl(makeRun(backend), {
      workflow_id: WF_ID,
      node_id: NODE_A,
      position: { x: 170, y: 100 }
    });
    await workflowDocumentCapability("ui_apply_graph_patch").impl(makeRun(backend), {
      workflow_id: WF_ID,
      move_nodes: [{ node_id: NODE_B, position: { x: 300, y: 200 } }]
    });

    expect(opsCaptured).toEqual([
      { op: "moveNodes", positions: { [NODE_A]: { x: 170, y: 100 } }, space: "absolute" },
      { op: "moveNodes", positions: { [NODE_B]: { x: 300, y: 200 } }, space: "absolute" }
    ]);
  });

  it("resolves exact 12-char compact workflow IDs before calling DocumentBackend (ASTRA-DOC-BE-50)", async () => {
    const shortId = WF_ID.slice(0, 12);
    const getSnapshot = vi.fn().mockResolvedValue(makeSnapshot(1));
    const backend: WorkflowDocumentBackendPort = {
      getSnapshot,
      applyOp: vi.fn(),
      applyBatch: vi.fn()
    };
    const run = makeRun(backend);
    (run as { store: unknown }).store = {
      getWorkflow: vi.fn(async ({ id }: { id: string }) =>
        id === shortId ? { id: WF_ID } : null
      )
    };

    const res = (await workflowDocumentCapability("ui_get_graph").impl(run, {
      workflow_id: shortId
    })) as Record<string, unknown>;

    expect(getSnapshot).toHaveBeenCalledWith({
      userId: USER_ID,
      kind: "workflow",
      id: WF_ID
    });
    expect(res["error"]).toBeUndefined();
  });
});
