/**
 * @jest-environment jsdom
 *
 * Real-WASM (`timeline.wasm`) integration tests for `timelineLiveSession.ts`
 * and `TimelineStore.ts` Phase 4 Wave 2B migration:
 * - 0 ms optimistic local apply (`createTrack`, `addClip`, `moveClips`,
 *   `trimClip`, `splitClips`, `deleteClips`, `markers.add`, `setTrack`)
 * - `temporal` middleware bypass when live session is attached (preserving
 *   offline `temporal` fallback when detached)
 * - 500 ms `groupId` typing/property burst coalescing
 * - `allowIndependent` disjoint `markers` <-> `clips` edits & server rebase
 * - remote delta patching + `ui_hint` (`timeline_seek`) routing via
 *   `handleResourceChange` -> `dispatchTimelineLiveResourceChange`
 * - optimistic undo / redo (`Cmd+Z` / `Cmd+Shift+Z`)
 * - `checkpoint` flushing pending edits and returning `versionId`
 * - idempotent `dispose()` across React StrictMode double-unmount
 */
import {
  areTimelineDomainsIndependent,
  classifyTimelineDeltaDomain,
  classifyTimelineOpDomain,
  type ApplyDocumentBatchRequest,
  type ApplyDocumentOpRequest,
  type DocumentCheckpointOutcome,
  type DocumentDeltasSinceResult,
  type DocumentHistorySummary,
  type DocumentMutationOutcome,
  type DocumentRevisionDeltaEntry,
  type DocumentSnapshotResult,
  type DocumentUndoRequest,
  type TimelineDocumentDelta
} from "@nodetool-ai/protocol";
import {
  DocumentConflictError,
  DocumentValidationError
} from "@nodetool-ai/document-services/optimistic";
import type { DocumentBackend } from "@nodetool-ai/document-services/backend";
import {
  loadTimelineWasmCore,
  type TimelineCoreModule
} from "@nodetool-ai/document-cores-wasm";
import type { TimelineClip, TimelineTrack } from "@nodetool-ai/timeline";
import type { ResourceChangeUpdate } from "../../ApiTypes";
import { handleResourceChange } from "../../resourceChangeHandler";
import {
  createTimelineStore,
  timelineTemporalOf,
  type TimelineStoreApi
} from "../TimelineStore";
import {
  WasmTimelineOptimisticHandle,
  createTimelineLiveSession,
  dispatchTimelineLiveResourceChange,
  timelineStateToLiveDocument,
  type TimelineLiveDocument,
  type TimelineLiveSession
} from "../timelineLiveSession";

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

class MockLiveTimelineBackend implements DocumentBackend {
  revision = 0;
  readonly applyOpCalls: ApplyDocumentOpRequest[] = [];
  readonly applyBatchCalls: ApplyDocumentBatchRequest[] = [];
  readonly undoCalls: DocumentUndoRequest[] = [];
  readonly redoCalls: DocumentUndoRequest[] = [];
  readonly checkpointCalls: Array<{ name?: string; saveType?: string }> = [];

  deferNextApplyOp: Deferred<void> | null = null;
  deferNextUndo: Deferred<void> | null = null;

  private core!: TimelineCoreModule;
  private serverHandle!: WasmTimelineOptimisticHandle;
  private readonly deltaLog: DocumentRevisionDeltaEntry[] = [];
  private undoStack: Array<{
    seq: number;
    mutationId: string;
    groupId?: string;
    label: string;
    forwardDelta: TimelineDocumentDelta;
    inverseDelta: TimelineDocumentDelta;
  }> = [];
  private redoStack: Array<{
    seq: number;
    mutationId: string;
    groupId?: string;
    label: string;
    forwardDelta: TimelineDocumentDelta;
    inverseDelta: TimelineDocumentDelta;
  }> = [];
  private seqCounter = 0;

  async init(initialDoc: TimelineLiveDocument): Promise<void> {
    this.core = await loadTimelineWasmCore();
    this.serverHandle = new WasmTimelineOptimisticHandle(this.core, initialDoc);
  }

  dispose(): void {
    this.serverHandle?.dispose();
  }

  getConfirmedDoc(): TimelineLiveDocument {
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
    kind: "timeline";
    id: string;
  }): Promise<DocumentSnapshotResult<TDoc>> {
    return {
      kind: req.kind,
      id: req.id,
      projectId: "personal:1",
      document: this.serverHandle.getConfirmedDoc() as unknown as TDoc,
      revision: this.revision,
      updatedAt: "2026-12-26T20:00:00.000Z",
      schemaVersion: 1,
      history: this.historySummary()
    };
  }

  async getDeltasSince(req: {
    userId: string;
    kind: "timeline";
    id: string;
    fromRevision: number;
  }): Promise<DocumentDeltasSinceResult> {
    const deltas = this.deltaLog.filter((d) => d.revision > req.fromRevision);
    const contiguous =
      deltas.length === 0
        ? req.fromRevision === this.revision
        : deltas[0].baseRevision === req.fromRevision;
    return {
      kind: req.kind,
      id: req.id,
      currentRevision: this.revision,
      updatedAt: "2026-12-26T20:00:00.000Z",
      fullReloadRequired: !contiguous,
      deltas: contiguous ? deltas : [],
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

    let rebasedFrom: number | undefined;
    if (req.expectedRevision !== this.revision) {
      if (req.allowIndependent === true) {
        const intervening = this.deltaLog.filter(
          (d) => d.revision > req.expectedRevision
        );
        const opDomain = classifyTimelineOpDomain(req.op.op);
        const allIndependent =
          intervening.length > 0 &&
          intervening.every((entry) => {
            if (!entry.delta || entry.delta.kind !== "timeline") return false;
            const dDomain = classifyTimelineDeltaDomain(
              entry.delta as TimelineDocumentDelta
            );
            return areTimelineDomainsIndependent(opDomain, dDomain);
          });
        if (!allIndependent) {
          throw new DocumentConflictError(
            "revision_conflict",
            `Expected ${req.expectedRevision}, current ${this.revision}`,
            { currentRevision: this.revision }
          );
        }
        rebasedFrom = req.expectedRevision;
      } else {
        throw new DocumentConflictError(
          "revision_conflict",
          `Expected ${req.expectedRevision}, current ${this.revision}`,
          { currentRevision: this.revision }
        );
      }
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
    this.deltaLog.push({
      baseRevision,
      revision: this.revision,
      transitionType: "apply",
      mutationId: req.mutationId,
      actorInstance: req.editingInstance ?? "",
      delta: res.delta
    });
    this.redoStack.length = 0;
    const top = this.undoStack[this.undoStack.length - 1];
    if (req.groupId && top && top.groupId === req.groupId) {
      top.mutationId = req.mutationId;
      top.forwardDelta = (res.delta ?? {
        kind: "timeline"
      }) as TimelineDocumentDelta;
    } else {
      this.seqCounter += 1;
      this.undoStack.push({
        seq: this.seqCounter,
        mutationId: req.mutationId,
        groupId: req.groupId,
        label: req.label ?? "",
        forwardDelta: (res.delta ?? {
          kind: "timeline"
        }) as TimelineDocumentDelta,
        inverseDelta: (res.inverseDelta ?? {
          kind: "timeline"
        }) as TimelineDocumentDelta
      });
    }
    return {
      kind: "timeline",
      id: req.id,
      baseRevision,
      revision: this.revision,
      ...(rebasedFrom !== undefined && { rebasedFrom }),
      updatedAt: "2026-12-26T20:00:01.000Z",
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
    this.deltaLog.push({
      baseRevision,
      revision: this.revision,
      transitionType: "apply",
      mutationId: req.mutationId,
      actorInstance: req.editingInstance ?? "",
      delta: res.delta
    });
    this.redoStack.length = 0;
    const top = this.undoStack[this.undoStack.length - 1];
    if (req.groupId && top && top.groupId === req.groupId) {
      top.mutationId = req.mutationId;
      top.forwardDelta = (res.delta ?? {
        kind: "timeline"
      }) as TimelineDocumentDelta;
    } else {
      this.seqCounter += 1;
      this.undoStack.push({
        seq: this.seqCounter,
        mutationId: req.mutationId,
        groupId: req.groupId,
        label: req.label ?? "",
        forwardDelta: (res.delta ?? {
          kind: "timeline"
        }) as TimelineDocumentDelta,
        inverseDelta: (res.inverseDelta ?? {
          kind: "timeline"
        }) as TimelineDocumentDelta
      });
    }
    return {
      kind: "timeline",
      id: req.id,
      baseRevision,
      revision: this.revision,
      updatedAt: "2026-12-26T20:00:01.000Z",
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
    this.deltaLog.push({
      baseRevision,
      revision: this.revision,
      transitionType: "undo",
      mutationId: req.mutationId,
      actorInstance: req.editingInstance ?? "",
      delta: entry.inverseDelta
    });
    this.redoStack.push(entry);
    return {
      kind: "timeline",
      id: req.id,
      baseRevision,
      revision: this.revision,
      updatedAt: "2026-12-26T20:00:02.000Z",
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
    this.deltaLog.push({
      baseRevision,
      revision: this.revision,
      transitionType: "redo",
      mutationId: req.mutationId,
      actorInstance: req.editingInstance ?? "",
      delta: entry.forwardDelta
    });
    this.undoStack.push(entry);
    return {
      kind: "timeline",
      id: req.id,
      baseRevision,
      revision: this.revision,
      updatedAt: "2026-12-26T20:00:03.000Z",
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
      kind: "timeline",
      id: req.id,
      revision: this.revision,
      updatedAt: "2026-12-26T20:00:04.000Z",
      fileHash: `hash-rev-${this.revision}`,
      versionId: `tl_ver_${this.revision}`
    };
  }

  async emitUiHint(): Promise<void> {}

  async saveLegacy(): Promise<never> {
    throw new Error("unused");
  }
}

const SEQUENCE_ID = "71717171717171717171717171717171";

function makeBaseTrack(): TimelineTrack {
  return {
    id: "track_v1",
    name: "V1",
    type: "video",
    index: 0,
    visible: true,
    locked: false,
    muted: false,
    solo: false,
    heightPx: 64
  };
}

function makeBaseClip(overrides: Partial<TimelineClip> = {}): TimelineClip {
  return {
    id: "clip_1",
    trackId: "track_v1",
    name: "Intro",
    mediaType: "video",
    sourceType: "imported",
    status: "generated",
    startMs: 0,
    durationMs: 4000,
    inPointMs: 0,
    outPointMs: 4000,
    locked: false,
    versions: [],
    ...overrides
  };
}

async function setupLiveTimelineStore(options?: {
  now?: () => number;
  tracks?: TimelineTrack[];
  clips?: TimelineClip[];
}): Promise<{
  store: TimelineStoreApi;
  backend: MockLiveTimelineBackend;
  session: TimelineLiveSession;
  uiHints: Array<{ hintType: string; payload: Readonly<Record<string, unknown>> }>;
}> {
  const store = createTimelineStore({
    tracks: options?.tracks ?? [makeBaseTrack()],
    clips: options?.clips ?? [makeBaseClip()],
    markers: [],
    durationMs: 4000
  });
  store.setState({ sequenceId: SEQUENCE_ID });

  const initialDoc = timelineStateToLiveDocument(store.getState());
  const backend = new MockLiveTimelineBackend();
  await backend.init(initialDoc);

  const uiHints: Array<{
    hintType: string;
    payload: Readonly<Record<string, unknown>>;
  }> = [];

  const session = createTimelineLiveSession({
    sequenceId: SEQUENCE_ID,
    initialDocument: initialDoc,
    initialRevision: 0,
    backend,
    editingInstance: "tab-tl-web-1",
    ...(options?.now && { now: options.now }),
    onDelta: (delta) => store.getState().applyLiveDelta(delta),
    onSnapshotReset: (doc, rev) =>
      store.getState().applyLiveSnapshot(doc, rev),
    onHistoryChange: (history) => store.getState().setLiveHistory(history),
    onRevisionChange: (rev) => store.getState().setLiveRevision(rev),
    onUiHint: (hint) =>
      uiHints.push({ hintType: hint.hintType, payload: hint.payload })
  });
  await session.ready;
  store.getState().attachLiveSession(session);

  return { store, backend, session, uiHints };
}

describe("TimelineLiveSession + TimelineStore (real timeline.wasm)", () => {
  it("applies discrete clip, track, and marker ops optimistically in 0 ms while RPC is deferred and bypasses temporal", async () => {
    const { store, backend, session } = await setupLiveTimelineStore();
    try {
      const gate = createDeferred<void>();
      backend.deferNextApplyOp = gate;

      // 1. Move clip -> 0 ms optimistic update before server responds
      store.getState().moveClip("clip_1", 500);
      expect(store.getState().clips[0]?.startMs).toBe(500);
      expect(backend.applyOpCalls).toHaveLength(1);
      expect(backend.applyOpCalls[0]?.op).toMatchObject({
        op: "moveClips",
        clipId: "clip_1",
        deltaMs: 500
      });
      // Temporal middleware stays bypassed (0 entries recorded)
      expect(timelineTemporalOf(store).pastStates).toHaveLength(0);

      // 2. Trim, split, add track, add marker, setTrack while first RPC is still deferred
      store.getState().trimClipEnd("clip_1", -500);
      expect(store.getState().clips[0]?.durationMs).toBe(3500);

      store.getState().splitClipAtTime("clip_1", 2000);
      expect(store.getState().clips).toHaveLength(2);

      const audioTrackId = store.getState().insertTrack("audio", 1, "A1");
      expect(store.getState().tracks.map((t) => t.id)).toEqual([
        "track_v1",
        audioTrackId
      ]);

      store.getState().setTrackMuted(audioTrackId, true);
      expect(
        store.getState().tracks.find((t) => t.id === audioTrackId)?.muted
      ).toBe(true);

      const marker = store.getState().addMarker({
        timeMs: 1200,
        label: "Beat Drop"
      });
      expect(store.getState().markers.map((m) => m.id)).toEqual([marker.id]);

      const addedClip = makeBaseClip({
        id: "clip_2",
        trackId: "track_v1",
        startMs: 5000,
        durationMs: 1000
      });
      store.getState().addClip(addedClip);
      expect(store.getState().clips.some((c) => c.id === "clip_2")).toBe(true);

      store.getState().deleteClip("clip_2");
      expect(store.getState().clips.some((c) => c.id === "clip_2")).toBe(false);

      // Single in-flight discipline: still only 1 RPC sent while gate is held
      expect(backend.applyOpCalls).toHaveLength(1);
      expect(timelineTemporalOf(store).pastStates).toHaveLength(0);

      // Release server gate and flush all queued RPCs cleanly
      gate.resolve();
      await session.flush();

      expect(backend.revision).toBe(8);
      expect(session.getConfirmedRevision()).toBe(8);
      expect(backend.getConfirmedDoc().clips).toHaveLength(2);
      expect(backend.getConfirmedDoc().markers).toHaveLength(1);
      expect(backend.getConfirmedDoc().tracks).toHaveLength(2);
    } finally {
      store.getState().detachLiveSession();
      backend.dispose();
    }
  });

  it("coalesces typing/property bursts with matching groupId within 500 ms and undoes the whole burst in one step", async () => {
    let nowMs = 10_000;
    const { store, backend, session } = await setupLiveTimelineStore({
      now: () => nowMs
    });
    try {
      const gate = createDeferred<void>();
      backend.deferNextApplyOp = gate;

      // Rapid track rename burst within 500 ms -> coalesced on client & server
      store.getState().setTrackName("track_v1", "Main");
      nowMs += 100;
      store.getState().setTrackName("track_v1", "Main V");
      nowMs += 100;
      store.getState().setTrackName("track_v1", "Main Video");

      expect(store.getState().tracks[0]?.name).toBe("Main Video");

      gate.resolve();
      await session.flush();

      expect(backend.getConfirmedDoc().tracks[0]?.name).toBe("Main Video");
      // Server coalesced matching groupId ("track:track_v1:name") into 1 undo entry
      expect(session.getHistorySummary().undoDepth).toBe(1);

      // Rapid clip opacity slider burst -> groupId "clip:clip_1:opacity"
      nowMs += 600;
      store.getState().patchClip("clip_1", { opacity: 0.7 });
      nowMs += 50;
      store.getState().patchClip("clip_1", { opacity: 0.5 });
      await session.flush();

      expect(store.getState().clips[0]?.opacity).toBe(0.5);
      expect(session.getHistorySummary().undoDepth).toBe(2);

      // Undo clip opacity burst, then undo track rename burst -> restores "V1" in 1 step
      store.getState().undo();
      store.getState().undo();
      await session.flush();

      expect(store.getState().tracks[0]?.name).toBe("V1");
      expect(backend.getConfirmedDoc().tracks[0]?.name).toBe("V1");
    } finally {
      store.getState().detachLiveSession();
      backend.dispose();
    }
  });

  it("supports allowIndependent disjoint markers <-> clips edits and rebases cleanly", async () => {
    const { store, backend, session } = await setupLiveTimelineStore();
    try {
      // Simulate a concurrent remote clip edit directly on the server (rev 0 -> 1)
      await backend.applyOp({
        userId: "other-user",
        kind: "timeline",
        id: SEQUENCE_ID,
        op: { op: "moveClips", clipId: "clip_1", deltaMs: 750 },
        expectedRevision: 0,
        mutationId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        editingInstance: "remote-tab"
      });
      expect(backend.revision).toBe(1);
      // Local client is still at confirmedRevision = 0!
      expect(session.getConfirmedRevision()).toBe(0);

      // Local user adds a marker (sends allowIndependent: true at stale expectedRevision=0)
      const marker = store.getState().addMarker({
        timeMs: 1500,
        label: "Chorus"
      });
      expect(store.getState().markers[0]?.id).toBe(marker.id);

      await session.flush();

      // Server rebased the disjoint markers.add cleanly on top of rev 1 -> rev 2!
      const localCall = backend.applyOpCalls.find(
        (c) => c.op.op === "markers.add"
      );
      expect(localCall?.allowIndependent).toBe(true);
      expect(backend.revision).toBe(2);
      expect(session.getConfirmedRevision()).toBe(2);

      // Both the remote clip move AND the local marker exist on both server and store!
      expect(backend.getConfirmedDoc().clips[0]?.startMs).toBe(750);
      expect(backend.getConfirmedDoc().markers.map((m) => m.id)).toEqual([
        marker.id
      ]);
      expect(store.getState().clips[0]?.startMs).toBe(750);
      expect(store.getState().markers.map((m) => m.id)).toEqual([marker.id]);
    } finally {
      store.getState().detachLiveSession();
      backend.dispose();
    }
  });

  it("routes remote WS delta updates and ui_hint (timeline_seek) via handleResourceChange without resetting transient editor flags", async () => {
    const { store, backend, session, uiHints } = await setupLiveTimelineStore();
    try {
      // Set transient editor UI flags that must survive remote delta patching
      store.getState().setLinkedSelection(false);
      store.getState().setTrackTargeted("track_v1", false);

      // Execute a remote edit on the server and deliver its WS resource_change frame
      const remoteOutcome = await backend.applyOp({
        userId: "agent",
        kind: "timeline",
        id: SEQUENCE_ID,
        op: { op: "markers.add", id: "m_remote", timeMs: 2250, label: "Agent Cue" },
        expectedRevision: 0,
        mutationId: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        editingInstance: "mcp-agent"
      });

      const updateFrame: ResourceChangeUpdate = {
        type: "resource_change",
        event: "updated",
        resource_type: "timelinesequence",
        resource: { id: SEQUENCE_ID },
        revision: remoteOutcome.revision,
        base_revision: remoteOutcome.baseRevision,
        mutation_id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        writer_instance: "mcp-agent",
        delta: remoteOutcome.delta,
        history: remoteOutcome.history
      };
      handleResourceChange(updateFrame);

      expect(store.getState().markers).toHaveLength(1);
      expect(store.getState().markers[0]).toMatchObject({
        id: "m_remote",
        timeMs: 2250,
        label: "Agent Cue"
      });
      expect(session.getConfirmedRevision()).toBe(1);
      // Transient UI state preserved
      expect(store.getState().linkedSelection).toBe(false);
      expect(store.getState().untargetedTrackIds.has("track_v1")).toBe(true);

      // Ephemeral timeline_seek ui_hint routed cleanly via handleResourceChange
      handleResourceChange({
        type: "resource_change",
        event: "ui_hint",
        resource_type: "timelinesequence",
        resource: { id: SEQUENCE_ID },
        writer_instance: "mcp-agent",
        ui_hint: {
          hintType: "timeline_seek",
          payload: { timeMs: 2250 }
        }
      });
      expect(uiHints).toEqual([
        { hintType: "timeline_seek", payload: { timeMs: 2250 } }
      ]);
      expect(session.getConfirmedRevision()).toBe(1);
    } finally {
      store.getState().detachLiveSession();
      backend.dispose();
    }
  });

  it("supports optimistic undo/redo (via store and temporal proxy), checkpoint returning versionId, offline temporal fallback after detach, and idempotent dispose()", async () => {
    const { store, backend, session } = await setupLiveTimelineStore();
    try {
      store.getState().moveClip("clip_1", 1000);
      await session.flush();
      expect(store.getState().clips[0]?.startMs).toBe(1000);

      // Optimistic undo while server undo RPC is deferred
      const undoGate = createDeferred<void>();
      backend.deferNextUndo = undoGate;

      // Temporal proxy routes undo() straight to liveSession.undo()
      timelineTemporalOf(store).undo();
      expect(store.getState().clips[0]?.startMs).toBe(0);
      expect(backend.undoCalls).toHaveLength(1);

      undoGate.resolve();
      await session.flush();
      expect(backend.getConfirmedDoc().clips[0]?.startMs).toBe(0);

      // Optimistic redo via temporal proxy
      timelineTemporalOf(store).redo();
      expect(store.getState().clips[0]?.startMs).toBe(1000);
      await session.flush();
      expect(backend.getConfirmedDoc().clips[0]?.startMs).toBe(1000);
      expect(backend.redoCalls).toHaveLength(1);

      // Checkpoint flushes queued edits and returns versionId
      store.getState().addMarker({ timeMs: 500, label: "Checkpoint Cue" });
      const cp = await store.getState().checkpoint({
        name: "Rough Cut",
        saveType: "checkpoint"
      });
      expect(cp).toMatchObject({
        kind: "timeline",
        id: SEQUENCE_ID,
        revision: 4,
        versionId: "tl_ver_4"
      });
      expect(backend.checkpointCalls).toEqual([
        { name: "Rough Cut", saveType: "checkpoint" }
      ]);

      // Detach & idempotent dispose (React StrictMode double-unmount)
      store.getState().detachLiveSession();
      expect(() => session.dispose()).not.toThrow();
      expect(session.isDisposed()).toBe(true);
      expect(
        dispatchTimelineLiveResourceChange({
          type: "resource_change",
          event: "ui_hint",
          resource_type: "timelinesequence",
          resource: { id: SEQUENCE_ID },
          ui_hint: { hintType: "timeline_seek", payload: { timeMs: 0 } }
        })
      ).toBe(false);

      // Offline temporal undo/redo fallback works cleanly after detaching!
      store.getState().moveClip("clip_1", 500);
      expect(store.getState().clips[0]?.startMs).toBe(1500);
      expect(timelineTemporalOf(store).pastStates.length).toBeGreaterThan(0);
      store.getState().undo();
      expect(store.getState().clips[0]?.startMs).toBe(1000);
      store.getState().redo();
      expect(store.getState().clips[0]?.startMs).toBe(1500);
    } finally {
      store.getState().detachLiveSession();
      backend.dispose();
    }
  });
});
