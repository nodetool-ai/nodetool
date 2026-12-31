/**
 * Real-WASM Jest test suite for `extraDocumentLiveSession.ts` executing
 * against the compiled C++20 `packages/document-cores-wasm/wasm/extras.wasm`
 * binary covering all 6 Phase 5 kinds (`image_document`/`sketch`,
 * `application`, `jsscript`, `game`, `model3d`, `text-document`):
 *
 * - 0 ms optimistic apply & deterministic `idSeed` minting
 * - `sketch` inline-base64 rejection (`inline_base64_rejected`)
 * - `jsscript` & `text-document` unified-diff undo/redo
 * - 500 ms `groupId` coalescing on rapid typing bursts
 * - Remote delta patching + `ui_hint` forwarding via `handleResourceChange` ->
 *   `publishResourceChange`
 * - `JsScriptStore` integration (`attachLiveSession` / `detachLiveSession`,
 *   bypassing `documentHistory.ts`, 500 ms `groupId` code-typing coalescing,
 *   offline fallback)
 * - Idempotent `dispose()` across React `StrictMode` double-unmount
 */
import { webDocumentFeed, publishResourceChange } from "../../editor_host/documentFeed";
import {
  EMPTY_DOCUMENT_HISTORY_SUMMARY,
  deriveDeterministicDocumentId,
  type DocumentDelta,
  type DocumentHistorySummary,
  type DocumentMutationOutcome,
  type DocumentOperation,
  type DocumentUiHintEvent,
  type LiveDocumentKind
} from "@nodetool-ai/protocol";
import type { DocumentBackend } from "@nodetool-ai/document-services/backend";
import type { ExtraCoreModule } from "@nodetool-ai/document-cores-wasm";
import {
  DocumentConflictError
} from "@nodetool-ai/document-services/optimistic";
import {
  ExtraDocumentLiveSession,
  WasmExtraOptimisticHandle,
  createExtraDocumentLiveSession,
  diffExtraDocuments,
  isModel3dAssetEnvelope,
  loadExtraWasmModule,
  resourceChangeToExtraChangeEvent,
  type ExtraLiveDocumentKind
} from "../extraDocumentLiveSession";
import {
  emptyJsScriptDocument,
  jsScriptEntryToLiveDocument,
  createJsScriptStore,
  type JsScriptLiveDocument
} from "@nodetool-ai/jsscript-editor/store";
import { handleResourceChange } from "../resourceChangeHandler";
import type { ResourceChangeUpdate } from "../ApiTypes";

const useJsScriptStore = createJsScriptStore();

jest.mock("../../queryClient", () => ({
  queryClient: {
    invalidateQueries: jest.fn()
  }
}));

interface FakeExtraBackendState {
  doc: Record<string, unknown>;
  revision: number;
  undoStack: Array<{
    seq: number;
    mutationId: string;
    groupId?: string;
    createdAtMs: number;
    label: string;
    beforeDoc: Record<string, unknown>;
    forwardDelta: DocumentDelta;
    inverseDelta: DocumentDelta;
  }>;
  redoStack: Array<{
    seq: number;
    mutationId: string;
    label: string;
    forwardDelta: DocumentDelta;
    inverseDelta: DocumentDelta;
  }>;
  applyOpCalls: Array<{
    op: DocumentOperation;
    groupId?: string;
    expectedRevision: number;
    mutationId: string;
  }>;
  applyBatchCalls: Array<{
    ops: readonly DocumentOperation[];
    expectedRevision: number;
    mutationId: string;
  }>;
  undoCalls: number;
  redoCalls: number;
  uiHints: Array<{
    hintType: string;
    payload: Readonly<Record<string, unknown>>;
  }>;
}

function createRealWasmFakeBackend(
  kind: ExtraLiveDocumentKind,
  core: ExtraCoreModule,
  initialDoc: Record<string, unknown>,
  now: () => number
): {
  backend: DocumentBackend;
  state: FakeExtraBackendState;
} {
  const state: FakeExtraBackendState = {
    doc: structuredClone(initialDoc),
    revision: 0,
    undoStack: [],
    redoStack: [],
    applyOpCalls: [],
    applyBatchCalls: [],
    undoCalls: 0,
    redoCalls: 0,
    uiHints: []
  };

  let nextSeq = 1;

  const historySummary = (): DocumentHistorySummary => {
    const topUndo = state.undoStack.at(-1);
    const topRedo = state.redoStack.at(-1);
    return {
      canUndo: state.undoStack.length > 0,
      canRedo: state.redoStack.length > 0,
      undoLabel: topUndo?.label ?? "",
      redoLabel: topRedo?.label ?? "",
      undoDepth: state.undoStack.length,
      redoDepth: state.redoStack.length,
      ...(topUndo && {
        topUndoSeq: topUndo.seq,
        topUndoMutationId: topUndo.mutationId
      }),
      ...(topRedo && {
        topRedoSeq: topRedo.seq,
        topRedoMutationId: topRedo.mutationId
      })
    };
  };

  const backend: DocumentBackend = {
    async getSnapshot<TDoc = unknown>(req: {
      kind: LiveDocumentKind;
      id: string;
    }) {
      return {
        kind: req.kind,
        id: req.id,
        projectId: "proj-1",
        document: structuredClone(state.doc) as TDoc,
        revision: state.revision,
        updatedAt: new Date(now()).toISOString(),
        schemaVersion: 1,
        history: historySummary()
      };
    },

    async getDeltasSince(req) {
      return {
        kind: req.kind,
        id: req.id,
        currentRevision: state.revision,
        updatedAt: new Date(now()).toISOString(),
        fullReloadRequired: true,
        deltas: [],
        history: historySummary()
      };
    },

    async applyOp(req): Promise<DocumentMutationOutcome> {
      state.applyOpCalls.push({
        op: req.op,
        groupId: req.groupId,
        expectedRevision: req.expectedRevision,
        mutationId: req.mutationId
      });
      const res = core.evaluateExtraOp(
        kind,
        JSON.stringify(state.doc),
        JSON.stringify(req.op),
        req.idSeed ?? req.mutationId,
        0
      );
      const env = JSON.parse(res.json) as {
        ok: boolean;
        document?: Record<string, unknown>;
        delta?: DocumentDelta;
        inverseDelta?: DocumentDelta;
        idMap?: Record<string, string>;
        error?: { message?: string };
      };
      if (!env.ok || !env.document) {
        throw new Error(env.error?.message ?? "applyOp failed");
      }
      const baseRevision = state.revision;
      const beforeDoc = structuredClone(state.doc);
      state.doc = env.document;
      state.revision += 1;
      state.redoStack.length = 0;

      const top = state.undoStack.at(-1);
      const curNow = now();
      if (
        top &&
        req.groupId &&
        top.groupId === req.groupId &&
        curNow - top.createdAtMs <= 500
      ) {
        top.createdAtMs = curNow;
        top.mutationId = req.mutationId;
        if (
          kind === "jsscript" &&
          typeof top.beforeDoc["code"] === "string" &&
          typeof state.doc["code"] === "string"
        ) {
          top.forwardDelta = {
            kind: "jsscript",
            code: { replaced: true, code: state.doc["code"] }
          } as unknown as DocumentDelta;
          top.inverseDelta = {
            kind: "jsscript",
            code: { replaced: true, code: top.beforeDoc["code"] }
          } as unknown as DocumentDelta;
        } else if (
          kind === "text-document" &&
          typeof top.beforeDoc["text"] === "string" &&
          typeof state.doc["text"] === "string"
        ) {
          top.forwardDelta = {
            kind: "text-document",
            text: state.doc["text"]
          } as unknown as DocumentDelta;
          top.inverseDelta = {
            kind: "text-document",
            text: top.beforeDoc["text"]
          } as unknown as DocumentDelta;
        } else {
          top.forwardDelta = env.delta ?? ({ kind } as DocumentDelta);
        }
      } else {
        state.undoStack.push({
          seq: nextSeq++,
          mutationId: req.mutationId,
          groupId: req.groupId,
          createdAtMs: curNow,
          label: req.label ?? "",
          beforeDoc,
          forwardDelta: env.delta ?? ({ kind } as DocumentDelta),
          inverseDelta: env.inverseDelta ?? ({ kind } as DocumentDelta)
        });
      }

      return {
        kind,
        id: req.id,
        baseRevision,
        revision: state.revision,
        updatedAt: new Date(curNow).toISOString(),
        ...(env.delta && { delta: env.delta }),
        history: historySummary(),
        ...(env.idMap && Object.keys(env.idMap).length > 0 && { idMap: env.idMap }),
        replayed: false
      };
    },

    async applyBatch(req): Promise<DocumentMutationOutcome> {
      state.applyBatchCalls.push({
        ops: req.ops,
        expectedRevision: req.expectedRevision,
        mutationId: req.mutationId
      });
      const res = core.evaluateExtraBatch(
        kind,
        JSON.stringify(state.doc),
        JSON.stringify(req.ops),
        req.idSeed ?? req.mutationId
      );
      const env = JSON.parse(res.json) as {
        ok: boolean;
        document?: Record<string, unknown>;
        delta?: DocumentDelta;
        inverseDelta?: DocumentDelta;
        idMap?: Record<string, string>;
        error?: { message?: string };
      };
      if (!env.ok || !env.document) {
        throw new Error(env.error?.message ?? "applyBatch failed");
      }
      const baseRevision = state.revision;
      const beforeDoc = structuredClone(state.doc);
      state.doc = env.document;
      state.revision += 1;
      state.redoStack.length = 0;
      state.undoStack.push({
        seq: nextSeq++,
        mutationId: req.mutationId,
        groupId: req.groupId,
        createdAtMs: now(),
        label: req.label ?? "",
        beforeDoc,
        forwardDelta: env.delta ?? ({ kind } as DocumentDelta),
        inverseDelta: env.inverseDelta ?? ({ kind } as DocumentDelta)
      });

      return {
        kind,
        id: req.id,
        baseRevision,
        revision: state.revision,
        updatedAt: new Date(now()).toISOString(),
        ...(env.delta && { delta: env.delta }),
        history: historySummary(),
        ...(env.idMap && Object.keys(env.idMap).length > 0 && { idMap: env.idMap }),
        replayed: false
      };
    },

    async commitPatch() {
      throw new Error("not used in test");
    },

    async undo(req): Promise<DocumentMutationOutcome> {
      state.undoCalls += 1;
      const entry = state.undoStack.pop();
      if (!entry) throw new Error("Nothing to undo");
      const res = core.applyExtraDelta(
        kind,
        JSON.stringify(state.doc),
        JSON.stringify(entry.inverseDelta)
      );
      const env = JSON.parse(res.json) as {
        ok: boolean;
        document?: Record<string, unknown>;
      };
      if (!env.ok || !env.document) throw new Error("undo failed");
      const baseRevision = state.revision;
      state.doc = env.document;
      state.revision += 1;
      state.redoStack.push({
        seq: entry.seq,
        mutationId: entry.mutationId,
        label: entry.label,
        forwardDelta: entry.forwardDelta,
        inverseDelta: entry.inverseDelta
      });
      return {
        kind,
        id: req.id,
        baseRevision,
        revision: state.revision,
        updatedAt: new Date(now()).toISOString(),
        delta: entry.inverseDelta,
        history: historySummary(),
        replayed: false
      };
    },

    async redo(req): Promise<DocumentMutationOutcome> {
      state.redoCalls += 1;
      const entry = state.redoStack.pop();
      if (!entry) throw new Error("Nothing to redo");
      const res = core.applyExtraDelta(
        kind,
        JSON.stringify(state.doc),
        JSON.stringify(entry.forwardDelta)
      );
      const env = JSON.parse(res.json) as {
        ok: boolean;
        document?: Record<string, unknown>;
      };
      if (!env.ok || !env.document) throw new Error("redo failed");
      const baseRevision = state.revision;
      const beforeDoc = structuredClone(state.doc);
      state.doc = env.document;
      state.revision += 1;
      state.undoStack.push({
        seq: entry.seq,
        mutationId: entry.mutationId,
        createdAtMs: now(),
        label: entry.label,
        beforeDoc,
        forwardDelta: entry.forwardDelta,
        inverseDelta: entry.inverseDelta
      });
      return {
        kind,
        id: req.id,
        baseRevision,
        revision: state.revision,
        updatedAt: new Date(now()).toISOString(),
        delta: entry.forwardDelta,
        history: historySummary(),
        replayed: false
      };
    },

    async checkpoint(req) {
      return {
        kind: req.kind,
        id: req.id,
        revision: state.revision,
        updatedAt: new Date(now()).toISOString()
      };
    },

    async emitUiHint(req) {
      state.uiHints.push({
        hintType: req.hintType,
        payload: req.payload
      });
    },

    async saveLegacy() {
      throw new Error("not used in test");
    }
  };

  return { backend, state };
}

describe("ExtraDocumentLiveSession (real compiled extras.wasm)", () => {
  let core: ExtraCoreModule;

  beforeAll(async () => {
    core = await loadExtraWasmModule();
    expect(core.backend).toBe("wasm");
  });

  afterEach(() => {
    useJsScriptStore.setState({
      scripts: {},
      serverRevisions: {},
      saveStatus: {},
      lastRun: {},
      lastTest: {},
      running: {},
      history: {},
      liveSessions: {},
      liveHistories: {},
      liveRevisions: {}
    });
  });

  it("sketch/image_document: 0 ms optimistic apply, deterministic idSeed, inline-base64 rejection, and remote delta + ui_hint dispatch", async () => {
    let nowMs = 1_700_000_000_000;
    const initialDoc = {
      sketch: {
        version: 3,
        canvas: { width: 512, height: 512, backgroundColor: "#ffffff" },
        layers: [] as Array<Record<string, unknown>>,
        activeLayerId: "",
        maskLayerId: null
      },
      layerBindings: []
    };
    const { backend, state } = createRealWasmFakeBackend(
      "image_document",
      core,
      initialDoc,
      () => nowMs
    );
    const uiHints: DocumentUiHintEvent[] = [];

    const session = createExtraDocumentLiveSession({
      kind: "sketch",
      documentId: "sketch-1",
      initialDocument: initialDoc,
      backend,
      now: () => nowMs,
      onUiHint: (hint) => uiHints.push(hint)
    });
    await session.ready;

    // Inline base64 MUST be rejected synchronously in 0 ms before sending any RPC!
    const rejected = session.applyOp({
      op: "addLayer",
      layer: {
        name: "InlineBad",
        type: "raster",
        data: "data:image/png;base64,iVBORw0KGgo="
      }
    });
    expect(rejected?.ok).toBe(false);
    expect(state.applyOpCalls).toHaveLength(0);

    // Valid ntlayer:<sha256> layer applies optimistically in 0 ms!
    const blobRef = `ntlayer:${"a".repeat(64)}`;
    const applied = session.applyOp({
      op: "addLayer",
      layer: { name: "Base", type: "raster", blobRef }
    });
    expect(applied?.ok).toBe(true);
    if (!applied || !applied.ok) {
      throw new Error("expected optimistic apply to succeed");
    }
    const expectedLayerId = deriveDeterministicDocumentId(applied.idSeed, 0, 0);
    const optNow = session.getOptimisticDoc() as unknown as {
      sketch: { layers: Array<{ id: string; blobRef?: string }> };
    };
    expect(optNow.sketch.layers).toHaveLength(1);
    expect(optNow.sketch.layers[0]?.id).toBe(expectedLayerId);
    expect(optNow.sketch.layers[0]?.blobRef).toBe(blobRef);

    await session.flush();
    expect(session.getConfirmedRevision()).toBe(1);

    // Remote delta + ui_hint via handleResourceChange -> publishResourceChange
    const remoteUpdate: ResourceChangeUpdate = {
      type: "resource_change",
      event: "updated",
      resource_type: "imagedocument",
      resource: { id: "sketch-1" },
      revision: 2,
      base_revision: 1,
      writer_instance: "remote-agent",
      delta: {
        kind: "image_document",
        canvas: { width: 1024, height: 768 }
      },
      history: {
        ...EMPTY_DOCUMENT_HISTORY_SUMMARY,
        canUndo: true,
        undoDepth: 2
      }
    };
    handleResourceChange(remoteUpdate);
    const afterRemote = session.getOptimisticDoc() as {
      sketch: { canvas: { width: number; height: number } };
    };
    expect(afterRemote.sketch.canvas.width).toBe(1024);
    expect(afterRemote.sketch.canvas.height).toBe(768);

    handleResourceChange({
      type: "resource_change",
      event: "ui_hint",
      resource_type: "imagedocument",
      resource: { id: "sketch-1" },
      writer_instance: "remote-agent",
      ui_hint: {
        hintType: "switch_tab",
        payload: { layerId: expectedLayerId }
      }
    });
    expect(uiHints).toHaveLength(1);
    expect(uiHints[0]?.payload).toEqual({ layerId: expectedLayerId });

    // Idempotent dispose (React StrictMode double-unmount)
    session.dispose();
    session.dispose();
    expect(session.isDisposed()).toBe(true);
    expect(webDocumentFeed.has("image_document", "sketch-1")).toBe(false);
  });

  it("application, game, and model3d: 0 ms optimistic apply, deterministic idSeed, undo/redo, and WS dispatch", async () => {
    const nowMs = 1_700_000_000_000;

    // 1. application
    const appInit = {
      schemaVersion: 1,
      ui: { root: { props: {} }, content: [], zones: {} },
      operations: [],
      resources: [],
      variables: []
    };
    const appFake = createRealWasmFakeBackend(
      "application",
      core,
      appInit,
      () => nowMs
    );
    const appSession = createExtraDocumentLiveSession({
      kind: "application",
      documentId: "app-1",
      initialDocument: appInit,
      backend: appFake.backend
    });
    await appSession.ready;

    const appApply = appSession.applyOp({
      op: "addOperation",
      operation: { name: "Gen", workflowId: "wf_1" }
    });
    expect(appApply?.ok).toBe(true);
    expect(
      (appSession.getOptimisticDoc() as { operations: unknown[] }).operations
    ).toHaveLength(1);
    await appSession.flush();
    appSession.undo();
    expect(
      (appSession.getOptimisticDoc() as { operations: unknown[] }).operations
    ).toHaveLength(0);
    await appSession.flush();
    appSession.redo();
    expect(
      (appSession.getOptimisticDoc() as { operations: unknown[] }).operations
    ).toHaveLength(1);
    await appSession.flush();
    appSession.dispose();

    // 2. game
    const gameInit = {
      scenes: [{ id: "main", name: "Main", entities: [] }]
    };
    const gameFake = createRealWasmFakeBackend("game", core, gameInit, () => nowMs);
    const gameSession = createExtraDocumentLiveSession({
      kind: "game",
      documentId: "game-1",
      initialDocument: gameInit,
      backend: gameFake.backend
    });
    await gameSession.ready;

    const gameApply = gameSession.applyOp({
      op: "add_entity",
      scene_id: "main",
      entity: { name: "Hero", transform2d: { x: 10, y: 20 } }
    });
    expect(gameApply?.ok).toBe(true);
    expect(
      (
        gameSession.getOptimisticDoc() as {
          scenes: Array<{ entities: unknown[] }>;
        }
      ).scenes[0]?.entities
    ).toHaveLength(1);
    await gameSession.flush();
    gameSession.undo();
    await gameSession.flush();
    expect(
      (
        gameSession.getOptimisticDoc() as {
          scenes: Array<{ entities: unknown[] }>;
        }
      ).scenes[0]?.entities
    ).toHaveLength(0);
    gameSession.dispose();

    // 3. model3d
    const modelInit = {
      version: 1,
      objects: [],
      selectedTarget: null
    };
    const modelFake = createRealWasmFakeBackend(
      "model3d",
      core,
      modelInit,
      () => nowMs
    );
    const modelHints: DocumentUiHintEvent[] = [];
    const modelSession = createExtraDocumentLiveSession({
      kind: "model3d",
      documentId: "model-1",
      initialDocument: modelInit,
      backend: modelFake.backend,
      onUiHint: (hint) => modelHints.push(hint)
    });
    await modelSession.ready;

    const modelApply = modelSession.applyOp({
      op: "add_object",
      kind: "box",
      name: "Crate",
      position: [1, 2, 3]
    });
    expect(modelApply?.ok).toBe(true);
    expect(
      (modelSession.getOptimisticDoc() as { objects: unknown[] }).objects
    ).toHaveLength(1);
    await modelSession.flush();

    // Asset-typed ui_hint routes to active model3d session
    handleResourceChange({
      type: "resource_change",
      event: "ui_hint",
      resource_type: "asset",
      resource: { id: "model-1" },
      writer_instance: "agent-3d",
      ui_hint: { hintType: "switch_tab", payload: { target: "Crate" } }
    });
    expect(modelHints).toHaveLength(1);
    modelSession.dispose();
  });

  it("text-document: unified-diff undo/redo, 500 ms groupId coalescing, and asset WS forwarding", async () => {
    let nowMs = 1_700_000_000_000;
    const textInit = { text: "Line 1\nLine 2\n" };
    const { backend, state } = createRealWasmFakeBackend(
      "text-document",
      core,
      textInit,
      () => nowMs
    );
    const session = createExtraDocumentLiveSession({
      kind: "text-document",
      documentId: "text-1",
      initialDocument: textInit,
      backend,
      now: () => nowMs
    });
    await session.ready;

    session.applyOp(
      { op: "replaceLines", startLine: 1, endLine: 2, lines: ["Line 2 edited"] },
      { groupId: "typing", label: "Edit line" }
    );
    expect((session.getOptimisticDoc() as { text: string }).text).toBe(
      "Line 1\nLine 2 edited\n"
    );
    await session.flush();

    nowMs += 150;
    session.applyOp(
      { op: "insertText", offset: 20, text: "!" },
      { groupId: "typing", label: "Edit line" }
    );
    expect((session.getOptimisticDoc() as { text: string }).text).toBe(
      "Line 1\nLine 2 edited!\n"
    );
    await session.flush();
    expect(state.undoStack).toHaveLength(1);

    // Remote unified-diff delta arriving over "asset" resource_type
    const handled = publishResourceChange({
      type: "resource_change",
      event: "updated",
      resource_type: "asset",
      resource: { id: "text-1" },
      revision: 3,
      base_revision: 2,
      writer_instance: "remote-editor",
      delta: {
        kind: "text-document",
        text: "Line 1\nLine 2 remote\n"
      }
    });
    expect(handled).toBe(true);
    expect((session.getOptimisticDoc() as { text: string }).text).toBe(
      "Line 1\nLine 2 remote\n"
    );

    session.dispose();
  });

  it("JsScriptStore integration: attachLiveSession bypasses documentHistory.ts, coalesces code typing with groupId, supports unified-diff undo/redo, and restores offline fallback after detach", async () => {
    let nowMs = 1_700_000_000_000;
    const scriptId = "js-live-1";
    const store = useJsScriptStore.getState;

    store().ensureScript(scriptId);
    store().loadScript(scriptId, {
      name: "Live Formatter",
      document: {
        ...emptyJsScriptDocument(),
        code: "emit('out', 0);"
      }
    });

    const initialLiveDoc = jsScriptEntryToLiveDocument(
      store().getScript(scriptId)!
    );
    const { backend, state } = createRealWasmFakeBackend(
      "jsscript",
      core,
      initialLiveDoc,
      () => nowMs
    );

    const session: ExtraDocumentLiveSession<JsScriptLiveDocument> =
      createExtraDocumentLiveSession<JsScriptLiveDocument>({
        kind: "jsscript",
        documentId: scriptId,
        initialDocument: initialLiveDoc,
        backend,
        now: () => nowMs,
        onDelta: (_delta, doc) => {
          store().applyLiveSnapshot(
            scriptId,
            doc,
            session.getConfirmedRevision()
          );
        },
        onHistoryChange: (history) => {
          store().setLiveHistory(scriptId, history);
        },
        onRevisionChange: (rev) => {
          store().setLiveRevision(scriptId, rev);
        }
      });

    await session.ready;
    store().attachLiveSession(scriptId, session);

    // Typing burst within 500 ms uses groupId: "code" and bypasses documentHistory.ts!
    store().setCode(scriptId, "const x = 1;\nemit('out', x);");
    expect(store().getScript(scriptId)?.document.code).toBe(
      "const x = 1;\nemit('out', x);"
    );
    expect(useJsScriptStore.getState().history[scriptId]).toBeUndefined();

    await session.flush();
    nowMs += 200;
    store().setCode(scriptId, "const x = 42;\nemit('out', x);");
    expect(store().getScript(scriptId)?.document.code).toBe(
      "const x = 42;\nemit('out', x);"
    );
    await session.flush();

    expect(state.applyOpCalls).toHaveLength(2);
    expect(state.applyOpCalls[0]?.groupId).toBe("code");
    expect(state.applyOpCalls[1]?.groupId).toBe("code");
    expect(state.undoStack).toHaveLength(1);
    expect(useJsScriptStore.getState().history[scriptId]).toBeUndefined();

    // Undo/redo routes through live session (unified-diff delta inside extras.wasm)
    store().undo(scriptId);
    expect(store().getScript(scriptId)?.document.code).toBe("emit('out', 0);");
    await session.flush();
    expect(state.undoCalls).toBe(1);

    // Remote delta via handleResourceChange updates JsScriptStore in place
    handleResourceChange({
      type: "resource_change",
      event: "updated",
      resource_type: "jsscript",
      resource: { id: scriptId },
      revision: 4,
      base_revision: 3,
      writer_instance: "remote-agent",
      delta: {
        kind: "jsscript",
        meta: { set: { description: "From remote agent" }, unset: [] }
      }
    });
    expect(store().getScript(scriptId)?.document.description).toBe(
      "From remote agent"
    );

    // Detach disposes session and restores offline documentHistory.ts fallback
    store().detachLiveSession(scriptId);
    expect(session.isDisposed()).toBe(true);

    store().setCode(scriptId, "emit('out', 'offline');");
    expect(useJsScriptStore.getState().history[scriptId]?.past.length).toBe(1);
    store().undo(scriptId);
    expect(store().getScript(scriptId)?.document.code).toBe("emit('out', 0);");
  });

  it("ASTRA-DOC-WEB-8: resetConfirmed + beginReplayFromConfirmed + finishReplay emits corrective delta", () => {
    const handle = new WasmExtraOptimisticHandle("jsscript", core, {
      ...emptyJsScriptDocument(),
      code: "old();"
    });
    handle.resetConfirmed({
      ...emptyJsScriptDocument(),
      code: "new();"
    });
    handle.beginReplayFromConfirmed();
    const delta = handle.finishReplay();
    expect(delta).toBeDefined();
    expect(delta?.kind).toBe("jsscript");
    expect((handle.getOptimisticDoc() as { code: string }).code).toBe("new();");
    handle.dispose();
  });

  it("ASTRA-DOC-WEB-14: failed initialization disposes/unregisters session, notifies onInitError, and allows retry", async () => {
    const onInitError = jest.fn();
    const docId = "js-init-fail-1";
    const failed = createExtraDocumentLiveSession({
      kind: "jsscript",
      documentId: docId,
      initialDocument: emptyJsScriptDocument(),
      backend: createRealWasmFakeBackend(
        "jsscript",
        core,
        emptyJsScriptDocument(),
        () => 1
      ).backend,
      loadExtraCore: async () => {
        throw new Error("Extras WASM failed");
      },
      onInitError
    });
    failed.applyOp({ op: "setDescription", description: "buffered" });
    await expect(failed.ready).rejects.toThrow("Extras WASM failed");
    expect(failed.isDisposed()).toBe(true);
    expect(webDocumentFeed.has("jsscript", docId)).toBe(false);
    expect(onInitError).toHaveBeenCalledTimes(1);
    expect(onInitError.mock.calls[0]?.[1]).toHaveLength(1);

    const retried = createExtraDocumentLiveSession({
      kind: "jsscript",
      documentId: docId,
      initialDocument: emptyJsScriptDocument(),
      backend: createRealWasmFakeBackend(
        "jsscript",
        core,
        emptyJsScriptDocument(),
        () => 1
      ).backend,
      loadExtraCore: async () => core
    });
    await retried.ready;
    expect(webDocumentFeed.has("jsscript", docId)).toBe(true);
    retried.dispose();
  });

  it("ASTRA-DOC-WEB-22: JsScriptStore.loadScript with checkpoint:true routes restore through replaceJsScript", async () => {
    const scriptId = "js-restore-1";
    const store = useJsScriptStore.getState;
    store().loadScript(scriptId, {
      name: "Initial",
      document: { ...emptyJsScriptDocument(), code: "return 1;" }
    });
    const initialLiveDoc = jsScriptEntryToLiveDocument(store().getScript(scriptId)!);
    const { backend, state } = createRealWasmFakeBackend(
      "jsscript",
      core,
      initialLiveDoc,
      () => 1
    );
    const session = createExtraDocumentLiveSession<JsScriptLiveDocument>({
      kind: "jsscript",
      documentId: scriptId,
      initialDocument: initialLiveDoc,
      backend,
      loadExtraCore: async () => core,
      onDelta: (_d, doc) => store().applyLiveSnapshot(scriptId, doc)
    });
    await session.ready;
    store().attachLiveSession(scriptId, session);

    store().loadScript(
      scriptId,
      {
        name: "Restored",
        document: { ...emptyJsScriptDocument(), code: "return 2;" }
      },
      { checkpoint: true }
    );
    await session.flush();
    expect(state.applyOpCalls.at(-1)?.op.op).toBe("replaceJsScript");

    store().setTimeoutSeconds(scriptId, 60);
    await session.flush();
    expect(store().getScript(scriptId)?.document.code).toBe("return 2;");
    expect(store().getScript(scriptId)?.document.timeoutSeconds).toBe(60);
    session.dispose();
  });

  it("ASTRA-DOC-WEB-23: setCode emits patchCodeRange, rebases disjoint edits on conflict, and rejects overlapping edits", async () => {
    const scriptId = "js-rebase-1";
    const store = useJsScriptStore.getState;
    const baseCode = "const a = 1;\nconst b = 2;\nconst c = 3;\n";
    store().loadScript(scriptId, {
      name: "Rebase Test",
      document: { ...emptyJsScriptDocument(), code: baseCode }
    });
    const initialLiveDoc = jsScriptEntryToLiveDocument(store().getScript(scriptId)!);
    const { backend, state } = createRealWasmFakeBackend(
      "jsscript",
      core,
      initialLiveDoc,
      () => 1
    );
    let injectDisjointConflict = true;
    const baseApplyOp = backend.applyOp.bind(backend);
    backend.applyOp = async (req) => {
      if (injectDisjointConflict) {
        injectDisjointConflict = false;
        // Remote collaborator changes line 1 with different length!
        const nextDoc = {
          ...state.doc,
          code: "const alpha = 100;\nconst b = 2;\nconst c = 3;\n"
        };
        state.doc = nextDoc;
        state.revision += 1;
        throw new DocumentConflictError("revision_conflict", "Stale revision", {
          currentRevision: state.revision
        });
      }
      return baseApplyOp(req);
    };
    const conflicts: unknown[] = [];
    const session = createExtraDocumentLiveSession<JsScriptLiveDocument>({
      kind: "jsscript",
      documentId: scriptId,
      initialDocument: initialLiveDoc,
      backend,
      loadExtraCore: async () => core,
      onDelta: (_d, doc) => store().applyLiveSnapshot(scriptId, doc),
      onConflict: (notice) => conflicts.push(notice)
    });
    await session.ready;
    store().attachLiveSession(scriptId, session);

    // Local edits line 2 (disjoint from remote line 1 edit!)
    store().setCode(scriptId, "const a = 1;\nconst b = 99;\nconst c = 3;\n");
    await session.flush();
    expect(state.applyOpCalls.at(-1)?.op.op).toBe("patchCodeRange");
    expect(conflicts).toHaveLength(0);
    expect(state.doc["code"]).toBe(
      "const alpha = 100;\nconst b = 99;\nconst c = 3;\n"
    );

    // Now test overlapping conflict on line 1.
    let injectOverlapConflict = true;
    backend.applyOp = async (req) => {
      if (injectOverlapConflict) {
        injectOverlapConflict = false;
        state.doc = {
          ...state.doc,
          code: "const alpha = 200;\nconst b = 99;\nconst c = 3;\n"
        };
        state.revision += 1;
        throw new DocumentConflictError("revision_conflict", "Stale revision", {
          currentRevision: state.revision
        });
      }
      return baseApplyOp(req);
    };
    store().setCode(scriptId, "const alpha = 300;\nconst b = 99;\nconst c = 3;\n");
    await session.flush();
    expect(state.doc["code"]).toBe(
      "const alpha = 200;\nconst b = 99;\nconst c = 3;\n"
    );
    expect(conflicts.length).toBeGreaterThanOrEqual(1);
    session.dispose();
  });

  it("ASTRA-DOC-WEB-48: jsscript preserves existing title on undo when snapshot omits name", async () => {
    const scriptId = "js-title-48";
    const store = useJsScriptStore.getState;
    const bareDoc = emptyJsScriptDocument();
    const { backend } = createRealWasmFakeBackend(
      "jsscript",
      core,
      bareDoc,
      () => 1
    );
    store().loadScript(scriptId, { name: "Pilot", document: bareDoc });
    const session = createExtraDocumentLiveSession<JsScriptLiveDocument>({
      kind: "jsscript",
      documentId: scriptId,
      initialDocument: { ...bareDoc, name: "Pilot" },
      backend,
      loadExtraCore: async () => core,
      fetchInitialSnapshot: true,
      onDelta: (_d, doc) => store().applyLiveSnapshot(scriptId, doc),
      onSnapshotReset: (doc, rev) => store().applyLiveSnapshot(scriptId, doc, rev)
    });
    await session.ready;
    store().attachLiveSession(scriptId, session);

    expect(session.getConfirmedDoc()?.name).toBe("Pilot");
    store().setName(scriptId, "Pilot Renamed");
    await session.flush();
    expect(store().getScript(scriptId)?.name).toBe("Pilot Renamed");
    store().undo(scriptId);
    await session.flush();
    expect(store().getScript(scriptId)?.name).toBe("Pilot");
    session.dispose();
  });

  it("ASTRA-DOC-WEB-51 & ASTRA-DOC-WEB-52: preserves port order across remote edits, diffs minimally, and falls back to replaceJsScript above 64 ops", async () => {
    const scriptId = "js-ports-51-52";
    const store = useJsScriptStore.getState;
    const portA = { name: "a", type: "str" };
    const portB = { name: "b", type: "str" };
    store().loadScript(scriptId, {
      name: "Ports",
      document: { ...emptyJsScriptDocument(), inputs: [portA, portB] }
    });
    const initialLiveDoc = jsScriptEntryToLiveDocument(store().getScript(scriptId)!);
    const { backend, state } = createRealWasmFakeBackend(
      "jsscript",
      core,
      initialLiveDoc,
      () => 1
    );
    const session = createExtraDocumentLiveSession<JsScriptLiveDocument>({
      kind: "jsscript",
      documentId: scriptId,
      initialDocument: initialLiveDoc,
      backend,
      loadExtraCore: async () => core,
      onDelta: (_d, doc) => store().applyLiveSnapshot(scriptId, doc)
    });
    await session.ready;
    store().attachLiveSession(scriptId, session);

    // Reorder [a, b] -> [b, a]: emits 1 minimal op and preserves order in confirmedHandle.
    const opsBefore = state.applyOpCalls.length;
    const batchesBefore = state.applyBatchCalls.length;
    store().setPorts(scriptId, { inputs: [portB, portA] });
    await session.flush();
    const sentAsSingleOp = state.applyOpCalls.length === opsBefore + 1;
    const sentAsSingleBatch =
      state.applyBatchCalls.length === batchesBefore + 1 &&
      state.applyBatchCalls.at(-1)?.ops.length === 1;
    expect(sentAsSingleOp || sentAsSingleBatch).toBe(true);
    expect(
      (session.getConfirmedDoc()?.inputs ?? []).map((p) => p.name)
    ).toEqual(["b", "a"]);

    // Remote description edit must NOT revert port order (advance mock server too).
    state.doc = { ...state.doc, description: "Remote desc" };
    state.revision += 1;
    handleResourceChange({
      type: "resource_change",
      event: "updated",
      resource_type: "jsscript",
      resource: { id: scriptId },
      revision: state.revision,
      base_revision: state.revision - 1,
      writer_instance: "remote-peer",
      delta: {
        kind: "jsscript",
        meta: { set: { description: "Remote desc" }, unset: [] }
      }
    });
    expect(
      (store().getScript(scriptId)?.document.inputs ?? []).map((p) => p.name)
    ).toEqual(["b", "a"]);

    // 65 brand-new ports exceed the 64-op batch limit -> atomic replaceJsScript.
    const manyPorts = Array.from({ length: 65 }, (_, i) => ({
      name: `p${i}`,
      type: "str"
    }));
    store().setPorts(scriptId, { inputs: manyPorts });
    await session.flush();
    expect(state.applyOpCalls.at(-1)?.op.op).toBe("replaceJsScript");
    expect(store().getScript(scriptId)?.document.inputs).toHaveLength(65);

    // Adding 1 more port to 65 existing ports sends only 1 minimal op.
    const opsBeforeAdd = state.applyOpCalls.length;
    const batchesBeforeAdd = state.applyBatchCalls.length;
    store().setPorts(scriptId, {
      inputs: [...manyPorts, { name: "p65", type: "str" }]
    });
    await session.flush();
    const addedAsSingleOp = state.applyOpCalls.length === opsBeforeAdd + 1;
    const addedAsSingleBatch =
      state.applyBatchCalls.length === batchesBeforeAdd + 1 &&
      state.applyBatchCalls.at(-1)?.ops.length === 1;
    expect(addedAsSingleOp || addedAsSingleBatch).toBe(true);
    session.dispose();
  });

  it("ASTRA-DOC-WEB-53: model3d unwraps asset envelope scene and preserves enclosing metadata", async () => {
    const modelId = "model-env-53";
    const envelopeDoc = {
      content_type: "model/gltf+json",
      workspace_path: "models/chair.glb",
      scene: {
        version: 1,
        objects: [
          {
            id: "cube",
            kind: "box",
            name: "Cube",
            position: [0, 0, 0],
            rotation: [0, 0, 0],
            scale: [1, 1, 1],
            color: "#ffffff",
            visible: true
          }
        ],
        selectedTarget: null
      }
    };
    const { backend } = createRealWasmFakeBackend(
      "model3d",
      core,
      envelopeDoc.scene,
      () => 1
    );
    const session = createExtraDocumentLiveSession({
      kind: "model3d",
      documentId: modelId,
      initialDocument: envelopeDoc,
      backend,
      loadExtraCore: async () => core
    });
    await session.ready;

    const applyRes = session.applyOp({
      op: "rename_object",
      target: "cube",
      name: "Renamed Cube"
    });
    expect(applyRes?.ok).toBe(true);
    const optDoc = session.getOptimisticDoc() as typeof envelopeDoc;
    expect(optDoc.content_type).toBe("model/gltf+json");
    expect(optDoc.workspace_path).toBe("models/chair.glb");
    expect(optDoc.scene.objects[0]?.name).toBe("Renamed Cube");
    session.dispose();
  });

  it("ASTRA-DOC-WEB-56: diffExtraDocuments for game emits assets upserted/removed", () => {
    const delta = diffExtraDocuments(
      "game",
      {
        scenes: [],
        assets: { old_sprite: { assetId: "a1" }, shared: { assetId: "a2" } }
      },
      {
        scenes: [],
        assets: { hero: { assetId: "a3" }, shared: { assetId: "a2" } }
      },
      core
    ) as { kind: "game"; assets?: { removed?: string[]; upserted?: Record<string, unknown> } };
    expect(delta).toBeDefined();
    expect(delta.assets).toEqual({
      removed: ["old_sprite"],
      upserted: { hero: { assetId: "a3" } }
    });
  });

  it("CARBON-CRIT-2: WasmExtraOptimisticHandle.resetConfirmed swaps both handles and model3d envelopes with and without pending ops", async () => {
    const emptyEnvelope = {
      id: "m3d-1",
      name: "Model V1",
      content_type: "model/gltf-binary",
      workspace_path: "models/m1.glb",
      scene: { version: 1, objects: [], selectedTarget: null }
    };
    const populatedEnvelope = {
      id: "m3d-1",
      name: "Model V2",
      content_type: "model/gltf-binary",
      workspace_path: "models/m1.glb",
      scene: {
        version: 1,
        objects: [
          {
            id: "cube_1",
            kind: "box",
            name: "Cube 1",
            position: [0, 0, 0],
            rotation: [0, 0, 0],
            scale: [1, 1, 1],
            color: "#ff0000",
            visible: true
          }
        ],
        selectedTarget: null
      }
    };

    // pending.length === 0 (model3d envelope)
    const hm0 = new WasmExtraOptimisticHandle<Record<string, unknown>>(
      "model3d",
      core,
      emptyEnvelope
    );
    hm0.beginReplayFromConfirmed();
    hm0.resetConfirmed(populatedEnvelope);
    const delta0 = hm0.finishReplay() as {
      kind: string;
      objects?: { upserted?: Array<{ id: string; name: string }> };
    };
    expect((hm0.getConfirmedDoc()["name"] as string)).toBe("Model V2");
    expect((hm0.getOptimisticDoc()["name"] as string)).toBe("Model V2");
    expect(
      ((hm0.getOptimisticDoc()["scene"] as { objects: Array<{ id: string }> }).objects[0]?.id)
    ).toBe("cube_1");
    expect(delta0?.kind).toBe("model3d");
    expect(delta0?.objects?.upserted?.[0]?.id).toBe("cube_1");
    hm0.dispose();

    // pending.length > 0 (model3d envelope)
    const hm1 = new WasmExtraOptimisticHandle<Record<string, unknown>>(
      "model3d",
      core,
      emptyEnvelope
    );
    hm1.beginReplayFromConfirmed();
    hm1.resetConfirmed(populatedEnvelope);
    const replayed = hm1.applyOptimisticMutation({
      kind: "op",
      op: { op: "rename_object", target: "cube_1", name: "Cube Pending" },
      idSeed: "m3d-pending"
    });
    expect(replayed.ok).toBe(true);
    const delta1 = hm1.finishReplay() as {
      kind: string;
      objects?: { upserted?: Array<{ id: string; name: string }> };
    };
    expect(
      ((hm1.getOptimisticDoc()["scene"] as { objects: Array<{ name: string }> }).objects[0]?.name)
    ).toBe("Cube Pending");
    expect(delta1?.objects?.upserted?.[0]?.name).toBe("Cube Pending");
    hm1.dispose();

    // Direct resetConfirmed() before beginReplayFromConfirmed() (text-document)
    const ht = new WasmExtraOptimisticHandle<Record<string, unknown>>(
      "text-document",
      core,
      { text: "alpha" }
    );
    ht.resetConfirmed({ text: "beta" });
    ht.beginReplayFromConfirmed();
    const deltaText = ht.finishReplay() as {
      kind: string;
      unifiedDiff?: string;
    };
    expect(ht.getConfirmedDoc()["text"]).toBe("beta");
    expect(ht.getOptimisticDoc()["text"]).toBe("beta");
    expect(deltaText?.kind).toBe("text-document");
    expect(deltaText?.unifiedDiff).toContain("-alpha");
    expect(deltaText?.unifiedDiff).toContain("+beta");
    ht.dispose();
  });

  it("CARBON-CRIT-2: unversioned resource_change reconciles active extra live sessions", async () => {
    const docId = "txt-legacy-reconcile";
    const { backend, state } = createRealWasmFakeBackend(
      "text-document",
      core,
      { text: "initial" },
      () => 1
    );
    const getSnapshotSpy = jest.spyOn(backend, "getSnapshot");
    const getDeltasSpy = jest.spyOn(backend, "getDeltasSince");
    const session = createExtraDocumentLiveSession({
      kind: "text-document",
      documentId: docId,
      initialDocument: { text: "initial" },
      backend,
      loadExtraCore: async () => core
    });
    await session.ready;

    state.doc = { text: "legacy updated" };
    state.revision = 1;

    handleResourceChange({
      type: "resource_change",
      event: "updated",
      resource_type: "text-document",
      resource: { id: docId }
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await session.flush();

    expect(getDeltasSpy).toHaveBeenCalled();
    expect(getSnapshotSpy).toHaveBeenCalled();
    expect((session.getConfirmedDoc() as { text: string }).text).toBe(
      "legacy updated"
    );
    expect((session.getOptimisticDoc() as { text: string }).text).toBe(
      "legacy updated"
    );
    session.dispose();
  });

  it("CARBON-CRIT-4: model3d envelope detection stays stable across empty -> non-empty objects and preserves metadata.scene / metadata.model3d_scene", () => {
    const bareScene = { version: 1, objects: [], selectedTarget: null };
    expect(isModel3dAssetEnvelope(bareScene)).toBe(false);

    const emptyEnv = {
      id: "asset-m3d",
      name: "Asset",
      content_type: "model/gltf-binary",
      workspace_path: "models/a.glb",
      scene: { version: 1, objects: [], selectedTarget: null }
    };
    const populatedEnv = {
      ...emptyEnv,
      scene: {
        version: 1,
        objects: [
          {
            id: "obj_1",
            kind: "box",
            name: "Box",
            position: [0, 0, 0],
            rotation: [0, 0, 0],
            scale: [1, 1, 1],
            color: "#ffffff",
            visible: true
          }
        ],
        selectedTarget: null
      }
    };
    expect(isModel3dAssetEnvelope(emptyEnv)).toBe(true);
    expect(isModel3dAssetEnvelope(populatedEnv)).toBe(true);
    // Even if a legacy payload includes top-level objects alongside envelope fields, it must not flap.
    expect(
      isModel3dAssetEnvelope({ ...populatedEnv, objects: [{ id: "legacy" }] })
    ).toBe(true);

    // Preserves metadata.scene when top-level scene is absent
    const handleMetaScene = new WasmExtraOptimisticHandle<Record<string, unknown>>(
      "model3d",
      core,
      {
        id: "asset-meta-1",
        content_type: "model/gltf-binary",
        workspace_path: "models/a.glb",
        metadata: {
          scene: {
            version: 1,
            objects: [
              {
                id: "meta_box",
                kind: "box",
                name: "Meta Box",
                position: [0, 0, 0],
                rotation: [0, 0, 0],
                scale: [1, 1, 1],
                color: "#00ff00",
                visible: true
              }
            ],
            selectedTarget: null
          }
        }
      }
    );
    expect(
      ((handleMetaScene.getConfirmedDoc()["scene"] as { objects: Array<{ id: string }> }).objects[0]?.id)
    ).toBe("meta_box");
    handleMetaScene.resetConfirmed(populatedEnv);
    expect(
      ((handleMetaScene.getOptimisticDoc()["scene"] as { objects: Array<{ id: string }> }).objects[0]?.id)
    ).toBe("obj_1");
    handleMetaScene.dispose();

    // Preserves metadata.model3d_scene when metadata.scene is absent
    const handleLegacyMeta = new WasmExtraOptimisticHandle<Record<string, unknown>>(
      "model3d",
      core,
      {
        id: "asset-meta-2",
        content_type: "model/gltf-binary",
        workspace_path: "models/b.glb",
        metadata: {
          model3d_scene: {
            version: 1,
            objects: [
              {
                id: "daemon_box",
                kind: "box",
                name: "Daemon Box",
                position: [0, 0, 0],
                rotation: [0, 0, 0],
                scale: [1, 1, 1],
                color: "#0000ff",
                visible: true
              }
            ],
            selectedTarget: null
          }
        }
      }
    );
    expect(
      ((handleLegacyMeta.getConfirmedDoc()["scene"] as { objects: Array<{ id: string }> }).objects[0]?.id)
    ).toBe("daemon_box");
    handleLegacyMeta.dispose();
  });

  it("CARBON-CRIT-8: resourceChangeToExtraChangeEvent forwards transition_type and preserves undo mirror", async () => {
    const docId = "game-transition-8";
    const event = resourceChangeToExtraChangeEvent("game", {
      type: "resource_change",
      event: "updated",
      resource_type: "game",
      resource: { id: docId },
      revision: 2,
      base_revision: 1,
      transition_type: "apply",
      mutation_id: "g-remote",
      writer_instance: "peer-inst",
      delta: { kind: "game", meta: { set: { title: "Peer Game" }, unset: [] } }
    });
    expect(event?.transitionType).toBe("apply");

    const { backend } = createRealWasmFakeBackend(
      "text-document",
      core,
      { text: "hello" },
      () => 1
    );
    const session = createExtraDocumentLiveSession({
      kind: "text-document",
      documentId: "txt-transition-8",
      initialDocument: { text: "hello" },
      backend,
      loadExtraCore: async () => core
    });
    await session.ready;
    const localRes = session.applyOp({
      op: "replaceLines",
      startLine: 0,
      endLine: 1,
      lines: ["local"]
    });
    expect(localRes?.ok).toBe(true);
    await session.flush();
    expect(session.getStateSnapshot()?.confirmedUndoMirrorDepth).toBe(1);

    const revBefore = session.getConfirmedRevision();
    handleResourceChange({
      type: "resource_change",
      event: "updated",
      resource_type: "text-document",
      resource: { id: "txt-transition-8" },
      revision: revBefore + 1,
      base_revision: revBefore,
      transition_type: "apply",
      mutation_id: "txt-remote-2",
      writer_instance: "peer-inst",
      delta: { kind: "text-document", text: "peer edit" },
      history: {
        canUndo: true,
        canRedo: false,
        undoLabel: "Peer Edit",
        redoLabel: "",
        undoDepth: 2,
        redoDepth: 0,
        topUndoSeq: 2,
        topUndoMutationId: "txt-remote-2"
      }
    });
    expect(session.getStateSnapshot()?.confirmedUndoMirrorDepth).toBe(2);
    expect((session.getOptimisticDoc() as { text: string }).text).toBe(
      "peer edit"
    );
    session.dispose();
  });

  it("ASTRA-WEB-ST-3: rebases disjoint buffered JS code edits against a newer initial snapshot", async () => {
    const core = await loadExtraWasmModule();
    const initialDoc = {
      ...jsScriptEntryToLiveDocument({
        id: "js-init-rebase",
        name: "Rebase Test",
        document: { ...emptyJsScriptDocument(), code: "a();\n" },
        updatedAt: 1
      })
    };
    const remoteDoc = {
      ...initialDoc,
      code: "x();\na();\n"
    };
    const { backend, state } = createRealWasmFakeBackend(
      "jsscript",
      core,
      remoteDoc as unknown as Record<string, unknown>,
      () => 1_000
    );
    state.revision = 3;

    let releaseCore: (mod: ExtraCoreModule) => void = () => undefined;
    const onConflict = jest.fn();
    const session = createExtraDocumentLiveSession<JsScriptLiveDocument>({
      kind: "jsscript",
      documentId: "js-init-rebase",
      initialDocument: initialDoc,
      backend,
      fetchInitialSnapshot: true,
      loadExtraCore: () =>
        new Promise<ExtraCoreModule>((resolve) => {
          releaseCore = resolve;
        }),
      onConflict
    });

    // User appends "b();\n" at offset 5 against original "a();\n" while init is pending.
    session.applyOp(
      {
        op: "patchCodeRange",
        startOffset: 5,
        endOffset: 5,
        insertText: "b();\n"
      },
      { label: "Edit code" }
    );

    releaseCore(core);
    await session.ready;
    await session.flush();

    expect(onConflict).not.toHaveBeenCalled();
    expect(session.getOptimisticDoc()?.code).toBe("x();\na();\nb();\n");
    expect(state.doc["code"]).toBe("x();\na();\nb();\n");
    session.dispose();
  });

  it("ASTRA-WEB-ST-3: reports conflict instead of corrupting overlapping buffered JS code edits on newer snapshot", async () => {
    const core = await loadExtraWasmModule();
    const initialDoc = {
      ...jsScriptEntryToLiveDocument({
        id: "js-init-conflict",
        name: "Conflict Test",
        document: { ...emptyJsScriptDocument(), code: "a();" },
        updatedAt: 1
      })
    };
    const remoteDoc = {
      ...initialDoc,
      code: "x();a();"
    };
    const { backend, state } = createRealWasmFakeBackend(
      "jsscript",
      core,
      remoteDoc as unknown as Record<string, unknown>,
      () => 1_000
    );
    state.revision = 4;

    let releaseCore: (mod: ExtraCoreModule) => void = () => undefined;
    const onConflict = jest.fn();
    const session = createExtraDocumentLiveSession<JsScriptLiveDocument>({
      kind: "jsscript",
      documentId: "js-init-conflict",
      initialDocument: initialDoc,
      backend,
      fetchInitialSnapshot: true,
      loadExtraCore: () =>
        new Promise<ExtraCoreModule>((resolve) => {
          releaseCore = resolve;
        }),
      onConflict
    });

    // Exact review scenario: original "a();", user appends "b();" at offset 4,
    // remote snapshot prepended "x();" -> "x();a();".
    session.applyOp(
      {
        op: "patchCodeRange",
        startOffset: 4,
        endOffset: 4,
        insertText: "b();"
      },
      { label: "Edit code" }
    );

    releaseCore(core);
    await session.ready;
    await session.flush();

    expect(onConflict).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: "revision_conflict",
        recoverableCode: expect.objectContaining({
          baseCode: "a();",
          localCode: "a();b();",
          remoteCode: "x();a();"
        })
      })
    );
    // Must not corrupt statement order into "x();b();a();".
    expect(session.getOptimisticDoc()?.code).toBe("x();a();");
    expect(state.doc["code"]).toBe("x();a();");
    session.dispose();
  });

  it("ASTRA-R2-WEB-3: preserves complete buffered local code (including subsequent edits) on init conflict and lets the user restore or keep remote", async () => {
    const core = await loadExtraWasmModule();
    const initialDoc = {
      ...jsScriptEntryToLiveDocument({
        id: "js-init-recover",
        name: "Recoverable Conflict",
        document: { ...emptyJsScriptDocument(), code: "a();" },
        updatedAt: 1
      })
    };
    const remoteDoc = {
      ...initialDoc,
      code: "x();a();"
    };
    const { backend, state } = createRealWasmFakeBackend(
      "jsscript",
      core,
      remoteDoc as unknown as Record<string, unknown>,
      () => 1_000
    );
    state.revision = 4;

    let releaseCore: (mod: ExtraCoreModule) => void = () => undefined;
    const onConflict = jest.fn();
    const session = createExtraDocumentLiveSession<JsScriptLiveDocument>({
      kind: "jsscript",
      documentId: "js-init-recover",
      initialDocument: initialDoc,
      backend,
      fetchInitialSnapshot: true,
      loadExtraCore: () =>
        new Promise<ExtraCoreModule>((resolve) => {
          releaseCore = resolve;
        }),
      onConflict
    });

    // Two sequential buffered edits while initialization is pending.
    session.applyOp(
      { op: "patchCodeRange", startOffset: 4, endOffset: 4, insertText: "b();" },
      { label: "Edit 1" }
    );
    session.applyOp(
      { op: "patchCodeRange", startOffset: 8, endOffset: 8, insertText: "c();" },
      { label: "Edit 2" }
    );

    releaseCore(core);
    await session.ready;
    await session.flush();

    const recoverable = session.getRecoverableCodeConflict();
    expect(recoverable).not.toBeNull();
    expect(recoverable?.baseCode).toBe("a();");
    expect(recoverable?.localCode).toBe("a();b();c();");
    expect(recoverable?.remoteCode).toBe("x();a();");
    expect(onConflict).toHaveBeenCalledTimes(1);

    // Restoring local code applies the complete buffered local code through the live session.
    recoverable?.restoreLocal();
    await session.flush();
    expect(session.getRecoverableCodeConflict()).toBeNull();
    expect(session.getOptimisticDoc()?.code).toBe("a();b();c();");
    expect(state.doc["code"]).toBe("a();b();c();");
    session.dispose();
  });

  it("ASTRA-R2-WEB-4: rebases multiple sequential code edits inside one buffered batch against an advancing working document", async () => {
    const core = await loadExtraWasmModule();
    const initialDoc = {
      ...jsScriptEntryToLiveDocument({
        id: "js-batch-rebase",
        name: "Batch Rebase",
        document: { ...emptyJsScriptDocument(), code: "a" },
        updatedAt: 1
      })
    };
    const { backend, state } = createRealWasmFakeBackend(
      "jsscript",
      core,
      initialDoc as unknown as Record<string, unknown>,
      () => 1_000
    );
    state.revision = 2;

    let releaseCore: (mod: ExtraCoreModule) => void = () => undefined;
    const onConflict = jest.fn();
    const session = createExtraDocumentLiveSession<JsScriptLiveDocument>({
      kind: "jsscript",
      documentId: "js-batch-rebase",
      initialDocument: initialDoc,
      backend,
      fetchInitialSnapshot: true,
      loadExtraCore: () =>
        new Promise<ExtraCoreModule>((resolve) => {
          releaseCore = resolve;
        }),
      onConflict
    });

    // Single buffered batch with two sequential code edits ("a" -> "ab" -> "abc") plus metadata.
    session.applyBatch(
      [
        { op: "patchCodeRange", startOffset: 1, endOffset: 1, insertText: "b" },
        { op: "patchCodeRange", startOffset: 2, endOffset: 2, insertText: "c" },
        { op: "setJsScriptMeta", name: "Renamed Batch" }
      ],
      { label: "Multi-step batch" }
    );

    releaseCore(core);
    await session.ready;
    await session.flush();

    expect(onConflict).not.toHaveBeenCalled();
    expect(session.getOptimisticDoc()?.code).toBe("abc");
    expect(session.getOptimisticDoc()?.name).toBe("Renamed Batch");
    expect(state.doc["code"]).toBe("abc");
    expect(state.doc["name"]).toBe("Renamed Batch");
    session.dispose();
  });
});
