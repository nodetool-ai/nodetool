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
  /** Preserved tail of a cancelled split-group burst attached until redo commits. */
  splitTail?: QueuedForwardMutation;
}

type VirtualRedoItem =
  | { readonly kind: "mirror"; readonly entry: MirrorEntry }
  | { readonly kind: "local"; readonly entry: QueuedForwardMutation }
  | {
      readonly kind: "blind";
      readonly label: string;
      readonly targetSeq?: number;
      readonly targetMutationId?: string;
    };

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
  /** Set when this op is the re-enqueued tail of a redone split-group burst. */
  pairedRedoMutationId?: string;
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
  /** True when created from a cross-user prompt bound to an explicit target. */
  explicitTarget?: boolean;
  /** Deltas applied locally in 0 ms when enqueued (inverses for undo, forwards for redo). */
  localDeltas: DocumentDelta[];
  /** Deltas to restore local state if this unsent entry is cancelled before dispatch. */
  localRestoreDeltas: DocumentDelta[];
  /** Mirror entry popped when enqueued (restored on cancel/failure, moved across stacks on dispatch). */
  mirrorEntry?: MirrorEntry;
  /** Blind redo item popped when enqueued (restored on cancel/failure). */
  blindRedoItem?: Extract<VirtualRedoItem, { readonly kind: "blind" }>;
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
  /** Tracks a split-group tail carried across dispatch for rollback symmetry. */
  movedSplitTail?: QueuedForwardMutation;
  /** Set if replay during remote delta / 409 determined this in-flight mutation is no longer valid. */
  droppedDuringReplay: boolean;
}

type CatchUpResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: Error };

interface DeltaEntryWithOptionalHistory {
  readonly history?: DocumentHistorySummary;
}

const MAX_SETTLED_MUTATION_IDS = 256;
const MAX_MUTATION_ID_ALIASES = 512;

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
  private readonly redoStack: VirtualRedoItem[] = [];

  private inFlight: InFlightMutation | null = null;
  private readonly pending: QueuedMutation[] = [];

  private catchUpInFlight: Promise<CatchUpResult> | null = null;
  private snapshotRecoveryRequested = false;
  private replayStartedBeforeReset = false;
  private confirmedAdvancedAfterReset = false;
  private readonly catchUpBuffer: DocumentChangeEvent[] = [];

  private readonly settledMutationIds = new Set<string>();
  private readonly settledMutationOrder: string[] = [];
  private readonly mutationIdAliases = new Map<string, string>();

  private activeRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private activeCatchUpRetryTimer: ReturnType<typeof setTimeout> | null = null;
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

  /**
   * Resolve a previously returned mutation ID through conflict-retry rotations
   * to the latest transport mutation ID.
   */
  resolveMutationId(mutationId: string): string {
    return this.resolveMutationIdAlias(mutationId);
  }

  /**
   * Reconcile local undo/redo mirrors when server history is pruned externally
   * (for example after asset deletion) without advancing the document revision.
   */
  reconcileHistory(history: DocumentHistorySummary): void {
    if (this.disposed) {
      return;
    }
    this.confirmedHistory = { ...history };
    this.reconcileMirrorsWithHistory(this.confirmedHistory);
    this.emitHistoryChange();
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
      confirmedRedoMirrorDepth: this.countRedoStack("mirror"),
      localRedoBufferDepth: this.countRedoStack("local"),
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
    const inFlightActiveUndo =
      this.inFlight && !this.inFlight.settledByFeed && this.inFlight.entry.kind === "undo"
        ? 1
        : 0;
    const inFlightActiveRedo =
      this.inFlight && !this.inFlight.settledByFeed && this.inFlight.entry.kind === "redo"
        ? 1
        : 0;

    // Authoritative confirmed depth (never inflated by stale/pruned local mirrors).
    const confirmedRemainingUndo = Math.max(
      0,
      this.confirmedHistory.undoDepth - inFlightActiveUndo
    );
    const undoDepth = Math.max(
      0,
      confirmedRemainingUndo +
        inFlightUnundoneForward +
        pendingForwardCount -
        pendingUndoCount +
        pendingRedoCount
    );

    const localRedoCount = this.countRedoStack("local");
    const serverRedoMirrorCount =
      this.countRedoStack("mirror") + this.countRedoStack("blind");
    const confirmedRemainingRedo = Math.max(
      0,
      this.confirmedHistory.redoDepth - inFlightActiveRedo
    );
    const redoDepth = Math.max(
      0,
      localRedoCount +
        pendingUndoCount +
        Math.max(
          Math.min(serverRedoMirrorCount, confirmedRemainingRedo),
          confirmedRemainingRedo
        ) -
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
    } else if (this.redoStack.length > 0) {
      const topRedo = this.redoStack[this.redoStack.length - 1];
      if (topRedo.kind === "mirror") {
        redoLabel = topRedo.entry.splitTail?.label || topRedo.entry.label;
      } else if (topRedo.kind === "local") {
        redoLabel = topRedo.entry.label;
      } else {
        redoLabel = topRedo.label;
      }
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
        this.pending.length > 0)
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
    if (this.activeCatchUpRetryTimer !== null) {
      this.cancelTimer(this.activeCatchUpRetryTimer);
      this.activeCatchUpRetryTimer = null;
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
    this.redoStack.length = 0;
    this.mutationIdAliases.clear();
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
    const resolvedRequiresMutationId =
      args.requiresMutationId !== undefined
        ? this.resolveMutationIdAlias(args.requiresMutationId)
        : undefined;

    // Check if this op can potentially coalesce into `pending` tail BEFORE checking pending count cap.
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
      resolvedRequiresMutationId === undefined &&
      tail.allowIndependent === undefined &&
      tail.requiresMutationId === undefined;

    if (!canPotentiallyCoalesce && this.pending.length >= this.maxPendingOps) {
      throw new DocumentQueueLimitError(
        "queue_full",
        `Optimistic pending queue reached limit of ${this.maxPendingOps} mutations`
      );
    }

    const opPayloadBytes = estimateJsonBytes(args.kind === "op" ? args.op : args.ops);
    if (this.pendingAndInFlightBytes() + opPayloadBytes > this.maxQueueBytes) {
      throw new DocumentQueueLimitError(
        "queue_bytes_exceeded",
        `Optimistic pending payload exceeded ${this.maxQueueBytes} byte budget`
      );
    }

    // Provisional 0 ms apply inside DocumentHandle (reversible until limits pass).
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

    const minted =
      applied.idMap !== undefined && Object.keys(applied.idMap).length > 0;
    const entryBytes =
      opPayloadBytes +
      estimateJsonBytes(applied.delta) +
      estimateJsonBytes(applied.inverseDelta);

    // Determine ACTUAL coalescing eligibility and total byte cost before clearing redo or emitting UI deltas.
    let combinedOps: DocumentOperation[] | undefined;
    if (
      canPotentiallyCoalesce &&
      !minted &&
      tail &&
      (tail.kind === "op" || tail.kind === "batch")
    ) {
      const existingOps = tail.kind === "batch" ? (tail.ops ?? []) : tail.op ? [tail.op] : [];
      const incomingOps = args.kind === "batch" ? (args.ops ?? []) : args.op ? [args.op] : [];
      const candidate = [...existingOps, ...incomingOps];
      if (candidate.length <= DOCUMENT_MAX_BATCH_OPS) {
        combinedOps = candidate;
      }
    }
    const willCoalesce = combinedOps !== undefined;

    if (!willCoalesce && this.pending.length >= this.maxPendingOps) {
      this.rollbackProvisionalMutation(applied);
      throw new DocumentQueueLimitError(
        "queue_full",
        `Optimistic pending queue reached limit of ${this.maxPendingOps} mutations`
      );
    }

    if (this.pendingAndInFlightBytes() + entryBytes > this.maxQueueBytes) {
      this.rollbackProvisionalMutation(applied);
      throw new DocumentQueueLimitError(
        "queue_bytes_exceeded",
        `Optimistic pending payload exceeded ${this.maxQueueBytes} byte budget`
      );
    }

    // All eligibility & budget checks passed — commit eviction, redo clear, UI emission, and queue entry.
    this.ensureByteBudgetForPending(entryBytes);
    this.redoStack.length = 0;

    if (applied.delta) {
      this.onDelta?.(applied.delta);
    }

    const deferred = createDeferred<DocumentMutationOutcome | null>();

    // Coalesce ONLY when inFlight !== null AND consecutive pending ops share
    // the same non-empty groupId within 500 ms (never collapsing distinct ungrouped edits
    // and never merging ops that minted IDs under separate idSeeds).
    if (willCoalesce && combinedOps && tail && (tail.kind === "op" || tail.kind === "batch")) {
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

    const queued: QueuedForwardMutation = {
      kind: args.kind,
      mutationId,
      idSeed,
      op: args.op,
      ops: args.ops,
      label: args.label,
      groupId: args.groupId,
      allowIndependent: args.allowIndependent,
      requiresMutationId: resolvedRequiresMutationId,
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

  private rollbackProvisionalMutation(
    applied: Extract<ReturnType<OptimisticDocumentHandle<TDoc>["applyOptimisticMutation"]>, { readonly ok: true }>
  ): void {
    if (!applied.changed) {
      return;
    }
    if (applied.inverseDelta) {
      const reverted = this.handle.applyOptimisticDelta(applied.inverseDelta);
      if (reverted.ok) {
        return;
      }
    }
    // Fallback: rebuild optimistic root from confirmedDoc + existing queue without emitting UI delta.
    this.handle.beginReplayFromConfirmed();
    if (this.inFlight !== null && !this.inFlight.settledByFeed) {
      if (this.replaySingleEntry(this.inFlight.entry)) {
        this.handle.markPostInFlightRoot();
      }
    }
    for (const item of this.pending) {
      this.replaySingleEntry(item);
    }
    this.handle.finishReplay();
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
        this.redoStack.push({ kind: "mirror", entry: tail.mirrorEntry });
      } else if (tail.blindRedoItem) {
        this.redoStack.push(tail.blindRedoItem);
      }
      this.resolveEntryDeferreds(tail, null);
      this.emitHistoryChange();
      return { mode: "cancelled_pending_redo", rpcsQueued: 0 };
    }

    // 2. Cancel unsent pending forward edit (with split groupId burst and paired redo-tail handling).
    if (tail && (tail.kind === "op" || tail.kind === "batch")) {
      // If tail is the re-enqueued split-group tail immediately following its unsent redo RPC,
      // cancel both together with 0 RPCs and restore the compound redo entry.
      if (tail.pairedRedoMutationId !== undefined && this.pending.length >= 2) {
        const prev = this.pending[this.pending.length - 2];
        if (prev && prev.kind === "redo" && prev.mutationId === tail.pairedRedoMutationId) {
          this.pending.pop();
          this.pending.pop();
          const tailInverses = [...tail.localInverses].reverse();
          this.applyLocalDeltasAndEmit(tailInverses);
          if (!prev.blind) {
            this.applyLocalDeltasAndEmit(prev.localRestoreDeltas);
          }
          if (prev.mirrorEntry) {
            prev.mirrorEntry.splitTail = tail;
            this.redoStack.push({ kind: "mirror", entry: prev.mirrorEntry });
          }
          this.resolveEntryDeferreds(tail, null);
          this.resolveEntryDeferreds(prev, null);
          this.emitHistoryChange();
          return { mode: "cancelled_pending_redo", rpcsQueued: 0 };
        }
      }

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
          targetMutationId: this.resolveMutationIdAlias(flight.entry.mutationId),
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

      // Unrelated unsent pending edit: pop locally, apply inverse in 0 ms, push onto unified redoStack, 0 RPCs!
      this.pending.pop();
      this.resolveEntryDeferreds(tail, null);
      this.applyLocalDeltasAndEmit([...tail.localInverses].reverse());
      this.redoStack.push({ kind: "local", entry: tail });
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
        targetMutationId: this.resolveMutationIdAlias(flightEntry.mutationId),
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

  private confirmCrossUserUndo(
    capturedSeq: number | undefined,
    capturedMutationId: string | undefined
  ): OptimisticUndoRedoResult {
    this.assertNotDisposed();
    const nowMs = this.now();

    const hasPendingForward = this.pending.some(
      (item) => item.kind === "op" || item.kind === "batch"
    );
    const hasInFlightForward =
      this.inFlight !== null &&
      !this.inFlight.settledByFeed &&
      (this.inFlight.entry.kind === "op" || this.inFlight.entry.kind === "batch") &&
      !this.inFlight.entry.undoneLocally;

    const topSeqChanged =
      capturedSeq !== undefined &&
      this.confirmedHistory.topUndoSeq !== undefined &&
      this.confirmedHistory.topUndoSeq !== capturedSeq;
    const topMutationChanged =
      capturedMutationId !== undefined &&
      this.confirmedHistory.topUndoMutationId !== undefined &&
      this.confirmedHistory.topUndoMutationId !== capturedMutationId;
    const mirrorTop =
      this.confirmedUndoMirror.length > 0
        ? this.confirmedUndoMirror[this.confirmedUndoMirror.length - 1]
        : undefined;
    const mirrorTopMismatch =
      mirrorTop !== undefined &&
      ((capturedSeq !== undefined &&
        mirrorTop.seq !== undefined &&
        mirrorTop.seq !== capturedSeq) ||
        (capturedMutationId !== undefined &&
          mirrorTop.mutationId !== undefined &&
          mirrorTop.mutationId !== capturedMutationId));

    if (
      hasPendingForward ||
      hasInFlightForward ||
      this.confirmedHistory.undoDepth <= 0 ||
      topSeqChanged ||
      topMutationChanged ||
      mirrorTopMismatch
    ) {
      this.onConflict?.({
        mutationId: capturedMutationId ?? this.generateId(),
        label: this.confirmedHistory.undoLabel,
        reason: "undo_target_changed",
        message: "The undo target changed before confirmation"
      });
      this.emitHistoryChange();
      return { mode: "noop", rpcsQueued: 0 };
    }

    const mutationId = this.generateId();
    const deferred = createDeferred<DocumentMutationOutcome | null>();

    if (
      mirrorTop &&
      (capturedSeq === undefined || mirrorTop.seq === capturedSeq) &&
      (capturedMutationId === undefined || mirrorTop.mutationId === capturedMutationId)
    ) {
      const mirror = this.confirmedUndoMirror.pop()!;
      const inverses = [...mirror.inverseDeltas].reverse();
      const canPreview = inverses.length > 0;
      if (canPreview) {
        this.applyLocalDeltasAndEmit(inverses);
      }
      const undoEntry: QueuedUndoRedoMutation = {
        kind: "undo",
        mutationId,
        label: mirror.label,
        timestamp: nowMs,
        targetSeq: capturedSeq ?? mirror.seq,
        targetMutationId: capturedMutationId ?? mirror.mutationId,
        allowCrossUserUndo: true,
        blind: !canPreview,
        boundToInFlight: false,
        explicitTarget: true,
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

    const undoEntry: QueuedUndoRedoMutation = {
      kind: "undo",
      mutationId,
      label: this.confirmedHistory.undoLabel,
      timestamp: nowMs,
      targetSeq: capturedSeq,
      targetMutationId: capturedMutationId,
      allowCrossUserUndo: true,
      blind: true,
      boundToInFlight: false,
      explicitTarget: true,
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
          requiresMutationId:
            tail.cancelledSplitTail.requiresMutationId !== undefined
              ? this.resolveMutationIdAlias(tail.cancelledSplitTail.requiresMutationId)
              : undefined,
          deferreds: [createDeferred<DocumentMutationOutcome | null>()]
        };
        this.pending.push(restoredTail);
      }
      this.emitHistoryChange();
      return { mode: "cancelled_pending_undo", rpcsQueued: 0 };
    }

    // 2. Pop the top item from the single ordered virtual redo stack spanning
    //    confirmed server redo entries, blind server redos, and cancelled local edits.
    if (this.redoStack.length > 0) {
      const top = this.redoStack[this.redoStack.length - 1];

      if (top.kind === "local") {
        this.redoStack.pop();
        const restored = top.entry;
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
          requiresMutationId:
            restored.requiresMutationId !== undefined
              ? this.resolveMutationIdAlias(restored.requiresMutationId)
              : undefined,
          pairedRedoMutationId: undefined,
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

      if (top.kind === "mirror") {
        this.redoStack.pop();
        const mirror = top.entry;
        const splitTail = mirror.splitTail;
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
          label: splitTail?.label || mirror.label,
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
        if (splitTail) {
          // Replay the cancelled split-group tail immediately after the server redo so both halves restore.
          this.applyLocalDeltasAndEmit(splitTail.localForwards);
          const restoredTail: QueuedForwardMutation = {
            ...splitTail,
            mutationId: this.generateId(),
            requiresMutationId:
              splitTail.requiresMutationId !== undefined
                ? this.resolveMutationIdAlias(splitTail.requiresMutationId)
                : undefined,
            pairedRedoMutationId: mutationId,
            timestamp: nowMs,
            undoneLocally: false,
            deferreds: [createDeferred<DocumentMutationOutcome | null>()]
          };
          this.pending.push(restoredTail);
        }
        this.emitHistoryChange();
        this.drain();
        return {
          mode: "optimistic_redo_mirror",
          rpcsQueued: splitTail ? 2 : 1,
          mutationId,
          settled: deferred.promise
        };
      }

      // top.kind === "blind" — committed server redo sits ahead of any older local redo entries.
      this.redoStack.pop();
      const mutationId = this.generateId();
      const deferred = createDeferred<DocumentMutationOutcome | null>();
      const redoEntry: QueuedUndoRedoMutation = {
        kind: "redo",
        mutationId,
        label: top.label || this.confirmedHistory.redoLabel,
        timestamp: nowMs,
        targetSeq: top.targetSeq,
        targetMutationId: top.targetMutationId,
        blind: true,
        boundToInFlight: false,
        localDeltas: [],
        localRestoreDeltas: [],
        blindRedoItem: top,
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

    // 3. Pre-open / post-snapshot redo (redoStack empty, server redoDepth > 0).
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

    // External history-prune notification (same revision, no delta, authoritative history).
    if (
      event.revision === this.confirmedRevision &&
      !event.delta &&
      !event.deltaOmitted &&
      event.history !== undefined &&
      (event.mutationId === undefined ||
        (!this.settledMutationIds.has(event.mutationId) &&
          !this.settledMutationIds.has(this.resolveMutationIdAlias(event.mutationId))))
    ) {
      this.reconcileHistory(event.history);
      return;
    }

    // Idempotently ignore already-settled self-echoes or stale revisions.
    if (
      event.revision <= this.confirmedRevision ||
      (event.mutationId !== undefined &&
        (this.settledMutationIds.has(event.mutationId) ||
          this.settledMutationIds.has(this.resolveMutationIdAlias(event.mutationId))))
    ) {
      return;
    }

    // Early WebSocket self-echo for the active inFlight RPC.
    if (
      this.inFlight !== null &&
      !this.inFlight.settledByFeed &&
      event.mutationId !== undefined &&
      this.resolveMutationIdAlias(event.mutationId) === this.inFlight.entry.mutationId &&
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
    const omitted = event.deltaOmitted || event.delta === undefined;
    if (omitted && !this.canPromoteInFlight(flight.entry)) {
      // Blind undo/redo has no valid local promotion root — trigger snapshot recovery
      // instead of advancing revision on an empty promotion.
      this.recordSettledMutationId(flight.entry.mutationId);
      flight.settledByFeed = true;
      void this.runCatchUp({ forceSnapshot: true });
      return;
    }

    if (omitted) {
      this.handle.promotePostInFlightToConfirmed(this.specForEntry(flight.entry));
    } else if (event.delta) {
      this.handle.applyConfirmedDelta(event.delta);
    }

    this.confirmedRevision = event.revision;
    if (event.history) {
      this.confirmedHistory = { ...event.history };
    }
    this.recordSettledMutationId(flight.entry.mutationId);
    this.updateMirrorsOnConfirmedEntry(flight, event.history);
    if (event.history) {
      this.reconcileMirrorsWithHistory(this.confirmedHistory);
    }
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
    if (this.replayStartedBeforeReset) {
      this.confirmedAdvancedAfterReset = true;
    }
    this.confirmedRevision = event.revision;
    if (event.history) {
      this.confirmedHistory = { ...event.history };
    }
    if (event.mutationId) {
      this.recordSettledMutationId(event.mutationId);
    }
    this.updateMirrorsOnRemoteTransition({
      transitionType: event.transitionType,
      mutationId: event.mutationId,
      writerInstance: event.writerInstance,
      delta: event.delta,
      inverseDelta,
      history: event.history
    });
    if (event.history) {
      this.reconcileMirrorsWithHistory(this.confirmedHistory);
    }
  }

  private updateMirrorsOnRemoteTransition(args: {
    readonly transitionType: "apply" | "undo" | "redo" | "legacy_save" | "checkpoint" | undefined;
    readonly mutationId?: string;
    readonly writerInstance?: string;
    readonly delta: DocumentDelta;
    readonly inverseDelta?: DocumentDelta;
    readonly history?: DocumentHistorySummary;
  }): void {
    // Legacy events that omit transitionType cannot safely be classified as apply
    // (which would clear redo on a remote undo). Invalidate server mirrors instead.
    if (args.transitionType === undefined) {
      this.clearServerMirrors();
      return;
    }
    if (args.transitionType === "checkpoint") {
      return;
    }
    if (args.transitionType === "undo") {
      const popped = this.confirmedUndoMirror.pop();
      if (popped) {
        if (args.history?.topRedoSeq !== undefined) {
          popped.seq = args.history.topRedoSeq;
        }
        this.redoStack.push({ kind: "mirror", entry: popped });
      } else if (this.countRedoStack("local") > 0) {
        this.redoStack.push({
          kind: "blind",
          label: args.history?.redoLabel ?? "",
          targetSeq: args.history?.topRedoSeq,
          targetMutationId: args.history?.topRedoMutationId
        });
      }
      return;
    }
    if (args.transitionType === "redo") {
      const poppedIdx = this.findLastServerRedoIndex();
      if (poppedIdx !== -1) {
        const [popped] = this.redoStack.splice(poppedIdx, 1);
        if (popped.kind === "mirror") {
          if (args.history?.topUndoSeq !== undefined) {
            popped.entry.seq = args.history.topUndoSeq;
          }
          popped.entry.splitTail = undefined;
          this.confirmedUndoMirror.push(popped.entry);
        }
      }
      return;
    }

    // Remote apply or legacy_save: clear server redo entries and push computed inverseDelta
    // onto confirmedUndoMirror so live collaborator/MCP agent edits support 0 ms local Cmd+Z preview.
    this.clearServerRedoEntries();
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

  private runCatchUp(options: { readonly forceSnapshot?: boolean } = {}): Promise<CatchUpResult> {
    if (options.forceSnapshot) {
      this.snapshotRecoveryRequested = true;
    }
    if (this.catchUpInFlight !== null) {
      return this.catchUpInFlight;
    }
    const work = this.executeCatchUpWithRetries().finally(() => {
      if (this.catchUpInFlight === work) {
        this.catchUpInFlight = null;
      }
    });
    this.catchUpInFlight = work;
    return work;
  }

  private async executeCatchUpWithRetries(): Promise<CatchUpResult> {
    let attempt = 0;
    while (!this.disposed) {
      try {
        await this.executeCatchUp();
        return { ok: true };
      } catch (error) {
        const normalizedError =
          error instanceof Error ? error : new Error(String(error));
        if (this.disposed) {
          return { ok: false, error: normalizedError };
        }
        const nonRetryable =
          isDocumentBackendError(error) && error.code !== "unavailable";
        if (nonRetryable || attempt >= this.maxTransientRetries) {
          this.snapshotRecoveryRequested = false;
          if (this.replayStartedBeforeReset) {
            this.replayStartedBeforeReset = false;
            this.confirmedAdvancedAfterReset = false;
            this.handle.finishReplay();
          }
          return { ok: false, error: normalizedError };
        }
        attempt += 1;
        const delayMs = this.retryBaseDelayMs * Math.pow(2, attempt - 1);
        await new Promise<void>((resolve) => {
          this.activeCatchUpRetryTimer = this.scheduleTimer(() => {
            this.activeCatchUpRetryTimer = null;
            resolve();
          }, delayMs);
        });
      }
    }
    return { ok: false, error: new Error("OptimisticDocumentSession disposed") };
  }

  private async executeCatchUp(): Promise<void> {
    let needsAnotherPass = true;
    while (needsAnotherPass && !this.disposed) {
      needsAnotherPass = false;
      const forceSnapshot = this.snapshotRecoveryRequested;
      this.snapshotRecoveryRequested = false;

      if (forceSnapshot) {
        const snap = await this.backend.getSnapshot<TDoc>({
          userId: this.userId,
          kind: this.kind,
          id: this.id,
          scope: this.scope
        });
        if (this.disposed) {
          return;
        }
        this.resetConfirmedPreservingReplay(snap.document);
        this.confirmedRevision = snap.revision;
        this.confirmedHistory = { ...snap.history };
        this.clearServerMirrors();
      } else {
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
          this.resetConfirmedPreservingReplay(snap.document);
          this.confirmedRevision = snap.revision;
          this.confirmedHistory = { ...snap.history };
          this.clearServerMirrors();
        } else {
          const pendingEntries = since.deltas.filter(
            (entry) => entry.revision > this.confirmedRevision
          );
          const allHavePerEntryHistory = pendingEntries.every((entry) => {
            // SAFETY: Delta entries may carry an optional per-transition history summary from supporting servers.
            return (entry as DeltaEntryWithOptionalHistory).history !== undefined;
          });
          const singleFinalEntry =
            pendingEntries.length === 1 &&
            pendingEntries[0].revision === since.currentRevision;
          const canUpdateMirrorsAccurately =
            pendingEntries.length === 0 || allHavePerEntryHistory || singleFinalEntry;

          let fellBackToSnapshot = false;
          for (const entry of pendingEntries) {
            if (entry.revision <= this.confirmedRevision) {
              continue;
            }
            if (
              entry.deltaOmitted ||
              !entry.delta ||
              entry.baseRevision !== this.confirmedRevision
            ) {
              const snap = await this.backend.getSnapshot<TDoc>({
                userId: this.userId,
                kind: this.kind,
                id: this.id,
                scope: this.scope
              });
              if (this.disposed) {
                return;
              }
              this.resetConfirmedPreservingReplay(snap.document);
              this.confirmedRevision = snap.revision;
              this.confirmedHistory = { ...snap.history };
              this.clearServerMirrors();
              fellBackToSnapshot = true;
              break;
            }
            const { inverseDelta } = this.handle.applyConfirmedDelta(entry.delta);
            if (this.replayStartedBeforeReset) {
              this.confirmedAdvancedAfterReset = true;
            }
            this.confirmedRevision = entry.revision;
            if (entry.mutationId) {
              this.recordSettledMutationId(entry.mutationId);
              if (
                this.inFlight &&
                !this.inFlight.settledByFeed &&
                this.resolveMutationIdAlias(entry.mutationId) ===
                  this.inFlight.entry.mutationId
              ) {
                this.inFlight.settledByFeed = true;
              }
            }
            if (canUpdateMirrorsAccurately) {
              // SAFETY: Delta entries may carry an optional per-transition history summary from supporting servers.
              const entryHistory =
                (entry as DeltaEntryWithOptionalHistory).history ??
                (singleFinalEntry ? since.history : undefined);
              this.updateMirrorsOnRemoteTransition({
                transitionType: entry.transitionType,
                mutationId: entry.mutationId,
                writerInstance: entry.actorInstance,
                delta: entry.delta,
                inverseDelta,
                history: entryHistory
              });
            }
          }

          if (!fellBackToSnapshot) {
            if (!canUpdateMirrorsAccurately) {
              // Multiple intervening deltas lacked per-transition history boundaries —
              // invalidate server mirrors rather than merging distinct undo entries.
              this.clearServerMirrors();
            }
            this.confirmedRevision = Math.max(this.confirmedRevision, since.currentRevision);
            this.confirmedHistory = { ...since.history };
            this.reconcileMirrorsWithHistory(this.confirmedHistory);
          }
        }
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
          this.resolveMutationIdAlias(ev.mutationId) === this.inFlight.entry.mutationId &&
          ev.baseRevision === this.confirmedRevision
        ) {
          const omitted = ev.deltaOmitted || ev.delta === undefined;
          if (omitted && !this.canPromoteInFlight(this.inFlight.entry)) {
            this.recordSettledMutationId(this.inFlight.entry.mutationId);
            this.inFlight.settledByFeed = true;
            this.snapshotRecoveryRequested = true;
            needsAnotherPass = true;
            break;
          }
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
      if (this.snapshotRecoveryRequested) {
        needsAnotherPass = true;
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
    let movedSplitTail: QueuedForwardMutation | undefined;
    if (next.kind === "undo") {
      if (next.mirrorEntry) {
        movedMirrorEntry = next.mirrorEntry;
        if (next.cancelledSplitTail) {
          movedMirrorEntry.splitTail = next.cancelledSplitTail;
          movedSplitTail = next.cancelledSplitTail;
        }
        this.redoStack.push({ kind: "mirror", entry: next.mirrorEntry });
      } else if (
        next.targetMutationId !== undefined &&
        this.confirmedUndoMirror.length > 0 &&
        this.confirmedUndoMirror[this.confirmedUndoMirror.length - 1].mutationId ===
          this.resolveMutationIdAlias(next.targetMutationId)
      ) {
        const matched = this.confirmedUndoMirror.pop()!;
        next.targetSeq = matched.seq;
        movedMirrorEntry = matched;
        if (next.cancelledSplitTail) {
          matched.splitTail = next.cancelledSplitTail;
          movedSplitTail = next.cancelledSplitTail;
        }
        this.redoStack.push({ kind: "mirror", entry: matched });
      }
    } else if (next.kind === "redo" && next.mirrorEntry) {
      movedMirrorEntry = next.mirrorEntry;
      movedSplitTail = next.mirrorEntry.splitTail;
      next.mirrorEntry.splitTail = undefined;
      this.confirmedUndoMirror.push(next.mirrorEntry);
    }

    const flight: InFlightMutation = {
      entry: next,
      baseConfirmedRevision: this.confirmedRevision,
      settledByFeed: false,
      conflictRetries: 0,
      transientRetries: 0,
      movedMirrorEntry,
      movedSplitTail,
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
      try {
        await this.handleRpcError(flight, error);
      } catch (recoveryError) {
        if (this.disposed) {
          return;
        }
        if (this.inFlight === flight) {
          this.rollbackMovedMirror(flight);
          this.dropBoundPendingMutations(flight.entry.mutationId);
          this.inFlight = null;
          this.replayOptimisticStateAndEmit();
        }
        this.onConflict?.({
          mutationId: flight.entry.mutationId,
          idSeed:
            flight.entry.kind === "op" || flight.entry.kind === "batch"
              ? flight.entry.idSeed
              : undefined,
          label: flight.entry.label,
          reason: "transient_failed",
          message:
            recoveryError instanceof Error ? recoveryError.message : String(recoveryError)
        });
        this.resolveEntryDeferreds(flight.entry, null);
        this.emitHistoryChange();
        this.drain();
      }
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
      if (this.catchUpInFlight !== null) {
        await this.catchUpInFlight;
        if (this.disposed) {
          return;
        }
      }
      // Early WS self-echo already advanced confirmedDoc; never double-apply!
      if (outcome.revision >= this.confirmedRevision) {
        this.confirmedHistory = { ...outcome.history };
        this.reconcileMirrorsWithHistory(this.confirmedHistory);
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
        const catchUp = await this.runCatchUp();
        if (this.disposed) {
          return;
        }
        if (!catchUp.ok) {
          this.emitRecoveryError(flight.entry, catchUp.error);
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
      this.reconcileMirrorsWithHistory(this.confirmedHistory);
      this.inFlight = null;
      this.replayOptimisticStateAndEmit();
      this.resolveEntryDeferreds(flight.entry, outcome);
      this.emitHistoryChange();
      this.drain();
      return;
    }

    // Case B: Contiguous confirmation (`outcome.baseRevision === confirmedRevision`).
    if (outcome.baseRevision === this.confirmedRevision) {
      const omitted = outcome.deltaOmitted || outcome.delta === undefined;
      if (omitted && !this.canPromoteInFlight(flight.entry)) {
        // Blind undo/redo with omitted delta has no valid local promotion root —
        // trigger snapshot recovery so confirmed/optimistic content actually updates.
        this.inFlight = null;
        const catchUp = await this.runCatchUp({ forceSnapshot: true });
        if (this.disposed) {
          return;
        }
        if (!catchUp.ok) {
          this.emitRecoveryError(flight.entry, catchUp.error);
        } else if (
          flight.entry.kind === "undo" &&
          this.confirmedHistory.redoDepth > 0 &&
          this.countRedoStack("local") > 0
        ) {
          this.redoStack.push({
            kind: "blind",
            label: flight.entry.label || this.confirmedHistory.redoLabel,
            targetSeq: this.confirmedHistory.topRedoSeq,
            targetMutationId: this.confirmedHistory.topRedoMutationId
          });
        }
        this.resolveEntryDeferreds(flight.entry, outcome);
        this.emitHistoryChange();
        this.drain();
        return;
      }

      if (omitted) {
        // Zero extra round-trip: promote local post-inFlight root directly to confirmedDoc.
        this.handle.promotePostInFlightToConfirmed(this.specForEntry(flight.entry));
      } else if (outcome.delta) {
        this.handle.applyConfirmedDelta(outcome.delta);
      }
      this.confirmedRevision = outcome.revision;
      this.confirmedHistory = { ...outcome.history };
      this.updateMirrorsOnConfirmedEntry(flight, outcome.history);
      this.reconcileMirrorsWithHistory(this.confirmedHistory);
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
    const catchUp = await this.runCatchUp();
    if (this.disposed) {
      return;
    }
    if (!catchUp.ok) {
      this.emitRecoveryError(flight.entry, catchUp.error);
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
      const capturedSeq = isNumber(details?.["topUndoSeq"])
        ? details["topUndoSeq"]
        : flight.entry.targetSeq;
      const capturedMutationId = isString(details?.["topUndoMutationId"])
        ? details["topUndoMutationId"]
        : flight.entry.targetMutationId;

      const prompt: CrossUserUndoPrompt = {
        actorUserId,
        topUndoSeq: capturedSeq,
        topUndoMutationId: capturedMutationId,
        message: cause.message,
        confirm: () => this.confirmCrossUserUndo(capturedSeq, capturedMutationId)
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
      if (cause.conflictCode === "undo_target_changed") {
        // Clear obsolete mirror entries so pruned/stale targets cannot stay selectable.
        if (flight.entry.kind === "undo") {
          this.confirmedUndoMirror.length = 0;
        } else {
          this.clearServerRedoEntries();
        }
        flight.movedMirrorEntry = undefined;
        flight.movedSplitTail = undefined;
      } else {
        this.rollbackMovedMirror(flight);
      }
      const staleEntry = flight.entry;
      this.dropBoundPendingMutations(staleEntry.mutationId);
      this.inFlight = null;
      const catchUp = await this.runCatchUp();
      if (this.disposed) {
        return;
      }
      if (!catchUp.ok) {
        this.replayOptimisticStateAndEmit();
        this.emitRecoveryError(staleEntry, catchUp.error);
      } else {
        this.reconcileMirrorsWithHistory(this.confirmedHistory);
      }
      const explicitTargetChanged =
        staleEntry.explicitTarget === true &&
        catchUp.ok &&
        ((staleEntry.targetSeq !== undefined &&
          this.confirmedHistory.topUndoSeq !== staleEntry.targetSeq) ||
          (staleEntry.targetMutationId !== undefined &&
            this.confirmedHistory.topUndoMutationId !== staleEntry.targetMutationId));
      const conflictReason =
        cause.conflictCode === "undo_target_changed" || explicitTargetChanged
          ? "undo_target_changed"
          : cause.conflictCode;
      if (conflictReason === "undo_target_changed" && cause.conflictCode !== "undo_target_changed") {
        if (staleEntry.kind === "undo") {
          this.confirmedUndoMirror.length = 0;
        } else {
          this.clearServerRedoEntries();
        }
      }
      this.onConflict?.({
        mutationId: staleEntry.mutationId,
        label: staleEntry.label,
        reason: conflictReason,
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
      const catchUp = await this.runCatchUp();
      if (this.disposed || this.inFlight !== flight) {
        return;
      }

      if (!catchUp.ok) {
        const failed = flight.entry;
        this.rollbackMovedMirror(flight);
        this.dropBoundPendingMutations(failed.mutationId);
        this.inFlight = null;
        this.replayOptimisticStateAndEmit();
        this.emitRecoveryError(failed, catchUp.error);
        this.resolveEntryDeferreds(failed, null);
        this.emitHistoryChange();
        this.drain();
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
        this.dropBoundPendingMutations(dropped.mutationId);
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
      // Rotate transport `mutationId`, keep immutable `idSeed` unchanged, record alias,
      // and update every dependent queued undo and `requiresMutationId` mutation.
      const previousMutationId = flight.entry.mutationId;
      const rotatedMutationId = this.generateId();
      flight.entry.mutationId = rotatedMutationId;
      flight.conflictRetries += 1;
      this.recordMutationIdAlias(previousMutationId, rotatedMutationId);
      for (const item of this.pending) {
        if (
          item.kind === "undo" &&
          item.boundToInFlight &&
          item.targetMutationId !== undefined &&
          this.resolveMutationIdAlias(item.targetMutationId) === rotatedMutationId
        ) {
          item.targetMutationId = rotatedMutationId;
        } else if (
          (item.kind === "op" || item.kind === "batch") &&
          item.requiresMutationId !== undefined &&
          this.resolveMutationIdAlias(item.requiresMutationId) === rotatedMutationId
        ) {
          item.requiresMutationId = rotatedMutationId;
        }
      }
      await this.dispatchInFlight(flight);
      return;
    }

    // 4. Hard validation / non-retryable conflict (`400`, `missing_node_type_contract`,
    //    `mutation_id_reused`, `dependency_failed`, `403`, `404`):
    //    Drop `inFlight` AND any queued `undo` / paired tail bound to `inFlight.mutationId`, emit rollback delta.
    if (
      cause instanceof DocumentValidationError ||
      (isDocumentBackendError(cause) &&
        cause.code !== "unavailable")
    ) {
      this.rollbackMovedMirror(flight);
      const failed = flight.entry;
      this.dropBoundPendingMutations(failed.mutationId);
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
    this.dropBoundPendingMutations(exhausted.mutationId);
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
    if (this.replayStartedBeforeReset) {
      this.replayStartedBeforeReset = false;
      if (this.confirmedAdvancedAfterReset) {
        this.confirmedAdvancedAfterReset = false;
        this.handle.resetConfirmed(this.handle.getConfirmedDoc());
      }
    } else {
      this.handle.beginReplayFromConfirmed();
    }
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

  private dropBoundPendingMutations(targetMutationId: string): void {
    const resolvedTarget = this.resolveMutationIdAlias(targetMutationId);
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const item = this.pending[i];
      if (
        item.kind === "undo" &&
        item.targetMutationId !== undefined &&
        this.resolveMutationIdAlias(item.targetMutationId) === resolvedTarget
      ) {
        this.pending.splice(i, 1);
        this.resolveEntryDeferreds(item, null);
        this.onConflict?.({
          mutationId: item.mutationId,
          label: item.label,
          reason: "dropped_bound_undo",
          message: `Dropped queued undo bound to failed mutation ${targetMutationId}`
        });
      } else if (
        (item.kind === "op" || item.kind === "batch") &&
        item.pairedRedoMutationId !== undefined &&
        this.resolveMutationIdAlias(item.pairedRedoMutationId) === resolvedTarget
      ) {
        this.pending.splice(i, 1);
        this.resolveEntryDeferreds(item, null);
        this.onConflict?.({
          mutationId: item.mutationId,
          idSeed: item.idSeed,
          label: item.label,
          reason: "revision_conflict",
          message: `Dropped queued split-group tail paired with failed redo ${targetMutationId}`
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
      this.clearServerRedoEntries();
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

    if (entry.kind === "undo") {
      if (flight.movedMirrorEntry) {
        if (history?.topRedoSeq !== undefined) {
          flight.movedMirrorEntry.seq = history.topRedoSeq;
        }
      } else if (entry.blind && this.countRedoStack("local") > 0) {
        // Preserve undo order across blind server undos and earlier cancelled local edits.
        this.redoStack.push({
          kind: "blind",
          label: entry.label || history?.redoLabel || "",
          targetSeq: history?.topRedoSeq,
          targetMutationId: history?.topRedoMutationId
        });
      }
    } else if (entry.kind === "redo" && flight.movedMirrorEntry && history?.topUndoSeq !== undefined) {
      flight.movedMirrorEntry.seq = history.topUndoSeq;
    }
  }

  private rollbackMovedMirror(flight: InFlightMutation): void {
    const moved = flight.movedMirrorEntry;
    if (moved) {
      if (flight.entry.kind === "undo") {
        for (let i = this.redoStack.length - 1; i >= 0; i--) {
          const item = this.redoStack[i];
          if (item.kind === "mirror" && item.entry === moved) {
            this.redoStack.splice(i, 1);
            break;
          }
        }
        if (flight.movedSplitTail) {
          moved.splitTail = undefined;
        }
        this.confirmedUndoMirror.push(moved);
      } else if (flight.entry.kind === "redo") {
        const idx = this.confirmedUndoMirror.lastIndexOf(moved);
        if (idx !== -1) {
          this.confirmedUndoMirror.splice(idx, 1);
        }
        if (flight.movedSplitTail) {
          moved.splitTail = flight.movedSplitTail;
        }
        this.redoStack.push({ kind: "mirror", entry: moved });
      }
    } else if (flight.entry.kind === "redo" && flight.entry.blindRedoItem) {
      this.redoStack.push(flight.entry.blindRedoItem);
    }
    flight.movedMirrorEntry = undefined;
    flight.movedSplitTail = undefined;
  }

  private canPromoteInFlight(entry: QueuedMutation): boolean {
    if (isUndoRedoMutation(entry)) {
      return !entry.blind && entry.localDeltas.length > 0;
    }
    return true;
  }

  private resetConfirmedPreservingReplay(doc: TDoc): void {
    if (!this.replayStartedBeforeReset) {
      this.handle.beginReplayFromConfirmed();
      this.replayStartedBeforeReset = true;
    }
    this.confirmedAdvancedAfterReset = false;
    this.handle.resetConfirmed(doc);
  }

  private emitRecoveryError(entry: QueuedMutation, error: Error): void {
    const reason =
      isDocumentBackendError(error) && error.code !== "unavailable"
        ? (error.conflictCode ?? "validation")
        : "transient_failed";
    this.onConflict?.({
      mutationId: entry.mutationId,
      idSeed: entry.kind === "op" || entry.kind === "batch" ? entry.idSeed : undefined,
      label: entry.label,
      reason,
      message: error.message
    });
  }

  private recordMutationIdAlias(previousId: string, rotatedId: string): void {
    if (previousId === rotatedId) {
      return;
    }
    this.mutationIdAliases.set(previousId, rotatedId);
    while (this.mutationIdAliases.size > MAX_MUTATION_ID_ALIASES) {
      const oldest = this.mutationIdAliases.keys().next().value;
      if (oldest !== undefined) {
        this.mutationIdAliases.delete(oldest);
      }
    }
  }

  private resolveMutationIdAlias(mutationId: string): string {
    let current = mutationId;
    const visited = new Set<string>();
    while (this.mutationIdAliases.has(current) && !visited.has(current)) {
      visited.add(current);
      current = this.mutationIdAliases.get(current)!;
    }
    return current;
  }

  private countRedoStack(kind: VirtualRedoItem["kind"]): number {
    let count = 0;
    for (const item of this.redoStack) {
      if (item.kind === kind) {
        count += 1;
      }
    }
    return count;
  }

  private findLastServerRedoIndex(): number {
    for (let i = this.redoStack.length - 1; i >= 0; i--) {
      if (this.redoStack[i].kind !== "local") {
        return i;
      }
    }
    return -1;
  }

  private clearServerRedoEntries(): void {
    for (let i = this.redoStack.length - 1; i >= 0; i--) {
      if (this.redoStack[i].kind !== "local") {
        this.redoStack.splice(i, 1);
      }
    }
  }

  private clearServerMirrors(): void {
    this.confirmedUndoMirror.length = 0;
    this.clearServerRedoEntries();
  }

  private reconcileMirrorsWithHistory(history: DocumentHistorySummary): void {
    const pendingMirrorUndoCount = this.pending.filter(
      (item) => item.kind === "undo" && item.mirrorEntry !== undefined
    ).length;
    const pendingMirrorRedoCount = this.pending.filter(
      (item) => item.kind === "redo" && item.mirrorEntry !== undefined
    ).length;
    const inFlightMirrorUndo =
      this.inFlight !== null &&
      !this.inFlight.settledByFeed &&
      this.inFlight.entry.kind === "undo" &&
      this.inFlight.movedMirrorEntry !== undefined
        ? 1
        : 0;
    const inFlightMirrorRedo =
      this.inFlight !== null &&
      !this.inFlight.settledByFeed &&
      this.inFlight.entry.kind === "redo" &&
      this.inFlight.movedMirrorEntry !== undefined
        ? 1
        : 0;

    // Trim oldest undo mirror entries whenever server history retained fewer entries.
    const maxMirrorUndo = Math.max(
      0,
      history.undoDepth - pendingMirrorUndoCount - inFlightMirrorUndo
    );
    while (this.confirmedUndoMirror.length > maxMirrorUndo) {
      this.confirmedUndoMirror.shift();
    }
    if (history.undoDepth === 0 && pendingMirrorUndoCount === 0 && inFlightMirrorUndo === 0) {
      this.confirmedUndoMirror.length = 0;
    }

    // Trim oldest server redo entries whenever server redo depth is smaller.
    const maxServerRedo = Math.max(
      0,
      history.redoDepth - pendingMirrorRedoCount - inFlightMirrorRedo
    );
    let serverRedoCount =
      this.countRedoStack("mirror") + this.countRedoStack("blind");
    for (let i = 0; i < this.redoStack.length && serverRedoCount > maxServerRedo; ) {
      if (this.redoStack[i].kind !== "local") {
        this.redoStack.splice(i, 1);
        serverRedoCount -= 1;
      } else {
        i += 1;
      }
    }

    // Verify top-of-stack seq/mutationId when no unconfirmed undo/redo mirrors are in flight.
    if (
      pendingMirrorUndoCount === 0 &&
      inFlightMirrorUndo === 0 &&
      this.confirmedUndoMirror.length > 0
    ) {
      const topUndo = this.confirmedUndoMirror[this.confirmedUndoMirror.length - 1];
      const seqMismatch =
        history.topUndoSeq !== undefined &&
        topUndo.seq !== undefined &&
        topUndo.seq !== history.topUndoSeq;
      const mutationMismatch =
        history.topUndoMutationId !== undefined &&
        topUndo.mutationId !== undefined &&
        topUndo.mutationId !== history.topUndoMutationId;
      if (seqMismatch || mutationMismatch) {
        this.confirmedUndoMirror.length = 0;
      }
    }

    if (
      pendingMirrorRedoCount === 0 &&
      inFlightMirrorRedo === 0 &&
      serverRedoCount > 0
    ) {
      const topRedoIdx = this.findLastServerRedoIndex();
      if (topRedoIdx !== -1) {
        const topRedo = this.redoStack[topRedoIdx];
        if (topRedo.kind === "mirror" || topRedo.kind === "blind") {
          const topSeq =
            topRedo.kind === "mirror" ? topRedo.entry.seq : topRedo.targetSeq;
          const topMutationId =
            topRedo.kind === "mirror"
              ? topRedo.entry.mutationId
              : topRedo.targetMutationId;
          const seqMismatch =
            history.topRedoSeq !== undefined &&
            topSeq !== undefined &&
            topSeq !== history.topRedoSeq;
          const mutationMismatch =
            history.topRedoMutationId !== undefined &&
            topMutationId !== undefined &&
            topMutationId !== history.topRedoMutationId;
          if (seqMismatch || mutationMismatch) {
            this.clearServerRedoEntries();
          }
        }
      }
    }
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
    for (const item of this.redoStack) {
      if (item.kind === "mirror") {
        total += item.entry.bytes + (item.entry.splitTail?.bytes ?? 0);
      } else if (item.kind === "local") {
        total += item.entry.bytes;
      } else {
        total += 128;
      }
    }
    return total;
  }

  private ensureByteBudgetForPending(incomingBytes: number): void {
    // First evict oldest confirmed mirror entries to free room within the 16 MiB shared budget.
    while (
      this.totalQueueBytes() + incomingBytes > this.maxQueueBytes &&
      (this.confirmedUndoMirror.length > 0 || this.redoStack.length > 0)
    ) {
      if (this.confirmedUndoMirror.length > 0) {
        this.confirmedUndoMirror.shift();
      } else {
        this.redoStack.shift();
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
    let serverRedoCount =
      this.countRedoStack("mirror") + this.countRedoStack("blind");
    for (let i = 0; i < this.redoStack.length && serverRedoCount > this.maxUndoMirrorEntries; ) {
      if (this.redoStack[i].kind !== "local") {
        this.redoStack.splice(i, 1);
        serverRedoCount -= 1;
      } else {
        i += 1;
      }
    }
    while (
      this.totalQueueBytes() > this.maxQueueBytes &&
      (this.confirmedUndoMirror.length > 1 || this.redoStack.length > 0)
    ) {
      if (this.confirmedUndoMirror.length > 1) {
        this.confirmedUndoMirror.shift();
      } else {
        this.redoStack.shift();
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
