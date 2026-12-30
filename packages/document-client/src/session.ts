/**
 * `OptimisticDocumentSession` — D2 §3 client state machine for 0 ms optimistic
 * local apply, single in-flight RPC pipelining, bounded pending coalescing,
 * early WS self-echo (`settledByFeed`), `deltaOmitted` local root promotion,
 * single-flight `catchUpBuffer`, deterministic `idSeed`-preserving rebase, and
 * virtual undo/redo cursor reconciliation.
 */
import {
  DOCUMENT_MAX_BATCH_OPS,
  type DocumentChangeEvent,
  type DocumentHistorySummary
} from "@nodetool-ai/protocol";
import type {
  OptimisticApplyBatchInput,
  OptimisticApplyOpInput,
  OptimisticApplyResult,
  OptimisticSessionOptions,
  OptimisticSessionStateSnapshot,
  OptimisticUndoRedoResult
} from "./types.js";
import {
  assertNotDisposed,
  createSessionState,
  resolveEntryDeferreds,
  type InFlightMutation,
  type SessionState
} from "./sessionState.js";
import {
  computeHistorySummary,
  countRedoStack,
  reconcileSessionHistory,
  totalQueueBytes
} from "./sessionMirrors.js";
import {
  enqueueForwardMutation,
  resolveMutationIdAlias
} from "./sessionQueue.js";
import { performUndo } from "./sessionUndo.js";
import { performRedo } from "./sessionRedo.js";
import { handleSessionChangeEvent } from "./sessionCatchUp.js";
import { drainSession } from "./sessionDrain.js";

export class OptimisticDocumentSession<TDoc = unknown> {
  private readonly state: SessionState<TDoc>;

  constructor(options: OptimisticSessionOptions<TDoc>) {
    this.state = createSessionState(options);
  }

  // ── Public Inspection ────────────────────────────────────────────────────

  getConfirmedDoc(): TDoc {
    return this.state.handle.getConfirmedDoc();
  }

  getOptimisticDoc(): TDoc {
    return this.state.handle.getOptimisticDoc();
  }

  getConfirmedRevision(): number {
    return this.state.confirmedRevision;
  }

  /**
   * Resolve a previously returned mutation ID through conflict-retry rotations
   * to the latest transport mutation ID.
   */
  resolveMutationId(mutationId: string): string {
    return resolveMutationIdAlias(this.state, mutationId);
  }

  /**
   * Reconcile local undo/redo mirrors when server history is pruned externally
   * (for example after asset deletion) without advancing the document revision.
   */
  reconcileHistory(history: DocumentHistorySummary): void {
    reconcileSessionHistory(this.state, history);
  }

  getStateSnapshot(): OptimisticSessionStateSnapshot {
    const state = this.state;
    return {
      kind: state.kind,
      id: state.id,
      confirmedRevision: state.confirmedRevision,
      hasInFlight: state.inFlight !== null,
      inFlightSettledByFeed: state.inFlight?.settledByFeed ?? false,
      inFlightMutationId: state.inFlight?.entry.mutationId ?? null,
      pendingCount: state.pending.length,
      confirmedUndoMirrorDepth: state.confirmedUndoMirror.length,
      confirmedRedoMirrorDepth: countRedoStack(state, "mirror"),
      localRedoBufferDepth: countRedoStack(state, "local"),
      catchUpActive: state.catchUpInFlight !== null,
      catchUpBufferLength: state.catchUpBuffer.length,
      approximateBytes: totalQueueBytes(state),
      disposed: state.disposed
    };
  }

  /** Virtual undo/redo summary across `[...confirmedUndoMirror, inFlight?, ...pending]`. */
  getHistorySummary(): DocumentHistorySummary {
    return computeHistorySummary(this.state);
  }

  /** Wait until all currently queued mutations and catch-up requests settle. */
  async flush(): Promise<void> {
    const state = this.state;
    while (
      !state.disposed &&
      (state.catchUpInFlight !== null ||
        state.inFlight !== null ||
        state.pending.length > 0)
    ) {
      if (state.catchUpInFlight) {
        await state.catchUpInFlight;
        continue;
      }
      if (state.inFlight) {
        await Promise.all(state.inFlight.entry.deferreds.map((d) => d.promise));
        continue;
      }
      if (state.pending.length > 0) {
        drainSession(state);
        // SAFETY: drainSession() synchronously populates state.inFlight from state.pending when idle, defeating TS control-flow narrowing.
        const dispatched = state.inFlight as InFlightMutation | null;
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
    const state = this.state;
    if (state.disposed) {
      return;
    }
    state.disposed = true;
    if (state.activeRetryTimer !== null) {
      state.cancelTimer(state.activeRetryTimer);
      state.activeRetryTimer = null;
    }
    if (state.activeCatchUpRetryTimer !== null) {
      state.cancelTimer(state.activeCatchUpRetryTimer);
      state.activeCatchUpRetryTimer = null;
    }
    if (state.inFlight) {
      resolveEntryDeferreds(state.inFlight.entry, null);
      state.inFlight = null;
    }
    for (const item of state.pending) {
      resolveEntryDeferreds(item, null);
    }
    state.pending.length = 0;
    state.catchUpBuffer.length = 0;
    state.redoStack.length = 0;
    state.mutationIdAliases.clear();
    state.handle.dispose();
  }

  // ── 0 ms Optimistic Apply (Rule 1 & Rule 2) ──────────────────────────────

  applyOp(input: OptimisticApplyOpInput): OptimisticApplyResult {
    assertNotDisposed(this.state);
    return enqueueForwardMutation(
      this.state,
      {
        kind: "op",
        op: input.op,
        label: input.label ?? "",
        groupId: input.groupId,
        allowIndependent: input.allowIndependent,
        requiresMutationId: input.requiresMutationId,
        nodeTypeContracts: input.nodeTypeContracts
      },
      () => drainSession(this.state)
    );
  }

  applyBatch(input: OptimisticApplyBatchInput): OptimisticApplyResult {
    assertNotDisposed(this.state);
    if (input.ops.length < 1 || input.ops.length > DOCUMENT_MAX_BATCH_OPS) {
      return {
        ok: false,
        code: "validation",
        message: `applyBatch requires between 1 and ${DOCUMENT_MAX_BATCH_OPS} operations`
      };
    }
    return enqueueForwardMutation(
      this.state,
      {
        kind: "batch",
        ops: [...input.ops],
        label: input.label ?? "",
        groupId: input.groupId,
        nodeTypeContracts: input.nodeTypeContracts
      },
      () => drainSession(this.state)
    );
  }

  // ── Optimistic Undo / Redo over Single Virtual Cursor (Rule 5) ───────────

  undo(options: { readonly allowCrossUserUndo?: boolean } = {}): OptimisticUndoRedoResult {
    return performUndo(this.state, options, () => drainSession(this.state));
  }

  redo(): OptimisticUndoRedoResult {
    return performRedo(this.state, () => drainSession(this.state));
  }

  // ── Incoming Change Events & Catch-Up Buffering (Rule 3 & Rule 4) ────────

  handleChangeEvent(event: DocumentChangeEvent): void {
    handleSessionChangeEvent(this.state, event);
  }
}
