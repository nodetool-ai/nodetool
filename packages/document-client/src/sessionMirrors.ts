import type { DocumentDelta, DocumentHistorySummary } from "@nodetool-ai/protocol";
import {
  estimateJsonBytes,
  type InFlightMutation,
  type SessionState,
  type VirtualRedoItem
} from "./sessionState.js";

export function countRedoStack<TDoc>(
  state: SessionState<TDoc>,
  kind: VirtualRedoItem["kind"]
): number {
  let count = 0;
  for (const item of state.redoStack) {
    if (item.kind === kind) {
      count += 1;
    }
  }
  return count;
}

export function findLastServerRedoIndex<TDoc>(state: SessionState<TDoc>): number {
  for (let i = state.redoStack.length - 1; i >= 0; i--) {
    if (state.redoStack[i].kind !== "local") {
      return i;
    }
  }
  return -1;
}

export function clearServerRedoEntries<TDoc>(state: SessionState<TDoc>): void {
  for (let i = state.redoStack.length - 1; i >= 0; i--) {
    if (state.redoStack[i].kind !== "local") {
      state.redoStack.splice(i, 1);
    }
  }
}

export function clearServerMirrors<TDoc>(state: SessionState<TDoc>): void {
  state.confirmedUndoMirror.length = 0;
  clearServerRedoEntries(state);
}

export function pendingAndInFlightBytes<TDoc>(state: SessionState<TDoc>): number {
  let total = state.inFlight?.entry.bytes ?? 0;
  for (const item of state.pending) {
    total += item.bytes;
  }
  return total;
}

export function totalQueueBytes<TDoc>(state: SessionState<TDoc>): number {
  let total = pendingAndInFlightBytes(state);
  for (const entry of state.confirmedUndoMirror) {
    total += entry.bytes;
  }
  for (const item of state.redoStack) {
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

export function trimMirrorsToBudget<TDoc>(state: SessionState<TDoc>): void {
  while (state.confirmedUndoMirror.length > state.maxUndoMirrorEntries) {
    state.confirmedUndoMirror.shift();
  }
  let serverRedoCount =
    countRedoStack(state, "mirror") + countRedoStack(state, "blind");
  for (let i = 0; i < state.redoStack.length && serverRedoCount > state.maxUndoMirrorEntries; ) {
    if (state.redoStack[i].kind !== "local") {
      state.redoStack.splice(i, 1);
      serverRedoCount -= 1;
    } else {
      i += 1;
    }
  }
  while (
    totalQueueBytes(state) > state.maxQueueBytes &&
    (state.confirmedUndoMirror.length > 1 || state.redoStack.length > 0)
  ) {
    if (state.confirmedUndoMirror.length > 1) {
      state.confirmedUndoMirror.shift();
    } else {
      state.redoStack.shift();
    }
  }
}

/** Virtual undo/redo summary across `[...confirmedUndoMirror, inFlight?, ...pending]`. */
export function computeHistorySummary<TDoc>(
  state: SessionState<TDoc>
): DocumentHistorySummary {
  const pendingForwardCount = state.pending.filter(
    (item) => item.kind === "op" || item.kind === "batch"
  ).length;
  const pendingUndoCount = state.pending.filter((item) => item.kind === "undo").length;
  const pendingRedoCount = state.pending.filter((item) => item.kind === "redo").length;
  const inFlightUnundoneForward =
    state.inFlight &&
    !state.inFlight.settledByFeed &&
    (state.inFlight.entry.kind === "op" || state.inFlight.entry.kind === "batch") &&
    !state.inFlight.entry.undoneLocally
      ? 1
      : 0;
  const inFlightActiveUndo =
    state.inFlight && !state.inFlight.settledByFeed && state.inFlight.entry.kind === "undo"
      ? 1
      : 0;
  const inFlightActiveRedo =
    state.inFlight && !state.inFlight.settledByFeed && state.inFlight.entry.kind === "redo"
      ? 1
      : 0;

  // Authoritative confirmed depth (never inflated by stale/pruned local mirrors).
  const confirmedRemainingUndo = Math.max(
    0,
    state.confirmedHistory.undoDepth - inFlightActiveUndo
  );
  const undoDepth = Math.max(
    0,
    confirmedRemainingUndo +
      inFlightUnundoneForward +
      pendingForwardCount -
      pendingUndoCount +
      pendingRedoCount
  );

  const localRedoCount = countRedoStack(state, "local");
  const serverRedoMirrorCount =
    countRedoStack(state, "mirror") + countRedoStack(state, "blind");
  const confirmedRemainingRedo = Math.max(
    0,
    state.confirmedHistory.redoDepth - inFlightActiveRedo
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

  let undoLabel = state.confirmedHistory.undoLabel;
  const lastPending = state.pending[state.pending.length - 1];
  if (lastPending && (lastPending.kind === "op" || lastPending.kind === "batch")) {
    undoLabel = lastPending.label;
  } else if (
    inFlightUnundoneForward === 1 &&
    state.inFlight &&
    (state.inFlight.entry.kind === "op" || state.inFlight.entry.kind === "batch")
  ) {
    undoLabel = state.inFlight.entry.label;
  } else if (state.confirmedUndoMirror.length > 0) {
    undoLabel = state.confirmedUndoMirror[state.confirmedUndoMirror.length - 1].label;
  } else if (undoDepth === 0) {
    undoLabel = "";
  }

  let redoLabel = state.confirmedHistory.redoLabel;
  if (lastPending && lastPending.kind === "undo") {
    redoLabel = lastPending.label;
  } else if (state.redoStack.length > 0) {
    const topRedo = state.redoStack[state.redoStack.length - 1];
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
    topUndoSeq: state.confirmedHistory.topUndoSeq,
    topRedoSeq: state.confirmedHistory.topRedoSeq,
    topUndoMutationId: state.confirmedHistory.topUndoMutationId,
    topRedoMutationId: state.confirmedHistory.topRedoMutationId
  };
}

export function emitHistoryChange<TDoc>(state: SessionState<TDoc>): void {
  state.onHistoryChange?.(computeHistorySummary(state));
}

export function reconcileSessionHistory<TDoc>(
  state: SessionState<TDoc>,
  history: DocumentHistorySummary
): void {
  if (state.disposed) {
    return;
  }
  state.confirmedHistory = { ...history };
  reconcileMirrorsWithHistory(state, state.confirmedHistory);
  emitHistoryChange(state);
}

export function updateMirrorsOnConfirmedEntry<TDoc>(
  state: SessionState<TDoc>,
  flight: InFlightMutation,
  history: DocumentHistorySummary | undefined
): void {
  const entry = flight.entry;
  if (entry.kind === "op" || entry.kind === "batch") {
    clearServerRedoEntries(state);
    const seq = history?.topUndoSeq;
    const prevTop = state.confirmedUndoMirror[state.confirmedUndoMirror.length - 1];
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
      state.confirmedUndoMirror.push({
        seq,
        mutationId: entry.mutationId,
        groupId: entry.groupId,
        timestamp: entry.timestamp,
        label: entry.label,
        actorInstance: state.editingInstance,
        forwardDeltas: [...entry.localForwards],
        inverseDeltas: [...entry.localInverses],
        bytes: entry.bytes
      });
    }
    trimMirrorsToBudget(state);
    return;
  }

  if (entry.kind === "undo") {
    if (flight.movedMirrorEntry) {
      if (history?.topRedoSeq !== undefined) {
        flight.movedMirrorEntry.seq = history.topRedoSeq;
      }
    } else if (entry.blind && countRedoStack(state, "local") > 0) {
      // Preserve undo order across blind server undos and earlier cancelled local edits.
      state.redoStack.push({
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

export function updateMirrorsOnRemoteTransition<TDoc>(
  state: SessionState<TDoc>,
  args: {
    readonly transitionType: "apply" | "undo" | "redo" | "legacy_save" | "checkpoint" | undefined;
    readonly mutationId?: string;
    readonly writerInstance?: string;
    readonly delta: DocumentDelta;
    readonly inverseDelta?: DocumentDelta;
    readonly history?: DocumentHistorySummary;
  }
): void {
  // Legacy events that omit transitionType cannot safely be classified as apply
  // (which would clear redo on a remote undo). Invalidate server mirrors instead.
  if (args.transitionType === undefined) {
    clearServerMirrors(state);
    return;
  }
  if (args.transitionType === "checkpoint") {
    return;
  }
  if (args.transitionType === "undo") {
    const popped = state.confirmedUndoMirror.pop();
    if (popped) {
      if (args.history?.topRedoSeq !== undefined) {
        popped.seq = args.history.topRedoSeq;
      }
      state.redoStack.push({ kind: "mirror", entry: popped });
    } else if (countRedoStack(state, "local") > 0) {
      state.redoStack.push({
        kind: "blind",
        label: args.history?.redoLabel ?? "",
        targetSeq: args.history?.topRedoSeq,
        targetMutationId: args.history?.topRedoMutationId
      });
    }
    return;
  }
  if (args.transitionType === "redo") {
    const poppedIdx = findLastServerRedoIndex(state);
    if (poppedIdx !== -1) {
      const [popped] = state.redoStack.splice(poppedIdx, 1);
      if (popped.kind === "mirror") {
        if (args.history?.topUndoSeq !== undefined) {
          popped.entry.seq = args.history.topUndoSeq;
        }
        popped.entry.splitTail = undefined;
        state.confirmedUndoMirror.push(popped.entry);
      }
    }
    return;
  }

  // Remote apply or legacy_save: clear server redo entries and push computed inverseDelta
  // onto confirmedUndoMirror so live collaborator/MCP agent edits support 0 ms local Cmd+Z preview.
  clearServerRedoEntries(state);
  const forwardDeltas = [args.delta];
  const inverseDeltas = args.inverseDelta ? [args.inverseDelta] : [];
  const bytes = estimateJsonBytes(forwardDeltas) + estimateJsonBytes(inverseDeltas);

  const seq = args.history?.topUndoSeq;
  const prevTop = state.confirmedUndoMirror[state.confirmedUndoMirror.length - 1];
  if (seq !== undefined && prevTop && prevTop.seq === seq) {
    // Server coalesced this remote edit into the same undo seq.
    prevTop.mutationId = args.mutationId ?? prevTop.mutationId;
    prevTop.forwardDeltas.push(args.delta);
    if (args.inverseDelta) {
      prevTop.inverseDeltas.push(args.inverseDelta);
    }
    prevTop.bytes += bytes;
  } else {
    state.confirmedUndoMirror.push({
      seq,
      mutationId: args.mutationId,
      timestamp: state.now(),
      label: args.history?.undoLabel ?? "",
      actorInstance: args.writerInstance,
      forwardDeltas,
      inverseDeltas,
      bytes
    });
  }
  trimMirrorsToBudget(state);
}

export function rollbackMovedMirror<TDoc>(
  state: SessionState<TDoc>,
  flight: InFlightMutation
): void {
  const moved = flight.movedMirrorEntry;
  if (moved) {
    if (flight.entry.kind === "undo") {
      for (let i = state.redoStack.length - 1; i >= 0; i--) {
        const item = state.redoStack[i];
        if (item.kind === "mirror" && item.entry === moved) {
          state.redoStack.splice(i, 1);
          break;
        }
      }
      if (flight.movedSplitTail) {
        moved.splitTail = undefined;
      }
      state.confirmedUndoMirror.push(moved);
    } else if (flight.entry.kind === "redo") {
      const idx = state.confirmedUndoMirror.lastIndexOf(moved);
      if (idx !== -1) {
        state.confirmedUndoMirror.splice(idx, 1);
      }
      if (flight.movedSplitTail) {
        moved.splitTail = flight.movedSplitTail;
      }
      state.redoStack.push({ kind: "mirror", entry: moved });
    }
  } else if (flight.entry.kind === "redo" && flight.entry.blindRedoItem) {
    state.redoStack.push(flight.entry.blindRedoItem);
  }
  flight.movedMirrorEntry = undefined;
  flight.movedSplitTail = undefined;
}

export function reconcileMirrorsWithHistory<TDoc>(
  state: SessionState<TDoc>,
  history: DocumentHistorySummary
): void {
  const pendingMirrorUndoCount = state.pending.filter(
    (item) => item.kind === "undo" && item.mirrorEntry !== undefined
  ).length;
  const pendingMirrorRedoCount = state.pending.filter(
    (item) => item.kind === "redo" && item.mirrorEntry !== undefined
  ).length;
  const inFlightMirrorUndo =
    state.inFlight !== null &&
    !state.inFlight.settledByFeed &&
    state.inFlight.entry.kind === "undo" &&
    state.inFlight.movedMirrorEntry !== undefined
      ? 1
      : 0;
  const inFlightMirrorRedo =
    state.inFlight !== null &&
    !state.inFlight.settledByFeed &&
    state.inFlight.entry.kind === "redo" &&
    state.inFlight.movedMirrorEntry !== undefined
      ? 1
      : 0;

  // Trim oldest undo mirror entries whenever server history retained fewer entries.
  const maxMirrorUndo = Math.max(
    0,
    history.undoDepth - pendingMirrorUndoCount - inFlightMirrorUndo
  );
  while (state.confirmedUndoMirror.length > maxMirrorUndo) {
    state.confirmedUndoMirror.shift();
  }
  if (history.undoDepth === 0 && pendingMirrorUndoCount === 0 && inFlightMirrorUndo === 0) {
    state.confirmedUndoMirror.length = 0;
  }

  // Trim oldest server redo entries whenever server redo depth is smaller.
  const maxServerRedo = Math.max(
    0,
    history.redoDepth - pendingMirrorRedoCount - inFlightMirrorRedo
  );
  let serverRedoCount =
    countRedoStack(state, "mirror") + countRedoStack(state, "blind");
  for (let i = 0; i < state.redoStack.length && serverRedoCount > maxServerRedo; ) {
    if (state.redoStack[i].kind !== "local") {
      state.redoStack.splice(i, 1);
      serverRedoCount -= 1;
    } else {
      i += 1;
    }
  }

  // Verify top-of-stack seq/mutationId when no unconfirmed undo/redo mirrors are in flight.
  if (
    pendingMirrorUndoCount === 0 &&
    inFlightMirrorUndo === 0 &&
    state.confirmedUndoMirror.length > 0
  ) {
    const topUndo = state.confirmedUndoMirror[state.confirmedUndoMirror.length - 1];
    const seqMismatch =
      history.topUndoSeq !== undefined &&
      topUndo.seq !== undefined &&
      topUndo.seq !== history.topUndoSeq;
    const mutationMismatch =
      history.topUndoMutationId !== undefined &&
      topUndo.mutationId !== undefined &&
      topUndo.mutationId !== history.topUndoMutationId;
    if (seqMismatch || mutationMismatch) {
      state.confirmedUndoMirror.length = 0;
    }
  }

  if (
    pendingMirrorRedoCount === 0 &&
    inFlightMirrorRedo === 0 &&
    serverRedoCount > 0
  ) {
    const topRedoIdx = findLastServerRedoIndex(state);
    if (topRedoIdx !== -1) {
      const topRedo = state.redoStack[topRedoIdx];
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
          clearServerRedoEntries(state);
        }
      }
    }
  }
}
