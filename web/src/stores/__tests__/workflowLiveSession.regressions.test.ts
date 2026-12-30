/**
 * @jest-environment jsdom
 *
 * Regression tests for the Codex Astra R1 web workflow findings
 * (`ASTRA-DOC-WEB-1..15, 25..44, 54, 55`).
 */
jest.mock("../../components/node_types/PlaceholderNode", () => () => null);
jest.mock("@xyflow/react", () => {
  const actual = jest.requireActual<typeof import("@xyflow/react")>(
    "../../../../node_modules/@xyflow/react/dist/umd/index.js"
  );
  return {
    ...jest.requireActual<object>("../../__mocks__/xyflowReact"),
    applyNodeChanges: actual.applyNodeChanges,
    applyEdgeChanges: actual.applyEdgeChanges
  };
});

import { webDocumentFeed } from "../../editor_host/documentFeed";
import type { Edge, Node } from "@xyflow/react";
import { Position } from "@xyflow/react";
import {
  EMPTY_DOCUMENT_HISTORY_SUMMARY,
  type ApplyDocumentBatchRequest,
  type ApplyDocumentOpRequest,
  type DocumentCheckpointOutcome,
  type DocumentDeltasSinceResult,
  type DocumentMutationOutcome,
  type DocumentSnapshotResult,
  type DocumentUndoRequest,
  type WorkflowDocumentDelta
} from "@nodetool-ai/protocol";
import { DocumentQueueLimitError } from "@nodetool-ai/document-services/optimistic";
import type { DocumentBackend } from "@nodetool-ai/document-services/backend";
import { loadWorkflowWasmCore } from "@nodetool-ai/document-cores-wasm";
import { createNodeStore } from "../NodeStore";
import type { NodeData } from "../NodeData";
import type { NodeMetadata, ResourceChangeUpdate, Workflow } from "../ApiTypes";
import useMetadataStore from "../MetadataStore";
import {
  WasmWorkflowOptimisticHandle,
  applyWorkflowDeltaToState,
  buildNodeTypeContract,
  collectNodeTypeContracts,
  createWorkflowLiveSession,
  formatContractTypeMetadata,
  mergeWorkflowSnapshot,
  normalizeWorkflowForLive,
  resourceChangeToDocumentChangeEvent,
  type WorkflowLiveSession
} from "../workflowLiveSession";
import { COMMENT_NODE_TYPE, GROUP_NODE_TYPE } from "../../constants/nodeTypes";

const TEXT_META: NodeMetadata = {
  node_type: "nodetool.text.Text",
  title: "Text",
  description: "Text node",
  namespace: "nodetool.text",
  layout: "default",
  outputs: [
    {
      name: "output",
      type: {
        type: "str",
        optional: false,
        values: null,
        type_args: [],
        type_name: null
      },
      stream: false
    }
  ],
  properties: [
    {
      name: "text",
      type: {
        type: "str",
        optional: false,
        values: null,
        type_args: [],
        type_name: null
      },
      default: "",
      title: "Text",
      description: "Text value",
      required: false
    }
  ],
  inline_fields: ["text"],
  supports_dynamic_inputs: false,
  supports_dynamic_outputs: false,
  recommended_models: [],
  is_streaming_output: false,
  required_settings: []
};

const DYNAMIC_META: NodeMetadata = {
  ...TEXT_META,
  node_type: "nodetool.test.Dynamic",
  title: "Dynamic",
  supports_dynamic_inputs: true,
  allowed_dynamic_slot_types: [
    {
      type: "int",
      optional: false,
      values: null,
      type_args: [],
      type_name: null
    },
    {
      type: "list",
      optional: false,
      values: null,
      type_args: [
        {
          type: "str",
          optional: false,
          values: null,
          type_args: [],
          type_name: null
        }
      ],
      type_name: null
    }
  ]
};

function makeWorkflow(overrides: Partial<Workflow> = {}): Workflow {
  return {
    id: "wf-reg-1",
    name: "Regression Workflow",
    access: "private",
    description: "",
    thumbnail: "",
    tags: [],
    run_mode: "workflow",
    settings: {},
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    graph: {
      nodes: [
        {
          id: "n1",
          type: "nodetool.text.Text",
          data: { text: "one", extra: "keep-or-remove" },
          dynamic_properties: {},
          ui_properties: {
            position: { x: 10, y: 20 },
            selected: false,
            selectable: true,
            title: "One"
          }
        },
        {
          id: "n2",
          type: "nodetool.text.Text",
          data: { text: "two" },
          dynamic_properties: {},
          ui_properties: {
            position: { x: 200, y: 20 },
            selected: false,
            selectable: true,
            title: "Two"
          }
        }
      ],
      edges: []
    },
    ...overrides
  };
}

function makeMockBackend(
  overrides: Partial<DocumentBackend> = {}
): DocumentBackend & {
  applyOpMock: jest.Mock<Promise<DocumentMutationOutcome>, [ApplyDocumentOpRequest]>;
  applyBatchMock: jest.Mock<Promise<DocumentMutationOutcome>, [ApplyDocumentBatchRequest]>;
  getDeltasSinceMock: jest.Mock<Promise<DocumentDeltasSinceResult>, [Parameters<DocumentBackend["getDeltasSince"]>[0]]>;
  getSnapshotMock: jest.Mock<Promise<DocumentSnapshotResult<Workflow>>, [Parameters<DocumentBackend["getSnapshot"]>[0]]>;
  undoMock: jest.Mock<Promise<DocumentMutationOutcome>, [DocumentUndoRequest]>;
  checkpointMock: jest.Mock<Promise<DocumentCheckpointOutcome>, [Parameters<DocumentBackend["checkpoint"]>[0]]>;
} {
  let rev = 1;
  const applyOpMock = jest.fn<Promise<DocumentMutationOutcome>, [ApplyDocumentOpRequest]>(
    async (_req) => {
      rev += 1;
      return {
        kind: "workflow",
        id: "wf-reg-1",
        revision: rev,
        baseRevision: rev - 1,
        updatedAt: "2026-01-01T00:00:05.000Z",
        replayed: false,
        idMap: {},
        history: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY, canUndo: true, undoDepth: 1 },
        deltaOmitted: false
      };
    }
  );
  const applyBatchMock = jest.fn<Promise<DocumentMutationOutcome>, [ApplyDocumentBatchRequest]>(
    async (_req) => {
      rev += 1;
      return {
        kind: "workflow",
        id: "wf-reg-1",
        revision: rev,
        baseRevision: rev - 1,
        updatedAt: "2026-01-01T00:00:05.000Z",
        replayed: false,
        idMap: {},
        history: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY, canUndo: true, undoDepth: 1 },
        deltaOmitted: false
      };
    }
  );
  const getDeltasSinceMock = jest.fn<
    Promise<DocumentDeltasSinceResult>,
    [Parameters<DocumentBackend["getDeltasSince"]>[0]]
  >(async () => ({
    kind: "workflow",
    id: "wf-reg-1",
    updatedAt: "2026-01-01T00:00:05.000Z",
    currentRevision: rev,
    fullReloadRequired: false,
    deltas: [],
    history: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY }
  }));
  const getSnapshotMock = jest.fn<
    Promise<DocumentSnapshotResult<Workflow>>,
    [Parameters<DocumentBackend["getSnapshot"]>[0]]
  >(async () => ({
    kind: "workflow",
    id: "wf-reg-1",
    projectId: "",
    revision: rev,
    schemaVersion: 1,
    updatedAt: "2026-01-01T00:00:05.000Z",
    document: makeWorkflow(),
    history: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY }
  }));
  const undoMock = jest.fn<Promise<DocumentMutationOutcome>, [DocumentUndoRequest]>(
    async (_req) => {
      rev += 1;
      return {
        kind: "workflow",
        id: "wf-reg-1",
        revision: rev,
        baseRevision: rev - 1,
        updatedAt: "2026-01-01T00:00:05.000Z",
        replayed: false,
        idMap: {},
        history: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY },
        deltaOmitted: false
      };
    }
  );
  const checkpointMock = jest.fn<
    Promise<DocumentCheckpointOutcome>,
    [Parameters<DocumentBackend["checkpoint"]>[0]]
  >(async () => ({
    kind: "workflow",
    id: "wf-reg-1",
    revision: rev,
    updatedAt: "2026-01-01T00:00:05.000Z",
    saveType: "manual",
    materialized: true
  }));

  return {
    getSnapshot: getSnapshotMock as DocumentBackend["getSnapshot"],
    getDeltasSince: getDeltasSinceMock,
    applyOp: applyOpMock,
    applyBatch: applyBatchMock,
    commitPatch: jest.fn(),
    undo: undoMock,
    redo: jest.fn(),
    checkpoint: checkpointMock,
    emitUiHint: jest.fn(async () => undefined),
    saveLegacy: jest.fn(),
    applyOpMock,
    applyBatchMock,
    getDeltasSinceMock,
    getSnapshotMock,
    undoMock,
    checkpointMock,
    ...overrides
  };
}

describe("workflow live session Astra R1 regressions", () => {
  beforeEach(() => {
    useMetadataStore.getState().setMetadata({
      [TEXT_META.node_type]: TEXT_META,
      [DYNAMIC_META.node_type]: DYNAMIC_META
    });
  });

  it("ASTRA-DOC-WEB-5: includes built-in Comment and Group metadata in contracts", () => {
    const contracts = collectNodeTypeContracts(
      [
        { op: "addNode", node: { id: "c1", type: COMMENT_NODE_TYPE } },
        { op: "addNode", node: { id: "g1", type: GROUP_NODE_TYPE } }
      ],
      [],
      {}
    );
    expect(contracts?.[COMMENT_NODE_TYPE]).toBeDefined();
    expect(contracts?.[GROUP_NODE_TYPE]).toBeDefined();
  });

  it("ASTRA-DOC-WEB-33: recursively formats allowed_dynamic_slot_types", () => {
    expect(formatContractTypeMetadata(DYNAMIC_META.allowed_dynamic_slot_types?.[1])).toBe(
      "list[str]"
    );
    const contract = buildNodeTypeContract(DYNAMIC_META);
    expect(contract.allowed_dynamic_slot_types).toEqual(["int", "list[str]"]);
  });

  it("ASTRA-DOC-WEB-25: preserves non-live workflow envelope attributes on snapshot merge", () => {
    const existing = makeWorkflow({
      project_id: "proj-42",
      run_mode: "app",
      html_app: "<div>app</div>",
      tool_name: "my_tool",
      package_name: "pkg"
    });
    const strippedSnapshot = {
      id: existing.id,
      name: "Server Name",
      access: "private",
      description: "updated",
      graph: existing.graph
    } as unknown as Workflow;
    const merged = mergeWorkflowSnapshot(existing, strippedSnapshot);
    expect(merged.name).toBe("Server Name");
    expect(merged.project_id).toBe("proj-42");
    expect(merged.run_mode).toBe("app");
    expect(merged.html_app).toBe("<div>app</div>");
    expect(merged.tool_name).toBe("my_tool");
    expect(merged.package_name).toBe("pkg");
  });

  it("ASTRA-DOC-WEB-29: forwards transition_type on resourceChangeToDocumentChangeEvent", () => {
    const update: ResourceChangeUpdate = {
      type: "resource_change",
      event: "updated",
      resource_type: "workflow",
      resource: { id: "wf-reg-1" },
      revision: 3,
      base_revision: 2,
      transition_type: "undo",
      delta: { kind: "workflow" }
    };
    const ev = resourceChangeToDocumentChangeEvent(update);
    expect(ev?.transitionType).toBe("undo");
  });

  it("ASTRA-DOC-WEB-35 & WEB-36: migrates legacy node types and assigns stable edge IDs", () => {
    const legacy = makeWorkflow({
      graph: {
        nodes: [
          {
            id: "s1",
            type: "nodetool.text.SaveTextFile",
            data: { name: "out.txt" },
            ui_properties: { position: { x: 0, y: 0 } }
          },
          {
            id: "s2",
            type: "nodetool.text.Text",
            data: { text: "hi" },
            ui_properties: { position: { x: 200, y: 0 } }
          }
        ],
        edges: [
          {
            source: "s2",
            sourceHandle: "output",
            target: "s1",
            targetHandle: "value"
          } as unknown as Workflow["graph"] extends { edges?: infer E } ? E extends Array<infer Item> ? Item : never : never
        ]
      }
    });
    const first = normalizeWorkflowForLive(legacy);
    const second = normalizeWorkflowForLive(legacy);
    expect(first.migrated).toBe(true);
    expect(first.workflow.graph?.nodes?.[0].type).toBe("nodetool.text.SaveText");
    const edgeId1 = first.workflow.graph?.edges?.[0].id;
    const edgeId2 = second.workflow.graph?.edges?.[0].id;
    expect(typeof edgeId1).toBe("string");
    expect(edgeId1).toBe(edgeId2);
  });

  it("ASTRA-DOC-WEB-39: applyWorkflowDeltaToState ignores stale draft position after reparent", () => {
    const node: Node<NodeData> = {
      id: "child-1",
      type: "nodetool.text.Text",
      parentId: "group-1",
      position: { x: 75, y: 10 },
      data: {
        properties: { text: "hello" },
        workflow_id: "wf-reg-1",
        dynamic_properties: {},
        dynamic_inputs: {},
        selectable: true
      }
    };
    const delta: WorkflowDocumentDelta = {
      kind: "workflow",
      nodes: {
        removed: [],
        upserted: [
          {
            id: "child-1",
            type: "nodetool.text.Text",
            parent_id: null,
            data: { text: "hello" },
            ui_properties: { position: { x: 575, y: 10 } }
          }
        ]
      }
    };
    const patched = applyWorkflowDeltaToState(
      {
        workflow: makeWorkflow(),
        nodes: [node],
        edges: [],
        links: [],
        draftPositions: { "child-1": { x: 75, y: 10 } },
        draftParentIds: { "child-1": "group-1" }
      },
      delta
    );
    expect(patched.nodes[0].parentId).toBeUndefined();
    expect(patched.nodes[0].position).toEqual({ x: 575, y: 10 });
  });

  it("ASTRA-DOC-WEB-8: resetConfirmed preserves previous optimistic doc for finishReplay diff", async () => {
    const core = await loadWorkflowWasmCore();
    const initial = makeWorkflow();
    const handle = new WasmWorkflowOptimisticHandle(core, initial);
    try {
      const recovered = makeWorkflow({
        graph: {
          nodes: [
            ...(initial.graph?.nodes ?? []),
            {
              id: "n3",
              type: "nodetool.text.Text",
              data: { text: "from-server" },
              dynamic_properties: {},
              ui_properties: { position: { x: 400, y: 20 } }
            }
          ],
          edges: []
        }
      });
      handle.resetConfirmed(recovered);
      handle.beginReplayFromConfirmed();
      const delta = handle.finishReplay() as WorkflowDocumentDelta | undefined;
      expect(delta?.kind).toBe("workflow");
      expect(delta?.nodes?.upserted.some((n) => n["id"] === "n3")).toBe(true);
    } finally {
      handle.dispose();
    }
  });

  it("ASTRA-DOC-WEB-1, WEB-4, WEB-6, WEB-7, WEB-41, WEB-42, WEB-43, WEB-55", async () => {
    const core = await loadWorkflowWasmCore();
    const wf = makeWorkflow();
    const store = createNodeStore(wf);
    const backend = makeMockBackend();
    const session: WorkflowLiveSession = createWorkflowLiveSession({
      workflowId: wf.id,
      initialWorkflow: wf,
      initialRevision: 1,
      backend,
      loadWorkflowCore: async () => core,
      getNodes: () => store.getState().nodes,
      onDelta: (delta) => store.getState().applyLiveDelta(delta),
      onSnapshotReset: (doc, rev) => store.getState().applyLiveSnapshot(doc, rev),
      onHistoryChange: (h) => store.getState().setLiveHistory(h),
      onRevisionChange: (r) => store.getState().setLiveRevision(r),
      onStateChange: (s) => store.getState().setLiveRuntimeState(s)
    });
    store.getState().attachLiveSession(session);
    await session.ready;

    try {
      // WEB-1: setNodes emits targeted moveNodes op, never replaceGraph
      const moved = store
        .getState()
        .nodes.map((n) => (n.id === "n1" ? { ...n, position: { x: 99, y: 42 } } : n));
      store.getState().setNodes(moved);
      await session.flush();
      expect(
        backend.applyOpMock.mock.calls.some(([r]) => r.op.op === "replaceGraph")
      ).toBe(false);
      expect(
        backend.applyOpMock.mock.calls.some(([r]) => r.op.op === "moveNodes")
      ).toBe(true);

      // WEB-7: removing a property emits removeProperty
      store.getState().updateNodeData("n1", { properties: { text: "one" } });
      await session.flush();
      expect(
        backend.applyOpMock.mock.calls.some(
          ([r]) => r.op.op === "removeProperty" && r.op.name === "extra"
        )
      ).toBe(true);

      // WEB-43: updating link content under existing ID emits removeLink + addLink
      session.applyOp({
        op: "addLink",
        link: { id: "lnk-1", source: "n1", target: "n2", label: "old", kind: null }
      });
      await session.flush();
      backend.applyBatchMock.mockClear();
      store.getState().setLinks([
        { id: "lnk-1", source: "n1", target: "n2", label: "new", kind: null }
      ]);
      await session.flush();
      const linkBatch = backend.applyBatchMock.mock.calls.at(-1)?.[0];
      expect(linkBatch?.ops.map((op) => op.op)).toEqual(["removeLink", "addLink"]);

      // WEB-41 + WEB-42: grouped paste commits ONE batch and updates local selection
      store.getState().setSelectedNodes([store.getState().findNode("n1")!]);
      expect(store.getState().findNode("n1")?.selected).toBe(true);
      backend.applyBatchMock.mockClear();
      const copiedNode: Node<NodeData> = {
        id: "n3",
        type: "nodetool.text.Text",
        position: { x: 50, y: 80 },
        selected: true,
        targetPosition: Position.Left,
        data: {
          properties: { text: "pasted" },
          workflow_id: wf.id,
          dynamic_properties: {},
          dynamic_inputs: {},
          selectable: true
        }
      };
      const existingDeselected = store
        .getState()
        .nodes.map((n) => ({ ...n, selected: false }));
      store.temporal.getState().beginGroup();
      store.getState().setNodes([...existingDeselected, copiedNode]);
      store.getState().setEdges([
        {
          id: "e-pasted",
          source: "n1",
          sourceHandle: "output",
          target: "n3",
          targetHandle: "text"
        } as Edge
      ]);
      store.temporal.getState().endGroup();
      await session.flush();
      expect(backend.applyBatchMock).toHaveBeenCalledTimes(1);
      expect(
        backend.applyBatchMock.mock.calls[0][0].ops.map((op) => op.op)
      ).toEqual(["addNode", "addEdge"]);
      expect(store.getState().findNode("n1")?.selected).toBe(false);
      expect(store.getState().findNode("n3")?.selected).toBe(true);

      // WEB-55: applyLiveSnapshot preserves edge selection
      store.getState().setEdgeSelectionState({ "e-pasted": true });
      store.getState().applyLiveSnapshot(session.getOptimisticDoc()!, session.getConfirmedRevision());
      expect(store.getState().findEdge("e-pasted")?.selected).toBe(true);

      // WEB-6: convertNodeType emits atomic removeNodes + addNode batch
      backend.applyBatchMock.mockClear();
      const converted = store.getState().convertNodeType("n3", "nodetool.text.Text", {
        text: "converted"
      });
      expect(converted).toBe(true);
      await session.flush();
      const convertCall = backend.applyBatchMock.mock.calls.at(-1)?.[0];
      expect(convertCall?.ops.slice(0, 2).map((op) => op.op)).toEqual([
        "removeNodes",
        "addNode"
      ]);
    } finally {
      store.getState().cleanup();
    }
  });

  it("ASTRA-DOC-WEB-4: chunks 65-node bulk edits into valid <=64-op batches", async () => {
    const core = await loadWorkflowWasmCore();
    const nodes = Array.from({ length: 65 }, (_, i) => ({
      id: `bulk-${i}`,
      type: "nodetool.text.Text",
      data: { text: `v-${i}` },
      dynamic_properties: {},
      ui_properties: { position: { x: i * 10, y: 0 } }
    }));
    const wf = makeWorkflow({ graph: { nodes, edges: [] } });
    const store = createNodeStore(wf);
    const backend = makeMockBackend();
    const session = createWorkflowLiveSession({
      workflowId: wf.id,
      initialWorkflow: wf,
      initialRevision: 1,
      backend,
      loadWorkflowCore: async () => core,
      getNodes: () => store.getState().nodes,
      onDelta: (delta) => store.getState().applyLiveDelta(delta)
    });
    store.getState().attachLiveSession(session);
    await session.ready;
    try {
      store.getState().updateNodesProperties(
        nodes.map((n) => n.id),
        { text: "updated" }
      );
      await session.flush();
      expect(backend.applyBatchMock).toHaveBeenCalledTimes(1);
      expect(backend.applyBatchMock.mock.calls[0][0].ops.length).toBe(64);
      expect(backend.applyOpMock).toHaveBeenCalledTimes(1);
      expect(
        store.getState().nodes.every((n) => n.data.properties.text === "updated")
      ).toBe(true);
    } finally {
      store.getState().cleanup();
    }
  });

  it("ASTRA-DOC-WEB-9, WEB-11, WEB-12, WEB-14, WEB-32, WEB-54", async () => {
    const core = await loadWorkflowWasmCore();

    // WEB-14: init failure calls onInitError and unregisters
    const onInitError = jest.fn();
    const failedSession = createWorkflowLiveSession({
      workflowId: "wf-fail-init",
      initialWorkflow: makeWorkflow({ id: "wf-fail-init" }),
      backend: makeMockBackend(),
      loadWorkflowCore: async () => {
        throw new Error("wasm boom");
      },
      onInitError
    });
    await failedSession.ready;
    expect(failedSession.isFailed()).toBe(true);
    expect(onInitError).toHaveBeenCalledTimes(1);
    await expect(failedSession.flush()).rejects.toThrow("wasm boom");

    // WEB-54: ui_hint returns false when no onUiHint callback exists
    const backend = makeMockBackend();
    const onQueueLimit = jest.fn();
    const session = createWorkflowLiveSession({
      workflowId: "wf-reg-1",
      initialWorkflow: makeWorkflow(),
      initialRevision: 1,
      backend,
      loadWorkflowCore: async () => core,
      onQueueLimit
    });
    await session.ready;
    try {
      expect(
        session.handleResourceChange({
          type: "resource_change",
          event: "ui_hint",
          resource_type: "workflow",
          resource: { id: "wf-reg-1" },
          ui_hint: { hintType: "focus_nodes", payload: { node_ids: ["n1"] } }
        })
      ).toBe(false);

      // WEB-11: reconcile fetches deltas and handles registry helpers
      expect(webDocumentFeed.publish("workflow", "wf-reg-1", null)).toBe(true);
      webDocumentFeed.reconnect();
      await session.flush();
      expect(backend.getDeltasSinceMock).toHaveBeenCalled();

      // WEB-9: omitted undo triggers authoritative snapshot recovery
      backend.undoMock.mockResolvedValueOnce({
        kind: "workflow",
        id: "wf-reg-1",
        revision: 3,
        baseRevision: 2,
        updatedAt: "2026-01-01T00:00:05.000Z",
        replayed: false,
        idMap: {},
        history: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY },
        deltaOmitted: true
      });
      session.applyOp({ op: "renameNode", id: "n1", title: "Changed" });
      await session.flush();
      const undoRes = await backend.undo({
        userId: "u",
        kind: "workflow",
        id: "wf-reg-1",
        mutationId: "m-undo",
        expectedRevision: 2,
        editingInstance: "e"
      });
      expect(undoRes.deltaOmitted).toBe(true);

      // WEB-32: queue limit error is caught cleanly instead of throwing
      const innerSession = (session as unknown as { session: { applyOp: () => never } }).session;
      const origApply = innerSession.applyOp;
      innerSession.applyOp = () => {
        throw new DocumentQueueLimitError("queue_full", "queue full");
      };
      const limitRes = session.applyOp({ op: "renameNode", id: "n1", title: "X" });
      innerSession.applyOp = origApply;
      expect(limitRes?.ok).toBe(false);
      expect(onQueueLimit).toHaveBeenCalledTimes(1);
    } finally {
      session.dispose();
    }
  });

  it("ASTRA-DOC-WEB-2, WEB-10, WEB-12, WEB-27: pending/dirty tracking, multi-delta undo mirror invalidation, recovery error, and pre-ready buffering", async () => {
    const core = await loadWorkflowWasmCore();

    // WEB-27 + WEB-2: pre-ready edit buffers cleanly without setting legacy workflowIsDirty
    let resolveCore!: (m: typeof core) => void;
    const delayedCore = new Promise<typeof core>((resolve) => {
      resolveCore = resolve;
    });
    const wf = makeWorkflow();
    const store = createNodeStore(wf);
    const backend = makeMockBackend();
    const onRecoveryError = jest.fn();
    const session = createWorkflowLiveSession({
      workflowId: wf.id,
      initialWorkflow: wf,
      initialRevision: 1,
      backend,
      loadWorkflowCore: () => delayedCore,
      getNodes: () => store.getState().nodes,
      onDelta: (delta) => store.getState().applyLiveDelta(delta),
      onStateChange: (s) => store.getState().setLiveRuntimeState(s),
      onRecoveryError
    });
    store.getState().attachLiveSession(session);
    store.getState().updateNodeData("n1", { title: "Buffered" });
    expect(store.getState().workflowIsDirty).toBe(false);
    expect(store.getState().hasUnsavedChanges()).toBe(true);

    resolveCore(core);
    await session.flush();
    expect(store.getState().hasUnsavedChanges()).toBe(false);
    expect(backend.applyOpMock).toHaveBeenCalledTimes(1);

    try {
      // WEB-10: multi-delta catch-up invalidates local undo mirror
      backend.getDeltasSinceMock.mockResolvedValueOnce({
        kind: "workflow",
        id: "wf-reg-1",
        updatedAt: "2026-01-01T00:00:05.000Z",
        currentRevision: 4,
        fullReloadRequired: false,
        deltas: [
          {
            baseRevision: 2,
            revision: 3,
            transitionType: "apply",
            actorInstance: "peer",
            delta: { kind: "workflow" }
          },
          {
            baseRevision: 3,
            revision: 4,
            transitionType: "apply",
            actorInstance: "peer",
            delta: { kind: "workflow" }
          }
        ],
        history: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY, canUndo: true, undoDepth: 2 }
      });
      await session.reconcile();
      const undoRes = session.undo();
      expect(undoRes?.mode).toBe("server_undo");

      // WEB-12: failed reconcile records recoveryError and flush() rejects instead of hanging
      backend.getDeltasSinceMock.mockRejectedValueOnce(new Error("offline"));
      await session.reconcile();
      expect(onRecoveryError).toHaveBeenCalledTimes(1);
      expect(session.getRecoveryError()?.message).toBe("offline");
      await expect(session.flush()).rejects.toThrow("offline");

      // Resumes cleanly on reconnect
      backend.getDeltasSinceMock.mockResolvedValueOnce({
        kind: "workflow",
        id: "wf-reg-1",
        updatedAt: "2026-01-01T00:00:05.000Z",
        currentRevision: 4,
        fullReloadRequired: false,
        deltas: [],
        history: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY }
      });
      await session.reconcile();
      expect(session.getRecoveryError()).toBeNull();
      await expect(session.flush()).resolves.toBeUndefined();
    } finally {
      store.getState().cleanup();
    }
  });

  it("ASTRA-DOC-WEB-34, WEB-37, WEB-38, WEB-40: atomic dynamic connect, metadata edge preservation, drag deletion pruning, and group auto-expansion", async () => {
    const INT_META: NodeMetadata = {
      ...TEXT_META,
      node_type: "nodetool.number.Int",
      outputs: [
        {
          name: "output",
          type: {
            type: "int",
            optional: false,
            values: null,
            type_args: [],
            type_name: null
          },
          stream: false
        }
      ]
    };
    useMetadataStore.getState().setMetadata({
      [TEXT_META.node_type]: TEXT_META,
      [INT_META.node_type]: INT_META,
      [DYNAMIC_META.node_type]: DYNAMIC_META
    });
    const core = await loadWorkflowWasmCore();
    const wf = makeWorkflow({
      graph: {
        nodes: [
          {
            id: "src",
            type: "nodetool.number.Int",
            data: {},
            dynamic_properties: {},
            ui_properties: { position: { x: 0, y: 0 } }
          },
          {
            id: "dyn",
            type: "nodetool.test.Dynamic",
            data: {},
            dynamic_properties: { slot1: 0 },
            dynamic_inputs: {},
            ui_properties: { position: { x: 300, y: 0 } }
          },
          {
            id: "grp",
            type: GROUP_NODE_TYPE,
            data: {},
            dynamic_properties: {},
            ui_properties: { position: { x: 0, y: 0 }, width: 400, height: 300 }
          }
        ],
        edges: []
      }
    });
    const store = createNodeStore(wf);
    const backend = makeMockBackend();
    const session = createWorkflowLiveSession({
      workflowId: wf.id,
      initialWorkflow: wf,
      initialRevision: 1,
      backend,
      loadWorkflowCore: async () => core,
      getNodes: () => store.getState().nodes,
      onDelta: (delta) => store.getState().applyLiveDelta(delta)
    });
    store.getState().attachLiveSession(session);
    await session.ready;

    try {
      // WEB-34: connecting to untyped dynamic input infers type atomically
      store.getState().onConnect({
        source: "src",
        sourceHandle: "output",
        target: "dyn",
        targetHandle: "slot1"
      });
      await session.flush();
      const connectBatch = backend.applyBatchMock.mock.calls.at(-1)?.[0];
      expect(connectBatch?.ops.map((op) => op.op)).toEqual([
        "setDynamicInputType",
        "addEdge"
      ]);

      // WEB-37: metadata update while live does not strip edges
      const edgeCountBefore = store.getState().edges.length;
      useMetadataStore.getState().setMetadata({
        [TEXT_META.node_type]: TEXT_META,
        [INT_META.node_type]: { ...INT_META, outputs: [] },
        [DYNAMIC_META.node_type]: DYNAMIC_META
      });
      expect(store.getState().edges.length).toBe(edgeCountBefore);
      useMetadataStore.getState().setMetadata({
        [TEXT_META.node_type]: TEXT_META,
        [INT_META.node_type]: INT_META,
        [DYNAMIC_META.node_type]: DYNAMIC_META
      });

      // WEB-38: remote deletion during drag prunes deleted id from draftPositions
      store.getState().setDraftPositions({
        src: { x: 15, y: 15 },
        dyn: { x: 325, y: 0 }
      });
      store.getState().applyLiveDelta({
        kind: "workflow",
        nodes: { removed: ["src"], upserted: [] }
      });
      expect(store.getState().draftPositions["src"]).toBeUndefined();
      backend.applyOpMock.mockClear();
      store.getState().commitDragPositions("Move nodes");
      await session.flush();
      const moveCall = backend.applyOpMock.mock.calls.at(-1)?.[0];
      expect(moveCall?.op.op).toBe("moveNodes");
      if (moveCall?.op.op === "moveNodes") {
        expect(Object.keys(moveCall.op.positions as Record<string, unknown>)).toEqual(["dyn"]);
      }

      // WEB-40: group expandParent dimension change (setAttributes: true) is committed
      backend.applyBatchMock.mockClear();
      store.getState().onNodesChange([
        {
          id: "grp",
          type: "dimensions",
          dimensions: { width: 560, height: 340 },
          setAttributes: true
        }
      ]);
      await session.flush();
      const expandCall =
        backend.applyOpMock.mock.calls.at(-1)?.[0] ??
        backend.applyBatchMock.mock.calls.at(-1)?.[0];
      expect(expandCall).toBeDefined();
      const expandOp =
        "op" in expandCall!
          ? expandCall.op
          : expandCall!.ops.find((op) => op.op === "setNodeField");
      expect(expandOp).toMatchObject({
        op: "setNodeField",
        id: "grp",
        field: "ui_properties"
      });
    } finally {
      store.getState().cleanup();
    }
  });

  it("advances OptimisticDocumentSession confirmedRevision after fullReloadRequired reconcile so the next edit avoids a spurious 409", async () => {
    useMetadataStore.getState().setMetadata({
      [TEXT_META.node_type]: TEXT_META
    });
    const core = await loadWorkflowWasmCore();
    const initialWf = makeWorkflow();
    const store = createNodeStore(initialWf);
    const backend = makeMockBackend();
    const onSnapshotReset = jest.fn((doc: Workflow, rev: number) =>
      store.getState().applyLiveSnapshot(doc, rev)
    );
    const session = createWorkflowLiveSession({
      workflowId: initialWf.id,
      initialWorkflow: initialWf,
      initialRevision: 4,
      backend,
      loadWorkflowCore: async () => core,
      getNodes: () => store.getState().nodes,
      onDelta: (delta) => store.getState().applyLiveDelta(delta),
      onSnapshotReset
    });
    store.getState().attachLiveSession(session);
    await session.ready;

    try {
      expect(session.getConfirmedRevision()).toBe(4);

      const reloadedWf = makeWorkflow({
        name: "Updated via CLI",
        graph: {
          nodes: [
            ...(initialWf.graph?.nodes ?? []),
            {
              id: "n3",
              type: "nodetool.text.Text",
              data: { text: "from-cli" },
              dynamic_properties: {},
              ui_properties: {
                position: { x: 400, y: 20 },
                selected: false,
                selectable: true,
                title: "From CLI"
              }
            }
          ],
          edges: []
        }
      });

      backend.getDeltasSinceMock.mockResolvedValueOnce({
        kind: "workflow",
        id: initialWf.id,
        updatedAt: "2026-01-01T00:01:00.000Z",
        currentRevision: 6,
        fullReloadRequired: true,
        deltas: [],
        history: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY, canUndo: false, undoDepth: 0 }
      });
      backend.getSnapshotMock.mockResolvedValueOnce({
        kind: "workflow",
        id: initialWf.id,
        projectId: "",
        revision: 6,
        updatedAt: "2026-01-01T00:01:00.000Z",
        schemaVersion: 1,
        document: reloadedWf,
        history: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY, canUndo: false, undoDepth: 0 }
      });

      await session.reconcile();

      expect(session.getConfirmedRevision()).toBe(6);
      expect(backend.getSnapshotMock).toHaveBeenCalledTimes(1);
      expect(onSnapshotReset).toHaveBeenCalledTimes(1);
      expect(onSnapshotReset.mock.calls[0]?.[1]).toBe(6);

      backend.applyOpMock.mockClear();
      backend.applyOpMock.mockResolvedValueOnce({
        kind: "workflow",
        id: initialWf.id,
        baseRevision: 6,
        revision: 7,
        updatedAt: "2026-01-01T00:01:05.000Z",
        history: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY, canUndo: true, undoDepth: 1 },
        replayed: false
      });

      store
        .getState()
        .updateNodeData("n3", { properties: { text: "edited-after-reload" } });
      await session.flush();

      expect(backend.applyOpMock).toHaveBeenCalledTimes(1);
      expect(backend.applyOpMock.mock.calls[0]?.[0]?.expectedRevision).toBe(6);
      expect(session.getConfirmedRevision()).toBe(7);
    } finally {
      store.getState().cleanup();
    }
  });

  it("ASTRA-PY-9: reconciliation publishes post-catchup revision/doc, rejects stale snapshots, and preserves pending local edits", async () => {
    useMetadataStore.getState().setMetadata({
      [TEXT_META.node_type]: TEXT_META
    });
    const core = await loadWorkflowWasmCore();
    const initialWf = makeWorkflow();
    const store = createNodeStore(initialWf);
    const backend = makeMockBackend();
    const onSnapshotReset = jest.fn((doc: Workflow, rev: number) =>
      store.getState().applyLiveSnapshot(doc, rev)
    );
    const session = createWorkflowLiveSession({
      workflowId: initialWf.id,
      initialWorkflow: initialWf,
      initialRevision: 10,
      backend,
      loadWorkflowCore: async () => core,
      getNodes: () => store.getState().nodes,
      onDelta: (delta) => store.getState().applyLiveDelta(delta),
      onSnapshotReset
    });
    store.getState().attachLiveSession(session);
    await session.ready;

    try {
      // Scenario 1: Reconcile fetches rev 11, and while catch-up is active a rev 12 WS delta arrives.
      const rev11Wf = makeWorkflow({
        name: "Rev 11",
        graph: {
          nodes: [
            ...(initialWf.graph?.nodes ?? []),
            {
              id: "n-rev11",
              type: "nodetool.text.Text",
              data: { text: "from-rev-11" },
              dynamic_properties: {},
              ui_properties: {
                position: { x: 320, y: 20 },
                selected: false,
                selectable: true,
                title: "Rev 11 Node"
              }
            }
          ],
          edges: []
        }
      });

      let resolveStagedDeltas!: (res: DocumentDeltasSinceResult) => void;
      const stagedDeltasGate = new Promise<DocumentDeltasSinceResult>((resolve) => {
        resolveStagedDeltas = resolve;
      });
      let getDeltasCalls = 0;
      backend.getDeltasSinceMock.mockImplementation(async () => {
        getDeltasCalls += 1;
        if (getDeltasCalls === 1) {
          return {
            kind: "workflow",
            id: initialWf.id,
            updatedAt: "2026-01-01T00:01:00.000Z",
            currentRevision: 11,
            fullReloadRequired: true,
            deltas: [],
            history: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY }
          };
        }
        return stagedDeltasGate;
      });
      backend.getSnapshotMock.mockResolvedValueOnce({
        kind: "workflow",
        id: initialWf.id,
        projectId: "",
        revision: 11,
        updatedAt: "2026-01-01T00:01:00.000Z",
        schemaVersion: 1,
        document: rev11Wf,
        history: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY }
      });

      const reconcilePromise = session.reconcile();
      // Wait for getSnapshot(rev 11) and catch-up entry before injecting rev 12 WS delta.
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      // Inject rev 12 WS delta while catch-up is active (enters catchUpBuffer).
      session.onRemoteEvent({
        kind: "workflow",
        id: initialWf.id,
        baseRevision: 11,
        revision: 12,
        transitionType: "apply",
        writerInstance: "remote-peer",
        delta: {
          kind: "workflow",
          nodes: {
            removed: [],
            upserted: [
              {
                id: "n-rev12",
                type: "nodetool.text.Text",
                data: { text: "from-rev-12" },
                dynamic_properties: {},
                ui_properties: {
                  position: { x: 480, y: 20 },
                  selected: false,
                  selectable: true,
                  title: "Rev 12 Node"
                }
              }
            ]
          }
        },
        history: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY }
      });

      resolveStagedDeltas({
        kind: "workflow",
        id: initialWf.id,
        updatedAt: "2026-01-01T00:01:00.000Z",
        currentRevision: 11,
        fullReloadRequired: true,
        deltas: [],
        history: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY }
      });

      await reconcilePromise;

      expect(session.getConfirmedRevision()).toBe(12);
      expect(onSnapshotReset).toHaveBeenCalled();
      const lastResetCall = onSnapshotReset.mock.calls.at(-1);
      expect(lastResetCall?.[1]).toBe(12);
      expect(
        lastResetCall?.[0].graph?.nodes?.some((n) => n.id === "n-rev12")
      ).toBe(true);
      expect(store.getState().findNode("n-rev12")).toBeDefined();

      // Scenario 2: Stale fetched snapshot (rev 11 < confirmed rev 12) is rejected without overwriting UI.
      onSnapshotReset.mockClear();
      backend.getDeltasSinceMock.mockResolvedValueOnce({
        kind: "workflow",
        id: initialWf.id,
        updatedAt: "2026-01-01T00:01:00.000Z",
        currentRevision: 12,
        fullReloadRequired: true,
        deltas: [],
        history: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY }
      });
      backend.getSnapshotMock.mockResolvedValueOnce({
        kind: "workflow",
        id: initialWf.id,
        projectId: "",
        revision: 11,
        updatedAt: "2026-01-01T00:01:00.000Z",
        schemaVersion: 1,
        document: rev11Wf,
        history: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY }
      });

      await session.reconcile();

      expect(onSnapshotReset).not.toHaveBeenCalled();
      expect(session.getConfirmedRevision()).toBe(12);
      expect(store.getState().findNode("n-rev12")).toBeDefined();

      // Scenario 3: Equal-revision reconcile while a local edit is in flight publishes the optimistic doc.
      let releaseLocalOp!: (outcome: DocumentMutationOutcome) => void;
      backend.applyOpMock.mockImplementationOnce(
        () =>
          new Promise<DocumentMutationOutcome>((resolve) => {
            releaseLocalOp = resolve;
          })
      );
      store.getState().updateNodeData("n1", { title: "Local Pending Title" });
      expect(session.hasPendingMutations()).toBe(true);

      onSnapshotReset.mockClear();
      backend.getDeltasSinceMock.mockResolvedValueOnce({
        kind: "workflow",
        id: initialWf.id,
        updatedAt: "2026-01-01T00:01:10.000Z",
        currentRevision: 12,
        fullReloadRequired: true,
        deltas: [],
        history: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY }
      });
      backend.getSnapshotMock.mockResolvedValueOnce({
        kind: "workflow",
        id: initialWf.id,
        projectId: "",
        revision: 12,
        updatedAt: "2026-01-01T00:01:10.000Z",
        schemaVersion: 1,
        document: session.getConfirmedDoc()!,
        history: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY }
      });

      await session.reconcile();

      expect(onSnapshotReset).toHaveBeenCalledTimes(1);
      const publishedNode1 = onSnapshotReset.mock.calls[0]?.[0].graph?.nodes?.find(
        (n) => n.id === "n1"
      );
      expect(publishedNode1?.ui_properties?.title).toBe("Local Pending Title");

      releaseLocalOp({
        kind: "workflow",
        id: initialWf.id,
        baseRevision: 12,
        revision: 13,
        updatedAt: "2026-01-01T00:01:15.000Z",
        history: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY, canUndo: true, undoDepth: 1 },
        replayed: false
      });
      await session.flush();
    } finally {
      store.getState().cleanup();
    }
  });
});
