import { describe, expect, it, vi } from "vitest";
import {
  EMPTY_DOCUMENT_HISTORY_SUMMARY,
  deriveDeterministicDocumentId,
  type DocumentChangeEvent,
  type DocumentDelta,
  type DocumentMutationOutcome,
  type DocumentOperation,
  type LiveDocumentKind
} from "@nodetool-ai/protocol";
import {
  DocumentConflictError,
  DocumentUnavailableError,
  DocumentValidationError,
  InMemoryDocumentPersistence,
  WorkspaceDocumentBackend,
  type DocumentBackend,
  type DocumentCoreEvaluator
} from "../src/backend/index.js";
import {
  DocumentQueueLimitError,
  OptimisticDocumentSession,
  type CrossUserUndoPrompt,
  type OptimisticConflictNotice,
  type OptimisticDocumentHandle,
  type OptimisticHandleApplyResult,
  type OptimisticInFlightSpec
} from "../src/optimistic/index.js";

// ── Shared deterministic test workflow doc + core + handle ──────────────────

interface GraphNode {
  readonly id: string;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly groupId?: string;
}

interface GraphDoc {
  readonly nodes: Readonly<Record<string, GraphNode>>;
}

interface GraphDelta extends DocumentDelta {
  readonly kind: "workflow";
  readonly upserted: readonly GraphNode[];
  readonly removed: readonly string[];
}

function cloneDoc(doc: GraphDoc): GraphDoc {
  const nodes: Record<string, GraphNode> = {};
  for (const [k, v] of Object.entries(doc.nodes)) {
    nodes[k] = { ...v };
  }
  return { nodes };
}

function diffDocs(prev: GraphDoc, next: GraphDoc): GraphDelta | undefined {
  const upserted: GraphNode[] = [];
  const removed: string[] = [];
  for (const [id, node] of Object.entries(next.nodes)) {
    const old = prev.nodes[id];
    if (
      !old ||
      old.label !== node.label ||
      old.x !== node.x ||
      old.y !== node.y ||
      old.groupId !== node.groupId
    ) {
      upserted.push({ ...node });
    }
  }
  for (const id of Object.keys(prev.nodes)) {
    if (!(id in next.nodes)) {
      removed.push(id);
    }
  }
  if (upserted.length === 0 && removed.length === 0) {
    return undefined;
  }
  return { kind: "workflow", upserted, removed };
}

function applyDeltaPure(doc: GraphDoc, delta: DocumentDelta): { next: GraphDoc; inverse: GraphDelta } {
  const d = delta as GraphDelta;
  const nextNodes: Record<string, GraphNode> = {};
  for (const [k, v] of Object.entries(doc.nodes)) {
    nextNodes[k] = { ...v };
  }
  const invUpserted: GraphNode[] = [];
  const invRemoved: string[] = [];

  for (const id of d.removed ?? []) {
    const old = nextNodes[id];
    if (old) {
      invUpserted.push({ ...old });
      delete nextNodes[id];
    }
  }
  for (const node of d.upserted ?? []) {
    const old = nextNodes[node.id];
    if (old) {
      invUpserted.push({ ...old });
    } else {
      invRemoved.push(node.id);
    }
    nextNodes[node.id] = { ...node };
  }

  return {
    next: { nodes: nextNodes },
    inverse: { kind: "workflow", upserted: invUpserted, removed: invRemoved }
  };
}

function applyOpPure(
  doc: GraphDoc,
  op: DocumentOperation,
  idSeed: string,
  batchOpIndex: number
):
  | { ok: true; next: GraphDoc; delta: GraphDelta; inverse: GraphDelta; idMap?: Record<string, string> }
  | { ok: false; message: string } {
  const next = cloneDoc(doc);
  const nodes = next.nodes as Record<string, GraphNode>;

  if (op.op === "addNode" || op.op === "paste" || op.op === "groupNodes") {
    const mintedId =
      typeof op["id"] === "string"
        ? op["id"]
        : deriveDeterministicDocumentId(idSeed, batchOpIndex, 0);
    const created: GraphNode = {
      id: mintedId,
      label: String(op["label"] ?? op.op),
      x: typeof op["x"] === "number" ? op["x"] : 0,
      y: typeof op["y"] === "number" ? op["y"] : 0
    };
    nodes[mintedId] = created;
    return {
      ok: true,
      next,
      delta: { kind: "workflow", upserted: [created], removed: [] },
      inverse: { kind: "workflow", upserted: [], removed: [mintedId] },
      idMap: { [op.op === "groupNodes" ? "group" : "node"]: mintedId }
    };
  }

  if (op.op === "renameNode") {
    const id = String(op["id"] ?? "");
    const old = nodes[id];
    if (!old) {
      return { ok: false, message: `Node ${id} does not exist` };
    }
    const updated: GraphNode = { ...old, label: String(op["label"] ?? "") };
    nodes[id] = updated;
    return {
      ok: true,
      next,
      delta: { kind: "workflow", upserted: [updated], removed: [] },
      inverse: { kind: "workflow", upserted: [old], removed: [] }
    };
  }

  if (op.op === "moveNode") {
    const id = String(op["id"] ?? "");
    const old = nodes[id];
    if (!old) {
      return { ok: false, message: `Node ${id} does not exist` };
    }
    const updated: GraphNode = {
      ...old,
      x: typeof op["x"] === "number" ? op["x"] : old.x,
      y: typeof op["y"] === "number" ? op["y"] : old.y
    };
    nodes[id] = updated;
    return {
      ok: true,
      next,
      delta: { kind: "workflow", upserted: [updated], removed: [] },
      inverse: { kind: "workflow", upserted: [old], removed: [] }
    };
  }

  if (op.op === "deleteNode") {
    const id = String(op["id"] ?? "");
    const old = nodes[id];
    if (!old) {
      return { ok: false, message: `Node ${id} does not exist` };
    }
    delete nodes[id];
    return {
      ok: true,
      next,
      delta: { kind: "workflow", upserted: [], removed: [id] },
      inverse: { kind: "workflow", upserted: [old], removed: [] }
    };
  }

  return { ok: false, message: `Unknown op ${op.op}` };
}

function applyBatchPure(
  doc: GraphDoc,
  ops: readonly DocumentOperation[],
  idSeed: string
):
  | { ok: true; next: GraphDoc; delta: GraphDelta; inverse: GraphDelta; idMap?: Record<string, string> }
  | { ok: false; message: string; failedIndex: number } {
  let current = doc;
  const idMap: Record<string, string> = {};
  for (let i = 0; i < ops.length; i++) {
    const res = applyOpPure(current, ops[i], idSeed, i);
    if (!res.ok) {
      return { ok: false, message: res.message, failedIndex: i };
    }
    current = res.next;
    if (res.idMap) {
      for (const [k, v] of Object.entries(res.idMap)) {
        idMap[ops.length === 1 ? k : `${k}_${i}`] = v;
      }
    }
  }
  const delta = diffDocs(doc, current) ?? { kind: "workflow", upserted: [], removed: [] };
  const inverse = diffDocs(current, doc) ?? { kind: "workflow", upserted: [], removed: [] };
  return {
    ok: true,
    next: current,
    delta,
    inverse,
    ...(Object.keys(idMap).length > 0 && { idMap })
  };
}

function createGraphEvaluator(): DocumentCoreEvaluator {
  return {
    supportsKind: (kind: LiveDocumentKind) => kind === "workflow",
    applyOp({ document, op, idSeed, batchOpIndex = 0 }) {
      const res = applyOpPure(document as GraphDoc, op, idSeed, batchOpIndex);
      if (!res.ok) {
        return { ok: false, errorCode: "validation", message: res.message };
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
    applyBatch({ document, ops, idSeed }) {
      const res = applyBatchPure(document as GraphDoc, ops, idSeed);
      if (!res.ok) {
        return {
          ok: false,
          errorCode: "validation",
          message: res.message,
          failedIndex: res.failedIndex
        };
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
    applyUndoPayload({ document, payload }) {
      const delta = JSON.parse(payload) as GraphDelta;
      const { next } = applyDeltaPure(document as GraphDoc, delta);
      return {
        ok: true,
        nextDocument: next,
        nextDocumentJson: JSON.stringify(next),
        delta
      };
    },
    composeForwardPayload({ earlierForwardPayload, nextForwardPayload }) {
      // Compose deltas by replaying sequentially onto a virtual base or storing merged upserts.
      const a = JSON.parse(earlierForwardPayload) as GraphDelta;
      const b = JSON.parse(nextForwardPayload) as GraphDelta;
      const upsertedMap = new Map<string, GraphNode>();
      const removedSet = new Set<string>(a.removed);
      for (const n of a.upserted) {
        upsertedMap.set(n.id, n);
        removedSet.delete(n.id);
      }
      for (const id of b.removed) {
        upsertedMap.delete(id);
        removedSet.add(id);
      }
      for (const n of b.upserted) {
        upsertedMap.set(n.id, n);
        removedSet.delete(n.id);
      }
      return JSON.stringify({
        kind: "workflow",
        upserted: [...upsertedMap.values()],
        removed: [...removedSet]
      });
    }
  };
}

class TestGraphHandle implements OptimisticDocumentHandle<GraphDoc> {
  private confirmedDoc: GraphDoc;
  private optimisticDoc: GraphDoc;
  private postInFlightRoot: GraphDoc | null = null;
  private replayPrevOptimistic: GraphDoc | null = null;
  disposeCount = 0;
  promoteCount = 0;

  constructor(initial: GraphDoc) {
    this.confirmedDoc = cloneDoc(initial);
    this.optimisticDoc = cloneDoc(initial);
  }

  get disposed(): boolean {
    return this.disposeCount > 0;
  }

  getConfirmedDoc(): GraphDoc {
    return cloneDoc(this.confirmedDoc);
  }

  getOptimisticDoc(): GraphDoc {
    return cloneDoc(this.optimisticDoc);
  }

  resetConfirmed(doc: GraphDoc): void {
    this.confirmedDoc = cloneDoc(doc);
    this.optimisticDoc = cloneDoc(doc);
    this.postInFlightRoot = null;
  }

  applyConfirmedDelta(delta: DocumentDelta): { inverseDelta?: DocumentDelta } {
    const { next, inverse } = applyDeltaPure(this.confirmedDoc, delta);
    this.confirmedDoc = next;
    this.postInFlightRoot = null;
    return { inverseDelta: inverse };
  }

  promotePostInFlightToConfirmed(spec: OptimisticInFlightSpec): { inverseDelta?: DocumentDelta } {
    this.promoteCount += 1;
    if (this.postInFlightRoot) {
      const inverseDelta = diffDocs(this.postInFlightRoot, this.confirmedDoc);
      this.confirmedDoc = cloneDoc(this.postInFlightRoot);
      this.postInFlightRoot = null;
      return { inverseDelta };
    }
    const prev = this.confirmedDoc;
    if (spec.kind === "op" && spec.op && spec.idSeed) {
      const res = applyOpPure(this.confirmedDoc, spec.op, spec.idSeed, 0);
      if (res.ok) {
        this.confirmedDoc = res.next;
        return { inverseDelta: res.inverse };
      }
    } else if (spec.kind === "batch" && spec.ops && spec.idSeed) {
      const res = applyBatchPure(this.confirmedDoc, spec.ops, spec.idSeed);
      if (res.ok) {
        this.confirmedDoc = res.next;
        return { inverseDelta: res.inverse };
      }
    } else if (spec.deltas) {
      let cur = this.confirmedDoc;
      for (const delta of spec.deltas) {
        cur = applyDeltaPure(cur, delta).next;
      }
      this.confirmedDoc = cur;
      return { inverseDelta: diffDocs(cur, prev) };
    }
    return {};
  }

  applyOptimisticMutation(args: {
    readonly kind: "op" | "batch";
    readonly op?: DocumentOperation;
    readonly ops?: readonly DocumentOperation[];
    readonly idSeed: string;
  }): OptimisticHandleApplyResult {
    if (args.kind === "op" && args.op) {
      const res = applyOpPure(this.optimisticDoc, args.op, args.idSeed, 0);
      if (!res.ok) {
        return { ok: false, code: "validation", message: res.message };
      }
      this.optimisticDoc = res.next;
      return {
        ok: true,
        changed: true,
        delta: res.delta,
        inverseDelta: res.inverse,
        idMap: res.idMap
      };
    }
    if (args.kind === "batch" && args.ops) {
      const res = applyBatchPure(this.optimisticDoc, args.ops, args.idSeed);
      if (!res.ok) {
        return {
          ok: false,
          code: "validation",
          message: res.message,
          failedIndex: res.failedIndex
        };
      }
      this.optimisticDoc = res.next;
      return {
        ok: true,
        changed: true,
        delta: res.delta,
        inverseDelta: res.inverse,
        idMap: res.idMap
      };
    }
    return { ok: false, code: "validation", message: "Invalid mutation" };
  }

  applyOptimisticDelta(delta: DocumentDelta): OptimisticHandleApplyResult {
    const { next, inverse } = applyDeltaPure(this.optimisticDoc, delta);
    this.optimisticDoc = next;
    return {
      ok: true,
      changed: true,
      delta,
      inverseDelta: inverse
    };
  }

  beginReplayFromConfirmed(): void {
    this.replayPrevOptimistic = cloneDoc(this.optimisticDoc);
    this.optimisticDoc = cloneDoc(this.confirmedDoc);
    this.postInFlightRoot = null;
  }

  markPostInFlightRoot(): void {
    this.postInFlightRoot = cloneDoc(this.optimisticDoc);
  }

  finishReplay(): DocumentDelta | undefined {
    const prev = this.replayPrevOptimistic ?? this.confirmedDoc;
    this.replayPrevOptimistic = null;
    return diffDocs(prev, this.optimisticDoc);
  }

  dispose(): void {
    this.disposeCount += 1;
  }
}

function makeHexIdGenerator(prefix = "a"): () => string {
  let n = 1;
  return () => {
    const hex = (n++).toString(16).padStart(31, "0");
    return `${prefix}${hex}`;
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createHarness(options: {
  initialDoc?: GraphDoc;
  rttMs?: number;
  now?: () => number;
  autoBroadcastWs?: boolean;
  wrapBackend?: (inner: WorkspaceDocumentBackend) => DocumentBackend;
} = {}) {
  const initialDoc: GraphDoc = options.initialDoc ?? {
    nodes: {
      n1: { id: "n1", label: "Start", x: 0, y: 0 },
      n2: { id: "n2", label: "Second", x: 100, y: 0 }
    }
  };
  let nowVal = 1_700_000_000_000;
  const now = options.now ?? (() => nowVal);
  const persistence = new InMemoryDocumentPersistence({ now });
  persistence.seedDocument({
    id: "wf-live",
    kind: "workflow",
    userId: "alice",
    projectId: "p1",
    revision: 0,
    updatedAt: new Date(now()).toISOString(),
    schemaVersion: 1,
    document: cloneDoc(initialDoc)
  });

  const busListeners: Array<(ev: DocumentChangeEvent) => void> = [];
  const innerBackend = new WorkspaceDocumentBackend({
    persistence,
    evaluator: createGraphEvaluator(),
    hooks: {
      canRead: async () => true,
      mayEdit: async () => true,
      lockDocumentRow: async () => {},
      lockAccessEpochs: async () => {},
      publishChangeEvent(event) {
        if (options.autoBroadcastWs !== false) {
          for (const listener of busListeners) {
            listener(event);
          }
        }
      }
    }
  });

  let activeRpcs = 0;
  let maxConcurrentRpcs = 0;
  const rpcLog: Array<{ method: string; req: unknown }> = [];
  const rttMs = options.rttMs ?? 0;

  const baseBackend: DocumentBackend = {
    async getSnapshot(req) {
      rpcLog.push({ method: "getSnapshot", req });
      if (rttMs > 0) await delay(rttMs);
      return innerBackend.getSnapshot(req);
    },
    async getDeltasSince(req) {
      rpcLog.push({ method: "getDeltasSince", req });
      if (rttMs > 0) await delay(rttMs);
      return innerBackend.getDeltasSince(req);
    },
    async applyOp(req) {
      rpcLog.push({ method: "applyOp", req });
      activeRpcs += 1;
      maxConcurrentRpcs = Math.max(maxConcurrentRpcs, activeRpcs);
      try {
        if (rttMs > 0) await delay(rttMs);
        return await innerBackend.applyOp(req);
      } finally {
        activeRpcs -= 1;
      }
    },
    async applyBatch(req) {
      rpcLog.push({ method: "applyBatch", req });
      activeRpcs += 1;
      maxConcurrentRpcs = Math.max(maxConcurrentRpcs, activeRpcs);
      try {
        if (rttMs > 0) await delay(rttMs);
        return await innerBackend.applyBatch(req);
      } finally {
        activeRpcs -= 1;
      }
    },
    commitPatch: (req) => innerBackend.commitPatch(req),
    async undo(req) {
      rpcLog.push({ method: "undo", req });
      activeRpcs += 1;
      maxConcurrentRpcs = Math.max(maxConcurrentRpcs, activeRpcs);
      try {
        if (rttMs > 0) await delay(rttMs);
        return await innerBackend.undo(req);
      } finally {
        activeRpcs -= 1;
      }
    },
    async redo(req) {
      rpcLog.push({ method: "redo", req });
      activeRpcs += 1;
      maxConcurrentRpcs = Math.max(maxConcurrentRpcs, activeRpcs);
      try {
        if (rttMs > 0) await delay(rttMs);
        return await innerBackend.redo(req);
      } finally {
        activeRpcs -= 1;
      }
    },
    checkpoint: (req) => innerBackend.checkpoint(req),
    emitUiHint: (req) => innerBackend.emitUiHint(req),
    saveLegacy: (req) => innerBackend.saveLegacy(req)
  };

  const backend = options.wrapBackend ? options.wrapBackend(innerBackend) : baseBackend;
  const handle = new TestGraphHandle(initialDoc);
  const deltas: DocumentDelta[] = [];
  const conflicts: OptimisticConflictNotice[] = [];
  const crossUserPrompts: CrossUserUndoPrompt[] = [];

  const session = new OptimisticDocumentSession<GraphDoc>({
    backend,
    handle,
    kind: "workflow",
    id: "wf-live",
    userId: "alice",
    editingInstance: "tab-alice",
    initialRevision: 0,
    initialHistory: EMPTY_DOCUMENT_HISTORY_SUMMARY,
    now,
    generateId: makeHexIdGenerator("a"),
    retryBaseDelayMs: 5,
    onDelta: (d) => deltas.push(d),
    onConflict: (c) => conflicts.push(c),
    onCrossUserUndoRequired: (p) => crossUserPrompts.push(p)
  });

  busListeners.push((ev) => session.handleChangeEvent(ev));

  return {
    session,
    handle,
    innerBackend,
    persistence,
    rpcLog,
    deltas,
    conflicts,
    crossUserPrompts,
    advanceClock: (ms: number) => {
      nowVal += ms;
    },
    getMaxConcurrentRpcs: () => maxConcurrentRpcs
  };
}

describe("OptimisticDocumentSession (D2 §3 & Testing Decisions §3)", () => {
  it("applies burst discrete edits in 0 ms over simulated 40 ms RTT, maintains single in-flight RPC, never collapses ungrouped edits, and converges byte-identically", async () => {
    const h = createHarness({ rttMs: 40, autoBroadcastWs: false });

    // Burst 4 distinct ungrouped discrete edits back-to-back in 0 ms!
    const r1 = h.session.applyOp({ op: { op: "moveNode", id: "n1", x: 10, y: 0 }, label: "Move 1" });
    const r2 = h.session.applyOp({ op: { op: "moveNode", id: "n1", x: 20, y: 0 }, label: "Move 2" });
    const r3 = h.session.applyOp({ op: { op: "renameNode", id: "n2", label: "Renamed" }, label: "Rename" });
    const r4 = h.session.applyOp({ op: { op: "addNode", label: "Third" }, label: "Add Third" });

    expect(r1.ok && r2.ok && r3.ok && r4.ok).toBe(true);
    // 0 ms optimistic state already reflects all 4 edits before any RPC returns!
    expect(h.session.getOptimisticDoc().nodes["n1"].x).toBe(20);
    expect(h.session.getOptimisticDoc().nodes["n2"].label).toBe("Renamed");
    expect(Object.keys(h.session.getOptimisticDoc().nodes)).toHaveLength(3);
    expect(h.session.getStateSnapshot().hasInFlight).toBe(true);
    expect(h.session.getStateSnapshot().pendingCount).toBe(3);

    await h.session.flush();

    // Single in-flight invariant + zero 409 conflicts + preserved undo depth (4 separate steps).
    expect(h.getMaxConcurrentRpcs()).toBe(1);
    expect(h.conflicts).toHaveLength(0);
    expect(h.rpcLog.filter((r) => r.method === "applyOp")).toHaveLength(4);
    expect(h.rpcLog.filter((r) => r.method === "applyBatch")).toHaveLength(0);

    const serverSnap = await h.innerBackend.getSnapshot<GraphDoc>({
      userId: "alice",
      kind: "workflow",
      id: "wf-live"
    });
    expect(serverSnap.revision).toBe(4);
    expect(serverSnap.history.undoDepth).toBe(4);
    expect(h.session.getConfirmedRevision()).toBe(4);
    expect(h.session.getConfirmedDoc()).toEqual(serverSnap.document);
    expect(h.session.getOptimisticDoc()).toEqual(serverSnap.document);
  });

  it("coalesces consecutive pending ops sharing (groupId, <= 500 ms) into applyBatch while preserving non-matching/expired edits", async () => {
    const h = createHarness({ rttMs: 40, autoBroadcastWs: false });

    // First op goes inFlight immediately.
    h.session.applyOp({ op: { op: "renameNode", id: "n1", label: "S1" }, groupId: "g1", label: "Type" });
    // Next three pending ops share groupId "g1" within 500 ms -> coalesce into 1 pending batch.
    h.advanceClock(100);
    const c1 = h.session.applyOp({ op: { op: "renameNode", id: "n1", label: "S2" }, groupId: "g1", label: "Type" });
    h.advanceClock(100);
    const c2 = h.session.applyOp({ op: { op: "renameNode", id: "n1", label: "S3" }, groupId: "g1", label: "Type" });
    h.advanceClock(100);
    const c3 = h.session.applyOp({ op: { op: "renameNode", id: "n1", label: "S4" }, groupId: "g1", label: "Type" });

    // > 500 ms gap breaks coalescing into a separate pending op.
    h.advanceClock(600);
    const separate = h.session.applyOp({ op: { op: "renameNode", id: "n1", label: "S5" }, groupId: "g1", label: "Type later" });

    expect(c1.ok && !c1.coalesced).toBe(true);
    expect(c2.ok && c2.coalesced).toBe(true);
    expect(c3.ok && c3.coalesced).toBe(true);
    expect(separate.ok && !separate.coalesced).toBe(true);
    expect(h.session.getStateSnapshot().pendingCount).toBe(2);

    await h.session.flush();
    expect(h.rpcLog.map((r) => r.method)).toEqual(["applyOp", "applyBatch", "applyOp"]);
    expect(h.session.getConfirmedDoc().nodes["n1"].label).toBe("S5");
  });

  it("preserves immutable idSeed across 409 CONFLICT mutationId rotation so pipelined pending ops referencing minted IDs converge identically", async () => {
    let conflictInjected = false;
    const sentApplyOps: Array<{ mutationId: string; idSeed?: string; op: DocumentOperation }> = [];

    const h = createHarness({
      autoBroadcastWs: false,
      wrapBackend: (inner) => ({
        getSnapshot: (req) => inner.getSnapshot(req),
        getDeltasSince: (req) => inner.getDeltasSince(req),
        async applyOp(req) {
          sentApplyOps.push({ mutationId: req.mutationId, idSeed: req.idSeed, op: req.op });
          await delay(35);
          if (!conflictInjected && req.op.op === "paste") {
            conflictInjected = true;
            // Collaborator commits a concurrent non-conflicting edit at revision 0 -> 1.
            await inner.applyOp({
              userId: "bob",
              kind: "workflow",
              id: "wf-live",
              op: { op: "moveNode", id: "n2", x: 500, y: 200 },
              expectedRevision: 0,
              mutationId: "b".repeat(32),
              editingInstance: "tab-bob"
            });
          }
          return inner.applyOp(req);
        },
        applyBatch: (req) => inner.applyBatch(req),
        commitPatch: (req) => inner.commitPatch(req),
        undo: (req) => inner.undo(req),
        redo: (req) => inner.redo(req),
        checkpoint: (req) => inner.checkpoint(req),
        emitUiHint: (req) => inner.emitUiHint(req),
        saveLegacy: (req) => inner.saveLegacy(req)
      })
    });

    // Pipelined paste (mints deterministic ID from idSeed) followed immediately by rename of minted ID!
    const pasted = h.session.applyOp({
      op: { op: "paste", label: "Pasted" },
      label: "Paste"
    });
    expect(pasted.ok).toBe(true);
    if (!pasted.ok) return;
    const mintedId = pasted.idMap!["node"];
    expect(mintedId).toBe(deriveDeterministicDocumentId(pasted.idSeed, 0, 0));

    const renamed = h.session.applyOp({
      op: { op: "renameNode", id: mintedId, label: "Pasted & Renamed" },
      label: "Rename pasted"
    });
    expect(renamed.ok).toBe(true);

    await h.session.flush();

    // Verify paste was sent twice (first hit 409, second rotated mutationId while keeping idSeed identical!).
    const pasteAttempts = sentApplyOps.filter((call) => call.op.op === "paste");
    expect(pasteAttempts).toHaveLength(2);
    expect(pasteAttempts[0].mutationId).not.toBe(pasteAttempts[1].mutationId);
    expect(pasteAttempts[0].idSeed).toBe(pasted.idSeed);
    expect(pasteAttempts[1].idSeed).toBe(pasted.idSeed);

    // Final server & client docs match byte-for-byte with the minted ID renamed and Bob's move preserved!
    const snap = await h.innerBackend.getSnapshot<GraphDoc>({
      userId: "alice",
      kind: "workflow",
      id: "wf-live"
    });
    expect(snap.revision).toBe(3);
    expect(snap.document.nodes[mintedId].label).toBe("Pasted & Renamed");
    expect(snap.document.nodes["n2"].x).toBe(500);
    expect(h.session.getConfirmedDoc()).toEqual(snap.document);
    expect(h.session.getOptimisticDoc()).toEqual(snap.document);
    expect(h.conflicts).toHaveLength(0);
  });

  it("handles early WS self-echo (settledByFeed = true) followed by a remote delta before HTTP resolves without double-applying inFlight", async () => {
    let releaseFirstHttp!: () => void;
    const firstHttpGate = new Promise<void>((resolve) => {
      releaseFirstHttp = resolve;
    });
    let firstOutcome!: DocumentMutationOutcome;

    const h = createHarness({
      autoBroadcastWs: false,
      wrapBackend: (inner) => ({
        getSnapshot: (req) => inner.getSnapshot(req),
        getDeltasSince: (req) => inner.getDeltasSince(req),
        async applyOp(req) {
          const outcome = await inner.applyOp(req);
          if (req.op.op === "renameNode" && req.op["label"] === "FromAlice") {
            firstOutcome = outcome;
            await firstHttpGate;
          }
          return outcome;
        },
        applyBatch: (req) => inner.applyBatch(req),
        commitPatch: (req) => inner.commitPatch(req),
        undo: (req) => inner.undo(req),
        redo: (req) => inner.redo(req),
        checkpoint: (req) => inner.checkpoint(req),
        emitUiHint: (req) => inner.emitUiHint(req),
        saveLegacy: (req) => inner.saveLegacy(req)
      })
    });

    // Alice edits n1 -> inFlight HTTP is held open at firstHttpGate.
    const r1 = h.session.applyOp({ op: { op: "renameNode", id: "n1", label: "FromAlice" } });
    // Alice queues a second pending edit on n2 while r1 is in flight.
    const r2 = h.session.applyOp({ op: { op: "moveNode", id: "n2", x: 333, y: 0 } });
    expect(r1.ok && r2.ok).toBe(true);
    if (!r1.ok) return;

    // Wait a tick for inner.applyOp to commit rev 1 on server.
    await delay(10);

    // 1. Early WS self-echo arrives BEFORE HTTP resolves!
    h.session.handleChangeEvent({
      kind: "workflow",
      id: "wf-live",
      baseRevision: 0,
      revision: 1,
      transitionType: "apply",
      mutationId: r1.mutationId,
      writerInstance: "tab-alice",
      delta: firstOutcome.delta,
      history: firstOutcome.history
    });
    expect(h.session.getStateSnapshot().inFlightSettledByFeed).toBe(true);
    expect(h.session.getConfirmedRevision()).toBe(1);

    // 2. Remote collaborator commits rev 2 and WS event arrives BEFORE Alice's rev-1 HTTP resolves!
    const bobRev2 = await h.innerBackend.applyOp({
      userId: "bob",
      kind: "workflow",
      id: "wf-live",
      op: { op: "renameNode", id: "n1", label: "BobOverwroteAlice" },
      expectedRevision: 1,
      mutationId: "c".repeat(32),
      editingInstance: "tab-bob"
    });
    h.session.handleChangeEvent({
      kind: "workflow",
      id: "wf-live",
      baseRevision: 1,
      revision: 2,
      transitionType: "apply",
      mutationId: "c".repeat(32),
      writerInstance: "tab-bob",
      delta: bobRev2.delta,
      history: bobRev2.history
    });

    // Critical check: inFlight (FromAlice) MUST NOT have been replayed over BobOverwroteAlice!
    expect(h.session.getConfirmedRevision()).toBe(2);
    expect(h.session.getOptimisticDoc().nodes["n1"].label).toBe("BobOverwroteAlice");
    expect(h.session.getOptimisticDoc().nodes["n2"].x).toBe(333);

    // 3. Release Alice's rev-1 HTTP response -> clears inFlight, dispatches pending r2 at expectedRevision = 2!
    releaseFirstHttp();
    await h.session.flush();

    expect(h.session.getConfirmedRevision()).toBe(3);
    expect(h.session.getConfirmedDoc().nodes["n1"].label).toBe("BobOverwroteAlice");
    expect(h.session.getConfirmedDoc().nodes["n2"].x).toBe(333);

    // 4. Duplicate late self-echo is ignored idempotently.
    h.session.handleChangeEvent({
      kind: "workflow",
      id: "wf-live",
      baseRevision: 0,
      revision: 1,
      mutationId: r1.mutationId,
      delta: firstOutcome.delta
    });
    expect(h.session.getConfirmedRevision()).toBe(3);
  });

  it("promotes local post-inFlight root on outcome.deltaOmitted === true (zero extra round-trip) and uses catch-up when rebasedFrom is set", async () => {
    let getSnapshotCalls = 0;
    let getDeltasCalls = 0;
    let forceRebasedFrom: number | undefined;

    const h = createHarness({
      autoBroadcastWs: false,
      wrapBackend: (inner) => ({
        async getSnapshot(req) {
          getSnapshotCalls += 1;
          return inner.getSnapshot(req);
        },
        async getDeltasSince(req) {
          getDeltasCalls += 1;
          return inner.getDeltasSince(req);
        },
        async applyOp(req) {
          const outcome = await inner.applyOp(req);
          return {
            ...outcome,
            delta: undefined,
            deltaOmitted: true,
            ...(forceRebasedFrom !== undefined && { rebasedFrom: forceRebasedFrom })
          };
        },
        applyBatch: (req) => inner.applyBatch(req),
        commitPatch: (req) => inner.commitPatch(req),
        undo: (req) => inner.undo(req),
        redo: (req) => inner.redo(req),
        checkpoint: (req) => inner.checkpoint(req),
        emitUiHint: (req) => inner.emitUiHint(req),
        saveLegacy: (req) => inner.saveLegacy(req)
      })
    });

    // Normal deltaOmitted confirmation promotes local post-inFlight root with ZERO catch-up calls.
    h.session.applyOp({ op: { op: "renameNode", id: "n1", label: "Promoted" } });
    await h.session.flush();
    expect(h.handle.promoteCount).toBe(1);
    expect(getSnapshotCalls).toBe(0);
    expect(getDeltasCalls).toBe(0);
    expect(h.session.getConfirmedDoc().nodes["n1"].label).toBe("Promoted");

    // When rebasedFrom is present with deltaOmitted, session triggers catch-up cleanly.
    forceRebasedFrom = 0;
    h.session.applyOp({ op: { op: "renameNode", id: "n2", label: "RebasedOmitted" } });
    await h.session.flush();
    expect(getDeltasCalls).toBe(1);
    expect(h.session.getConfirmedRevision()).toBe(2);
    expect(h.session.getConfirmedDoc().nodes["n2"].label).toBe("RebasedOmitted");
  });

  it("buffers live WS events in single-flight catchUpBuffer during async getDeltasSince/getSnapshot and drains strictly for revision > catchUpRevision", async () => {
    let releaseCatchUp!: () => void;
    const catchUpGate = new Promise<void>((resolve) => {
      releaseCatchUp = resolve;
    });
    let catchUpCalls = 0;

    const h = createHarness({
      autoBroadcastWs: false,
      wrapBackend: (inner) => ({
        getSnapshot: (req) => inner.getSnapshot(req),
        async getDeltasSince(req) {
          catchUpCalls += 1;
          await catchUpGate;
          return inner.getDeltasSince(req);
        },
        applyOp: (req) => inner.applyOp(req),
        applyBatch: (req) => inner.applyBatch(req),
        commitPatch: (req) => inner.commitPatch(req),
        undo: (req) => inner.undo(req),
        redo: (req) => inner.redo(req),
        checkpoint: (req) => inner.checkpoint(req),
        emitUiHint: (req) => inner.emitUiHint(req),
        saveLegacy: (req) => inner.saveLegacy(req)
      })
    });

    // Server advances remotely to rev 1 and rev 2.
    const r1 = await h.innerBackend.applyOp({
      userId: "bob",
      kind: "workflow",
      id: "wf-live",
      op: { op: "renameNode", id: "n1", label: "Rev1" },
      expectedRevision: 0,
      mutationId: "d".repeat(32)
    });
    const r2 = await h.innerBackend.applyOp({
      userId: "bob",
      kind: "workflow",
      id: "wf-live",
      op: { op: "renameNode", id: "n1", label: "Rev2" },
      expectedRevision: 1,
      mutationId: "e".repeat(32)
    });

    // Deliver rev 2 directly (gap from 0 -> 2) to trigger single-flight catch-up!
    h.session.handleChangeEvent({
      kind: "workflow",
      id: "wf-live",
      baseRevision: 1,
      revision: 2,
      mutationId: "e".repeat(32),
      delta: r2.delta,
      history: r2.history
    });
    expect(h.session.getStateSnapshot().catchUpActive).toBe(true);

    // While catch-up is in flight, rev 3 commits on server and BOTH stale rev 1 and fresh rev 3 arrive via WS!
    const r3 = await h.innerBackend.applyOp({
      userId: "bob",
      kind: "workflow",
      id: "wf-live",
      op: { op: "moveNode", id: "n2", x: 777, y: 0 },
      expectedRevision: 2,
      mutationId: "f".repeat(32)
    });
    h.session.handleChangeEvent({
      kind: "workflow",
      id: "wf-live",
      baseRevision: 0,
      revision: 1,
      mutationId: "d".repeat(32),
      delta: r1.delta,
      history: r1.history
    });
    h.session.handleChangeEvent({
      kind: "workflow",
      id: "wf-live",
      baseRevision: 2,
      revision: 3,
      mutationId: "f".repeat(32),
      delta: r3.delta,
      history: r3.history
    });
    expect(h.session.getStateSnapshot().catchUpBufferLength).toBe(2);
    expect(catchUpCalls).toBe(1);

    releaseCatchUp();
    await h.session.flush();

    expect(catchUpCalls).toBe(1);
    expect(h.session.getConfirmedRevision()).toBe(3);
    expect(h.session.getConfirmedDoc().nodes["n1"].label).toBe("Rev2");
    expect(h.session.getConfirmedDoc().nodes["n2"].x).toBe(777);
  });

  it("drops only genuinely conflicting ops and any queued undo bound to a failed/dropped inFlight mutation", async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const h = createHarness({
      autoBroadcastWs: false,
      wrapBackend: (inner) => ({
        getSnapshot: (req) => inner.getSnapshot(req),
        getDeltasSince: (req) => inner.getDeltasSince(req),
        async applyOp(req) {
          if (req.op.op === "renameNode" && req.op["id"] === "n1") {
            await firstGate;
          }
          return inner.applyOp(req);
        },
        applyBatch: (req) => inner.applyBatch(req),
        commitPatch: (req) => inner.commitPatch(req),
        undo: (req) => inner.undo(req),
        redo: (req) => inner.redo(req),
        checkpoint: (req) => inner.checkpoint(req),
        emitUiHint: (req) => inner.emitUiHint(req),
        saveLegacy: (req) => inner.saveLegacy(req)
      })
    });

    // Establish rev 1 on n2 first so we can verify a dropped bound undo does NOT accidentally undo rev 1!
    h.session.applyOp({ op: { op: "moveNode", id: "n2", x: 222, y: 0 }, label: "Move n2" });
    await h.session.flush();
    expect(h.session.getConfirmedRevision()).toBe(1);

    // Alice edits n1 (inFlight, paused), presses Cmd+Z (enqueues bound undo for inFlight!),
    // and then also queues a valid edit on n2.
    h.session.applyOp({ op: { op: "renameNode", id: "n1", label: "Edit n1" }, label: "Edit n1" });
    const undoRes = h.session.undo();
    expect(undoRes.mode).toBe("optimistic_undo_in_flight");
    h.session.applyOp({ op: { op: "renameNode", id: "n2", label: "Valid n2 edit" }, label: "Rename n2" });

    // Concurrently, Bob deletes n1 on the server at rev 1 -> 2!
    await h.innerBackend.applyOp({
      userId: "bob",
      kind: "workflow",
      id: "wf-live",
      op: { op: "deleteNode", id: "n1" },
      expectedRevision: 1,
      mutationId: "9".repeat(32)
    });

    // Release Alice's inFlight edit on n1 -> 409 CONFLICT -> catches up -> n1 is deleted so inFlight drops,
    // bound undo drops WITH inFlight (never undoing rev 1!), and valid edit on n2 commits!
    releaseFirst();
    await h.session.flush();

    expect(h.session.getConfirmedDoc().nodes["n1"]).toBeUndefined();
    expect(h.session.getConfirmedDoc().nodes["n2"].x).toBe(222); // rev 1 NOT reverted!
    expect(h.session.getConfirmedDoc().nodes["n2"].label).toBe("Valid n2 edit");
    expect(h.conflicts.some((c) => c.reason === "dropped_bound_undo")).toBe(true);
    expect(h.conflicts.some((c) => c.reason === "revision_conflict")).toBe(true);
  });

  it("supports virtual undo/redo cursor: 0-RPC cancel of unsent pending edit, split groupId burst undo, 0-RPC cancel of unsent undo on Cmd+Shift+Z, and live remote inverseDelta preview", async () => {
    let releaseFirst!: () => void;
    let firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const undoRpcCalls: unknown[] = [];

    const h = createHarness({
      autoBroadcastWs: false,
      wrapBackend: (inner) => ({
        getSnapshot: (req) => inner.getSnapshot(req),
        getDeltasSince: (req) => inner.getDeltasSince(req),
        async applyOp(req) {
          if (req.op["hold"] === true) {
            await firstGate;
          }
          return inner.applyOp(req);
        },
        applyBatch: (req) => inner.applyBatch(req),
        commitPatch: (req) => inner.commitPatch(req),
        async undo(req) {
          undoRpcCalls.push(req);
          return inner.undo(req);
        },
        redo: (req) => inner.redo(req),
        checkpoint: (req) => inner.checkpoint(req),
        emitUiHint: (req) => inner.emitUiHint(req),
        saveLegacy: (req) => inner.saveLegacy(req)
      })
    });

    // A. Cancel unrelated unsent pending edit with 0 RPCs, then redo restores it.
    h.session.applyOp({ op: { op: "renameNode", id: "n1", label: "Step1", hold: true }, label: "Step 1" });
    h.session.applyOp({ op: { op: "renameNode", id: "n2", label: "PendingOnly" }, label: "Step 2" });
    expect(h.session.getOptimisticDoc().nodes["n2"].label).toBe("PendingOnly");

    const cancelPending = h.session.undo();
    expect(cancelPending.mode).toBe("cancelled_pending");
    expect(cancelPending.rpcsQueued).toBe(0);
    expect(h.session.getOptimisticDoc().nodes["n2"].label).toBe("Second");
    expect(h.session.getStateSnapshot().pendingCount).toBe(0);
    expect(h.session.getStateSnapshot().localRedoBufferDepth).toBe(1);

    // B. Now press Cmd+Z again -> queues optimistic undo of inFlight; immediately press Cmd+Shift+Z -> cancels unsent undo with 0 RPCs!
    const undoFlight = h.session.undo();
    expect(undoFlight.mode).toBe("optimistic_undo_in_flight");
    expect(h.session.getOptimisticDoc().nodes["n1"].label).toBe("Start");

    const cancelUndo = h.session.redo();
    expect(cancelUndo.mode).toBe("cancelled_pending_undo");
    expect(cancelUndo.rpcsQueued).toBe(0);
    expect(h.session.getOptimisticDoc().nodes["n1"].label).toBe("Step1");
    expect(h.session.getStateSnapshot().pendingCount).toBe(0);

    releaseFirst();
    await h.session.flush();
    expect(undoRpcCalls).toHaveLength(0);
    expect(h.session.getConfirmedDoc().nodes["n1"].label).toBe("Step1");

    // C. Split groupId burst spanning inFlight + pending[0]: ONE Cmd+Z reverts BOTH halves in 0 ms!
    firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    h.session.applyOp({
      op: { op: "renameNode", id: "n1", label: "Burst-1", hold: true },
      groupId: "typing:n1",
      label: "Typing burst"
    });
    h.advanceClock(100);
    h.session.applyOp({
      op: { op: "renameNode", id: "n1", label: "Burst-2" },
      groupId: "typing:n1",
      label: "Typing burst"
    });
    expect(h.session.getOptimisticDoc().nodes["n1"].label).toBe("Burst-2");

    const splitUndo = h.session.undo();
    expect(splitUndo.mode).toBe("split_group_undo");
    expect(splitUndo.rpcsQueued).toBe(1);
    // Both Burst-2 AND Burst-1 are reverted immediately in 0 ms back to "Step1"!
    expect(h.session.getOptimisticDoc().nodes["n1"].label).toBe("Step1");

    releaseFirst();
    await h.session.flush();
    expect(undoRpcCalls).toHaveLength(1);
    expect(h.session.getConfirmedDoc().nodes["n1"].label).toBe("Step1");

    // D. Live remote/MCP agent edit arrives via WS -> handle computes inverseDelta -> 0 ms local Cmd+Z preview!
    const agentOutcome = await h.innerBackend.applyOp({
      userId: "alice",
      kind: "workflow",
      id: "wf-live",
      op: { op: "renameNode", id: "n2", label: "AgentEdited" },
      expectedRevision: h.session.getConfirmedRevision(),
      mutationId: "8".repeat(32),
      editingInstance: "mcp-agent",
      label: "Agent edit"
    });
    h.session.handleChangeEvent({
      kind: "workflow",
      id: "wf-live",
      baseRevision: agentOutcome.baseRevision,
      revision: agentOutcome.revision,
      transitionType: "apply",
      mutationId: "8".repeat(32),
      writerInstance: "mcp-agent",
      delta: agentOutcome.delta,
      history: agentOutcome.history
    });
    expect(h.session.getOptimisticDoc().nodes["n2"].label).toBe("AgentEdited");

    const undoAgent = h.session.undo();
    expect(undoAgent.mode).toBe("optimistic_undo_mirror");
    // 0 ms local preview immediately reverted the MCP agent's edit!
    expect(h.session.getOptimisticDoc().nodes["n2"].label).toBe("Second");
    await h.session.flush();
    expect(h.session.getConfirmedDoc().nodes["n2"].label).toBe("Second");
  });

  it("handles pre-open empty mirror undo, cross_user_undo_confirmation_required rollback + confirm, and undo_target_changed rollback", async () => {
    const h = createHarness({ autoBroadcastWs: false });

    // Pre-open edit authored by Bob directly on server before Alice opened the session.
    const bobEdit = await h.innerBackend.applyOp({
      userId: "bob",
      kind: "workflow",
      id: "wf-live",
      op: { op: "renameNode", id: "n1", label: "BobPreOpen" },
      expectedRevision: 0,
      mutationId: "7".repeat(32),
      label: "Bob edit"
    });

    // Open a fresh session starting at rev 1 with empty local mirror (pre-open history).
    const snap = await h.innerBackend.getSnapshot<GraphDoc>({
      userId: "alice",
      kind: "workflow",
      id: "wf-live"
    });
    const freshHandle = new TestGraphHandle(snap.document);
    const prompts: CrossUserUndoPrompt[] = [];
    const conflicts: OptimisticConflictNotice[] = [];
    const freshSession = new OptimisticDocumentSession<GraphDoc>({
      backend: h.innerBackend,
      handle: freshHandle,
      kind: "workflow",
      id: "wf-live",
      userId: "alice",
      editingInstance: "tab-alice-2",
      initialRevision: snap.revision,
      initialHistory: snap.history,
      generateId: makeHexIdGenerator("e"),
      onCrossUserUndoRequired: (p) => prompts.push(p),
      onConflict: (c) => conflicts.push(c)
    });

    // Pre-open undo runs in server_undo mode (no blind local preview) and hits CROSS_USER_UNDO_CONFIRMATION_REQUIRED.
    const attempt = freshSession.undo();
    expect(attempt.mode).toBe("server_undo");
    await freshSession.flush();
    expect(prompts).toHaveLength(1);
    expect(prompts[0].actorUserId).toBe("bob");
    expect(prompts[0].topUndoSeq).toBe(bobEdit.history.topUndoSeq);
    expect(freshSession.getOptimisticDoc().nodes["n1"].label).toBe("BobPreOpen");

    // Confirming re-submits with allowCrossUserUndo: true and reverts cleanly!
    prompts[0].confirm();
    await freshSession.flush();
    expect(freshSession.getConfirmedDoc().nodes["n1"].label).toBe("Start");
    expect(freshSession.getOptimisticDoc().nodes["n1"].label).toBe("Start");

    // Now test undo_target_changed rollback: Alice applies an edit, then Bob sneaks in a newer edit
    // before Alice's undo lands.
    freshSession.applyOp({ op: { op: "renameNode", id: "n2", label: "AliceEdit" }, label: "Alice edit" });
    await freshSession.flush();

    // Bob commits rev 4 without Alice having seen the WS event yet.
    await h.innerBackend.applyOp({
      userId: "bob",
      kind: "workflow",
      id: "wf-live",
      op: { op: "renameNode", id: "n2", label: "BobNewerEdit" },
      expectedRevision: freshSession.getConfirmedRevision(),
      mutationId: "6".repeat(32),
      label: "Bob newer"
    });

    // Alice presses Cmd+Z -> optimistic preview reverts AliceEdit, server rejects with 409,
    // session reconciles via catch-up and cancels the stale undo rather than reverting BobNewerEdit!
    freshSession.undo();
    await freshSession.flush();
    expect(freshSession.getConfirmedDoc().nodes["n2"].label).toBe("BobNewerEdit");
    expect(freshSession.getOptimisticDoc().nodes["n2"].label).toBe("BobNewerEdit");
    expect(conflicts.length).toBeGreaterThanOrEqual(1);
  });

  it("retries transient network failures with identical mutationId/idSeed and enforces queue caps & idempotent dispose()", async () => {
    let failCount = 0;
    const seenIds: Array<{ mutationId: string; idSeed?: string }> = [];

    const h = createHarness({
      autoBroadcastWs: false,
      wrapBackend: (inner) => ({
        getSnapshot: (req) => inner.getSnapshot(req),
        getDeltasSince: (req) => inner.getDeltasSince(req),
        async applyOp(req) {
          seenIds.push({ mutationId: req.mutationId, idSeed: req.idSeed });
          if (failCount < 1) {
            failCount += 1;
            // Simulate write committing on server right before network drops the reply!
            await inner.applyOp(req);
            throw new DocumentUnavailableError("Simulated network timeout");
          }
          return inner.applyOp(req);
        },
        applyBatch: (req) => inner.applyBatch(req),
        commitPatch: (req) => inner.commitPatch(req),
        undo: (req) => inner.undo(req),
        redo: (req) => inner.redo(req),
        checkpoint: (req) => inner.checkpoint(req),
        emitUiHint: (req) => inner.emitUiHint(req),
        saveLegacy: (req) => inner.saveLegacy(req)
      })
    });

    const applied = h.session.applyOp({ op: { op: "addNode", label: "TransientSafe" } });
    expect(applied.ok).toBe(true);
    const outcome = applied.ok ? await applied.settled : null;
    expect(seenIds).toHaveLength(2);
    expect(seenIds[0]).toEqual(seenIds[1]);
    expect(outcome?.replayed).toBe(true);
    expect(h.session.getConfirmedRevision()).toBe(1);

    // Queue cap enforcement (maxPendingOps & maxQueueBytes) + idempotent StrictMode dispose().
    let releaseHold!: () => void;
    const holdGate = new Promise<void>((resolve) => {
      releaseHold = resolve;
    });
    const capHandle = new TestGraphHandle({
      nodes: { n1: { id: "n1", label: "A", x: 0, y: 0 } }
    });
    const onDelta = vi.fn();
    const capSession = new OptimisticDocumentSession<GraphDoc>({
      backend: {
        ...h.innerBackend,
        async applyOp(req) {
          await holdGate;
          return h.innerBackend.applyOp(req);
        }
      },
      handle: capHandle,
      kind: "workflow",
      id: "wf-live",
      userId: "alice",
      editingInstance: "tab-cap",
      initialRevision: 1,
      initialHistory: EMPTY_DOCUMENT_HISTORY_SUMMARY,
      maxPendingOps: 2,
      maxQueueBytes: 4096,
      onDelta
    });

    // 1st goes inFlight, 2nd and 3rd fill pending (cap = 2), 4th throws queue_full.
    capSession.applyOp({ op: { op: "renameNode", id: "n1", label: "1" } });
    capSession.applyOp({ op: { op: "renameNode", id: "n1", label: "2" } });
    capSession.applyOp({ op: { op: "renameNode", id: "n1", label: "3" } });
    expect(() =>
      capSession.applyOp({ op: { op: "renameNode", id: "n1", label: "4" } })
    ).toThrow(DocumentQueueLimitError);

    // Byte cap enforcement.
    const byteSession = new OptimisticDocumentSession<GraphDoc>({
      backend: {
        ...h.innerBackend,
        async applyOp() {
          await holdGate;
          throw new DocumentValidationError("unused");
        }
      },
      handle: new TestGraphHandle({ nodes: { n1: { id: "n1", label: "A", x: 0, y: 0 } } }),
      kind: "workflow",
      id: "wf-live",
      userId: "alice",
      editingInstance: "tab-bytes",
      initialRevision: 1,
      initialHistory: EMPTY_DOCUMENT_HISTORY_SUMMARY,
      maxQueueBytes: 64
    });
    expect(() =>
      byteSession.applyOp({ op: { op: "renameNode", id: "n1", label: "x".repeat(200) } })
    ).toThrow(DocumentQueueLimitError);

    // Idempotent dispose() across React StrictMode double-unmount.
    const deltaCountBeforeDispose = onDelta.mock.calls.length;
    capSession.dispose();
    capSession.dispose();
    expect(capHandle.disposeCount).toBe(1);
    expect(capSession.getStateSnapshot().disposed).toBe(true);

    // Late WS event and late RPC completion after dispose are safely ignored.
    capSession.handleChangeEvent({
      kind: "workflow",
      id: "wf-live",
      baseRevision: 1,
      revision: 2,
      delta: { kind: "workflow", upserted: [], removed: [] }
    });
    releaseHold();
    await delay(10);
    expect(onDelta.mock.calls.length).toBe(deltaCountBeforeDispose);
    byteSession.dispose();
  });

  // ── Astra R1 regression tests (BE-19..23, BE-42..45) ────────────────────

  it("BE-19: catch-up invalidates server mirrors when multiple deltas lack per-entry history and keeps distinct entries when per-entry history is present", async () => {
    const h = createHarness({ autoBroadcastWs: false });

    const r1 = await h.innerBackend.applyOp({
      userId: "bob",
      kind: "workflow",
      id: "wf-live",
      op: { op: "renameNode", id: "n1", label: "Edit1" },
      expectedRevision: 0,
      mutationId: "1".repeat(32),
      label: "Edit 1"
    });
    const r2 = await h.innerBackend.applyOp({
      userId: "bob",
      kind: "workflow",
      id: "wf-live",
      op: { op: "renameNode", id: "n2", label: "Edit2" },
      expectedRevision: 1,
      mutationId: "2".repeat(32),
      label: "Edit 2"
    });

    // Deliver rev 2 (gap 0 -> 2) without per-entry history on deltas -> mirrors must invalidate, not merge.
    h.session.handleChangeEvent({
      kind: "workflow",
      id: "wf-live",
      baseRevision: 1,
      revision: 2,
      mutationId: "2".repeat(32),
      delta: r2.delta,
      history: r2.history
    });
    await h.session.flush();
    expect(h.session.getConfirmedRevision()).toBe(2);
    expect(h.session.getStateSnapshot().confirmedUndoMirrorDepth).toBe(0);
    expect(h.session.getHistorySummary().undoDepth).toBe(2);

    // Server undo removes only Edit 2, retaining Edit 1.
    const u = h.session.undo({ allowCrossUserUndo: true });
    expect(u.mode).toBe("server_undo");
    await h.session.flush();
    expect(h.session.getConfirmedDoc().nodes["n1"].label).toBe("Edit1");
    expect(h.session.getConfirmedDoc().nodes["n2"].label).toBe("Second");

    // Now test catch-up WITH per-entry history attached to each delta -> entries stay separate!
    const h2 = createHarness({
      autoBroadcastWs: false,
      wrapBackend: (inner) => ({
        getSnapshot: (req) => inner.getSnapshot(req),
        async getDeltasSince(req) {
          const res = await inner.getDeltasSince(req);
          return {
            ...res,
            deltas: res.deltas.map((d) => ({
              ...d,
              history: d.revision === 1 ? e1.history : e2.history
            }))
          };
        },
        applyOp: (req) => inner.applyOp(req),
        applyBatch: (req) => inner.applyBatch(req),
        commitPatch: (req) => inner.commitPatch(req),
        undo: (req) => inner.undo(req),
        redo: (req) => inner.redo(req),
        checkpoint: (req) => inner.checkpoint(req),
        emitUiHint: (req) => inner.emitUiHint(req),
        saveLegacy: (req) => inner.saveLegacy(req)
      })
    });
    const e1 = await h2.innerBackend.applyOp({
      userId: "bob",
      kind: "workflow",
      id: "wf-live",
      op: { op: "renameNode", id: "n1", label: "PerEntry1" },
      expectedRevision: 0,
      mutationId: "3".repeat(32),
      label: "PerEntry 1"
    });
    const e2 = await h2.innerBackend.applyOp({
      userId: "bob",
      kind: "workflow",
      id: "wf-live",
      op: { op: "renameNode", id: "n2", label: "PerEntry2" },
      expectedRevision: 1,
      mutationId: "4".repeat(32),
      label: "PerEntry 2"
    });
    h2.session.handleChangeEvent({
      kind: "workflow",
      id: "wf-live",
      baseRevision: 1,
      revision: 2,
      mutationId: "4".repeat(32),
      delta: e2.delta,
      history: e2.history
    });
    await h2.session.flush();
    expect(h2.session.getStateSnapshot().confirmedUndoMirrorDepth).toBe(2);

    const u2 = h2.session.undo({ allowCrossUserUndo: true });
    expect(u2.mode).toBe("optimistic_undo_mirror");
    expect(h2.session.getOptimisticDoc().nodes["n1"].label).toBe("PerEntry1");
    expect(h2.session.getOptimisticDoc().nodes["n2"].label).toBe("Second");
    await h2.session.flush();
    expect(h2.session.getConfirmedDoc().nodes["n1"].label).toBe("PerEntry1");
    expect(h2.session.getConfirmedDoc().nodes["n2"].label).toBe("Second");
    // Ensure r1 was used.
    expect(r1.revision).toBe(1);
  });

  it("BE-20: blind undo/redo returning deltaOmitted triggers snapshot recovery and emits corrective UI delta", async () => {
    const h = createHarness({ autoBroadcastWs: false });
    const largeLabel = "L".repeat(2000);
    await h.innerBackend.applyOp({
      userId: "alice",
      kind: "workflow",
      id: "wf-live",
      op: { op: "renameNode", id: "n1", label: largeLabel },
      expectedRevision: 0,
      mutationId: "a".repeat(32),
      label: "Large edit"
    });
    const snap = await h.innerBackend.getSnapshot<GraphDoc>({
      userId: "alice",
      kind: "workflow",
      id: "wf-live"
    });

    let getSnapshotCalls = 0;
    const deltas: DocumentDelta[] = [];
    const freshHandle = new TestGraphHandle(snap.document);
    const freshSession = new OptimisticDocumentSession<GraphDoc>({
      backend: {
        ...h.innerBackend,
        async getSnapshot(req) {
          getSnapshotCalls += 1;
          return h.innerBackend.getSnapshot(req);
        },
        async undo(req) {
          const outcome = await h.innerBackend.undo(req);
          return { ...outcome, delta: undefined, deltaOmitted: true };
        },
        async redo(req) {
          const outcome = await h.innerBackend.redo(req);
          return { ...outcome, delta: undefined, deltaOmitted: true };
        }
      },
      handle: freshHandle,
      kind: "workflow",
      id: "wf-live",
      userId: "alice",
      editingInstance: "tab-blind",
      initialRevision: snap.revision,
      initialHistory: snap.history,
      generateId: makeHexIdGenerator("b"),
      onDelta: (d) => deltas.push(d)
    });

    const u = freshSession.undo();
    expect(u.mode).toBe("server_undo");
    await freshSession.flush();
    expect(getSnapshotCalls).toBe(1);
    expect(freshHandle.promoteCount).toBe(0);
    expect(freshSession.getConfirmedRevision()).toBe(2);
    expect(freshSession.getConfirmedDoc().nodes["n1"].label).toBe("Start");
    expect(freshSession.getOptimisticDoc().nodes["n1"].label).toBe("Start");
    expect(deltas).toHaveLength(1);
    expect((deltas[0] as GraphDelta).upserted[0].label).toBe("Start");

    // Blind redo with deltaOmitted also triggers snapshot recovery and emits corrective UI delta.
    const r = freshSession.redo();
    expect(r.mode).toBe("server_redo");
    await freshSession.flush();
    expect(getSnapshotCalls).toBe(2);
    expect(freshSession.getConfirmedRevision()).toBe(3);
    expect(freshSession.getConfirmedDoc().nodes["n1"].label).toBe(largeLabel);
    expect(freshSession.getOptimisticDoc().nodes["n1"].label).toBe(largeLabel);
    expect(deltas).toHaveLength(2);
    expect((deltas[1] as GraphDelta).upserted[0].label).toBe(largeLabel);
  });

  it("BE-21: preserves cancelled split-group tail through confirmation and replays committed redo before older local edits", async () => {
    let releaseHold!: () => void;
    let holdGate = new Promise<void>((resolve) => {
      releaseHold = resolve;
    });
    let holdNext = true;

    const h = createHarness({
      autoBroadcastWs: false,
      wrapBackend: (inner) => ({
        getSnapshot: (req) => inner.getSnapshot(req),
        getDeltasSince: (req) => inner.getDeltasSince(req),
        async applyOp(req) {
          if (holdNext) {
            holdNext = false;
            await holdGate;
          }
          return inner.applyOp(req);
        },
        applyBatch: (req) => inner.applyBatch(req),
        commitPatch: (req) => inner.commitPatch(req),
        undo: (req) => inner.undo(req),
        redo: (req) => inner.redo(req),
        checkpoint: (req) => inner.checkpoint(req),
        emitUiHint: (req) => inner.emitUiHint(req),
        saveLegacy: (req) => inner.saveLegacy(req)
      })
    });

    // Scenario A: Type A (inFlight), then AB (pending) in same groupId. Undo before confirmation.
    h.session.applyOp({
      op: { op: "renameNode", id: "n1", label: "A" },
      groupId: "typing",
      label: "Type A"
    });
    h.advanceClock(50);
    h.session.applyOp({
      op: { op: "renameNode", id: "n1", label: "AB" },
      groupId: "typing",
      label: "Type AB"
    });
    const splitUndo = h.session.undo();
    expect(splitUndo.mode).toBe("split_group_undo");
    expect(h.session.getOptimisticDoc().nodes["n1"].label).toBe("Start");

    // Let A and undo(A) confirm on server, then redo once -> must restore AB!
    releaseHold();
    await h.session.flush();
    expect(h.session.getConfirmedDoc().nodes["n1"].label).toBe("Start");

    const redoRes = h.session.redo();
    expect(redoRes.mode).toBe("optimistic_redo_mirror");
    expect(h.session.getOptimisticDoc().nodes["n1"].label).toBe("AB");
    await h.session.flush();
    expect(h.session.getConfirmedDoc().nodes["n1"].label).toBe("AB");
    expect(h.session.getOptimisticDoc().nodes["n1"].label).toBe("AB");

    // Scenario B: E1 confirmed, E2 pending. Undo E2 (local), undo E1 (server).
    // Redo #1 must restore E1 (via server redo) before E2 (local apply)!
    const methodOrder: string[] = [];
    const h2 = createHarness({
      autoBroadcastWs: false,
      wrapBackend: (inner) => ({
        getSnapshot: (req) => inner.getSnapshot(req),
        getDeltasSince: (req) => inner.getDeltasSince(req),
        async applyOp(req) {
          methodOrder.push(`applyOp:${String(req.op["label"])}`);
          if (req.op["hold"] === true) {
            await holdGate;
          }
          return inner.applyOp(req);
        },
        applyBatch: (req) => inner.applyBatch(req),
        commitPatch: (req) => inner.commitPatch(req),
        undo: (req) => {
          methodOrder.push("undo");
          return inner.undo(req);
        },
        redo: (req) => {
          methodOrder.push("redo");
          return inner.redo(req);
        },
        checkpoint: (req) => inner.checkpoint(req),
        emitUiHint: (req) => inner.emitUiHint(req),
        saveLegacy: (req) => inner.saveLegacy(req)
      })
    });

    holdGate = new Promise<void>((resolve) => {
      releaseHold = resolve;
    });
    h2.session.applyOp({ op: { op: "renameNode", id: "n1", label: "E1", hold: true }, label: "E1" });
    h2.session.applyOp({ op: { op: "renameNode", id: "n2", label: "E2" }, label: "E2" });
    // Undo #1 cancels E2 locally (0 RPCs).
    const u1 = h2.session.undo();
    expect(u1.mode).toBe("cancelled_pending");
    // Undo #2 queues undo of E1.
    const u2 = h2.session.undo();
    expect(u2.mode).toBe("optimistic_undo_in_flight");

    releaseHold();
    await h2.session.flush();
    expect(h2.session.getConfirmedDoc().nodes["n1"].label).toBe("Start");
    expect(h2.session.getConfirmedDoc().nodes["n2"].label).toBe("Second");

    methodOrder.length = 0;
    const rd1 = h2.session.redo();
    expect(rd1.mode).toBe("optimistic_redo_mirror");
    await h2.session.flush();
    expect(h2.session.getConfirmedDoc().nodes["n1"].label).toBe("E1");
    expect(h2.session.getConfirmedDoc().nodes["n2"].label).toBe("Second");

    const rd2 = h2.session.redo();
    expect(rd2.mode).toBe("restored_local_redo");
    await h2.session.flush();
    expect(h2.session.getConfirmedDoc().nodes["n1"].label).toBe("E1");
    expect(h2.session.getConfirmedDoc().nodes["n2"].label).toBe("E2");
    expect(methodOrder).toEqual(["redo", "applyOp:E2"]);
  });

  it("BE-22: bounds recovery retries when getDeltasSince fails after revision_conflict so flush() never hangs", async () => {
    let getDeltasAttempts = 0;
    const h = createHarness({
      autoBroadcastWs: false,
      wrapBackend: (inner) => ({
        getSnapshot: (req) => inner.getSnapshot(req),
        async getDeltasSince() {
          getDeltasAttempts += 1;
          throw new DocumentUnavailableError("Simulated catch-up failure");
        },
        async applyOp(req) {
          throw new DocumentConflictError("revision_conflict", "Stale revision", {
            currentRevision: 1
          });
        },
        applyBatch: (req) => inner.applyBatch(req),
        commitPatch: (req) => inner.commitPatch(req),
        undo: (req) => inner.undo(req),
        redo: (req) => inner.redo(req),
        checkpoint: (req) => inner.checkpoint(req),
        emitUiHint: (req) => inner.emitUiHint(req),
        saveLegacy: (req) => inner.saveLegacy(req)
      })
    });

    const r1 = h.session.applyOp({ op: { op: "renameNode", id: "n1", label: "ConflictEdit" }, label: "Conflict" });
    expect(r1.ok).toBe(true);
    await h.session.flush();
    const outcome = r1.ok ? await r1.settled : undefined;

    expect(outcome).toBeNull();
    // Initial attempt + maxTransientRetries (default 4) = 5 bounded attempts.
    expect(getDeltasAttempts).toBe(5);
    expect(h.session.getStateSnapshot().hasInFlight).toBe(false);
    expect(h.session.getStateSnapshot().catchUpActive).toBe(false);
    expect(h.session.getOptimisticDoc().nodes["n1"].label).toBe("Start");
    expect(h.conflicts.some((c) => c.reason === "transient_failed")).toBe(true);
  });

  it("BE-23: cross-user undo prompt confirm() binds to captured seq/mutationId and surfaces undo_target_changed when top entry changes", async () => {
    const h = createHarness({ autoBroadcastWs: false });
    await h.innerBackend.applyOp({
      userId: "bob",
      kind: "workflow",
      id: "wf-live",
      op: { op: "renameNode", id: "n1", label: "BobEdit" },
      expectedRevision: 0,
      mutationId: "7".repeat(32),
      label: "Bob edit"
    });
    const snap = await h.innerBackend.getSnapshot<GraphDoc>({
      userId: "alice",
      kind: "workflow",
      id: "wf-live"
    });
    const prompts: CrossUserUndoPrompt[] = [];
    const conflicts: OptimisticConflictNotice[] = [];
    const freshSession = new OptimisticDocumentSession<GraphDoc>({
      backend: h.innerBackend,
      handle: new TestGraphHandle(snap.document),
      kind: "workflow",
      id: "wf-live",
      userId: "alice",
      editingInstance: "tab-23",
      initialRevision: snap.revision,
      initialHistory: snap.history,
      generateId: makeHexIdGenerator("c"),
      onCrossUserUndoRequired: (p) => prompts.push(p),
      onConflict: (c) => conflicts.push(c)
    });

    freshSession.undo();
    await freshSession.flush();
    expect(prompts).toHaveLength(1);

    // Edit B lands on server BEFORE Alice clicks confirm (Alice hasn't received WS event yet).
    const editB = await h.innerBackend.applyOp({
      userId: "alice",
      kind: "workflow",
      id: "wf-live",
      op: { op: "renameNode", id: "n2", label: "EditB" },
      expectedRevision: 1,
      mutationId: "8".repeat(32),
      label: "Edit B"
    });

    const confirmRes = prompts[0].confirm();
    expect(confirmRes.mode).toBe("server_undo");
    await freshSession.flush();

    // Edit B MUST NOT have been reverted; conflict reason must be undo_target_changed.
    const afterSnap = await h.innerBackend.getSnapshot<GraphDoc>({
      userId: "alice",
      kind: "workflow",
      id: "wf-live"
    });
    expect(afterSnap.document.nodes["n1"].label).toBe("BobEdit");
    expect(afterSnap.document.nodes["n2"].label).toBe("EditB");
    expect(conflicts.some((c) => c.reason === "undo_target_changed")).toBe(true);

    // Also verify immediate local rejection when client already knows top entry changed.
    const localReject = prompts[0].confirm();
    expect(localReject.mode).toBe("noop");
    expect(localReject.rpcsQueued).toBe(0);
    expect(editB.revision).toBe(2);
  });

  it("BE-42: respects transitionType checkpoint/undo/redo and invalidates server mirrors when legacy event omits transitionType", async () => {
    const h = createHarness({ autoBroadcastWs: false });

    // Commit edit 1, undo it -> redo depth = 1.
    h.session.applyOp({ op: { op: "renameNode", id: "n1", label: "V1" }, label: "V1" });
    await h.session.flush();
    h.session.undo();
    await h.session.flush();
    expect(h.session.getStateSnapshot().confirmedRedoMirrorDepth).toBe(1);

    // Checkpoint event preserves redo mirror.
    h.session.handleChangeEvent({
      kind: "workflow",
      id: "wf-live",
      baseRevision: 2,
      revision: 3,
      transitionType: "checkpoint" as unknown as DocumentChangeEvent["transitionType"],
      delta: { kind: "workflow", upserted: [], removed: [] }
    });
    expect(h.session.getStateSnapshot().confirmedRedoMirrorDepth).toBe(1);

    // Legacy event omitting transitionType invalidates mirrors rather than treating as apply.
    h.session.handleChangeEvent({
      kind: "workflow",
      id: "wf-live",
      baseRevision: 3,
      revision: 4,
      delta: { kind: "workflow", upserted: [{ id: "n1", label: "Legacy", x: 0, y: 0 }], removed: [] }
    });
    expect(h.session.getStateSnapshot().confirmedUndoMirrorDepth).toBe(0);
    expect(h.session.getStateSnapshot().confirmedRedoMirrorDepth).toBe(0);
  });

  it("BE-43: reconciles mirror depth against authoritative history, clears obsolete mirrors on undo_target_changed, and supports external reconcileHistory()", async () => {
    const h = createHarness({
      autoBroadcastWs: false,
      wrapBackend: (inner) => ({
        getSnapshot: (req) => inner.getSnapshot(req),
        getDeltasSince: (req) => inner.getDeltasSince(req),
        async applyOp(req) {
          const outcome = await inner.applyOp(req);
          // Simulate server retention cap permitting only 1 undo entry.
          return {
            ...outcome,
            history: { ...outcome.history, undoDepth: Math.min(outcome.history.undoDepth, 1) }
          };
        },
        applyBatch: (req) => inner.applyBatch(req),
        commitPatch: (req) => inner.commitPatch(req),
        undo: (req) => inner.undo(req),
        redo: (req) => inner.redo(req),
        checkpoint: (req) => inner.checkpoint(req),
        emitUiHint: (req) => inner.emitUiHint(req),
        saveLegacy: (req) => inner.saveLegacy(req)
      })
    });

    h.session.applyOp({ op: { op: "renameNode", id: "n1", label: "First" }, label: "First" });
    await h.session.flush();
    h.session.applyOp({ op: { op: "renameNode", id: "n2", label: "Second" }, label: "Second" });
    await h.session.flush();

    expect(h.session.getStateSnapshot().confirmedUndoMirrorDepth).toBe(1);
    expect(h.session.getHistorySummary().undoDepth).toBe(1);

    // External prune notification clears the remaining mirror entry without changing revision.
    h.session.reconcileHistory({
      ...EMPTY_DOCUMENT_HISTORY_SUMMARY,
      undoDepth: 0,
      canUndo: false
    });
    expect(h.session.getStateSnapshot().confirmedUndoMirrorDepth).toBe(0);
    expect(h.session.getHistorySummary().canUndo).toBe(false);

    // Same-revision history-only change event also reconciles.
    h.session.applyOp({ op: { op: "renameNode", id: "n1", label: "Third" }, label: "Third" });
    await h.session.flush();
    expect(h.session.getStateSnapshot().confirmedUndoMirrorDepth).toBe(1);
    h.session.handleChangeEvent({
      kind: "workflow",
      id: "wf-live",
      baseRevision: h.session.getConfirmedRevision(),
      revision: h.session.getConfirmedRevision(),
      history: {
        ...EMPTY_DOCUMENT_HISTORY_SUMMARY,
        undoDepth: 0,
        canUndo: false
      }
    });
    expect(h.session.getStateSnapshot().confirmedUndoMirrorDepth).toBe(0);
  });

  it("BE-44: rolls back provisional optimistic apply and preserves redo/UI when queue_full or queue_bytes_exceeded rejects", async () => {
    let releaseHold!: () => void;
    const holdGate = new Promise<void>((resolve) => {
      releaseHold = resolve;
    });
    const deltas: DocumentDelta[] = [];
    const h = createHarness({
      autoBroadcastWs: false,
      wrapBackend: (inner) => ({
        getSnapshot: (req) => inner.getSnapshot(req),
        getDeltasSince: (req) => inner.getDeltasSince(req),
        async applyOp(req) {
          await holdGate;
          return inner.applyOp(req);
        },
        applyBatch: (req) => inner.applyBatch(req),
        commitPatch: (req) => inner.commitPatch(req),
        undo: (req) => inner.undo(req),
        redo: (req) => inner.redo(req),
        checkpoint: (req) => inner.checkpoint(req),
        emitUiHint: (req) => inner.emitUiHint(req),
        saveLegacy: (req) => inner.saveLegacy(req)
      })
    });

    // Build a capped session: 1 inFlight + 1 pending (maxPendingOps: 1).
    const capSession = new OptimisticDocumentSession<GraphDoc>({
      backend: {
        ...h.innerBackend,
        async applyOp(req) {
          await holdGate;
          return h.innerBackend.applyOp(req);
        }
      },
      handle: new TestGraphHandle({ nodes: { n1: { id: "n1", label: "A", x: 0, y: 0 } } }),
      kind: "workflow",
      id: "wf-live",
      userId: "alice",
      editingInstance: "tab-44",
      initialRevision: 0,
      initialHistory: EMPTY_DOCUMENT_HISTORY_SUMMARY,
      maxPendingOps: 1,
      maxQueueBytes: 4096,
      onDelta: (d) => deltas.push(d)
    });

    capSession.applyOp({ op: { op: "renameNode", id: "n1", label: "InFlight" }, groupId: "g" });
    capSession.applyOp({ op: { op: "renameNode", id: "n1", label: "Pending" }, groupId: "g" });
    const deltasBefore = deltas.length;
    const nodesBefore = Object.keys(capSession.getOptimisticDoc().nodes).length;

    // Op shares groupId "g" so canPotentiallyCoalesce is true, BUT addNode mints an ID -> cannot coalesce!
    expect(() =>
      capSession.applyOp({ op: { op: "addNode", label: "MintedReject" }, groupId: "g" })
    ).toThrow(DocumentQueueLimitError);
    // Provisional mutation must have been rolled back with NO UI delta emitted.
    expect(deltas.length).toBe(deltasBefore);
    expect(Object.keys(capSession.getOptimisticDoc().nodes).length).toBe(nodesBefore);
    expect(capSession.getOptimisticDoc().nodes["n1"].label).toBe("Pending");

    // Byte cap counts delta + inverseDelta too!
    const byteDeltas: DocumentDelta[] = [];
    const byteSession = new OptimisticDocumentSession<GraphDoc>({
      backend: {
        ...h.innerBackend,
        async applyOp(req) {
          await holdGate;
          return h.innerBackend.applyOp(req);
        }
      },
      handle: new TestGraphHandle({ nodes: { n1: { id: "n1", label: "S".repeat(60), x: 0, y: 0 } } }),
      kind: "workflow",
      id: "wf-live",
      userId: "alice",
      editingInstance: "tab-44b",
      initialRevision: 0,
      initialHistory: EMPTY_DOCUMENT_HISTORY_SUMMARY,
      maxQueueBytes: 120,
      onDelta: (d) => byteDeltas.push(d)
    });
    // op payload alone is ~45 bytes (< 120), but op + delta + inverseDelta exceeds 120 bytes!
    expect(() =>
      byteSession.applyOp({ op: { op: "renameNode", id: "n1", label: "X" } })
    ).toThrow(DocumentQueueLimitError);
    expect(byteDeltas).toHaveLength(0);
    expect(byteSession.getOptimisticDoc().nodes["n1"].label).toBe("S".repeat(60));

    releaseHold();
    capSession.dispose();
    byteSession.dispose();
  });

  it("BE-45: updates dependent queued requiresMutationId on conflict retry rotation and preserves alias resolution and immutable idSeed", async () => {
    let conflictCount = 0;
    const sentOps: Array<{ mutationId: string; idSeed?: string; requiresMutationId?: string; op: DocumentOperation }> = [];
    const h = createHarness({
      autoBroadcastWs: false,
      wrapBackend: (inner) => ({
        getSnapshot: (req) => inner.getSnapshot(req),
        getDeltasSince: (req) => inner.getDeltasSince(req),
        async applyOp(req) {
          sentOps.push({
            mutationId: req.mutationId,
            idSeed: req.idSeed,
            requiresMutationId: req.requiresMutationId,
            op: req.op
          });
          await delay(20);
          if (conflictCount < 2 && req.op.op === "addNode") {
            conflictCount += 1;
            const rev = await inner.getSnapshot<GraphDoc>({ userId: "bob", kind: "workflow", id: "wf-live" });
            await inner.applyOp({
              userId: "bob",
              kind: "workflow",
              id: "wf-live",
              op: { op: "moveNode", id: "n2", x: 100 + conflictCount * 10, y: 0 },
              expectedRevision: rev.revision,
              mutationId: conflictCount.toString(16).repeat(32).slice(0, 32),
              editingInstance: "tab-bob"
            });
          }
          return inner.applyOp(req);
        },
        applyBatch: (req) => inner.applyBatch(req),
        commitPatch: (req) => inner.commitPatch(req),
        undo: (req) => inner.undo(req),
        redo: (req) => inner.redo(req),
        checkpoint: (req) => inner.checkpoint(req),
        emitUiHint: (req) => inner.emitUiHint(req),
        saveLegacy: (req) => inner.saveLegacy(req)
      })
    });

    const a = h.session.applyOp({ op: { op: "addNode", label: "NodeA" }, label: "Add A" });
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    const b = h.session.applyOp({
      op: { op: "renameNode", id: "n1", label: "DependsOnA" },
      requiresMutationId: a.mutationId,
      label: "Rename n1"
    });
    expect(b.ok).toBe(true);

    await h.session.flush();

    const addAttempts = sentOps.filter((s) => s.op.op === "addNode");
    expect(addAttempts).toHaveLength(3);
    const committedAId = addAttempts[2].mutationId;
    expect(committedAId).not.toBe(a.mutationId);
    expect(addAttempts[2].idSeed).toBe(a.idSeed);
    expect(h.session.resolveMutationId(a.mutationId)).toBe(committedAId);

    const renameAttempt = sentOps.find((s) => s.op.op === "renameNode");
    expect(renameAttempt?.requiresMutationId).toBe(committedAId);
    expect(h.conflicts).toHaveLength(0);
    expect(h.session.getConfirmedDoc().nodes["n1"].label).toBe("DependsOnA");
  });

  it("BE-20/BE-22/BE-43/BE-44 edge cases: WS omitted blind undo recovery, non-contiguous recovery failure, undo_target_changed clears mirror, and queue_full preserves redo stack", async () => {
    // 1. BE-20: WS self-echo with deltaOmitted on blind undo triggers snapshot recovery.
    const h = createHarness({ autoBroadcastWs: false });
    await h.innerBackend.applyOp({
      userId: "alice",
      kind: "workflow",
      id: "wf-live",
      op: { op: "renameNode", id: "n1", label: "BigRemote" },
      expectedRevision: 0,
      mutationId: "a".repeat(32),
      label: "Big edit"
    });
    const snap = await h.innerBackend.getSnapshot<GraphDoc>({
      userId: "alice",
      kind: "workflow",
      id: "wf-live"
    });
    let releaseUndo!: () => void;
    const undoGate = new Promise<void>((resolve) => {
      releaseUndo = resolve;
    });
    let snapshotCalls = 0;
    let undoOutcome!: DocumentMutationOutcome;
    const wsDeltas: DocumentDelta[] = [];
    const wsSession = new OptimisticDocumentSession<GraphDoc>({
      backend: {
        ...h.innerBackend,
        async getSnapshot(req) {
          snapshotCalls += 1;
          return h.innerBackend.getSnapshot(req);
        },
        async undo(req) {
          undoOutcome = await h.innerBackend.undo(req);
          await undoGate;
          return { ...undoOutcome, delta: undefined, deltaOmitted: true };
        }
      },
      handle: new TestGraphHandle(snap.document),
      kind: "workflow",
      id: "wf-live",
      userId: "alice",
      editingInstance: "tab-ws-blind",
      initialRevision: snap.revision,
      initialHistory: snap.history,
      generateId: makeHexIdGenerator("d"),
      onDelta: (d) => wsDeltas.push(d)
    });
    const blindUndo = wsSession.undo();
    expect(blindUndo.mode).toBe("server_undo");
    await delay(10);
    wsSession.handleChangeEvent({
      kind: "workflow",
      id: "wf-live",
      baseRevision: 1,
      revision: 2,
      transitionType: "undo",
      mutationId: blindUndo.mutationId,
      deltaOmitted: true,
      history: undoOutcome.history
    });
    releaseUndo();
    await wsSession.flush();
    expect(snapshotCalls).toBe(1);
    expect(wsSession.getConfirmedRevision()).toBe(2);
    expect(wsSession.getConfirmedDoc().nodes["n1"].label).toBe("Start");
    expect(wsDeltas).toHaveLength(1);

    // 2. BE-22: undo_target_changed + rejecting getDeltasSince still settles and never hangs.
    const h2 = createHarness({
      autoBroadcastWs: false,
      wrapBackend: (inner) => ({
        getSnapshot: (req) => inner.getSnapshot(req),
        async getDeltasSince() {
          throw new DocumentUnavailableError("catch-up down");
        },
        applyOp: (req) => inner.applyOp(req),
        applyBatch: (req) => inner.applyBatch(req),
        commitPatch: (req) => inner.commitPatch(req),
        async undo() {
          throw new DocumentConflictError("undo_target_changed", "Target pruned");
        },
        redo: (req) => inner.redo(req),
        checkpoint: (req) => inner.checkpoint(req),
        emitUiHint: (req) => inner.emitUiHint(req),
        saveLegacy: (req) => inner.saveLegacy(req)
      })
    });
    h2.session.applyOp({ op: { op: "renameNode", id: "n1", label: "WillPrune" }, label: "Prune" });
    await h2.session.flush();
    expect(h2.session.getStateSnapshot().confirmedUndoMirrorDepth).toBe(1);
    const staleUndo = h2.session.undo();
    await h2.session.flush();
    expect(staleUndo.settled ? await staleUndo.settled : undefined).toBeNull();
    // BE-43: undo_target_changed cleared obsolete mirror entry!
    expect(h2.session.getStateSnapshot().confirmedUndoMirrorDepth).toBe(0);
    expect(h2.conflicts.some((c) => c.reason === "undo_target_changed")).toBe(true);
    expect(h2.conflicts.some((c) => c.reason === "transient_failed")).toBe(true);

    // 3. BE-44: queue_full rollback leaves redo stack and optimistic doc intact.
    let releaseHold!: () => void;
    const holdGate = new Promise<void>((resolve) => {
      releaseHold = resolve;
    });
    const h3 = createHarness({
      autoBroadcastWs: false,
      wrapBackend: (inner) => ({
        getSnapshot: (req) => inner.getSnapshot(req),
        getDeltasSince: (req) => inner.getDeltasSince(req),
        applyOp: (req) => inner.applyOp(req),
        applyBatch: (req) => inner.applyBatch(req),
        commitPatch: (req) => inner.commitPatch(req),
        async undo(req) {
          await holdGate;
          return inner.undo(req);
        },
        redo: (req) => inner.redo(req),
        checkpoint: (req) => inner.checkpoint(req),
        emitUiHint: (req) => inner.emitUiHint(req),
        saveLegacy: (req) => inner.saveLegacy(req)
      })
    });
    const redoSession = new OptimisticDocumentSession<GraphDoc>({
      backend: {
        getSnapshot: (req) => h3.innerBackend.getSnapshot(req),
        getDeltasSince: (req) => h3.innerBackend.getDeltasSince(req),
        applyOp: (req) => h3.innerBackend.applyOp(req),
        applyBatch: (req) => h3.innerBackend.applyBatch(req),
        commitPatch: (req) => h3.innerBackend.commitPatch(req),
        async undo(req) {
          await holdGate;
          return h3.innerBackend.undo(req);
        },
        redo: (req) => h3.innerBackend.redo(req),
        checkpoint: (req) => h3.innerBackend.checkpoint(req),
        emitUiHint: (req) => h3.innerBackend.emitUiHint(req),
        saveLegacy: (req) => h3.innerBackend.saveLegacy(req)
      },
      handle: new TestGraphHandle({
        nodes: {
          n1: { id: "n1", label: "Start", x: 0, y: 0 },
          n2: { id: "n2", label: "Second", x: 100, y: 0 }
        }
      }),
      kind: "workflow",
      id: "wf-live",
      userId: "alice",
      editingInstance: "tab-redo-cap",
      initialRevision: 0,
      initialHistory: EMPTY_DOCUMENT_HISTORY_SUMMARY,
      maxPendingOps: 1,
      maxQueueBytes: 4096,
      retryBaseDelayMs: 5
    });
    redoSession.applyOp({ op: { op: "renameNode", id: "n1", label: "E1" }, label: "E1" });
    redoSession.applyOp({ op: { op: "renameNode", id: "n2", label: "E2" }, label: "E2" });
    await redoSession.flush();
    // Hold undo of E2 inFlight (moves E2 onto redoStack), then fill pending with undo of E1.
    redoSession.undo();
    redoSession.undo();
    expect(redoSession.getStateSnapshot().confirmedRedoMirrorDepth).toBe(1);
    expect(redoSession.getStateSnapshot().pendingCount).toBe(1);
    expect(() =>
      redoSession.applyOp({ op: { op: "addNode", label: "Rejected" } })
    ).toThrow(DocumentQueueLimitError);
    expect(redoSession.getStateSnapshot().confirmedRedoMirrorDepth).toBe(1);
    expect(Object.keys(redoSession.getOptimisticDoc().nodes)).toHaveLength(2);
    releaseHold();
    redoSession.dispose();
  });
});
