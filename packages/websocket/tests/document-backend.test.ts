import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  Application,
  Asset,
  DocumentCollaborator,
  DocumentRefs,
  ImageDocument,
  Script,
  Workflow,
  WorkflowCollaborator,
  WorkflowVersion,
  closeDb,
  documentMutations,
  documentRevisionDeltas,
  documentUndoEntries,
  getPortableDb,
  initTestDb,
  workflows
} from "@nodetool-ai/models";
import {
  DaemonDocumentBackend,
  DocumentConflictError,
  DocumentForbiddenError,
  DocumentNotFoundError,
  WorkspaceDocumentBackend,
  clearDocumentBackendResolver,
  type DocumentCoreEvaluator,
  type DocumentDaemonClient
} from "@nodetool-ai/document-services/backend";
import { DOCUMENT_LIVE_REQUIRED_CAPABILITIES } from "@nodetool-ai/protocol";
import {
  DrizzleDocumentPersistence,
  LOCAL_DAEMON_OWNER_ID,
  connectServerDocumentBackend,
  createServerWorkspaceDocumentBackend,
  getServerDocumentBackend,
  installServerDocumentBackendResolver,
  resetServerDocumentBackendDefaults,
  setServerDocumentCoreEvaluator
} from "../src/lib/document-backend.js";
import {
  ResourceChangeBus,
  type ResourceBusSignal,
  type ResourceChange
} from "../src/lib/resource-change-bus.js";

const ASSET_A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ASSET_C = "cccccccccccccccccccccccccccccccc";
const MUT_1 = "11111111111111111111111111111111";
const MUT_2 = "22222222222222222222222222222222";
const MUT_3 = "33333333333333333333333333333333";
const MUT_4 = "44444444444444444444444444444444";
const MUT_5 = "55555555555555555555555555555555";

function makeHexId(n: number): string {
  return n.toString(16).padStart(32, "0");
}

/**
 * Minimal deterministic test `DocumentCoreEvaluator` supporting `workflow`,
 * `script`, `image_document`, and `application` for Drizzle persistence and
 * security pipeline round-trip tests.
 */
function createTestCoreEvaluator(): DocumentCoreEvaluator {
  const supported = new Set([
    "workflow",
    "script",
    "image_document",
    "application"
  ]);

  return {
    supportsKind: (kind) => supported.has(kind),
    applyOp({ kind, document, op, idSeed }) {
      const prev = structuredClone(document) as Record<string, unknown>;
      const next = structuredClone(document) as Record<string, unknown>;

      if (kind === "workflow") {
        const graph = (next["graph"] ?? { nodes: [], edges: [] }) as {
          nodes: Array<Record<string, unknown>>;
          edges: Array<Record<string, unknown>>;
        };
        if (op.op === "addNode") {
          const rawNode = (op["node"] ?? {}) as Record<string, unknown>;
          const nodeId =
            typeof rawNode["id"] === "string" && rawNode["id"].length > 0
              ? rawNode["id"]
              : idSeed;
          const node = { ...rawNode, id: nodeId };
          graph.nodes.push(node);
          next["graph"] = graph;
          const nextJson = JSON.stringify(next);
          return {
            ok: true,
            changed: true,
            nextDocument: next,
            nextDocumentJson: nextJson,
            payloadFormat: "delta",
            forwardPayload: nextJson,
            inversePayload: JSON.stringify(prev),
            delta: {
              kind: "workflow",
              nodes: { removed: [], upserted: [node] }
            },
            idMap: { node: nodeId }
          };
        }
        if (op.op === "setWorkflowMeta") {
          if (typeof op["name"] === "string") {
            next["name"] = op["name"];
          }
          const nextJson = JSON.stringify(next);
          return {
            ok: true,
            changed: true,
            nextDocument: next,
            nextDocumentJson: nextJson,
            payloadFormat: "delta",
            forwardPayload: nextJson,
            inversePayload: JSON.stringify(prev),
            delta: {
              kind: "workflow",
              meta: { set: { name: next["name"] }, unset: [] }
            }
          };
        }
      }

      if (op.op === "setField") {
        const key = String(op["key"] ?? "value");
        next[key] = op["value"];
        const nextJson = JSON.stringify(next);
        return {
          ok: true,
          changed: true,
          nextDocument: next,
          nextDocumentJson: nextJson,
          payloadFormat: "delta",
          forwardPayload: nextJson,
          inversePayload: JSON.stringify(prev),
          delta: { kind, set: { [key]: op["value"] } }
        };
      }

      return {
        ok: false,
        errorCode: "validation",
        message: `Unsupported test op: ${op.op}`
      };
    },
    applyBatch({ kind, document, ops, idSeed }) {
      const prev = structuredClone(document);
      let current = structuredClone(document);
      const idMap: Record<string, string> = {};
      for (let i = 0; i < ops.length; i += 1) {
        const step = this.applyOp({
          kind,
          document: current,
          op: ops[i],
          idSeed,
          batchOpIndex: i
        });
        if ("then" in step) {
          throw new Error("Unexpected async step");
        }
        if (!step.ok) {
          return { ...step, failedIndex: i };
        }
        current = step.nextDocument;
        if (step.idMap) {
          Object.assign(idMap, step.idMap);
        }
      }
      const nextJson = JSON.stringify(current);
      return {
        ok: true,
        changed: true,
        nextDocument: current,
        nextDocumentJson: nextJson,
        payloadFormat: "delta",
        forwardPayload: nextJson,
        inversePayload: JSON.stringify(prev),
        delta: { kind, batchSize: ops.length },
        ...(Object.keys(idMap).length > 0 && { idMap })
      };
    },
    applyUndoPayload({ kind, payload }) {
      const parsed = JSON.parse(payload) as Record<string, unknown>;
      return {
        ok: true,
        nextDocument: parsed,
        nextDocumentJson: payload,
        delta: { kind, restored: true }
      };
    },
    composeForwardPayload({ nextForwardPayload }) {
      return nextForwardPayload;
    }
  };
}

function makeFakeDaemonClient(
  caps: readonly string[],
  overrides: Partial<DocumentDaemonClient> = {}
): DocumentDaemonClient {
  return {
    welcome: { owner: LOCAL_DAEMON_OWNER_ID, capabilities: [...caps] },
    capabilities: new Set(caps),
    call: vi.fn(async () => ({ result: {} })),
    close: vi.fn(async () => undefined),
    ...overrides
  };
}

describe("packages/websocket document-backend (R8, security, Drizzle SQLite persistence)", () => {
  beforeEach(async () => {
    await initTestDb();
    clearDocumentBackendResolver();
    resetServerDocumentBackendDefaults();
  });

  afterEach(async () => {
    clearDocumentBackendResolver();
    resetServerDocumentBackendDefaults();
    await closeDb();
    vi.restoreAllMocks();
  });

  describe("R8 tenant routing & §6.5 retire upgrade handoff", () => {
    it("routes only local owner '1' on active daemon to DaemonDocumentBackend and all other tenants/configs to WorkspaceDocumentBackend", () => {
      const daemonClient = makeFakeDaemonClient(DOCUMENT_LIVE_REQUIRED_CAPABILITIES);
      const daemonBackend = new DaemonDocumentBackend(daemonClient);
      const workspaceBackend = createServerWorkspaceDocumentBackend({
        evaluator: createTestCoreEvaluator()
      });

      let usingDaemon = true;
      let enforceAuth = false;
      let authProvider: string | undefined;

      installServerDocumentBackendResolver({
        usingDaemonDb: () => usingDaemon,
        daemonBackend,
        workspaceBackend,
        enforceAuth: () => enforceAuth,
        authProvider: () => authProvider
      });

      expect(getServerDocumentBackend(LOCAL_DAEMON_OWNER_ID)).toBe(daemonBackend);
      expect(getServerDocumentBackend("user_bob")).toBe(workspaceBackend);

      // Multi-tenant / enforceAuth / Supabase / OIDC must never select daemon even for userId "1".
      enforceAuth = true;
      expect(getServerDocumentBackend(LOCAL_DAEMON_OWNER_ID)).toBe(workspaceBackend);
      enforceAuth = false;

      authProvider = "supabase";
      expect(getServerDocumentBackend(LOCAL_DAEMON_OWNER_ID)).toBe(workspaceBackend);
      authProvider = "oidc";
      expect(getServerDocumentBackend(LOCAL_DAEMON_OWNER_ID)).toBe(workspaceBackend);
      authProvider = undefined;

      usingDaemon = false;
      expect(getServerDocumentBackend(LOCAL_DAEMON_OWNER_ID)).toBe(workspaceBackend);
    });

    it("retires a stale daemon lacking documents.live.v1 and upgrades or falls back as a whole", async () => {
      const stale = makeFakeDaemonClient(["changes.v1", "rows.read.v1"]);
      const upgraded = makeFakeDaemonClient(DOCUMENT_LIVE_REQUIRED_CAPABILITIES);
      const retireDaemon = vi.fn(async () => undefined);
      let attempt = 0;

      const handle = await connectServerDocumentBackend({
        database: "/tmp/test-nodetool.sqlite3",
        connectClient: async () => (++attempt === 1 ? stale : upgraded),
        retireDaemon
      });

      expect(handle.mode).toBe("daemon");
      expect(handle.retired).toBe(true);
      expect(handle.daemonBackend).toBeInstanceOf(DaemonDocumentBackend);
      expect(retireDaemon).toHaveBeenCalledTimes(1);
      expect(stale.close).toHaveBeenCalledTimes(1);
      await handle.close();

      // When upgraded daemon STILL lacks documents.live.v1, falls back to WorkspaceDocumentBackend.
      const stillStale = makeFakeDaemonClient(["changes.v1"]);
      const fallbackHandle = await connectServerDocumentBackend({
        database: "/tmp/test-nodetool.sqlite3",
        connectClient: async () => stillStale,
        retireDaemon: vi.fn(async () => undefined)
      });
      expect(fallbackHandle.mode).toBe("workspace_fallback");
      expect(fallbackHandle.daemonBackend).toBeNull();
      expect(fallbackHandle.workspaceBackend).toBeInstanceOf(WorkspaceDocumentBackend);
      expect(fallbackHandle.retired).toBe(true);
      await fallbackHandle.close();
    });

    it("wires injectable DocumentCoreEvaluator into default getServerDocumentBackend()", async () => {
      setServerDocumentCoreEvaluator(createTestCoreEvaluator());
      const wf = await Workflow.create<Workflow>({
        user_id: "owner_1",
        project_id: "personal:owner_1",
        name: "Default Resolver Test",
        graph: { nodes: [], edges: [] }
      });

      const backend = getServerDocumentBackend("owner_1");
      expect(backend).toBeInstanceOf(WorkspaceDocumentBackend);
      const outcome = await backend.applyOp({
        userId: "owner_1",
        kind: "workflow",
        id: wf.id,
        op: { op: "setWorkflowMeta", name: "Renamed via Evaluator" },
        expectedRevision: 0,
        mutationId: MUT_1
      });
      expect(outcome.revision).toBe(1);
      const snap = await backend.getSnapshot({
        userId: "owner_1",
        kind: "workflow",
        id: wf.id
      });
      expect((snap.document as { name: string }).name).toBe("Renamed via Evaluator");
    });
  });

  describe("WorkflowCollaborator & DocumentCollaborator authorization + cross-user undo", () => {
    it("allows WorkflowCollaborator editors, refuses viewers and non-collaborators, and enforces cross-user undo confirmation", async () => {
      const wf = await Workflow.create<Workflow>({
        user_id: "owner_a",
        project_id: "personal:owner_a",
        name: "Shared Workflow",
        graph: { nodes: [], edges: [] }
      });
      await WorkflowCollaborator.upsert({
        workflowId: wf.id,
        userId: "editor_b",
        role: "editor",
        invitedBy: "owner_a"
      });
      await WorkflowCollaborator.upsert({
        workflowId: wf.id,
        userId: "viewer_c",
        role: "viewer",
        invitedBy: "owner_a"
      });

      const backend = createServerWorkspaceDocumentBackend({
        evaluator: createTestCoreEvaluator()
      });

      // Non-collaborator refused on both snapshot and applyOp.
      await expect(
        backend.getSnapshot({ userId: "stranger_d", kind: "workflow", id: wf.id })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);
      await expect(
        backend.applyOp({
          userId: "stranger_d",
          kind: "workflow",
          id: wf.id,
          op: { op: "setWorkflowMeta", name: "Hacked" },
          expectedRevision: 0,
          mutationId: MUT_1
        })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);

      // Viewer can read snapshot, refused on edit.
      const viewerSnap = await backend.getSnapshot({
        userId: "viewer_c",
        kind: "workflow",
        id: wf.id
      });
      expect(viewerSnap.id).toBe(wf.id);
      await expect(
        backend.applyOp({
          userId: "viewer_c",
          kind: "workflow",
          id: wf.id,
          op: { op: "setWorkflowMeta", name: "Viewer Edit" },
          expectedRevision: 0,
          mutationId: MUT_1
        })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);

      // Editor collaborator can applyOp.
      const editorOutcome = await backend.applyOp({
        userId: "editor_b",
        kind: "workflow",
        id: wf.id,
        op: { op: "setWorkflowMeta", name: "Editor Renamed" },
        expectedRevision: 0,
        mutationId: MUT_1,
        label: "Rename"
      });
      expect(editorOutcome.revision).toBe(1);

      // Owner attempting to undo editor_b's entry requires allowCrossUserUndo: true.
      await expect(
        backend.undo({
          userId: "owner_a",
          kind: "workflow",
          id: wf.id,
          expectedRevision: 1,
          mutationId: MUT_2
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentConflictError &&
          err.conflictCode === "cross_user_undo_confirmation_required"
      );

      const confirmedUndo = await backend.undo({
        userId: "owner_a",
        kind: "workflow",
        id: wf.id,
        expectedRevision: 1,
        mutationId: MUT_3,
        allowCrossUserUndo: true
      });
      expect(confirmedUndo.revision).toBe(2);
    });

    it("enforces DocumentCollaborator editor access on shared script documents", async () => {
      const script = await Script.create<Script>({
        user_id: "owner_a",
        project_id: "personal:owner_a",
        name: "Shared Script",
        document: JSON.stringify({ cast: [], sections: [] })
      });
      await DocumentCollaborator.upsert({
        documentType: "script",
        documentId: script.id,
        userId: "editor_b",
        role: "editor",
        invitedBy: "owner_a"
      });

      const backend = createServerWorkspaceDocumentBackend({
        evaluator: createTestCoreEvaluator()
      });

      const out = await backend.applyOp({
        userId: "editor_b",
        kind: "script",
        id: script.id,
        op: { op: "setField", key: "title", value: "Updated by Editor" },
        expectedRevision: 0,
        mutationId: MUT_1
      });
      expect(out.revision).toBe(1);

      await expect(
        backend.applyOp({
          userId: "stranger_x",
          kind: "script",
          id: script.id,
          op: { op: "setField", key: "title", value: "Nope" },
          expectedRevision: 1,
          mutationId: MUT_2
        })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);
    });
  });

  describe("checkSaveAttach, publishSave, workflowSaved, and ResourceChangeBus delta forwarding", () => {
    it("refuses unauthorized third-party asset IDs via checkSaveAttach, publishes owned asset refs via publishSave, invokes host.workflowSaved, and broadcasts ResourceChangeBus deltas + ui_hint", async () => {
      await Asset.create<Asset>({
        id: ASSET_A,
        user_id: "owner_a",
        name: "owned.png",
        content_type: "image/png"
      });
      await Asset.create<Asset>({
        id: ASSET_C,
        user_id: "other_user_c",
        name: "secret.png",
        content_type: "image/png"
      });
      const wf = await Workflow.create<Workflow>({
        user_id: "owner_a",
        project_id: "personal:owner_a",
        name: "Attach Test",
        graph: { nodes: [], edges: [] }
      });

      const bus = new ResourceChangeBus("test-doc-backend");
      const signals: ResourceBusSignal[] = [];
      bus.subscribe((signal) => signals.push(signal));

      const workflowSaved = vi.fn(async () => undefined);
      const backend = createServerWorkspaceDocumentBackend({
        evaluator: createTestCoreEvaluator(),
        bus,
        workflowSaved
      });

      // 1. Third-party private asset reference is refused with FILE_NOT_READABLE (403).
      await expect(
        backend.applyOp({
          userId: "owner_a",
          kind: "workflow",
          id: wf.id,
          op: {
            op: "addNode",
            node: {
              id: "n_bad",
              type: "nodetool.image.Load",
              data: { image: { uri: `asset://${ASSET_C}` } }
            }
          },
          expectedRevision: 0,
          mutationId: MUT_1
        })
      ).rejects.toBeInstanceOf(DocumentForbiddenError);
      expect(workflowSaved).not.toHaveBeenCalled();
      expect(signals).toHaveLength(0);

      // Verify DB revision stayed at 0 after refusal.
      const afterRefusal = await backend.getSnapshot({
        userId: "owner_a",
        kind: "workflow",
        id: wf.id
      });
      expect(afterRefusal.revision).toBe(0);

      // 2. Owner's own asset is admitted, published to nodetool_document_ref_sets, triggers workflowSaved, and broadcasts delta.
      const outcome = await backend.applyOp({
        userId: "owner_a",
        kind: "workflow",
        id: wf.id,
        op: {
          op: "addNode",
          node: {
            id: "n_ok",
            type: "nodetool.image.Load",
            data: { image: { uri: `asset://${ASSET_A}` } }
          }
        },
        expectedRevision: 0,
        mutationId: MUT_2,
        editingInstance: "tab-alpha",
        label: "Add image node"
      });

      expect(outcome.revision).toBe(1);
      expect(workflowSaved).toHaveBeenCalledTimes(1);
      expect(workflowSaved.mock.calls[0]?.[0]).toMatchObject({ id: wf.id });

      // Verify publishSave wrote nodetool_document_ref_sets with ASSET_A.
      expect(await DocumentRefs.namesFile("workflow", wf.id, ASSET_A)).toBe(true);
      const sets = await DocumentRefs.listSets("workflow", wf.id);
      expect(sets.length).toBeGreaterThan(0);

      // Verify ResourceChangeBus received delta + history + revision metadata.
      expect(signals).toHaveLength(1);
      const change = signals[0] as ResourceChange;
      expect(change).toMatchObject({
        resource_type: "workflow",
        event: "updated",
        owner_user_id: "owner_a",
        writer_instance: "tab-alpha",
        revision: 1,
        base_revision: 0,
        mutation_id: MUT_2,
        delta: {
          kind: "workflow",
          nodes: {
            removed: [],
            upserted: [expect.objectContaining({ id: "n_ok" })]
          }
        },
        history: {
          canUndo: true,
          canRedo: false,
          undoLabel: "Add image node",
          undoDepth: 1,
          redoDepth: 0
        }
      });

      // 3. Advisory ui_hint broadcasts without mutating revision.
      await backend.emitUiHint({
        userId: "owner_a",
        kind: "workflow",
        id: wf.id,
        hintType: "focus_nodes",
        payload: { nodeIds: ["n_ok"] },
        editingInstance: "mcp-agent"
      });
      expect(signals).toHaveLength(2);
      expect(signals[1]).toMatchObject({
        resource_type: "workflow",
        event: "ui_hint",
        owner_user_id: "owner_a",
        writer_instance: "mcp-agent",
        ui_hint: {
          hintType: "focus_nodes",
          payload: { nodeIds: ["n_ok"] }
        }
      });
    });
  });

  describe("Drizzle SQLite persistence round-trips (undo, coalescing, deltas, mutations, checkpoint)", () => {
    it("persists revision, file_hash=NULL dirty marker, 500ms groupId coalescing, contiguous undo/redo deltas, idempotent replay, and checkpoint version rules", async () => {
      let nowMs = Date.parse("2026-12-26T12:00:00.000Z");
      const wf = await Workflow.create<Workflow>({
        user_id: "owner_1",
        project_id: "personal:owner_1",
        name: "Initial",
        graph: { nodes: [], edges: [] },
        file_hash: "initial-file-hash"
      });

      const backend = createServerWorkspaceDocumentBackend({
        evaluator: createTestCoreEvaluator(),
        now: () => nowMs
      });

      // Apply 1 with groupId "typing"
      const o1 = await backend.applyOp({
        userId: "owner_1",
        kind: "workflow",
        id: wf.id,
        op: { op: "setWorkflowMeta", name: "Typed A" },
        expectedRevision: 0,
        mutationId: MUT_1,
        groupId: "typing",
        editingInstance: "tab-1",
        label: "Rename"
      });
      expect(o1.revision).toBe(1);
      expect(o1.history.undoDepth).toBe(1);

      // Verify file_hash was cleared to NULL (dirty marker per D2 §4).
      const [dbRowAfterEdit] = await getPortableDb()
        .select({ file_hash: workflows.file_hash, revision: workflows.revision })
        .from(workflows)
        .where(eq(workflows.id, wf.id));
      expect(dbRowAfterEdit.file_hash).toBeNull();
      expect(dbRowAfterEdit.revision).toBe(1);

      // Apply 2 with SAME groupId within 200ms -> coalesces into 1 undo entry!
      nowMs += 200;
      const o2 = await backend.applyOp({
        userId: "owner_1",
        kind: "workflow",
        id: wf.id,
        op: { op: "setWorkflowMeta", name: "Typed AB" },
        expectedRevision: 1,
        mutationId: MUT_2,
        groupId: "typing",
        editingInstance: "tab-1",
        label: "Rename"
      });
      expect(o2.revision).toBe(2);
      expect(o2.history.undoDepth).toBe(1);

      // Apply 3 after 600ms (> 500ms window) -> creates second undo entry!
      nowMs += 600;
      const o3 = await backend.applyOp({
        userId: "owner_1",
        kind: "workflow",
        id: wf.id,
        op: { op: "setWorkflowMeta", name: "Typed ABC" },
        expectedRevision: 2,
        mutationId: MUT_3,
        groupId: "typing",
        editingInstance: "tab-1",
        label: "Rename again"
      });
      expect(o3.revision).toBe(3);
      expect(o3.history.undoDepth).toBe(2);

      // Idempotent retry of MUT_3 returns replayed: true with identical outcome.
      const replay = await backend.applyOp({
        userId: "owner_1",
        kind: "workflow",
        id: wf.id,
        op: { op: "setWorkflowMeta", name: "Typed ABC" },
        expectedRevision: 2,
        mutationId: MUT_3,
        groupId: "typing",
        editingInstance: "tab-1",
        label: "Rename again"
      });
      expect(replay.replayed).toBe(true);
      expect(replay.revision).toBe(3);

      // Reusing MUT_3 with differing arguments returns MUTATION_ID_REUSED.
      await expect(
        backend.applyOp({
          userId: "owner_1",
          kind: "workflow",
          id: wf.id,
          op: { op: "setWorkflowMeta", name: "Different!" },
          expectedRevision: 3,
          mutationId: MUT_3,
          groupId: "typing",
          editingInstance: "tab-1",
          label: "Rename again"
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentConflictError &&
          err.conflictCode === "mutation_id_reused"
      );

      // Undo -> rev 4 ("Typed AB"), Redo -> rev 5 ("Typed ABC").
      const u1 = await backend.undo({
        userId: "owner_1",
        kind: "workflow",
        id: wf.id,
        expectedRevision: 3,
        mutationId: MUT_4
      });
      expect(u1.revision).toBe(4);
      expect(u1.history.undoDepth).toBe(1);
      expect(u1.history.redoDepth).toBe(1);

      const r1 = await backend.redo({
        userId: "owner_1",
        kind: "workflow",
        id: wf.id,
        expectedRevision: 4,
        mutationId: MUT_5
      });
      expect(r1.revision).toBe(5);
      expect(r1.history.undoDepth).toBe(2);
      expect(r1.history.redoDepth).toBe(0);

      // getDeltasSince(0) stays strictly contiguous across apply + coalesced apply + undo + redo!
      const deltas = await backend.getDeltasSince({
        userId: "owner_1",
        kind: "workflow",
        id: wf.id,
        fromRevision: 0
      });
      expect(deltas.fullReloadRequired).toBe(false);
      expect(deltas.deltas.map((d) => [d.baseRevision, d.revision, d.transitionType])).toEqual([
        [0, 1, "apply"],
        [1, 2, "apply"],
        [2, 3, "apply"],
        [3, 4, "undo"],
        [4, 5, "redo"]
      ]);

      // Checkpoint updates file_hash and creates a WorkflowVersion row.
      const ckpt = await backend.checkpoint({
        userId: "owner_1",
        kind: "workflow",
        id: wf.id,
        name: "Milestone 1",
        saveType: "checkpoint"
      });
      expect(ckpt.revision).toBe(5);
      expect(ckpt.versionId).toBeTruthy();
      expect(ckpt.fileHash).toBeTruthy();
      const versions = await WorkflowVersion.listForWorkflow(wf.id);
      expect(versions).toHaveLength(1);
      expect(versions[0].id).toBe(ckpt.versionId);

      // Application checkpoint NEVER creates an application_versions row (D1 §3).
      const app = await Application.create<Application>({
        user_id: "owner_1",
        project_id: "personal:owner_1",
        name: "Mini App",
        description: ""
      });
      const appCkpt = await backend.checkpoint({
        userId: "owner_1",
        kind: "application",
        id: app.id,
        saveType: "checkpoint"
      });
      expect(appCkpt.versionId).toBeUndefined();
      expect(appCkpt.fileHash).toBeTruthy();
    });

    it("enforces undo retention caps (30 for sketch + byte budget), delta log cap, and mutation record pruning", async () => {
      const sketch = await ImageDocument.create<ImageDocument>({
        user_id: "owner_1",
        project_id: "personal:owner_1",
        name: "Sketch Cap Test",
        document: JSON.stringify({
          sketch: { layers: [], activeLayerId: null, maskLayerId: null },
          layerBindings: []
        })
      });

      const persistence = new DrizzleDocumentPersistence({
        undoByteBudget: 16 * 1024 * 1024,
        deltaLogLimit: 10,
        mutationRecordLimit: 12
      });
      const backend = new WorkspaceDocumentBackend({
        persistence,
        evaluator: createTestCoreEvaluator()
      });

      let rev = sketch.revision;
      for (let i = 1; i <= 35; i += 1) {
        const out = await backend.applyOp({
          userId: "owner_1",
          kind: "image_document",
          id: sketch.id,
          op: { op: "setField", key: "step", value: i },
          expectedRevision: rev,
          mutationId: makeHexId(i)
        });
        rev = out.revision;
      }

      const db = getPortableDb();
      const undoRows = await db
        .select()
        .from(documentUndoEntries)
        .where(eq(documentUndoEntries.document_id, sketch.id));
      expect(undoRows).toHaveLength(30);

      const deltaRows = await db
        .select()
        .from(documentRevisionDeltas)
        .where(eq(documentRevisionDeltas.document_id, sketch.id));
      expect(deltaRows).toHaveLength(10);

      const mutationRows = await db
        .select()
        .from(documentMutations)
        .where(eq(documentMutations.document_id, sketch.id));
      expect(mutationRows).toHaveLength(12);

      // Asking for deltas before the pruned window signals fullReloadRequired.
      const prunedDeltas = await backend.getDeltasSince({
        userId: "owner_1",
        kind: "image_document",
        id: sketch.id,
        fromRevision: 0
      });
      expect(prunedDeltas.fullReloadRequired).toBe(true);
      expect(prunedDeltas.deltas).toEqual([]);
    });
  });
});
