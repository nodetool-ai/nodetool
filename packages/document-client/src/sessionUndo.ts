import {
  isString,
  type DocumentMutationOutcome
} from "@nodetool-ai/protocol";
import type { OptimisticUndoRedoResult } from "./types.js";
import {
  applyLocalDeltasAndEmit,
  assertNotDisposed,
  createDeferred,
  estimateJsonBytes,
  resolveEntryDeferreds,
  type QueuedUndoRedoMutation,
  type SessionState
} from "./sessionState.js";
import { emitHistoryChange, trimMirrorsToBudget } from "./sessionMirrors.js";
import { resolveMutationIdAlias } from "./sessionQueue.js";

export function performUndo<TDoc>(
  state: SessionState<TDoc>,
  options: { readonly allowCrossUserUndo?: boolean },
  drain: () => void
): OptimisticUndoRedoResult {
  assertNotDisposed(state);
  const nowMs = state.now();
  const tail = state.pending[state.pending.length - 1];

  // 1. Cancel unsent pending redo (symmetric 0-RPC cancellation).
  if (tail && tail.kind === "redo") {
    state.pending.pop();
    if (!tail.blind) {
      applyLocalDeltasAndEmit(state, tail.localRestoreDeltas);
    }
    if (tail.mirrorEntry) {
      state.redoStack.push({ kind: "mirror", entry: tail.mirrorEntry });
    } else if (tail.blindRedoItem) {
      state.redoStack.push(tail.blindRedoItem);
    }
    resolveEntryDeferreds(tail, null);
    emitHistoryChange(state);
    return { mode: "cancelled_pending_redo", rpcsQueued: 0 };
  }

  // 2. Cancel unsent pending forward edit (with split groupId burst and paired redo-tail handling).
  if (tail && (tail.kind === "op" || tail.kind === "batch")) {
    // If tail is the re-enqueued split-group tail immediately following its unsent redo RPC,
    // cancel both together with 0 RPCs and restore the compound redo entry.
    if (tail.pairedRedoMutationId !== undefined && state.pending.length >= 2) {
      const prev = state.pending[state.pending.length - 2];
      if (prev && prev.kind === "redo" && prev.mutationId === tail.pairedRedoMutationId) {
        state.pending.pop();
        state.pending.pop();
        const tailInverses = [...tail.localInverses].reverse();
        applyLocalDeltasAndEmit(state, tailInverses);
        if (!prev.blind) {
          applyLocalDeltasAndEmit(state, prev.localRestoreDeltas);
        }
        if (prev.mirrorEntry) {
          prev.mirrorEntry.splitTail = tail;
          state.redoStack.push({ kind: "mirror", entry: prev.mirrorEntry });
        }
        resolveEntryDeferreds(tail, null);
        resolveEntryDeferreds(prev, null);
        emitHistoryChange(state);
        return { mode: "cancelled_pending_redo", rpcsQueued: 0 };
      }
    }

    const flight = state.inFlight;
    const isSplitGroupBurst =
      state.pending.length === 1 &&
      flight !== null &&
      !flight.settledByFeed &&
      (flight.entry.kind === "op" || flight.entry.kind === "batch") &&
      !flight.entry.undoneLocally &&
      isString(tail.groupId) &&
      tail.groupId.length > 0 &&
      tail.groupId === flight.entry.groupId &&
      tail.timestamp - flight.entry.timestamp <= state.coalesceWindowMs;

    if (isSplitGroupBurst && flight && (flight.entry.kind === "op" || flight.entry.kind === "batch")) {
      // Pop the pending tail AND revert inFlight in 0 ms, enqueuing one server undo for inFlight.
      state.pending.pop();
      resolveEntryDeferreds(tail, null);
      const tailInverses = [...tail.localInverses].reverse();
      const flightInverses = [...flight.entry.localInverses].reverse();
      applyLocalDeltasAndEmit(state, [...tailInverses, ...flightInverses]);
      flight.entry.undoneLocally = true;

      const mutationId = state.generateId();
      const deferred = createDeferred<DocumentMutationOutcome | null>();
      const undoEntry: QueuedUndoRedoMutation = {
        kind: "undo",
        mutationId,
        label: flight.entry.label || tail.label,
        timestamp: nowMs,
        targetMutationId: resolveMutationIdAlias(state, flight.entry.mutationId),
        allowCrossUserUndo: options.allowCrossUserUndo,
        blind: false,
        boundToInFlight: true,
        localDeltas: flightInverses,
        localRestoreDeltas: [...flight.entry.localForwards, ...tail.localForwards],
        cancelledSplitTail: tail,
        bytes: estimateJsonBytes(flightInverses),
        deferreds: [deferred]
      };
      state.pending.push(undoEntry);
      emitHistoryChange(state);
      return {
        mode: "split_group_undo",
        rpcsQueued: 1,
        mutationId,
        settled: deferred.promise
      };
    }

    // Unrelated unsent pending edit: pop locally, apply inverse in 0 ms, push onto unified redoStack, 0 RPCs!
    state.pending.pop();
    resolveEntryDeferreds(tail, null);
    applyLocalDeltasAndEmit(state, [...tail.localInverses].reverse());
    state.redoStack.push({ kind: "local", entry: tail });
    trimMirrorsToBudget(state);
    emitHistoryChange(state);
    return { mode: "cancelled_pending", rpcsQueued: 0 };
  }

  // 3. Undo against un-undone, not-yet-feed-settled inFlight forward edit.
  //    (If `settledByFeed` is already true, the entry is already in `confirmedUndoMirror`
  //     and falls through cleanly to Case 4 without double-undoing.)
  if (
    state.inFlight !== null &&
    !state.inFlight.settledByFeed &&
    (state.inFlight.entry.kind === "op" || state.inFlight.entry.kind === "batch") &&
    !state.inFlight.entry.undoneLocally
  ) {
    const flightEntry = state.inFlight.entry;
    flightEntry.undoneLocally = true;
    const inverses = [...flightEntry.localInverses].reverse();
    applyLocalDeltasAndEmit(state, inverses);

    const mutationId = state.generateId();
    const deferred = createDeferred<DocumentMutationOutcome | null>();
    const undoEntry: QueuedUndoRedoMutation = {
      kind: "undo",
      mutationId,
      label: flightEntry.label,
      timestamp: nowMs,
      targetMutationId: resolveMutationIdAlias(state, flightEntry.mutationId),
      allowCrossUserUndo: options.allowCrossUserUndo,
      blind: false,
      boundToInFlight: !state.inFlight.settledByFeed,
      localDeltas: inverses,
      localRestoreDeltas: [...flightEntry.localForwards],
      bytes: estimateJsonBytes(inverses),
      deferreds: [deferred]
    };
    state.pending.push(undoEntry);
    emitHistoryChange(state);
    drain();
    return {
      mode: "optimistic_undo_in_flight",
      rpcsQueued: 1,
      mutationId,
      settled: deferred.promise
    };
  }

  // 4. Undo against confirmedUndoMirror (0 ms local preview + server RPC).
  if (state.confirmedUndoMirror.length > 0) {
    const mirror = state.confirmedUndoMirror.pop()!;
    const inverses = [...mirror.inverseDeltas].reverse();
    const canPreview = inverses.length > 0;
    if (canPreview) {
      applyLocalDeltasAndEmit(state, inverses);
    }

    const mutationId = state.generateId();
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
    const wasEmpty = state.inFlight === null && state.pending.length === 0;
    state.pending.push(undoEntry);
    if (wasEmpty && canPreview) {
      state.handle.markPostInFlightRoot();
    }
    emitHistoryChange(state);
    drain();
    return {
      mode: "optimistic_undo_mirror",
      rpcsQueued: 1,
      mutationId,
      settled: deferred.promise
    };
  }

  // 5. Pre-open / post-snapshot history (confirmedUndoMirror empty, server undoDepth > 0).
  const pendingBlindUndos = state.pending.filter(
    (item) => item.kind === "undo" && item.blind
  ).length;
  const inFlightBlindUndo =
    state.inFlight?.entry.kind === "undo" && state.inFlight.entry.blind ? 1 : 0;
  if (state.confirmedHistory.undoDepth - pendingBlindUndos - inFlightBlindUndo > 0) {
    const mutationId = state.generateId();
    const deferred = createDeferred<DocumentMutationOutcome | null>();
    const isTopTarget = pendingBlindUndos === 0 && inFlightBlindUndo === 0;
    const undoEntry: QueuedUndoRedoMutation = {
      kind: "undo",
      mutationId,
      label: state.confirmedHistory.undoLabel,
      timestamp: nowMs,
      targetSeq: isTopTarget ? state.confirmedHistory.topUndoSeq : undefined,
      targetMutationId: isTopTarget ? state.confirmedHistory.topUndoMutationId : undefined,
      allowCrossUserUndo: options.allowCrossUserUndo,
      blind: true,
      boundToInFlight: false,
      localDeltas: [],
      localRestoreDeltas: [],
      bytes: 128,
      deferreds: [deferred]
    };
    state.pending.push(undoEntry);
    emitHistoryChange(state);
    drain();
    return {
      mode: "server_undo",
      rpcsQueued: 1,
      mutationId,
      settled: deferred.promise
    };
  }

  return { mode: "noop", rpcsQueued: 0 };
}

export function performConfirmCrossUserUndo<TDoc>(
  state: SessionState<TDoc>,
  capturedSeq: number | undefined,
  capturedMutationId: string | undefined,
  drain: () => void
): OptimisticUndoRedoResult {
  assertNotDisposed(state);
  const nowMs = state.now();

  const hasPendingForward = state.pending.some(
    (item) => item.kind === "op" || item.kind === "batch"
  );
  const hasInFlightForward =
    state.inFlight !== null &&
    !state.inFlight.settledByFeed &&
    (state.inFlight.entry.kind === "op" || state.inFlight.entry.kind === "batch") &&
    !state.inFlight.entry.undoneLocally;

  const topSeqChanged =
    capturedSeq !== undefined &&
    state.confirmedHistory.topUndoSeq !== undefined &&
    state.confirmedHistory.topUndoSeq !== capturedSeq;
  const topMutationChanged =
    capturedMutationId !== undefined &&
    state.confirmedHistory.topUndoMutationId !== undefined &&
    state.confirmedHistory.topUndoMutationId !== capturedMutationId;
  const mirrorTop =
    state.confirmedUndoMirror.length > 0
      ? state.confirmedUndoMirror[state.confirmedUndoMirror.length - 1]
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
    state.confirmedHistory.undoDepth <= 0 ||
    topSeqChanged ||
    topMutationChanged ||
    mirrorTopMismatch
  ) {
    state.onConflict?.({
      mutationId: capturedMutationId ?? state.generateId(),
      label: state.confirmedHistory.undoLabel,
      reason: "undo_target_changed",
      message: "The undo target changed before confirmation"
    });
    emitHistoryChange(state);
    return { mode: "noop", rpcsQueued: 0 };
  }

  const mutationId = state.generateId();
  const deferred = createDeferred<DocumentMutationOutcome | null>();

  if (
    mirrorTop &&
    (capturedSeq === undefined || mirrorTop.seq === capturedSeq) &&
    (capturedMutationId === undefined || mirrorTop.mutationId === capturedMutationId)
  ) {
    const mirror = state.confirmedUndoMirror.pop()!;
    const inverses = [...mirror.inverseDeltas].reverse();
    const canPreview = inverses.length > 0;
    if (canPreview) {
      applyLocalDeltasAndEmit(state, inverses);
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
    const wasEmpty = state.inFlight === null && state.pending.length === 0;
    state.pending.push(undoEntry);
    if (wasEmpty && canPreview) {
      state.handle.markPostInFlightRoot();
    }
    emitHistoryChange(state);
    drain();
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
    label: state.confirmedHistory.undoLabel,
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
  state.pending.push(undoEntry);
  emitHistoryChange(state);
  drain();
  return {
    mode: "server_undo",
    rpcsQueued: 1,
    mutationId,
    settled: deferred.promise
  };
}
