/**
 * @jest-environment jsdom
 *
 * Unit & integration tests for `workflowLiveSession.ts` and `NodeStore.ts`
 * Phase 2 Slice 2 migration (lazy-loaded WASM `DocumentHandle` +
 * `OptimisticDocumentSession`, drag preview overlay, connected-property
 * preservation, remote delta patching preserving viewport, optimistic undo/redo,
 * and React StrictMode idempotent disposal).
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

import { Position, type Node } from "@xyflow/react";
import {
  EMPTY_DOCUMENT_HISTORY_SUMMARY,
  type ApplyDocumentBatchRequest,
  type ApplyDocumentOpRequest,
  type DocumentCheckpointOutcome,
  type DocumentDeltasSinceResult,
  type DocumentHistorySummary,
  type DocumentMutationOutcome,
  type DocumentSnapshotResult,
  type DocumentUndoRequest,
  type WorkflowDocumentDelta
} from "@nodetool-ai/protocol";
import {
  DocumentConflictError,
  DocumentValidationError,
  DocumentUnavailableError,
  isDocumentConflictError
} from "@nodetool-ai/document-services/optimistic";
import type { DocumentBackend } from "@nodetool-ai/document-services/backend";
import { loadWorkflowWasmCore } from "@nodetool-ai/document-cores-wasm";
import { createNodeStore } from "../NodeStore";
import type { NodeData } from "../NodeData";
import type { NodeMetadata, ResourceChangeUpdate, Workflow } from "../ApiTypes";
import useMetadataStore from "../MetadataStore";
import useErrorStore from "../ErrorStore";
import useResultsStore from "../ResultsStore";
import {
  WasmWorkflowOptimisticHandle,
  buildNodeTypeContract,
  createWorkflowLiveSession,
  dispatchWorkflowLiveResourceChange,
  mapTrpcLiveError,
  type WorkflowLiveSession
} from "../workflowLiveSession";

const TEST_METADATA: Record<string, NodeMetadata> = {
  "nodetool.text.Text": {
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
  }
};

function makeWorkflow(overrides: Partial<Workflow> = {}): Workflow {
  return {
    id: "wf-live-0001",
    name: "Live Workflow",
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
          data: { text: "initial" },
          dynamic_properties: {},
          ui_properties: {
            position: { x: 10, y: 20 },
            selected: false,
            selectable: true,
            title: "Node One"
          }
        },
        {
          id: "n2",
          type: "nodetool.text.Text",
          data: { text: "preserved-inline-value" },
          dynamic_properties: {},
          ui_properties: {
            position: { x: 300, y: 20 },
            selected: false,
            selectable: true,
            title: "Node Two"
          }
        }
      ],
      edges: []
    },
    ...overrides
  };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * In-memory WASM-backed server mock implementing `DocumentBackend`,
 * optionally deferring RPC resolution to simulate Cloud RTT.
 */
class MockLiveWorkflowBackend implements DocumentBackend {
  revision = 0;
  readonly applyOpCalls: ApplyDocumentOpRequest[] = [];
  readonly applyBatchCalls: ApplyDocumentBatchRequest[] = [];
  readonly undoCalls: DocumentUndoRequest[] = [];
  readonly redoCalls: DocumentUndoRequest[] = [];
  readonly checkpointCalls: Array<{ name?: string; saveType?: string }> = [];
  readonly uiHintCalls: Array<{
    hintType: string;
    payload: Readonly<Record<string, unknown>>;
  }> = [];

  deferNextApplyOp: Deferred<void> | null = null;
  deferNextUndo: Deferred<void> | null = null;

  private serverHandle!: WasmWorkflowOptimisticHandle;
  private undoStack: Array<{
    seq: number;
    mutationId: string;
    label: string;
    forwardDelta: WorkflowDocumentDelta;
    inverseDelta: WorkflowDocumentDelta;
  }> = [];
  private redoStack: Array<{
    seq: number;
    mutationId: string;
    label: string;
    forwardDelta: WorkflowDocumentDelta;
    inverseDelta: WorkflowDocumentDelta;
  }> = [];
  private seqCounter = 0;

  async init(initialWorkflow: Workflow): Promise<void> {
    const core = await loadWorkflowWasmCore();
    this.serverHandle = new WasmWorkflowOptimisticHandle(core, initialWorkflow);
  }

  dispose(): void {
    this.serverHandle?.dispose();
  }

  private historySummary(): DocumentHistorySummary {
    const topUndo = this.undoStack[this.undoStack.length - 1];
    const topRedo = this.redoStack[this.redoStack.length - 1];
    return {
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      undoLabel: topUndo?.label ?? "",
      redoLabel: topRedo?.label ?? "",
      undoDepth: this.undoStack.length,
      redoDepth: this.redoStack.length,
      ...(topUndo && {
        topUndoSeq: topUndo.seq,
        topUndoMutationId: topUndo.mutationId
      }),
      ...(topRedo && {
        topRedoSeq: topRedo.seq,
        topRedoMutationId: topRedo.mutationId
      })
    };
  }

  async getSnapshot<TDoc = unknown>(req: {
    userId: string;
    kind: "workflow";
    id: string;
  }): Promise<DocumentSnapshotResult<TDoc>> {
    return {
      kind: req.kind,
      id: req.id,
      projectId: "personal:1",
      document: this.serverHandle.getConfirmedDoc() as unknown as TDoc,
      revision: this.revision,
      updatedAt: "2026-01-01T00:00:00.000Z",
      schemaVersion: 1,
      history: this.historySummary()
    };
  }

  async getDeltasSince(req: {
    userId: string;
    kind: "workflow";
    id: string;
    fromRevision: number;
  }): Promise<DocumentDeltasSinceResult> {
    return {
      kind: req.kind,
      id: req.id,
      currentRevision: this.revision,
      updatedAt: "2026-01-01T00:00:00.000Z",
      fullReloadRequired: true,
      deltas: [],
      history: this.historySummary()
    };
  }

  async applyOp(req: ApplyDocumentOpRequest): Promise<DocumentMutationOutcome> {
    this.applyOpCalls.push(req);
    if (this.deferNextApplyOp) {
      const gate = this.deferNextApplyOp;
      this.deferNextApplyOp = null;
      await gate.promise;
    }
    const baseRevision = this.revision;
    const res = this.serverHandle.applyOptimisticMutation({
      kind: "op",
      op: req.op,
      idSeed: req.idSeed ?? req.mutationId,
      nodeTypeContracts: req.nodeTypeContracts
    });
    if (!res.ok) {
      throw new DocumentValidationError(res.message);
    }
    if (res.delta) {
      this.serverHandle.applyConfirmedDelta(res.delta);
    }
    this.revision += 1;
    this.redoStack.length = 0;
    this.seqCounter += 1;
    this.undoStack.push({
      seq: this.seqCounter,
      mutationId: req.mutationId,
      label: req.label ?? "",
      forwardDelta: (res.delta ?? { kind: "workflow" }) as WorkflowDocumentDelta,
      inverseDelta: (res.inverseDelta ?? {
        kind: "workflow"
      }) as WorkflowDocumentDelta
    });
    return {
      kind: "workflow",
      id: req.id,
      baseRevision,
      revision: this.revision,
      updatedAt: "2026-01-01T00:00:01.000Z",
      delta: res.delta,
      history: this.historySummary(),
      idMap: res.idMap,
      replayed: false
    };
  }

  async applyBatch(
    req: ApplyDocumentBatchRequest
  ): Promise<DocumentMutationOutcome> {
    this.applyBatchCalls.push(req);
    const baseRevision = this.revision;
    const res = this.serverHandle.applyOptimisticMutation({
      kind: "batch",
      ops: req.ops,
      idSeed: req.idSeed ?? req.mutationId,
      nodeTypeContracts: req.nodeTypeContracts
    });
    if (!res.ok) {
      throw new DocumentValidationError(res.message);
    }
    if (res.delta) {
      this.serverHandle.applyConfirmedDelta(res.delta);
    }
    this.revision += 1;
    this.redoStack.length = 0;
    this.seqCounter += 1;
    this.undoStack.push({
      seq: this.seqCounter,
      mutationId: req.mutationId,
      label: req.label ?? "",
      forwardDelta: (res.delta ?? { kind: "workflow" }) as WorkflowDocumentDelta,
      inverseDelta: (res.inverseDelta ?? {
        kind: "workflow"
      }) as WorkflowDocumentDelta
    });
    return {
      kind: "workflow",
      id: req.id,
      baseRevision,
      revision: this.revision,
      updatedAt: "2026-01-01T00:00:01.000Z",
      delta: res.delta,
      history: this.historySummary(),
      idMap: res.idMap,
      replayed: false
    };
  }

  async commitPatch(): Promise<DocumentMutationOutcome> {
    throw new Error("unused");
  }

  async undo(req: DocumentUndoRequest): Promise<DocumentMutationOutcome> {
    this.undoCalls.push(req);
    if (this.deferNextUndo) {
      const gate = this.deferNextUndo;
      this.deferNextUndo = null;
      await gate.promise;
    }
    const entry = this.undoStack.pop();
    if (!entry) {
      throw new DocumentValidationError("Nothing to undo");
    }
    const baseRevision = this.revision;
    this.serverHandle.applyOptimisticDelta(entry.inverseDelta);
    this.serverHandle.applyConfirmedDelta(entry.inverseDelta);
    this.revision += 1;
    this.redoStack.push(entry);
    return {
      kind: "workflow",
      id: req.id,
      baseRevision,
      revision: this.revision,
      updatedAt: "2026-01-01T00:00:02.000Z",
      delta: entry.inverseDelta,
      history: this.historySummary(),
      replayed: false
    };
  }

  async redo(req: DocumentUndoRequest): Promise<DocumentMutationOutcome> {
    this.redoCalls.push(req);
    const entry = this.redoStack.pop();
    if (!entry) {
      throw new DocumentValidationError("Nothing to redo");
    }
    const baseRevision = this.revision;
    this.serverHandle.applyOptimisticDelta(entry.forwardDelta);
    this.serverHandle.applyConfirmedDelta(entry.forwardDelta);
    this.revision += 1;
    this.undoStack.push(entry);
    return {
      kind: "workflow",
      id: req.id,
      baseRevision,
      revision: this.revision,
      updatedAt: "2026-01-01T00:00:03.000Z",
      delta: entry.forwardDelta,
      history: this.historySummary(),
      replayed: false
    };
  }

  async checkpoint(req: {
    id: string;
    name?: string;
    saveType?: string;
  }): Promise<DocumentCheckpointOutcome> {
    this.checkpointCalls.push({ name: req.name, saveType: req.saveType });
    return {
      kind: "workflow",
      id: req.id,
      revision: this.revision,
      updatedAt: "2026-01-01T00:00:04.000Z",
      versionId: "ver-1"
    };
  }

  async emitUiHint(req: {
    hintType: string;
    payload: Readonly<Record<string, unknown>>;
  }): Promise<void> {
    this.uiHintCalls.push({ hintType: req.hintType, payload: req.payload });
  }

  async saveLegacy(): Promise<never> {
    throw new Error("unused");
  }
}

describe("WorkflowLiveSession + NodeStore WASM optimistic integration", () => {
  const originalMetadata = useMetadataStore.getState();
  const originalError = useErrorStore.getState();
  const originalResults = useResultsStore.getState();

  let backend: MockLiveWorkflowBackend;
  let session: WorkflowLiveSession | null = null;

  beforeEach(async () => {
    useMetadataStore.setState(
      { ...originalMetadata, metadata: TEST_METADATA },
      true
    );
    useErrorStore.setState({ ...originalError, clearErrors: jest.fn() }, true);
    useResultsStore.setState(
      { ...originalResults, clearResults: jest.fn() },
      true
    );
    backend = new MockLiveWorkflowBackend();
    await backend.init(makeWorkflow());
  });

  afterEach(() => {
    session?.dispose();
    session = null;
    backend.dispose();
    useMetadataStore.setState(originalMetadata, true);
    useErrorStore.setState(originalError, true);
    useResultsStore.setState(originalResults, true);
  });

  async function mountLiveStore(workflow = makeWorkflow()) {
    const store = createNodeStore(workflow);
    const uiHints: Array<{ hintType: string; payload: Record<string, unknown> }> = [];

    session = createWorkflowLiveSession({
      workflowId: workflow.id,
      initialWorkflow: workflow,
      initialRevision: 0,
      initialHistory: EMPTY_DOCUMENT_HISTORY_SUMMARY,
      backend,
      getNodes: () => store.getState().nodes,
      onDelta: (delta) => store.getState().applyLiveDelta(delta),
      onSnapshotReset: (doc, rev) => store.getState().applyLiveSnapshot(doc, rev),
      onHistoryChange: (history) => store.getState().setLiveHistory(history),
      onRevisionChange: (rev) => store.getState().setLiveRevision(rev),
      onUiHint: (hint) =>
        uiHints.push({
          hintType: hint.hintType,
          payload: { ...hint.payload }
        })
    });
    store.getState().attachLiveSession(session);
    await session.ready;
    return { store, session, uiHints };
  }

  test("0 ms optimistic apply via real WASM handle bypasses temporal and confirms in background", async () => {
    const { store, session: live } = await mountLiveStore();
    const rpcGate = createDeferred<void>();
    backend.deferNextApplyOp = rpcGate;

    const addedNode: Node<NodeData> = {
      id: "n3",
      type: "nodetool.text.Text",
      position: { x: 120, y: 240 },
      targetPosition: Position.Left,
      data: {
        properties: { text: "hello wasm" },
        dynamic_properties: {},
        selectable: true,
        workflow_id: store.getState().workflow.id,
        title: "Third Node"
      }
    };

    // 0 ms optimistic apply BEFORE RPC resolves!
    store.getState().addNode(addedNode);
    expect(store.getState().findNode("n3")).toBeDefined();
    expect(store.getState().findNode("n3")?.data.properties.text).toBe(
      "hello wasm"
    );

    // Server-backed live session bypasses temporal completely.
    expect(store.temporal.getState().isTracking).toBe(false);
    expect(store.temporal.getState().pastStates).toHaveLength(0);

    // RPC was dispatched with NodeTypeContract for nodetool.text.Text.
    expect(backend.applyOpCalls).toHaveLength(1);
    expect(backend.applyOpCalls[0].op.op).toBe("addNode");
    expect(backend.applyOpCalls[0].nodeTypeContracts).toHaveProperty([
      "nodetool.text.Text"
    ]);

    // Background confirmation resolves cleanly.
    rpcGate.resolve();
    await live.flush();
    expect(store.getState().liveRevision).toBe(1);
    expect(store.getState().liveHistory.canUndo).toBe(true);
  });

  test("interactive drag stays in transient draftPositions with zero RPCs, then submits one atomic moveNodes on pointer-up", async () => {
    const { store, session: live } = await mountLiveStore();

    // Simulate 10 drag frames at 60–120 FPS.
    for (let i = 1; i <= 10; i++) {
      store.getState().onNodesChange([
        {
          id: "n1",
          type: "position",
          dragging: true,
          position: { x: 10 + i * 20, y: 20 + i * 10 }
        }
      ]);
    }

    // Visual position & draft overlay updated, ZERO RPCs and ZERO WASM mutations!
    expect(store.getState().findNode("n1")?.position).toEqual({
      x: 210,
      y: 120
    });
    expect(store.getState().draftPositions["n1"]).toEqual({ x: 210, y: 120 });
    expect(backend.applyOpCalls).toHaveLength(0);
    expect(live.getOptimisticDoc()?.graph?.nodes[0].ui_properties?.position).toEqual(
      { x: 10, y: 20 }
    );

    // Pointer-up emits dragging: false -> clears overlay & sends ONE atomic moveNodes op.
    store.getState().onNodesChange([
      {
        id: "n1",
        type: "position",
        dragging: false,
        position: { x: 250, y: 140 }
      }
    ]);

    expect(store.getState().draftPositions).toEqual({});
    expect(store.getState().findNode("n1")?.position).toEqual({
      x: 250,
      y: 140
    });
    expect(backend.applyOpCalls).toHaveLength(1);
    expect(backend.applyOpCalls[0].label).toBe("Move nodes");
    expect(backend.applyOpCalls[0].op).toEqual({
      op: "moveNodes",
      positions: { n1: { x: 250, y: 140 } },
      space: "relative"
    });

    await live.flush();
    expect(store.getState().liveRevision).toBe(1);
  });

  test("dragging a newly created node and a snapshot-loaded node preserves draggable props and commits moveNodes on pointer-up without position", async () => {
    const { store, session: live } = await mountLiveStore();

    // 1. Hydrate from live snapshot and drag the loaded node.
    store.getState().applyLiveSnapshot(makeWorkflow(), 0);
    const loadedNode = store.getState().findNode("n1");
    expect(loadedNode).toBeDefined();
    expect(loadedNode?.draggable).not.toBe(false);
    expect(loadedNode?.dragHandle).toBe(".node-drag-handle");

    store.getState().onNodesChange([
      {
        id: "n1",
        type: "position",
        dragging: true,
        position: { x: 140, y: 180 }
      }
    ]);
    // React Flow v12 omits `position` on the drag-end change.
    store.getState().onNodesChange([
      { id: "n1", type: "position", dragging: false }
    ]);
    await live.flush();
    expect(store.getState().findNode("n1")?.position).toEqual({
      x: 140,
      y: 180
    });
    expect(backend.applyOpCalls).toHaveLength(1);
    expect(backend.applyOpCalls[0].op).toEqual({
      op: "moveNodes",
      positions: { n1: { x: 140, y: 180 } },
      space: "relative"
    });

    // 2. Create and add a brand-new node via createNode + addNode, then drag it.
    const created = store
      .getState()
      .createNode(
        TEST_METADATA["nodetool.text.Text"],
        { x: 50, y: 60 },
        { text: "fresh" }
      );
    store.getState().addNode(created);
    await live.flush();

    const inserted = store.getState().findNode(created.id);
    expect(inserted).toBeDefined();
    expect(inserted?.draggable).not.toBe(false);
    expect(inserted?.dragHandle).toBe(".node-drag-handle");

    store.getState().onNodesChange([
      {
        id: created.id,
        type: "position",
        dragging: true,
        position: { x: 220, y: 260 }
      }
    ]);
    store.getState().onNodesChange([
      { id: created.id, type: "position", dragging: false }
    ]);
    await live.flush();
    expect(store.getState().findNode(created.id)?.position).toEqual({
      x: 220,
      y: 260
    });
    expect(backend.applyOpCalls[backend.applyOpCalls.length - 1].op).toEqual({
      op: "moveNodes",
      positions: { [created.id]: { x: 220, y: 260 } },
      space: "relative"
    });
  });

  test("typing bursts attach deterministic groupId prop:<nodeId>:<propName> and coalesce pending edits", async () => {
    const { store, session: live } = await mountLiveStore();
    const rpcGate = createDeferred<void>();
    backend.deferNextApplyOp = rpcGate;

    store.getState().updateNodeProperties("n1", { text: "a" });
    store.getState().updateNodeProperties("n1", { text: "ab" });
    store.getState().updateNodeProperties("n1", { text: "abc" });

    // 0 ms optimistic update visible immediately.
    expect(store.getState().findNode("n1")?.data.properties.text).toBe("abc");
    // First edit is in flight with deterministic groupId; edits 2 & 3 coalesced in pending.
    expect(backend.applyOpCalls).toHaveLength(1);
    expect(backend.applyOpCalls[0].groupId).toBe("prop:n1:text");
    expect(live.getStateSnapshot()?.pendingCount).toBe(1);

    rpcGate.resolve();
    await live.flush();
    expect(backend.applyBatchCalls).toHaveLength(1);
    expect(backend.applyBatchCalls[0].groupId).toBe("prop:n1:text");
    expect(store.getState().findNode("n1")?.data.properties.text).toBe("abc");
  });

  test("preserves connected node.data[prop] across connect, getWorkflow(), and disconnect", async () => {
    const { store, session: live } = await mountLiveStore();

    // Connect n1.output -> n2.text (n2.text already has inline value "preserved-inline-value").
    store.getState().onConnect({
      source: "n1",
      sourceHandle: "output",
      target: "n2",
      targetHandle: "text"
    });
    await live.flush();

    expect(store.getState().edges).toHaveLength(1);
    const exportedConnected = store.getState().getWorkflow();
    const exportedN2 = exportedConnected.graph?.nodes.find((n) => n.id === "n2");
    expect(exportedN2?.data).toMatchObject({ text: "preserved-inline-value" });

    // Disconnect the edge -> prior inline value is intact!
    const edgeId = store.getState().edges[0].id;
    store.getState().deleteEdge(edgeId);
    await live.flush();

    expect(store.getState().edges).toHaveLength(0);
    expect(store.getState().findNode("n2")?.data.properties.text).toBe(
      "preserved-inline-value"
    );
  });

  test("remote ResourceChangeBus delta patches nodes in place without resetting viewport and delivers ui_hint", async () => {
    const { store, session: live, uiHints } = await mountLiveStore();
    const savedViewport = { x: 420, y: -180, zoom: 1.75 };
    store.getState().setViewport(savedViewport);

    const remoteUpdate: ResourceChangeUpdate = {
      type: "resource_change",
      event: "updated",
      resource_type: "workflow",
      resource: { id: "wf-live-0001" },
      revision: 1,
      base_revision: 0,
      mutation_id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      writer_instance: "remote-native-editor",
      delta: {
        kind: "workflow",
        nodes: {
          removed: [],
          upserted: [
            {
              id: "n-remote",
              type: "nodetool.text.Text",
              data: { text: "from native" },
              dynamic_properties: {},
              ui_properties: {
                position: { x: 600, y: 100 },
                title: "Remote Node"
              }
            }
          ]
        }
      },
      history: {
        canUndo: true,
        canRedo: false,
        undoLabel: "Add node",
        redoLabel: "",
        undoDepth: 1,
        redoDepth: 0,
        topUndoSeq: 1,
        topUndoMutationId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      }
    };

    const handled = dispatchWorkflowLiveResourceChange(remoteUpdate);
    expect(handled).toBe(true);
    expect(store.getState().findNode("n-remote")).toBeDefined();
    expect(store.getState().findNode("n-remote")?.data.title).toBe(
      "Remote Node"
    );
    // Viewport strictly preserved!
    expect(store.getState().viewport).toEqual(savedViewport);
    expect(live.getConfirmedRevision()).toBe(1);

    // Ephemeral ui_hint delivered without advancing revision.
    const hintHandled = dispatchWorkflowLiveResourceChange({
      type: "resource_change",
      event: "ui_hint",
      resource_type: "workflow",
      resource: { id: "wf-live-0001" },
      revision: 1,
      base_revision: 1,
      writer_instance: "mcp-agent",
      ui_hint: {
        hintType: "focus_nodes",
        payload: { nodeIds: ["n-remote"] }
      }
    });
    expect(hintHandled).toBe(true);
    expect(uiHints).toEqual([
      { hintType: "focus_nodes", payload: { nodeIds: ["n-remote"] } }
    ]);
    expect(live.getConfirmedRevision()).toBe(1);
  });

  test("optimistic Cmd+Z and Cmd+Shift+Z undo/redo in 0 ms via NodeStore and temporal bridge", async () => {
    const { store, session: live } = await mountLiveStore();

    store.getState().updateNodeData("n1", { title: "Renamed" });
    await live.flush();
    expect(store.getState().findNode("n1")?.data.title).toBe("Renamed");

    // Defer the server undo RPC to prove 0 ms optimistic rollback.
    const undoGate = createDeferred<void>();
    backend.deferNextUndo = undoGate;

    // Trigger via temporal bridge (the path keyboard shortcuts & toolbar call).
    store.temporal.getState().undo();
    expect(store.getState().findNode("n1")?.data.title).toBe("Node One");
    expect(backend.undoCalls).toHaveLength(1);

    undoGate.resolve();
    await live.flush();
    expect(store.getState().liveHistory.canRedo).toBe(true);

    // Redo restores in 0 ms.
    store.getState().redo();
    expect(store.getState().findNode("n1")?.data.title).toBe("Renamed");
    await live.flush();
    expect(backend.redoCalls).toHaveLength(1);
    expect(store.getState().findNode("n1")?.data.title).toBe("Renamed");
  });

  test("React StrictMode idempotent dispose() cleans up handles and unregisters WS routing", async () => {
    const { store, session: live } = await mountLiveStore();

    // Simulate React StrictMode double-unmount / double-dispose.
    store.getState().cleanup();
    expect(() => store.getState().cleanup()).not.toThrow();
    expect(() => live.dispose()).not.toThrow();

    expect(live.isDisposed()).toBe(true);
    expect(store.getState().liveSession).toBeNull();
    // Temporal methods restored on detach.
    expect(store.temporal.getState().isTracking).toBe(true);

    // Disposed session is unregistered from ResourceChangeBus routing.
    expect(
      dispatchWorkflowLiveResourceChange({
        type: "resource_change",
        event: "updated",
        resource_type: "workflow",
        resource: { id: "wf-live-0001" },
        revision: 2,
        base_revision: 1
      })
    ).toBe(false);
  });

  test("mapTrpcLiveError produces typed DocumentConflictError / Validation / Unavailable errors", () => {
    const conflict = mapTrpcLiveError(
      Object.assign(new Error("Revision mismatch"), {
        data: {
          code: "CONFLICT",
          conflictCode: "revision_conflict",
          currentRevision: 7,
          currentUpdatedAt: "2026-01-01T00:00:07.000Z"
        }
      })
    );
    expect(isDocumentConflictError(conflict)).toBe(true);
    expect(conflict).toBeInstanceOf(DocumentConflictError);
    if (isDocumentConflictError(conflict)) {
      expect(conflict.conflictCode).toBe("revision_conflict");
      expect(conflict.currentRevision).toBe(7);
    }

    const validation = mapTrpcLiveError(
      Object.assign(new Error("Missing contract"), {
        data: { code: "BAD_REQUEST", failedIndex: 2 }
      })
    );
    expect(validation).toBeInstanceOf(DocumentValidationError);

    const unavailable = mapTrpcLiveError(
      Object.assign(new Error("Backend down"), {
        data: { code: "SERVICE_UNAVAILABLE" }
      })
    );
    expect(unavailable).toBeInstanceOf(DocumentUnavailableError);
  });

  test("buildNodeTypeContract cleanly serializes array/object defaults (secrets: [], script: {}) and workflow.wasm addNode accepts them", async () => {
    const core = await loadWorkflowWasmCore();
    const circularObj: Record<string, unknown> = { label: "ok" };
    circularObj.self = circularObj;

    const codeMeta: NodeMetadata = {
      title: "Code",
      description: "Run JS code",
      namespace: "nodetool.code",
      node_type: "nodetool.code.Code",
      layout: "default",
      properties: [
        {
          name: "secrets",
          type: {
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
          },
          default: [],
          title: "Secrets",
          description: "Secrets",
          required: false
        },
        {
          name: "script",
          type: {
            type: "dict",
            optional: false,
            values: null,
            type_args: [],
            type_name: null
          },
          default: {},
          title: "Script",
          description: "Script",
          required: false
        },
        {
          name: "nested",
          type: {
            type: "dict",
            optional: false,
            values: null,
            type_args: [],
            type_name: null
          },
          default: circularObj,
          title: "Nested",
          description: "Nested",
          required: false
        }
      ],
      outputs: [
        {
          name: "output",
          type: {
            type: "any",
            optional: false,
            values: null,
            type_args: [],
            type_name: null
          },
          stream: false
        }
      ],
      recommended_models: [],
      supports_dynamic_inputs: true,
      supports_dynamic_outputs: true,
      is_streaming_output: false,
      required_settings: []
    };

    const contract = buildNodeTypeContract(codeMeta);
    const serialized = JSON.stringify({ "nodetool.code.Code": contract });
    expect(serialized).not.toContain("[Circular]");
    expect(JSON.parse(serialized)["nodetool.code.Code"]).toMatchObject({
      type: "nodetool.code.Code",
      properties: [
        expect.objectContaining({ name: "secrets", default: [] }),
        expect.objectContaining({ name: "script", default: {} }),
        expect.objectContaining({ name: "nested", default: { label: "ok" } })
      ]
    });

    const handle = new WasmWorkflowOptimisticHandle(core, makeWorkflow());
    try {
      const res = handle.applyOptimisticMutation({
        kind: "op",
        op: {
          op: "addNode",
          node: {
            type: "nodetool.code.Code",
            ui_properties: { position: { x: 40, y: 80 } },
            data: {}
          }
        },
        idSeed: "code-defaults-seed",
        nodeTypeContracts: { "nodetool.code.Code": contract }
      });
      expect(res.ok).toBe(true);
      const doc = handle.getOptimisticDoc();
      const added = doc.graph?.nodes?.find(
        (n) => n.type === "nodetool.code.Code"
      );
      expect(added).toBeDefined();
      expect(added?.data).toMatchObject({
        secrets: [],
        script: {},
        nested: { label: "ok" }
      });
    } finally {
      handle.dispose();
    }
  });
});
