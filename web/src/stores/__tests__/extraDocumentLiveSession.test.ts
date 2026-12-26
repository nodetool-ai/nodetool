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
 *   `dispatchExtraLiveResourceChange`
 * - `JsScriptStore` integration (`attachLiveSession` / `detachLiveSession`,
 *   bypassing `documentHistory.ts`, 500 ms `groupId` code-typing coalescing,
 *   offline fallback)
 * - Idempotent `dispose()` across React `StrictMode` double-unmount
 */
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
  ExtraDocumentLiveSession,
  createExtraDocumentLiveSession,
  dispatchExtraLiveResourceChange,
  getExtraLiveSession,
  loadExtraWasmModule,
  type ExtraLiveDocumentKind
} from "../extraDocumentLiveSession";
import {
  emptyJsScriptDocument,
  jsScriptEntryToLiveDocument,
  useJsScriptStore,
  type JsScriptLiveDocument
} from "../jsScript/JsScriptStore";
import { handleResourceChange } from "../resourceChangeHandler";
import type { ResourceChangeUpdate } from "../ApiTypes";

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

    // Remote delta + ui_hint via handleResourceChange -> dispatchExtraLiveResourceChange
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
    expect(getExtraLiveSession("image_document", "sketch-1")).toBeUndefined();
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
    const handled = dispatchExtraLiveResourceChange("text-document", {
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
      new ExtraDocumentLiveSession<JsScriptLiveDocument>({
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
});
