import {
  DEFAULT_DOCUMENT_UNDO_LIMIT,
  DOCUMENT_COALESCE_WINDOW_MS,
  DOCUMENT_MAX_PENDING_OPS,
  DOCUMENT_MAX_QUEUE_BYTES,
  SKETCH_DOCUMENT_UNDO_LIMIT,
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
import { isDocumentBackendError } from "./errors.js";
import type { DocumentBackend, ProjectScope } from "./backend.js";
import type {
  CrossUserUndoPrompt,
  OptimisticConflictNotice,
  OptimisticDocumentHandle,
  OptimisticInFlightSpec,
  OptimisticSessionOptions
} from "./types.js";

const utf8Encoder = new TextEncoder();

export type MeasurablePayload =
  | DocumentOperation
  | readonly DocumentOperation[]
  | DocumentDelta
  | readonly DocumentDelta[]
  | undefined;

export function estimateJsonBytes(value: MeasurablePayload): number {
  if (value === undefined) {
    return 0;
  }
  try {
    return utf8Encoder.encode(JSON.stringify(value)).byteLength;
  } catch {
    return 64;
  }
}

export function defaultGenerateHex32(): string {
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

export interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

export function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

export interface MirrorEntry {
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

export type VirtualRedoItem =
  | { readonly kind: "mirror"; readonly entry: MirrorEntry }
  | { readonly kind: "local"; readonly entry: QueuedForwardMutation }
  | {
      readonly kind: "blind";
      readonly label: string;
      readonly targetSeq?: number;
      readonly targetMutationId?: string;
    };

export interface QueuedForwardMutation {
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

export interface QueuedUndoRedoMutation {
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

export type QueuedMutation = QueuedForwardMutation | QueuedUndoRedoMutation;

export function isUndoRedoMutation(
  entry: QueuedMutation
): entry is QueuedUndoRedoMutation {
  return entry.kind === "undo" || entry.kind === "redo";
}

export interface InFlightMutation {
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

export type CatchUpResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: Error };

export interface DeltaEntryWithOptionalHistory {
  readonly history?: DocumentHistorySummary;
}

export const MAX_SETTLED_MUTATION_IDS = 256;
export const MAX_MUTATION_ID_ALIASES = 512;

export interface SessionState<TDoc> {
  readonly backend: DocumentBackend;
  readonly handle: OptimisticDocumentHandle<TDoc>;
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly userId: string;
  readonly editingInstance: string;
  readonly scope?: ProjectScope;
  readonly maxPendingOps: number;
  readonly maxQueueBytes: number;
  readonly maxUndoMirrorEntries: number;
  readonly coalesceWindowMs: number;
  readonly maxConflictRetries: number;
  readonly maxTransientRetries: number;
  readonly retryBaseDelayMs: number;
  readonly now: () => number;
  readonly generateId: () => string;
  readonly scheduleTimer: (fn: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  readonly cancelTimer: (timer: ReturnType<typeof setTimeout>) => void;
  readonly onDelta?: (delta: DocumentDelta) => void;
  readonly onHistoryChange?: (history: DocumentHistorySummary) => void;
  readonly onConflict?: (notice: OptimisticConflictNotice) => void;
  readonly onCrossUserUndoRequired?: (prompt: CrossUserUndoPrompt) => void;
  readonly onUiHint?: (hint: DocumentUiHintEvent) => void;

  confirmedRevision: number;
  confirmedHistory: DocumentHistorySummary;
  readonly confirmedUndoMirror: MirrorEntry[];
  readonly redoStack: VirtualRedoItem[];

  inFlight: InFlightMutation | null;
  readonly pending: QueuedMutation[];

  catchUpInFlight: Promise<CatchUpResult> | null;
  snapshotRecoveryRequested: boolean;
  replayStartedBeforeReset: boolean;
  confirmedAdvancedAfterReset: boolean;
  readonly catchUpBuffer: DocumentChangeEvent[];

  readonly settledMutationIds: Set<string>;
  readonly settledMutationOrder: string[];
  readonly mutationIdAliases: Map<string, string>;

  activeRetryTimer: ReturnType<typeof setTimeout> | null;
  activeCatchUpRetryTimer: ReturnType<typeof setTimeout> | null;
  disposed: boolean;
}

export function createSessionState<TDoc>(
  options: OptimisticSessionOptions<TDoc>
): SessionState<TDoc> {
  const kind = normalizeLiveDocumentKind(options.kind);
  return {
    backend: options.backend,
    handle: options.handle,
    kind,
    id: options.id,
    userId: options.userId,
    editingInstance: options.editingInstance,
    scope: options.scope,
    maxPendingOps: options.maxPendingOps ?? DOCUMENT_MAX_PENDING_OPS,
    maxQueueBytes: options.maxQueueBytes ?? DOCUMENT_MAX_QUEUE_BYTES,
    maxUndoMirrorEntries:
      options.maxUndoMirrorEntries ??
      (kind === "image_document"
        ? SKETCH_DOCUMENT_UNDO_LIMIT
        : DEFAULT_DOCUMENT_UNDO_LIMIT),
    coalesceWindowMs: options.coalesceWindowMs ?? DOCUMENT_COALESCE_WINDOW_MS,
    maxConflictRetries: options.maxConflictRetries ?? 8,
    maxTransientRetries: options.maxTransientRetries ?? 4,
    retryBaseDelayMs: options.retryBaseDelayMs ?? 100,
    now: options.now ?? (() => Date.now()),
    generateId: options.generateId ?? defaultGenerateHex32,
    scheduleTimer: options.scheduleTimer ?? ((fn, ms) => setTimeout(fn, ms)),
    cancelTimer: options.cancelTimer ?? ((timer) => clearTimeout(timer)),
    onDelta: options.onDelta,
    onHistoryChange: options.onHistoryChange,
    onConflict: options.onConflict,
    onCrossUserUndoRequired: options.onCrossUserUndoRequired,
    onUiHint: options.onUiHint,

    confirmedRevision: options.initialRevision,
    confirmedHistory: { ...options.initialHistory },
    confirmedUndoMirror: [],
    redoStack: [],

    inFlight: null,
    pending: [],

    catchUpInFlight: null,
    snapshotRecoveryRequested: false,
    replayStartedBeforeReset: false,
    confirmedAdvancedAfterReset: false,
    catchUpBuffer: [],

    settledMutationIds: new Set<string>(),
    settledMutationOrder: [],
    mutationIdAliases: new Map<string, string>(),

    activeRetryTimer: null,
    activeCatchUpRetryTimer: null,
    disposed: false
  };
}

export function resolveEntryDeferreds(
  entry: QueuedMutation,
  outcome: DocumentMutationOutcome | null
): void {
  const deferreds = entry.deferreds.splice(0, entry.deferreds.length);
  for (const deferred of deferreds) {
    deferred.resolve(outcome);
  }
}

export function applyLocalDeltasAndEmit<TDoc>(
  state: SessionState<TDoc>,
  deltas: readonly DocumentDelta[]
): void {
  for (const delta of deltas) {
    const applied = state.handle.applyOptimisticDelta(delta);
    if (applied.ok) {
      state.onDelta?.(applied.delta ?? delta);
    }
  }
}

export function specForEntry(entry: QueuedMutation): OptimisticInFlightSpec {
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

export function canPromoteInFlight(entry: QueuedMutation): boolean {
  if (isUndoRedoMutation(entry)) {
    return !entry.blind && entry.localDeltas.length > 0;
  }
  return true;
}

export function resetConfirmedPreservingReplay<TDoc>(
  state: SessionState<TDoc>,
  doc: TDoc
): void {
  if (!state.replayStartedBeforeReset) {
    state.handle.beginReplayFromConfirmed();
    state.replayStartedBeforeReset = true;
  }
  state.confirmedAdvancedAfterReset = false;
  state.handle.resetConfirmed(doc);
}

export function emitRecoveryError<TDoc>(
  state: SessionState<TDoc>,
  entry: QueuedMutation,
  error: Error
): void {
  const reason =
    isDocumentBackendError(error) && error.code !== "unavailable"
      ? (error.conflictCode ?? "validation")
      : "transient_failed";
  state.onConflict?.({
    mutationId: entry.mutationId,
    idSeed: entry.kind === "op" || entry.kind === "batch" ? entry.idSeed : undefined,
    label: entry.label,
    reason,
    message: error.message
  });
}

export function assertNotDisposed<TDoc>(state: SessionState<TDoc>): void {
  if (state.disposed) {
    throw new Error("OptimisticDocumentSession has been disposed");
  }
}
