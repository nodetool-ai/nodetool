/**
 * `DocumentBackend` conformance and R8/security verification suite
 * (Spec D2 §1, D7 Phase 1 Wave 2B, Testing Decisions §1 & §5).
 *
 * Runs the shared `runDocumentBackendConformanceSuite` against:
 * 1. `WorkspaceDocumentBackend` on local SQLite using native N-API `@nodetool-ai/document-cores`
 * 2. `WorkspaceDocumentBackend` on local SQLite using WASM fallback (`forceWasm: true`)
 * 3. `WorkspaceDocumentBackend` on PGlite PostgreSQL using `@nodetool-ai/document-cores`
 *
 * Plus R8 multi-tenant isolation, `WorkflowCollaborator` editor vs viewer/non-collaborator
 * authorization, `checkSaveAttach` refusal on unauthorized third-party asset IDs across
 * `applyOp` / `undo` / `redo`, `publishSave` ref updates, `lockAccessEpochs`, and
 * `host.workflowSaved` trigger sync tests.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  Asset,
  DocumentRefs,
  Project,
  Workflow,
  WorkflowCollaborator,
  assets,
  closeDb,
  documentRevisionDeltas,
  documentUndoEntries,
  getPortableDb,
  initTestDb,
  lockAccessEpochs
} from "@nodetool-ai/models";
import {
  DaemonDocumentBackend,
  DocumentConflictError,
  DocumentForbiddenError,
  DocumentNotFoundError,
  WorkspaceDocumentBackend,
  clearDocumentBackendResolver,
  type DocumentDaemonClient
} from "@nodetool-ai/document-services/backend";
import { DOCUMENT_LIVE_REQUIRED_CAPABILITIES } from "@nodetool-ai/protocol";
import {
  CONFORMANCE_NODE_TYPE_CONTRACTS,
  runDocumentBackendConformanceSuite,
  type DocumentBackendConformanceFixture
} from "../../document-services/tests/document-backend-conformance.js";
import { initPgliteDb } from "../../project-services/tests/_helpers/pglite-db.js";
import {
  LOCAL_DAEMON_OWNER_ID,
  createNativeDocumentCoreEvaluator,
  createServerWorkspaceDocumentBackend,
  getServerDocumentBackend,
  installServerDocumentBackendResolver,
  resetServerDocumentBackendDefaults
} from "../src/lib/document-backend.js";
import {
  ResourceChangeBus,
  type ResourceChange
} from "../src/lib/resource-change-bus.js";

const OWNER_ID = "owner_alpha";
const COLLAB_EDITOR_ID = "editor_beta";
const COLLAB_VIEWER_ID = "viewer_gamma";
const STRANGER_ID = "stranger_delta";
const PROJECT_ID = `personal:${OWNER_ID}`;

const ASSET_OWNED = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ASSET_THIRD_PARTY = "cccccccccccccccccccccccccccccccc";

function hexId(n: number): string {
  return n.toString(16).padStart(32, "0");
}

async function createWorkspaceConformanceFixture(options: {
  readonly dialect: "sqlite" | "postgres";
  readonly forceWasm?: boolean;
  readonly expectedCoreBackend?: "napi" | "wasm";
}): Promise<DocumentBackendConformanceFixture> {
  if (options.dialect === "sqlite") {
    await initTestDb();
  } else {
    await initPgliteDb();
  }
  await Project.create<Project>({
    id: PROJECT_ID,
    user_id: OWNER_ID,
    name: "Conformance Project"
  });
  clearDocumentBackendResolver();
  resetServerDocumentBackendDefaults();

  const evaluator = createNativeDocumentCoreEvaluator({
    forceWasm: options.forceWasm
  });
  const activeBackend = await evaluator.getBackendKind();
  if (options.expectedCoreBackend !== undefined) {
    expect(activeBackend).toBe(options.expectedCoreBackend);
  }

  let nowMs = Date.parse("2026-12-26T16:00:00.000Z");
  const bus = new ResourceChangeBus(`conformance-${options.dialect}`);
  const uiHints: Array<{
    id: string;
    hintType: string;
    payload: Readonly<Record<string, unknown>>;
    writerInstance?: string;
  }> = [];

  bus.subscribe((signal) => {
    if ("event" in signal && signal.event === "ui_hint" && signal.ui_hint) {
      const change = signal as ResourceChange;
      uiHints.push({
        id: String(change.resource["id"] ?? ""),
        hintType: change.ui_hint!.hintType,
        payload: change.ui_hint!.payload,
        writerInstance: change.writer_instance
      });
    }
  });

  const backend = createServerWorkspaceDocumentBackend({
    evaluator,
    bus,
    now: () => nowMs,
    workflowSaved: async () => undefined
  });

  return {
    backend,
    userId: OWNER_ID,
    collaboratorUserId: COLLAB_EDITOR_ID,
    projectId: PROJECT_ID,

    advanceClock(ms: number): void {
      nowMs += ms;
    },

    async seedWorkflow(args = {}) {
      const wf = await Workflow.create<Workflow>({
        ...(args.id !== undefined && { id: args.id }),
        user_id: OWNER_ID,
        project_id: PROJECT_ID,
        name: args.name ?? "Conformance Workflow",
        graph: { nodes: [], edges: [] }
      });
      if (args.withCollaborator) {
        await WorkflowCollaborator.upsert({
          workflowId: wf.id,
          userId: COLLAB_EDITOR_ID,
          role: "editor",
          invitedBy: OWNER_ID
        });
      }
      return {
        id: wf.id,
        name: wf.name,
        updatedAt: wf.updated_at
      };
    },

    async verifyAssetMetadataZeroRevisionBump() {
      const asset = await Asset.create<Asset>({
        user_id: OWNER_ID,
        project_id: PROJECT_ID,
        name: "library-meta-test.png",
        content_type: "image/png",
        favorite: false,
        parent_id: OWNER_ID
      });
      const beforeRevision = asset.revision;

      // Update library metadata (favorite, parent_id, content_hash) via Asset model
      asset.favorite = true;
      asset.parent_id = "folder-1";
      asset.content_hash = "deadbeef".repeat(8);
      await asset.save();

      const reloaded = await Asset.get<Asset>(asset.id);
      expect(reloaded?.favorite).toBe(true);
      expect(reloaded?.parent_id).toBe("folder-1");
      expect(reloaded?.content_hash).toBe("deadbeef".repeat(8));

      return {
        beforeRevision,
        afterRevision: reloaded?.revision ?? -1
      };
    },

    async inspectPersistenceCounts({ kind, id }) {
      const db = getPortableDb();
      const [deltas, undos] = await Promise.all([
        db
          .select({ revision: documentRevisionDeltas.revision })
          .from(documentRevisionDeltas)
          .where(
            and(
              eq(documentRevisionDeltas.kind, kind),
              eq(documentRevisionDeltas.document_id, id)
            )
          ),
        db
          .select({ id: documentUndoEntries.id })
          .from(documentUndoEntries)
          .where(
            and(
              eq(documentUndoEntries.kind, kind),
              eq(documentUndoEntries.document_id, id)
            )
          )
      ]);
      return {
        revisionDeltaCount: deltas.length,
        undoEntryCount: undos.length
      };
    },

    getEmittedUiHints() {
      return uiHints;
    },

    async cleanup() {
      clearDocumentBackendResolver();
      resetServerDocumentBackendDefaults();
      await closeDb();
    }
  };
}

// ── 1. Shared conformance suite across SQLite N-API, SQLite WASM, and PGlite Postgres ──

runDocumentBackendConformanceSuite(
  "WorkspaceDocumentBackend (SQLite + native N-API)",
  () =>
    createWorkspaceConformanceFixture({
      dialect: "sqlite",
      forceWasm: false,
      expectedCoreBackend: "napi"
    })
);

runDocumentBackendConformanceSuite(
  "WorkspaceDocumentBackend (SQLite + WASM fallback)",
  () =>
    createWorkspaceConformanceFixture({
      dialect: "sqlite",
      forceWasm: true,
      expectedCoreBackend: "wasm"
    })
);

runDocumentBackendConformanceSuite(
  "WorkspaceDocumentBackend (PGlite PostgreSQL + native N-API)",
  () =>
    createWorkspaceConformanceFixture({
      dialect: "postgres",
      forceWasm: false
    })
);

// ── 2. Default evaluator wiring, R8 multi-tenant isolation & security pipeline ──

function makeFakeDaemonClient(): DocumentDaemonClient {
  return {
    welcome: {
      owner: LOCAL_DAEMON_OWNER_ID,
      capabilities: [...DOCUMENT_LIVE_REQUIRED_CAPABILITIES]
    },
    capabilities: new Set(DOCUMENT_LIVE_REQUIRED_CAPABILITIES),
    call: vi.fn(async () => ({ result: {} })),
    close: vi.fn(async () => undefined)
  };
}

describe.each([
  ["sqlite", () => initTestDb()],
  ["postgres", () => initPgliteDb()]
] as const)(
  "DocumentBackend R8 isolation, security pipeline, and default native core wiring (%s)",
  (_dialect, initDb) => {
    beforeEach(async () => {
      await initDb();
      await Project.create<Project>({
        id: PROJECT_ID,
        user_id: OWNER_ID,
        name: "Owner Project"
      });
      await Project.create<Project>({
        id: `personal:${STRANGER_ID}`,
        user_id: STRANGER_ID,
        name: "Stranger Project"
      });
      clearDocumentBackendResolver();
      resetServerDocumentBackendDefaults();
    });

    afterEach(async () => {
      clearDocumentBackendResolver();
      resetServerDocumentBackendDefaults();
      await closeDb();
      vi.restoreAllMocks();
    });

    it("wires real C++20 @nodetool-ai/document-cores as the default evaluator in createServerWorkspaceDocumentBackend and getServerDocumentBackend", async () => {
      const wf = await Workflow.create<Workflow>({
        user_id: OWNER_ID,
        project_id: PROJECT_ID,
        name: "Default Native Core",
        graph: { nodes: [], edges: [] }
      });

      const backend = getServerDocumentBackend(OWNER_ID);
      expect(backend).toBeInstanceOf(WorkspaceDocumentBackend);

      // Missing NodeTypeContract is refused directly by C++20 nodetool_workflow_core
      await expect(
        backend.applyOp({
          userId: OWNER_ID,
          kind: "workflow",
          id: wf.id,
          op: {
            op: "addNode",
            node: { id: "n_no_c", type: "nodetool.text.Text" }
          },
          expectedRevision: 0,
          mutationId: hexId(200)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof Error &&
          "conflictCode" in err &&
          (err as { conflictCode?: string }).conflictCode ===
            "missing_node_type_contract"
      );

      // With NodeTypeContract, C++20 core adds node with seeded defaults
      const out = await backend.applyOp({
        userId: OWNER_ID,
        kind: "workflow",
        id: wf.id,
        op: {
          op: "addNode",
          node: { id: "n_default", type: "nodetool.text.Text" }
        },
        expectedRevision: 0,
        mutationId: hexId(201),
        nodeTypeContracts: CONFORMANCE_NODE_TYPE_CONTRACTS
      });
      expect(out.revision).toBe(1);

      const snap = await backend.getSnapshot<{
        graph: { nodes: Array<{ id: string; data?: Record<string, unknown> }> };
      }>({
        userId: OWNER_ID,
        kind: "workflow",
        id: wf.id
      });
      expect(snap.document.graph.nodes[0]?.data?.["text"]).toBe("default-text");
    });

    it("enforces R8 multi-tenant routing and cross-tenant workflow isolation", async () => {
      const daemonBackend = new DaemonDocumentBackend(makeFakeDaemonClient());
      const workspaceBackend = createServerWorkspaceDocumentBackend({
        workflowSaved: async () => undefined
      });

      let usingDaemon = true;
      let daemonDisabled = false;
      let enforceAuth = false;
      let isMultiTenant = false;
      let authProvider: string | undefined;

      installServerDocumentBackendResolver({
        usingDaemonDb: () => usingDaemon,
        daemonBackend,
        workspaceBackend,
        daemonDisabled: () => daemonDisabled,
        enforceAuth: () => enforceAuth,
        isMultiTenant: () => isMultiTenant,
        authProvider: () => authProvider
      });

      // Only local owner "1" on single-user daemon selects DaemonDocumentBackend
      expect(getServerDocumentBackend(LOCAL_DAEMON_OWNER_ID)).toBe(daemonBackend);
      expect(getServerDocumentBackend(OWNER_ID)).toBe(workspaceBackend);

      // Every cloud/multi-tenant/disabled flag forces WorkspaceDocumentBackend even for userId "1"
      daemonDisabled = true;
      expect(getServerDocumentBackend(LOCAL_DAEMON_OWNER_ID)).toBe(workspaceBackend);
      daemonDisabled = false;

      enforceAuth = true;
      expect(getServerDocumentBackend(LOCAL_DAEMON_OWNER_ID)).toBe(workspaceBackend);
      enforceAuth = false;

      isMultiTenant = true;
      expect(getServerDocumentBackend(LOCAL_DAEMON_OWNER_ID)).toBe(workspaceBackend);
      isMultiTenant = false;

      authProvider = "supabase";
      expect(getServerDocumentBackend(LOCAL_DAEMON_OWNER_ID)).toBe(workspaceBackend);
      authProvider = "oidc";
      expect(getServerDocumentBackend(LOCAL_DAEMON_OWNER_ID)).toBe(workspaceBackend);
      authProvider = undefined;

      usingDaemon = false;
      expect(getServerDocumentBackend(LOCAL_DAEMON_OWNER_ID)).toBe(workspaceBackend);

      // Cross-tenant isolation on WorkspaceDocumentBackend
      const wf = await Workflow.create<Workflow>({
        user_id: OWNER_ID,
        project_id: PROJECT_ID,
        name: "Tenant Private",
        graph: { nodes: [], edges: [] }
      });

      await expect(
        workspaceBackend.getSnapshot({
          userId: STRANGER_ID,
          kind: "workflow",
          id: wf.id
        })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);
      await expect(
        workspaceBackend.getDeltasSince({
          userId: STRANGER_ID,
          kind: "workflow",
          id: wf.id,
          fromRevision: 0
        })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);
      await expect(
        workspaceBackend.applyOp({
          userId: STRANGER_ID,
          kind: "workflow",
          id: wf.id,
          op: { op: "setWorkflowMeta", name: "Unauthorized" },
          expectedRevision: 0,
          mutationId: hexId(210)
        })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);
      await expect(
        workspaceBackend.emitUiHint({
          userId: STRANGER_ID,
          kind: "workflow",
          id: wf.id,
          hintType: "focus_nodes",
          payload: { nodeIds: [] }
        })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);
    });

    it("enforces WorkflowCollaborator editor access vs viewer and non-collaborator refusal", async () => {
      const wf = await Workflow.create<Workflow>({
        user_id: OWNER_ID,
        project_id: PROJECT_ID,
        name: "Collab Workflow",
        graph: { nodes: [], edges: [] }
      });
      await WorkflowCollaborator.upsert({
        workflowId: wf.id,
        userId: COLLAB_EDITOR_ID,
        role: "editor",
        invitedBy: OWNER_ID
      });
      await WorkflowCollaborator.upsert({
        workflowId: wf.id,
        userId: COLLAB_VIEWER_ID,
        role: "viewer",
        invitedBy: OWNER_ID
      });

      const backend = createServerWorkspaceDocumentBackend({
        workflowSaved: async () => undefined
      });

      // Editor can apply live ops via C++20 core
      const editorOp = await backend.applyOp({
        userId: COLLAB_EDITOR_ID,
        kind: "workflow",
        id: wf.id,
        op: {
          op: "addNode",
          node: { id: "collab_n1", type: "nodetool.text.Text" }
        },
        expectedRevision: 0,
        mutationId: hexId(220),
        nodeTypeContracts: CONFORMANCE_NODE_TYPE_CONTRACTS
      });
      expect(editorOp.revision).toBe(1);

      // Viewer can read snapshot and deltas, but is refused on applyOp / undo
      const viewerSnap = await backend.getSnapshot({
        userId: COLLAB_VIEWER_ID,
        kind: "workflow",
        id: wf.id
      });
      expect(viewerSnap.revision).toBe(1);

      await expect(
        backend.applyOp({
          userId: COLLAB_VIEWER_ID,
          kind: "workflow",
          id: wf.id,
          op: { op: "setWorkflowMeta", name: "Viewer Write" },
          expectedRevision: 1,
          mutationId: hexId(221)
        })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);

      await expect(
        backend.undo({
          userId: COLLAB_VIEWER_ID,
          kind: "workflow",
          id: wf.id,
          expectedRevision: 1,
          mutationId: hexId(222)
        })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);

      // Non-collaborator refused on read & write
      await expect(
        backend.getSnapshot({
          userId: STRANGER_ID,
          kind: "workflow",
          id: wf.id
        })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);

      // Owner undoing collaborator's edit requires allowCrossUserUndo: true
      await expect(
        backend.undo({
          userId: OWNER_ID,
          kind: "workflow",
          id: wf.id,
          expectedRevision: 1,
          mutationId: hexId(223)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentConflictError &&
          err.conflictCode === "cross_user_undo_confirmation_required"
      );

      const confirmedUndo = await backend.undo({
        userId: OWNER_ID,
        kind: "workflow",
        id: wf.id,
        expectedRevision: 1,
        mutationId: hexId(224),
        allowCrossUserUndo: true
      });
      expect(confirmedUndo.revision).toBe(2);
    });

    it("refuses unauthorized third-party asset IDs via checkSaveAttach on applyOp, undo, and redo, and keeps publishSave ref sets synchronized", async () => {
      await Asset.create<Asset>({
        id: ASSET_OWNED,
        user_id: OWNER_ID,
        project_id: PROJECT_ID,
        name: "owned.png",
        content_type: "image/png"
      });
      await Asset.create<Asset>({
        id: ASSET_THIRD_PARTY,
        user_id: STRANGER_ID,
        project_id: `personal:${STRANGER_ID}`,
        name: "private-stranger.png",
        content_type: "image/png"
      });

      const wf = await Workflow.create<Workflow>({
        user_id: OWNER_ID,
        project_id: PROJECT_ID,
        name: "Asset Attach Security",
        graph: { nodes: [], edges: [] }
      });

      const contracts = {
        ...CONFORMANCE_NODE_TYPE_CONTRACTS,
        "nodetool.image.Load": {
          properties: [{ name: "image", type: { type: "image" } }],
          outputs: [{ name: "output", type: { type: "image" } }]
        }
      };

      const backend = createServerWorkspaceDocumentBackend({
        workflowSaved: async () => undefined
      });

      // 1. checkSaveAttach refuses unauthorized third-party asset on applyOp
      await expect(
        backend.applyOp({
          userId: OWNER_ID,
          kind: "workflow",
          id: wf.id,
          op: {
            op: "addNode",
            node: {
              id: "n_bad",
              type: "nodetool.image.Load",
              data: { image: { uri: `asset://${ASSET_THIRD_PARTY}` } }
            }
          },
          expectedRevision: 0,
          mutationId: hexId(230),
          nodeTypeContracts: contracts
        })
      ).rejects.toBeInstanceOf(DocumentForbiddenError);

      expect(
        (
          await backend.getSnapshot({
            userId: OWNER_ID,
            kind: "workflow",
            id: wf.id
          })
        ).revision
      ).toBe(0);

      // 2. Owner's own asset succeeds and publishSave records ASSET_OWNED in nodetool_document_ref_sets
      const added = await backend.applyOp({
        userId: OWNER_ID,
        kind: "workflow",
        id: wf.id,
        op: {
          op: "addNode",
          node: {
            id: "n_owned",
            type: "nodetool.image.Load",
            data: { image: { uri: `asset://${ASSET_OWNED}` } }
          }
        },
        expectedRevision: 0,
        mutationId: hexId(231),
        nodeTypeContracts: contracts
      });
      expect(added.revision).toBe(1);
      expect(await DocumentRefs.namesFile("workflow", wf.id, ASSET_OWNED)).toBe(
        true
      );

      // 3. Remove node -> ASSET_OWNED no longer in current document or ref sets
      const removed = await backend.applyOp({
        userId: OWNER_ID,
        kind: "workflow",
        id: wf.id,
        op: { op: "removeNodes", ids: ["n_owned"], cascadeChildren: true },
        expectedRevision: 1,
        mutationId: hexId(232),
        nodeTypeContracts: contracts
      });
      expect(removed.revision).toBe(2);
      expect(await DocumentRefs.namesFile("workflow", wf.id, ASSET_OWNED)).toBe(
        false
      );

      // Simulate access revocation (asset now belongs to third party) ->
      // undo (re-introducing ASSET_OWNED) MUST be refused by checkSaveAttach!
      const db = getPortableDb();
      await db
        .update(assets)
        .set({ user_id: STRANGER_ID, project_id: `personal:${STRANGER_ID}` })
        .where(eq(assets.id, ASSET_OWNED));

      await expect(
        backend.undo({
          userId: OWNER_ID,
          kind: "workflow",
          id: wf.id,
          expectedRevision: 2,
          mutationId: hexId(233)
        })
      ).rejects.toBeInstanceOf(DocumentForbiddenError);

      expect(
        (
          await backend.getSnapshot({
            userId: OWNER_ID,
            kind: "workflow",
            id: wf.id
          })
        ).revision
      ).toBe(2);

      // 4. Restore ownership, undo twice back to rev 0 (so addNode(ASSET_OWNED) sits on the redo stack),
      // then revoke ownership again -> redo (re-introducing ASSET_OWNED) MUST be refused by checkSaveAttach!
      await db
        .update(assets)
        .set({ user_id: OWNER_ID, project_id: PROJECT_ID })
        .where(eq(assets.id, ASSET_OWNED));

      await backend.undo({
        userId: OWNER_ID,
        kind: "workflow",
        id: wf.id,
        expectedRevision: 2,
        mutationId: hexId(234)
      });
      expect(await DocumentRefs.namesFile("workflow", wf.id, ASSET_OWNED)).toBe(
        true
      );

      await backend.undo({
        userId: OWNER_ID,
        kind: "workflow",
        id: wf.id,
        expectedRevision: 3,
        mutationId: hexId(235)
      });
      expect(await DocumentRefs.namesFile("workflow", wf.id, ASSET_OWNED)).toBe(
        false
      );

      await db
        .update(assets)
        .set({ user_id: STRANGER_ID, project_id: `personal:${STRANGER_ID}` })
        .where(eq(assets.id, ASSET_OWNED));

      await expect(
        backend.redo({
          userId: OWNER_ID,
          kind: "workflow",
          id: wf.id,
          expectedRevision: 4,
          mutationId: hexId(236)
        })
      ).rejects.toBeInstanceOf(DocumentForbiddenError);

      expect(
        (
          await backend.getSnapshot({
            userId: OWNER_ID,
            kind: "workflow",
            id: wf.id
          })
        ).revision
      ).toBe(4);
    });

    it("acquires lockAccessEpochs and invokes host.workflowSaved on applyOp, undo, and redo", async () => {
      const wf = await Workflow.create<Workflow>({
        user_id: OWNER_ID,
        project_id: PROJECT_ID,
        name: "Epochs & Triggers",
        graph: { nodes: [], edges: [] }
      });

      const lockedKeyBatches: Array<readonly { kind: string; id: string }[]> = [];
      const workflowSaved = vi.fn(async () => undefined);

      const triggerContracts = {
        ...CONFORMANCE_NODE_TYPE_CONTRACTS,
        "nodetool.triggers.WebhookTrigger": {
          properties: [{ name: "path", type: { type: "str" }, default: "/hook" }],
          outputs: [{ name: "payload", type: { type: "any" } }]
        }
      };

      const backend = createServerWorkspaceDocumentBackend({
        workflowSaved,
        hooks: {
          lockAccessEpochs: async (keys) => {
            lockedKeyBatches.push(keys);
            await lockAccessEpochs(keys);
          }
        }
      });

      // applyOp -> locks epochs + triggers workflowSaved
      await backend.applyOp({
        userId: OWNER_ID,
        kind: "workflow",
        id: wf.id,
        op: {
          op: "addNode",
          node: { id: "trig1", type: "nodetool.triggers.WebhookTrigger" }
        },
        expectedRevision: 0,
        mutationId: hexId(240),
        nodeTypeContracts: triggerContracts
      });
      expect(workflowSaved).toHaveBeenCalledTimes(1);
      expect(lockedKeyBatches).toHaveLength(1);
      expect(lockedKeyBatches[0]).toContainEqual({
        kind: "workflow",
        id: wf.id
      });

      // undo -> locks epochs + triggers workflowSaved
      await backend.undo({
        userId: OWNER_ID,
        kind: "workflow",
        id: wf.id,
        expectedRevision: 1,
        mutationId: hexId(241)
      });
      expect(workflowSaved).toHaveBeenCalledTimes(2);
      expect(lockedKeyBatches).toHaveLength(2);

      // redo -> locks epochs + triggers workflowSaved
      await backend.redo({
        userId: OWNER_ID,
        kind: "workflow",
        id: wf.id,
        expectedRevision: 2,
        mutationId: hexId(242)
      });
      expect(workflowSaved).toHaveBeenCalledTimes(3);
      expect(lockedKeyBatches).toHaveLength(3);
      expect(workflowSaved.mock.calls[2]?.[0]).toMatchObject({
        id: wf.id,
        revision: 3
      });
    });
  }
);
