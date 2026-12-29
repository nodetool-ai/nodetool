/**
 * Contracts for `OptimisticDocumentSession` and `OptimisticDocumentHandle`
 * (`@nodetool-ai/document-services/optimistic`, D2 §3).
 *
 * Compatible with both browser WASM `DocumentHandle` (`@nodetool-ai/document-cores-wasm`)
 * and native C++20 / test `DocumentHandle` implementations.
 */
import type {
  DocumentConflictCode,
  DocumentDelta,
  DocumentHistorySummary,
  DocumentMutationOutcome,
  DocumentOperation,
  DocumentUiHintEvent,
  LiveDocumentKind,
  NodeTypeContract
} from "@nodetool-ai/protocol";
import type { DocumentBackend } from "../backend/types.js";
import type { ProjectScope } from "../reads/scope.js";

export type OptimisticHandleApplyResult =
  | {
      readonly ok: true;
      readonly changed: boolean;
      readonly delta?: DocumentDelta;
      readonly inverseDelta?: DocumentDelta;
      readonly idMap?: Readonly<Record<string, string>>;
    }
  | {
      readonly ok: false;
      readonly code?: DocumentConflictCode | "validation";
      readonly message: string;
      readonly failedIndex?: number;
    };

export interface OptimisticConfirmedDeltaResult {
  /** Computed inverse delta so live remote/agent edits support 0 ms local Cmd+Z preview. */
  readonly inverseDelta?: DocumentDelta;
}

export interface OptimisticInFlightSpec {
  readonly kind: "op" | "batch" | "undo" | "redo";
  readonly op?: DocumentOperation;
  readonly ops?: readonly DocumentOperation[];
  readonly idSeed?: string;
  readonly nodeTypeContracts?: Readonly<Record<string, NodeTypeContract>>;
  readonly deltas?: readonly DocumentDelta[];
}

/**
 * Local document state handle (WASM linear memory or native C++20 `immer` root).
 * Only compact operations and incremental deltas cross the handle boundary.
 */
export interface OptimisticDocumentHandle<TDoc = unknown> {
  /** Return the current confirmed document snapshot (for inspection or tests). */
  getConfirmedDoc(): TDoc;
  /** Return the current derived optimistic document snapshot. */
  getOptimisticDoc(): TDoc;
  /** Replace `confirmedDoc` from an authoritative snapshot and align `optimisticDoc`. */
  resetConfirmed(doc: TDoc): void;
  /**
   * Apply a contiguous authoritative delta to `confirmedDoc` and return its
   * exact `inverseDelta` for `confirmedUndoMirror`.
   */
  applyConfirmedDelta(delta: DocumentDelta): OptimisticConfirmedDeltaResult;
  /**
   * Promote the local post-`inFlight` root onto `confirmedDoc` when the server
   * confirms with `outcome.deltaOmitted === true` (zero extra round-trip).
   */
  promotePostInFlightToConfirmed(
    spec: OptimisticInFlightSpec
  ): OptimisticConfirmedDeltaResult;
  /** Apply a local op or batch on top of the current optimistic root in 0 ms. */
  applyOptimisticMutation(args: {
    readonly kind: "op" | "batch";
    readonly op?: DocumentOperation;
    readonly ops?: readonly DocumentOperation[];
    readonly idSeed: string;
    readonly nodeTypeContracts?: Readonly<Record<string, NodeTypeContract>>;
  }): OptimisticHandleApplyResult;
  /** Apply an incremental delta (such as a cached `localInverse` or `forwardDelta`) in 0 ms. */
  applyOptimisticDelta(delta: DocumentDelta): OptimisticHandleApplyResult;
  /** Begin deterministic replay from `confirmedDoc`, snapshotting the previous optimistic root. */
  beginReplayFromConfirmed(): void;
  /** Mark the current working optimistic root as the post-`inFlight` promotion boundary. */
  markPostInFlightRoot(): void;
  /** Finish replay and return the minimal UI delta `diff(prevOptimisticDoc, nextOptimisticDoc)`. */
  finishReplay(): DocumentDelta | undefined;
  /** Idempotent disposal (safe across React StrictMode mount/unmount cycles). */
  dispose(): void;
  readonly disposed?: boolean;
}

export type DocumentQueueLimitCode = "queue_full" | "queue_bytes_exceeded";

/** Raised synchronously when local offline queueing exceeds the 256-op or 16 MiB cap. */
export class DocumentQueueLimitError extends Error {
  readonly code: DocumentQueueLimitCode;

  constructor(code: DocumentQueueLimitCode, message: string) {
    super(message);
    this.name = "DocumentQueueLimitError";
    this.code = code;
  }
}

export interface OptimisticConflictNotice {
  readonly mutationId: string;
  readonly idSeed?: string;
  readonly label: string;
  readonly reason: DocumentConflictCode | "validation" | "dropped_bound_undo" | "transient_failed";
  readonly message: string;
  readonly failedIndex?: number;
}

export interface CrossUserUndoPrompt {
  readonly actorUserId?: string;
  readonly topUndoSeq?: number;
  readonly topUndoMutationId?: string;
  readonly message: string;
  /** Re-submit the undo with explicit `allowCrossUserUndo: true`. */
  confirm(): OptimisticUndoRedoResult;
}

export interface OptimisticApplyOpInput {
  readonly op: DocumentOperation;
  readonly label?: string;
  readonly groupId?: string;
  readonly allowIndependent?: boolean;
  readonly requiresMutationId?: string;
  readonly nodeTypeContracts?: Readonly<Record<string, NodeTypeContract>>;
}

export interface OptimisticApplyBatchInput {
  readonly ops: readonly DocumentOperation[];
  readonly label?: string;
  readonly groupId?: string;
  readonly nodeTypeContracts?: Readonly<Record<string, NodeTypeContract>>;
}

export type OptimisticApplyResult =
  | {
      readonly ok: true;
      readonly mutationId: string;
      readonly idSeed: string;
      readonly coalesced: boolean;
      readonly delta?: DocumentDelta;
      readonly idMap?: Readonly<Record<string, string>>;
      /** Resolves when the underlying RPC commits (or rejects if dropped/disposed). */
      readonly settled: Promise<DocumentMutationOutcome | null>;
    }
  | {
      readonly ok: false;
      readonly code: DocumentConflictCode | "validation";
      readonly message: string;
      readonly failedIndex?: number;
    };

export interface OptimisticUndoRedoResult {
  readonly mode:
    | "cancelled_pending"
    | "split_group_undo"
    | "optimistic_undo_in_flight"
    | "optimistic_undo_mirror"
    | "server_undo"
    | "cancelled_pending_undo"
    | "cancelled_pending_redo"
    | "restored_local_redo"
    | "optimistic_redo_mirror"
    | "server_redo"
    | "noop";
  readonly rpcsQueued: number;
  readonly mutationId?: string;
  readonly settled?: Promise<DocumentMutationOutcome | null>;
}

export interface OptimisticSessionStateSnapshot {
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly confirmedRevision: number;
  readonly hasInFlight: boolean;
  readonly inFlightSettledByFeed: boolean;
  readonly inFlightMutationId: string | null;
  readonly pendingCount: number;
  readonly confirmedUndoMirrorDepth: number;
  readonly confirmedRedoMirrorDepth: number;
  readonly localRedoBufferDepth: number;
  readonly catchUpActive: boolean;
  readonly catchUpBufferLength: number;
  readonly approximateBytes: number;
  readonly disposed: boolean;
}

export interface OptimisticSessionOptions<TDoc = unknown> {
  readonly backend: DocumentBackend;
  readonly handle: OptimisticDocumentHandle<TDoc>;
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly userId: string;
  readonly editingInstance: string;
  readonly initialRevision: number;
  readonly initialHistory: DocumentHistorySummary;
  readonly scope?: ProjectScope;
  readonly maxPendingOps?: number;
  readonly maxQueueBytes?: number;
  readonly maxUndoMirrorEntries?: number;
  readonly coalesceWindowMs?: number;
  readonly maxConflictRetries?: number;
  readonly maxTransientRetries?: number;
  readonly retryBaseDelayMs?: number;
  readonly now?: () => number;
  readonly generateId?: () => string;
  readonly scheduleTimer?: (fn: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  readonly cancelTimer?: (timer: ReturnType<typeof setTimeout>) => void;
  readonly onDelta?: (delta: DocumentDelta) => void;
  readonly onHistoryChange?: (history: DocumentHistorySummary) => void;
  readonly onConflict?: (notice: OptimisticConflictNotice) => void;
  readonly onCrossUserUndoRequired?: (prompt: CrossUserUndoPrompt) => void;
  readonly onUiHint?: (hint: DocumentUiHintEvent) => void;
}
