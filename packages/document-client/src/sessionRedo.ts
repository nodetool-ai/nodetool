import type { DocumentMutationOutcome } from "@nodetool-ai/protocol";
import type { OptimisticUndoRedoResult } from "./types.js";
import {
  applyLocalDeltasAndEmit,
  assertNotDisposed,
  createDeferred,
  resolveEntryDeferreds,
  type QueuedForwardMutation,
  type QueuedUndoRedoMutation,
  type SessionState
} from "./sessionState.js";
import { emitHistoryChange } from "./sessionMirrors.js";
import { resolveMutationIdAlias } from "./sessionQueue.js";

export function performRedo<TDoc>(
  state: SessionState<TDoc>,
  drain: () => void
): OptimisticUndoRedoResult {
  assertNotDisposed(state);
  const nowMs = state.now();
  const tail = state.pending[state.pending.length - 1];

  // 1. Cancel unsent pending undo locally in 0 ms with 0 RPCs!
  if (tail && tail.kind === "undo") {
    state.pending.pop();
    resolveEntryDeferreds(tail, null);
    if (!tail.blind) {
      applyLocalDeltasAndEmit(state, tail.localRestoreDeltas);
    }
    if (
      tail.boundToInFlight &&
      state.inFlight &&
      (state.inFlight.entry.kind === "op" || state.inFlight.entry.kind === "batch") &&
      state.inFlight.entry.mutationId === tail.targetMutationId
    ) {
      state.inFlight.entry.undoneLocally = false;
    }
    if (tail.mirrorEntry) {
      state.confirmedUndoMirror.push(tail.mirrorEntry);
    }
    if (tail.cancelledSplitTail) {
      // Re-enqueue the popped split burst tail so both halves of the burst are restored.
      const restoredTail: QueuedForwardMutation = {
        ...tail.cancelledSplitTail,
        mutationId: state.generateId(),
        requiresMutationId:
          tail.cancelledSplitTail.requiresMutationId !== undefined
            ? resolveMutationIdAlias(state, tail.cancelledSplitTail.requiresMutationId)
            : undefined,
        deferreds: [createDeferred<DocumentMutationOutcome | null>()]
      };
      state.pending.push(restoredTail);
    }
    emitHistoryChange(state);
    return { mode: "cancelled_pending_undo", rpcsQueued: 0 };
  }

  // 2. Pop the top item from the single ordered virtual redo stack spanning
  //    confirmed server redo entries, blind server redos, and cancelled local edits.
  if (state.redoStack.length > 0) {
    const top = state.redoStack[state.redoStack.length - 1];

    if (top.kind === "local") {
      state.redoStack.pop();
      const restored = top.entry;
      const applied = state.handle.applyOptimisticMutation({
        kind: restored.kind,
        op: restored.op,
        ops: restored.ops,
        idSeed: restored.idSeed,
        nodeTypeContracts: restored.nodeTypeContracts
      });
      if (!applied.ok) {
        emitHistoryChange(state);
        return { mode: "noop", rpcsQueued: 0 };
      }
      if (applied.delta) {
        state.onDelta?.(applied.delta);
      }
      const mutationId = state.generateId();
      const deferred = createDeferred<DocumentMutationOutcome | null>();
      const nextEntry: QueuedForwardMutation = {
        ...restored,
        mutationId,
        requiresMutationId:
          restored.requiresMutationId !== undefined
            ? resolveMutationIdAlias(state, restored.requiresMutationId)
            : undefined,
        pairedRedoMutationId: undefined,
        timestamp: nowMs,
        localForwards: applied.delta ? [applied.delta] : restored.localForwards,
        localInverses: applied.inverseDelta ? [applied.inverseDelta] : restored.localInverses,
        undoneLocally: false,
        deferreds: [deferred]
      };
      const wasEmpty = state.inFlight === null && state.pending.length === 0;
      state.pending.push(nextEntry);
      if (wasEmpty) {
        state.handle.markPostInFlightRoot();
      }
      emitHistoryChange(state);
      drain();
      return {
        mode: "restored_local_redo",
        rpcsQueued: 1,
        mutationId,
        settled: deferred.promise
      };
    }

    if (top.kind === "mirror") {
      state.redoStack.pop();
      const mirror = top.entry;
      const splitTail = mirror.splitTail;
      const forwards = [...mirror.forwardDeltas];
      const canPreview = forwards.length > 0;
      if (canPreview) {
        applyLocalDeltasAndEmit(state, forwards);
      }
      const mutationId = state.generateId();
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
      const wasEmpty = state.inFlight === null && state.pending.length === 0;
      state.pending.push(redoEntry);
      if (wasEmpty && canPreview) {
        state.handle.markPostInFlightRoot();
      }
      if (splitTail) {
        // Replay the cancelled split-group tail immediately after the server redo so both halves restore.
        applyLocalDeltasAndEmit(state, splitTail.localForwards);
        const restoredTail: QueuedForwardMutation = {
          ...splitTail,
          mutationId: state.generateId(),
          requiresMutationId:
            splitTail.requiresMutationId !== undefined
              ? resolveMutationIdAlias(state, splitTail.requiresMutationId)
              : undefined,
          pairedRedoMutationId: mutationId,
          timestamp: nowMs,
          undoneLocally: false,
          deferreds: [createDeferred<DocumentMutationOutcome | null>()]
        };
        state.pending.push(restoredTail);
      }
      emitHistoryChange(state);
      drain();
      return {
        mode: "optimistic_redo_mirror",
        rpcsQueued: splitTail ? 2 : 1,
        mutationId,
        settled: deferred.promise
      };
    }

    // top.kind === "blind" — committed server redo sits ahead of any older local redo entries.
    state.redoStack.pop();
    const mutationId = state.generateId();
    const deferred = createDeferred<DocumentMutationOutcome | null>();
    const redoEntry: QueuedUndoRedoMutation = {
      kind: "redo",
      mutationId,
      label: top.label || state.confirmedHistory.redoLabel,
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
    state.pending.push(redoEntry);
    emitHistoryChange(state);
    drain();
    return {
      mode: "server_redo",
      rpcsQueued: 1,
      mutationId,
      settled: deferred.promise
    };
  }

  // 3. Pre-open / post-snapshot redo (redoStack empty, server redoDepth > 0).
  const pendingBlindRedos = state.pending.filter(
    (item) => item.kind === "redo" && item.blind
  ).length;
  const inFlightBlindRedo =
    state.inFlight?.entry.kind === "redo" && state.inFlight.entry.blind ? 1 : 0;
  if (state.confirmedHistory.redoDepth - pendingBlindRedos - inFlightBlindRedo > 0) {
    const mutationId = state.generateId();
    const deferred = createDeferred<DocumentMutationOutcome | null>();
    const isTopTarget = pendingBlindRedos === 0 && inFlightBlindRedo === 0;
    const redoEntry: QueuedUndoRedoMutation = {
      kind: "redo",
      mutationId,
      label: state.confirmedHistory.redoLabel,
      timestamp: nowMs,
      targetSeq: isTopTarget ? state.confirmedHistory.topRedoSeq : undefined,
      targetMutationId: isTopTarget ? state.confirmedHistory.topRedoMutationId : undefined,
      blind: true,
      boundToInFlight: false,
      localDeltas: [],
      localRestoreDeltas: [],
      bytes: 128,
      deferreds: [deferred]
    };
    state.pending.push(redoEntry);
    emitHistoryChange(state);
    drain();
    return {
      mode: "server_redo",
      rpcsQueued: 1,
      mutationId,
      settled: deferred.promise
    };
  }

  return { mode: "noop", rpcsQueued: 0 };
}
