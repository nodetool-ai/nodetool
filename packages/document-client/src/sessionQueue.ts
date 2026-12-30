import {
  DOCUMENT_MAX_BATCH_OPS,
  isString,
  type DocumentMutationOutcome,
  type DocumentOperation,
  type NodeTypeContract
} from "@nodetool-ai/protocol";
import {
  DocumentQueueLimitError,
  type OptimisticApplyResult,
  type OptimisticDocumentHandle
} from "./types.js";
import {
  MAX_MUTATION_ID_ALIASES,
  MAX_SETTLED_MUTATION_IDS,
  createDeferred,
  estimateJsonBytes,
  isUndoRedoMutation,
  resolveEntryDeferreds,
  type QueuedForwardMutation,
  type QueuedMutation,
  type SessionState
} from "./sessionState.js";
import {
  emitHistoryChange,
  pendingAndInFlightBytes,
  totalQueueBytes
} from "./sessionMirrors.js";

export function recordMutationIdAlias<TDoc>(
  state: SessionState<TDoc>,
  previousId: string,
  rotatedId: string
): void {
  if (previousId === rotatedId) {
    return;
  }
  state.mutationIdAliases.set(previousId, rotatedId);
  while (state.mutationIdAliases.size > MAX_MUTATION_ID_ALIASES) {
    const oldest = state.mutationIdAliases.keys().next().value;
    if (oldest !== undefined) {
      state.mutationIdAliases.delete(oldest);
    }
  }
}

export function resolveMutationIdAlias<TDoc>(
  state: SessionState<TDoc>,
  mutationId: string
): string {
  let current = mutationId;
  const visited = new Set<string>();
  while (state.mutationIdAliases.has(current) && !visited.has(current)) {
    visited.add(current);
    current = state.mutationIdAliases.get(current)!;
  }
  return current;
}

export function recordSettledMutationId<TDoc>(
  state: SessionState<TDoc>,
  mutationId: string
): void {
  if (state.settledMutationIds.has(mutationId)) {
    return;
  }
  state.settledMutationIds.add(mutationId);
  state.settledMutationOrder.push(mutationId);
  while (state.settledMutationOrder.length > MAX_SETTLED_MUTATION_IDS) {
    const oldest = state.settledMutationOrder.shift();
    if (oldest) {
      state.settledMutationIds.delete(oldest);
    }
  }
}

export function ensureByteBudgetForPending<TDoc>(
  state: SessionState<TDoc>,
  incomingBytes: number
): void {
  // First evict oldest confirmed mirror entries to free room within the 16 MiB shared budget.
  while (
    totalQueueBytes(state) + incomingBytes > state.maxQueueBytes &&
    (state.confirmedUndoMirror.length > 0 || state.redoStack.length > 0)
  ) {
    if (state.confirmedUndoMirror.length > 0) {
      state.confirmedUndoMirror.shift();
    } else {
      state.redoStack.shift();
    }
  }
  if (pendingAndInFlightBytes(state) + incomingBytes > state.maxQueueBytes) {
    throw new DocumentQueueLimitError(
      "queue_bytes_exceeded",
      `Optimistic pending payload exceeded ${state.maxQueueBytes} byte budget`
    );
  }
}

export function replaySingleEntry<TDoc>(
  state: SessionState<TDoc>,
  entry: QueuedMutation
): boolean {
  if (!isUndoRedoMutation(entry)) {
    const res = state.handle.applyOptimisticMutation({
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
    const res = state.handle.applyOptimisticDelta(delta);
    if (!res.ok) {
      return false;
    }
  }
  return true;
}

export function replayOptimisticStateAndEmit<TDoc>(state: SessionState<TDoc>): void {
  if (state.replayStartedBeforeReset) {
    state.replayStartedBeforeReset = false;
    if (state.confirmedAdvancedAfterReset) {
      state.confirmedAdvancedAfterReset = false;
      state.handle.resetConfirmed(state.handle.getConfirmedDoc());
    }
  } else {
    state.handle.beginReplayFromConfirmed();
  }
  const droppedMutationIds = new Set<string>();

  // 1. Replay active `inFlight` unless already folded into `confirmedDoc` via feed.
  if (state.inFlight !== null && !state.inFlight.settledByFeed) {
    const ok = replaySingleEntry(state, state.inFlight.entry);
    if (ok) {
      state.inFlight.droppedDuringReplay = false;
      state.handle.markPostInFlightRoot();
    } else {
      state.inFlight.droppedDuringReplay = true;
      droppedMutationIds.add(state.inFlight.entry.mutationId);
    }
  }

  // 2. Replay `pending` in FIFO order, dropping only genuinely conflicting ops
  //    and any queued `undo` bound to a dropped mutation.
  const surviving: QueuedMutation[] = [];
  const activeFlightForward =
    state.inFlight !== null &&
    !state.inFlight.settledByFeed &&
    !state.inFlight.droppedDuringReplay &&
    (state.inFlight.entry.kind === "op" || state.inFlight.entry.kind === "batch")
      ? state.inFlight.entry
      : null;

  for (const item of state.pending) {
    if (
      item.kind === "undo" &&
      item.targetMutationId !== undefined &&
      droppedMutationIds.has(item.targetMutationId)
    ) {
      resolveEntryDeferreds(item, null);
      state.onConflict?.({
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

    const ok = replaySingleEntry(state, item);
    if (ok) {
      surviving.push(item);
    } else {
      droppedMutationIds.add(item.mutationId);
      resolveEntryDeferreds(item, null);
      state.onConflict?.({
        mutationId: item.mutationId,
        idSeed:
          item.kind === "op" || item.kind === "batch" ? item.idSeed : undefined,
        label: item.label,
        reason: "revision_conflict",
        message: `Queued edit "${item.label || item.mutationId}" conflicted with remote changes and was dropped`
      });
    }
  }

  state.pending.length = 0;
  state.pending.push(...surviving);

  const correctiveDelta = state.handle.finishReplay();
  if (correctiveDelta) {
    state.onDelta?.(correctiveDelta);
  }
}

export function dropBoundPendingMutations<TDoc>(
  state: SessionState<TDoc>,
  targetMutationId: string
): void {
  const resolvedTarget = resolveMutationIdAlias(state, targetMutationId);
  for (let i = state.pending.length - 1; i >= 0; i--) {
    const item = state.pending[i];
    if (
      item.kind === "undo" &&
      item.targetMutationId !== undefined &&
      resolveMutationIdAlias(state, item.targetMutationId) === resolvedTarget
    ) {
      state.pending.splice(i, 1);
      resolveEntryDeferreds(item, null);
      state.onConflict?.({
        mutationId: item.mutationId,
        label: item.label,
        reason: "dropped_bound_undo",
        message: `Dropped queued undo bound to failed mutation ${targetMutationId}`
      });
    } else if (
      (item.kind === "op" || item.kind === "batch") &&
      item.pairedRedoMutationId !== undefined &&
      resolveMutationIdAlias(state, item.pairedRedoMutationId) === resolvedTarget
    ) {
      state.pending.splice(i, 1);
      resolveEntryDeferreds(item, null);
      state.onConflict?.({
        mutationId: item.mutationId,
        idSeed: item.idSeed,
        label: item.label,
        reason: "revision_conflict",
        message: `Dropped queued split-group tail paired with failed redo ${targetMutationId}`
      });
    }
  }
}

function rollbackProvisionalMutation<TDoc>(
  state: SessionState<TDoc>,
  applied: Extract<ReturnType<OptimisticDocumentHandle<TDoc>["applyOptimisticMutation"]>, { readonly ok: true }>
): void {
  if (!applied.changed) {
    return;
  }
  if (applied.inverseDelta) {
    const reverted = state.handle.applyOptimisticDelta(applied.inverseDelta);
    if (reverted.ok) {
      return;
    }
  }
  // Fallback: rebuild optimistic root from confirmedDoc + existing queue without emitting UI delta.
  state.handle.beginReplayFromConfirmed();
  if (state.inFlight !== null && !state.inFlight.settledByFeed) {
    if (replaySingleEntry(state, state.inFlight.entry)) {
      state.handle.markPostInFlightRoot();
    }
  }
  for (const item of state.pending) {
    replaySingleEntry(state, item);
  }
  state.handle.finishReplay();
}

export function enqueueForwardMutation<TDoc>(
  state: SessionState<TDoc>,
  args: {
    readonly kind: "op" | "batch";
    readonly op?: DocumentOperation;
    readonly ops?: DocumentOperation[];
    readonly label: string;
    readonly groupId?: string;
    readonly allowIndependent?: boolean;
    readonly requiresMutationId?: string;
    readonly nodeTypeContracts?: Readonly<Record<string, NodeTypeContract>>;
  },
  drain: () => void
): OptimisticApplyResult {
  const nowMs = state.now();
  const mutationId = state.generateId();
  const idSeed = mutationId;
  const resolvedRequiresMutationId =
    args.requiresMutationId !== undefined
      ? resolveMutationIdAlias(state, args.requiresMutationId)
      : undefined;

  // Check if this op can potentially coalesce into `pending` tail BEFORE checking pending count cap.
  const tail = state.pending[state.pending.length - 1];
  const canPotentiallyCoalesce =
    state.inFlight !== null &&
    tail !== undefined &&
    (tail.kind === "op" || tail.kind === "batch") &&
    isString(args.groupId) &&
    args.groupId.length > 0 &&
    tail.groupId === args.groupId &&
    nowMs - tail.timestamp <= state.coalesceWindowMs &&
    !tail.hasMintedIds &&
    args.allowIndependent === undefined &&
    resolvedRequiresMutationId === undefined &&
    tail.allowIndependent === undefined &&
    tail.requiresMutationId === undefined;

  if (!canPotentiallyCoalesce && state.pending.length >= state.maxPendingOps) {
    throw new DocumentQueueLimitError(
      "queue_full",
      `Optimistic pending queue reached limit of ${state.maxPendingOps} mutations`
    );
  }

  const opPayloadBytes = estimateJsonBytes(args.kind === "op" ? args.op : args.ops);
  if (pendingAndInFlightBytes(state) + opPayloadBytes > state.maxQueueBytes) {
    throw new DocumentQueueLimitError(
      "queue_bytes_exceeded",
      `Optimistic pending payload exceeded ${state.maxQueueBytes} byte budget`
    );
  }

  // Provisional 0 ms apply inside DocumentHandle (reversible until limits pass).
  const applied = state.handle.applyOptimisticMutation({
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

  if (!willCoalesce && state.pending.length >= state.maxPendingOps) {
    rollbackProvisionalMutation(state, applied);
    throw new DocumentQueueLimitError(
      "queue_full",
      `Optimistic pending queue reached limit of ${state.maxPendingOps} mutations`
    );
  }

  if (pendingAndInFlightBytes(state) + entryBytes > state.maxQueueBytes) {
    rollbackProvisionalMutation(state, applied);
    throw new DocumentQueueLimitError(
      "queue_bytes_exceeded",
      `Optimistic pending payload exceeded ${state.maxQueueBytes} byte budget`
    );
  }

  // All eligibility & budget checks passed — commit eviction, redo clear, UI emission, and queue entry.
  ensureByteBudgetForPending(state, entryBytes);
  state.redoStack.length = 0;

  if (applied.delta) {
    state.onDelta?.(applied.delta);
  }

  const deferred = createDeferred<DocumentMutationOutcome | null>();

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
    emitHistoryChange(state);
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

  const wasEmptyPipeline = state.inFlight === null && state.pending.length === 0;
  state.pending.push(queued);
  if (wasEmptyPipeline) {
    // Current optimistic root equals apply(confirmedDoc, queued) — mark O(1) promotion boundary.
    state.handle.markPostInFlightRoot();
  }

  emitHistoryChange(state);
  drain();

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
