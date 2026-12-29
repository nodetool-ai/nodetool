import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DOCUMENT_CONFLICT_CODES,
  EMPTY_DOCUMENT_HISTORY_SUMMARY,
  LIVE_DOCUMENT_KINDS,
  applyDocumentBatchRequestSchema,
  applyDocumentOpRequestSchema,
  commitDocumentPatchRequestSchema,
  deriveDeterministicDocumentId,
  documentCheckpointOutcomeSchema,
  documentCheckpointRequestSchema,
  documentConflictCodeSchema,
  documentDeltasSinceResultSchema,
  documentHistorySummarySchema,
  documentMutationOutcomeSchema,
  documentSnapshotResultSchema,
  documentUiHintRequestSchema,
  documentUndoRequestSchema,
  isDraftVersionedKind,
  isFileAuthoritativeKind,
  isLiveDocumentKind,
  liveDocumentKindInputSchema,
  nodeTypeContractSchema,
  normalizeLiveDocumentKind,
  toRefDocumentKind,
  type DocumentChangeEvent,
  type DocumentDelta,
  type DocumentOperation,
  type DocumentUiHintEvent,
  type LiveDocumentKind
} from "@nodetool-ai/protocol";
import { ApiErrorCode } from "@nodetool-ai/protocol/api-schemas/api-error-code.js";
import {
  DAEMON_DOCUMENT_BACKEND_CAPABILITIES,
  DaemonDocumentBackend,
  DocumentConflictError,
  DocumentForbiddenError,
  DocumentNotFoundError,
  DocumentPayloadTooLargeError,
  DocumentUnsupportedError,
  DocumentValidationError,
  InMemoryDocumentPatchReducerRegistry,
  InMemoryDocumentPersistence,
  LOCAL_DAEMON_OWNER_ID,
  WorkspaceDocumentBackend,
  clearDocumentBackendResolver,
  connectDaemonDocumentBackendWithFallback,
  hasDaemonDocumentCapabilities,
  resolveDocumentBackend,
  setDocumentBackendResolver,
  shouldUseDaemonDocumentBackend,
  type DocumentCoreEvaluator,
  type DocumentDaemonClient,
  type DocumentDaemonCallResult
} from "../src/backend/index.js";
import { DocumentSaveRefusal } from "../src/save-rules.js";
import type { SaveDocumentRequest, SaveDocumentResult } from "../src/save.js";

const MUT_1 = "1".repeat(32);
const MUT_2 = "2".repeat(32);
const MUT_3 = "3".repeat(32);
const MUT_4 = "4".repeat(32);
const MUT_5 = "5".repeat(32);
const MUT_6 = "6".repeat(32);

interface SimpleWorkflowDoc {
  name: string;
  nodes: Record<string, { id: string; type: string; label: string; assetId?: string }>;
  markers: Record<string, string>;
}

function createWorkflowEvaluator(): DocumentCoreEvaluator {
  const applySingle = (
    doc: SimpleWorkflowDoc,
    op: DocumentOperation,
    idSeed: string,
    batchOpIndex: number,
    nodeTypeContracts?: Readonly<Record<string, unknown>>
  ): {
    ok: true;
    next: SimpleWorkflowDoc;
    delta: DocumentDelta;
    inverse: DocumentDelta;
    idMap?: Record<string, string>;
  } | {
    ok: false;
    errorCode: "missing_node_type_contract" | "validation";
    message: string;
  } => {
    const next: SimpleWorkflowDoc = {
      name: doc.name,
      nodes: { ...doc.nodes },
      markers: { ...doc.markers }
    };

    if (op.op === "addNode") {
      const nodeType = String(op["nodeType"] ?? "nodetool.constant.String");
      if (op["requireContract"] === true && !nodeTypeContracts?.[nodeType]) {
        return {
          ok: false,
          errorCode: "missing_node_type_contract",
          message: `Missing NodeTypeContract for ${nodeType}`
        };
      }
      const id =
        typeof op["id"] === "string"
          ? op["id"]
          : deriveDeterministicDocumentId(idSeed, batchOpIndex, 0);
      const node = {
        id,
        type: nodeType,
        label: String(op["label"] ?? "Node"),
        ...(typeof op["assetId"] === "string" && { assetId: op["assetId"] })
      };
      next.nodes[id] = node;
      return {
        ok: true,
        next,
        delta: {
          kind: "workflow",
          nodes: { removed: [], upserted: [node] }
        },
        inverse: {
          kind: "workflow",
          nodes: { removed: [id], upserted: [] }
        },
        idMap: { node: id }
      };
    }

    if (op.op === "renameNode") {
      const id = String(op["id"] ?? "");
      const existing = doc.nodes[id];
      if (!existing) {
        return { ok: false, errorCode: "validation", message: `Node ${id} not found` };
      }
      const updated = { ...existing, label: String(op["label"] ?? "") };
      next.nodes[id] = updated;
      return {
        ok: true,
        next,
        delta: {
          kind: "workflow",
          nodes: { removed: [], upserted: [updated] }
        },
        inverse: {
          kind: "workflow",
          nodes: { removed: [], upserted: [existing] }
        }
      };
    }

    if (op.op === "setMarker") {
      const id = String(op["id"] ?? "m1");
      const prev = doc.markers[id];
      const text = String(op["text"] ?? "");
      next.markers[id] = text;
      return {
        ok: true,
        next,
        delta: {
          kind: "workflow",
          markers: { set: { [id]: text }, removed: [] }
        },
        inverse: {
          kind: "workflow",
          markers:
            prev === undefined
              ? { set: {}, removed: [id] }
              : { set: { [id]: prev }, removed: [] }
        }
      };
    }

    if (op.op === "emitHugeDelta") {
      const id = String(op["id"] ?? "big");
      const payload = "x".repeat(300 * 1024);
      const node = { id, type: "nodetool.constant.String", label: payload };
      next.nodes[id] = node;
      return {
        ok: true,
        next,
        delta: {
          kind: "workflow",
          nodes: { removed: [], upserted: [node] }
        },
        inverse: {
          kind: "workflow",
          nodes: { removed: [id], upserted: [] }
        }
      };
    }

    return { ok: false, errorCode: "validation", message: `Unknown op ${op.op}` };
  };

  const applyDeltaToDoc = (doc: SimpleWorkflowDoc, delta: DocumentDelta): SimpleWorkflowDoc => {
    const next: SimpleWorkflowDoc = {
      name: doc.name,
      nodes: { ...doc.nodes },
      markers: { ...doc.markers }
    };
    const nodes = delta["nodes"] as
      | { removed?: string[]; upserted?: Array<{ id: string; type: string; label: string; assetId?: string }> }
      | undefined;
    if (nodes) {
      for (const id of nodes.removed ?? []) {
        delete next.nodes[id];
      }
      for (const node of nodes.upserted ?? []) {
        next.nodes[node.id] = node;
      }
    }
    const markers = delta["markers"] as
      | { set?: Record<string, string>; removed?: string[] }
      | undefined;
    if (markers) {
      for (const id of markers.removed ?? []) {
        delete next.markers[id];
      }
      for (const [id, text] of Object.entries(markers.set ?? {})) {
        next.markers[id] = text;
      }
    }
    return next;
  };

  return {
    supportsKind: (kind: LiveDocumentKind) => kind === "workflow",
    applyOp({ document, op, idSeed, batchOpIndex = 0, nodeTypeContracts }) {
      const res = applySingle(
        document as SimpleWorkflowDoc,
        op,
        idSeed,
        batchOpIndex,
        nodeTypeContracts
      );
      if (!res.ok) {
        return res;
      }
      return {
        ok: true,
        changed: true,
        nextDocument: res.next,
        nextDocumentJson: JSON.stringify(res.next),
        payloadFormat: "delta",
        forwardPayload: JSON.stringify(res.delta),
        inversePayload: JSON.stringify(res.inverse),
        delta: res.delta,
        idMap: res.idMap
      };
    },
    applyBatch({ document, ops, idSeed, nodeTypeContracts }) {
      let current = document as SimpleWorkflowDoc;
      const forwardDeltas: DocumentDelta[] = [];
      const inverseDeltas: DocumentDelta[] = [];
      const idMap: Record<string, string> = {};
      for (let i = 0; i < ops.length; i++) {
        const res = applySingle(current, ops[i], idSeed, i, nodeTypeContracts);
        if (!res.ok) {
          return { ...res, failedIndex: i };
        }
        current = res.next;
        forwardDeltas.push(res.delta);
        inverseDeltas.unshift(res.inverse);
        if (res.idMap) {
          Object.assign(idMap, res.idMap);
        }
      }
      const mergedDelta: DocumentDelta = {
        kind: "workflow",
        steps: forwardDeltas
      };
      const mergedInverse: DocumentDelta = {
        kind: "workflow",
        steps: inverseDeltas
      };
      return {
        ok: true,
        changed: true,
        nextDocument: current,
        nextDocumentJson: JSON.stringify(current),
        payloadFormat: "delta",
        forwardPayload: JSON.stringify(mergedDelta),
        inversePayload: JSON.stringify(mergedInverse),
        delta: mergedDelta,
        ...(Object.keys(idMap).length > 0 && { idMap })
      };
    },
    applyUndoPayload({ document, payload }) {
      const delta = JSON.parse(payload) as DocumentDelta;
      let next = document as SimpleWorkflowDoc;
      const steps = delta["steps"] as DocumentDelta[] | undefined;
      if (Array.isArray(steps)) {
        for (const step of steps) {
          next = applyDeltaToDoc(next, step);
        }
      } else {
        next = applyDeltaToDoc(next, delta);
      }
      return {
        ok: true,
        nextDocument: next,
        nextDocumentJson: JSON.stringify(next),
        delta
      };
    },
    tryRebaseIndependentOp({ document, op, idSeed, interveningDeltas }) {
      // Disjoint domain rule: `setMarker` rebases cleanly if intervening deltas only touched `nodes`.
      if (op.op !== "setMarker") {
        return null;
      }
      const touchesMarkers = interveningDeltas.some(
        (entry) => entry.delta && "markers" in entry.delta
      );
      if (touchesMarkers) {
        return null;
      }
      const res = applySingle(document as SimpleWorkflowDoc, op, idSeed, 0);
      if (!res.ok) {
        return res;
      }
      return {
        ok: true,
        changed: true,
        nextDocument: res.next,
        nextDocumentJson: JSON.stringify(res.next),
        payloadFormat: "delta",
        forwardPayload: JSON.stringify(res.delta),
        inversePayload: JSON.stringify(res.inverse),
        delta: res.delta
      };
    },
    composeForwardPayload({ earlierForwardPayload, nextForwardPayload }) {
      const a = JSON.parse(earlierForwardPayload) as DocumentDelta;
      const b = JSON.parse(nextForwardPayload) as DocumentDelta;
      const aSteps = Array.isArray(a["steps"]) ? (a["steps"] as DocumentDelta[]) : [a];
      const bSteps = Array.isArray(b["steps"]) ? (b["steps"] as DocumentDelta[]) : [b];
      return JSON.stringify({ kind: "workflow", steps: [...aSteps, ...bSteps] });
    },
    composeInversePayload({ earlierInversePayload, nextInversePayload }) {
      const a = JSON.parse(earlierInversePayload) as DocumentDelta;
      const b = JSON.parse(nextInversePayload) as DocumentDelta;
      const bSteps = Array.isArray(b["steps"]) ? (b["steps"] as DocumentDelta[]) : [b];
      const aSteps = Array.isArray(a["steps"]) ? (a["steps"] as DocumentDelta[]) : [a];
      return JSON.stringify({ kind: "workflow", steps: [...bSteps, ...aSteps] });
    }
  };
}

afterEach(() => {
  clearDocumentBackendResolver();
});

describe("protocol document-ops wire contracts & normalization", () => {
  it("normalizes all 10 canonical live kinds plus the sketch alias and enforces storage-authority rules", () => {
    expect(LIVE_DOCUMENT_KINDS).toHaveLength(10);
    for (const kind of LIVE_DOCUMENT_KINDS) {
      expect(isLiveDocumentKind(kind)).toBe(true);
      expect(normalizeLiveDocumentKind(kind)).toBe(kind);
    }
    expect(liveDocumentKindInputSchema.parse("sketch")).toBe("sketch");
    expect(normalizeLiveDocumentKind("sketch")).toBe("image_document");
    expect(() => normalizeLiveDocumentKind("unknown_kind")).toThrow();

    expect(toRefDocumentKind("image_document")).toBe("sketch");
    expect(toRefDocumentKind("workflow")).toBe("workflow");
    expect(toRefDocumentKind("game")).toBeNull();
    expect(toRefDocumentKind("model3d")).toBeNull();
    expect(toRefDocumentKind("text-document")).toBeNull();

    expect(isFileAuthoritativeKind("text-document")).toBe(true);
    expect(isFileAuthoritativeKind("model3d")).toBe(true);
    expect(isFileAuthoritativeKind("game")).toBe(true);
    expect(isFileAuthoritativeKind("workflow")).toBe(false);

    // application_versions is strictly immutable published releases, never draft checkpoints.
    expect(isDraftVersionedKind("application")).toBe(false);
    expect(isDraftVersionedKind("workflow")).toBe(true);
    expect(isDraftVersionedKind("timeline")).toBe(true);
    expect(isDraftVersionedKind("image_document")).toBe(true);
    expect(isDraftVersionedKind("jsscript")).toBe(true);
    expect(isDraftVersionedKind("text-document")).toBe(true);
  });

  it("validates all canonical conflict codes and D2 §1 request/response schemas", () => {
    expect(DOCUMENT_CONFLICT_CODES).toEqual([
      "revision_conflict",
      "mutation_id_reused",
      "dependency_failed",
      "cross_user_undo_confirmation_required",
      "undo_target_changed",
      "missing_node_type_contract"
    ]);
    for (const code of DOCUMENT_CONFLICT_CODES) {
      expect(documentConflictCodeSchema.parse(code)).toBe(code);
    }

    const history = documentHistorySummarySchema.parse({
      canUndo: true,
      canRedo: false,
      undoLabel: "Add node",
      redoLabel: "",
      undoDepth: 1,
      redoDepth: 0,
      topUndoSeq: 1,
      topUndoMutationId: MUT_1
    });
    expect(history.topUndoSeq).toBe(1);

    const contract = nodeTypeContractSchema.parse({
      type: "nodetool.constant.String",
      properties: [{ name: "value", type: "str", default: "", collectsEdges: false }],
      outputs: [{ name: "output", type: "str" }],
      inline_fields: ["value"],
      supports_dynamic_inputs: false
    });
    expect(contract.properties).toHaveLength(1);

    expect(
      applyDocumentOpRequestSchema.parse({
        userId: "u1",
        kind: "workflow",
        id: "w1",
        op: { op: "addNode", label: "A" },
        expectedRevision: 0,
        mutationId: MUT_1,
        idSeed: MUT_1,
        groupId: "typing:1",
        allowIndependent: false,
        requiresMutationId: MUT_2,
        nodeTypeContracts: { "nodetool.constant.String": contract }
      }).idSeed
    ).toBe(MUT_1);

    expect(
      applyDocumentBatchRequestSchema.safeParse({
        userId: "u1",
        kind: "workflow",
        id: "w1",
        ops: [],
        expectedRevision: 0,
        mutationId: MUT_1
      }).success
    ).toBe(false);

    expect(
      commitDocumentPatchRequestSchema.parse({
        userId: "u1",
        kind: "text-document",
        id: "t1",
        expectedRevision: 2,
        mutationId: MUT_1,
        payloadFormat: "patch",
        fileBytes: new Uint8Array([1, 2, 3]),
        forwardPayload: "+hi",
        inversePayload: "-hi"
      }).fileBytes
    ).toBeInstanceOf(Uint8Array);

    expect(
      documentUndoRequestSchema.parse({
        userId: "u1",
        kind: "workflow",
        id: "w1",
        expectedRevision: 3,
        mutationId: MUT_2,
        targetSeq: 2,
        targetMutationId: MUT_1,
        allowCrossUserUndo: true
      }).allowCrossUserUndo
    ).toBe(true);

    expect(
      documentCheckpointRequestSchema.parse({
        userId: "u1",
        kind: "image_document",
        id: "s1",
        expectedRevision: 4,
        saveType: "checkpoint",
        materializedFileBytes: new Uint8Array([80, 75, 3, 4]),
        materializedFileHash: "abc123"
      }).expectedRevision
    ).toBe(4);

    expect(
      documentCheckpointOutcomeSchema.parse({
        kind: "workflow",
        id: "w1",
        revision: 4,
        updatedAt: "2026-01-01T00:00:00.000Z",
        versionId: MUT_3
      }).versionId
    ).toBe(MUT_3);

    expect(
      documentUiHintRequestSchema.parse({
        userId: "u1",
        kind: "workflow",
        id: "w1",
        hintType: "focus_nodes",
        payload: { nodeIds: ["n1"] }
      }).hintType
    ).toBe("focus_nodes");

    expect(
      documentSnapshotResultSchema.parse({
        kind: "workflow",
        id: "w1",
        projectId: "p1",
        document: { nodes: [] },
        revision: 2,
        updatedAt: "2026-01-01T00:00:00.000Z",
        schemaVersion: 1,
        history
      }).revision
    ).toBe(2);

    expect(
      documentDeltasSinceResultSchema.parse({
        kind: "workflow",
        id: "w1",
        currentRevision: 2,
        updatedAt: "2026-01-01T00:00:00.000Z",
        fullReloadRequired: false,
        deltas: [
          {
            baseRevision: 1,
            revision: 2,
            transitionType: "apply",
            mutationId: MUT_1,
            actorInstance: "tab-1",
            delta: { kind: "workflow" }
          }
        ],
        history
      }).deltas
    ).toHaveLength(1);

    expect(
      documentMutationOutcomeSchema.parse({
        kind: "workflow",
        id: "w1",
        baseRevision: 0,
        revision: 1,
        updatedAt: "2026-01-01T00:00:00.000Z",
        history,
        replayed: false
      }).revision
    ).toBe(1);

    const idA = deriveDeterministicDocumentId(MUT_1, 0, 0);
    const idB = deriveDeterministicDocumentId(MUT_1, 0, 0);
    const idC = deriveDeterministicDocumentId(MUT_1, 0, 1);
    expect(idA).toMatch(/^[0-9a-f]{32}$/);
    expect(idA).toBe(idB);
    expect(idA).not.toBe(idC);
  });
});

describe("WorkspaceDocumentBackend security, locking, idempotency, undo/redo, and DI", () => {
  it("runs the full security/locking/side-effect pipeline in order and refuses unauthorized asset attach", async () => {
    let clock = 1_700_000_000_000;
    const persistence = new InMemoryDocumentPersistence({ now: () => clock });
    persistence.seedDocument({
      id: "wf-1",
      kind: "workflow",
      userId: "owner-1",
      projectId: "proj-1",
      revision: 0,
      updatedAt: new Date(clock).toISOString(),
      schemaVersion: 1,
      document: { name: "Test", nodes: {}, markers: {} } satisfies SimpleWorkflowDoc
    });

    const trace: string[] = [];
    const emittedEvents: DocumentChangeEvent[] = [];
    const emittedHints: DocumentUiHintEvent[] = [];
    const workflowSavedCalls: unknown[] = [];

    const backend = new WorkspaceDocumentBackend({
      persistence,
      evaluator: createWorkflowEvaluator(),
      hooks: {
        async mayEdit(row, userId) {
          trace.push(`mayEdit:${userId}`);
          return userId === row.userId || userId === "collab-editor";
        },
        async lockDocumentRow(kind, id) {
          trace.push(`lockDocumentRow:${kind}:${id}`);
        },
        async lockAccessEpochs(keys) {
          trace.push(`lockAccessEpochs:${keys.map((k) => `${k.kind}:${k.id}`).join(",")}`);
        },
        async checkSaveAttach({ nextDocument }) {
          trace.push("checkSaveAttach");
          const doc = nextDocument as SimpleWorkflowDoc;
          for (const node of Object.values(doc.nodes)) {
            if (node.assetId === "forbidden-asset") {
              throw new DocumentSaveRefusal(
                ApiErrorCode.FILE_NOT_READABLE,
                "Cannot attach another user's private asset",
                403
              );
            }
          }
          return { toAdmit: ["asset-ok"], refs: ["asset-ok"] };
        },
        async admitRefs(_kind, _id, toAdmit) {
          trace.push(`admitRefs:${toAdmit.join(",")}`);
        },
        async publishSave({ refs }) {
          trace.push(`publishSave:${(refs ?? []).join(",")}`);
        },
        publishChangeEvent(event) {
          trace.push(`publishChangeEvent:rev=${event.revision}`);
          emittedEvents.push(event);
        },
        publishUiHint(event) {
          emittedHints.push(event);
        }
      },
      host: {
        async workflowSaved(wf) {
          trace.push("host.workflowSaved");
          workflowSavedCalls.push(wf);
        }
      }
    });

    // Non-collaborator gets non-probeable 404.
    await expect(
      backend.applyOp({
        userId: "stranger",
        kind: "workflow",
        id: "wf-1",
        op: { op: "addNode", id: "n1", label: "Nope" },
        expectedRevision: 0,
        mutationId: MUT_1
      })
    ).rejects.toBeInstanceOf(DocumentNotFoundError);

    // Scope outside proj-1 is refused with 403.
    await expect(
      backend.applyOp({
        userId: "owner-1",
        kind: "workflow",
        id: "wf-1",
        op: { op: "addNode", id: "n1", label: "Out of scope" },
        expectedRevision: 0,
        mutationId: MUT_1,
        scope: { projects: ["other-proj"] }
      })
    ).rejects.toBeInstanceOf(DocumentForbiddenError);

    // Collaborator attempting to attach an unreadable third-party asset gets 403 FILE_NOT_READABLE.
    await expect(
      backend.applyOp({
        userId: "collab-editor",
        kind: "workflow",
        id: "wf-1",
        op: { op: "addNode", id: "n1", label: "Bad Asset", assetId: "forbidden-asset" },
        expectedRevision: 0,
        mutationId: MUT_1
      })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof DocumentForbiddenError &&
        err.details?.["apiCode"] === ApiErrorCode.FILE_NOT_READABLE
    );

    // Valid edit runs the full pipeline in order.
    trace.length = 0;
    const outcome = await backend.applyOp({
      userId: "collab-editor",
      kind: "workflow",
      id: "wf-1",
      op: { op: "addNode", label: "Hello" },
      expectedRevision: 0,
      mutationId: MUT_1,
      idSeed: MUT_1,
      label: "Add Hello",
      editingInstance: "tab-a",
      scope: { projects: ["proj-1"] }
    });

    expect(outcome.revision).toBe(1);
    expect(outcome.baseRevision).toBe(0);
    expect(outcome.replayed).toBe(false);
    expect(outcome.idMap?.["node"]).toBe(deriveDeterministicDocumentId(MUT_1, 0, 0));
    expect(workflowSavedCalls).toHaveLength(1);
    expect(emittedEvents).toHaveLength(1);
    expect(emittedEvents[0].writerInstance).toBe("tab-a");

    expect(trace).toEqual([
      "mayEdit:collab-editor",
      "mayEdit:collab-editor",
      "lockDocumentRow:workflow:wf-1",
      "lockAccessEpochs:workflow:wf-1,project:proj-1",
      "mayEdit:collab-editor",
      "checkSaveAttach",
      "admitRefs:asset-ok",
      "publishSave:asset-ok",
      "host.workflowSaved",
      "publishChangeEvent:rev=1"
    ]);

    // emitUiHint is non-mutating and does not bump revision.
    await backend.emitUiHint({
      userId: "owner-1",
      kind: "workflow",
      id: "wf-1",
      hintType: "focus_nodes",
      payload: { nodeIds: [outcome.idMap!["node"]] },
      editingInstance: "agent-1"
    });
    expect(emittedHints).toHaveLength(1);
    expect((await backend.getSnapshot({ userId: "owner-1", kind: "workflow", id: "wf-1" })).revision).toBe(1);
  });

  it("enforces idempotency, mutation_id_reused, requiresMutationId, allowIndependent rebase, missing_node_type_contract, and batch rollback", async () => {
    const persistence = new InMemoryDocumentPersistence();
    persistence.seedDocument({
      id: "wf-2",
      kind: "workflow",
      userId: "u1",
      projectId: "p1",
      revision: 0,
      updatedAt: "2026-01-01T00:00:00.000Z",
      schemaVersion: 1,
      document: { name: "Test", nodes: {}, markers: {} } satisfies SimpleWorkflowDoc
    });

    const backend = new WorkspaceDocumentBackend({
      persistence,
      evaluator: createWorkflowEvaluator(),
      hooks: { mayEdit: async () => true, lockDocumentRow: async () => {}, lockAccessEpochs: async () => {} }
    });

    // Missing NodeTypeContract -> 400 with missing_node_type_contract.
    await expect(
      backend.applyOp({
        userId: "u1",
        kind: "workflow",
        id: "wf-2",
        op: { op: "addNode", nodeType: "custom.Node", requireContract: true },
        expectedRevision: 0,
        mutationId: MUT_1
      })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof DocumentValidationError &&
        err.conflictCode === "missing_node_type_contract"
    );

    // requiresMutationId missing -> 409 dependency_failed.
    await expect(
      backend.applyOp({
        userId: "u1",
        kind: "workflow",
        id: "wf-2",
        op: { op: "addNode", id: "n1", label: "First" },
        expectedRevision: 0,
        mutationId: MUT_1,
        requiresMutationId: MUT_6
      })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof DocumentConflictError &&
        err.conflictCode === "dependency_failed"
    );

    // Commit MUT_1, then replay MUT_1 identically -> replayed: true, same outcome.
    const first = await backend.applyOp({
      userId: "u1",
      kind: "workflow",
      id: "wf-2",
      op: { op: "addNode", label: "Node 1" },
      expectedRevision: 0,
      mutationId: MUT_1
    });
    const replay = await backend.applyOp({
      userId: "u1",
      kind: "workflow",
      id: "wf-2",
      op: { op: "addNode", label: "Node 1" },
      expectedRevision: 0,
      mutationId: MUT_1
    });
    expect(replay.replayed).toBe(true);
    expect(replay.revision).toBe(first.revision);
    expect(replay.idMap).toEqual(first.idMap);

    // Reusing MUT_1 with different op -> 409 mutation_id_reused.
    await expect(
      backend.applyOp({
        userId: "u1",
        kind: "workflow",
        id: "wf-2",
        op: { op: "addNode", label: "Different payload" },
        expectedRevision: 1,
        mutationId: MUT_1
      })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof DocumentConflictError &&
        err.conflictCode === "mutation_id_reused"
    );

    // Disjoint allowIndependent rebase from stale revision 0 onto revision 1 (node-only change).
    const rebased = await backend.applyOp({
      userId: "u1",
      kind: "workflow",
      id: "wf-2",
      op: { op: "setMarker", id: "m1", text: "Intro" },
      expectedRevision: 0,
      mutationId: MUT_2,
      allowIndependent: true
    });
    expect(rebased.rebasedFrom).toBe(0);
    expect(rebased.baseRevision).toBe(1);
    expect(rebased.revision).toBe(2);

    // Atomic applyBatch rollback on member failure (failedIndex = 1) leaves state unchanged.
    await expect(
      backend.applyBatch({
        userId: "u1",
        kind: "workflow",
        id: "wf-2",
        ops: [
          { op: "addNode", id: "n-temp", label: "Temp" },
          { op: "renameNode", id: "non-existent", label: "Fail" }
        ],
        expectedRevision: 2,
        mutationId: MUT_3
      })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof DocumentValidationError && err.failedIndex === 1
    );
    const snapAfterFail = await backend.getSnapshot<SimpleWorkflowDoc>({
      userId: "u1",
      kind: "workflow",
      id: "wf-2"
    });
    expect(snapAfterFail.revision).toBe(2);
    expect(snapAfterFail.document.nodes["n-temp"]).toBeUndefined();
  });

  it("maintains contiguous getDeltasSince across undo/redo cycles, 500ms groupId coalescing, cross-user undo guard, and deltaOmitted fallback", async () => {
    let clock = 1_700_000_000_000;
    const persistence = new InMemoryDocumentPersistence({ now: () => clock });
    persistence.seedDocument({
      id: "wf-3",
      kind: "workflow",
      userId: "alice",
      projectId: "p1",
      revision: 0,
      updatedAt: new Date(clock).toISOString(),
      schemaVersion: 1,
      document: { name: "Coalesce", nodes: { n1: { id: "n1", type: "str", label: "a" } }, markers: {} } satisfies SimpleWorkflowDoc
    });

    const backend = new WorkspaceDocumentBackend({
      persistence,
      evaluator: createWorkflowEvaluator(),
      hooks: {
        canRead: async () => true,
        mayEdit: async () => true,
        lockDocumentRow: async () => {},
        lockAccessEpochs: async () => {}
      }
    });

    // Two edits with same groupId within 500ms coalesce into ONE undo entry.
    await backend.applyOp({
      userId: "alice",
      kind: "workflow",
      id: "wf-3",
      op: { op: "renameNode", id: "n1", label: "ab" },
      expectedRevision: 0,
      mutationId: MUT_1,
      groupId: "prop:n1:label",
      editingInstance: "tab-alice",
      label: "Edit label"
    });
    clock += 200;
    const second = await backend.applyOp({
      userId: "alice",
      kind: "workflow",
      id: "wf-3",
      op: { op: "renameNode", id: "n1", label: "abc" },
      expectedRevision: 1,
      mutationId: MUT_2,
      groupId: "prop:n1:label",
      editingInstance: "tab-alice",
      label: "Edit label"
    });
    expect(second.revision).toBe(2);
    expect(second.history.undoDepth).toBe(1);
    expect(second.history.topUndoSeq).toBe(1);

    // Bob trying to undo Alice's entry without allowCrossUserUndo gets 409 cross_user_undo_confirmation_required.
    await expect(
      backend.undo({
        userId: "bob",
        kind: "workflow",
        id: "wf-3",
        expectedRevision: 2,
        mutationId: MUT_3,
        targetSeq: 1
      })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof DocumentConflictError &&
        err.conflictCode === "cross_user_undo_confirmation_required"
    );

    // Wrong targetSeq fails with undo_target_changed.
    await expect(
      backend.undo({
        userId: "alice",
        kind: "workflow",
        id: "wf-3",
        expectedRevision: 2,
        mutationId: MUT_3,
        targetSeq: 99
      })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof DocumentConflictError &&
        err.conflictCode === "undo_target_changed"
    );

    // Bob confirms cross-user undo -> reverts the coalesced burst back to "a" in one step!
    const undone = await backend.undo({
      userId: "bob",
      kind: "workflow",
      id: "wf-3",
      expectedRevision: 2,
      mutationId: MUT_3,
      targetSeq: 1,
      allowCrossUserUndo: true
    });
    expect(undone.revision).toBe(3);
    expect(undone.history.canUndo).toBe(false);
    expect(undone.history.canRedo).toBe(true);
    expect(
      (await backend.getSnapshot<SimpleWorkflowDoc>({ userId: "alice", kind: "workflow", id: "wf-3" }))
        .document.nodes["n1"].label
    ).toBe("a");

    // Redo restores "abc" at revision 4.
    const redone = await backend.redo({
      userId: "bob",
      kind: "workflow",
      id: "wf-3",
      expectedRevision: 3,
      mutationId: MUT_4,
      targetSeq: 1
    });
    expect(redone.revision).toBe(4);
    expect(
      (await backend.getSnapshot<SimpleWorkflowDoc>({ userId: "alice", kind: "workflow", id: "wf-3" }))
        .document.nodes["n1"].label
    ).toBe("abc");

    // getDeltasSince(0) stays strictly contiguous across apply -> apply -> undo -> redo!
    const deltas = await backend.getDeltasSince({
      userId: "alice",
      kind: "workflow",
      id: "wf-3",
      fromRevision: 0
    });
    expect(deltas.fullReloadRequired).toBe(false);
    expect(deltas.deltas.map((d) => [d.baseRevision, d.revision, d.transitionType])).toEqual([
      [0, 1, "apply"],
      [1, 2, "apply"],
      [2, 3, "undo"],
      [3, 4, "redo"]
    ]);

    // Oversized delta (> 256 KiB) omits delta inline and triggers fullReloadRequired on getDeltasSince.
    const huge = await backend.applyOp({
      userId: "alice",
      kind: "workflow",
      id: "wf-3",
      op: { op: "emitHugeDelta", id: "n-big" },
      expectedRevision: 4,
      mutationId: MUT_5
    });
    expect(huge.deltaOmitted).toBe(true);
    expect(huge.delta).toBeUndefined();
    const afterHuge = await backend.getDeltasSince({
      userId: "alice",
      kind: "workflow",
      id: "wf-3",
      fromRevision: 4
    });
    expect(afterHuge.fullReloadRequired).toBe(true);
    expect(afterHuge.deltas).toEqual([]);
  });

  it("supports Stage-A commitPatch via DI reducer registry, checkpoint expectedRevision & application_versions exclusion, and saveLegacy delegation", async () => {
    const persistence = new InMemoryDocumentPersistence();
    persistence.seedDocument({
      id: "app-1",
      kind: "application",
      userId: "u1",
      projectId: "p1",
      revision: 0,
      updatedAt: "2026-01-01T00:00:00.000Z",
      schemaVersion: 1,
      document: { title: "v0" }
    });
    persistence.seedDocument({
      id: "sketch-1",
      kind: "image_document",
      userId: "u1",
      projectId: "p1",
      revision: 0,
      updatedAt: "2026-01-01T00:00:00.000Z",
      schemaVersion: 1,
      document: { layers: [] }
    });

    const reducers = new InMemoryDocumentPatchReducerRegistry([
      {
        kind: "application",
        validatePatch({ request }) {
          const nextJson = request.nextDocumentJson ?? request.forwardPayload;
          const parsed = JSON.parse(nextJson) as { title: string };
          return {
            ok: true,
            nextDocument: parsed,
            nextDocumentJson: nextJson
          };
        },
        applyPayload({ payload }) {
          const parsed = JSON.parse(payload) as { title: string };
          return {
            ok: true,
            nextDocument: parsed,
            nextDocumentJson: payload,
            delta: { kind: "application", title: parsed.title }
          };
        }
      }
    ]);

    const saveLegacyMock = vi.fn(
      async <K extends "workflow">(_req: SaveDocumentRequest<K>) =>
        ({
          revision: { updatedAt: "2026-01-01T00:00:01.000Z", schemaVersion: 1 },
          projectId: "p1",
          replayed: false,
          row: {} as SaveDocumentResult<K>["row"],
          snapshot: null
        }) satisfies SaveDocumentResult<K>
    );

    const backend = new WorkspaceDocumentBackend({
      persistence,
      reducers,
      hooks: {
        canRead: async () => true,
        mayEdit: async () => true,
        lockDocumentRow: async () => {},
        lockAccessEpochs: async () => {}
      },
      saveLegacy: saveLegacyMock as WorkspaceDocumentBackend["saveLegacy"]
    });

    const patched = await backend.commitPatch({
      userId: "u1",
      kind: "application",
      id: "app-1",
      expectedRevision: 0,
      mutationId: MUT_1,
      payloadFormat: "patch",
      nextDocumentJson: JSON.stringify({ title: "v1" }),
      forwardPayload: JSON.stringify({ title: "v1" }),
      inversePayload: JSON.stringify({ title: "v0" }),
      delta: { kind: "application", title: "v1" }
    });
    expect(patched.revision).toBe(1);

    // Undo uses the DI-registered reducer.
    const undone = await backend.undo({
      userId: "u1",
      kind: "application",
      id: "app-1",
      expectedRevision: 1,
      mutationId: MUT_2
    });
    expect(undone.revision).toBe(2);
    expect(
      (await backend.getSnapshot<{ title: string }>({ userId: "u1", kind: "application", id: "app-1" }))
        .document.title
    ).toBe("v0");

    // Checkpoint for `application` never writes a draft version row (versionId omitted).
    const appCheckpoint = await backend.checkpoint({
      userId: "u1",
      kind: "application",
      id: "app-1",
      expectedRevision: 2
    });
    expect(appCheckpoint.versionId).toBeUndefined();

    // Checkpoint enforces expectedRevision CAS.
    await expect(
      backend.checkpoint({
        userId: "u1",
        kind: "application",
        id: "app-1",
        expectedRevision: 0
      })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof DocumentConflictError &&
        err.conflictCode === "revision_conflict"
    );

    // Checkpoint for `image_document` accepts materializedFileBytes and returns versionId.
    const sketchCheckpoint = await backend.checkpoint({
      userId: "u1",
      kind: "image_document",
      id: "sketch-1",
      expectedRevision: 0,
      materializedFileBytes: new Uint8Array([80, 75, 3, 4]),
      materializedFileHash: "ora-hash-1"
    });
    expect(sketchCheckpoint.fileHash).toBe("ora-hash-1");
    expect(sketchCheckpoint.versionId).toMatch(/^[0-9a-f]{32}$/);

    // saveLegacy delegates cleanly.
    const legacyRes = await backend.saveLegacy({
      kind: "workflow",
      id: "wf-1",
      userId: "u1",
      body: { graph: { nodes: [], edges: [] } }
    });
    expect(legacyRes.projectId).toBe("p1");
    expect(saveLegacyMock).toHaveBeenCalledTimes(1);
  });
});

describe("DaemonDocumentBackend capability checks, retire fallback, RPC delegation, and R8 routing", () => {
  function makeMockClient(
    capabilities: readonly string[],
    callImpl?: DocumentDaemonClient["call"]
  ): DocumentDaemonClient {
    return {
      welcome: { owner: LOCAL_DAEMON_OWNER_ID, capabilities: [...capabilities] },
      capabilities: new Set(capabilities),
      call:
        callImpl ??
        (async (): Promise<DocumentDaemonCallResult> => ({ result: {} }))
    };
  }

  it("enforces documents.live.v1 capability gating and retire upgrade-handoff with fallback", async () => {
    const oldClient = makeMockClient(["changes.v1", "rows.read.v1", "store.generic.v1"]);
    const upgradedClient = makeMockClient(DAEMON_DOCUMENT_BACKEND_CAPABILITIES);
    expect(hasDaemonDocumentCapabilities(oldClient)).toBe(false);
    expect(() => new DaemonDocumentBackend(oldClient)).toThrow(DocumentUnsupportedError);

    const fallbackWorkspace = new WorkspaceDocumentBackend({
      persistence: new InMemoryDocumentPersistence()
    });

    // Upgrade handoff succeeds when retired daemon reconnects with documents.live.v1.
    const upgraded = await connectDaemonDocumentBackendWithFallback({
      client: oldClient,
      retireAndReconnect: async () => upgradedClient,
      fallbackBackend: () => fallbackWorkspace
    });
    expect(upgraded.mode).toBe("daemon");
    expect(upgraded.retired).toBe(true);

    // Whole-backend fallback to WorkspaceDocumentBackend if still missing capability.
    const fellBack = await connectDaemonDocumentBackendWithFallback({
      client: oldClient,
      retireAndReconnect: async () => oldClient,
      fallbackBackend: () => fallbackWorkspace
    });
    expect(fellBack.mode).toBe("workspace-fallback");
    expect(fellBack.backend).toBe(fallbackWorkspace);
    expect(fellBack.retired).toBe(true);
    if (fellBack.mode === "workspace-fallback") {
      expect(fellBack.missingCapabilities).toContain("documents.live.v1");
    }
  });

  it("delegates all DocumentBackend RPCs to documents.* wire methods, enforces local owner, and maps wire errors", async () => {
    const calls: Array<{ method: string; params?: Record<string, unknown>; payload?: Uint8Array }> = [];
    const client = makeMockClient(
      DAEMON_DOCUMENT_BACKEND_CAPABILITIES,
      async (method, params, payload) => {
        calls.push({ method, params, payload });
        if (method === "documents.applyOp" && params?.["id"] === "conflict-doc") {
          throw {
            code: "conflict",
            message: "Revision mismatch",
            details: { conflictCode: "revision_conflict", currentRevision: 7 }
          };
        }
        return {
          result: {
            kind: params?.["kind"] ?? "workflow",
            id: params?.["id"] ?? "d1",
            baseRevision: 0,
            revision: 1,
            updatedAt: "2026-01-01T00:00:00.000Z",
            history: EMPTY_DOCUMENT_HISTORY_SUMMARY,
            replayed: false
          }
        };
      }
    );

    const backend = new DaemonDocumentBackend(client);

    // Non-local owner refused (rule R8).
    await expect(
      backend.getSnapshot({ userId: "cloud-user-2", kind: "workflow", id: "w1" })
    ).rejects.toBeInstanceOf(DocumentForbiddenError);

    // Wire delegation across all live methods (including binary payloads on commitPatch and checkpoint).
    await backend.getSnapshot({ userId: "1", kind: "workflow", id: "w1" });
    await backend.getDeltasSince({ userId: "1", kind: "workflow", id: "w1", fromRevision: 0 });
    await backend.applyOp({
      userId: "1",
      kind: "workflow",
      id: "w1",
      op: { op: "addNode" },
      expectedRevision: 0,
      mutationId: MUT_1
    });
    await backend.applyBatch({
      userId: "1",
      kind: "workflow",
      id: "w1",
      ops: [{ op: "addNode" }],
      expectedRevision: 1,
      mutationId: MUT_2
    });
    const patchBytes = new Uint8Array([9, 8, 7]);
    await backend.commitPatch({
      userId: "1",
      kind: "model3d",
      id: "m1",
      expectedRevision: 0,
      mutationId: MUT_3,
      payloadFormat: "snapshot_ref",
      fileBytes: patchBytes,
      forwardPayload: "sha256:after",
      inversePayload: "sha256:before"
    });
    await backend.undo({ userId: "1", kind: "workflow", id: "w1", expectedRevision: 2, mutationId: MUT_4, targetSeq: 1 });
    await backend.redo({ userId: "1", kind: "workflow", id: "w1", expectedRevision: 3, mutationId: MUT_5, targetSeq: 1 });
    const oraBytes = new Uint8Array([80, 75, 3, 4]);
    await backend.checkpoint({
      userId: "1",
      kind: "image_document",
      id: "s1",
      expectedRevision: 1,
      materializedFileBytes: oraBytes,
      materializedFileHash: "hash-ora"
    });
    await backend.emitUiHint({
      userId: "1",
      kind: "workflow",
      id: "w1",
      hintType: "focus_nodes",
      payload: { nodeIds: ["n1"] }
    });

    expect(calls.map((c) => c.method)).toEqual([
      "documents.getSnapshot",
      "documents.getDeltasSince",
      "documents.applyOp",
      "documents.applyBatch",
      "documents.commitPatch",
      "documents.undo",
      "documents.redo",
      "documents.checkpoint",
      "documents.uiHint"
    ]);
    expect(calls[4].payload).toBe(patchBytes);
    expect(calls[7].payload).toBe(oraBytes);

    // Wire error mapping preserves conflictCode and currentRevision.
    await expect(
      backend.applyOp({
        userId: "1",
        kind: "workflow",
        id: "conflict-doc",
        op: { op: "addNode" },
        expectedRevision: 0,
        mutationId: MUT_6
      })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof DocumentConflictError &&
        err.conflictCode === "revision_conflict" &&
        err.currentRevision === 7
    );
  });

  it("enforces R8 routing predicate and process-level resolver", () => {
    expect(
      shouldUseDaemonDocumentBackend({ databaseBackend: "daemon", userId: "1" })
    ).toBe(true);
    expect(
      shouldUseDaemonDocumentBackend({ databaseBackend: "postgres", userId: "1" })
    ).toBe(false);
    expect(
      shouldUseDaemonDocumentBackend({ databaseBackend: "daemon", userId: "user-2" })
    ).toBe(false);
    expect(
      shouldUseDaemonDocumentBackend({ databaseBackend: "daemon", userId: "1", daemonDisabled: true })
    ).toBe(false);
    expect(
      shouldUseDaemonDocumentBackend({ databaseBackend: "daemon", userId: "1", enforceAuth: true })
    ).toBe(false);
    expect(
      shouldUseDaemonDocumentBackend({ databaseBackend: "daemon", userId: "1", isMultiTenant: true })
    ).toBe(false);
    expect(
      shouldUseDaemonDocumentBackend({ databaseBackend: "daemon", userId: "1", authProvider: "supabase" })
    ).toBe(false);
    expect(
      shouldUseDaemonDocumentBackend({ databaseBackend: "daemon", userId: "1", authProvider: "oidc" })
    ).toBe(false);

    const ws = new WorkspaceDocumentBackend({
      persistence: new InMemoryDocumentPersistence()
    });
    setDocumentBackendResolver(() => ws);
    expect(resolveDocumentBackend("any")).toBe(ws);
  });

  it("ASTRA-DOC-BE-46: rejects live document RPCs exceeding 1 MiB header limit before calling daemon client", async () => {
    const call = vi.fn();
    const client = makeMockClient(DAEMON_DOCUMENT_BACKEND_CAPABILITIES, call);
    const backend = new DaemonDocumentBackend(client);

    await expect(
      backend.applyOp({
        userId: "1",
        kind: "text-document",
        id: "doc_large",
        op: { op: "replaceText", text: "x".repeat(1024 * 1024) },
        expectedRevision: 0,
        mutationId: MUT_6
      })
    ).rejects.toBeInstanceOf(DocumentPayloadTooLargeError);

    expect(call).not.toHaveBeenCalled();
  });
});
