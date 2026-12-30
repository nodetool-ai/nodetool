import { isNumber, isString } from "@nodetool-ai/protocol";
import {
  DocumentUnavailableError,
  DocumentValidationError,
  isDocumentBackendError,
  isDocumentConflictError
} from "./errors.js";
import type { CrossUserUndoPrompt } from "./types.js";
import {
  emitRecoveryError,
  resolveEntryDeferreds,
  type InFlightMutation,
  type SessionState
} from "./sessionState.js";
import {
  clearServerRedoEntries,
  emitHistoryChange,
  reconcileMirrorsWithHistory,
  rollbackMovedMirror
} from "./sessionMirrors.js";
import {
  dropBoundPendingMutations,
  recordMutationIdAlias,
  replayOptimisticStateAndEmit,
  resolveMutationIdAlias
} from "./sessionQueue.js";
import { performConfirmCrossUserUndo } from "./sessionUndo.js";
import { runCatchUp } from "./sessionCatchUp.js";

export interface RpcErrorCallbacks {
  readonly drain: () => void;
  readonly redispatch: (flight: InFlightMutation) => Promise<void>;
}

export async function handleRpcError<TDoc>(
  state: SessionState<TDoc>,
  flight: InFlightMutation,
  cause: unknown,
  callbacks: RpcErrorCallbacks
): Promise<void> {
  // 1. Cross-user undo confirmation required (409).
  if (
    isDocumentConflictError(cause) &&
    cause.conflictCode === "cross_user_undo_confirmation_required" &&
    flight.entry.kind === "undo"
  ) {
    rollbackMovedMirror(state, flight);
    state.inFlight = null;
    replayOptimisticStateAndEmit(state);
    emitHistoryChange(state);
    resolveEntryDeferreds(flight.entry, null);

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
      confirm: () =>
        performConfirmCrossUserUndo(state, capturedSeq, capturedMutationId, callbacks.drain)
    };
    state.onCrossUserUndoRequired?.(prompt);
    callbacks.drain();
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
        state.confirmedUndoMirror.length = 0;
      } else {
        clearServerRedoEntries(state);
      }
      flight.movedMirrorEntry = undefined;
      flight.movedSplitTail = undefined;
    } else {
      rollbackMovedMirror(state, flight);
    }
    const staleEntry = flight.entry;
    dropBoundPendingMutations(state, staleEntry.mutationId);
    state.inFlight = null;
    const catchUp = await runCatchUp(state);
    if (state.disposed) {
      return;
    }
    if (!catchUp.ok) {
      replayOptimisticStateAndEmit(state);
      emitRecoveryError(state, staleEntry, catchUp.error);
    } else {
      reconcileMirrorsWithHistory(state, state.confirmedHistory);
    }
    const explicitTargetChanged =
      staleEntry.explicitTarget === true &&
      catchUp.ok &&
      ((staleEntry.targetSeq !== undefined &&
        state.confirmedHistory.topUndoSeq !== staleEntry.targetSeq) ||
        (staleEntry.targetMutationId !== undefined &&
          state.confirmedHistory.topUndoMutationId !== staleEntry.targetMutationId));
    const conflictReason =
      cause.conflictCode === "undo_target_changed" || explicitTargetChanged
        ? "undo_target_changed"
        : cause.conflictCode;
    if (conflictReason === "undo_target_changed" && cause.conflictCode !== "undo_target_changed") {
      if (staleEntry.kind === "undo") {
        state.confirmedUndoMirror.length = 0;
      } else {
        clearServerRedoEntries(state);
      }
    }
    state.onConflict?.({
      mutationId: staleEntry.mutationId,
      label: staleEntry.label,
      reason: conflictReason,
      message: cause.message
    });
    resolveEntryDeferreds(staleEntry, null);
    emitHistoryChange(state);
    callbacks.drain();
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
    const catchUp = await runCatchUp(state);
    if (state.disposed || state.inFlight !== flight) {
      return;
    }

    if (!catchUp.ok) {
      const failed = flight.entry;
      rollbackMovedMirror(state, flight);
      dropBoundPendingMutations(state, failed.mutationId);
      state.inFlight = null;
      replayOptimisticStateAndEmit(state);
      emitRecoveryError(state, failed, catchUp.error);
      resolveEntryDeferreds(failed, null);
      emitHistoryChange(state);
      callbacks.drain();
      return;
    }

    if (flight.settledByFeed) {
      state.inFlight = null;
      resolveEntryDeferreds(flight.entry, null);
      callbacks.drain();
      return;
    }

    if (flight.droppedDuringReplay || flight.conflictRetries >= state.maxConflictRetries) {
      const dropped = flight.entry;
      dropBoundPendingMutations(state, dropped.mutationId);
      state.inFlight = null;
      replayOptimisticStateAndEmit(state);
      state.onConflict?.({
        mutationId: dropped.mutationId,
        idSeed: dropped.idSeed,
        label: dropped.label,
        reason: "revision_conflict",
        message: cause.message
      });
      resolveEntryDeferreds(dropped, null);
      emitHistoryChange(state);
      callbacks.drain();
      return;
    }

    // Replay succeeded cleanly against updated confirmedDoc!
    // Rotate transport `mutationId`, keep immutable `idSeed` unchanged, record alias,
    // and update every dependent queued undo and `requiresMutationId` mutation.
    const previousMutationId = flight.entry.mutationId;
    const rotatedMutationId = state.generateId();
    flight.entry.mutationId = rotatedMutationId;
    flight.conflictRetries += 1;
    recordMutationIdAlias(state, previousMutationId, rotatedMutationId);
    for (const item of state.pending) {
      if (
        item.kind === "undo" &&
        item.boundToInFlight &&
        item.targetMutationId !== undefined &&
        resolveMutationIdAlias(state, item.targetMutationId) === rotatedMutationId
      ) {
        item.targetMutationId = rotatedMutationId;
      } else if (
        (item.kind === "op" || item.kind === "batch") &&
        item.requiresMutationId !== undefined &&
        resolveMutationIdAlias(state, item.requiresMutationId) === rotatedMutationId
      ) {
        item.requiresMutationId = rotatedMutationId;
      }
    }
    await callbacks.redispatch(flight);
    return;
  }

  // 4. Hard validation / non-retryable conflict (`400`, `missing_node_type_contract`,
  //    `mutation_id_reused`, `dependency_failed`, `403`, `404`):
  //    Drop `inFlight` AND any queued `undo` / paired tail bound to `inFlight.mutationId`, emit rollback delta.
  if (
    cause instanceof DocumentValidationError ||
    (isDocumentBackendError(cause) && cause.code !== "unavailable")
  ) {
    rollbackMovedMirror(state, flight);
    const failed = flight.entry;
    dropBoundPendingMutations(state, failed.mutationId);
    state.inFlight = null;
    replayOptimisticStateAndEmit(state);
    state.onConflict?.({
      mutationId: failed.mutationId,
      idSeed:
        failed.kind === "op" || failed.kind === "batch" ? failed.idSeed : undefined,
      label: failed.label,
      reason: cause.conflictCode ?? "validation",
      message: cause.message,
      failedIndex: cause.failedIndex
    });
    resolveEntryDeferreds(failed, null);
    emitHistoryChange(state);
    callbacks.drain();
    return;
  }

  // 5. Transient network drop / timeout (`DocumentUnavailableError` or raw transport error):
  //    Retry the exact same `mutationId` and `idSeed` with bounded backoff so server
  //    idempotency (`document_mutations.outcome_json`) returns `replayed: true` if already committed.
  if (
    (cause instanceof DocumentUnavailableError || !isDocumentBackendError(cause)) &&
    flight.transientRetries < state.maxTransientRetries
  ) {
    flight.transientRetries += 1;
    const delayMs = state.retryBaseDelayMs * Math.pow(2, flight.transientRetries - 1);
    await new Promise<void>((resolve) => {
      state.activeRetryTimer = state.scheduleTimer(() => {
        state.activeRetryTimer = null;
        resolve();
      }, delayMs);
    });
    if (state.disposed || state.inFlight !== flight) {
      return;
    }
    await callbacks.redispatch(flight);
    return;
  }

  // Retries exhausted: roll back cleanly and continue draining.
  rollbackMovedMirror(state, flight);
  const exhausted = flight.entry;
  dropBoundPendingMutations(state, exhausted.mutationId);
  state.inFlight = null;
  replayOptimisticStateAndEmit(state);
  state.onConflict?.({
    mutationId: exhausted.mutationId,
    idSeed:
      exhausted.kind === "op" || exhausted.kind === "batch" ? exhausted.idSeed : undefined,
    label: exhausted.label,
    reason: "transient_failed",
    message: cause instanceof Error ? cause.message : String(cause)
  });
  resolveEntryDeferreds(exhausted, null);
  emitHistoryChange(state);
  callbacks.drain();
}
