/**
 * `OptimisticDocumentSession` — D2 §3 client state machine for 0 ms optimistic
 * local apply, single in-flight RPC pipelining, bounded pending coalescing,
 * early WS self-echo (`settledByFeed`), `deltaOmitted` local root promotion,
 * single-flight `catchUpBuffer`, deterministic `idSeed`-preserving rebase, and
 * virtual undo/redo cursor reconciliation.
 */
import {
  DEFAULT_DOCUMENT_UNDO_LIMIT,
  DOCUMENT_COALESCE_WINDOW_MS,
  DOCUMENT_MAX_BATCH_OPS,
  DOCUMENT_MAX_PENDING_OPS,
  DOCUMENT_MAX_QUEUE_BYTES,
  SKETCH_DOCUMENT_UNDO_LIMIT,
  isNumber,
  isString,
  normalizeLiveDocumentKind,
  type DocumentChangeEvent,
  type DocumentDelta,
  type DocumentHistorySummary,
  type DocumentMutationOutcome,
  type DocumentOperation,
  type DocumentUiHintEvent,
  type LiveDocumentKind,
  type NodeTypeContract
} from "@nodetool-ai/protocol";
import {
  DocumentUnavailableError,
  DocumentValidationError,
  isDocumentBackendError,
  isDocumentConflictError
} from "../backend/errors.js";
import type { DocumentBackend } from "../backend/types.js";
import type { ProjectScope } from "../reads/scope.js";
import {
  DocumentQueueLimitError,
  type CrossUserUndoPrompt,
  type OptimisticApplyBatchInput,
  type OptimisticApplyOpInput,
  type OptimisticApplyResult,
  type OptimisticConflictNotice,
  type OptimisticDocumentHandle,
  type OptimisticInFlightSpec,
  type OptimisticSessionOptions,
  type OptimisticSessionStateSnapshot,
  type OptimisticUndoRedoResult
} from "./types.js";

const utf8Encoder = new TextEncoder();

type MeasurablePayload =
  | DocumentOperation
  | readonly DocumentOperation[]
  | DocumentDelta
  | readonly DocumentDelta[]
  | undefined;

function estimateJsonBytes(value: MeasurablePayload): number {
  if (value === undefined) {
    return 0;
  }
  try {
    return utf8Encoder.encode(JSON.stringify(value)).byteLength;
  } catch {
    return 64;
  }
}

function defaultGenerateHex32(): string {
  const bytes = new Uint8Array(16);
  const cryptoObj = globalThis.crypto;
  if (cryptoObj?.getRandomValues) {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

interface MirrorEntry {
  seq?: number;
  mutationId?: string;
  groupId?: string;
  timestamp: number;
  label: string;
  actorInstance?: string;
  forwardDeltas: DocumentDelta[];
  inverseDeltas: DocumentDelta[];
  bytes: number;
}

interface QueuedForwardMutation {
  kind: "op" | "batch";
  mutationId: string;
  readonly idSeed: string;
  op?: DocumentOperation;
  ops?: DocumentOperation[];
  label: string;
  groupId?: string;
  allowIndependent?: boolean;
  requiresMutationId?: string;
  nodeTypeContracts?: Readonly<Record<string, NodeTypeContract>>;
  timestamp: number;
  localForwards: DocumentDelta[];
  localInverses: DocumentDelta[];
  idMap?: Readonly<Record<string, string>>;
  hasMintedIds: boolean;
  undoneLocally: boolean;
  bytes: number;
  deferreds: Array<Deferred<DocumentMutationOutcome | null>>;
}

interface QueuedUndoRedoMutation {
  kind: "undo" | "redo";
  mutationId: string;
  label: string;
  timestamp: number;
  targetSeq?: number;
  targetMutationId?: string;
  allowCrossUserUndo?: boolean;
  /** True when the server history has entries beyond the local mirror (no blind local preview). */
  blind: boolean;
  /** True when bound to an unconfirmed `inFlight` forward mutation. */
  boundToInFlight: boolean;
  /** Deltas applied locally in 0 ms when enqueued (inverses for undo, forwards for redo). */
  localDeltas: DocumentDelta[];
  /** Deltas to restore local state if this unsent entry is cancelled before dispatch. */
  localRestoreDeltas: DocumentDelta[];
  /** Mirror entry popped when enqueued (restored on cancel/failure, moved across stacks on dispatch). */
  mirrorEntry?: MirrorEntry;
  /** Popped pending tail when undoing a split `groupId` burst spanning `inFlight` + `pending[0]`. */
  cancelledSplitTail?: QueuedForwardMutation;
  bytes: number;
  deferreds: Array<Deferred<DocumentMutationOutcome | null>>;
}

type QueuedMutation = QueuedForwardMutation | QueuedUndoRedoMutation;

function isUndoRedoMutation(
  entry: QueuedMutation
): entry is QueuedUndoRedoMutation {
  return entry.kind === "undo" || entry.kind === "redo";
}

interface InFlightMutation {
  entry: QueuedMutation;
  baseConfirmedRevision: number;
  settledByFeed: boolean;
  conflictRetries: number;
  transientRetries: number;
  /** Tracks whether a mirror entry was moved to the opposite stack on dispatch. */
  movedMirrorEntry?: MirrorEntry;
  /** Set if replay during remote delta / 409 determined this in-flight mutation is no longer valid. */
  droppedDuringReplay: boolean;
}

const MAX_SETTLED_MUTATION_IDS = 256;

export class OptimisticDocumentSession<TDoc = unknown> {
  private readonly backend: DocumentBackend;
  private readonly handle: OptimisticDocumentHandle<TDoc>;
  private readonly kind: LiveDocumentKind;
  private readonly id: string;
  private readonly userId: string;
  private readonly editingInstance: string;
  private readonly scope?: ProjectScope;
  private readonly maxPendingOps: number;
  private readonly maxQueueBytes: number;
  private readonly maxUndoMirrorEntries: number;
  private readonly coalesceWindowMs: number;
  private readonly maxConflictRetries: number;
  private readonly maxTransientRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly now: () => number;
  private readonly generateId: () => string;
  private readonly scheduleTimer: (fn: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  private readonly cancelTimer: (timer: ReturnType<typeof setTimeout>) => void;
  private readonly onDelta?: (delta: DocumentDelta) => void;
  private readonly onHistoryChange?: (history: DocumentHistorySummary) => void;
  private readonly onConflict?: (notice: OptimisticConflictNotice) => void;
  private readonly onCrossUserUndoRequired?: (prompt: CrossUserUndoPrompt) => void;
  private readonly onUiHint?: (hint: DocumentUiHintEvent) => void;

  private confirmedRevision: number;
  private confirmedHistory: DocumentHistorySummary;
  private readonly confirmedUndoMirror: MirrorEntry[] = [];
  private readonly confirmedRedoMirror: MirrorEntry[] = [];
  private readonly localRedoBuffer: QueuedForwardMutation[] = [];

  private inFlight: InFlightMutation | null = null;
  private readonly pending: QueuedMutation[] = [];

  private catchUpInFlight: Promise<void> | null = null;
  private readonly catchUpBuffer: DocumentChangeEvent[] = [];

  private readonly settledMutationIds = new Set<string>();
  private readonly settledMutationOrder: string[] = [];

  private activeRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(options: OptimisticSessionOptions<TDoc>) {
    this.backend = options.backend;
    this.handle = options.handle;
    this.kind = normalizeLiveDocumentKind(options.kind);
    this.id = options.id;
    this.userId = options.userId;
    this.editingInstance = options.editingInstance;
    this.scope = options.scope;
    this.confirmedRevision = options.initialRevision;
    this.confirmedHistory = { ...options.initialHistory };
    this.maxPendingOps = options.maxPendingOps ?? DOCUMENT_MAX_PENDING_OPS;
    this.maxQueueBytes = options.maxQueueBytes ?? DOCUMENT_MAX_QUEUE_BYTES;
    this.maxUndoMirrorEntries =
      options.maxUndoMirrorEntries ??
      (this.kind === "image_document"
        ? SKETCH_DOCUMENT_UNDO_LIMIT
        : DEFAULT_DOCUMENT_UNDO_LIMIT);
    this.coalesceWindowMs = options.coalesceWindowMs ?? DOCUMENT_COALESCE_WINDOW_MS;
    this.maxConflictRetries = options.maxConflictRetries ?? 8;
    this.maxTransientRetries = options.maxTransientRetries ?? 4;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 100;
    this.now = options.now ?? (() => Date.now());
    this.generateId = options.generateId ?? defaultGenerateHex32;
    this.scheduleTimer = options.scheduleTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.cancelTimer = options.cancelTimer ?? ((timer) => clearTimeout(timer));
    this.onDelta = options.onDelta;
    this.onHistoryChange = options.onHistoryChange;
    this.onConflict = options.onConflict;
    this.onCrossUserUndoRequired = options.onCrossUserUndoRequired;
    this.onUiHint = options.onUiHint;
  }

  // ── Public Inspection ────────────────────────────────────────────────────

  getConfirmedDoc(): TDoc {
    return this.handle.getConfirmedDoc();
  }

  getOptimisticDoc(): TDoc {
    return this.handle.getOptimisticDoc();
  }

  getConfirmedRevision(): number {
    return this.confirmedRevision;
  }

  getStateSnapshot(): OptimisticSessionStateSnapshot {
    return {
      kind: this.kind,
      id: this.id,
      confirmedRevision: this.confirmedRevision,
      hasInFlight: this.inFlight !== null,
      inFlightSettledByFeed: this.inFlight?.settledByFeed ?? false,
      inFlightMutationId: this.inFlight?.entry.mutationId ?? null,
      pendingCount: this.pending.length,
      confirmedUndoMirrorDepth: this.confirmedUndoMirror.length,
      confirmedRedoMirrorDepth: this.confirmedRedoMirror.length,
      localRedoBufferDepth: this.localRedoBuffer.length,
      catchUpActive: this.catchUpInFlight !== null,
      catchUpBufferLength: this.catchUpBuffer.length,
      approximateBytes: this.totalQueueBytes(),
      disposed: this.disposed
    };
  }

  /** Virtual undo/redo summary across `[...confirmedUndoMirror, inFlight?, ...pending]`. */
  getHistorySummary(): DocumentHistorySummary {
    const pendingForwardCount = this.pending.filter(
      (item) => item.kind === "op" || item.kind === "batch"
    ).length;
    const pendingUndoCount = this.pending.filter((item) => item.kind === "undo").length;
    const pendingRedoCount = this.pending.filter((item) => item.kind === "redo").length;
    const inFlightUnundoneForward =
      this.inFlight &&
      !this.inFlight.settledByFeed &&
      (this.inFlight.entry.kind === "op" || this.inFlight.entry.kind === "batch") &&
      !this.inFlight.entry.undoneLocally
        ? 1
        : 0;

    // Effective undo depth combines remaining confirmed depth + un-undone inFlight + pending forwards - pending undos + pending redos.
    const confirmedRemainingUndo = Math.max(
      this.confirmedUndoMirror.length,
      this.confirmedHistory.undoDepth -
        (this.inFlight?.entry.kind === "undo" ? 1 : 0)
    );
    const undoDepth = Math.max(
      0,
      confirmedRemainingUndo +
        inFlightUnundoneForward +
        pendingForwardCount -
        pendingUndoCount +
        pendingRedoCount
    );

    const redoDepth = Math.max(
      0,
      this.localRedoBuffer.length +
        pendingUndoCount +
        Math.max(this.confirmedRedoMirror.length, this.confirmedHistory.redoDepth) -
        pendingRedoCount
    );

    let undoLabel = this.confirmedHistory.undoLabel;
    const lastPending = this.pending[this.pending.length - 1];
    if (lastPending && (lastPending.kind === "op" || lastPending.kind === "batch")) {
      undoLabel = lastPending.label;
    } else if (
      inFlightUnundoneForward === 1 &&
      this.inFlight &&
      (this.inFlight.entry.kind === "op" || this.inFlight.entry.kind === "batch")
    ) {
      undoLabel = this.inFlight.entry.label;
    } else if (this.confirmedUndoMirror.length > 0) {
      undoLabel = this.confirmedUndoMirror[this.confirmedUndoMirror.length - 1].label;
    } else if (undoDepth === 0) {
      undoLabel = "";
    }

    let redoLabel = this.confirmedHistory.redoLabel;
    if (lastPending && lastPending.kind === "undo") {
      redoLabel = lastPending.label;
    } else if (this.localRedoBuffer.length > 0) {
      redoLabel = this.localRedoBuffer[this.localRedoBuffer.length - 1].label;
    } else if (this.confirmedRedoMirror.length > 0) {
      redoLabel = this.confirmedRedoMirror[this.confirmedRedoMirror.length - 1].label;
    } else if (redoDepth === 0) {
      redoLabel = "";
    }

    return {
      canUndo: undoDepth > 0,
      canRedo: redoDepth > 0,
      undoLabel,
      redoLabel,
      undoDepth,
      redoDepth,
      topUndoSeq: this.confirmedHistory.topUndoSeq,
      topRedoSeq: this.confirmedHistory.topRedoSeq,
      topUndoMutationId: this.confirmedHistory.topUndoMutationId,
      topRedoMutationId: this.confirmedHistory.topRedoMutationId
    };
  }

  /** Wait until all currently queued mutations and catch-up requests settle. */
  async flush(): Promise<void> {
    while (
      !this.disposed &&
      (this.catchUpInFlight !== null ||
        this.inFlight !== null ||
        this.pending.length > 0 ||
        this.activeRetryTimer !== null)
    ) {
      if (this.catchUpInFlight) {
        await this.catchUpInFlight;
        continue;
      }
      if (this.inFlight) {
        await Promise.all(this.inFlight.entry.deferreds.map((d) => d.promise));
        continue;
      }
      if (this.pending.length > 0) {
        this.drain();
        // SAFETY: this.drain() synchronously populates this.inFlight from this.pending when idle, defeating TS control-flow narrowing.
        const dispatched = this.inFlight as InFlightMutation | null;
        if (dispatched !== null) {
          await Promise.all(dispatched.entry.deferreds.map((d) => d.promise));
          continue;
        }
      }
      break;
    }
  }

  /** Idempotent disposal (safe across React StrictMode mount/unmount cycles). */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    if (this.activeRetryTimer !== null) {
      this.cancelTimer(this.activeRetryTimer);
      this.activeRetryTimer = null;
    }
    if (this.inFlight) {
      this.resolveEntryDeferreds(this.inFlight.entry, null);
      this.inFlight = null;
    }
    for (const item of this.pending) {
      this.resolveEntryDeferreds(item, null);
    }
    this.pending.length = 0;
    this.catchUpBuffer.length = 0;
    this.localRedoBuffer.length = 0;
    this.handle.dispose();
  }

  // ── 0 ms Optimistic Apply (Rule 1 & Rule 2) ──────────────────────────────

  applyOp(input: OptimisticApplyOpInput): OptimisticApplyResult {
    this.assertNotDisposed();
    return this.enqueueForwardMutation({
      kind: "op",
      op: input.op,
      label: input.label ?? "",
      groupId: input.groupId,
      allowIndependent: input.allowIndependent,
      requiresMutationId: input.requiresMutationId,
      nodeTypeContracts: input.nodeTypeContracts
    });
  }

  applyBatch(input: OptimisticApplyBatchInput): OptimisticApplyResult {
    this.assertNotDisposed();
    if (input.ops.length < 1 || input.ops.length > DOCUMENT_MAX_BATCH_OPS) {
      return {
        ok: false,
        code: "validation",
        message: `applyBatch requires between 1 and ${DOCUMENT_MAX_BATCH_OPS} operations`
      };
    }
    return this.enqueueForwardMutation({
      kind: "batch",
      ops: [...input.ops],
      label: input.label ?? "",
      groupId: input.groupId,
      nodeTypeContracts: input.nodeTypeContracts
    });
  }

  private enqueueForwardMutation(args: {
    readonly kind: "op" | "batch";
    readonly op?: DocumentOperation;
    readonly ops?: DocumentOperation[];
    readonly label: string;
    readonly groupId?: string;
    readonly allowIndependent?: boolean;
    readonly requiresMutationId?: string;
    readonly nodeTypeContracts?: Readonly<Record<string, NodeTypeContract>>;
  }): OptimisticApplyResult {
    const nowMs = this.now();
    const mutationId = this.generateId();
    const idSeed = mutationId;

    // Check if this op can coalesce into `pending` tail BEFORE checking pending count cap.
    const tail = this.pending[this.pending.length - 1];
    const canPotentiallyCoalesce =
      this.inFlight !== null &&
      tail !== undefined &&
      (tail.kind === "op" || tail.kind === "batch") &&
      isString(args.groupId) &&
      args.groupId.length > 0 &&
      tail.groupId === args.groupId &&
      nowMs - tail.timestamp <= this.coalesceWindowMs &&
      !tail.hasMintedIds &&
      args.allowIndependent === undefined &&
      args.requiresMutationId === undefined &&
      tail.allowIndependent === undefined &&
      tail.requiresMutationId === undefined;

    if (!canPotentiallyCoalesce && this.pending.length >= this.maxPendingOps) {
      throw new DocumentQueueLimitError(
        "queue_full",
        `Optimistic pending queue reached limit of ${this.maxPendingOps} mutations`
      );
    }

    const opPayloadBytes = estimateJsonBytes(args.kind === "op" ? args.op : args.ops);
    this.ensureByteBudgetForPending(opPayloadBytes);

    // 0 ms optimistic apply inside DocumentHandle.
    const applied = this.handle.applyOptimisticMutation({
      kind: args.kind,
      op: args.op,
      ops: args.ops,
      idSeed,
      nodeTypeContracts: args.nodeTypeContracts
    });
    if (!applied.ok) {
      return {
        ok: false,
        code: applied.code ?? "validation",
        message: applied.message,
        failedIndex: applied.failedIndex
      };
    }

    // Any new forward edit clears the local redo buffer and confirmed redo mirror immediately.
    this.localRedoBuffer.length = 0;
    this.confirmedRedoMirror.length = 0;

    const minted =
      applied.idMap !== undefined && Object.keys(applied.idMap).length > 0;
    const entryBytes =
      opPayloadBytes +
      estimateJsonBytes(applied.delta) +
      estimateJsonBytes(applied.inverseDelta);

    // Emit incremental delta to UI immediately (0 ms).
    if (applied.delta) {
      this.onDelta?.(applied.delta);
    }

    const deferred = createDeferred<DocumentMutationOutcome | null>();

    // Coalesce ONLY when inFlight !== null AND consecutive pending ops share
    // the same non-empty groupId within 500 ms (never collapsing distinct ungrouped edits
    // and never merging ops that minted IDs under separate idSeeds).
    if (canPotentiallyCoalesce && !minted && tail && (tail.kind === "op" || tail.kind === "batch")) {
      const existingOps = tail.kind === "batch" ? (tail.ops ?? []) : tail.op ? [tail.op] : [];
      const incomingOps = args.kind === "batch" ? (args.ops ?? []) : args.op ? [args.op] : [];
      const combinedOps = [...existingOps, ...incomingOps];
      if (combinedOps.length <= DOCUMENT_MAX_BATCH_OPS) {
        tail.kind = "batch";
        tail.op = undefined;
        tail.ops = combinedOps;
        tail.timestamp = nowMs;
        if (args.label) {
          tail.label = args.label;
        }
        if (args.nodeTypeContracts) {
          tail.nodeTypeContracts = {
            ...(tail.nodeTypeContracts ?? {}),
            ...args.nodeTypeContracts
          };
        }
        if (applied.delta) {
          tail.localForwards.push(applied.delta);
        }
        if (applied.inverseDelta) {
          tail.localInverses.push(applied.inverseDelta);
        }
        tail.bytes += entryBytes;
        tail.deferreds.push(deferred);
        this.emitHistoryChange();
        return {
          ok: true,
          mutationId: tail.mutationId,
          idSeed: tail.idSeed,
          coalesced: true,
          delta: applied.delta,
          idMap: applied.idMap,
          settled: deferred.promise
        };
      }
    }

    if (this.pending.length >= this.maxPendingOps) {
      // Edge case where combined batch exceeded 64 ops while at 256 pending entries.
      throw new DocumentQueueLimitError(
        "queue_full",
        `Optimistic pending queue reached limit of ${this.maxPendingOps} mutations`
      );
    }

    const queued: QueuedForwardMutation = {
      kind: args.kind,
      mutationId,
      idSeed,
      op: args.op,
      ops: args.ops,
      label: args.label,
      groupId: args.groupId,
      allowIndependent: args.allowIndependent,
      requiresMutationId: args.requiresMutationId,
      nodeTypeContracts: args.nodeTypeContracts,
      timestamp: nowMs,
      localForwards: applied.delta ? [applied.delta] : [],
      localInverses: applied.inverseDelta ? [applied.inverseDelta] : [],
      idMap: applied.idMap,
      hasMintedIds: minted,
      undoneLocally: false,
      bytes: entryBytes,
      deferreds: [deferred]
    };

    const wasEmptyPipeline = this.inFlight === null && this.pending.length === 0;
    this.pending.push(queued);
    if (wasEmptyPipeline) {
      // Current optimistic root equals apply(confirmedDoc, queued) — mark O(1) promotion boundary.
      this.handle.markPostInFlightRoot();
    }

    this.emitHistoryChange();
    this.drain();

    return {
      ok: true,
      mutationId,
      idSeed,
      coalesced: false,
      delta: applied.delta,
      idMap: applied.idMap,
      settled: deferred.promise
    };
  }

  // ── Optimistic Undo / Redo over Single Virtual Cursor (Rule 5) ───────────

  undo(options: { readonly allowCrossUserUndo?: boolean } = {}): OptimisticUndoRedoResult {
    this.assertNotDisposed();
    const nowMs = this.now();
    const tail = this.pending[this.pending.length - 1];

    // 1. Cancel unsent pending redo (symmetric 0-RPC cancellation).
    if (tail && tail.kind === "redo") {
      this.pending.pop();
      if (!tail.blind) {
        this.applyLocalDeltasAndEmit(tail.localRestoreDeltas);
      }
      if (tail.mirrorEntry) {
        this.confirmedRedoMirror.push(tail.mirrorEntry);
      }
      this.resolveEntryDeferreds(tail, null);
      this.emitHistoryChange();
      return { mode: "cancelled_pending_redo", rpcsQueued: 0 };
    }

    // 2. Cancel unsent pending forward edit (with split groupId burst handling).
    if (tail && (tail.kind === "op" || tail.kind === "batch")) {
      const flight = this.inFlight;
      const isSplitGroupBurst =
        this.pending.length === 1 &&
        flight !== null &&
        !flight.settledByFeed &&
        (flight.entry.kind === "op" || flight.entry.kind === "batch") &&
        !flight.entry.undoneLocally &&
        isString(tail.groupId) &&
        tail.groupId.length > 0 &&
        tail.groupId === flight.entry.groupId &&
        tail.timestamp - flight.entry.timestamp <= this.coalesceWindowMs;

      if (isSplitGroupBurst && flight && (flight.entry.kind === "op" || flight.entry.kind === "batch")) {
        // Pop the pending tail AND revert inFlight in 0 ms, enqueuing one server undo for inFlight.
        this.pending.pop();
        this.resolveEntryDeferreds(tail, null);
        const tailInverses = [...tail.localInverses].reverse();
        const flightInverses = [...flight.entry.localInverses].reverse();
        this.applyLocalDeltasAndEmit([...tailInverses, ...flightInverses]);
        flight.entry.undoneLocally = true;

        const mutationId = this.generateId();
        const deferred = createDeferred<DocumentMutationOutcome | null>();
        const undoEntry: QueuedUndoRedoMutation = {
          kind: "undo",
          mutationId,
          label: flight.entry.label || tail.label,
          timestamp: nowMs,
          targetMutationId: flight.entry.mutationId,
          allowCrossUserUndo: options.allowCrossUserUndo,
          blind: false,
          boundToInFlight: true,
          localDeltas: flightInverses,
          localRestoreDeltas: [...flight.entry.localForwards, ...tail.localForwards],
          cancelledSplitTail: tail,
          bytes: estimateJsonBytes(flightInverses),
          deferreds: [deferred]
        };
        this.pending.push(undoEntry);
        this.emitHistoryChange();
        return {
          mode: "split_group_undo",
          rpcsQueued: 1,
          mutationId,
          settled: deferred.promise
        };
      }

      // Unrelated unsent pending edit: pop locally, apply inverse in 0 ms, push onto localRedoBuffer, 0 RPCs!
      this.pending.pop();
      this.resolveEntryDeferreds(tail, null);
      this.applyLocalDeltasAndEmit([...tail.localInverses].reverse());
      this.localRedoBuffer.push(tail);
      this.trimMirrorsToBudget();
      this.emitHistoryChange();
      return { mode: "cancelled_pending", rpcsQueued: 0 };
    }

    // 3. Undo against un-undone, not-yet-feed-settled inFlight forward edit.
    //    (If `settledByFeed` is already true, the entry is already in `confirmedUndoMirror`
    //     and falls through cleanly to Case 4 without double-undoing.)
    if (
      this.inFlight !== null &&
      !this.inFlight.settledByFeed &&
      (this.inFlight.entry.kind === "op" || this.inFlight.entry.kind === "batch") &&
      !this.inFlight.entry.undoneLocally
    ) {
      const flightEntry = this.inFlight.entry;
      flightEntry.undoneLocally = true;
      const inverses = [...flightEntry.localInverses].reverse();
      this.applyLocalDeltasAndEmit(inverses);

      const mutationId = this.generateId();
      const deferred = createDeferred<DocumentMutationOutcome | null>();
      const undoEntry: QueuedUndoRedoMutation = {
        kind: "undo",
        mutationId,
        label: flightEntry.label,
        timestamp: nowMs,
        targetMutationId: flightEntry.mutationId,
        allowCrossUserUndo: options.allowCrossUserUndo,
        blind: false,
        boundToInFlight: !this.inFlight.settledByFeed,
        localDeltas: inverses,
        localRestoreDeltas: [...flightEntry.localForwards],
        bytes: estimateJsonBytes(inverses),
        deferreds: [deferred]
      };
      this.pending.push(undoEntry);
      this.emitHistoryChange();
      this.drain();
      return {
        mode: "optimistic_undo_in_flight",
        rpcsQueued: 1,
        mutationId,
        settled: deferred.promise
      };
    }

    // 4. Undo against confirmedUndoMirror (0 ms local preview + server RPC).
    if (this.confirmedUndoMirror.length > 0) {
      const mirror = this.confirmedUndoMirror.pop()!;
      const inverses = [...mirror.inverseDeltas].reverse();
      const canPreview = inverses.length > 0;
      if (canPreview) {
        this.applyLocalDeltasAndEmit(inverses);
      }

      const mutationId = this.generateId();
      const deferred = createDeferred<DocumentMutationOutcome | null>();
      const undoEntry: QueuedUndoRedoMutation = {
        kind: "undo",
        mutationId,
        label: mirror.label,
        timestamp: nowMs,
        targetSeq: mirror.seq,
        targetMutationId: mirror.mutationId,
        allowCrossUserUndo: options.allowCrossUserUndo,
        blind: !canPreview,
        boundToInFlight: false,
        localDeltas: inverses,
        localRestoreDeltas: [...mirror.forwardDeltas],
        mirrorEntry: mirror,
        bytes: mirror.bytes,
        deferreds: [deferred]
      };
      const wasEmpty = this.inFlight === null && this.pending.length === 0;
      this.pending.push(undoEntry);
      if (wasEmpty && canPreview) {
        this.handle.markPostInFlightRoot();
      }
      this.emitHistoryChange();
      this.drain();
      return {
        mode: "optimistic_undo_mirror",
        rpcsQueued: 1,
        mutationId,
        settled: deferred.promise
      };
    }

    // 5. Pre-open / post-snapshot history (confirmedUndoMirror empty, server undoDepth > 0).
    const pendingBlindUndos = this.pending.filter(
      (item) => item.kind === "undo" && item.blind
    ).length;
    const inFlightBlindUndo =
      this.inFlight?.entry.kind === "undo" && this.inFlight.entry.blind ? 1 : 0;
    if (this.confirmedHistory.undoDepth - pendingBlindUndos - inFlightBlindUndo > 0) {
      const mutationId = this.generateId();
      const deferred = createDeferred<DocumentMutationOutcome | null>();
      const isTopTarget = pendingBlindUndos === 0 && inFlightBlindUndo === 0;
      const undoEntry: QueuedUndoRedoMutation = {
        kind: "undo",
        mutationId,
        label: this.confirmedHistory.undoLabel,
        timestamp: nowMs,
        targetSeq: isTopTarget ? this.confirmedHistory.topUndoSeq : undefined,
        targetMutationId: isTopTarget ? this.confirmedHistory.topUndoMutationId : undefined,
        allowCrossUserUndo: options.allowCrossUserUndo,
        blind: true,
        boundToInFlight: false,
        localDeltas: [],
        localRestoreDeltas: [],
        bytes: 128,
        deferreds: [deferred]
      };
      this.pending.push(undoEntry);
      this.emitHistoryChange();
      this.drain();
      return {
        mode: "server_undo",
        rpcsQueued: 1,
        mutationId,
        settled: deferred.promise
      };
    }

    return { mode: "noop", rpcsQueued: 0 };
  }

  redo(): OptimisticUndoRedoResult {
    this.assertNotDisposed();
    const nowMs = this.now();
    const tail = this.pending[this.pending.length - 1];

    // 1. Cancel unsent pending undo locally in 0 ms with 0 RPCs!
    if (tail && tail.kind === "undo") {
      this.pending.pop();
      this.resolveEntryDeferreds(tail, null);
      if (!tail.blind) {
        this.applyLocalDeltasAndEmit(tail.localRestoreDeltas);
      }
      if (
        tail.boundToInFlight &&
        this.inFlight &&
        (this.inFlight.entry.kind === "op" || this.inFlight.entry.kind === "batch") &&
        this.inFlight.entry.mutationId === tail.targetMutationId
      ) {
        this.inFlight.entry.undoneLocally = false;
      }
      if (tail.mirrorEntry) {
        this.confirmedUndoMirror.push(tail.mirrorEntry);
      }
      if (tail.cancelledSplitTail) {
        // Re-enqueue the popped split burst tail so both halves of the burst are restored.
        const restoredTail: QueuedForwardMutation = {
          ...tail.cancelledSplitTail,
          mutationId: this.generateId(),
          deferreds: [createDeferred<DocumentMutationOutcome | null>()]
        };
        this.pending.push(restoredTail);
      }
      this.emitHistoryChange();
      return { mode: "cancelled_pending_undo", rpcsQueued: 0 };
    }

    // 2. Restore from localRedoBuffer (previously popped unsent edit).
    if (this.localRedoBuffer.length > 0) {
      const restored = this.localRedoBuffer.pop()!;
      const applied = this.handle.applyOptimisticMutation({
        kind: restored.kind,
        op: restored.op,
        ops: restored.ops,
        idSeed: restored.idSeed,
        nodeTypeContracts: restored.nodeTypeContracts
      });
      if (!applied.ok) {
        this.emitHistoryChange();
        return { mode: "noop", rpcsQueued: 0 };
      }
      if (applied.delta) {
        this.onDelta?.(applied.delta);
      }
      const mutationId = this.generateId();
      const deferred = createDeferred<DocumentMutationOutcome | null>();
      const nextEntry: QueuedForwardMutation = {
        ...restored,
        mutationId,
        timestamp: nowMs,
        localForwards: applied.delta ? [applied.delta] : restored.localForwards,
        localInverses: applied.inverseDelta ? [applied.inverseDelta] : restored.localInverses,
        undoneLocally: false,
        deferreds: [deferred]
      };
      const wasEmpty = this.inFlight === null && this.pending.length === 0;
      this.pending.push(nextEntry);
      if (wasEmpty) {
        this.handle.markPostInFlightRoot();
      }
      this.emitHistoryChange();
      this.drain();
      return {
        mode: "restored_local_redo",
        rpcsQueued: 1,
        mutationId,
        settled: deferred.promise
      };
    }

    // 3. Redo against confirmedRedoMirror (0 ms local preview + server RPC).
    if (this.confirmedRedoMirror.length > 0) {
      const mirror = this.confirmedRedoMirror.pop()!;
      const forwards = [...mirror.forwardDeltas];
      const canPreview = forwards.length > 0;
      if (canPreview) {
        this.applyLocalDeltasAndEmit(forwards);
      }
      const mutationId = this.generateId();
      const deferred = createDeferred<DocumentMutationOutcome | null>();
      const redoEntry: QueuedUndoRedoMutation = {
        kind: "redo",
        mutationId,
        label: mirror.label,
        timestamp: nowMs,
        targetSeq: mirror.seq,
        targetMutationId: mirror.mutationId,
        blind: !canPreview,
        boundToInFlight: false,
        localDeltas: forwards,
        localRestoreDeltas: [...mirror.inverseDeltas].reverse(),
        mirrorEntry: mirror,
        bytes: mirror.bytes,
        deferreds: [deferred]
      };
      const wasEmpty = this.inFlight === null && this.pending.length === 0;
      this.pending.push(redoEntry);
      if (wasEmpty && canPreview) {
        this.handle.markPostInFlightRoot();
      }
      this.emitHistoryChange();
      this.drain();
      return {
        mode: "optimistic_redo_mirror",
        rpcsQueued: 1,
        mutationId,
        settled: deferred.promise
      };
    }

    // 4. Pre-open / post-snapshot redo (confirmedRedoMirror empty, server redoDepth > 0).
    const pendingBlindRedos = this.pending.filter(
      (item) => item.kind === "redo" && item.blind
    ).length;
    const inFlightBlindRedo =
      this.inFlight?.entry.kind === "redo" && this.inFlight.entry.blind ? 1 : 0;
    if (this.confirmedHistory.redoDepth - pendingBlindRedos - inFlightBlindRedo > 0) {
      const mutationId = this.generateId();
      const deferred = createDeferred<DocumentMutationOutcome | null>();
      const isTopTarget = pendingBlindRedos === 0 && inFlightBlindRedo === 0;
      const redoEntry: QueuedUndoRedoMutation = {
        kind: "redo",
        mutationId,
        label: this.confirmedHistory.redoLabel,
        timestamp: nowMs,
        targetSeq: isTopTarget ? this.confirmedHistory.topRedoSeq : undefined,
        targetMutationId: isTopTarget ? this.confirmedHistory.topRedoMutationId : undefined,
        blind: true,
        boundToInFlight: false,
        localDeltas: [],
        localRestoreDeltas: [],
        bytes: 128,
        deferreds: [deferred]
      };
      this.pending.push(redoEntry);
      this.emitHistoryChange();
      this.drain();
      return {
        mode: "server_redo",
        rpcsQueued: 1,
        mutationId,
        settled: deferred.promise
      };
    }

    return { mode: "noop", rpcsQueued: 0 };
  }

  // ── Incoming Change Events & Catch-Up Buffering (Rule 3 & Rule 4) ────────

  handleChangeEvent(event: DocumentChangeEvent): void {
    if (this.disposed) {
      return;
    }
    if (event.kind !== this.kind || event.id !== this.id) {
      return;
    }

    // Ephemeral advisory uiHint bypasses revision tracking.
    if (event.uiHint) {
      this.onUiHint?.({
        kind: event.kind,
        id: event.id,
        hintType: event.uiHint.hintType,
        payload: event.uiHint.payload,
        writerInstance: event.writerInstance
      });
      if (event.revision <= this.confirmedRevision && !event.delta) {
        return;
      }
    }

    // Buffer live WS events while async getDeltasSince / getSnapshot catch-up is active.
    if (this.catchUpInFlight !== null) {
      this.catchUpBuffer.push(event);
      return;
    }

    // Idempotently ignore already-settled self-echoes or stale revisions.
    if (
      event.revision <= this.confirmedRevision ||
      (event.mutationId !== undefined && this.settledMutationIds.has(event.mutationId))
    ) {
      return;
    }

    // Early WebSocket self-echo for the active inFlight RPC.
    if (
      this.inFlight !== null &&
      !this.inFlight.settledByFeed &&
      event.mutationId !== undefined &&
      event.mutationId === this.inFlight.entry.mutationId &&
      event.baseRevision === this.confirmedRevision
    ) {
      this.settleInFlightFromFeed(this.inFlight, event);
      return;
    }

    // Contiguous remote delta with inline payload.
    if (
      event.baseRevision === this.confirmedRevision &&
      !event.deltaOmitted &&
      event.delta !== undefined
    ) {
      this.applyContiguousRemoteEvent(event);
      this.replayOptimisticStateAndEmit();
      this.emitHistoryChange();
      return;
    }

    // Revision gap or deltaOmitted on remote event -> single-flight catch-up.
    void this.runCatchUp();
  }

  private settleInFlightFromFeed(
    flight: InFlightMutation,
    event: DocumentChangeEvent
  ): void {
    if (event.deltaOmitted || event.delta === undefined) {
      this.handle.promotePostInFlightToConfirmed(this.specForEntry(flight.entry));
    } else {
      this.handle.applyConfirmedDelta(event.delta);
    }

    this.confirmedRevision = event.revision;
    if (event.history) {
      this.confirmedHistory = { ...event.history };
    }
    this.recordSettledMutationId(flight.entry.mutationId);
    this.updateMirrorsOnConfirmedEntry(flight, event.history);
    flight.settledByFeed = true;

    // If this was a blind undo/redo (no local preview), rebuild optimistic state so UI sees the delta.
    if (
      (flight.entry.kind === "undo" || flight.entry.kind === "redo") &&
      flight.entry.blind
    ) {
      this.replayOptimisticStateAndEmit();
    }
    this.emitHistoryChange();
  }

  private applyContiguousRemoteEvent(event: DocumentChangeEvent): void {
    if (!event.delta) {
      return;
    }
    const { inverseDelta } = this.handle.applyConfirmedDelta(event.delta);
    this.confirmedRevision = event.revision;
    if (event.history) {
      this.confirmedHistory = { ...event.history };
    }
    if (event.mutationId) {
      this.recordSettledMutationId(event.mutationId);
    }
    this.updateMirrorsOnRemoteTransition({
      transitionType: event.transitionType ?? "apply",
      mutationId: event.mutationId,
      writerInstance: event.writerInstance,
      delta: event.delta,
      inverseDelta,
      history: event.history
    });
  }

  private updateMirrorsOnRemoteTransition(args: {
    readonly transitionType: "apply" | "undo" | "redo" | "legacy_save";
    readonly mutationId?: string;
    readonly writerInstance?: string;
    readonly delta: DocumentDelta;
    readonly inverseDelta?: DocumentDelta;
    readonly history?: DocumentHistorySummary;
  }): void {
    if (args.transitionType === "undo") {
      const popped = this.confirmedUndoMirror.pop();
      if (popped) {
        if (args.history?.topRedoSeq !== undefined) {
          popped.seq = args.history.topRedoSeq;
        }
        this.confirmedRedoMirror.push(popped);
      }
      return;
    }
    if (args.transitionType === "redo") {
      const popped = this.confirmedRedoMirror.pop();
      if (popped) {
        if (args.history?.topUndoSeq !== undefined) {
          popped.seq = args.history.topUndoSeq;
        }
        this.confirmedUndoMirror.push(popped);
      }
      return;
    }

    // Remote apply or legacy_save: push computed inverseDelta onto confirmedUndoMirror so
    // live collaborator/MCP agent edits support 0 ms local Cmd+Z preview.
    this.confirmedRedoMirror.length = 0;
    const forwardDeltas = [args.delta];
    const inverseDeltas = args.inverseDelta ? [args.inverseDelta] : [];
    const bytes =
      estimateJsonBytes(forwardDeltas) + estimateJsonBytes(inverseDeltas);

    const seq = args.history?.topUndoSeq;
    const prevTop = this.confirmedUndoMirror[this.confirmedUndoMirror.length - 1];
    if (seq !== undefined && prevTop && prevTop.seq === seq) {
      // Server coalesced this remote edit into the same undo seq.
      prevTop.mutationId = args.mutationId ?? prevTop.mutationId;
      prevTop.forwardDeltas.push(args.delta);
      if (args.inverseDelta) {
        prevTop.inverseDeltas.push(args.inverseDelta);
      }
      prevTop.bytes += bytes;
    } else {
      this.confirmedUndoMirror.push({
        seq,
        mutationId: args.mutationId,
        timestamp: this.now(),
        label: args.history?.undoLabel ?? "",
        actorInstance: args.writerInstance,
        forwardDeltas,
        inverseDeltas,
        bytes
      });
    }
    this.trimMirrorsToBudget();
  }

  private runCatchUp(): Promise<void> {
    if (this.catchUpInFlight !== null) {
      return this.catchUpInFlight;
    }
    const work = this.executeCatchUp().finally(() => {
      if (this.catchUpInFlight === work) {
        this.catchUpInFlight = null;
      }
    });
    this.catchUpInFlight = work;
    return work;
  }

  private async executeCatchUp(): Promise<void> {
    let needsAnotherPass = true;
    while (needsAnotherPass && !this.disposed) {
      needsAnotherPass = false;
      const since = await this.backend.getDeltasSince({
        userId: this.userId,
        kind: this.kind,
        id: this.id,
        fromRevision: this.confirmedRevision,
        scope: this.scope
      });
      if (this.disposed) {
        return;
      }

      if (since.fullReloadRequired) {
        const snap = await this.backend.getSnapshot<TDoc>({
          userId: this.userId,
          kind: this.kind,
          id: this.id,
          scope: this.scope
        });
        if (this.disposed) {
          return;
        }
        this.handle.resetConfirmed(snap.document);
        this.confirmedRevision = snap.revision;
        this.confirmedHistory = { ...snap.history };
        this.confirmedUndoMirror.length = 0;
        this.confirmedRedoMirror.length = 0;
      } else {
        for (const entry of since.deltas) {
          if (entry.revision <= this.confirmedRevision) {
            continue;
          }
          if (entry.deltaOmitted || !entry.delta || entry.baseRevision !== this.confirmedRevision) {
            const snap = await this.backend.getSnapshot<TDoc>({
              userId: this.userId,
              kind: this.kind,
              id: this.id,
              scope: this.scope
            });
            if (this.disposed) {
              return;
            }
            this.handle.resetConfirmed(snap.document);
            this.confirmedRevision = snap.revision;
            this.confirmedHistory = { ...snap.history };
            this.confirmedUndoMirror.length = 0;
            this.confirmedRedoMirror.length = 0;
            break;
          }
          const { inverseDelta } = this.handle.applyConfirmedDelta(entry.delta);
          this.confirmedRevision = entry.revision;
          if (entry.mutationId) {
            this.recordSettledMutationId(entry.mutationId);
            if (
              this.inFlight &&
              !this.inFlight.settledByFeed &&
              this.inFlight.entry.mutationId === entry.mutationId
            ) {
              this.inFlight.settledByFeed = true;
            }
          }
          this.updateMirrorsOnRemoteTransition({
            transitionType: entry.transitionType,
            mutationId: entry.mutationId,
            writerInstance: entry.actorInstance,
            delta: entry.delta,
            inverseDelta,
            history: since.history
          });
        }
        this.confirmedRevision = Math.max(this.confirmedRevision, since.currentRevision);
        this.confirmedHistory = { ...since.history };
      }

      // Drain catchUpBuffer strictly for events with revision > catchUpRevision.
      const catchUpRevision = this.confirmedRevision;
      const buffered = this.catchUpBuffer.splice(0, this.catchUpBuffer.length);
      const newer = buffered
        .filter((ev) => ev.revision > catchUpRevision)
        .sort((a, b) => a.revision - b.revision);

      for (const ev of newer) {
        if (ev.revision <= this.confirmedRevision) {
          continue;
        }
        if (
          this.inFlight &&
          !this.inFlight.settledByFeed &&
          ev.mutationId !== undefined &&
          ev.mutationId === this.inFlight.entry.mutationId &&
          ev.baseRevision === this.confirmedRevision
        ) {
          this.settleInFlightFromFeed(this.inFlight, ev);
          continue;
        }
        if (
          ev.baseRevision === this.confirmedRevision &&
          !ev.deltaOmitted &&
          ev.delta !== undefined
        ) {
          this.applyContiguousRemoteEvent(ev);
        } else {
          // Another gap or omitted delta arrived during catch-up; loop once more.
          needsAnotherPass = true;
          break;
        }
      }
    }

    if (!this.disposed) {
      this.replayOptimisticStateAndEmit();
      this.emitHistoryChange();
    }
  }

  // ── Single In-Flight Drain & RPC Settlement (Rule 3 & Rule 4) ────────────

  private drain(): void {
    if (this.disposed || this.inFlight !== null || this.pending.length === 0) {
      return;
    }
    const next = this.pending.shift()!;

    // If this is an undo bound to an already-confirmed forward mutation, bind its server seq.
    let movedMirrorEntry: MirrorEntry | undefined;
    if (next.kind === "undo") {
      if (next.mirrorEntry) {
        movedMirrorEntry = next.mirrorEntry;
        this.confirmedRedoMirror.push(next.mirrorEntry);
      } else if (
        next.targetMutationId !== undefined &&
        this.confirmedUndoMirror.length > 0 &&
        this.confirmedUndoMirror[this.confirmedUndoMirror.length - 1].mutationId ===
          next.targetMutationId
      ) {
        const matched = this.confirmedUndoMirror.pop()!;
        next.targetSeq = matched.seq;
        movedMirrorEntry = matched;
        this.confirmedRedoMirror.push(matched);
      }
    } else if (next.kind === "redo" && next.mirrorEntry) {
      movedMirrorEntry = next.mirrorEntry;
      this.confirmedUndoMirror.push(next.mirrorEntry);
    }

    const flight: InFlightMutation = {
      entry: next,
      baseConfirmedRevision: this.confirmedRevision,
      settledByFeed: false,
      conflictRetries: 0,
      transientRetries: 0,
      movedMirrorEntry,
      droppedDuringReplay: false
    };
    this.inFlight = flight;
    void this.dispatchInFlight(flight);
  }

  private async dispatchInFlight(flight: InFlightMutation): Promise<void> {
    if (this.disposed || this.inFlight !== flight) {
      return;
    }
    const expectedRevision = this.confirmedRevision;
    flight.baseConfirmedRevision = expectedRevision;

    try {
      const outcome = await this.sendRpc(flight.entry, expectedRevision);
      if (this.disposed || this.inFlight !== flight) {
        return;
      }
      await this.handleHttpConfirmation(flight, outcome);
    } catch (error) {
      if (this.disposed || this.inFlight !== flight) {
        return;
      }
      await this.handleRpcError(flight, error);
    }
  }

  private sendRpc(
    entry: QueuedMutation,
    expectedRevision: number
  ): Promise<DocumentMutationOutcome> {
    if (!isUndoRedoMutation(entry)) {
      if (entry.kind === "op") {
        return this.backend.applyOp({
          userId: this.userId,
          kind: this.kind,
          id: this.id,
          op: entry.op!,
          expectedRevision,
          mutationId: entry.mutationId,
          idSeed: entry.idSeed,
          label: entry.label || undefined,
          groupId: entry.groupId,
          allowIndependent: entry.allowIndependent,
          requiresMutationId: entry.requiresMutationId,
          editingInstance: this.editingInstance,
          nodeTypeContracts: entry.nodeTypeContracts,
          scope: this.scope
        });
      }
      return this.backend.applyBatch({
        userId: this.userId,
        kind: this.kind,
        id: this.id,
        ops: entry.ops!,
        expectedRevision,
        mutationId: entry.mutationId,
        idSeed: entry.idSeed,
        label: entry.label || undefined,
        groupId: entry.groupId,
        editingInstance: this.editingInstance,
        nodeTypeContracts: entry.nodeTypeContracts,
        scope: this.scope
      });
    }
    if (entry.kind === "undo") {
      return this.backend.undo({
        userId: this.userId,
        kind: this.kind,
        id: this.id,
        expectedRevision,
        mutationId: entry.mutationId,
        targetSeq: entry.targetSeq,
        targetMutationId: entry.targetMutationId,
        allowCrossUserUndo: entry.allowCrossUserUndo,
        editingInstance: this.editingInstance,
        scope: this.scope
      });
    }
    return this.backend.redo({
      userId: this.userId,
      kind: this.kind,
      id: this.id,
      expectedRevision,
      mutationId: entry.mutationId,
      targetSeq: entry.targetSeq,
      targetMutationId: entry.targetMutationId,
      editingInstance: this.editingInstance,
      scope: this.scope
    });
  }

  private async handleHttpConfirmation(
    flight: InFlightMutation,
    outcome: DocumentMutationOutcome
  ): Promise<void> {
    if (flight.settledByFeed) {
      // Early WS self-echo already advanced confirmedDoc; never double-apply!
      if (outcome.revision >= this.confirmedRevision) {
        this.confirmedHistory = { ...outcome.history };
      }
      this.inFlight = null;
      this.resolveEntryDeferreds(flight.entry, outcome);
      this.emitHistoryChange();
      this.drain();
      return;
    }

    this.recordSettledMutationId(flight.entry.mutationId);

    // Case A: Server allowIndependent rebase (`outcome.rebasedFrom` set).
    if (outcome.rebasedFrom !== undefined) {
      if (outcome.deltaOmitted || outcome.baseRevision !== this.confirmedRevision) {
        this.inFlight = null;
        await this.runCatchUp();
        if (this.disposed) {
          return;
        }
        this.resolveEntryDeferreds(flight.entry, outcome);
        this.emitHistoryChange();
        this.drain();
        return;
      }
      if (outcome.delta) {
        this.handle.applyConfirmedDelta(outcome.delta);
      }
      this.confirmedRevision = outcome.revision;
      this.confirmedHistory = { ...outcome.history };
      this.updateMirrorsOnConfirmedEntry(flight, outcome.history);
      this.inFlight = null;
      this.replayOptimisticStateAndEmit();
      this.resolveEntryDeferreds(flight.entry, outcome);
      this.emitHistoryChange();
      this.drain();
      return;
    }

    // Case B: Contiguous confirmation (`outcome.baseRevision === confirmedRevision`).
    if (outcome.baseRevision === this.confirmedRevision) {
      if (outcome.deltaOmitted || outcome.delta === undefined) {
        // Zero extra round-trip: promote local post-inFlight root directly to confirmedDoc.
        this.handle.promotePostInFlightToConfirmed(this.specForEntry(flight.entry));
      } else {
        this.handle.applyConfirmedDelta(outcome.delta);
      }
      this.confirmedRevision = outcome.revision;
      this.confirmedHistory = { ...outcome.history };
      this.updateMirrorsOnConfirmedEntry(flight, outcome.history);
      const wasBlindUndoRedo =
        (flight.entry.kind === "undo" || flight.entry.kind === "redo") &&
        flight.entry.blind;
      this.inFlight = null;
      if (wasBlindUndoRedo) {
        this.replayOptimisticStateAndEmit();
      }
      this.resolveEntryDeferreds(flight.entry, outcome);
      this.emitHistoryChange();
      this.drain();
      return;
    }

    // Case C: Non-contiguous revision (remote writes landed before HTTP returned).
    this.inFlight = null;
    await this.runCatchUp();
    if (this.disposed) {
      return;
    }
    this.resolveEntryDeferreds(flight.entry, outcome);
    this.emitHistoryChange();
    this.drain();
  }

  private async handleRpcError(
    flight: InFlightMutation,
    cause: unknown
  ): Promise<void> {
    // 1. Cross-user undo confirmation required (409).
    if (
      isDocumentConflictError(cause) &&
      cause.conflictCode === "cross_user_undo_confirmation_required" &&
      flight.entry.kind === "undo"
    ) {
      this.rollbackMovedMirror(flight);
      this.inFlight = null;
      this.replayOptimisticStateAndEmit();
      this.emitHistoryChange();
      this.resolveEntryDeferreds(flight.entry, null);

      const details = cause.details;
      const actorUserId = isString(details?.["actorUserId"])
        ? details["actorUserId"]
        : undefined;
      const topUndoSeq = isNumber(details?.["topUndoSeq"])
        ? details["topUndoSeq"]
        : flight.entry.targetSeq;
      const topUndoMutationId = isString(details?.["topUndoMutationId"])
        ? details["topUndoMutationId"]
        : flight.entry.targetMutationId;

      const prompt: CrossUserUndoPrompt = {
        actorUserId,
        topUndoSeq,
        topUndoMutationId,
        message: cause.message,
        confirm: () => this.undo({ allowCrossUserUndo: true })
      };
      this.onCrossUserUndoRequired?.(prompt);
      this.drain();
      return;
    }

    // 2. Stale undo/redo target (`undo_target_changed` or `revision_conflict` on undo/redo):
    //    Reconcile via catch-up and cancel the stale optimistic undo rather than silently
    //    reverting a newer remote/agent edit.
    if (
      isDocumentConflictError(cause) &&
      (flight.entry.kind === "undo" || flight.entry.kind === "redo") &&
      (cause.conflictCode === "undo_target_changed" ||
        cause.conflictCode === "revision_conflict")
    ) {
      this.rollbackMovedMirror(flight);
      const staleEntry = flight.entry;
      this.inFlight = null;
      await this.runCatchUp();
      if (this.disposed) {
        return;
      }
      this.onConflict?.({
        mutationId: staleEntry.mutationId,
        label: staleEntry.label,
        reason: cause.conflictCode,
        message: cause.message
      });
      this.resolveEntryDeferreds(staleEntry, null);
      this.emitHistoryChange();
      this.drain();
      return;
    }

    // 3. `409 CONFLICT` (`revision_conflict`) on forward `op` / `batch`:
    //    Run single-flight catch-up, deterministically replay `[inFlight, ...pending]`
    //    preserving immutable `idSeed`. Re-submit with rotated transport `mutationId`
    //    if valid, else drop `inFlight` and any bound `undo`.
    if (
      isDocumentConflictError(cause) &&
      cause.conflictCode === "revision_conflict" &&
      (flight.entry.kind === "op" || flight.entry.kind === "batch")
    ) {
      await this.runCatchUp();
      if (this.disposed || this.inFlight !== flight) {
        return;
      }

      if (flight.settledByFeed) {
        this.inFlight = null;
        this.resolveEntryDeferreds(flight.entry, null);
        this.drain();
        return;
      }

      if (flight.droppedDuringReplay || flight.conflictRetries >= this.maxConflictRetries) {
        const dropped = flight.entry;
        this.dropBoundPendingUndos(dropped.mutationId);
        this.inFlight = null;
        this.replayOptimisticStateAndEmit();
        this.onConflict?.({
          mutationId: dropped.mutationId,
          idSeed: dropped.idSeed,
          label: dropped.label,
          reason: "revision_conflict",
          message: cause.message
        });
        this.resolveEntryDeferreds(dropped, null);
        this.emitHistoryChange();
        this.drain();
        return;
      }

      // Replay succeeded cleanly against updated confirmedDoc!
      // Rotate transport `mutationId`, keep immutable `idSeed` unchanged, and rebind any queued undo.
      const previousMutationId = flight.entry.mutationId;
      const rotatedMutationId = this.generateId();
      flight.entry.mutationId = rotatedMutationId;
      flight.conflictRetries += 1;
      for (const item of this.pending) {
        if (
          item.kind === "undo" &&
          item.boundToInFlight &&
          item.targetMutationId === previousMutationId
        ) {
          item.targetMutationId = rotatedMutationId;
        }
      }
      await this.dispatchInFlight(flight);
      return;
    }

    // 4. Hard validation / non-retryable conflict (`400`, `missing_node_type_contract`,
    //    `mutation_id_reused`, `dependency_failed`, `403`, `404`):
    //    Drop `inFlight` AND any queued `undo` bound to `inFlight.mutationId`, emit rollback delta.
    if (
      cause instanceof DocumentValidationError ||
      (isDocumentBackendError(cause) &&
        cause.code !== "unavailable")
    ) {
      this.rollbackMovedMirror(flight);
      const failed = flight.entry;
      this.dropBoundPendingUndos(failed.mutationId);
      this.inFlight = null;
      this.replayOptimisticStateAndEmit();
      this.onConflict?.({
        mutationId: failed.mutationId,
        idSeed:
          failed.kind === "op" || failed.kind === "batch"
            ? failed.idSeed
            : undefined,
        label: failed.label,
        reason: cause.conflictCode ?? "validation",
        message: cause.message,
        failedIndex: cause.failedIndex
      });
      this.resolveEntryDeferreds(failed, null);
      this.emitHistoryChange();
      this.drain();
      return;
    }

    // 5. Transient network drop / timeout (`DocumentUnavailableError` or raw transport error):
    //    Retry the exact same `mutationId` and `idSeed` with bounded backoff so server
    //    idempotency (`document_mutations.outcome_json`) returns `replayed: true` if already committed.
    if (
      (cause instanceof DocumentUnavailableError || !isDocumentBackendError(cause)) &&
      flight.transientRetries < this.maxTransientRetries
    ) {
      flight.transientRetries += 1;
      const delayMs = this.retryBaseDelayMs * Math.pow(2, flight.transientRetries - 1);
      await new Promise<void>((resolve) => {
        this.activeRetryTimer = this.scheduleTimer(() => {
          this.activeRetryTimer = null;
          resolve();
        }, delayMs);
      });
      if (this.disposed || this.inFlight !== flight) {
        return;
      }
      await this.dispatchInFlight(flight);
      return;
    }

    // Retries exhausted: roll back cleanly and continue draining.
    this.rollbackMovedMirror(flight);
    const exhausted = flight.entry;
    this.dropBoundPendingUndos(exhausted.mutationId);
    this.inFlight = null;
    this.replayOptimisticStateAndEmit();
    this.onConflict?.({
      mutationId: exhausted.mutationId,
      idSeed:
        exhausted.kind === "op" || exhausted.kind === "batch"
          ? exhausted.idSeed
          : undefined,
      label: exhausted.label,
      reason: "transient_failed",
      message: cause instanceof Error ? cause.message : String(cause)
    });
    this.resolveEntryDeferreds(exhausted, null);
    this.emitHistoryChange();
    this.drain();
  }

  // ── Deterministic Replay & Helpers ───────────────────────────────────────

  private replayOptimisticStateAndEmit(): void {
    this.handle.beginReplayFromConfirmed();
    const droppedMutationIds = new Set<string>();

    // 1. Replay active `inFlight` unless already folded into `confirmedDoc` via feed.
    if (this.inFlight !== null && !this.inFlight.settledByFeed) {
      const ok = this.replaySingleEntry(this.inFlight.entry);
      if (ok) {
        this.inFlight.droppedDuringReplay = false;
        this.handle.markPostInFlightRoot();
      } else {
        this.inFlight.droppedDuringReplay = true;
        droppedMutationIds.add(this.inFlight.entry.mutationId);
      }
    }

    // 2. Replay `pending` in FIFO order, dropping only genuinely conflicting ops
    //    and any queued `undo` bound to a dropped mutation.
    const surviving: QueuedMutation[] = [];
    const activeFlightForward =
      this.inFlight !== null &&
      !this.inFlight.settledByFeed &&
      !this.inFlight.droppedDuringReplay &&
      (this.inFlight.entry.kind === "op" || this.inFlight.entry.kind === "batch")
        ? this.inFlight.entry
        : null;

    for (const item of this.pending) {
      if (
        item.kind === "undo" &&
        item.targetMutationId !== undefined &&
        droppedMutationIds.has(item.targetMutationId)
      ) {
        this.resolveEntryDeferreds(item, null);
        this.onConflict?.({
          mutationId: item.mutationId,
          label: item.label,
          reason: "dropped_bound_undo",
          message: `Dropped queued undo bound to failed mutation ${item.targetMutationId}`
        });
        continue;
      }

      // Keep a queued undo bound to a replayed inFlight forward op synced with its replayed inverse.
      if (
        item.kind === "undo" &&
        item.boundToInFlight &&
        activeFlightForward !== null &&
        item.targetMutationId === activeFlightForward.mutationId
      ) {
        item.localDeltas = [...activeFlightForward.localInverses].reverse();
        item.localRestoreDeltas = [...activeFlightForward.localForwards];
      }

      const ok = this.replaySingleEntry(item);
      if (ok) {
        surviving.push(item);
      } else {
        droppedMutationIds.add(item.mutationId);
        this.resolveEntryDeferreds(item, null);
        this.onConflict?.({
          mutationId: item.mutationId,
          idSeed:
            item.kind === "op" || item.kind === "batch" ? item.idSeed : undefined,
          label: item.label,
          reason: "revision_conflict",
          message: `Queued edit "${item.label || item.mutationId}" conflicted with remote changes and was dropped`
        });
      }
    }

    this.pending.length = 0;
    this.pending.push(...surviving);

    const correctiveDelta = this.handle.finishReplay();
    if (correctiveDelta) {
      this.onDelta?.(correctiveDelta);
    }
  }

  private replaySingleEntry(entry: QueuedMutation): boolean {
    if (!isUndoRedoMutation(entry)) {
      const res = this.handle.applyOptimisticMutation({
        kind: entry.kind,
        op: entry.op,
        ops: entry.ops,
        idSeed: entry.idSeed,
        nodeTypeContracts: entry.nodeTypeContracts
      });
      if (!res.ok) {
        return false;
      }
      entry.localForwards = res.delta ? [res.delta] : [];
      entry.localInverses = res.inverseDelta ? [res.inverseDelta] : [];
      entry.idMap = res.idMap;
      return true;
    }

    // Blind undo/redo has no local preview delta until confirmed.
    if (entry.blind) {
      return true;
    }
    for (const delta of entry.localDeltas) {
      const res = this.handle.applyOptimisticDelta(delta);
      if (!res.ok) {
        return false;
      }
    }
    return true;
  }

  private dropBoundPendingUndos(targetMutationId: string): void {
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const item = this.pending[i];
      if (item.kind === "undo" && item.targetMutationId === targetMutationId) {
        this.pending.splice(i, 1);
        this.resolveEntryDeferreds(item, null);
        this.onConflict?.({
          mutationId: item.mutationId,
          label: item.label,
          reason: "dropped_bound_undo",
          message: `Dropped queued undo bound to failed mutation ${targetMutationId}`
        });
      }
    }
  }

  private updateMirrorsOnConfirmedEntry(
    flight: InFlightMutation,
    history: DocumentHistorySummary | undefined
  ): void {
    const entry = flight.entry;
    if (entry.kind === "op" || entry.kind === "batch") {
      this.confirmedRedoMirror.length = 0;
      const seq = history?.topUndoSeq;
      const prevTop = this.confirmedUndoMirror[this.confirmedUndoMirror.length - 1];
      if (seq !== undefined && prevTop && prevTop.seq === seq) {
        // Server coalesced this edit into the previous undo seq.
        prevTop.mutationId = entry.mutationId;
        prevTop.forwardDeltas.push(...entry.localForwards);
        prevTop.inverseDeltas.push(...entry.localInverses);
        prevTop.timestamp = entry.timestamp;
        if (entry.label) {
          prevTop.label = entry.label;
        }
        prevTop.bytes += entry.bytes;
      } else {
        this.confirmedUndoMirror.push({
          seq,
          mutationId: entry.mutationId,
          groupId: entry.groupId,
          timestamp: entry.timestamp,
          label: entry.label,
          actorInstance: this.editingInstance,
          forwardDeltas: [...entry.localForwards],
          inverseDeltas: [...entry.localInverses],
          bytes: entry.bytes
        });
      }
      this.trimMirrorsToBudget();
      return;
    }

    if (entry.kind === "undo" && flight.movedMirrorEntry && history?.topRedoSeq !== undefined) {
      flight.movedMirrorEntry.seq = history.topRedoSeq;
    } else if (entry.kind === "redo" && flight.movedMirrorEntry && history?.topUndoSeq !== undefined) {
      flight.movedMirrorEntry.seq = history.topUndoSeq;
    }
  }

  private rollbackMovedMirror(flight: InFlightMutation): void {
    const moved = flight.movedMirrorEntry;
    if (!moved) {
      return;
    }
    if (flight.entry.kind === "undo") {
      const idx = this.confirmedRedoMirror.lastIndexOf(moved);
      if (idx !== -1) {
        this.confirmedRedoMirror.splice(idx, 1);
      }
      this.confirmedUndoMirror.push(moved);
    } else if (flight.entry.kind === "redo") {
      const idx = this.confirmedUndoMirror.lastIndexOf(moved);
      if (idx !== -1) {
        this.confirmedUndoMirror.splice(idx, 1);
      }
      this.confirmedRedoMirror.push(moved);
    }
    flight.movedMirrorEntry = undefined;
  }

  private applyLocalDeltasAndEmit(deltas: readonly DocumentDelta[]): void {
    for (const delta of deltas) {
      const applied = this.handle.applyOptimisticDelta(delta);
      if (applied.ok) {
        this.onDelta?.(applied.delta ?? delta);
      }
    }
  }

  private specForEntry(entry: QueuedMutation): OptimisticInFlightSpec {
    if (!isUndoRedoMutation(entry)) {
      return {
        kind: entry.kind,
        op: entry.op,
        ops: entry.ops,
        idSeed: entry.idSeed,
        nodeTypeContracts: entry.nodeTypeContracts,
        deltas: entry.localForwards
      };
    }
    return {
      kind: entry.kind,
      deltas: entry.localDeltas
    };
  }

  private recordSettledMutationId(mutationId: string): void {
    if (this.settledMutationIds.has(mutationId)) {
      return;
    }
    this.settledMutationIds.add(mutationId);
    this.settledMutationOrder.push(mutationId);
    while (this.settledMutationOrder.length > MAX_SETTLED_MUTATION_IDS) {
      const oldest = this.settledMutationOrder.shift();
      if (oldest) {
        this.settledMutationIds.delete(oldest);
      }
    }
  }

  private pendingAndInFlightBytes(): number {
    let total = this.inFlight?.entry.bytes ?? 0;
    for (const item of this.pending) {
      total += item.bytes;
    }
    return total;
  }

  private totalQueueBytes(): number {
    let total = this.pendingAndInFlightBytes();
    for (const entry of this.confirmedUndoMirror) {
      total += entry.bytes;
    }
    for (const entry of this.confirmedRedoMirror) {
      total += entry.bytes;
    }
    for (const entry of this.localRedoBuffer) {
      total += entry.bytes;
    }
    return total;
  }

  private ensureByteBudgetForPending(incomingBytes: number): void {
    // First evict oldest confirmed mirror entries to free room within the 16 MiB shared budget.
    while (
      this.totalQueueBytes() + incomingBytes > this.maxQueueBytes &&
      (this.confirmedUndoMirror.length > 0 ||
        this.confirmedRedoMirror.length > 0 ||
        this.localRedoBuffer.length > 0)
    ) {
      if (this.confirmedUndoMirror.length > 0) {
        this.confirmedUndoMirror.shift();
      } else if (this.confirmedRedoMirror.length > 0) {
        this.confirmedRedoMirror.shift();
      } else {
        this.localRedoBuffer.shift();
      }
    }
    if (this.pendingAndInFlightBytes() + incomingBytes > this.maxQueueBytes) {
      throw new DocumentQueueLimitError(
        "queue_bytes_exceeded",
        `Optimistic pending payload exceeded ${this.maxQueueBytes} byte budget`
      );
    }
  }

  private trimMirrorsToBudget(): void {
    while (this.confirmedUndoMirror.length > this.maxUndoMirrorEntries) {
      this.confirmedUndoMirror.shift();
    }
    while (this.confirmedRedoMirror.length > this.maxUndoMirrorEntries) {
      this.confirmedRedoMirror.shift();
    }
    while (
      this.totalQueueBytes() > this.maxQueueBytes &&
      (this.confirmedUndoMirror.length > 1 ||
        this.confirmedRedoMirror.length > 0 ||
        this.localRedoBuffer.length > 0)
    ) {
      if (this.confirmedUndoMirror.length > 1) {
        this.confirmedUndoMirror.shift();
      } else if (this.confirmedRedoMirror.length > 0) {
        this.confirmedRedoMirror.shift();
      } else {
        this.localRedoBuffer.shift();
      }
    }
  }

  private resolveEntryDeferreds(
    entry: QueuedMutation,
    outcome: DocumentMutationOutcome | null
  ): void {
    const deferreds = entry.deferreds.splice(0, entry.deferreds.length);
    for (const deferred of deferreds) {
      deferred.resolve(outcome);
    }
  }

  private emitHistoryChange(): void {
    this.onHistoryChange?.(this.getHistorySummary());
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new Error("OptimisticDocumentSession has been disposed");
    }
  }
}
