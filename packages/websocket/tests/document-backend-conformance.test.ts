/**
 * `DocumentBackend` conformance and R8/security verification suite
 * (Spec D2 §1, D7 Phase 1 Wave 2B, Testing Decisions §1 & §5).
 *
 * Runs the shared `runDocumentBackendConformanceSuite` against:
 * 1. `WorkspaceDocumentBackend` on local SQLite using native N-API `@nodetool-ai/document-cores`
 * 2. `WorkspaceDocumentBackend` on local SQLite using WASM fallback (`forceWasm: true`)
 * 3. Browser editor host through the tRPC HTTP adapter on SQLite and WASM
 * 4. `WorkspaceDocumentBackend` on PGlite PostgreSQL using `@nodetool-ai/document-cores`
 *
 * Plus R8 multi-tenant isolation, `WorkflowCollaborator` editor vs viewer/non-collaborator
 * authorization, `checkSaveAttach` refusal on unauthorized third-party asset IDs across
 * `applyOp` / `undo` / `redo`, `publishSave` ref updates, `lockAccessEpochs`, and
 * `host.workflowSaved` trigger sync tests.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { and, eq } from "drizzle-orm";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { createJsScriptInstance, emptyJsScriptDocument } from "@nodetool-ai/jsscript-editor/store";
import { connectJsScript } from "@nodetool-ai/jsscript-editor/sync";
import { exerciseScriptEditors } from "./document-backend-editors.js";
import { exerciseTimelineEditor, initialTimeline } from "./document-backend-timeline.js";
import { exerciseMarkdownEditor } from "./document-backend-markdown.js";
import {
  exerciseModel3DEditor,
  initialModelBytes,
  initialModelScene
} from "./document-backend-model3d.js";
import { exerciseSketchEditor } from "./document-backend-sketch.js";
import { createDefaultDocument } from "@nodetool-ai/sketch-editor/session";
import { encodeSketchLayerData } from "@nodetool-ai/protocol/api-schemas/sketch.js";
import { createServerHost, type ServerHost } from "@nodetool-ai/editor-host-server";
import { NodeRegistry } from "@nodetool-ai/node-sdk";
import { createWorkspaceUndoBlobStore } from "../src/lib/document-undo-blobs.js";
import {
  Application,
  Asset,
  DocumentCollaborator,
  DocumentRefs,
  ImageDocument,
  ImageDocumentVersion,
  JsScript,
  JsScriptVersion,
  Project,
  Script,
  Storyboard,
  TextDocumentVersion,
  TimelineSequence,
  TimelineSequenceVersion,
  Workflow,
  WorkflowCollaborator,
  assets,
  closeDb,
  documentRevisionDeltas,
  documentUndoEntries,
  games,
  getPortableDb,
  initTestDb,
  listApplicationVersions,
  lockAccessEpochs
} from "@nodetool-ai/models";
import { createWorkspace, PythonStdioBridge, type Workspace } from "@nodetool-ai/runtime";
import { FileStorageAdapter } from "@nodetool-ai/storage";
import {
  DaemonDocumentBackend,
  DocumentConflictError,
  DocumentForbiddenError,
  DocumentNotFoundError,
  DocumentValidationError,
  WorkspaceDocumentBackend,
  clearDocumentBackendResolver,
  setDocumentBackendResolver,
  type DocumentDaemonClient
} from "@nodetool-ai/document-services/backend";
import {
  DOCUMENT_LIVE_REQUIRED_CAPABILITIES,
  deriveDeterministicDocumentId
} from "@nodetool-ai/protocol";
import {
  clientProtocolVersion,
  SYNC_PROTOCOL_HEADER
} from "@nodetool-ai/protocol/api-schemas/sync.js";
import {
  CONFORMANCE_NODE_TYPE_CONTRACTS,
  runDocumentBackendConformanceSuite,
  type DocumentBackendConformanceFixture
} from "@nodetool-ai/document-client/testing";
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
import { appRouter } from "../src/trpc/router.js";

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

function createBrowserHost(getToken = () => OWNER_ID): ServerHost {
  const registry = new NodeRegistry();
  const pythonBridge = new PythonStdioBridge();
  return createServerHost({
    baseUrl: "https://editor.test",
    getToken,
    fetch(input, init) {
      const req = new Request(input, init);
      const userId = [OWNER_ID, COLLAB_EDITOR_ID].find(
        (id) => req.headers.get("authorization") === `Bearer ${id}`
      );
      return fetchRequestHandler({
        req,
        endpoint: "/trpc",
        router: appRouter,
        allowMethodOverride: true,
        createContext: () => ({
          userId: userId ?? null,
          clientProtocol: clientProtocolVersion(req.headers.get(SYNC_PROTOCOL_HEADER) ?? undefined),
          registry,
          apiOptions: { registry },
          pythonBridge,
          getPythonBridgeReady: () => false
        })
      });
    }
  });
}

async function createWorkspaceConformanceFixture(options: {
  readonly dialect: "sqlite" | "postgres";
  readonly forceWasm?: boolean;
  readonly expectedCoreBackend?: "napi" | "wasm";
  readonly browser?: boolean;
}): Promise<DocumentBackendConformanceFixture> {
  if (options.dialect === "sqlite") {
    await initTestDb();
  } else {
    await initPgliteDb();
  }
  await Project.create<Project>({
    id: PROJECT_ID,
    user_id: OWNER_ID,
    kind: "personal",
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
  const browser = options.browser ? createBrowserHost() : undefined;
  const collaborator = options.browser ? createBrowserHost(() => COLLAB_EDITOR_ID) : undefined;
  if (browser) {
    setDocumentBackendResolver(() => backend);
  }

  return {
    backend: browser && collaborator ? {
      ...browser.documents,
      applyOp(req) {
        const client = req.userId === COLLAB_EDITOR_ID ? collaborator : browser;
        return client.documents.applyOp(req);
      }
    } : backend,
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

    async saveWorkflowLegacy({ id, name, baseUpdatedAt }) {
      await backend.saveLegacy({
        kind: "workflow",
        userId: OWNER_ID,
        id,
        baseUpdatedAt,
        body: { name, graph: { nodes: [], edges: [] } }
      });
    },

    async seedJsScript() {
      const js = await JsScript.create<JsScript>({
        user_id: OWNER_ID,
        project_id: PROJECT_ID,
        name: "JS script conformance",
        document: JSON.stringify({
          schemaVersion: 1,
          description: "",
          code: "",
          inputs: [],
          outputs: [],
          secrets: [],
          timeoutSeconds: 30,
          tests: []
        }),
        revision: 0
      });
      return { id: js.id };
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
      browser?.dispose();
      collaborator?.dispose();
      backend.dispose();
      clearDocumentBackendResolver();
      resetServerDocumentBackendDefaults();
      await closeDb();
    }
  };
}

// ── 1. Shared conformance suite across SQLite N-API, SQLite WASM, and PGlite Postgres ──

const HAS_NATIVE_NAPI =
  (await createNativeDocumentCoreEvaluator({ forceWasm: false }).getBackendKind()) ===
  "napi";

if (HAS_NATIVE_NAPI) {
  runDocumentBackendConformanceSuite(
    "WorkspaceDocumentBackend (SQLite + native N-API)",
    () =>
      createWorkspaceConformanceFixture({
        dialect: "sqlite",
        forceWasm: false,
        expectedCoreBackend: "napi"
      }),
    { describe, it, expect }
  );
}

runDocumentBackendConformanceSuite(
  "WorkspaceDocumentBackend (SQLite + WASM fallback)",
  () =>
    createWorkspaceConformanceFixture({
      dialect: "sqlite",
      forceWasm: true,
      expectedCoreBackend: "wasm"
    }),
  { describe, it, expect }
);

runDocumentBackendConformanceSuite(
  "Server editor host (browser tRPC + SQLite + WASM)",
  () =>
    createWorkspaceConformanceFixture({
      dialect: "sqlite",
      forceWasm: true,
      expectedCoreBackend: "wasm",
      browser: true
    }),
  { describe, it, expect }
);

describe("Server editor host transport", () => {
  it("replays Sketch edits, remote changes, shared undo and reopen through both transports", async () => {
    const fixture = await createWorkspaceConformanceFixture({
      dialect: "sqlite", forceWasm: true, browser: true
    });
    const sketch = createDefaultDocument(8, 8);
    sketch.layers[0].data = encodeSketchLayerData(
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+p5VNhAAAAABJRU5ErkJggg==",
      { x: 2, y: 1, width: 1, height: 1 }
    );
    const document = { sketch, layerBindings: [] };
    const { id, revision } = await ImageDocument.create<ImageDocument>({
      user_id: OWNER_ID, project_id: PROJECT_ID, name: "Clouds", width: 8, height: 8,
      background_color: sketch.canvas.backgroundColor, document: JSON.stringify(document), revision: 0
    });
    const memory = createMemoryHost({
      userId: OWNER_ID, projectId: PROJECT_ID,
      documents: [{ id, kind: "image_document", document, revision }]
    });
    const server = createBrowserHost();
    try {
      expect(await exerciseSketchEditor(server, id)).toEqual(await exerciseSketchEditor(memory, id));
    } finally {
      memory.dispose();
      server.dispose();
      await fixture.cleanup();
    }
  }, 30_000);

  it("replays Script and Storyboard edits, remote changes, shared undo and reopen through both transports", async () => {
    const fixture = await createWorkspaceConformanceFixture({
      dialect: "sqlite", forceWasm: true, browser: true
    });
    const memory = createMemoryHost({ userId: OWNER_ID, projectId: PROJECT_ID });
    const server = createBrowserHost();
    try {
      expect(await exerciseScriptEditors(server, PROJECT_ID)).toEqual(
        await exerciseScriptEditors(memory, PROJECT_ID)
      );
    } finally {
      memory.dispose();
      server.dispose();
      await fixture.cleanup();
    }
  }, 30_000);

  it("replays Timeline edits, shared undo and reopen through both transports", async () => {
    const fixture = await createWorkspaceConformanceFixture({
      dialect: "sqlite", forceWasm: true, browser: true
    });
    const memory = createMemoryHost({ userId: OWNER_ID, projectId: PROJECT_ID });
    const server = createBrowserHost();
    try {
      const { id, revision } = await TimelineSequence.create<TimelineSequence>({
        user_id: OWNER_ID,
        project_id: PROJECT_ID,
        name: initialTimeline.name,
        fps: initialTimeline.fps,
        width: initialTimeline.width,
        height: initialTimeline.height,
        duration_ms: initialTimeline.durationMs,
        document: JSON.stringify(initialTimeline)
      });
      memory.seedDocument({ id, kind: "timeline", document: initialTimeline, revision });
      expect(await exerciseTimelineEditor(server, id)).toEqual(
        await exerciseTimelineEditor(memory, id)
      );
      expect(await TimelineSequenceVersion.listForTimeline(id)).toHaveLength(1);
    } finally {
      memory.dispose();
      server.dispose();
      await fixture.cleanup();
    }
  }, 30_000);

  it("replays the JS Script editor journey through both transports", async () => {
    const fixture = await createWorkspaceConformanceFixture({
      dialect: "sqlite", forceWasm: true, browser: true
    });
    const { id } = await fixture.seedJsScript();
    const memory = createMemoryHost({
      userId: OWNER_ID, projectId: PROJECT_ID,
      documents: [{ id, kind: "jsscript", name: "JS script conformance", document: emptyJsScriptDocument() }]
    });
    const server = createBrowserHost();
    const run = async (host: typeof memory | typeof server) => {
      const instance = createJsScriptInstance();
      const mounted = connectJsScript(instance, host, id);
      try {
        expect(await mounted.ready).toBe("ready");
        await instance.flush();
        const state = instance.store.getState();
        const session = state.liveSessions[id];
        const ref = { id, userId: OWNER_ID, kind: "jsscript" } as const;
        const revisions = [session.getConfirmedRevision()];
        state.setCode(id, "return 1;");
        expect(await instance.flush()).toMatchObject({ ok: true });
        revisions.push(session.getConfirmedRevision());
        const remote = {
          ...ref, expectedRevision: session.getConfirmedRevision(),
          mutationId: hexId(1011), editingInstance: hexId(1012),
          op: { op: "setCode", code: "return 2;" }
        } as const;
        await host.documents.applyOp(remote);
        await session.reconcile();
        revisions.push(session.getConfirmedRevision());
        expect(instance.store.getState().scripts[id].document.code).toBe("return 2;");
        await expect(host.documents.applyOp({
          ...remote, mutationId: hexId(1013), op: { op: "setCode", code: "stale" }
        })).rejects.toMatchObject({ code: expect.any(String) });
        state.undo(id);
        await instance.flush();
        revisions.push(session.getConfirmedRevision());
        expect(instance.store.getState().scripts[id].document.code).toBe("return 1;");
        await session.checkpoint({ saveType: "manual" });
        mounted.dispose();
        const reopened = createJsScriptInstance();
        const next = connectJsScript(reopened, host, id);
        try {
          expect(await next.ready).toBe("ready");
          await reopened.flush();
          const result = reopened.store.getState();
          const live = result.liveSessions[id];
          revisions.push(live.getConfirmedRevision());
          const { undoDepth, redoDepth, canUndo, canRedo } = live.getHistorySummary();
          const code = result.scripts[id].document.code;
          expect(code).toBe("return 1;");
          expect(revisions).toEqual([0, 1, 2, 3, 3]);
          return { revisions, code, undoDepth, redoDepth, canUndo, canRedo };
        } finally {
          next.dispose();
        }
      } finally {
        mounted.dispose();
      }
    };
    try {
      expect(await run(server)).toEqual(await run(memory));
    } finally {
      memory.dispose();
      server.dispose();
      await fixture.cleanup();
    }
  }, 30_000);

  it("catches up after another writer edits while the reader's token is expired", async () => {
    const fixture = await createWorkspaceConformanceFixture({
      dialect: "sqlite", forceWasm: true, browser: true
    });
    let token = OWNER_ID;
    const reader = createBrowserHost(() => token);
    try {
      const { id } = await fixture.seedJsScript();
      const ref = { id, userId: STRANGER_ID, kind: "jsscript" } as const;
      const { revision } = await reader.documents.getSnapshot(ref);
      token = "expired";
      await expect(reader.documents.getSnapshot(ref)).rejects.toBeInstanceOf(DocumentForbiddenError);
      await fixture.backend.applyOp({
        ...ref,
        userId: OWNER_ID,
        expectedRevision: revision,
        mutationId: hexId(1019),
        op: { op: "setCode", code: "return 42" }
      });
      token = OWNER_ID;
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      const reconcile = vi.fn(() =>
        reader.documents.getDeltasSince({ ...ref, fromRevision: revision })
      );
      const release = reader.documents.subscribe(ref.kind, id, reconcile);
      vi.advanceTimersByTime(5000);
      expect(reconcile).toHaveBeenCalledExactlyOnceWith(null);
      await expect(reconcile.mock.results[0].value).resolves.toMatchObject({
        fullReloadRequired: false,
        currentRevision: revision + 1,
        deltas: [{ mutationId: hexId(1019) }]
      });
      release();
      await expect(reader.documents.getSnapshot(ref)).resolves.toMatchObject({
        document: { code: "return 42" }
      });
    } finally {
      reader.dispose();
      vi.useRealTimers();
      await fixture.cleanup();
    }
  });

  it("creates and updates a detached JS script and refuses a stale draft", async () => {
    const fixture = await createWorkspaceConformanceFixture({ dialect: "sqlite" });
    const host = createBrowserHost();
    try {
      const draft = await host.jsScripts.create({
        id: hexId(1020),
        name: "Draft",
        projectId: PROJECT_ID
      });
      const input = {
        id: draft.id,
        document: { ...draft.document, code: "return 42" },
        baseUpdatedAt: draft.updatedAt,
        mutationId: hexId(1021)
      };
      const updated = await host.jsScripts.update(input);
      expect(updated.document.code).toBe("return 42");
      await expect(host.jsScripts.update(input)).resolves.toMatchObject({ replayed: true });
      await expect(host.jsScripts.update({
        ...input,
        mutationId: hexId(1022),
        name: "Overwritten"
      })).rejects.toMatchObject({ data: { code: "CONFLICT" } });
      await expect(host.jsScripts.get(draft.id)).resolves.toEqual(updated);
    } finally {
      host.dispose();
      await fixture.cleanup();
    }
  });
});

runDocumentBackendConformanceSuite(
  "WorkspaceDocumentBackend (PGlite PostgreSQL + document-cores)",
  () =>
    createWorkspaceConformanceFixture({
      dialect: "postgres",
      forceWasm: false
    }),
  { describe, it, expect }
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

// ── 3. Phase 3 Script & Storyboard conformance across SQLite N-API, SQLite WASM, and PGlite Postgres ──

describe.each([
  {
    label: HAS_NATIVE_NAPI
      ? "SQLite + native N-API"
      : "SQLite + default evaluator (WASM fallback)",
    dialect: "sqlite" as const,
    forceWasm: false,
    expectedBackend: (HAS_NATIVE_NAPI ? "napi" : "wasm") as "napi" | "wasm"
  },
  {
    label: "SQLite + WASM fallback",
    dialect: "sqlite" as const,
    forceWasm: true,
    expectedBackend: "wasm" as const
  },
  {
    label: HAS_NATIVE_NAPI
      ? "PGlite PostgreSQL + native N-API"
      : "PGlite PostgreSQL + document-cores",
    dialect: "postgres" as const,
    forceWasm: false,
    expectedBackend: undefined
  }
])(
  "Phase 3 script & storyboard DocumentBackend conformance ($label)",
  ({ dialect, forceWasm, expectedBackend }) => {
    let nowMs = 0;
    let bus: ResourceChangeBus;
    let backend: WorkspaceDocumentBackend;
    let uiHints: Array<{
      resourceType: string;
      id: string;
      hintType: string;
      payload: Readonly<Record<string, unknown>>;
      writerInstance?: string;
    }>;

    beforeEach(async () => {
      if (dialect === "sqlite") {
        await initTestDb();
      } else {
        await initPgliteDb();
      }
      await Project.create<Project>({
        id: PROJECT_ID,
        user_id: OWNER_ID,
        name: "Phase 3 Conformance Project"
      });
      await Project.create<Project>({
        id: `personal:${STRANGER_ID}`,
        user_id: STRANGER_ID,
        name: "Stranger Project"
      });
      clearDocumentBackendResolver();
      resetServerDocumentBackendDefaults();

      const evaluator = createNativeDocumentCoreEvaluator({ forceWasm });
      expect(evaluator.supportsKind("script")).toBe(true);
      expect(evaluator.supportsKind("storyboard")).toBe(true);
      const activeBackend = await evaluator.getBackendKind();
      if (expectedBackend !== undefined) {
        expect(activeBackend).toBe(expectedBackend);
      }

      nowMs = Date.parse("2026-12-26T18:00:00.000Z");
      bus = new ResourceChangeBus(`p3-conformance-${dialect}`);
      uiHints = [];
      bus.subscribe((signal) => {
        if ("event" in signal && signal.event === "ui_hint" && signal.ui_hint) {
          const change = signal as ResourceChange;
          uiHints.push({
            resourceType: change.resource_type,
            id: String(change.resource["id"] ?? ""),
            hintType: change.ui_hint.hintType,
            payload: change.ui_hint.payload,
            writerInstance: change.writer_instance
          });
        }
      });

      backend = createServerWorkspaceDocumentBackend({
        evaluator,
        bus,
        now: () => nowMs,
        workflowSaved: async () => undefined
      });
    });

    afterEach(async () => {
      clearDocumentBackendResolver();
      resetServerDocumentBackendDefaults();
      await closeDb();
    });

    it("script: applyOp, deterministic idSeed, applyBatch + failedIndex rollback, undo/redo + getDeltasSince contiguity, 500 ms groupId coalescing, checkpoint, emitUiHint, and DocumentCollaborator mayEdit", async () => {
      const script = await Script.create<Script>({
        user_id: OWNER_ID,
        project_id: PROJECT_ID,
        name: "Phase 3 Script",
        document: JSON.stringify({
          cast: [],
          sections: [{ id: "sec_1", title: "Act I", lines: [] }]
        })
      });

      const snap0 = await backend.getSnapshot<{
        cast: Array<{ id: string; name: string }>;
        sections: Array<{
          id: string;
          title?: string;
          lines: Array<{ id: string; text: string }>;
        }>;
      }>({
        userId: OWNER_ID,
        kind: "script",
        id: script.id
      });
      expect(snap0.revision).toBe(0);
      expect(snap0.document.sections).toHaveLength(1);

      // 1. applyOp with deterministic idSeed minting
      const addLineSeed = hexId(501);
      const o1 = await backend.applyOp({
        userId: OWNER_ID,
        kind: "script",
        id: script.id,
        op: { op: "addScriptLine", sectionId: "sec_1" },
        expectedRevision: 0,
        mutationId: hexId(502),
        idSeed: addLineSeed,
        label: "Add script line"
      });
      const mintedLineId = deriveDeterministicDocumentId(addLineSeed, 0, 0);
      expect(o1.revision).toBe(1);
      expect(o1.idMap).toEqual({ line: mintedLineId });

      // 2. applyBatch with deterministic idSeed (speaker + patchLineText)
      const batchSeed = hexId(503);
      const o2 = await backend.applyBatch({
        userId: OWNER_ID,
        kind: "script",
        id: script.id,
        ops: [
          { op: "addScriptSpeaker", name: "Narrator" },
          { op: "patchScriptLineText", lineId: mintedLineId, text: "Opening." }
        ],
        expectedRevision: 1,
        mutationId: hexId(504),
        idSeed: batchSeed,
        label: "Add speaker and text"
      });
      const mintedSpeakerId = deriveDeterministicDocumentId(batchSeed, 0, 0);
      expect(o2.revision).toBe(2);
      expect(o2.idMap?.["speaker"]).toBe(mintedSpeakerId);

      // 3. applyBatch failure -> atomic rollback with failedIndex = 1
      await expect(
        backend.applyBatch({
          userId: OWNER_ID,
          kind: "script",
          id: script.id,
          ops: [
            { op: "setScriptSectionTitle", sectionId: "sec_1", title: "Rolled Back" },
            { op: "removeScriptLine", lineId: "nonexistent_line" }
          ],
          expectedRevision: 2,
          mutationId: hexId(505)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentValidationError && err.failedIndex === 1
      );
      const snapAfterRollback = await backend.getSnapshot<{
        sections: Array<{ id: string; title?: string; lines: Array<{ id: string; text: string }> }>;
      }>({
        userId: OWNER_ID,
        kind: "script",
        id: script.id
      });
      expect(snapAfterRollback.revision).toBe(2);
      expect(snapAfterRollback.document.sections[0]?.title).toBe("Act I");

      // 4. 500 ms groupId coalescing -> 2 edits within 500 ms fold into 1 undo entry; 3rd edit after 600 ms creates a new entry
      await backend.applyOp({
        userId: OWNER_ID,
        kind: "script",
        id: script.id,
        op: { op: "patchScriptLineText", lineId: mintedLineId, text: "Opening line" },
        expectedRevision: 2,
        mutationId: hexId(506),
        groupId: `line:${mintedLineId}:text`,
        editingInstance: "tab-script-1"
      });
      nowMs += 200;
      const coalesced = await backend.applyOp({
        userId: OWNER_ID,
        kind: "script",
        id: script.id,
        op: { op: "patchScriptLineText", lineId: mintedLineId, text: "Opening line updated" },
        expectedRevision: 3,
        mutationId: hexId(507),
        groupId: `line:${mintedLineId}:text`,
        editingInstance: "tab-script-1"
      });
      expect(coalesced.revision).toBe(4);
      // rev 1 (addLine) + rev 2 (batch) + rev 3-4 (coalesced) = 3 undo entries
      expect(coalesced.history.undoDepth).toBe(3);

      nowMs += 600;
      const separate = await backend.applyOp({
        userId: OWNER_ID,
        kind: "script",
        id: script.id,
        op: { op: "patchScriptLineText", lineId: mintedLineId, text: "Opening line final" },
        expectedRevision: 4,
        mutationId: hexId(508),
        groupId: `line:${mintedLineId}:text`,
        editingInstance: "tab-script-1"
      });
      expect(separate.revision).toBe(5);
      expect(separate.history.undoDepth).toBe(4);

      // 5. Undo twice (rev 6 -> rev 7) then redo once (rev 8) + verify getDeltasSince contiguity
      const u1 = await backend.undo({
        userId: OWNER_ID,
        kind: "script",
        id: script.id,
        expectedRevision: 5,
        mutationId: hexId(509)
      });
      expect(u1.revision).toBe(6);

      const u2 = await backend.undo({
        userId: OWNER_ID,
        kind: "script",
        id: script.id,
        expectedRevision: 6,
        mutationId: hexId(510)
      });
      expect(u2.revision).toBe(7);

      const snapUndone = await backend.getSnapshot<{
        sections: Array<{ lines: Array<{ id: string; text: string }> }>;
      }>({
        userId: OWNER_ID,
        kind: "script",
        id: script.id
      });
      // Undoing the coalesced pair restored the text prior to the whole burst
      expect(snapUndone.document.sections[0]?.lines[0]?.text).toBe("Opening.");

      const r1 = await backend.redo({
        userId: OWNER_ID,
        kind: "script",
        id: script.id,
        expectedRevision: 7,
        mutationId: hexId(511)
      });
      expect(r1.revision).toBe(8);

      const snapRedone = await backend.getSnapshot<{
        sections: Array<{ lines: Array<{ id: string; text: string }> }>;
      }>({
        userId: OWNER_ID,
        kind: "script",
        id: script.id
      });
      // Redoing the coalesced pair restored the final composed text in 1 step
      expect(snapRedone.document.sections[0]?.lines[0]?.text).toBe(
        "Opening line updated"
      );

      const deltasSince = await backend.getDeltasSince({
        userId: OWNER_ID,
        kind: "script",
        id: script.id,
        fromRevision: 0
      });
      expect(deltasSince.fullReloadRequired).toBe(false);
      expect(deltasSince.currentRevision).toBe(8);
      expect(deltasSince.deltas.map((d) => d.revision)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8
      ]);
      expect(deltasSince.deltas.map((d) => d.transitionType)).toEqual([
        "apply",
        "apply",
        "apply",
        "apply",
        "apply",
        "undo",
        "undo",
        "redo"
      ]);

      // 6. checkpoint (script has no draft version table -> versionId omitted)
      const cp = await backend.checkpoint({
        userId: OWNER_ID,
        kind: "script",
        id: script.id,
        expectedRevision: 8,
        name: "Milestone 1"
      });
      expect(cp.revision).toBe(8);
      expect(cp.fileHash).toBeTruthy();
      expect(cp.versionId).toBeUndefined();

      // 7. emitUiHint broadcasts without mutating revision
      await backend.emitUiHint({
        userId: OWNER_ID,
        kind: "script",
        id: script.id,
        hintType: "switch_tab",
        payload: { lineId: mintedLineId },
        editingInstance: "agent-script"
      });
      expect(uiHints).toContainEqual({
        resourceType: "script",
        id: script.id,
        hintType: "switch_tab",
        payload: { lineId: mintedLineId },
        writerInstance: "agent-script"
      });

      // 8. DocumentCollaborator mayEdit (editor allowed, viewer read-only, stranger refused, cross-user undo guarded)
      await DocumentCollaborator.upsert({
        documentType: "script",
        documentId: script.id,
        userId: COLLAB_EDITOR_ID,
        role: "editor",
        invitedBy: OWNER_ID
      });
      await DocumentCollaborator.upsert({
        documentType: "script",
        documentId: script.id,
        userId: COLLAB_VIEWER_ID,
        role: "viewer",
        invitedBy: OWNER_ID
      });

      const editorEdit = await backend.applyOp({
        userId: COLLAB_EDITOR_ID,
        kind: "script",
        id: script.id,
        op: { op: "setScriptSectionTitle", sectionId: "sec_1", title: "Act I — Edited" },
        expectedRevision: 8,
        mutationId: hexId(512)
      });
      expect(editorEdit.revision).toBe(9);

      const viewerSnap = await backend.getSnapshot({
        userId: COLLAB_VIEWER_ID,
        kind: "script",
        id: script.id
      });
      expect(viewerSnap.revision).toBe(9);

      await expect(
        backend.applyOp({
          userId: COLLAB_VIEWER_ID,
          kind: "script",
          id: script.id,
          op: { op: "setScriptSectionTitle", sectionId: "sec_1", title: "Viewer Denied" },
          expectedRevision: 9,
          mutationId: hexId(513)
        })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);

      await expect(
        backend.getSnapshot({
          userId: STRANGER_ID,
          kind: "script",
          id: script.id
        })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);

      await expect(
        backend.undo({
          userId: OWNER_ID,
          kind: "script",
          id: script.id,
          expectedRevision: 9,
          mutationId: hexId(514)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentConflictError &&
          err.conflictCode === "cross_user_undo_confirmation_required"
      );

      const crossUndo = await backend.undo({
        userId: OWNER_ID,
        kind: "script",
        id: script.id,
        expectedRevision: 9,
        mutationId: hexId(515),
        allowCrossUserUndo: true
      });
      expect(crossUndo.revision).toBe(10);
    });

    it("storyboard: applyOp, deterministic idSeed, applyBatch + failedIndex rollback, undo/redo + getDeltasSince contiguity, 500 ms groupId coalescing, checkpoint, emitUiHint, and DocumentCollaborator mayEdit", async () => {
      const board = await Storyboard.create<Storyboard>({
        user_id: OWNER_ID,
        project_id: PROJECT_ID,
        name: "Phase 3 Storyboard",
        document: JSON.stringify({
          screenplay: null,
          shots: [],
          brief: "",
          style: "",
          entityIds: [],
          aspectRatio: "16:9",
          setupStage: "done",
          genre: "",
          directorModel: null,
          imageModel: null,
          videoModel: null
        })
      });

      const snap0 = await backend.getSnapshot<{
        shots: Array<{ id: string; index: number; action: string; scene_id?: string }>;
        brief: string;
      }>({
        userId: OWNER_ID,
        kind: "storyboard",
        id: board.id
      });
      const baseRev = snap0.revision;
      expect(baseRev).toBeGreaterThanOrEqual(0);
      expect(snap0.document.shots).toHaveLength(0);

      // 1. applyOp with deterministic idSeed minting
      const addShotSeed = hexId(601);
      const o1 = await backend.applyOp({
        userId: OWNER_ID,
        kind: "storyboard",
        id: board.id,
        op: { op: "addShot" },
        expectedRevision: baseRev,
        mutationId: hexId(602),
        idSeed: addShotSeed,
        label: "Add shot"
      });
      const mintedShot1 = deriveDeterministicDocumentId(addShotSeed, 0, 0);
      expect(o1.revision).toBe(baseRev + 1);
      expect(o1.idMap).toEqual({ shot: mintedShot1 });

      // 2. applyBatch with deterministic idSeed (add second shot + moveShot + patchShotField)
      const batchSeed = hexId(603);
      const o2 = await backend.applyBatch({
        userId: OWNER_ID,
        kind: "storyboard",
        id: board.id,
        ops: [
          { op: "addShot" },
          {
            op: "patchShotField",
            shotId: mintedShot1,
            field: "action",
            value: "Wide establishing shot"
          }
        ],
        expectedRevision: baseRev + 1,
        mutationId: hexId(604),
        idSeed: batchSeed,
        label: "Add second shot and describe first"
      });
      const mintedShot2 = deriveDeterministicDocumentId(batchSeed, 0, 0);
      expect(o2.revision).toBe(baseRev + 2);
      expect(o2.idMap?.["shot"]).toBe(mintedShot2);

      // 3. applyBatch failure -> atomic rollback with failedIndex = 1
      await expect(
        backend.applyBatch({
          userId: OWNER_ID,
          kind: "storyboard",
          id: board.id,
          ops: [
            { op: "setBoardMeta", brief: "Must roll back" },
            { op: "removeShot", shotId: "missing_shot_id" }
          ],
          expectedRevision: baseRev + 2,
          mutationId: hexId(605)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentValidationError && err.failedIndex === 1
      );
      const snapAfterRollback = await backend.getSnapshot<{ brief: string; shots: unknown[] }>({
        userId: OWNER_ID,
        kind: "storyboard",
        id: board.id
      });
      expect(snapAfterRollback.revision).toBe(baseRev + 2);
      expect(snapAfterRollback.document.brief).toBe("");
      expect(snapAfterRollback.document.shots).toHaveLength(2);

      // 4. 500 ms groupId coalescing on shot action typing burst
      await backend.applyOp({
        userId: OWNER_ID,
        kind: "storyboard",
        id: board.id,
        op: {
          op: "patchShotField",
          shotId: mintedShot1,
          field: "action",
          value: "Wide establishing shot at dawn"
        },
        expectedRevision: baseRev + 2,
        mutationId: hexId(606),
        groupId: `shot:${mintedShot1}:action`,
        editingInstance: "tab-sb-1"
      });
      nowMs += 250;
      const coalesced = await backend.applyOp({
        userId: OWNER_ID,
        kind: "storyboard",
        id: board.id,
        op: {
          op: "patchShotField",
          shotId: mintedShot1,
          field: "action",
          value: "Wide establishing shot at dawn over harbor"
        },
        expectedRevision: baseRev + 3,
        mutationId: hexId(607),
        groupId: `shot:${mintedShot1}:action`,
        editingInstance: "tab-sb-1"
      });
      expect(coalesced.revision).toBe(baseRev + 4);
      expect(coalesced.history.undoDepth).toBe(3);

      nowMs += 600;
      const moved = await backend.applyOp({
        userId: OWNER_ID,
        kind: "storyboard",
        id: board.id,
        op: {
          op: "moveShot",
          shotId: mintedShot2,
          sceneId: null,
          position: 0
        },
        expectedRevision: baseRev + 4,
        mutationId: hexId(608),
        editingInstance: "tab-sb-1"
      });
      expect(moved.revision).toBe(baseRev + 5);
      expect(moved.history.undoDepth).toBe(4);

      // 5. Undo twice then redo once + verify getDeltasSince contiguity
      const u1 = await backend.undo({
        userId: OWNER_ID,
        kind: "storyboard",
        id: board.id,
        expectedRevision: baseRev + 5,
        mutationId: hexId(609)
      });
      expect(u1.revision).toBe(baseRev + 6);

      const u2 = await backend.undo({
        userId: OWNER_ID,
        kind: "storyboard",
        id: board.id,
        expectedRevision: baseRev + 6,
        mutationId: hexId(610)
      });
      expect(u2.revision).toBe(baseRev + 7);

      const snapUndone = await backend.getSnapshot<{
        shots: Array<{ id: string; action: string }>;
      }>({
        userId: OWNER_ID,
        kind: "storyboard",
        id: board.id
      });
      expect(snapUndone.document.shots[0]?.id).toBe(mintedShot1);
      expect(snapUndone.document.shots[0]?.action).toBe("Wide establishing shot");

      const r1 = await backend.redo({
        userId: OWNER_ID,
        kind: "storyboard",
        id: board.id,
        expectedRevision: baseRev + 7,
        mutationId: hexId(611)
      });
      expect(r1.revision).toBe(baseRev + 8);

      const snapRedone = await backend.getSnapshot<{
        shots: Array<{ id: string; action: string }>;
      }>({
        userId: OWNER_ID,
        kind: "storyboard",
        id: board.id
      });
      expect(snapRedone.document.shots[0]?.action).toBe(
        "Wide establishing shot at dawn over harbor"
      );

      const deltasSince = await backend.getDeltasSince({
        userId: OWNER_ID,
        kind: "storyboard",
        id: board.id,
        fromRevision: baseRev
      });
      expect(deltasSince.fullReloadRequired).toBe(false);
      expect(deltasSince.currentRevision).toBe(baseRev + 8);
      expect(deltasSince.deltas.map((d) => d.revision)).toEqual([
        baseRev + 1,
        baseRev + 2,
        baseRev + 3,
        baseRev + 4,
        baseRev + 5,
        baseRev + 6,
        baseRev + 7,
        baseRev + 8
      ]);
      expect(deltasSince.deltas.map((d) => d.transitionType)).toEqual([
        "apply",
        "apply",
        "apply",
        "apply",
        "apply",
        "undo",
        "undo",
        "redo"
      ]);

      // 6. checkpoint (storyboard has no draft version table -> versionId omitted)
      const cp = await backend.checkpoint({
        userId: OWNER_ID,
        kind: "storyboard",
        id: board.id,
        expectedRevision: baseRev + 8,
        name: "Board Milestone"
      });
      expect(cp.revision).toBe(baseRev + 8);
      expect(cp.fileHash).toBeTruthy();
      expect(cp.versionId).toBeUndefined();

      // 7. emitUiHint broadcasts without mutating revision
      await backend.emitUiHint({
        userId: OWNER_ID,
        kind: "storyboard",
        id: board.id,
        hintType: "switch_tab",
        payload: { shotId: mintedShot1 },
        editingInstance: "agent-sb"
      });
      expect(uiHints).toContainEqual({
        resourceType: "storyboard",
        id: board.id,
        hintType: "switch_tab",
        payload: { shotId: mintedShot1 },
        writerInstance: "agent-sb"
      });

      // 8. DocumentCollaborator mayEdit (editor allowed, viewer read-only, stranger refused, cross-user undo guarded)
      await DocumentCollaborator.upsert({
        documentType: "storyboard",
        documentId: board.id,
        userId: COLLAB_EDITOR_ID,
        role: "editor",
        invitedBy: OWNER_ID
      });
      await DocumentCollaborator.upsert({
        documentType: "storyboard",
        documentId: board.id,
        userId: COLLAB_VIEWER_ID,
        role: "viewer",
        invitedBy: OWNER_ID
      });

      const editorEdit = await backend.applyOp({
        userId: COLLAB_EDITOR_ID,
        kind: "storyboard",
        id: board.id,
        op: { op: "setBoardMeta", brief: "Collaborator brief" },
        expectedRevision: baseRev + 8,
        mutationId: hexId(612)
      });
      expect(editorEdit.revision).toBe(baseRev + 9);

      const viewerSnap = await backend.getSnapshot({
        userId: COLLAB_VIEWER_ID,
        kind: "storyboard",
        id: board.id
      });
      expect(viewerSnap.revision).toBe(baseRev + 9);

      await expect(
        backend.applyOp({
          userId: COLLAB_VIEWER_ID,
          kind: "storyboard",
          id: board.id,
          op: { op: "setBoardMeta", brief: "Viewer denied" },
          expectedRevision: baseRev + 9,
          mutationId: hexId(613)
        })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);

      await expect(
        backend.getSnapshot({
          userId: STRANGER_ID,
          kind: "storyboard",
          id: board.id
        })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);

      await expect(
        backend.undo({
          userId: OWNER_ID,
          kind: "storyboard",
          id: board.id,
          expectedRevision: baseRev + 9,
          mutationId: hexId(614)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentConflictError &&
          err.conflictCode === "cross_user_undo_confirmation_required"
      );

      const crossUndo = await backend.undo({
        userId: OWNER_ID,
        kind: "storyboard",
        id: board.id,
        expectedRevision: baseRev + 9,
        mutationId: hexId(615),
        allowCrossUserUndo: true
      });
      expect(crossUndo.revision).toBe(baseRev + 10);
    });
  }
);

// ── 4. Phase 4 Timeline conformance across SQLite N-API, SQLite WASM, and PGlite Postgres ──

describe.each([
  {
    label: HAS_NATIVE_NAPI
      ? "SQLite + native N-API"
      : "SQLite + default evaluator (WASM fallback)",
    dialect: "sqlite" as const,
    forceWasm: false,
    expectedBackend: (HAS_NATIVE_NAPI ? "napi" : "wasm") as "napi" | "wasm"
  },
  {
    label: "SQLite + WASM fallback",
    dialect: "sqlite" as const,
    forceWasm: true,
    expectedBackend: "wasm" as const
  },
  {
    label: HAS_NATIVE_NAPI
      ? "PGlite PostgreSQL + native N-API"
      : "PGlite PostgreSQL + document-cores",
    dialect: "postgres" as const,
    forceWasm: false,
    expectedBackend: undefined
  }
])(
  "Phase 4 timeline DocumentBackend conformance ($label)",
  ({ dialect, forceWasm, expectedBackend }) => {
    let nowMs = 0;
    let bus: ResourceChangeBus;
    let backend: WorkspaceDocumentBackend;
    let uiHints: Array<{
      resourceType: string;
      id: string;
      hintType: string;
      payload: Readonly<Record<string, unknown>>;
      writerInstance?: string;
    }>;

    beforeEach(async () => {
      if (dialect === "sqlite") {
        await initTestDb();
      } else {
        await initPgliteDb();
      }
      await Project.create<Project>({
        id: PROJECT_ID,
        user_id: OWNER_ID,
        name: "Phase 4 Timeline Conformance Project"
      });
      await Project.create<Project>({
        id: `personal:${STRANGER_ID}`,
        user_id: STRANGER_ID,
        name: "Stranger Project"
      });
      clearDocumentBackendResolver();
      resetServerDocumentBackendDefaults();

      const evaluator = createNativeDocumentCoreEvaluator({ forceWasm });
      expect(evaluator.supportsKind("timeline")).toBe(true);
      const activeBackend = await evaluator.getBackendKind();
      if (expectedBackend !== undefined) {
        expect(activeBackend).toBe(expectedBackend);
      }

      nowMs = Date.parse("2026-12-26T20:00:00.000Z");
      bus = new ResourceChangeBus(`p4-conformance-${dialect}`);
      uiHints = [];
      bus.subscribe((signal) => {
        if ("event" in signal && signal.event === "ui_hint" && signal.ui_hint) {
          const change = signal as ResourceChange;
          uiHints.push({
            resourceType: change.resource_type,
            id: String(change.resource["id"] ?? ""),
            hintType: change.ui_hint.hintType,
            payload: change.ui_hint.payload,
            writerInstance: change.writer_instance
          });
        }
      });

      backend = createServerWorkspaceDocumentBackend({
        evaluator,
        bus,
        now: () => nowMs,
        workflowSaved: async () => undefined
      });
    });

    afterEach(async () => {
      clearDocumentBackendResolver();
      resetServerDocumentBackendDefaults();
      await closeDb();
    });

    it("timeline: applyOp, deterministic idSeed, applyBatch + failedIndex rollback, allowIndependent disjoint markers<->clips rebase + overlapping conflict, requiresMutationId, 500 ms groupId coalescing, undo/redo + getDeltasSince contiguity, checkpoint timeline_sequence_versions, emitUiHint, and DocumentCollaborator mayEdit", async () => {
      const seq = await TimelineSequence.create<TimelineSequence>({
        user_id: OWNER_ID,
        project_id: PROJECT_ID,
        name: "Phase 4 Timeline",
        fps: 30,
        width: 1920,
        height: 1080,
        duration_ms: 0,
        document: JSON.stringify({
          tracks: [],
          clips: [],
          markers: []
        })
      });

      const snap0 = await backend.getSnapshot<{
        tracks: Array<{ id: string; name: string; type: string }>;
        clips: Array<{ id: string; trackId: string; startMs: number; durationMs: number; name?: string }>;
        markers: Array<{ id: string; timeMs: number; label: string }>;
      }>({
        userId: OWNER_ID,
        kind: "timeline",
        id: seq.id
      });
      const baseRev = snap0.revision;
      expect(baseRev).toBeGreaterThanOrEqual(0);
      expect(snap0.document.tracks).toHaveLength(0);

      // 1. applyOp with deterministic idSeed minting (createTrack)
      const trackSeed = hexId(701);
      const o1 = await backend.applyOp({
        userId: OWNER_ID,
        kind: "timeline",
        id: seq.id,
        op: { op: "createTrack", type: "video", name: "V1" },
        expectedRevision: baseRev,
        mutationId: hexId(702),
        idSeed: trackSeed,
        label: "Create V1"
      });
      const mintedTrackId = deriveDeterministicDocumentId(trackSeed, 0, 0);
      expect(o1.revision).toBe(baseRev + 1);
      expect(o1.idMap).toEqual({ track: mintedTrackId });

      // 2. applyBatch with deterministic idSeed (addClip + markers.add)
      const batchSeed = hexId(703);
      const mutBatch = hexId(704);
      const o2 = await backend.applyBatch({
        userId: OWNER_ID,
        kind: "timeline",
        id: seq.id,
        ops: [
          {
            op: "addClip",
            clip: {
              trackId: mintedTrackId,
              name: "Intro",
              mediaType: "video",
              startMs: 0,
              durationMs: 4000,
              inPointMs: 0,
              outPointMs: 4000
            }
          },
          { op: "markers.add", timeMs: 1000, label: "Beat 1" }
        ],
        expectedRevision: baseRev + 1,
        mutationId: mutBatch,
        idSeed: batchSeed,
        label: "Add clip and marker"
      });
      const mintedClipId = deriveDeterministicDocumentId(batchSeed, 0, 0);
      const mintedMarkerId = deriveDeterministicDocumentId(batchSeed, 1, 0);
      expect(o2.revision).toBe(baseRev + 2);
      expect(o2.idMap?.["clip"]).toBe(mintedClipId);
      expect(o2.idMap?.["marker"]).toBe(mintedMarkerId);

      // 3. applyBatch failure -> atomic rollback with failedIndex = 1
      await expect(
        backend.applyBatch({
          userId: OWNER_ID,
          kind: "timeline",
          id: seq.id,
          ops: [
            { op: "markers.add", id: "m_rollback", timeMs: 2500, label: "Rollback" },
            { op: "removeTrack", trackId: "nonexistent_track" }
          ],
          expectedRevision: baseRev + 2,
          mutationId: hexId(705)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentValidationError && err.failedIndex === 1
      );
      const snapAfterRollback = await backend.getSnapshot<{
        markers: Array<{ id: string }>;
      }>({
        userId: OWNER_ID,
        kind: "timeline",
        id: seq.id
      });
      expect(snapAfterRollback.revision).toBe(baseRev + 2);
      expect(snapAfterRollback.document.markers.map((m) => m.id)).toEqual([
        mintedMarkerId
      ]);

      // 4. allowIndependent: true disjoint markers <-> clips rebase + overlapping conflicts
      const mutClipMove = hexId(706);
      const clipMoved = await backend.applyOp({
        userId: OWNER_ID,
        kind: "timeline",
        id: seq.id,
        op: { op: "moveClips", clipId: mintedClipId, deltaMs: 500 },
        expectedRevision: baseRev + 2,
        mutationId: mutClipMove,
        label: "Move clip"
      });
      expect(clipMoved.revision).toBe(baseRev + 3);

      // Stale marker edit at baseRev + 2 rebases cleanly over the clips edit!
      const mutMarkerRebased = hexId(707);
      const markerRebased = await backend.applyOp({
        userId: OWNER_ID,
        kind: "timeline",
        id: seq.id,
        op: { op: "markers.add", id: "m_disjoint", timeMs: 2000, label: "Chorus" },
        expectedRevision: baseRev + 2,
        allowIndependent: true,
        mutationId: mutMarkerRebased,
        label: "Add chorus marker"
      });
      expect(markerRebased.baseRevision).toBe(baseRev + 3);
      expect(markerRebased.revision).toBe(baseRev + 4);
      expect(markerRebased.rebasedFrom).toBe(baseRev + 2);

      // Reverse direction: stale clip trim at baseRev + 3 rebases cleanly over the markers edit!
      const clipRebased = await backend.applyOp({
        userId: OWNER_ID,
        kind: "timeline",
        id: seq.id,
        op: { op: "trimClip", clipId: mintedClipId, edge: "end", deltaMs: -500 },
        expectedRevision: baseRev + 3,
        allowIndependent: true,
        mutationId: hexId(708),
        label: "Trim clip"
      });
      expect(clipRebased.baseRevision).toBe(baseRev + 4);
      expect(clipRebased.revision).toBe(baseRev + 5);
      expect(clipRebased.rebasedFrom).toBe(baseRev + 3);

      // Overlapping domain (clips at stale baseRev + 4 where rev 5 was clips) MUST conflict!
      await expect(
        backend.applyOp({
          userId: OWNER_ID,
          kind: "timeline",
          id: seq.id,
          op: { op: "moveClips", clipId: mintedClipId, deltaMs: 100 },
          expectedRevision: baseRev + 4,
          allowIndependent: true,
          mutationId: hexId(709)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentConflictError &&
          err.conflictCode === "revision_conflict"
      );

      // 5. requiresMutationId: fails when dependency absent, succeeds when dependency committed
      await expect(
        backend.applyOp({
          userId: OWNER_ID,
          kind: "timeline",
          id: seq.id,
          op: { op: "markers.update", ids: ["m_disjoint"], patch: { label: "Blocked" } },
          expectedRevision: baseRev + 5,
          mutationId: hexId(710),
          requiresMutationId: hexId(9999)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentConflictError &&
          err.conflictCode === "dependency_failed"
      );

      const depOk = await backend.applyOp({
        userId: OWNER_ID,
        kind: "timeline",
        id: seq.id,
        op: {
          op: "markers.update",
          ids: ["m_disjoint"],
          patch: { label: "Chorus v1" }
        },
        expectedRevision: baseRev + 5,
        mutationId: hexId(711),
        requiresMutationId: mutMarkerRebased,
        groupId: "marker:m_disjoint:label",
        editingInstance: "tab-tl-1",
        label: "Rename marker"
      });
      expect(depOk.revision).toBe(baseRev + 6);
      const depthBeforeCoalesce = depOk.history.undoDepth;

      // 6. 500 ms groupId coalescing -> folds into 1 undo entry; undo reverts whole burst, redo restores final composed state
      nowMs += 200;
      const coalesced = await backend.applyOp({
        userId: OWNER_ID,
        kind: "timeline",
        id: seq.id,
        op: {
          op: "markers.update",
          ids: ["m_disjoint"],
          patch: { label: "Chorus Final" }
        },
        expectedRevision: baseRev + 6,
        mutationId: hexId(712),
        groupId: "marker:m_disjoint:label",
        editingInstance: "tab-tl-1",
        label: "Rename marker"
      });
      expect(coalesced.revision).toBe(baseRev + 7);
      expect(coalesced.history.undoDepth).toBe(depthBeforeCoalesce);

      // 7. Undo + Redo + getDeltasSince contiguity
      const u1 = await backend.undo({
        userId: OWNER_ID,
        kind: "timeline",
        id: seq.id,
        expectedRevision: baseRev + 7,
        mutationId: hexId(713)
      });
      expect(u1.revision).toBe(baseRev + 8);
      const snapAfterUndo = await backend.getSnapshot<{
        markers: Array<{ id: string; label: string }>;
      }>({
        userId: OWNER_ID,
        kind: "timeline",
        id: seq.id
      });
      expect(
        snapAfterUndo.document.markers.find((m) => m.id === "m_disjoint")?.label
      ).toBe("Chorus");

      const r1 = await backend.redo({
        userId: OWNER_ID,
        kind: "timeline",
        id: seq.id,
        expectedRevision: baseRev + 8,
        mutationId: hexId(714)
      });
      expect(r1.revision).toBe(baseRev + 9);
      const snapAfterRedo = await backend.getSnapshot<{
        markers: Array<{ id: string; label: string }>;
      }>({
        userId: OWNER_ID,
        kind: "timeline",
        id: seq.id
      });
      expect(
        snapAfterRedo.document.markers.find((m) => m.id === "m_disjoint")?.label
      ).toBe("Chorus Final");

      const deltasSince = await backend.getDeltasSince({
        userId: OWNER_ID,
        kind: "timeline",
        id: seq.id,
        fromRevision: baseRev
      });
      expect(deltasSince.fullReloadRequired).toBe(false);
      expect(deltasSince.currentRevision).toBe(baseRev + 9);
      expect(deltasSince.deltas.map((d) => d.revision)).toEqual([
        baseRev + 1,
        baseRev + 2,
        baseRev + 3,
        baseRev + 4,
        baseRev + 5,
        baseRev + 6,
        baseRev + 7,
        baseRev + 8,
        baseRev + 9
      ]);
      expect(deltasSince.deltas.map((d) => d.transitionType)).toEqual([
        "apply",
        "apply",
        "apply",
        "apply",
        "apply",
        "apply",
        "apply",
        "undo",
        "redo"
      ]);

      // 8. checkpoint creates a row in timeline_sequence_versions returning versionId
      const cp = await backend.checkpoint({
        userId: OWNER_ID,
        kind: "timeline",
        id: seq.id,
        expectedRevision: baseRev + 9,
        name: "Picture Lock v1",
        saveType: "checkpoint"
      });
      expect(cp.revision).toBe(baseRev + 9);
      expect(cp.versionId).toBeTruthy();
      expect(cp.fileHash).toBeTruthy();
      const versions = await TimelineSequenceVersion.listForTimeline(seq.id);
      expect(versions).toHaveLength(1);
      expect(versions[0]?.id).toBe(cp.versionId);
      expect(versions[0]?.name).toBe("Picture Lock v1");

      // 9. emitUiHint (timeline_seek) broadcasts without mutating revision
      await backend.emitUiHint({
        userId: OWNER_ID,
        kind: "timeline",
        id: seq.id,
        hintType: "timeline_seek",
        payload: { timeMs: 2000 },
        editingInstance: "agent-tl"
      });
      expect(uiHints).toContainEqual({
        resourceType: "timelinesequence",
        id: seq.id,
        hintType: "timeline_seek",
        payload: { timeMs: 2000 },
        writerInstance: "agent-tl"
      });

      // 10. DocumentCollaborator mayEdit (editor allowed, viewer read-only, stranger refused, cross-user undo guarded)
      await DocumentCollaborator.upsert({
        documentType: "timeline",
        documentId: seq.id,
        userId: COLLAB_EDITOR_ID,
        role: "editor",
        invitedBy: OWNER_ID
      });
      await DocumentCollaborator.upsert({
        documentType: "timeline",
        documentId: seq.id,
        userId: COLLAB_VIEWER_ID,
        role: "viewer",
        invitedBy: OWNER_ID
      });

      const editorEdit = await backend.applyOp({
        userId: COLLAB_EDITOR_ID,
        kind: "timeline",
        id: seq.id,
        op: { op: "setTimelineMeta", name: "Collab Edit" },
        expectedRevision: baseRev + 9,
        mutationId: hexId(715)
      });
      expect(editorEdit.revision).toBe(baseRev + 10);

      await expect(
        backend.applyOp({
          userId: COLLAB_VIEWER_ID,
          kind: "timeline",
          id: seq.id,
          op: { op: "setTimelineMeta", name: "Viewer Denied" },
          expectedRevision: baseRev + 10,
          mutationId: hexId(716)
        })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);

      await expect(
        backend.getSnapshot({
          userId: STRANGER_ID,
          kind: "timeline",
          id: seq.id
        })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);

      await expect(
        backend.undo({
          userId: OWNER_ID,
          kind: "timeline",
          id: seq.id,
          expectedRevision: baseRev + 10,
          mutationId: hexId(717)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentConflictError &&
          err.conflictCode === "cross_user_undo_confirmation_required"
      );

      const crossUndo = await backend.undo({
        userId: OWNER_ID,
        kind: "timeline",
        id: seq.id,
        expectedRevision: baseRev + 10,
        mutationId: hexId(718),
        allowCrossUserUndo: true
      });
      expect(crossUndo.revision).toBe(baseRev + 11);
    });
  }
);

// ── 5. Phase 5 All-6-Extra-Kinds conformance across SQLite N-API, SQLite WASM, and PGlite Postgres ──

describe.each([
  {
    label: HAS_NATIVE_NAPI
      ? "SQLite + native N-API"
      : "SQLite + default evaluator (WASM fallback)",
    dialect: "sqlite" as const,
    forceWasm: false,
    expectedBackend: (HAS_NATIVE_NAPI ? "napi" : "wasm") as "napi" | "wasm"
  },
  {
    label: "SQLite + WASM fallback",
    dialect: "sqlite" as const,
    forceWasm: true,
    expectedBackend: "wasm" as const
  },
  {
    label: HAS_NATIVE_NAPI
      ? "PGlite PostgreSQL + native N-API"
      : "PGlite PostgreSQL + document-cores",
    dialect: "postgres" as const,
    forceWasm: false,
    expectedBackend: undefined
  }
])(
  "Phase 5 all-6-extra-kinds DocumentBackend conformance ($label)",
  ({ dialect, forceWasm, expectedBackend }) => {
    let nowMs = 0;
    let bus: ResourceChangeBus;
    let backend: WorkspaceDocumentBackend;
    let workspace: Workspace;
    let tempDir: string;
    let uiHints: Array<{
      resourceType: string;
      id: string;
      hintType: string;
      payload: Readonly<Record<string, unknown>>;
      writerInstance?: string;
    }>;

    beforeEach(async () => {
      if (dialect === "sqlite") {
        await initTestDb();
      } else {
        await initPgliteDb();
      }
      await Project.create<Project>({
        id: PROJECT_ID,
        user_id: OWNER_ID,
        name: "Phase 5 Conformance Project"
      });
      clearDocumentBackendResolver();
      resetServerDocumentBackendDefaults();

      tempDir = await mkdtemp(join(tmpdir(), `nt-p5-conf-${dialect}-`));
      const adapter = new FileStorageAdapter(tempDir);
      workspace = createWorkspace(adapter, { localDir: tempDir });

      const blobs = createWorkspaceUndoBlobStore(workspace);
      const evaluator = createNativeDocumentCoreEvaluator({
        forceWasm, resolveUndoBlobStore: () => blobs
      });
      for (const k of [
        "workflow",
        "timeline",
        "script",
        "storyboard",
        "image_document",
        "application",
        "jsscript",
        "game",
        "model3d",
        "text-document"
      ] as const) {
        expect(evaluator.supportsKind(k)).toBe(true);
      }
      const activeBackend = await evaluator.getBackendKind();
      if (expectedBackend !== undefined) {
        expect(activeBackend).toBe(expectedBackend);
      }

      nowMs = Date.parse("2026-12-26T22:00:00.000Z");
      bus = new ResourceChangeBus(`p5-conformance-${dialect}`);
      uiHints = [];
      bus.subscribe((signal) => {
        if ("event" in signal && signal.event === "ui_hint" && signal.ui_hint) {
          const change = signal as ResourceChange;
          uiHints.push({
            resourceType: change.resource_type,
            id: String(change.resource["id"] ?? ""),
            hintType: change.ui_hint.hintType,
            payload: change.ui_hint.payload,
            writerInstance: change.writer_instance
          });
        }
      });

      backend = createServerWorkspaceDocumentBackend({
        evaluator,
        bus,
        now: () => nowMs,
        resolveWorkspace: () => workspace,
        resolveUndoBlobStore: () => blobs,
        workflowSaved: async () => undefined
      });
    });

    afterEach(async () => {
      clearDocumentBackendResolver();
      resetServerDocumentBackendDefaults();
      await closeDb();
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    });

    it("image_document/sketch: applyOp, idSeed, inline-base64 rejection, applyBatch + failedIndex rollback, undo/redo + getDeltasSince contiguity, image_document_versions checkpoint, and emitUiHint", async () => {
      const sketch = await ImageDocument.create<ImageDocument>({
        user_id: OWNER_ID,
        project_id: PROJECT_ID,
        name: "Conformance Sketch",
        width: 512,
        height: 512,
        background_color: "#ffffff",
        document: JSON.stringify({
          sketch: {
            version: 3,
            canvas: { width: 512, height: 512, backgroundColor: "#ffffff" },
            layers: [],
            activeLayerId: "",
            maskLayerId: null
          },
          layerBindings: []
        }),
        revision: 0
      });

      const baseRev = sketch.revision;
      const blobRef = `ntlayer:${"a".repeat(64)}`;

      // Inline base64 MUST be rejected natively by C++20 sketch core!
      await expect(
        backend.applyOp({
          userId: OWNER_ID,
          kind: "sketch" as "image_document",
          id: sketch.id,
          op: {
            op: "addLayer",
            layer: {
              name: "BadInline",
              type: "raster",
              data: "data:image/png;base64,iVBORw0KGgo="
            }
          },
          expectedRevision: baseRev,
          mutationId: hexId(8101)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentValidationError &&
          (err.details as { code?: string } | undefined)?.code ===
            "inline_base64_rejected"
      );

      // Valid applyOp via "sketch" alias with deterministic idSeed
      const seed = hexId(8102);
      const o1 = await backend.applyOp({
        userId: OWNER_ID,
        kind: "sketch" as "image_document",
        id: sketch.id,
        op: {
          op: "addLayer",
          layer: { name: "Base", type: "raster", blobRef }
        },
        expectedRevision: baseRev,
        mutationId: hexId(8103),
        idSeed: seed,
        label: "Add base layer"
      });
      const mintedLayerId = deriveDeterministicDocumentId(seed, 0, 0);
      expect(o1.revision).toBe(baseRev + 1);
      expect(o1.idMap).toEqual({ layer: mintedLayerId });

      // Atomic applyBatch + failedIndex rollback
      await expect(
        backend.applyBatch({
          userId: OWNER_ID,
          kind: "image_document",
          id: sketch.id,
          ops: [
            { op: "setCanvas", width: 1024, height: 768 },
            { op: "removeLayer", layerId: "missing_layer" }
          ],
          expectedRevision: baseRev + 1,
          mutationId: hexId(8104)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentValidationError && err.failedIndex === 1
      );

      const o2 = await backend.applyBatch({
        userId: OWNER_ID,
        kind: "image_document",
        id: sketch.id,
        ops: [
          { op: "setLayerOpacity", layerId: mintedLayerId, opacity: 0.5 },
          { op: "setCanvas", width: 1024, height: 768 }
        ],
        expectedRevision: baseRev + 1,
        mutationId: hexId(8105)
      });
      expect(o2.revision).toBe(baseRev + 2);

      // Undo -> Redo + getDeltasSince contiguity
      const u1 = await backend.undo({
        userId: OWNER_ID,
        kind: "image_document",
        id: sketch.id,
        expectedRevision: baseRev + 2,
        mutationId: hexId(8106)
      });
      expect(u1.revision).toBe(baseRev + 3);
      const r1 = await backend.redo({
        userId: OWNER_ID,
        kind: "image_document",
        id: sketch.id,
        expectedRevision: baseRev + 3,
        mutationId: hexId(8107)
      });
      expect(r1.revision).toBe(baseRev + 4);

      const deltas = await backend.getDeltasSince({
        userId: OWNER_ID,
        kind: "image_document",
        id: sketch.id,
        fromRevision: baseRev
      });
      expect(deltas.fullReloadRequired).toBe(false);
      expect(deltas.deltas.map((d) => d.revision)).toEqual([
        baseRev + 1,
        baseRev + 2,
        baseRev + 3,
        baseRev + 4
      ]);

      // checkpoint creates row in image_document_versions
      const cp = await backend.checkpoint({
        userId: OWNER_ID,
        kind: "image_document",
        id: sketch.id,
        expectedRevision: baseRev + 4,
        saveType: "checkpoint",
        name: "Sketch v1"
      });
      expect(cp.versionId).toMatch(/^[0-9a-f]{32}$/);
      const versions = await ImageDocumentVersion.listForDocument(sketch.id);
      expect(versions).toHaveLength(1);
      expect(versions[0]?.id).toBe(cp.versionId);

      // emitUiHint
      await backend.emitUiHint({
        userId: OWNER_ID,
        kind: "image_document",
        id: sketch.id,
        hintType: "switch_tab",
        payload: { layerId: mintedLayerId },
        editingInstance: "conf-sketch"
      });
      expect(uiHints).toContainEqual({
        resourceType: "imagedocument",
        id: sketch.id,
        hintType: "switch_tab",
        payload: { layerId: mintedLayerId },
        writerInstance: "conf-sketch"
      });
    });

    it("application: applyOp, idSeed, applyBatch + failedIndex rollback, undo/redo + getDeltasSince contiguity, strict application_versions exclusion, and emitUiHint", async () => {
      const app = await Application.create<Application>({
        user_id: OWNER_ID,
        project_id: PROJECT_ID,
        name: "Conformance App",
        description: "",
        document: JSON.stringify({
          schemaVersion: 1,
          ui: { root: { props: {} }, content: [], zones: {} },
          operations: [],
          resources: [],
          variables: []
        }),
        revision: 0
      });

      const seed = hexId(8201);
      const o1 = await backend.applyOp({
        userId: OWNER_ID,
        kind: "application",
        id: app.id,
        op: {
          op: "addOperation",
          operation: { name: "Generate", workflowId: "wf_1" }
        },
        expectedRevision: 0,
        mutationId: hexId(8202),
        idSeed: seed
      });
      const mintedOpId = deriveDeterministicDocumentId(seed, 0, 0);
      expect(o1.revision).toBe(1);
      expect(o1.idMap).toEqual({ operation: mintedOpId });

      await expect(
        backend.applyBatch({
          userId: OWNER_ID,
          kind: "application",
          id: app.id,
          ops: [
            { op: "setAppMeta", name: "Rolled Back" },
            { op: "removeOperation", operationId: "missing_op" }
          ],
          expectedRevision: 1,
          mutationId: hexId(8203)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentValidationError && err.failedIndex === 1
      );

      const o2 = await backend.applyBatch({
        userId: OWNER_ID,
        kind: "application",
        id: app.id,
        ops: [
          {
            op: "upsertUiNode",
            node: { type: "Button", props: { id: "btn1", label: "Run" } }
          },
          { op: "setAppMeta", name: "App v2" }
        ],
        expectedRevision: 1,
        mutationId: hexId(8204)
      });
      expect(o2.revision).toBe(2);

      const u1 = await backend.undo({
        userId: OWNER_ID,
        kind: "application",
        id: app.id,
        expectedRevision: 2,
        mutationId: hexId(8205)
      });
      expect(u1.revision).toBe(3);
      const r1 = await backend.redo({
        userId: OWNER_ID,
        kind: "application",
        id: app.id,
        expectedRevision: 3,
        mutationId: hexId(8206)
      });
      expect(r1.revision).toBe(4);

      const deltas = await backend.getDeltasSince({
        userId: OWNER_ID,
        kind: "application",
        id: app.id,
        fromRevision: 0
      });
      expect(deltas.fullReloadRequired).toBe(false);
      expect(deltas.deltas.map((d) => d.revision)).toEqual([1, 2, 3, 4]);

      // Strict application_versions exclusion across all saveTypes!
      for (const saveType of ["autosave", "manual", "checkpoint"] as const) {
        const cp = await backend.checkpoint({
          userId: OWNER_ID,
          kind: "application",
          id: app.id,
          expectedRevision: 4,
          saveType,
          name: `Draft ${saveType}`
        });
        expect(cp.versionId).toBeUndefined();
      }
      expect(await listApplicationVersions(app.id)).toHaveLength(0);

      await backend.emitUiHint({
        userId: OWNER_ID,
        kind: "application",
        id: app.id,
        hintType: "switch_tab",
        payload: { nodeId: "btn1" },
        editingInstance: "conf-app"
      });
      expect(uiHints).toContainEqual({
        resourceType: "application",
        id: app.id,
        hintType: "switch_tab",
        payload: { nodeId: "btn1" },
        writerInstance: "conf-app"
      });
    });

    it("jsscript: applyOp, 500 ms groupId coalescing, applyBatch + failedIndex rollback, undo/redo + getDeltasSince contiguity, js_script_versions checkpoint, and emitUiHint", async () => {
      const js = await JsScript.create<JsScript>({
        user_id: OWNER_ID,
        project_id: PROJECT_ID,
        name: "Conformance JsScript",
        document: JSON.stringify({
          schemaVersion: 1,
          description: "",
          code: "emit('out', 0);",
          inputs: [],
          outputs: [{ name: "out", type: "int" }],
          secrets: [],
          timeoutSeconds: 30,
          tests: []
        }),
        revision: 0
      });

      // 500 ms groupId coalescing on code typing
      await backend.applyOp({
        userId: OWNER_ID,
        kind: "jsscript",
        id: js.id,
        op: { op: "setCode", code: "const x = 1;\nemit('out', x);" },
        expectedRevision: 0,
        mutationId: hexId(8301),
        groupId: "code",
        editingInstance: "tab-js-1"
      });
      nowMs += 200;
      const coalesced = await backend.applyOp({
        userId: OWNER_ID,
        kind: "jsscript",
        id: js.id,
        op: { op: "setCode", code: "const x = 42;\nemit('out', x);" },
        expectedRevision: 1,
        mutationId: hexId(8302),
        groupId: "code",
        editingInstance: "tab-js-1"
      });
      expect(coalesced.revision).toBe(2);
      expect(coalesced.history.undoDepth).toBe(1);

      await expect(
        backend.applyBatch({
          userId: OWNER_ID,
          kind: "jsscript",
          id: js.id,
          ops: [
            { op: "setDescription", description: "Rolled Back" },
            { op: "removeInputPort", name: "nonexistent" }
          ],
          expectedRevision: 2,
          mutationId: hexId(8303)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentValidationError && err.failedIndex === 1
      );

      // Undo reverts entire coalesced typing burst; redo restores final composed code!
      const u1 = await backend.undo({
        userId: OWNER_ID,
        kind: "jsscript",
        id: js.id,
        expectedRevision: 2,
        mutationId: hexId(8304)
      });
      expect(u1.revision).toBe(3);
      const snapUndo = await backend.getSnapshot<{ code: string }>({
        userId: OWNER_ID,
        kind: "jsscript",
        id: js.id
      });
      expect(snapUndo.document.code).toBe("emit('out', 0);");

      const r1 = await backend.redo({
        userId: OWNER_ID,
        kind: "jsscript",
        id: js.id,
        expectedRevision: 3,
        mutationId: hexId(8305)
      });
      expect(r1.revision).toBe(4);
      const snapRedo = await backend.getSnapshot<{ code: string }>({
        userId: OWNER_ID,
        kind: "jsscript",
        id: js.id
      });
      expect(snapRedo.document.code).toBe("const x = 42;\nemit('out', x);");

      const deltas = await backend.getDeltasSince({
        userId: OWNER_ID,
        kind: "jsscript",
        id: js.id,
        fromRevision: 0
      });
      expect(deltas.fullReloadRequired).toBe(false);
      expect(deltas.deltas.map((d) => d.revision)).toEqual([1, 2, 3, 4]);

      const cp = await backend.checkpoint({
        userId: OWNER_ID,
        kind: "jsscript",
        id: js.id,
        expectedRevision: 4,
        saveType: "checkpoint",
        name: "JsScript v1"
      });
      expect(cp.versionId).toMatch(/^[0-9a-f]{32}$/);
      const versions = await JsScriptVersion.listForScript(js.id);
      expect(versions).toHaveLength(1);
      expect(versions[0]?.id).toBe(cp.versionId);

      await backend.emitUiHint({
        userId: OWNER_ID,
        kind: "jsscript",
        id: js.id,
        hintType: "switch_tab",
        payload: { tab: "code" },
        editingInstance: "conf-js"
      });
      expect(uiHints).toContainEqual({
        resourceType: "jsscript",
        id: js.id,
        hintType: "switch_tab",
        payload: { tab: "code" },
        writerInstance: "conf-js"
      });
    });

    it("game: applyOp, idSeed, applyBatch + failedIndex rollback, synchronous draft.json disk write, undo/redo + getDeltasSince contiguity, checkpoint (no version table), and emitUiHint", async () => {
      const gameId = hexId(8400);
      const nowIso = new Date(nowMs).toISOString();
      await workspace.write(
        "Games/Conf/draft.json",
        JSON.stringify({ scenes: [{ id: "main", name: "Main", entities: [] }] }, null, 2),
        "application/json"
      );
      await getPortableDb().insert(games).values({
        id: gameId,
        user_id: OWNER_ID,
        project_id: PROJECT_ID,
        workspace_id: "ws-conf-game",
        name: "Conf Game",
        source_root: "Games/Conf",
        current_revision: "rev-0",
        draft_updated_at: nowIso,
        draft_base_revision: "rev-0",
        draft_version_id: "",
        revision: 0,
        created_at: nowIso,
        updated_at: nowIso
      });

      const seed = hexId(8401);
      const o1 = await backend.applyOp({
        userId: OWNER_ID,
        kind: "game",
        id: gameId,
        op: {
          op: "add_entity",
          scene_id: "main",
          entity: { name: "Hero", transform2d: { x: 10, y: 20 } }
        },
        expectedRevision: 0,
        mutationId: hexId(8402),
        idSeed: seed
      });
      const mintedEntityId = deriveDeterministicDocumentId(seed, 0, 0);
      expect(o1.revision).toBe(1);
      expect(o1.idMap).toEqual({ entity: mintedEntityId });

      await expect(
        backend.applyBatch({
          userId: OWNER_ID,
          kind: "game",
          id: gameId,
          ops: [
            { op: "set_game", pixels_per_unit: 64 },
            { op: "remove_entity", entity_id: "missing_ent" }
          ],
          expectedRevision: 1,
          mutationId: hexId(8403)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentValidationError && err.failedIndex === 1
      );

      const u1 = await backend.undo({
        userId: OWNER_ID,
        kind: "game",
        id: gameId,
        expectedRevision: 1,
        mutationId: hexId(8404)
      });
      expect(u1.revision).toBe(2);
      const diskAfterUndo = JSON.parse(
        (await workspace.readText("Games/Conf/draft.json"))!
      );
      expect(diskAfterUndo.scenes[0].entities).toHaveLength(0);

      const r1 = await backend.redo({
        userId: OWNER_ID,
        kind: "game",
        id: gameId,
        expectedRevision: 2,
        mutationId: hexId(8405)
      });
      expect(r1.revision).toBe(3);

      const deltas = await backend.getDeltasSince({
        userId: OWNER_ID,
        kind: "game",
        id: gameId,
        fromRevision: 0
      });
      expect(deltas.fullReloadRequired).toBe(false);
      expect(deltas.deltas.map((d) => d.revision)).toEqual([1, 2, 3]);

      const cp = await backend.checkpoint({
        userId: OWNER_ID,
        kind: "game",
        id: gameId,
        expectedRevision: 3
      });
      expect(cp.versionId).toBeUndefined();

      await backend.emitUiHint({
        userId: OWNER_ID,
        kind: "game",
        id: gameId,
        hintType: "switch_tab",
        payload: { entityId: mintedEntityId },
        editingInstance: "conf-game"
      });
      expect(uiHints).toContainEqual({
        resourceType: "game",
        id: gameId,
        hintType: "switch_tab",
        payload: { entityId: mintedEntityId },
        writerInstance: "conf-game"
      });
    });

    it("replays GLB edits, competing saves, reopen and undo through both transports", async () => {
      const id = hexId(8550);
      const asset = {
        id,
        user_id: OWNER_ID,
        project_id: PROJECT_ID,
        name: "marker.glb",
        content_type: "model/gltf-binary",
        workspace_path: "Models/marker.glb",
        revision: 0
      };
      await workspace.write(asset.workspace_path, initialModelBytes, asset.content_type);
      await Asset.create(asset);
      setDocumentBackendResolver(() => backend);
      const server = createBrowserHost();
      const memory = createMemoryHost({
        userId: OWNER_ID,
        projectId: PROJECT_ID,
        documents: [{
          id, kind: "model3d", document: { ...asset, scene: initialModelScene },
          fileBytes: initialModelBytes
        }]
      });
      try {
        const result = await exerciseModel3DEditor({
          ...server,
          media: {
            ...server.media,
            async readBytes(locator) {
              expect(locator).toBe(`asset://${id}`);
              const file = await workspace.read(asset.workspace_path);
              if (!file) {
                throw new Error("Missing GLB");
              }
              return new Uint8Array(file).buffer;
            }
          }
        }, id, OWNER_ID);
        expect(result).toEqual(await exerciseModel3DEditor(memory, id, OWNER_ID));
      } finally {
        server.dispose();
        memory.dispose();
      }
    }, 30_000);

    it("model3d: rejects bare model asset without hydrated scene (ASTRA-DOC-BE-7)", async () => {
      const bareAssetId = hexId(8510);
      await Asset.create({
        id: bareAssetId,
        user_id: OWNER_ID,
        project_id: PROJECT_ID,
        name: "bare.glb",
        content_type: "model/gltf-binary",
        workspace_path: "Models/bare.glb",
        revision: 0
      });

      await expect(
        backend.applyOp({
          userId: OWNER_ID,
          kind: "model3d",
          id: bareAssetId,
          op: {
            op: "add_object",
            kind: "box",
            name: "Crate"
          },
          expectedRevision: 0,
          mutationId: hexId(8511)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentValidationError &&
          err.details?.["code"] === "model3d_codec_unavailable" &&
          err.details?.["reason"] === "missing_scene"
      );
    });

    it("model3d: applyOp, idSeed, applyBatch + failedIndex rollback, undo/redo + getDeltasSince contiguity, checkpoint (no version table), and emitUiHint", async () => {
      const assetId = hexId(8500);
      await Asset.create({
        id: assetId,
        user_id: OWNER_ID,
        project_id: PROJECT_ID,
        name: "scene.glb",
        content_type: "model/gltf-binary",
        workspace_path: "Models/scene.glb",
        metadata: { scene: { version: 1, objects: [], selectedTarget: null } },
        revision: 0
      });

      const seed = hexId(8501);
      const o1 = await backend.applyOp({
        userId: OWNER_ID,
        kind: "model3d",
        id: assetId,
        op: {
          op: "add_object",
          kind: "box",
          name: "Crate",
          position: [1, 2, 3]
        },
        expectedRevision: 0,
        mutationId: hexId(8502),
        idSeed: seed
      });
      const mintedObjId = deriveDeterministicDocumentId(seed, 0, 0);
      expect(o1.revision).toBe(1);
      expect(o1.idMap).toEqual({ object: mintedObjId });

      await expect(
        backend.applyBatch({
          userId: OWNER_ID,
          kind: "model3d",
          id: assetId,
          ops: [
            { op: "set_material_color", target: mintedObjId, color: "#ff0000" },
            { op: "delete_object", target: "missing_object" }
          ],
          expectedRevision: 1,
          mutationId: hexId(8503)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentValidationError && err.failedIndex === 1
      );

      const u1 = await backend.undo({
        userId: OWNER_ID,
        kind: "model3d",
        id: assetId,
        expectedRevision: 1,
        mutationId: hexId(8504)
      });
      expect(u1.revision).toBe(2);
      const r1 = await backend.redo({
        userId: OWNER_ID,
        kind: "model3d",
        id: assetId,
        expectedRevision: 2,
        mutationId: hexId(8505)
      });
      expect(r1.revision).toBe(3);

      const snap = await backend.getSnapshot<{
        scene: { objects: Array<{ id: string; name: string }> };
      }>({
        userId: OWNER_ID,
        kind: "model3d",
        id: assetId
      });
      expect(snap.document.scene.objects).toHaveLength(1);
      expect(snap.document.scene.objects[0]?.id).toBe(mintedObjId);

      const deltas = await backend.getDeltasSince({
        userId: OWNER_ID,
        kind: "model3d",
        id: assetId,
        fromRevision: 0
      });
      expect(deltas.fullReloadRequired).toBe(false);
      expect(deltas.deltas.map((d) => d.revision)).toEqual([1, 2, 3]);

      const cp = await backend.checkpoint({
        userId: OWNER_ID,
        kind: "model3d",
        id: assetId,
        expectedRevision: 3
      });
      expect(cp.versionId).toBeUndefined();

      await backend.emitUiHint({
        userId: OWNER_ID,
        kind: "model3d",
        id: assetId,
        hintType: "switch_tab",
        payload: { target: mintedObjId },
        editingInstance: "conf-model3d"
      });
      expect(uiHints).toContainEqual({
        resourceType: "model3d",
        id: assetId,
        hintType: "switch_tab",
        payload: { target: mintedObjId },
        writerInstance: "conf-model3d"
      });
    });

    it("replays Markdown edits, competing saves and reopen through both transports", async () => {
      const id = hexId(8650);
      const text = `# Notes\n\n![Photo](asset://${ASSET_OWNED})\n\nCaption\n`;
      const asset = {
        id,
        user_id: OWNER_ID,
        project_id: PROJECT_ID,
        name: "notes.md",
        content_type: "text/markdown",
        workspace_path: "Notes/notes.md",
        metadata: { keep: true },
        revision: 0
      };
      await workspace.write(asset.workspace_path, text, asset.content_type);
      await Asset.create(asset);
      setDocumentBackendResolver(() => backend);
      const server = createBrowserHost();
      const memory = createMemoryHost({
        userId: OWNER_ID,
        projectId: PROJECT_ID,
        documents: [{ id, kind: "text-document", document: { ...asset, text } }]
      });
      try {
        const result = await exerciseMarkdownEditor(server, id, text);
        expect(result).toEqual(await exerciseMarkdownEditor(memory, id, text));
        expect(await workspace.readText(asset.workspace_path)).toBe(result.text);
      } finally {
        server.dispose();
        memory.dispose();
      }
    }, 30_000);

    it("text-document: applyOp, 500 ms groupId coalescing, applyBatch + failedIndex rollback, unified-diff undo/redo + getDeltasSince contiguity, text_document_versions checkpoint, and emitUiHint", async () => {
      const docId = hexId(8600);
      await workspace.write("Notes/conf.md", "Alpha\nBeta\n", "text/markdown");
      await Asset.create({
        id: docId,
        user_id: OWNER_ID,
        project_id: PROJECT_ID,
        name: "conf.md",
        content_type: "text/markdown",
        workspace_path: "Notes/conf.md",
        metadata: { keep: "yes" },
        revision: 0
      });

      // Coalesced typing burst within 500 ms
      await backend.applyOp({
        userId: OWNER_ID,
        kind: "text-document",
        id: docId,
        op: { op: "insertText", offset: 5, text: "!" },
        expectedRevision: 0,
        mutationId: hexId(8601),
        groupId: "typing",
        editingInstance: "tab-text-1"
      });
      nowMs += 150;
      const coalesced = await backend.applyOp({
        userId: OWNER_ID,
        kind: "text-document",
        id: docId,
        op: { op: "insertText", offset: 6, text: "!" },
        expectedRevision: 1,
        mutationId: hexId(8602),
        groupId: "typing",
        editingInstance: "tab-text-1"
      });
      expect(coalesced.revision).toBe(2);
      expect(coalesced.history.undoDepth).toBe(1);
      expect(await workspace.readText("Notes/conf.md")).toBe("Alpha!!\nBeta\n");
      expect((await Asset.find(OWNER_ID, docId))?.metadata).toMatchObject({
        keep: "yes",
        document_blocks: {
          version: 1,
          blocks: [{ id: expect.stringMatching(/^[\da-f]{32}$/), hash: expect.any(String) }]
        }
      });

      await expect(
        backend.applyBatch({
          userId: OWNER_ID,
          kind: "text-document",
          id: docId,
          ops: [
            { op: "insertText", offset: 0, text: "# " },
            { op: "deleteRange", startOffset: 0, endOffset: 9999 }
          ],
          expectedRevision: 2,
          mutationId: hexId(8603)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentValidationError && err.failedIndex === 1
      );

      // Undo -> Redo + getDeltasSince contiguity
      const u1 = await backend.undo({
        userId: OWNER_ID,
        kind: "text-document",
        id: docId,
        expectedRevision: 2,
        mutationId: hexId(8604)
      });
      expect(u1.revision).toBe(3);
      expect(await workspace.readText("Notes/conf.md")).toBe("Alpha\nBeta\n");

      const r1 = await backend.redo({
        userId: OWNER_ID,
        kind: "text-document",
        id: docId,
        expectedRevision: 3,
        mutationId: hexId(8605)
      });
      expect(r1.revision).toBe(4);
      expect(await workspace.readText("Notes/conf.md")).toBe("Alpha!!\nBeta\n");

      const deltas = await backend.getDeltasSince({
        userId: OWNER_ID,
        kind: "text-document",
        id: docId,
        fromRevision: 0
      });
      expect(deltas.fullReloadRequired).toBe(false);
      expect(deltas.deltas.map((d) => d.revision)).toEqual([1, 2, 3, 4]);

      const cp = await backend.checkpoint({
        userId: OWNER_ID,
        kind: "text-document",
        id: docId,
        expectedRevision: 4,
        saveType: "checkpoint",
        name: "Doc v1"
      });
      expect(cp.versionId).toMatch(/^[0-9a-f]{32}$/);
      const versions = await TextDocumentVersion.listForAsset(docId);
      expect(versions).toHaveLength(1);
      expect(versions[0]?.id).toBe(cp.versionId);

      await backend.emitUiHint({
        userId: OWNER_ID,
        kind: "text-document",
        id: docId,
        hintType: "switch_tab",
        payload: { line: 1 },
        editingInstance: "conf-text"
      });
      expect(uiHints).toContainEqual({
        resourceType: "text-document",
        id: docId,
        hintType: "switch_tab",
        payload: { line: 1 },
        writerInstance: "conf-text"
      });
    });
  }
);
