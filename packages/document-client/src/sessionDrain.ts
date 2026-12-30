import type { DocumentMutationOutcome } from "@nodetool-ai/protocol";
import {
  canPromoteInFlight,
  emitRecoveryError,
  isUndoRedoMutation,
  resolveEntryDeferreds,
  specForEntry,
  type InFlightMutation,
  type MirrorEntry,
  type QueuedForwardMutation,
  type QueuedMutation,
  type SessionState
} from "./sessionState.js";
import {
  countRedoStack,
  emitHistoryChange,
  reconcileMirrorsWithHistory,
  rollbackMovedMirror,
  updateMirrorsOnConfirmedEntry
} from "./sessionMirrors.js";
import {
  dropBoundPendingMutations,
  recordSettledMutationId,
  replayOptimisticStateAndEmit,
  resolveMutationIdAlias
} from "./sessionQueue.js";
import { runCatchUp } from "./sessionCatchUp.js";
import { handleRpcError } from "./sessionRpcError.js";

export function drainSession<TDoc>(state: SessionState<TDoc>): void {
  if (state.disposed || state.inFlight !== null || state.pending.length === 0) {
    return;
  }
  const next = state.pending.shift()!;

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
      state.redoStack.push({ kind: "mirror", entry: next.mirrorEntry });
    } else if (
      next.targetMutationId !== undefined &&
      state.confirmedUndoMirror.length > 0 &&
      state.confirmedUndoMirror[state.confirmedUndoMirror.length - 1].mutationId ===
        resolveMutationIdAlias(state, next.targetMutationId)
    ) {
      const matched = state.confirmedUndoMirror.pop()!;
      next.targetSeq = matched.seq;
      movedMirrorEntry = matched;
      if (next.cancelledSplitTail) {
        matched.splitTail = next.cancelledSplitTail;
        movedSplitTail = next.cancelledSplitTail;
      }
      state.redoStack.push({ kind: "mirror", entry: matched });
    }
  } else if (next.kind === "redo" && next.mirrorEntry) {
    movedMirrorEntry = next.mirrorEntry;
    movedSplitTail = next.mirrorEntry.splitTail;
    next.mirrorEntry.splitTail = undefined;
    state.confirmedUndoMirror.push(next.mirrorEntry);
  }

  const flight: InFlightMutation = {
    entry: next,
    baseConfirmedRevision: state.confirmedRevision,
    settledByFeed: false,
    conflictRetries: 0,
    transientRetries: 0,
    movedMirrorEntry,
    movedSplitTail,
    droppedDuringReplay: false
  };
  state.inFlight = flight;
  void dispatchInFlight(state, flight);
}

async function dispatchInFlight<TDoc>(
  state: SessionState<TDoc>,
  flight: InFlightMutation
): Promise<void> {
  if (state.disposed || state.inFlight !== flight) {
    return;
  }
  const expectedRevision = state.confirmedRevision;
  flight.baseConfirmedRevision = expectedRevision;

  try {
    const outcome = await sendRpc(state, flight.entry, expectedRevision);
    if (state.disposed || state.inFlight !== flight) {
      return;
    }
    await handleHttpConfirmation(state, flight, outcome);
  } catch (error) {
    if (state.disposed || state.inFlight !== flight) {
      return;
    }
    try {
      await handleRpcError(state, flight, error, {
        drain: () => drainSession(state),
        redispatch: (nextFlight) => dispatchInFlight(state, nextFlight)
      });
    } catch (recoveryError) {
      if (state.disposed) {
        return;
      }
      if (state.inFlight === flight) {
        rollbackMovedMirror(state, flight);
        dropBoundPendingMutations(state, flight.entry.mutationId);
        state.inFlight = null;
        replayOptimisticStateAndEmit(state);
      }
      state.onConflict?.({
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
      resolveEntryDeferreds(flight.entry, null);
      emitHistoryChange(state);
      drainSession(state);
    }
  }
}

function sendRpc<TDoc>(
  state: SessionState<TDoc>,
  entry: QueuedMutation,
  expectedRevision: number
): Promise<DocumentMutationOutcome> {
  if (!isUndoRedoMutation(entry)) {
    if (entry.kind === "op") {
      return state.backend.applyOp({
        userId: state.userId,
        kind: state.kind,
        id: state.id,
        op: entry.op!,
        expectedRevision,
        mutationId: entry.mutationId,
        idSeed: entry.idSeed,
        label: entry.label || undefined,
        groupId: entry.groupId,
        allowIndependent: entry.allowIndependent,
        requiresMutationId: entry.requiresMutationId,
        editingInstance: state.editingInstance,
        nodeTypeContracts: entry.nodeTypeContracts,
        scope: state.scope
      });
    }
    return state.backend.applyBatch({
      userId: state.userId,
      kind: state.kind,
      id: state.id,
      ops: entry.ops!,
      expectedRevision,
      mutationId: entry.mutationId,
      idSeed: entry.idSeed,
      label: entry.label || undefined,
      groupId: entry.groupId,
      editingInstance: state.editingInstance,
      nodeTypeContracts: entry.nodeTypeContracts,
      scope: state.scope
    });
  }
  if (entry.kind === "undo") {
    return state.backend.undo({
      userId: state.userId,
      kind: state.kind,
      id: state.id,
      expectedRevision,
      mutationId: entry.mutationId,
      targetSeq: entry.targetSeq,
      targetMutationId: entry.targetMutationId,
      allowCrossUserUndo: entry.allowCrossUserUndo,
      editingInstance: state.editingInstance,
      scope: state.scope
    });
  }
  return state.backend.redo({
    userId: state.userId,
    kind: state.kind,
    id: state.id,
    expectedRevision,
    mutationId: entry.mutationId,
    targetSeq: entry.targetSeq,
    targetMutationId: entry.targetMutationId,
    editingInstance: state.editingInstance,
    scope: state.scope
  });
}

async function handleHttpConfirmation<TDoc>(
  state: SessionState<TDoc>,
  flight: InFlightMutation,
  outcome: DocumentMutationOutcome
): Promise<void> {
  if (flight.settledByFeed) {
    if (state.catchUpInFlight !== null) {
      await state.catchUpInFlight;
      if (state.disposed) {
        return;
      }
    }
    // Early WS self-echo already advanced confirmedDoc; never double-apply!
    if (outcome.revision >= state.confirmedRevision) {
      state.confirmedHistory = { ...outcome.history };
      reconcileMirrorsWithHistory(state, state.confirmedHistory);
    }
    state.inFlight = null;
    resolveEntryDeferreds(flight.entry, outcome);
    emitHistoryChange(state);
    drainSession(state);
    return;
  }

  recordSettledMutationId(state, flight.entry.mutationId);

  // Case A: Server allowIndependent rebase (`outcome.rebasedFrom` set).
  if (outcome.rebasedFrom !== undefined) {
    if (outcome.deltaOmitted || outcome.baseRevision !== state.confirmedRevision) {
      state.inFlight = null;
      const catchUp = await runCatchUp(state);
      if (state.disposed) {
        return;
      }
      if (!catchUp.ok) {
        emitRecoveryError(state, flight.entry, catchUp.error);
      }
      resolveEntryDeferreds(flight.entry, outcome);
      emitHistoryChange(state);
      drainSession(state);
      return;
    }
    if (outcome.delta) {
      state.handle.applyConfirmedDelta(outcome.delta);
    }
    state.confirmedRevision = outcome.revision;
    state.confirmedHistory = { ...outcome.history };
    updateMirrorsOnConfirmedEntry(state, flight, outcome.history);
    reconcileMirrorsWithHistory(state, state.confirmedHistory);
    state.inFlight = null;
    replayOptimisticStateAndEmit(state);
    resolveEntryDeferreds(flight.entry, outcome);
    emitHistoryChange(state);
    drainSession(state);
    return;
  }

  // Case B: Contiguous confirmation (`outcome.baseRevision === confirmedRevision`).
  if (outcome.baseRevision === state.confirmedRevision) {
    const omitted = outcome.deltaOmitted || outcome.delta === undefined;
    if (omitted && !canPromoteInFlight(flight.entry)) {
      // Blind undo/redo with omitted delta has no valid local promotion root —
      // trigger snapshot recovery so confirmed/optimistic content actually updates.
      state.inFlight = null;
      const catchUp = await runCatchUp(state, { forceSnapshot: true });
      if (state.disposed) {
        return;
      }
      if (!catchUp.ok) {
        emitRecoveryError(state, flight.entry, catchUp.error);
      } else if (
        flight.entry.kind === "undo" &&
        state.confirmedHistory.redoDepth > 0 &&
        countRedoStack(state, "local") > 0
      ) {
        state.redoStack.push({
          kind: "blind",
          label: flight.entry.label || state.confirmedHistory.redoLabel,
          targetSeq: state.confirmedHistory.topRedoSeq,
          targetMutationId: state.confirmedHistory.topRedoMutationId
        });
      }
      resolveEntryDeferreds(flight.entry, outcome);
      emitHistoryChange(state);
      drainSession(state);
      return;
    }

    if (omitted) {
      // Zero extra round-trip: promote local post-inFlight root directly to confirmedDoc.
      state.handle.promotePostInFlightToConfirmed(specForEntry(flight.entry));
    } else if (outcome.delta) {
      state.handle.applyConfirmedDelta(outcome.delta);
    }
    state.confirmedRevision = outcome.revision;
    state.confirmedHistory = { ...outcome.history };
    updateMirrorsOnConfirmedEntry(state, flight, outcome.history);
    reconcileMirrorsWithHistory(state, state.confirmedHistory);
    const wasBlindUndoRedo =
      (flight.entry.kind === "undo" || flight.entry.kind === "redo") &&
      flight.entry.blind;
    state.inFlight = null;
    if (wasBlindUndoRedo) {
      replayOptimisticStateAndEmit(state);
    }
    resolveEntryDeferreds(flight.entry, outcome);
    emitHistoryChange(state);
    drainSession(state);
    return;
  }

  // Case C: Non-contiguous revision (remote writes landed before HTTP returned).
  state.inFlight = null;
  const catchUp = await runCatchUp(state);
  if (state.disposed) {
    return;
  }
  if (!catchUp.ok) {
    emitRecoveryError(state, flight.entry, catchUp.error);
  }
  resolveEntryDeferreds(flight.entry, outcome);
  emitHistoryChange(state);
  drainSession(state);
}
