/**
 * In-memory reference persistence adapter implementing the exact D1 §2 & §3
 * transaction, undo/redo stack, 500 ms `groupId` coalescing, append-only
 * `document_revision_deltas`, `document_mutations` replay, and checkpoint rules.
 *
 * Used by unit/contract tests and local harnesses before Phase 1 database
 * adapter wiring.
 */
import {
  DEFAULT_DOCUMENT_UNDO_LIMIT,
  DOCUMENT_COALESCE_WINDOW_MS,
  DOCUMENT_MAX_QUEUE_BYTES,
  EMPTY_DOCUMENT_HISTORY_SUMMARY,
  SKETCH_DOCUMENT_UNDO_LIMIT,
  isDraftVersionedKind,
  sha256Hex,
  type DocumentCheckpointOutcome,
  type DocumentHistorySummary,
  type DocumentMutationOutcome,
  type DocumentRevisionDeltaEntry,
  type LiveDocumentKind
} from "@nodetool-ai/protocol";
import type {
  CommitCheckpointArgs,
  CommitLiveMutationArgs,
  CommitLiveMutationResult,
  LiveDocumentRow,
  StoredDocumentMutation,
  StoredUndoEntry,
  WorkspaceDocumentPersistenceAdapter
} from "./workspace-backend.js";

const MAX_DELTA_LOG_ENTRIES = 64;
const MAX_MUTATION_RECORDS = 128;

const utf8Encoder = new TextEncoder();

function byteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

interface StoredDocState {
  row: LiveDocumentRow;
  undoEntries: StoredUndoEntry[];
  revisionDeltas: DocumentRevisionDeltaEntry[];
  mutations: Map<string, StoredDocumentMutation>;
  mutationOrder: string[];
  nextSeq: number;
  versionCounter: number;
  lastFileHash?: string;
}

export interface InMemoryDocumentPersistenceOptions {
  readonly now?: () => number;
  readonly undoByteBudget?: number;
  readonly deltaLogLimit?: number;
}

export class InMemoryDocumentPersistence
  implements WorkspaceDocumentPersistenceAdapter
{
  private readonly docs = new Map<string, StoredDocState>();
  private readonly now: () => number;
  private readonly undoByteBudget: number;
  private readonly deltaLogLimit: number;
  private txChain: Promise<unknown> = Promise.resolve();

  constructor(options: InMemoryDocumentPersistenceOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.undoByteBudget = options.undoByteBudget ?? DOCUMENT_MAX_QUEUE_BYTES;
    this.deltaLogLimit = options.deltaLogLimit ?? MAX_DELTA_LOG_ENTRIES;
  }

  private key(kind: LiveDocumentKind, id: string): string {
    return `${kind}:${id}`;
  }

  seedDocument(row: LiveDocumentRow): void {
    this.docs.set(this.key(row.kind, row.id), {
      row: { ...row },
      undoEntries: [],
      revisionDeltas: [],
      mutations: new Map(),
      mutationOrder: [],
      nextSeq: 1,
      versionCounter: 0
    });
  }

  getStoredState(kind: LiveDocumentKind, id: string): {
    readonly row: LiveDocumentRow;
    readonly undoEntries: readonly StoredUndoEntry[];
    readonly revisionDeltas: readonly DocumentRevisionDeltaEntry[];
    readonly mutationCount: number;
    readonly lastFileHash?: string;
  } | null {
    const state = this.docs.get(this.key(kind, id));
    if (!state) {
      return null;
    }
    return {
      row: state.row,
      undoEntries: [...state.undoEntries],
      revisionDeltas: [...state.revisionDeltas],
      mutationCount: state.mutations.size,
      lastFileHash: state.lastFileHash
    };
  }

  async withTransaction<T>(run: () => Promise<T>): Promise<T> {
    const previous = this.txChain;
    let release!: () => void;
    this.txChain = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await run();
    } finally {
      release();
    }
  }

  async loadRow(kind: LiveDocumentKind, id: string): Promise<LiveDocumentRow | null> {
    const state = this.docs.get(this.key(kind, id));
    return state ? { ...state.row } : null;
  }

  async findMutation(
    kind: LiveDocumentKind,
    documentId: string,
    mutationId: string
  ): Promise<StoredDocumentMutation | null> {
    const state = this.docs.get(this.key(kind, documentId));
    return state?.mutations.get(mutationId) ?? null;
  }

  async getHistorySummary(
    kind: LiveDocumentKind,
    documentId: string
  ): Promise<DocumentHistorySummary> {
    const state = this.docs.get(this.key(kind, documentId));
    if (!state) {
      return EMPTY_DOCUMENT_HISTORY_SUMMARY;
    }
    return this.computeHistorySummary(state);
  }

  async getTopUndoEntry(
    kind: LiveDocumentKind,
    documentId: string
  ): Promise<StoredUndoEntry | null> {
    const state = this.docs.get(this.key(kind, documentId));
    if (!state) {
      return null;
    }
    const applied = state.undoEntries.filter((entry) => entry.state === "applied");
    if (applied.length === 0) {
      return null;
    }
    applied.sort((a, b) => b.seq - a.seq);
    return applied[0] ?? null;
  }

  async getTopRedoEntry(
    kind: LiveDocumentKind,
    documentId: string
  ): Promise<StoredUndoEntry | null> {
    const state = this.docs.get(this.key(kind, documentId));
    if (!state) {
      return null;
    }
    const undone = state.undoEntries.filter((entry) => entry.state === "undone");
    if (undone.length === 0) {
      return null;
    }
    undone.sort((a, b) => a.seq - b.seq);
    return undone[0] ?? null;
  }

  async listRevisionDeltasSince(
    kind: LiveDocumentKind,
    documentId: string,
    fromRevision: number
  ): Promise<{
    readonly deltas: readonly DocumentRevisionDeltaEntry[];
    readonly fullReloadRequired: boolean;
  }> {
    const state = this.docs.get(this.key(kind, documentId));
    if (!state) {
      return { deltas: [], fullReloadRequired: true };
    }
    if (fromRevision === state.row.revision) {
      return { deltas: [], fullReloadRequired: false };
    }
    if (fromRevision > state.row.revision) {
      return { deltas: [], fullReloadRequired: true };
    }
    const entries = state.revisionDeltas
      .filter((entry) => entry.revision > fromRevision)
      .sort((a, b) => a.revision - b.revision);

    if (entries.length === 0) {
      return { deltas: [], fullReloadRequired: true };
    }
    if (entries[0].baseRevision !== fromRevision) {
      return { deltas: [], fullReloadRequired: true };
    }
    let expectedBase = fromRevision;
    for (const entry of entries) {
      if (entry.baseRevision !== expectedBase || entry.deltaOmitted) {
        return { deltas: [], fullReloadRequired: true };
      }
      expectedBase = entry.revision;
    }
    if (expectedBase !== state.row.revision) {
      return { deltas: [], fullReloadRequired: true };
    }
    return { deltas: entries, fullReloadRequired: false };
  }

  async commitMutation(args: CommitLiveMutationArgs): Promise<CommitLiveMutationResult> {
    const state = this.docs.get(this.key(args.kind, args.id));
    if (!state) {
      throw new Error(`Document ${args.kind}:${args.id} not found`);
    }

    const nowMs = this.now();
    const updatedAt = new Date(nowMs).toISOString();
    const nextRevision = args.baseRevision + 1;

    if (args.transitionType === "apply" && args.undoEntry) {
      // Clear undone redo branch on new forward apply.
      state.undoEntries = state.undoEntries.filter((entry) => entry.state === "applied");

      const topApplied = this.findTopApplied(state);
      const canCoalesce =
        topApplied !== null &&
        topApplied.payloadFormat === args.undoEntry.payloadFormat &&
        args.undoEntry.groupId !== undefined &&
        args.undoEntry.groupId.length > 0 &&
        topApplied.groupId === args.undoEntry.groupId &&
        topApplied.actorUserId === args.actorUserId &&
        topApplied.actorInstance === args.actorInstance &&
        nowMs - Date.parse(topApplied.createdAt) <= DOCUMENT_COALESCE_WINDOW_MS;

      const composedForward =
        canCoalesce && topApplied && args.undoEntry.composeForward
          ? args.undoEntry.composeForward(
              topApplied.forwardPayload,
              topApplied.inversePayload
            )
          : null;
      const composedInverse =
        canCoalesce && topApplied && args.undoEntry.composeInverse
          ? args.undoEntry.composeInverse(topApplied.inversePayload)
          : null;

      if (
        canCoalesce &&
        topApplied &&
        composedForward !== null &&
        composedInverse !== null
      ) {
        const payloadBytes =
          byteLength(composedForward) + byteLength(composedInverse);
        const index = state.undoEntries.indexOf(topApplied);
        state.undoEntries[index] = {
          ...topApplied,
          mutationId: args.mutationId,
          resultRevision: nextRevision,
          label: args.undoEntry.label || topApplied.label,
          forwardPayload: composedForward,
          inversePayload: composedInverse,
          payloadBytes,
          createdAt: updatedAt
        };
      } else {
        const seq = state.nextSeq++;
        const payloadBytes =
          byteLength(args.undoEntry.forwardPayload) +
          byteLength(args.undoEntry.inversePayload);
        state.undoEntries.push({
          id: sha256Hex(`${args.kind}:${args.id}:undo:${seq}`).slice(0, 32),
          kind: args.kind,
          documentId: args.id,
          userId: args.ownerUserId,
          actorUserId: args.actorUserId,
          seq,
          state: "applied",
          groupId: args.undoEntry.groupId,
          mutationId: args.mutationId,
          baseRevision: args.baseRevision,
          resultRevision: nextRevision,
          label: args.undoEntry.label,
          actorInstance: args.actorInstance,
          payloadFormat: args.undoEntry.payloadFormat,
          forwardPayload: args.undoEntry.forwardPayload,
          inversePayload: args.undoEntry.inversePayload,
          payloadBytes,
          createdAt: updatedAt
        });
      }

      this.pruneUndoEntries(state, args.kind);
    } else if (
      (args.transitionType === "undo" || args.transitionType === "redo") &&
      args.flipUndoEntrySeq !== undefined
    ) {
      const targetState = args.transitionType === "undo" ? "undone" : "applied";
      const idx = state.undoEntries.findIndex(
        (entry) => entry.seq === args.flipUndoEntrySeq
      );
      if (idx !== -1) {
        state.undoEntries[idx] = {
          ...state.undoEntries[idx],
          state: targetState
        };
      }
    }

    state.revisionDeltas.push({
      baseRevision: args.baseRevision,
      revision: nextRevision,
      transitionType: args.transitionType,
      mutationId: args.mutationId,
      actorInstance: args.actorInstance,
      ...(args.delta !== undefined && !args.deltaOmitted && { delta: args.delta }),
      ...(args.deltaOmitted && { deltaOmitted: true })
    });
    if (state.revisionDeltas.length > this.deltaLogLimit) {
      state.revisionDeltas.splice(0, state.revisionDeltas.length - this.deltaLogLimit);
    }

    state.row = {
      ...state.row,
      revision: nextRevision,
      updatedAt,
      document: args.nextDocument
    };

    const history = this.computeHistorySummary(state);
    const replayOutcome: DocumentMutationOutcome = {
      kind: args.kind,
      id: args.id,
      baseRevision: args.baseRevision,
      revision: nextRevision,
      ...(args.rebasedFrom !== undefined && { rebasedFrom: args.rebasedFrom }),
      updatedAt,
      ...(!args.replayDeltaOmitted && args.delta !== undefined && { delta: args.delta }),
      ...(args.replayDeltaOmitted && { deltaOmitted: true }),
      history,
      ...(args.idMap !== undefined && { idMap: args.idMap }),
      replayed: false
    };

    state.mutations.set(args.mutationId, {
      mutationId: args.mutationId,
      requestHash: args.requestHash,
      resultRevision: nextRevision,
      outcome: replayOutcome
    });
    state.mutationOrder.push(args.mutationId);
    while (state.mutationOrder.length > MAX_MUTATION_RECORDS) {
      const oldest = state.mutationOrder.shift();
      if (oldest) {
        state.mutations.delete(oldest);
      }
    }

    return {
      revision: nextRevision,
      updatedAt,
      history,
      updatedRow: { ...state.row }
    };
  }

  async commitCheckpoint(
    args: CommitCheckpointArgs
  ): Promise<DocumentCheckpointOutcome> {
    const state = this.docs.get(this.key(args.kind, args.id));
    if (!state) {
      throw new Error(`Document ${args.kind}:${args.id} not found`);
    }
    const fileHash =
      args.materializedFileHash ??
      (args.materializedFileBytes
        ? sha256Hex(
            Array.from(args.materializedFileBytes, (b) =>
              b.toString(16).padStart(2, "0")
            ).join("")
          )
        : sha256Hex(JSON.stringify(state.row.document)));
    state.lastFileHash = fileHash;

    // Only the 5 draft-versioned kinds produce a versionId (never application_versions).
    let versionId: string | undefined;
    if (isDraftVersionedKind(args.kind)) {
      state.versionCounter += 1;
      versionId = sha256Hex(
        `${args.kind}:${args.id}:ver:${state.versionCounter}`
      ).slice(0, 32);
    }

    return {
      kind: args.kind,
      id: args.id,
      revision: state.row.revision,
      updatedAt: state.row.updatedAt,
      fileHash,
      ...(versionId !== undefined && { versionId })
    };
  }

  private findTopApplied(state: StoredDocState): StoredUndoEntry | null {
    let best: StoredUndoEntry | null = null;
    for (const entry of state.undoEntries) {
      if (entry.state === "applied" && (!best || entry.seq > best.seq)) {
        best = entry;
      }
    }
    return best;
  }

  private pruneUndoEntries(state: StoredDocState, kind: LiveDocumentKind): void {
    const maxEntries =
      kind === "image_document"
        ? SKETCH_DOCUMENT_UNDO_LIMIT
        : DEFAULT_DOCUMENT_UNDO_LIMIT;
    const applied = state.undoEntries
      .filter((entry) => entry.state === "applied")
      .sort((a, b) => a.seq - b.seq);
    const undone = state.undoEntries.filter((entry) => entry.state === "undone");

    while (applied.length > maxEntries && applied.length > 1) {
      applied.shift();
    }
    let totalBytes = applied.reduce((sum, entry) => sum + entry.payloadBytes, 0);
    while (totalBytes > this.undoByteBudget && applied.length > 1) {
      const removed = applied.shift()!;
      totalBytes -= removed.payloadBytes;
    }

    state.undoEntries = [...applied, ...undone];
  }

  private computeHistorySummary(state: StoredDocState): DocumentHistorySummary {
    const applied = state.undoEntries
      .filter((entry) => entry.state === "applied")
      .sort((a, b) => b.seq - a.seq);
    const undone = state.undoEntries
      .filter((entry) => entry.state === "undone")
      .sort((a, b) => a.seq - b.seq);

    const topUndo = applied[0];
    const topRedo = undone[0];
    return {
      canUndo: applied.length > 0,
      canRedo: undone.length > 0,
      undoLabel: topUndo?.label ?? "",
      redoLabel: topRedo?.label ?? "",
      undoDepth: applied.length,
      redoDepth: undone.length,
      ...(topUndo !== undefined && { topUndoSeq: topUndo.seq }),
      ...(topRedo !== undefined && { topRedoSeq: topRedo.seq }),
      ...(topUndo?.mutationId !== undefined && {
        topUndoMutationId: topUndo.mutationId
      }),
      ...(topRedo?.mutationId !== undefined && {
        topRedoMutationId: topRedo.mutationId
      })
    };
  }
}
