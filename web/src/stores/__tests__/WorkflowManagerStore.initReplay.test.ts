/**
 * @jest-environment jsdom
 */
import { QueryClient } from "@tanstack/react-query";
import type { Workflow } from "../ApiTypes";
import { clearAllConflicts, useConflictStore } from "../ConflictStore";
import useMetadataStore from "../MetadataStore";
import { useNotificationStore } from "../NotificationStore";
import * as workflowLiveSessionModule from "../workflowLiveSession";
import {
  createWorkflowManagerStore,
  replayBufferedWorkflowActions,
  type BufferedWorkflowInitAction
} from "../WorkflowManagerStore";
import { createNodeStore } from "../NodeStore";
import { trpcClient } from "../../trpc/client";

jest.mock("../../components/node_types/PlaceholderNode", () => () => null);

jest.mock("../../trpc/client", () => ({
  trpcClient: {
    workflows: {
      create: { mutate: jest.fn() },
      update: { mutate: jest.fn() },
      get: { query: jest.fn() },
      versions: { create: { mutate: jest.fn() } }
    },
    documents: {
      live: {
        getSnapshot: { query: jest.fn() },
        getDeltasSince: { query: jest.fn() },
        applyOp: { mutate: jest.fn() },
        applyBatch: { mutate: jest.fn() },
        undo: { mutate: jest.fn() },
        redo: { mutate: jest.fn() },
        checkpoint: { mutate: jest.fn() },
        emitUiHint: { mutate: jest.fn() }
      }
    }
  }
}));

const updateMutate = trpcClient.workflows.update.mutate as jest.Mock;
const versionMutate = trpcClient.workflows.versions.create.mutate as jest.Mock;

const makeWorkflow = (id = "wf-replay"): Workflow => ({
  id,
  name: "Original Name",
  description: "",
  access: "private",
  thumbnail: "",
  tags: [],
  settings: {},
  created_at: "2026-08-01T00:00:00.000Z",
  updated_at: "2026-08-02T00:00:00.000Z",
  graph: {
    nodes: [
      {
        id: "n1",
        type: "nodetool.constant.String",
        data: { value: "initial" },
        dynamic_properties: {},
        sync_mode: "automatic",
        ui_properties: { position: { x: 10, y: 20 } }
      },
      {
        id: "n2",
        type: "nodetool.constant.String",
        data: { value: "second" },
        dynamic_properties: {},
        sync_mode: "automatic",
        ui_properties: { position: { x: 200, y: 20 } }
      }
    ],
    edges: []
  }
});

describe("ASTRA-WEB-ST-5: buffered workflow live init replay on WASM failure", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clearAllConflicts();
    useNotificationStore.setState({ notifications: [] });
    versionMutate.mockResolvedValue({});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("replays buffered operations into the fallback NodeStore when live initialization fails so fallback save persists them", async () => {
    let capturedOptions:
      | workflowLiveSessionModule.WorkflowLiveSessionOptions
      | undefined;
    const buffered: BufferedWorkflowInitAction[] = [];
    let disposed = false;

    const fakeSession = {
      isDisposed: () => disposed,
      isReady: () => false,
      dispose: () => {
        disposed = true;
      },
      applyOp: (op: unknown, options?: { label?: string }) => {
        buffered.push({
          kind: "op",
          op: op as never,
          options
        });
        return null;
      },
      applyBatch: (ops: readonly unknown[], options?: { label?: string }) => {
        buffered.push({
          kind: "batch",
          ops: ops as never,
          options
        });
        return null;
      },
      undo: jest.fn(),
      redo: jest.fn(),
      hasPendingMutations: () => buffered.length > 0,
      hasUnsavedChanges: () => buffered.length > 0,
      getFailedMutations: () => [],
      getRecoveryError: () => null,
      getOptimisticDoc: () => null,
      getHistorySummary: () => ({
        canUndo: false,
        canRedo: false,
        undoDepth: 0,
        redoDepth: 0
      }),
      getConfirmedRevision: () => 0,
      clearFailedMutations: jest.fn(),
      reconcile: jest.fn(async () => undefined),
      flush: jest.fn(async () => undefined),
      checkpoint: jest.fn()
    } as unknown as workflowLiveSessionModule.WorkflowLiveSession;

    jest
      .spyOn(workflowLiveSessionModule, "createWorkflowLiveSession")
      .mockImplementation((options) => {
        capturedOptions = options;
        return fakeSession;
      });

    const queryClient = new QueryClient();
    const manager = createWorkflowManagerStore(queryClient);
    const wf = makeWorkflow("wf-init-fail");
    manager.getState().addWorkflow(wf);

    const nodeStore = manager.getState().getNodeStore("wf-init-fail")!;
    expect(nodeStore.getState().liveSession).toBe(fakeSession);

    // Edit dispatched while live session is still initializing -> buffered.
    nodeStore.getState().updateNodeProperties("n1", { value: "updated-during-init" });
    expect(buffered).toHaveLength(1);
    expect(nodeStore.getState().findNode("n1")?.data.properties.value).toBe(
      "initial"
    );

    // Live WASM initialization fails and invokes onInitError with the buffered actions.
    disposed = true;
    capturedOptions?.onInitError?.(
      new Error("WASM load failed"),
      buffered as never
    );

    expect(nodeStore.getState().liveSession).toBeNull();
    expect(nodeStore.getState().workflowIsDirty).toBe(true);
    expect(nodeStore.getState().findNode("n1")?.data.properties.value).toBe(
      "updated-during-init"
    );

    // Fallback save persists the replayed graph, not the original unchanged graph.
    const toSave = manager.getState().getWorkflow("wf-init-fail")!;
    updateMutate.mockResolvedValueOnce({
      ...toSave,
      updated_at: "2026-08-03T00:00:00.000Z"
    });
    await manager.getState().saveWorkflow(toSave);

    expect(updateMutate).toHaveBeenCalledTimes(1);
    const sentNodes = updateMutate.mock.calls[0][0].graph.nodes as Array<{
      id: string;
      data: Record<string, unknown>;
    }>;
    expect(sentNodes.find((n) => n.id === "n1")?.data.value).toBe(
      "updated-during-init"
    );
  });

  it("preserves batch atomicity and retains unreplayable edits as explicit failures", () => {
    const store = createNodeStore(makeWorkflow("wf-atomic"));

    const result = replayBufferedWorkflowActions(store, [
      {
        kind: "batch",
        options: { label: "Valid batch" },
        ops: [
          { op: "setProperty", id: "n1", name: "value", value: "step-1" },
          { op: "renameNode", id: "n1", title: "Renamed N1" }
        ]
      },
      {
        kind: "batch",
        options: { label: "Broken batch" },
        ops: [
          { op: "setProperty", id: "n2", name: "value", value: "should-rollback" },
          { op: "setProperty", id: "missing-node", name: "value", value: "boom" }
        ]
      }
    ]);

    expect(result.appliedCount).toBe(1);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]).toMatchObject({
      label: "Broken batch",
      reason: expect.stringContaining("missing-node")
    });
    // First batch applied cleanly; second batch rolled back atomically.
    expect(store.getState().findNode("n1")?.data.properties.value).toBe("step-1");
    expect(store.getState().findNode("n1")?.data.title).toBe("Renamed N1");
    expect(store.getState().findNode("n2")?.data.properties.value).toBe("second");
  });

  it("reports unreplayable buffered edits through ConflictStore and NotificationStore on init failure", () => {
    let capturedOptions:
      | workflowLiveSessionModule.WorkflowLiveSessionOptions
      | undefined;
    let disposed = false;
    const fakeSession = {
      isDisposed: () => disposed,
      dispose: () => {
        disposed = true;
      },
      undo: jest.fn(),
      redo: jest.fn(),
      hasPendingMutations: () => false,
      hasUnsavedChanges: () => false,
      getHistorySummary: () => ({
        canUndo: false,
        canRedo: false,
        undoDepth: 0,
        redoDepth: 0
      }),
      getConfirmedRevision: () => 0,
      getFailedMutations: () => [],
      getRecoveryError: () => null
    } as unknown as workflowLiveSessionModule.WorkflowLiveSession;

    jest
      .spyOn(workflowLiveSessionModule, "createWorkflowLiveSession")
      .mockImplementation((options) => {
        capturedOptions = options;
        return fakeSession;
      });

    const manager = createWorkflowManagerStore(new QueryClient());
    manager.getState().addWorkflow(makeWorkflow("wf-report-fail"));

    disposed = true;
    capturedOptions?.onInitError?.(new Error("WASM init error"), [
      {
        kind: "op",
        op: { op: "setProperty", id: "ghost", name: "value", value: "x" },
        options: { label: "Edit ghost node" }
      }
    ] as never);

    const conflicts =
      useConflictStore.getState().byKey["workflow:wf-report-fail"]?.conflicts ??
      [];
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.unit.label).toBe("Edit ghost node");
    const notifications = useNotificationStore.getState().notifications;
    expect(
      notifications.some((n) => String(n.content).includes("Edit ghost node"))
    ).toBe(true);
  });

  it("ASTRA-WEB-ST-10: invalidates exact workflow detail cache on live save checkpoint and confirmed revision change", async () => {
    let capturedOptions:
      | workflowLiveSessionModule.WorkflowLiveSessionOptions
      | undefined;
    const fakeSession = {
      isDisposed: () => false,
      dispose: jest.fn(),
      undo: jest.fn(),
      redo: jest.fn(),
      hasPendingMutations: () => false,
      hasUnsavedChanges: () => false,
      getHistorySummary: () => ({
        canUndo: false,
        canRedo: false,
        undoDepth: 0,
        redoDepth: 0
      }),
      getConfirmedRevision: () => 1,
      getOptimisticDoc: () => makeWorkflow("wf-cache"),
      getFailedMutations: () => [],
      getRecoveryError: () => null,
      checkpoint: jest.fn(async () => ({
        revision: 5,
        updatedAt: "2026-08-05T00:00:00.000Z"
      }))
    } as unknown as workflowLiveSessionModule.WorkflowLiveSession;

    jest
      .spyOn(workflowLiveSessionModule, "createWorkflowLiveSession")
      .mockImplementation((options) => {
        capturedOptions = options;
        return fakeSession;
      });

    const queryClient = new QueryClient();
    const invalidateSpy = jest.spyOn(queryClient, "invalidateQueries");
    const manager = createWorkflowManagerStore(queryClient);
    const wf = makeWorkflow("wf-cache");
    manager.getState().addWorkflow(wf);

    // Initial revision set does not spam refetch; advancing confirmed revision does.
    capturedOptions?.onRevisionChange?.(1);
    expect(invalidateSpy).not.toHaveBeenCalled();

    capturedOptions?.onRevisionChange?.(2);
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["workflow", "wf-cache"],
      exact: true
    });

    invalidateSpy.mockClear();
    await manager.getState().saveWorkflow(wf);
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["workflow", "wf-cache"],
      exact: true
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["workflow", "wf-cache", "versions"]
    });
  });

  it("ASTRA-R2-WEB-8: replaces superseded incoming edges on single-input handles while preserving multiple edges on collect handles during fallback replay", () => {
    useMetadataStore.getState().setMetadata({
      "test.source": {
        node_type: "test.source",
        title: "Source",
        description: "",
        namespace: "test",
        properties: [],
        outputs: [{ name: "out", type: { type: "str" } }]
      } as never,
      "test.sink": {
        node_type: "test.sink",
        title: "Sink",
        description: "",
        namespace: "test",
        properties: [
          { name: "single_in", type: { type: "str" }, default: "" },
          { name: "collect_in", type: { type: "list", type_args: [{ type: "str" }] }, default: [] }
        ],
        outputs: []
      } as never
    });

    const wf: Workflow = {
      ...makeWorkflow("wf-cardinality"),
      graph: {
        nodes: [
          {
            id: "srcA",
            type: "test.source",
            data: {},
            dynamic_properties: {},
            sync_mode: "automatic",
            ui_properties: { position: { x: 0, y: 0 } }
          },
          {
            id: "srcB",
            type: "test.source",
            data: {},
            dynamic_properties: {},
            sync_mode: "automatic",
            ui_properties: { position: { x: 0, y: 100 } }
          },
          {
            id: "sink",
            type: "test.sink",
            data: {},
            dynamic_properties: {},
            sync_mode: "automatic",
            ui_properties: { position: { x: 200, y: 0 } }
          }
        ],
        edges: [
          {
            id: "edge-single-old",
            source: "srcA",
            sourceHandle: "out",
            target: "sink",
            targetHandle: "single_in"
          },
          {
            id: "edge-collect-1",
            source: "srcA",
            sourceHandle: "out",
            target: "sink",
            targetHandle: "collect_in"
          }
        ]
      }
    };
    const store = createNodeStore(wf);

    const result = replayBufferedWorkflowActions(store, [
      {
        kind: "op",
        options: { label: "Connect single input" },
        op: {
          op: "addEdge",
          edge: {
            id: "edge-single-new",
            source: "srcB",
            sourceHandle: "out",
            target: "sink",
            targetHandle: "single_in"
          }
        }
      },
      {
        kind: "op",
        options: { label: "Connect collect input" },
        op: {
          op: "addEdge",
          edge: {
            id: "edge-collect-2",
            source: "srcB",
            sourceHandle: "out",
            target: "sink",
            targetHandle: "collect_in"
          }
        }
      }
    ]);

    expect(result.appliedCount).toBe(2);
    expect(result.failed).toHaveLength(0);

    const singleEdges = store
      .getState()
      .edges.filter((e) => e.target === "sink" && e.targetHandle === "single_in");
    expect(singleEdges.map((e) => e.id)).toEqual(["edge-single-new"]);

    const collectEdges = store
      .getState()
      .edges.filter((e) => e.target === "sink" && e.targetHandle === "collect_in");
    expect(collectEdges.map((e) => e.id)).toEqual([
      "edge-collect-1",
      "edge-collect-2"
    ]);
  });

  it("ASTRA-R2-WEB-9: replays setDynamicInputType + addEdge batches emitted by NodeStore.connectEdge", () => {
    useMetadataStore.getState().setMetadata({
      "test.text_source": {
        node_type: "test.text_source",
        title: "Text Source",
        description: "",
        namespace: "test",
        properties: [],
        outputs: [{ name: "output", type: { type: "str" } }]
      } as never,
      "test.dynamic_target": {
        node_type: "test.dynamic_target",
        title: "Dynamic Target",
        description: "",
        namespace: "test",
        properties: [],
        outputs: [],
        supports_dynamic_inputs: true
      } as never
    });

    const wf: Workflow = {
      ...makeWorkflow("wf-dynamic-connect"),
      graph: {
        nodes: [
          {
            id: "src",
            type: "test.text_source",
            data: {},
            dynamic_properties: {},
            sync_mode: "automatic",
            ui_properties: { position: { x: 0, y: 0 } }
          },
          {
            id: "dst",
            type: "test.dynamic_target",
            data: {},
            dynamic_properties: { dyn_arg: "" },
            dynamic_inputs: { dyn_arg: { type: { type: "any" } } } as never,
            sync_mode: "automatic",
            ui_properties: { position: { x: 250, y: 0 } }
          }
        ],
        edges: []
      }
    };

    const buffered: BufferedWorkflowInitAction[] = [];
    const fakeSession = {
      isDisposed: () => false,
      isReady: () => false,
      dispose: jest.fn(),
      applyOp: (op: unknown, options?: { label?: string }) => {
        buffered.push({ kind: "op", op: op as never, options });
        return null;
      },
      applyBatch: (ops: readonly unknown[], options?: { label?: string }) => {
        buffered.push({ kind: "batch", ops: ops as never, options });
        return null;
      },
      undo: jest.fn(),
      redo: jest.fn(),
      hasPendingMutations: () => buffered.length > 0,
      hasUnsavedChanges: () => buffered.length > 0,
      getHistorySummary: () => ({
        canUndo: false,
        canRedo: false,
        undoDepth: 0,
        redoDepth: 0
      }),
      getConfirmedRevision: () => 0,
      getFailedMutations: () => [],
      getRecoveryError: () => null
    } as unknown as workflowLiveSessionModule.WorkflowLiveSession;

    const store = createNodeStore(wf);
    store.getState().attachLiveSession(fakeSession);

    // Emit the actual operation batch produced by NodeStore.onConnect (connectEdge).
    store.getState().onConnect({
      source: "src",
      sourceHandle: "output",
      target: "dst",
      targetHandle: "dyn_arg"
    });
    expect(buffered).toHaveLength(1);
    expect(buffered[0]?.kind).toBe("batch");
    expect(
      buffered[0]?.kind === "batch" ? buffered[0].ops.map((o) => o.op) : []
    ).toEqual(["setDynamicInputType", "addEdge"]);

    // Live init fails -> detach and replay into fallback store.
    store.getState().detachLiveSession();
    const replay = replayBufferedWorkflowActions(store, buffered);

    expect(replay.appliedCount).toBe(1);
    expect(replay.failed).toHaveLength(0);
    expect(
      store.getState().findNode("dst")?.data.dynamic_inputs?.["dyn_arg"]
    ).toMatchObject({ type: { type: "str" } });
    expect(store.getState().edges).toHaveLength(1);
    expect(store.getState().edges[0]).toMatchObject({
      source: "src",
      sourceHandle: "output",
      target: "dst",
      targetHandle: "dyn_arg"
    });
  });
});
