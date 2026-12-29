import { beforeEach, describe, it, expect, jest } from "@jest/globals";

import { CloudDraftMirror, type MirrorStatus } from "../../lib/cloud/CloudDraftMirror";
import { CloudSendPacer } from "../../lib/cloud/CloudSendPacer";
import type { LocalDraftStore } from "../../lib/cloud/localDraftStore";
import { clearAllConflicts, useConflictStore } from "../../stores/ConflictStore";
import { createNodeStore } from "../../stores/NodeStore";
import type { WorkflowLiveSession } from "../../stores/workflowLiveSession";
import type { WorkflowManagerStore } from "../../stores/WorkflowManagerStore";
import type { StoredDraft } from "../../lib/cloud/CloudDocumentSaver";
import type { Workflow } from "../../stores/ApiTypes";
import {
  flushCloudWindowWorkflow,
  openWorkflowDraftEntry,
  resumeWorkflowDraft,
  sendWhenDue,
  workflowSnapshot,
  type CloudWorkflowEntry
} from "../useCloudWindowWorkflowDrafts";

const mockAutosave = jest.fn(async (..._args: unknown[]): Promise<void> => undefined);
jest.mock("../useWorkflowAutosave", () => ({
  autosaveIfDirty: (...args: unknown[]) => mockAutosave(...args)
}));

const workflow = {
  id: "w1",
  name: "Flow",
  access: "private",
  description: "",
  thumbnail: "",
  tags: [],
  created_at: "2026-11-19T09:00:00Z",
  updated_at: "2026-11-19T10:00:00Z",
  graph: { nodes: [], edges: [] }
} as unknown as Workflow;

const stored = (draft: string): StoredDraft => ({
  key: { serverKey: "k", accountId: "a", kind: "workflow", documentId: "w1" },
  draftId: "d1",
  base: { updatedAt: "2026-11-19T10:00:00Z", contentHash: "" },
  draft,
  state: "waiting",
  refusal: ""
});

describe("cloud window workflow drafts", () => {
  beforeEach(() => {
    clearAllConflicts();
  });

  it("takes a stored draft up again as unsaved edits", () => {
    const store = createNodeStore(workflow);
    const graph = {
      nodes: [{ id: "n1", type: "nodetool.constant.String", data: { value: "hi" }, ui_properties: { position: { x: 0, y: 0 } } }],
      edges: []
    };
    expect(resumeWorkflowDraft(store, stored(JSON.stringify({ graph, name: "Flow" })))).toBe(true);

    expect(store.getState().nodes.map((node) => node.id)).toEqual(["n1"]);
    const snapshot = workflowSnapshot(store);
    expect(snapshot.dirty).toBe(true);
    expect(snapshot.revision).toBe("2026-11-19T10:00:00Z");
    expect(JSON.parse(snapshot.document()).graph.nodes.map((node: { id: string }) => node.id)).toEqual(["n1"]);
  });

  it("refuses a draft that is not a workflow graph", () => {
    const store = createNodeStore(workflow);
    expect(resumeWorkflowDraft(store, stored("{"))).toBe(false);
    expect(resumeWorkflowDraft(store, stored(JSON.stringify({ tracks: [] })))).toBe(false);
    expect(store.getState().workflowIsDirty).toBe(false);
  });

  it("ASTRA-WEB-ST-1: does not overwrite newer workflow edits made while draft lookup is pending", async () => {
    const baseWorkflow = {
      ...workflow,
      graph: {
        nodes: [
          {
            id: "n1",
            type: "nodetool.constant.String",
            data: { value: "original" },
            ui_properties: { position: { x: 0, y: 0 } }
          }
        ],
        edges: []
      }
    } as unknown as Workflow;
    const nodeStore = createNodeStore(baseWorkflow);
    const manager = {
      getState: () => ({ nodeStores: { w1: nodeStore } })
    } as unknown as WorkflowManagerStore;

    let resolveLoad: (value: { draft: StoredDraft | null } | null) => void =
      () => undefined;
    const draftStore = {
      load: jest.fn(
        () =>
          new Promise<{ draft: StoredDraft | null } | null>((resolve) => {
            resolveLoad = resolve;
          })
      ),
      put: jest.fn(async () => "d2"),
      accept: jest.fn(async () => "deleted")
    } as unknown as LocalDraftStore;

    const entries = new Map<string, CloudWorkflowEntry>();
    const key = { serverKey: "k", accountId: "a", kind: "workflow", documentId: "w1" } as const;
    const opening = openWorkflowDraftEntry("w1", nodeStore, manager, draftStore, key, entries);

    // User edits the node while the local draft lookup is still in flight.
    nodeStore.getState().updateNodeProperties("n1", { value: "newer-edit" });

    const olderDraft = stored(
      JSON.stringify({
        name: "Flow",
        graph: {
          nodes: [
            {
              id: "n1",
              type: "nodetool.constant.String",
              data: { value: "stale-draft" },
              ui_properties: { position: { x: 0, y: 0 } }
            }
          ],
          edges: []
        }
      })
    );
    resolveLoad({ draft: olderDraft });
    await opening;

    // Newer edit must remain intact, and the recovered draft is offered via ConflictStore.
    expect(nodeStore.getState().findNode("n1")?.data.properties.value).toBe("newer-edit");
    const conflictEntry = useConflictStore.getState().byKey["workflow:w1"];
    expect(conflictEntry?.conflicts).toHaveLength(1);
    expect(conflictEntry?.conflicts[0]?.unit.id).toBe("cloud-draft:d1");
    expect(entries.get("w1")?.mirror).toBeNull();

    // Discarding keeps the newer edit and enables normal mirroring.
    useConflictStore.getState().discard("workflow:w1", "cloud-draft:d1");
    expect(nodeStore.getState().findNode("n1")?.data.properties.value).toBe("newer-edit");
    expect(entries.get("w1")?.mirror).toBeInstanceOf(CloudDraftMirror);
  });

  it("ASTRA-WEB-ST-1: restores a waiting draft automatically when nothing changed during lookup", async () => {
    const nodeStore = createNodeStore(workflow);
    const manager = {
      getState: () => ({ nodeStores: { w1: nodeStore } })
    } as unknown as WorkflowManagerStore;
    const waitingDraft = stored(
      JSON.stringify({
        name: "Flow",
        graph: {
          nodes: [
            {
              id: "n-recovered",
              type: "nodetool.constant.String",
              data: { value: "restored" },
              ui_properties: { position: { x: 0, y: 0 } }
            }
          ],
          edges: []
        }
      })
    );
    const draftStore = {
      load: jest.fn(async () => ({ draft: waitingDraft })),
      put: jest.fn(async () => "d1"),
      accept: jest.fn(async () => "deleted")
    } as unknown as LocalDraftStore;

    const entries = new Map<string, CloudWorkflowEntry>();
    await openWorkflowDraftEntry(
      "w1",
      nodeStore,
      manager,
      draftStore,
      { serverKey: "k", accountId: "a", kind: "workflow", documentId: "w1" },
      entries
    );

    expect(nodeStore.getState().nodes.map((n) => n.id)).toEqual(["n-recovered"]);
    expect(useConflictStore.getState().byKey["workflow:w1"]).toBeUndefined();
    expect(entries.get("w1")?.mirror).toBeInstanceOf(CloudDraftMirror);
  });

  it("ASTRA-R2-WEB-1: restores workflow drafts through an attached live session so snapshot and manual save persist the recovered graph", async () => {
    const serverWorkflow = {
      ...workflow,
      graph: {
        nodes: [
          {
            id: "server-a",
            type: "nodetool.constant.String",
            data: { value: "server-A" },
            ui_properties: { position: { x: 0, y: 0 } }
          }
        ],
        edges: []
      }
    } as unknown as Workflow;
    const store = createNodeStore(serverWorkflow);
    let optimisticDoc: Workflow = serverWorkflow;
    let pending = false;
    const submittedOps: unknown[] = [];

    const fakeSession = {
      isDisposed: () => false,
      isReady: () => true,
      dispose: jest.fn(),
      undo: jest.fn(),
      redo: jest.fn(),
      applyOp: jest.fn((op: { op: string; graph?: Workflow["graph"] }) => {
        submittedOps.push(op);
        if (op.op === "replaceGraph" && op.graph) {
          optimisticDoc = { ...optimisticDoc, graph: op.graph };
          pending = true;
          store.getState().setLiveRuntimeState({
            hasPendingMutations: true,
            failedCount: 0,
            recoveryError: null
          });
        }
        return { ok: true, settled: Promise.resolve() };
      }),
      applyBatch: jest.fn(),
      hasPendingMutations: () => pending,
      hasUnsavedChanges: () => pending,
      getHistorySummary: () => ({
        canUndo: false,
        canRedo: false,
        undoDepth: 0,
        redoDepth: 0
      }),
      getConfirmedRevision: () => 2,
      getFailedMutations: () => [],
      getRecoveryError: () => null,
      getOptimisticDoc: () => optimisticDoc,
      getStateSnapshot: () => ({ pendingCount: pending ? 1 : 0 }),
      checkpoint: jest.fn(async () => {
        // Checkpoint flushes the pending replaceGraph before acknowledging.
        pending = false;
        store.getState().setLiveRuntimeState({
          hasPendingMutations: false,
          failedCount: 0,
          recoveryError: null
        });
        return { revision: 3, updatedAt: "2026-11-19T10:05:00Z" };
      }),
      flush: jest.fn(async () => undefined)
    } as unknown as WorkflowLiveSession;

    store.getState().attachLiveSession(fakeSession);
    store.getState().setLiveRevision(2);

    const recoveredGraph = {
      nodes: [
        {
          id: "draft-b",
          type: "nodetool.constant.String",
          data: { value: "recovered-B" },
          ui_properties: { position: { x: 10, y: 10 } }
        }
      ],
      edges: []
    };
    const draft = stored(JSON.stringify({ graph: recoveredGraph, name: "Flow" }));

    expect(resumeWorkflowDraft(store, draft)).toBe(true);
    expect(submittedOps).toEqual([
      expect.objectContaining({
        op: "replaceGraph",
        graph: expect.objectContaining({ nodes: recoveredGraph.nodes })
      })
    ]);

    // Cloud snapshot reflects the recovered graph and remains dirty until acknowledged.
    const snapBeforeAck = workflowSnapshot(store);
    expect(snapBeforeAck.dirty).toBe(true);
    expect(JSON.parse(snapBeforeAck.document()).graph.nodes[0].id).toBe("draft-b");

    // CloudDraftMirror must NOT accept/delete the draft while replaceGraph is still pending.
    const acceptMock = jest.fn(async () => "deleted" as const);
    const mirror = new CloudDraftMirror(
      {
        put: jest.fn(async () => "d1"),
        accept: acceptMock,
        markUnsent: jest.fn(async () => true)
      },
      { serverKey: "k", accountId: "a", kind: "workflow", documentId: "w1" },
      { draftId: "d1", base: draft.base }
    );
    await mirror.update(snapBeforeAck, 0);
    expect(acceptMock).not.toHaveBeenCalled();

    // After live checkpoint acknowledges replaceGraph and advances revision, draft is accepted.
    const outcome = await fakeSession.checkpoint({ name: "Flow", saveType: "manual" });
    store.getState().setWorkflowUpdatedAt(outcome.updatedAt);
    store.getState().setLiveRevision(outcome.revision);
    const snapAfterAck = workflowSnapshot(store);
    expect(snapAfterAck.dirty).toBe(false);
    expect(JSON.parse(snapAfterAck.document()).graph.nodes[0].id).toBe("draft-b");
    await mirror.update(snapAfterAck, 1_000);
    expect(acceptMock).toHaveBeenCalledTimes(1);
  });

  it("ASTRA-R2-WEB-2: refuses automatic draft restoration when the server revision changed before lookup started", async () => {
    const newerServerWorkflow = {
      ...workflow,
      updated_at: "2026-11-19T12:00:00Z",
      graph: {
        nodes: [
          {
            id: "server-b",
            type: "nodetool.constant.String",
            data: { value: "server-rev-B" },
            ui_properties: { position: { x: 0, y: 0 } }
          }
        ],
        edges: []
      }
    } as unknown as Workflow;
    const nodeStore = createNodeStore(newerServerWorkflow);
    const manager = {
      getState: () => ({ nodeStores: { w1: nodeStore } })
    } as unknown as WorkflowManagerStore;

    const olderBaseDraft: StoredDraft = {
      ...stored(
        JSON.stringify({
          name: "Flow",
          graph: {
            nodes: [
              {
                id: "stale-a",
                type: "nodetool.constant.String",
                data: { value: "stale-draft-from-rev-A" },
                ui_properties: { position: { x: 0, y: 0 } }
              }
            ],
            edges: []
          }
        })
      ),
      base: { updatedAt: "2026-11-19T10:00:00Z", contentHash: "" }
    };
    const draftStore = {
      load: jest.fn(async () => ({ draft: olderBaseDraft })),
      put: jest.fn(async () => "d1"),
      accept: jest.fn(async () => "deleted")
    } as unknown as LocalDraftStore;

    const entries = new Map<string, CloudWorkflowEntry>();
    await openWorkflowDraftEntry(
      "w1",
      nodeStore,
      manager,
      draftStore,
      { serverKey: "k", accountId: "a", kind: "workflow", documentId: "w1" },
      entries
    );

    // Newer server work must NOT be silently overwritten.
    expect(nodeStore.getState().nodes.map((n) => n.id)).toEqual(["server-b"]);
    expect(nodeStore.getState().workflowIsDirty).toBe(false);
    expect(entries.get("w1")?.mirror).toBeNull();
    const conflictEntry = useConflictStore.getState().byKey["workflow:w1"];
    expect(conflictEntry?.conflicts).toHaveLength(1);
    expect(conflictEntry?.conflicts[0]?.unit.id).toBe("cloud-draft:d1");

    // Explicit accept restores the draft only when chosen by the user.
    useConflictStore.getState().accept("workflow:w1", "cloud-draft:d1");
    expect(nodeStore.getState().nodes.map((n) => n.id)).toEqual(["stale-a"]);
    expect(nodeStore.getState().workflowIsDirty).toBe(true);
  });
});

describe("sending a cloud workflow's waiting changes", () => {
  const mirrorWith = (status: MirrorStatus): CloudDraftMirror =>
    ({ status: () => status }) as unknown as CloudDraftMirror;
  const manager = {} as WorkflowManagerStore;

  beforeEach(() => {
    mockAutosave.mockClear();
  });

  it("saves through the editor's autosave once the edits are stored and the computer is online", async () => {
    const store = createNodeStore(workflow);
    const pacer = new CloudSendPacer();
    expect(sendWhenDue(store, manager, mirrorWith("storing"), pacer, 0, true)).toBeNull();
    expect(sendWhenDue(store, manager, mirrorWith("stored"), pacer, 0, false)).toBeNull();
    expect(mockAutosave).not.toHaveBeenCalled();

    await sendWhenDue(store, manager, mirrorWith("stored"), pacer, 0, true);
    expect(mockAutosave).toHaveBeenCalledTimes(1);
    expect(mockAutosave.mock.calls[0][0]).toBe(store);
  });

  it("does not start a second save while one runs", () => {
    const store = createNodeStore(workflow);
    const pacer = new CloudSendPacer();
    mockAutosave.mockImplementationOnce(() => new Promise(() => undefined));
    expect(sendWhenDue(store, manager, mirrorWith("stored"), pacer, 0, true)).not.toBeNull();
    expect(sendWhenDue(store, manager, mirrorWith("stored"), pacer, 10_000, true)).toBeNull();
    expect(mockAutosave).toHaveBeenCalledTimes(1);
  });

  it("ASTRA-WEB-ST-2: tracks pending/failed live mutations without routing them to whole-graph autosave", async () => {
    const store = createNodeStore(workflow);
    let optimisticDoc: Workflow = {
      ...workflow,
      graph: {
        nodes: [
          {
            id: "live-n1",
            type: "nodetool.constant.String",
            data: { value: "live-v1" },
            ui_properties: { position: { x: 0, y: 0 } }
          }
        ],
        edges: []
      }
    };
    let pending = true;
    const flushMock = jest.fn<() => Promise<void>>(async () => {
      throw new Error("socket dropped");
    });
    const fakeSession = {
      isDisposed: () => false,
      dispose: jest.fn(),
      undo: jest.fn(),
      redo: jest.fn(),
      hasPendingMutations: () => pending,
      hasUnsavedChanges: () => pending,
      getHistorySummary: () => ({
        canUndo: false,
        canRedo: false,
        undoDepth: 0,
        redoDepth: 0
      }),
      getConfirmedRevision: () => 1,
      getFailedMutations: () => [],
      getRecoveryError: () => null,
      getOptimisticDoc: () => optimisticDoc,
      getStateSnapshot: () => ({ pendingCount: pending ? 1 : 0 }),
      flush: flushMock
    } as unknown as WorkflowLiveSession;

    store.getState().attachLiveSession(fakeSession);
    store.getState().setLiveRuntimeState({
      hasPendingMutations: true,
      failedCount: 0,
      recoveryError: null
    });

    const snap1 = workflowSnapshot(store);
    expect(snap1.dirty).toBe(true);
    expect(JSON.parse(snap1.document()).graph.nodes[0].id).toBe("live-n1");

    // Advancing optimistic doc advances the snapshot generation even when editGeneration stays 0.
    optimisticDoc = {
      ...optimisticDoc,
      graph: {
        nodes: [
          {
            id: "live-n1",
            type: "nodetool.constant.String",
            data: { value: "live-v2" },
            ui_properties: { position: { x: 0, y: 0 } }
          }
        ],
        edges: []
      }
    };
    const snap2 = workflowSnapshot(store);
    expect(snap2.generation).toBeGreaterThan(snap1.generation);

    // Live pending recovery stays separate from whole-graph autosave.
    const pacer = new CloudSendPacer();
    expect(sendWhenDue(store, manager, mirrorWith("stored"), pacer, 0, true)).toBeNull();
    expect(mockAutosave).not.toHaveBeenCalled();

    // Closing awaits liveSession.flush() and persists a local recovery draft when flush fails.
    const put = jest.fn(async () => "draft-recovery-1");
    const mirror = new CloudDraftMirror(
      {
        put,
        accept: jest.fn(async () => "deleted" as const),
        markUnsent: jest.fn(async () => true)
      },
      { serverKey: "k", accountId: "a", kind: "workflow", documentId: "w1" }
    );
    const closedWithMirror = await flushCloudWindowWorkflow(store, mirror);
    expect(flushMock).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledTimes(1);
    expect(closedWithMirror).toBe(true);

    // Without a draft mirror, failed live flush blocks silent close.
    const closedWithoutMirror = await flushCloudWindowWorkflow(store, null);
    expect(closedWithoutMirror).toBe(false);

    // When live flush succeeds and clears pending state, close succeeds cleanly without writing a draft.
    put.mockClear();
    flushMock.mockImplementationOnce(async () => {
      pending = false;
      store.getState().setLiveRuntimeState({
        hasPendingMutations: false,
        failedCount: 0,
        recoveryError: null
      });
    });
    const closedAfterAck = await flushCloudWindowWorkflow(store, mirror);
    expect(closedAfterAck).toBe(true);
    expect(put).not.toHaveBeenCalled();
  });
});
