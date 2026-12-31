/**
 * @jest-environment jsdom
 *
 * Real-WASM (`storyboard.wasm`) integration tests for `storyboardLiveSession.ts`
 * and `StoryboardStore.ts` Phase 3 Wave 2B migration:
 * - 0 ms optimistic local apply (`addShot`, `moveShot`, `patchShotField`, scenes, beats)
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
  type StoryboardDocumentDelta
} from "@nodetool-ai/protocol";
import { DocumentValidationError } from "@nodetool-ai/document-services/optimistic";
import type { DocumentBackend } from "@nodetool-ai/document-services/backend";
import { loadStoryboardWasmCore } from "@nodetool-ai/document-cores-wasm";
import type { ResourceChangeUpdate } from "../../ApiTypes";
import { handleResourceChange } from "../../resourceChangeHandler";
import { useStoryboardStore } from "../../../editor_host/storyboard/StoryboardStore";
import {
  WasmStoryboardOptimisticHandle,
  applyStoryboardDeltaToBoard,
  createStoryboardLiveSession,
  resourceChangeToStoryboardChangeEvent,
  storyboardBoardToLiveDocument,
  type StoryboardLiveDocument,
  type StoryboardLiveSession
} from "../../../editor_host/storyboard/storyboardLiveSession";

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

class MockLiveStoryboardBackend implements DocumentBackend {
  revision = 0;
  readonly applyOpCalls: ApplyDocumentOpRequest[] = [];
  readonly applyBatchCalls: ApplyDocumentBatchRequest[] = [];
  readonly undoCalls: DocumentUndoRequest[] = [];
  readonly redoCalls: DocumentUndoRequest[] = [];
  readonly checkpointCalls: Array<{ name?: string; saveType?: string }> = [];

  deferNextApplyOp: Deferred<void> | null = null;
  deferNextUndo: Deferred<void> | null = null;

  private serverHandle!: WasmStoryboardOptimisticHandle;
  private undoStack: Array<{
    seq: number;
    mutationId: string;
    groupId?: string;
    label: string;
    forwardDelta: StoryboardDocumentDelta;
    inverseDelta: StoryboardDocumentDelta;
  }> = [];
  private redoStack: Array<{
    seq: number;
    mutationId: string;
    groupId?: string;
    label: string;
    forwardDelta: StoryboardDocumentDelta;
    inverseDelta: StoryboardDocumentDelta;
  }> = [];
  private seqCounter = 0;

  async init(initialDoc: StoryboardLiveDocument): Promise<void> {
    const core = await loadStoryboardWasmCore();
    this.serverHandle = new WasmStoryboardOptimisticHandle(core, initialDoc);
  }

  dispose(): void {
    this.serverHandle?.dispose();
  }

  getConfirmedDoc(): StoryboardLiveDocument {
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
    kind: "storyboard";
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
    kind: "storyboard";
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
      top.forwardDelta = (res.delta ?? {
        kind: "storyboard"
      }) as StoryboardDocumentDelta;
    } else {
      this.seqCounter += 1;
      this.undoStack.push({
        seq: this.seqCounter,
        mutationId: req.mutationId,
        groupId: req.groupId,
        label: req.label ?? "",
        forwardDelta: (res.delta ?? {
          kind: "storyboard"
        }) as StoryboardDocumentDelta,
        inverseDelta: (res.inverseDelta ?? {
          kind: "storyboard"
        }) as StoryboardDocumentDelta
      });
    }
    return {
      kind: "storyboard",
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
      forwardDelta: (res.delta ?? {
        kind: "storyboard"
      }) as StoryboardDocumentDelta,
      inverseDelta: (res.inverseDelta ?? {
        kind: "storyboard"
      }) as StoryboardDocumentDelta
    });
    return {
      kind: "storyboard",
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
      kind: "storyboard",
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
      kind: "storyboard",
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
      kind: "storyboard",
      id: req.id,
      revision: this.revision,
      updatedAt: "2026-12-26T18:00:04.000Z",
      fileHash: "cafebabe".repeat(8)
    };
  }

  async emitUiHint(): Promise<void> {}

  async saveLegacy(): Promise<never> {
    throw new Error("unused");
  }
}

const BOARD_ID = "board-live-0001";

async function mountLiveStoryboard(
  backend: MockLiveStoryboardBackend,
  options?: {
    readonly now?: () => number;
    readonly onUiHint?: (hint: { hintType: string; payload: Record<string, unknown> }) => void;
  }
): Promise<StoryboardLiveSession> {
  const store = useStoryboardStore.getState();
  store.loadBoard(BOARD_ID, {
    screenplay: {
      type: "screenplay",
      id: "sp_1",
      title: "Harbor Film",
      shots: [],
      scenes: [{ type: "scene", id: "scene_1", slugline: "EXT. HARBOR - DAWN" }]
    },
    shots: [
      {
        type: "shot",
        id: "shot_1",
        index: 0,
        scene_id: "scene_1",
        action: "Fog rolls across the water",
        status: "planned"
      },
      {
        type: "shot",
        id: "shot_2",
        index: 1,
        scene_id: "scene_1",
        action: "Boat horn sounds",
        status: "planned"
      }
    ],
    title: "Harbor Film",
    brief: "A coastal noir",
    style: "",
    entityIds: [],
    aspectRatio: "16:9",
    setupStage: "done",
    genre: "noir",
    directorModel: null,
    imageModel: null,
    videoModel: null,
    activeShotId: "shot_1",
    timelineId: null
  });
  const initialBoard = useStoryboardStore.getState().boards[BOARD_ID]!;
  const initialDoc = storyboardBoardToLiveDocument(initialBoard);
  await backend.init(initialDoc);

  const session = createStoryboardLiveSession({
    storyboardId: BOARD_ID,
    initialDocument: initialDoc,
    initialRevision: 0,
    backend,
    now: options?.now,
    onDelta: (delta) =>
      useStoryboardStore.getState().applyLiveDelta(BOARD_ID, delta),
    onSnapshotReset: (doc, rev) =>
      useStoryboardStore.getState().applyLiveSnapshot(BOARD_ID, doc, rev),
    onHistoryChange: (history) =>
      useStoryboardStore.getState().setLiveHistory(BOARD_ID, history),
    onRevisionChange: (rev) =>
      useStoryboardStore.getState().setLiveRevision(BOARD_ID, rev),
    onUiHint: (hint) =>
      options?.onUiHint?.({
        hintType: hint.hintType,
        payload: { ...hint.payload }
      })
  });
  useStoryboardStore.getState().attachLiveSession(BOARD_ID, session);
  await session.ready;
  return session;
}

describe("storyboardLiveSession + StoryboardStore (real storyboard.wasm)", () => {
  let backend: MockLiveStoryboardBackend;
  let session: StoryboardLiveSession | null = null;

  beforeEach(() => {
    backend = new MockLiveStoryboardBackend();
    useStoryboardStore.getState().removeBoard(BOARD_ID);
  });

  afterEach(() => {
    useStoryboardStore.getState().detachLiveSession(BOARD_ID);
    session?.dispose();
    session = null;
    backend.dispose();
    useStoryboardStore.getState().removeBoard(BOARD_ID);
  });

  it("applies discrete edits (addShot, moveShot, beats, scenes) optimistically in 0 ms and bypasses local documentHistory", async () => {
    session = await mountLiveStoryboard(backend);
    const gate = createDeferred<void>();
    backend.deferNextApplyOp = gate;

    const addedShotId = useStoryboardStore.getState().addShot(BOARD_ID);
    expect(addedShotId).toBeTruthy();

    // Reflected in 0 ms before server confirms
    expect(
      useStoryboardStore.getState().boards[BOARD_ID]?.shots.map((s) => s.id)
    ).toEqual(["shot_1", "shot_2", addedShotId]);
    expect(useStoryboardStore.getState().boards[BOARD_ID]?.activeShotId).toBe(
      addedShotId
    );
    // Per-tab local documentHistory is bypassed
    expect(useStoryboardStore.getState().history[BOARD_ID]).toBeUndefined();
    expect(useStoryboardStore.getState().liveHistories[BOARD_ID]?.canUndo).toBe(
      true
    );

    // Queue moveShot while addShot is still in flight
    useStoryboardStore
      .getState()
      .moveShot(BOARD_ID, addedShotId!, "scene_1", 0);
    expect(
      useStoryboardStore.getState().boards[BOARD_ID]?.shots.map((s) => s.id)
    ).toEqual([addedShotId, "shot_1", "shot_2"]);

    // Queue addBeat + updateScene
    useStoryboardStore.getState().addBeat(BOARD_ID, {
      id: "beat_1",
      label: "Hook",
      line: "Harbor opens"
    });
    useStoryboardStore
      .getState()
      .updateScene(BOARD_ID, "scene_1", { slugline: "EXT. HARBOR - NIGHT" });

    gate.resolve();
    await session.flush();

    expect(session.getConfirmedRevision()).toBe(4);
    expect(backend.getConfirmedDoc().shots.map((s) => s.id)).toEqual([
      addedShotId,
      "shot_1",
      "shot_2"
    ]);
    expect(backend.getConfirmedDoc().beats?.[0]?.id).toBe("beat_1");
    expect(backend.getConfirmedDoc().screenplay?.scenes?.[0]?.slugline).toBe(
      "EXT. HARBOR - NIGHT"
    );
  });

  it("coalesces rapid patchShotField typing bursts with matching groupId", async () => {
    let nowMs = 2_000;
    session = await mountLiveStoryboard(backend, { now: () => nowMs });
    const gate = createDeferred<void>();
    backend.deferNextApplyOp = gate;

    useStoryboardStore
      .getState()
      .updateShot(BOARD_ID, "shot_1", { action: "Fog rolls in" });
    nowMs += 60;
    useStoryboardStore
      .getState()
      .updateShot(BOARD_ID, "shot_1", { action: "Fog rolls in slowly" });
    nowMs += 60;
    useStoryboardStore.getState().updateShot(BOARD_ID, "shot_1", {
      action: "Fog rolls in slowly over piers"
    });

    expect(useStoryboardStore.getState().boards[BOARD_ID]?.shots[0]?.action).toBe(
      "Fog rolls in slowly over piers"
    );

    gate.resolve();
    await session.flush();

    expect(backend.getConfirmedDoc().shots[0]?.action).toBe(
      "Fog rolls in slowly over piers"
    );
    expect(backend.applyOpCalls).toHaveLength(1);
    expect(backend.applyBatchCalls).toHaveLength(1);
    expect(backend.applyOpCalls[0]?.op.op).toBe("patchShotField");
    expect(backend.applyOpCalls[0]?.groupId).toBe("shot:shot_1:action");
    expect(backend.applyBatchCalls[0]?.groupId).toBe("shot:shot_1:action");
  });

  it("patches remote WS delta updates and forwards ui_hint via ResourceChangeHandler", async () => {
    const receivedHints: Array<{
      hintType: string;
      payload: Record<string, unknown>;
    }> = [];
    session = await mountLiveStoryboard(backend, {
      onUiHint: (hint) => receivedHints.push(hint)
    });

    const remoteOutcome = await backend.applyOp({
      userId: "agent",
      kind: "storyboard",
      id: BOARD_ID,
      op: {
        op: "patchShotField",
        shotId: "shot_2",
        field: "action",
        value: "Agent directed close-up"
      },
      expectedRevision: 0,
      mutationId: "b".repeat(32),
      editingInstance: "mcp-agent"
    });

    const updateFrame: ResourceChangeUpdate = {
      type: "resource_change",
      event: "updated",
      resource_type: "storyboard",
      resource: { id: BOARD_ID, updated_at: remoteOutcome.updatedAt },
      revision: remoteOutcome.revision,
      base_revision: remoteOutcome.baseRevision,
      mutation_id: "b".repeat(32),
      writer_instance: "mcp-agent",
      delta: remoteOutcome.delta as Record<string, unknown>,
      history: remoteOutcome.history
    };

    handleResourceChange(updateFrame);
    expect(useStoryboardStore.getState().boards[BOARD_ID]?.shots[1]?.action).toBe(
      "Agent directed close-up"
    );
    // Selection preserved on untouched activeShotId
    expect(useStoryboardStore.getState().boards[BOARD_ID]?.activeShotId).toBe(
      "shot_1"
    );
    expect(session.getConfirmedRevision()).toBe(1);

    const hintFrame: ResourceChangeUpdate = {
      type: "resource_change",
      event: "ui_hint",
      resource_type: "storyboard",
      resource: { id: BOARD_ID },
      writer_instance: "mcp-agent",
      ui_hint: { hintType: "switch_tab", payload: { shotId: "shot_2" } }
    };
    handleResourceChange(hintFrame);
    expect(receivedHints).toEqual([
      { hintType: "switch_tab", payload: { shotId: "shot_2" } }
    ]);
  });

  it("supports 0 ms optimistic undo/redo and flushes on checkpoint", async () => {
    session = await mountLiveStoryboard(backend);

    useStoryboardStore
      .getState()
      .moveShot(BOARD_ID, "shot_2", "scene_1", 0);
    await session.flush();
    expect(
      useStoryboardStore.getState().boards[BOARD_ID]?.shots.map((s) => s.id)
    ).toEqual(["shot_2", "shot_1"]);

    const undoGate = createDeferred<void>();
    backend.deferNextUndo = undoGate;

    useStoryboardStore.getState().undo(BOARD_ID);
    expect(
      useStoryboardStore.getState().boards[BOARD_ID]?.shots.map((s) => s.id)
    ).toEqual(["shot_1", "shot_2"]);
    expect(useStoryboardStore.getState().liveHistories[BOARD_ID]?.canRedo).toBe(
      true
    );

    undoGate.resolve();
    await session.flush();
    expect(backend.undoCalls).toHaveLength(1);

    useStoryboardStore.getState().redo(BOARD_ID);
    expect(
      useStoryboardStore.getState().boards[BOARD_ID]?.shots.map((s) => s.id)
    ).toEqual(["shot_2", "shot_1"]);
    await session.flush();
    expect(backend.redoCalls).toHaveLength(1);

    const cp = await useStoryboardStore
      .getState()
      .checkpoint(BOARD_ID, { name: "Cut 1", saveType: "checkpoint" });
    expect(cp?.revision).toBe(3);
    expect(backend.checkpointCalls).toEqual([
      { name: "Cut 1", saveType: "checkpoint" }
    ]);
  });

  it("disposes idempotently across React StrictMode remounts and restores offline fallback", async () => {
    session = await mountLiveStoryboard(backend);
    expect(session.isDisposed()).toBe(false);

    session.dispose();
    session.dispose();
    expect(session.isDisposed()).toBe(true);

    const handled = publishResourceChange({
      type: "resource_change",
      event: "updated",
      resource_type: "storyboard",
      resource: { id: BOARD_ID },
      revision: 99
    });
    expect(handled).toBe(false);

    useStoryboardStore.getState().detachLiveSession(BOARD_ID);
    useStoryboardStore.getState().setBrief(BOARD_ID, "Offline brief");
    expect(useStoryboardStore.getState().history[BOARD_ID]?.past).toHaveLength(1);
    useStoryboardStore.getState().undo(BOARD_ID);
    expect(useStoryboardStore.getState().boards[BOARD_ID]?.brief).toBe(
      "A coastal noir"
    );
  });

  it("ASTRA-DOC-WEB-8: resetConfirmed + beginReplayFromConfirmed + finishReplay emits corrective delta", async () => {
    const core = await loadStoryboardWasmCore();
    const initialDoc: StoryboardLiveDocument = {
      screenplay: null,
      shots: [],
      brief: "Initial brief",
      style: "35mm",
      entityIds: [],
      aspectRatio: "16:9",
      setupStage: "done",
      genre: "",
      directorModel: null,
      imageModel: null,
      videoModel: null
    };
    const replacementDoc: StoryboardLiveDocument = {
      ...initialDoc,
      brief: "Updated remotely"
    };
    const handle = new WasmStoryboardOptimisticHandle(core, initialDoc);
    handle.resetConfirmed(replacementDoc);
    handle.beginReplayFromConfirmed();
    const delta = handle.finishReplay();
    expect(delta).toBeDefined();
    expect(delta?.kind).toBe("storyboard");
    expect(handle.getOptimisticDoc().brief).toBe("Updated remotely");
    handle.dispose();
  });

  it("ASTRA-DOC-WEB-14: failed initialization disposes/unregisters session, notifies onInitError, and allows retry", async () => {
    const onInitError = jest.fn();
    const baseDoc: StoryboardLiveDocument = {
      screenplay: null,
      shots: [],
      brief: "Initial brief",
      style: "35mm",
      entityIds: [],
      aspectRatio: "16:9",
      setupStage: "done",
      genre: "",
      directorModel: null,
      imageModel: null,
      videoModel: null
    };
    const failed = createStoryboardLiveSession({
      storyboardId: BOARD_ID,
      initialDocument: baseDoc,
      backend,
      loadStoryboardCore: async () => {
        throw new Error("Storyboard WASM failed");
      },
      onInitError
    });
    failed.applyOp({ op: "setBoardMeta", brief: "Buffered brief" });
    await expect(failed.ready).rejects.toThrow("Storyboard WASM failed");
    expect(failed.isDisposed()).toBe(true);
    expect(webDocumentFeed.has("storyboard", BOARD_ID)).toBe(false);
    expect(onInitError).toHaveBeenCalledTimes(1);
    expect(onInitError.mock.calls[0]?.[1]).toHaveLength(1);

    const retried = await mountLiveStoryboard(backend);
    expect(webDocumentFeed.has("storyboard", BOARD_ID)).toBe(true);
    retried.dispose();
  });

  it("ASTRA-DOC-WEB-22: loadBoard with checkpoint:true routes restore through replaceStoryboard live op", async () => {
    session = await mountLiveStoryboard(backend);
    const current = useStoryboardStore.getState().boards[BOARD_ID]!;
    useStoryboardStore.getState().loadBoard(
      BOARD_ID,
      {
        ...current,
        title: "Restored Board",
        brief: "Restored brief"
      },
      { checkpoint: true }
    );
    await session.flush();
    expect(backend.applyOpCalls.at(-1)?.op.op).toBe("replaceStoryboard");
    expect(session.getOptimisticDoc()?.brief).toBe("Restored brief");
  });

  it("ASTRA-DOC-WEB-24: updateShot encodes undefined clip_model removal via upsertShot without coercing to null", async () => {
    session = await mountLiveStoryboard(backend);
    useStoryboardStore.getState().updateShot(BOARD_ID, "shot_1", {
      clip_model: { id: "veo-2", provider: "google" }
    });
    await session.flush();
    expect(
      useStoryboardStore.getState().boards[BOARD_ID]?.shots[0]?.clip_model
    ).toBeDefined();

    useStoryboardStore.getState().updateShot(BOARD_ID, "shot_1", {
      clip_model: undefined
    });
    await session.flush();
    const lastOp = backend.applyOpCalls.at(-1)?.op as {
      op: string;
      shot?: Record<string, unknown>;
    };
    expect(lastOp.op).toBe("upsertShot");
    expect("clip_model" in (lastOp.shot ?? {})).toBe(false);
    expect(
      useStoryboardStore.getState().boards[BOARD_ID]?.shots[0]?.clip_model
    ).toBeUndefined();
  });

  it("ASTRA-DOC-WEB-48: preserves existing title when initial snapshot omits column-backed name", async () => {
    const bareBackend = new MockLiveStoryboardBackend();
    const baseDoc: StoryboardLiveDocument = {
      screenplay: null,
      shots: [],
      brief: "Initial brief",
      style: "35mm",
      entityIds: [],
      aspectRatio: "16:9",
      setupStage: "done",
      genre: "",
      directorModel: null,
      imageModel: null,
      videoModel: null
    };
    await bareBackend.init(baseDoc);
    useStoryboardStore.getState().loadBoard(BOARD_ID, {
      ...baseDoc,
      title: "Pilot",
      activeShotId: null,
      timelineId: null
    });
    const s = createStoryboardLiveSession({
      storyboardId: BOARD_ID,
      initialDocument: { ...baseDoc, name: "Pilot" },
      backend: bareBackend,
      fetchInitialSnapshot: true,
      onDelta: (delta) => {
        useStoryboardStore.getState().applyLiveDelta(BOARD_ID, delta);
      },
      onSnapshotReset: (doc, rev) => {
        useStoryboardStore.getState().applyLiveSnapshot(BOARD_ID, doc, rev);
      },
      onHistoryChange: (history) => {
        useStoryboardStore.getState().setLiveHistory(BOARD_ID, history);
      },
      onRevisionChange: (rev) => {
        useStoryboardStore.getState().setLiveRevision(BOARD_ID, rev);
      }
    });
    await s.ready;
    useStoryboardStore.getState().attachLiveSession(BOARD_ID, s);
    expect(s.getConfirmedDoc()?.name).toBe("Pilot");
    useStoryboardStore.getState().setTitle(BOARD_ID, "Pilot v2");
    await s.flush();
    expect(useStoryboardStore.getState().boards[BOARD_ID]?.title).toBe(
      "Pilot v2"
    );
    useStoryboardStore.getState().undo(BOARD_ID);
    await s.flush();
    expect(useStoryboardStore.getState().boards[BOARD_ID]?.title).toBe("Pilot");
    s.dispose();
  });

  it("ASTRA-DOC-WEB-49: applyStoryboardDeltaToBoard meta.unset symmetrically restores defaults", () => {
    const board = {
      id: BOARD_ID,
      screenplay: null,
      shots: [],
      title: "Pilot",
      activeShotId: null,
      timelineId: null,
      updatedAt: 0,
      genre: "noir",
      entityIds: ["ent-1"],
      brief: "Some brief",
      style: "35mm",
      aspectRatio: "9:16",
      setupStage: "genre" as const,
      directorModel: { type: "language_model" as const, id: "m1", provider: "p", name: "m1" },
      imageModel: { type: "image_model" as const, id: "m2", provider: "p", name: "m2", path: "" },
      videoModel: { type: "video_model" as const, id: "m3", provider: "p", name: "m3" }
    };
    const next = applyStoryboardDeltaToBoard(board, {
      kind: "storyboard",
      meta: {
        set: {},
        unset: [
          "genre",
          "entityIds",
          "brief",
          "style",
          "aspectRatio",
          "setupStage",
          "directorModel",
          "imageModel",
          "videoModel"
        ]
      }
    });
    expect(next.genre).toBe("");
    expect(next.entityIds).toEqual([]);
    expect(next.brief).toBe("");
    expect(next.style).toBe("");
    expect(next.aspectRatio).toBe("16:9");
    expect(next.setupStage).toBe("done");
    expect(next.directorModel).toBeNull();
    expect(next.imageModel).toBeNull();
    expect(next.videoModel).toBeNull();
  });

  it("ASTRA-DOC-WEB-50: setScreenplay batches setBoardMeta when screenplay supplies a nonempty title", async () => {
    session = await mountLiveStoryboard(backend);
    useStoryboardStore.getState().setScreenplay(BOARD_ID, {
      type: "screenplay",
      id: "sp-1",
      title: "Act One",
      shots: [
        {
          id: "shot_1",
          type: "shot",
          index: 0,
          action: "Wide establishing shot",
          status: "planned"
        }
      ],
      scenes: [{ id: "scene_1", type: "scene", slugline: "EXT. PIER" }]
    });
    await session.flush();
    const lastBatch = backend.applyBatchCalls.at(-1);
    expect(lastBatch).toBeDefined();
    expect(lastBatch?.ops.map((o) => o.op)).toEqual([
      "setScreenplay",
      "setBoardMeta"
    ]);
    expect(lastBatch?.ops[1]).toMatchObject({ name: "Act One" });
    expect(useStoryboardStore.getState().boards[BOARD_ID]?.title).toBe(
      "Act One"
    );
  });

  it("CARBON-CRIT-2: resetConfirmed swaps both handles and emits corrective delta with and without pending ops", async () => {
    const core = await loadStoryboardWasmCore();
    const initialDoc: StoryboardLiveDocument = {
      name: "Board V1",
      screenplay: null,
      shots: [],
      brief: "Initial brief",
      style: "",
      entityIds: [],
      aspectRatio: "16:9",
      setupStage: "done",
      genre: "",
      directorModel: null,
      imageModel: null,
      videoModel: null
    };
    const snapshotDoc: StoryboardLiveDocument = {
      ...initialDoc,
      name: "Board V2",
      brief: "Snapshot brief"
    };

    // pending.length === 0
    const h0 = new WasmStoryboardOptimisticHandle(core, initialDoc);
    h0.beginReplayFromConfirmed();
    h0.resetConfirmed(snapshotDoc);
    const delta0 = h0.finishReplay() as StoryboardDocumentDelta | undefined;
    expect(h0.getConfirmedDoc().brief).toBe("Snapshot brief");
    expect(h0.getOptimisticDoc().brief).toBe("Snapshot brief");
    expect(delta0?.kind).toBe("storyboard");
    expect(delta0?.meta?.set?.["name"]).toBe("Board V2");
    expect(delta0?.meta?.set?.["brief"]).toBe("Snapshot brief");
    h0.dispose();

    // pending.length > 0
    const h1 = new WasmStoryboardOptimisticHandle(core, initialDoc);
    h1.beginReplayFromConfirmed();
    h1.resetConfirmed(snapshotDoc);
    const replayed = h1.applyOptimisticMutation({
      kind: "op",
      op: { op: "setBoardMeta", genre: "noir" },
      idSeed: "sb-pending"
    });
    expect(replayed.ok).toBe(true);
    const delta1 = h1.finishReplay() as StoryboardDocumentDelta | undefined;
    expect(h1.getOptimisticDoc().brief).toBe("Snapshot brief");
    expect(h1.getOptimisticDoc().genre).toBe("noir");
    expect(delta1?.meta?.set?.["brief"]).toBe("Snapshot brief");
    expect(delta1?.meta?.set?.["genre"]).toBe("noir");
    h1.dispose();

    // Direct resetConfirmed() before beginReplayFromConfirmed()
    const h2 = new WasmStoryboardOptimisticHandle(core, initialDoc);
    h2.resetConfirmed(snapshotDoc);
    h2.beginReplayFromConfirmed();
    const delta2 = h2.finishReplay() as StoryboardDocumentDelta | undefined;
    expect(delta2?.meta?.set?.["name"]).toBe("Board V2");
    expect(delta2?.meta?.set?.["brief"]).toBe("Snapshot brief");
    h2.dispose();
  });

  it("CARBON-CRIT-2: unversioned storyboard resource_change reconciles active live session", async () => {
    const getSnapshotSpy = jest.spyOn(backend, "getSnapshot");
    const getDeltasSpy = jest.spyOn(backend, "getDeltasSince");
    session = await mountLiveStoryboard(backend);

    await backend.applyOp({
      userId: "other",
      kind: "storyboard",
      id: BOARD_ID,
      mutationId: "sb-legacy-1",
      expectedRevision: 0,
      op: { op: "setBoardMeta", brief: "Legacy Brief" }
    });

    handleResourceChange({
      type: "resource_change",
      event: "updated",
      resource_type: "storyboard",
      resource: { id: BOARD_ID }
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await session.flush();

    expect(getDeltasSpy).toHaveBeenCalled();
    expect(getSnapshotSpy).toHaveBeenCalled();
    expect(session.getConfirmedDoc()?.brief).toBe("Legacy Brief");
    expect(session.getOptimisticDoc()?.brief).toBe("Legacy Brief");
  });

  it("CARBON-CRIT-8: resourceChangeToStoryboardChangeEvent forwards transition_type and preserves undo mirror", async () => {
    const event = resourceChangeToStoryboardChangeEvent({
      type: "resource_change",
      event: "updated",
      resource_type: "storyboard",
      resource: { id: BOARD_ID },
      revision: 2,
      base_revision: 1,
      transition_type: "apply",
      mutation_id: "sb-remote",
      writer_instance: "peer-inst",
      delta: { kind: "storyboard", meta: { set: { genre: "sci-fi" }, unset: [] } }
    });
    expect(event?.transitionType).toBe("apply");

    session = await mountLiveStoryboard(backend);
    useStoryboardStore.getState().setBrief(BOARD_ID, "Local Brief");
    await session.flush();
    expect(session.getStateSnapshot()?.confirmedUndoMirrorDepth).toBe(1);

    const revBefore = session.getConfirmedRevision();
    handleResourceChange({
      type: "resource_change",
      event: "updated",
      resource_type: "storyboard",
      resource: { id: BOARD_ID },
      revision: revBefore + 1,
      base_revision: revBefore,
      transition_type: "apply",
      mutation_id: "sb-remote-2",
      writer_instance: "peer-inst",
      delta: { kind: "storyboard", meta: { set: { genre: "sci-fi" }, unset: [] } },
      history: {
        canUndo: true,
        canRedo: false,
        undoLabel: "Peer Edit",
        redoLabel: "",
        undoDepth: 2,
        redoDepth: 0,
        topUndoSeq: 2,
        topUndoMutationId: "sb-remote-2"
      }
    });
    expect(session.getStateSnapshot()?.confirmedUndoMirrorDepth).toBe(2);
    expect(useStoryboardStore.getState().boards[BOARD_ID]?.genre).toBe("sci-fi");
  });
});
