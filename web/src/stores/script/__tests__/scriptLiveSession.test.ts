/**
 * @jest-environment jsdom
 *
 * Real-WASM (`script.wasm`) integration tests for `scriptLiveSession.ts` and
 * `ScriptStore.ts` Phase 3 Wave 2B migration:
 * - 0 ms optimistic local apply while server RPC is deferred
 * - per-tab `documentHistory.ts` bypass when live session is attached (preserving offline fallback)
 * - 500 ms `groupId` typing burst coalescing
 * - remote delta patching + `ui_hint` routing via `ResourceChangeBus` (`handleResourceChange`)
 * - optimistic undo / redo (`Cmd+Z` / `Cmd+Shift+Z`)
 * - `checkpoint` flushing pending edits
 * - idempotent `dispose()` across React StrictMode remounts
 */
import { webDocumentFeed, publishResourceChange } from "../../../editor_host/documentFeed";
import {
  type ApplyDocumentBatchRequest,
  type ApplyDocumentOpRequest,
  type DocumentCheckpointOutcome,
  type DocumentDeltasSinceResult,
  type DocumentHistorySummary,
  type DocumentMutationOutcome,
  type DocumentSnapshotResult,
  type DocumentUndoRequest,
  type ScriptDocumentDelta
} from "@nodetool-ai/protocol";
import { DocumentValidationError } from "@nodetool-ai/document-services/optimistic";
import type { DocumentBackend } from "@nodetool-ai/document-services/backend";
import { loadScriptWasmCore } from "@nodetool-ai/document-cores-wasm";
import type { ResourceChangeUpdate } from "../../ApiTypes";
import { handleResourceChange } from "../../resourceChangeHandler";
import { useScriptStore } from "../../../editor_host/script/ScriptStore";
import {
  WasmScriptOptimisticHandle,
  createScriptLiveSession,
  resourceChangeToScriptChangeEvent,
  scriptDraftToLiveDocument,
  type ScriptLiveDocument,
  type ScriptLiveSession
} from "../../../editor_host/script/scriptLiveSession";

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

class MockLiveScriptBackend implements DocumentBackend {
  revision = 0;
  readonly applyOpCalls: ApplyDocumentOpRequest[] = [];
  readonly applyBatchCalls: ApplyDocumentBatchRequest[] = [];
  readonly undoCalls: DocumentUndoRequest[] = [];
  readonly redoCalls: DocumentUndoRequest[] = [];
  readonly checkpointCalls: Array<{ name?: string; saveType?: string }> = [];

  deferNextApplyOp: Deferred<void> | null = null;
  deferNextUndo: Deferred<void> | null = null;

  private serverHandle!: WasmScriptOptimisticHandle;
  private undoStack: Array<{
    seq: number;
    mutationId: string;
    groupId?: string;
    label: string;
    forwardDelta: ScriptDocumentDelta;
    inverseDelta: ScriptDocumentDelta;
  }> = [];
  private redoStack: Array<{
    seq: number;
    mutationId: string;
    groupId?: string;
    label: string;
    forwardDelta: ScriptDocumentDelta;
    inverseDelta: ScriptDocumentDelta;
  }> = [];
  private seqCounter = 0;

  async init(initialDoc: ScriptLiveDocument): Promise<void> {
    const core = await loadScriptWasmCore();
    this.serverHandle = new WasmScriptOptimisticHandle(core, initialDoc);
  }

  dispose(): void {
    this.serverHandle?.dispose();
  }

  getConfirmedDoc(): ScriptLiveDocument {
    return this.serverHandle.getConfirmedDoc();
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
    kind: "script";
    id: string;
  }): Promise<DocumentSnapshotResult<TDoc>> {
    return {
      kind: req.kind,
      id: req.id,
      projectId: "personal:1",
      document: this.serverHandle.getConfirmedDoc() as unknown as TDoc,
      revision: this.revision,
      updatedAt: "2026-12-26T18:00:00.000Z",
      schemaVersion: 1,
      history: this.historySummary()
    };
  }

  async getDeltasSince(req: {
    userId: string;
    kind: "script";
    id: string;
    fromRevision: number;
  }): Promise<DocumentDeltasSinceResult> {
    return {
      kind: req.kind,
      id: req.id,
      currentRevision: this.revision,
      updatedAt: "2026-12-26T18:00:00.000Z",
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
      idSeed: req.idSeed ?? req.mutationId
    });
    if (!res.ok) {
      throw new DocumentValidationError(res.message);
    }
    if (res.delta) {
      this.serverHandle.applyConfirmedDelta(res.delta);
    }
    this.revision += 1;
    this.redoStack.length = 0;
    const top = this.undoStack[this.undoStack.length - 1];
    if (req.groupId && top && top.groupId === req.groupId) {
      top.mutationId = req.mutationId;
      top.forwardDelta = (res.delta ?? { kind: "script" }) as ScriptDocumentDelta;
    } else {
      this.seqCounter += 1;
      this.undoStack.push({
        seq: this.seqCounter,
        mutationId: req.mutationId,
        groupId: req.groupId,
        label: req.label ?? "",
        forwardDelta: (res.delta ?? { kind: "script" }) as ScriptDocumentDelta,
        inverseDelta: (res.inverseDelta ?? {
          kind: "script"
        }) as ScriptDocumentDelta
      });
    }
    return {
      kind: "script",
      id: req.id,
      baseRevision,
      revision: this.revision,
      updatedAt: "2026-12-26T18:00:01.000Z",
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
      idSeed: req.idSeed ?? req.mutationId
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
      groupId: req.groupId,
      label: req.label ?? "",
      forwardDelta: (res.delta ?? { kind: "script" }) as ScriptDocumentDelta,
      inverseDelta: (res.inverseDelta ?? {
        kind: "script"
      }) as ScriptDocumentDelta
    });
    return {
      kind: "script",
      id: req.id,
      baseRevision,
      revision: this.revision,
      updatedAt: "2026-12-26T18:00:01.000Z",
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
      kind: "script",
      id: req.id,
      baseRevision,
      revision: this.revision,
      updatedAt: "2026-12-26T18:00:02.000Z",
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
      kind: "script",
      id: req.id,
      baseRevision,
      revision: this.revision,
      updatedAt: "2026-12-26T18:00:03.000Z",
      delta: entry.forwardDelta,
      history: this.historySummary(),
      replayed: false
    };
  }

  async checkpoint(req: {
    id: string;
    name?: string;
    saveType?: "autosave" | "manual" | "checkpoint";
  }): Promise<DocumentCheckpointOutcome> {
    this.checkpointCalls.push({ name: req.name, saveType: req.saveType });
    return {
      kind: "script",
      id: req.id,
      revision: this.revision,
      updatedAt: "2026-12-26T18:00:04.000Z",
      fileHash: "deadbeef".repeat(8)
    };
  }

  async emitUiHint(): Promise<void> {}

  async saveLegacy(): Promise<never> {
    throw new Error("unused");
  }
}

const SCRIPT_ID = "script-live-0001";

async function mountLiveScript(
  backend: MockLiveScriptBackend,
  options?: {
    readonly now?: () => number;
    readonly onUiHint?: (hint: { hintType: string; payload: Record<string, unknown> }) => void;
  }
): Promise<ScriptLiveSession> {
  const store = useScriptStore.getState();
  store.loadScript(SCRIPT_ID, {
    title: "Pilot Episode",
    cast: [{ id: "sp_1", name: "Narrator" }],
    sections: [
      {
        id: "sec_1",
        title: "Opening",
        lines: [{ id: "line_1", speakerId: "sp_1", text: "Hello", takes: [] }]
      }
    ],
    timelineId: null,
    storyboardId: null,
    setup: null
  });
  const initialDraft = useScriptStore.getState().scripts[SCRIPT_ID]!;
  const initialDoc = scriptDraftToLiveDocument(initialDraft);
  await backend.init(initialDoc);

  const session = createScriptLiveSession({
    scriptId: SCRIPT_ID,
    initialDocument: initialDoc,
    initialRevision: 0,
    backend,
    now: options?.now,
    onDelta: (delta) => useScriptStore.getState().applyLiveDelta(SCRIPT_ID, delta),
    onSnapshotReset: (doc, rev) =>
      useScriptStore.getState().applyLiveSnapshot(SCRIPT_ID, doc, rev),
    onHistoryChange: (history) =>
      useScriptStore.getState().setLiveHistory(SCRIPT_ID, history),
    onRevisionChange: (rev) =>
      useScriptStore.getState().setLiveRevision(SCRIPT_ID, rev),
    onUiHint: (hint) =>
      options?.onUiHint?.({
        hintType: hint.hintType,
        payload: { ...hint.payload }
      })
  });
  useScriptStore.getState().attachLiveSession(SCRIPT_ID, session);
  await session.ready;
  return session;
}

describe("scriptLiveSession + ScriptStore (real script.wasm)", () => {
  let backend: MockLiveScriptBackend;
  let session: ScriptLiveSession | null = null;

  beforeEach(() => {
    backend = new MockLiveScriptBackend();
    useScriptStore.getState().removeScript(SCRIPT_ID);
  });

  afterEach(() => {
    useScriptStore.getState().detachLiveSession(SCRIPT_ID);
    session?.dispose();
    session = null;
    backend.dispose();
    useScriptStore.getState().removeScript(SCRIPT_ID);
  });

  it("applies discrete edits optimistically in 0 ms while server RPC is deferred and bypasses local documentHistory", async () => {
    session = await mountLiveScript(backend);
    const gate = createDeferred<void>();
    backend.deferNextApplyOp = gate;

    const newLineId = useScriptStore.getState().addLine(SCRIPT_ID, "sec_1");
    expect(newLineId).toBeTruthy();

    // Immediately reflected in store in 0 ms before server confirms
    const lines =
      useScriptStore.getState().scripts[SCRIPT_ID]?.sections[0]?.lines ?? [];
    expect(lines.map((l) => l.id)).toEqual(["line_1", newLineId]);
    // Per-tab local documentHistory is bypassed while live session is attached
    expect(useScriptStore.getState().history[SCRIPT_ID]).toBeUndefined();
    expect(useScriptStore.getState().liveHistories[SCRIPT_ID]?.canUndo).toBe(
      true
    );

    // Server has not confirmed yet
    expect(session.getConfirmedRevision()).toBe(0);
    gate.resolve();
    await session.flush();

    expect(session.getConfirmedRevision()).toBe(1);
    expect(backend.applyOpCalls).toHaveLength(1);
    expect(backend.getConfirmedDoc().sections[0]?.lines).toHaveLength(2);
  });

  it("coalesces rapid typing bursts with matching groupId while an RPC is in flight", async () => {
    let nowMs = 1_000;
    session = await mountLiveScript(backend, { now: () => nowMs });
    const gate = createDeferred<void>();
    backend.deferNextApplyOp = gate;

    // 1st keystroke goes in-flight
    useScriptStore.getState().patchLine(SCRIPT_ID, "line_1", { text: "Hello w" });
    nowMs += 50;
    // 2nd & 3rd keystrokes while in-flight coalesce in the pending queue into 1 batch
    useScriptStore.getState().patchLine(SCRIPT_ID, "line_1", { text: "Hello wo" });
    nowMs += 50;
    useScriptStore
      .getState()
      .patchLine(SCRIPT_ID, "line_1", { text: "Hello world" });

    expect(
      useScriptStore.getState().scripts[SCRIPT_ID]?.sections[0]?.lines[0]?.text
    ).toBe("Hello world");

    gate.resolve();
    await session.flush();

    expect(backend.getConfirmedDoc().sections[0]?.lines[0]?.text).toBe(
      "Hello world"
    );
    // The 2 pending typing edits coalesced into a single applyBatch rather than 2 RPCs
    expect(backend.applyOpCalls).toHaveLength(1);
    expect(backend.applyBatchCalls).toHaveLength(1);
    expect(backend.applyOpCalls[0]?.groupId).toBe("line:line_1:text");
    expect(backend.applyBatchCalls[0]?.groupId).toBe("line:line_1:text");
  });

  it("patches remote WS delta updates and forwards ui_hint via ResourceChangeHandler", async () => {
    const receivedHints: Array<{
      hintType: string;
      payload: Record<string, unknown>;
    }> = [];
    session = await mountLiveScript(backend, {
      onUiHint: (hint) => receivedHints.push(hint)
    });

    // Apply a remote edit directly on the server
    const remoteOutcome = await backend.applyOp({
      userId: "agent",
      kind: "script",
      id: SCRIPT_ID,
      op: {
        op: "patchScriptLineText",
        lineId: "line_1",
        text: "Updated by agent"
      },
      expectedRevision: 0,
      mutationId: "a".repeat(32),
      editingInstance: "mcp-agent"
    });

    const updateFrame: ResourceChangeUpdate = {
      type: "resource_change",
      event: "updated",
      resource_type: "script",
      resource: { id: SCRIPT_ID, updated_at: remoteOutcome.updatedAt },
      revision: remoteOutcome.revision,
      base_revision: remoteOutcome.baseRevision,
      mutation_id: "a".repeat(32),
      writer_instance: "mcp-agent",
      delta: remoteOutcome.delta as Record<string, unknown>,
      history: remoteOutcome.history
    };

    handleResourceChange(updateFrame);
    expect(
      useScriptStore.getState().scripts[SCRIPT_ID]?.sections[0]?.lines[0]?.text
    ).toBe("Updated by agent");
    expect(session.getConfirmedRevision()).toBe(1);

    // Ephemeral ui_hint routes straight to the live script session
    const hintFrame: ResourceChangeUpdate = {
      type: "resource_change",
      event: "ui_hint",
      resource_type: "script",
      resource: { id: SCRIPT_ID },
      writer_instance: "mcp-agent",
      ui_hint: { hintType: "switch_tab", payload: { lineId: "line_1" } }
    };
    handleResourceChange(hintFrame);
    expect(receivedHints).toEqual([
      { hintType: "switch_tab", payload: { lineId: "line_1" } }
    ]);
  });

  it("supports 0 ms optimistic undo/redo and flushes on checkpoint", async () => {
    session = await mountLiveScript(backend);

    useScriptStore
      .getState()
      .patchLine(SCRIPT_ID, "line_1", { text: "Draft v2" });
    await session.flush();
    expect(
      useScriptStore.getState().scripts[SCRIPT_ID]?.sections[0]?.lines[0]?.text
    ).toBe("Draft v2");

    // Defer undo RPC -> store reverts in 0 ms before server confirms
    const undoGate = createDeferred<void>();
    backend.deferNextUndo = undoGate;

    useScriptStore.getState().undo(SCRIPT_ID);
    expect(
      useScriptStore.getState().scripts[SCRIPT_ID]?.sections[0]?.lines[0]?.text
    ).toBe("Hello");
    expect(useScriptStore.getState().liveHistories[SCRIPT_ID]?.canRedo).toBe(
      true
    );

    undoGate.resolve();
    await session.flush();
    expect(backend.undoCalls).toHaveLength(1);

    useScriptStore.getState().redo(SCRIPT_ID);
    expect(
      useScriptStore.getState().scripts[SCRIPT_ID]?.sections[0]?.lines[0]?.text
    ).toBe("Draft v2");
    await session.flush();
    expect(backend.redoCalls).toHaveLength(1);

    const cp = await useScriptStore
      .getState()
      .checkpoint(SCRIPT_ID, { name: "Locked Draft", saveType: "checkpoint" });
    expect(cp?.revision).toBe(3);
    expect(backend.checkpointCalls).toEqual([
      { name: "Locked Draft", saveType: "checkpoint" }
    ]);
  });

  it("disposes idempotently across React StrictMode remounts and restores offline fallback", async () => {
    session = await mountLiveScript(backend);
    expect(session.isDisposed()).toBe(false);

    // Double dispose is safe and idempotent
    session.dispose();
    session.dispose();
    expect(session.isDisposed()).toBe(true);

    // Disposing unregisters from WS dispatch
    const handled = publishResourceChange({
      type: "resource_change",
      event: "updated",
      resource_type: "script",
      resource: { id: SCRIPT_ID },
      revision: 99
    });
    expect(handled).toBe(false);

    // Detaching restores offline per-tab documentHistory fallback
    useScriptStore.getState().detachLiveSession(SCRIPT_ID);
    useScriptStore.getState().setTitle(SCRIPT_ID, "Offline Title");
    expect(useScriptStore.getState().history[SCRIPT_ID]?.past).toHaveLength(1);
    useScriptStore.getState().undo(SCRIPT_ID);
    expect(useScriptStore.getState().scripts[SCRIPT_ID]?.title).toBe(
      "Pilot Episode"
    );
  });

  it("ASTRA-DOC-WEB-8: resetConfirmed + beginReplayFromConfirmed + finishReplay emits corrective delta for replacement snapshot", async () => {
    const core = await loadScriptWasmCore();
    const initialDoc: ScriptLiveDocument = {
      name: "Pilot",
      cast: [],
      sections: [
        {
          id: "sec_1",
          title: "Act 1",
          lines: [{ id: "line_1", text: "Old line", speakerId: null, takes: [] }]
        }
      ]
    };
    const replacementDoc: ScriptLiveDocument = {
      name: "Pilot",
      cast: [],
      sections: [
        {
          id: "sec_1",
          title: "Act 1",
          lines: [
            { id: "line_1", text: "Server line", speakerId: null, takes: [] },
            { id: "line_2", text: "Added remotely", speakerId: null, takes: [] }
          ]
        }
      ]
    };
    const handle = new WasmScriptOptimisticHandle(core, initialDoc);
    handle.resetConfirmed(replacementDoc);
    handle.beginReplayFromConfirmed();
    const delta = handle.finishReplay();
    expect(delta).toBeDefined();
    expect(delta?.kind).toBe("script");
    expect(handle.getOptimisticDoc().sections[0]?.lines).toHaveLength(2);
    expect(handle.getOptimisticDoc().sections[0]?.lines[0]?.text).toBe(
      "Server line"
    );
    handle.dispose();
  });

  it("ASTRA-DOC-WEB-14: failed initialization disposes/unregisters session, notifies onInitError, and allows retry", async () => {
    const onInitError = jest.fn();
    const failed = createScriptLiveSession({
      scriptId: SCRIPT_ID,
      initialDocument: { name: "Pilot", cast: [], sections: [] },
      backend,
      loadScriptCore: async () => {
        throw new Error("WASM download failed");
      },
      onInitError
    });
    // Buffer an edit before ready settles.
    failed.applyOp({ op: "setScriptMeta", name: "Buffered" });
    await expect(failed.ready).rejects.toThrow("WASM download failed");
    expect(failed.isDisposed()).toBe(true);
    expect(webDocumentFeed.has("script", SCRIPT_ID)).toBe(false);
    expect(onInitError).toHaveBeenCalledTimes(1);
    expect(onInitError.mock.calls[0]?.[1]).toHaveLength(1);

    // Retry succeeds and registers a live session again.
    const retried = await mountLiveScript(backend);
    expect(webDocumentFeed.has("script", SCRIPT_ID)).toBe(true);
    retried.dispose();
  });

  it("ASTRA-DOC-WEB-22: loadScript with checkpoint:true routes restore through replaceScript live op", async () => {
    session = await mountLiveScript(backend);
    useScriptStore.getState().loadScript(
      SCRIPT_ID,
      {
        title: "Restored Script",
        cast: [],
        sections: [
          {
            id: "sec_restored",
            title: "Restored Act",
            lines: [
              { id: "line_r1", text: "Restored line", speakerId: null, takes: [] }
            ]
          }
        ],
        timelineId: null,
        storyboardId: null,
        setup: null
      },
      { checkpoint: true }
    );
    await session.flush();
    expect(backend.applyOpCalls.at(-1)?.op.op).toBe("replaceScript");
    expect(session.getOptimisticDoc()?.sections[0]?.lines[0]?.text).toBe(
      "Restored line"
    );
    // Subsequent edit must keep restored content.
    useScriptStore.getState().setTitle(SCRIPT_ID, "Restored Script v2");
    await session.flush();
    expect(session.getOptimisticDoc()?.sections[0]?.lines[0]?.text).toBe(
      "Restored line"
    );
    expect(useScriptStore.getState().scripts[SCRIPT_ID]?.title).toBe(
      "Restored Script v2"
    );
  });

  it("ASTRA-DOC-WEB-48: preserves existing title when initial snapshot omits column-backed name", async () => {
    const bareBackend = new MockLiveScriptBackend();
    await bareBackend.init({ cast: [], sections: [] });
    useScriptStore.getState().loadScript(SCRIPT_ID, {
      title: "Pilot",
      cast: [],
      sections: [],
      timelineId: null,
      storyboardId: null,
      setup: null
    });
    const s = createScriptLiveSession({
      scriptId: SCRIPT_ID,
      initialDocument: { name: "Pilot", cast: [], sections: [] },
      backend: bareBackend,
      fetchInitialSnapshot: true,
      onDelta: (delta) => {
        useScriptStore.getState().applyLiveDelta(SCRIPT_ID, delta);
      },
      onSnapshotReset: (doc, rev) => {
        useScriptStore.getState().applyLiveSnapshot(SCRIPT_ID, doc, rev);
      },
      onHistoryChange: (history) => {
        useScriptStore.getState().setLiveHistory(SCRIPT_ID, history);
      },
      onRevisionChange: (rev) => {
        useScriptStore.getState().setLiveRevision(SCRIPT_ID, rev);
      }
    });
    await s.ready;
    useScriptStore.getState().attachLiveSession(SCRIPT_ID, s);

    expect(s.getConfirmedDoc()?.name).toBe("Pilot");
    useScriptStore.getState().setTitle(SCRIPT_ID, "Pilot Renamed");
    await s.flush();
    expect(useScriptStore.getState().scripts[SCRIPT_ID]?.title).toBe(
      "Pilot Renamed"
    );
    useScriptStore.getState().undo(SCRIPT_ID);
    await s.flush();
    expect(useScriptStore.getState().scripts[SCRIPT_ID]?.title).toBe("Pilot");
    s.dispose();
  });

  it("CARBON-CRIT-2: resetConfirmed swaps both handles and emits corrective delta with and without pending ops", async () => {
    const core = await loadScriptWasmCore();
    const initialDoc: ScriptLiveDocument = {
      name: "V1",
      cast: [],
      sections: [
        {
          id: "sec_1",
          title: "Act 1",
          lines: [{ id: "line_1", text: "Original", speakerId: null, takes: [] }]
        }
      ]
    };
    const snapshotDoc: ScriptLiveDocument = {
      name: "V2",
      cast: [],
      sections: [
        {
          id: "sec_1",
          title: "Act 1",
          lines: [{ id: "line_1", text: "From Snapshot", speakerId: null, takes: [] }]
        }
      ]
    };

    // pending.length === 0: beginReplayFromConfirmed() -> resetConfirmed() -> finishReplay()
    const h0 = new WasmScriptOptimisticHandle(core, initialDoc);
    h0.beginReplayFromConfirmed();
    h0.resetConfirmed(snapshotDoc);
    const delta0 = h0.finishReplay() as ScriptDocumentDelta | undefined;
    expect(h0.getConfirmedDoc().sections[0]?.lines[0]?.text).toBe("From Snapshot");
    expect(h0.getOptimisticDoc().sections[0]?.lines[0]?.text).toBe("From Snapshot");
    expect(delta0?.kind).toBe("script");
    expect(delta0?.meta?.set?.["name"]).toBe("V2");
    expect(delta0?.lines?.fields?.find((f) => f.id === "line_1")?.set?.["text"]).toBe(
      "From Snapshot"
    );
    h0.dispose();

    // pending.length > 0: pending op replays onto reset snapshot and emits combined delta
    const h1 = new WasmScriptOptimisticHandle(core, initialDoc);
    h1.beginReplayFromConfirmed();
    h1.resetConfirmed(snapshotDoc);
    const replayed = h1.applyOptimisticMutation({
      kind: "op",
      op: { op: "setScriptMeta", name: "V2 Pending" },
      idSeed: "seed-pending"
    });
    expect(replayed.ok).toBe(true);
    const delta1 = h1.finishReplay() as ScriptDocumentDelta | undefined;
    expect(h1.getOptimisticDoc().name).toBe("V2 Pending");
    expect(h1.getOptimisticDoc().sections[0]?.lines[0]?.text).toBe("From Snapshot");
    expect(delta1?.meta?.set?.["name"]).toBe("V2 Pending");
    expect(delta1?.lines?.fields?.find((f) => f.id === "line_1")?.set?.["text"]).toBe(
      "From Snapshot"
    );
    h1.dispose();

    // Direct resetConfirmed() before beginReplayFromConfirmed() preserves pre-reset optimistic snapshot
    const h2 = new WasmScriptOptimisticHandle(core, initialDoc);
    h2.resetConfirmed(snapshotDoc);
    h2.beginReplayFromConfirmed();
    const delta2 = h2.finishReplay() as ScriptDocumentDelta | undefined;
    expect(delta2?.meta?.set?.["name"]).toBe("V2");
    expect(delta2?.lines?.fields?.find((f) => f.id === "line_1")?.set?.["text"]).toBe(
      "From Snapshot"
    );
    h2.dispose();
  });

  it("CARBON-CRIT-2: unversioned script resource_change reconciles active live session", async () => {
    const getSnapshotSpy = jest.spyOn(backend, "getSnapshot");
    const getDeltasSpy = jest.spyOn(backend, "getDeltasSince");
    session = await mountLiveScript(backend);
    expect(session.getConfirmedRevision()).toBe(0);

    // Mutate server side directly without emitting a versioned WS delta
    await backend.applyOp({
      userId: "other",
      kind: "script",
      id: SCRIPT_ID,
      mutationId: "legacy-m1",
      expectedRevision: 0,
      op: { op: "setScriptMeta", name: "Legacy Saved" }
    });

    handleResourceChange({
      type: "resource_change",
      event: "updated",
      resource_type: "script",
      resource: { id: SCRIPT_ID }
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await session.flush();

    expect(getDeltasSpy).toHaveBeenCalled();
    expect(getSnapshotSpy).toHaveBeenCalled();
    expect(session.getConfirmedDoc()?.name).toBe("Legacy Saved");
    expect(session.getOptimisticDoc()?.name).toBe("Legacy Saved");
  });

  it("CARBON-CRIT-8: resourceChangeToScriptChangeEvent forwards transition_type and preserves undo mirror", async () => {
    const event = resourceChangeToScriptChangeEvent({
      type: "resource_change",
      event: "updated",
      resource_type: "script",
      resource: { id: SCRIPT_ID },
      revision: 2,
      base_revision: 1,
      transition_type: "apply",
      mutation_id: "m-remote",
      writer_instance: "peer-inst",
      delta: { kind: "script", meta: { set: { name: "Remote Title" }, unset: [] } }
    });
    expect(event?.transitionType).toBe("apply");

    session = await mountLiveScript(backend);
    useScriptStore.getState().setTitle(SCRIPT_ID, "Local Title");
    await session.flush();
    expect(session.getStateSnapshot()?.confirmedUndoMirrorDepth).toBe(1);

    const revBefore = session.getConfirmedRevision();
    handleResourceChange({
      type: "resource_change",
      event: "updated",
      resource_type: "script",
      resource: { id: SCRIPT_ID },
      revision: revBefore + 1,
      base_revision: revBefore,
      transition_type: "apply",
      mutation_id: "m-remote-2",
      writer_instance: "peer-inst",
      delta: { kind: "script", meta: { set: { name: "Peer Title" }, unset: [] } },
      history: {
        canUndo: true,
        canRedo: false,
        undoLabel: "Peer Edit",
        redoLabel: "",
        undoDepth: 2,
        redoDepth: 0,
        topUndoSeq: 2,
        topUndoMutationId: "m-remote-2"
      }
    });
    expect(session.getStateSnapshot()?.confirmedUndoMirrorDepth).toBe(2);
    expect(useScriptStore.getState().scripts[SCRIPT_ID]?.title).toBe("Peer Title");
  });
});
