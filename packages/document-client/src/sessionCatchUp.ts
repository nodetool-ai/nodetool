import type { DocumentChangeEvent } from "@nodetool-ai/protocol";
import { isDocumentBackendError } from "./errors.js";
import {
  canPromoteInFlight,
  resetConfirmedPreservingReplay,
  specForEntry,
  type CatchUpResult,
  type DeltaEntryWithOptionalHistory,
  type InFlightMutation,
  type SessionState
} from "./sessionState.js";
import {
  clearServerMirrors,
  emitHistoryChange,
  reconcileMirrorsWithHistory,
  reconcileSessionHistory,
  updateMirrorsOnConfirmedEntry,
  updateMirrorsOnRemoteTransition
} from "./sessionMirrors.js";
import {
  recordSettledMutationId,
  replayOptimisticStateAndEmit,
  resolveMutationIdAlias
} from "./sessionQueue.js";

export function handleSessionChangeEvent<TDoc>(
  state: SessionState<TDoc>,
  event: DocumentChangeEvent
): void {
  if (state.disposed) {
    return;
  }
  if (event.kind !== state.kind || event.id !== state.id) {
    return;
  }

  // Ephemeral advisory uiHint bypasses revision tracking.
  if (event.uiHint) {
    state.onUiHint?.({
      kind: event.kind,
      id: event.id,
      hintType: event.uiHint.hintType,
      payload: event.uiHint.payload,
      writerInstance: event.writerInstance
    });
    if (event.revision <= state.confirmedRevision && !event.delta) {
      return;
    }
  }

  // Buffer live WS events while async getDeltasSince / getSnapshot catch-up is active.
  if (state.catchUpInFlight !== null) {
    state.catchUpBuffer.push(event);
    return;
  }

  // External history-prune notification (same revision, no delta, authoritative history).
  if (
    event.revision === state.confirmedRevision &&
    !event.delta &&
    !event.deltaOmitted &&
    event.history !== undefined &&
    (event.mutationId === undefined ||
      (!state.settledMutationIds.has(event.mutationId) &&
        !state.settledMutationIds.has(resolveMutationIdAlias(state, event.mutationId))))
  ) {
    reconcileSessionHistory(state, event.history);
    return;
  }

  // Idempotently ignore already-settled self-echoes or stale revisions.
  if (
    event.revision <= state.confirmedRevision ||
    (event.mutationId !== undefined &&
      (state.settledMutationIds.has(event.mutationId) ||
        state.settledMutationIds.has(resolveMutationIdAlias(state, event.mutationId))))
  ) {
    return;
  }

  // Early WebSocket self-echo for the active inFlight RPC.
  if (
    state.inFlight !== null &&
    !state.inFlight.settledByFeed &&
    event.mutationId !== undefined &&
    resolveMutationIdAlias(state, event.mutationId) === state.inFlight.entry.mutationId &&
    event.baseRevision === state.confirmedRevision
  ) {
    settleInFlightFromFeed(state, state.inFlight, event);
    return;
  }

  // Contiguous remote delta with inline payload.
  if (
    event.baseRevision === state.confirmedRevision &&
    !event.deltaOmitted &&
    event.delta !== undefined
  ) {
    applyContiguousRemoteEvent(state, event);
    replayOptimisticStateAndEmit(state);
    emitHistoryChange(state);
    return;
  }

  // Revision gap or deltaOmitted on remote event -> single-flight catch-up.
  void runCatchUp(state);
}

function settleInFlightFromFeed<TDoc>(
  state: SessionState<TDoc>,
  flight: InFlightMutation,
  event: DocumentChangeEvent
): void {
  const omitted = event.deltaOmitted || event.delta === undefined;
  if (omitted && !canPromoteInFlight(flight.entry)) {
    // Blind undo/redo has no valid local promotion root — trigger snapshot recovery
    // instead of advancing revision on an empty promotion.
    recordSettledMutationId(state, flight.entry.mutationId);
    flight.settledByFeed = true;
    void runCatchUp(state, { forceSnapshot: true });
    return;
  }

  if (omitted) {
    state.handle.promotePostInFlightToConfirmed(specForEntry(flight.entry));
  } else if (event.delta) {
    state.handle.applyConfirmedDelta(event.delta);
  }

  state.confirmedRevision = event.revision;
  if (event.history) {
    state.confirmedHistory = { ...event.history };
  }
  recordSettledMutationId(state, flight.entry.mutationId);
  updateMirrorsOnConfirmedEntry(state, flight, event.history);
  if (event.history) {
    reconcileMirrorsWithHistory(state, state.confirmedHistory);
  }
  flight.settledByFeed = true;

  // If this was a blind undo/redo (no local preview), rebuild optimistic state so UI sees the delta.
  if (
    (flight.entry.kind === "undo" || flight.entry.kind === "redo") &&
    flight.entry.blind
  ) {
    replayOptimisticStateAndEmit(state);
  }
  emitHistoryChange(state);
}

function applyContiguousRemoteEvent<TDoc>(
  state: SessionState<TDoc>,
  event: DocumentChangeEvent
): void {
  if (!event.delta) {
    return;
  }
  const { inverseDelta } = state.handle.applyConfirmedDelta(event.delta);
  if (state.replayStartedBeforeReset) {
    state.confirmedAdvancedAfterReset = true;
  }
  state.confirmedRevision = event.revision;
  if (event.history) {
    state.confirmedHistory = { ...event.history };
  }
  if (event.mutationId) {
    recordSettledMutationId(state, event.mutationId);
  }
  updateMirrorsOnRemoteTransition(state, {
    transitionType: event.transitionType,
    mutationId: event.mutationId,
    writerInstance: event.writerInstance,
    delta: event.delta,
    inverseDelta,
    history: event.history
  });
  if (event.history) {
    reconcileMirrorsWithHistory(state, state.confirmedHistory);
  }
}

export function runCatchUp<TDoc>(
  state: SessionState<TDoc>,
  options: { readonly forceSnapshot?: boolean } = {}
): Promise<CatchUpResult> {
  if (options.forceSnapshot) {
    state.snapshotRecoveryRequested = true;
  }
  if (state.catchUpInFlight !== null) {
    return state.catchUpInFlight;
  }
  const work = executeCatchUpWithRetries(state).finally(() => {
    if (state.catchUpInFlight === work) {
      state.catchUpInFlight = null;
    }
  });
  state.catchUpInFlight = work;
  return work;
}

async function executeCatchUpWithRetries<TDoc>(
  state: SessionState<TDoc>
): Promise<CatchUpResult> {
  let attempt = 0;
  while (!state.disposed) {
    try {
      await executeCatchUp(state);
      return { ok: true };
    } catch (error) {
      const normalizedError =
        error instanceof Error ? error : new Error(String(error));
      if (state.disposed) {
        return { ok: false, error: normalizedError };
      }
      const nonRetryable =
        isDocumentBackendError(error) && error.code !== "unavailable";
      if (nonRetryable || attempt >= state.maxTransientRetries) {
        state.snapshotRecoveryRequested = false;
        if (state.replayStartedBeforeReset) {
          state.replayStartedBeforeReset = false;
          state.confirmedAdvancedAfterReset = false;
          state.handle.finishReplay();
        }
        return { ok: false, error: normalizedError };
      }
      attempt += 1;
      const delayMs = state.retryBaseDelayMs * Math.pow(2, attempt - 1);
      await new Promise<void>((resolve) => {
        state.activeCatchUpRetryTimer = state.scheduleTimer(() => {
          state.activeCatchUpRetryTimer = null;
          resolve();
        }, delayMs);
      });
    }
  }
  return { ok: false, error: new Error("OptimisticDocumentSession disposed") };
}

async function executeCatchUp<TDoc>(state: SessionState<TDoc>): Promise<void> {
  let needsAnotherPass = true;
  while (needsAnotherPass && !state.disposed) {
    needsAnotherPass = false;
    const forceSnapshot = state.snapshotRecoveryRequested;
    state.snapshotRecoveryRequested = false;

    if (forceSnapshot) {
      const snap = await state.backend.getSnapshot<TDoc>({
        userId: state.userId,
        kind: state.kind,
        id: state.id,
        scope: state.scope
      });
      if (state.disposed) {
        return;
      }
      resetConfirmedPreservingReplay(state, snap.document);
      state.confirmedRevision = snap.revision;
      state.confirmedHistory = { ...snap.history };
      clearServerMirrors(state);
    } else {
      const since = await state.backend.getDeltasSince({
        userId: state.userId,
        kind: state.kind,
        id: state.id,
        fromRevision: state.confirmedRevision,
        scope: state.scope
      });
      if (state.disposed) {
        return;
      }

      if (since.fullReloadRequired) {
        const snap = await state.backend.getSnapshot<TDoc>({
          userId: state.userId,
          kind: state.kind,
          id: state.id,
          scope: state.scope
        });
        if (state.disposed) {
          return;
        }
        resetConfirmedPreservingReplay(state, snap.document);
        state.confirmedRevision = snap.revision;
        state.confirmedHistory = { ...snap.history };
        clearServerMirrors(state);
      } else {
        const pendingEntries = since.deltas.filter(
          (entry) => entry.revision > state.confirmedRevision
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
          if (entry.revision <= state.confirmedRevision) {
            continue;
          }
          if (
            entry.deltaOmitted ||
            !entry.delta ||
            entry.baseRevision !== state.confirmedRevision
          ) {
            const snap = await state.backend.getSnapshot<TDoc>({
              userId: state.userId,
              kind: state.kind,
              id: state.id,
              scope: state.scope
            });
            if (state.disposed) {
              return;
            }
            resetConfirmedPreservingReplay(state, snap.document);
            state.confirmedRevision = snap.revision;
            state.confirmedHistory = { ...snap.history };
            clearServerMirrors(state);
            fellBackToSnapshot = true;
            break;
          }
          const { inverseDelta } = state.handle.applyConfirmedDelta(entry.delta);
          if (state.replayStartedBeforeReset) {
            state.confirmedAdvancedAfterReset = true;
          }
          state.confirmedRevision = entry.revision;
          if (entry.mutationId) {
            recordSettledMutationId(state, entry.mutationId);
            if (
              state.inFlight &&
              !state.inFlight.settledByFeed &&
              resolveMutationIdAlias(state, entry.mutationId) ===
                state.inFlight.entry.mutationId
            ) {
              state.inFlight.settledByFeed = true;
            }
          }
          if (canUpdateMirrorsAccurately) {
            // SAFETY: Delta entries may carry an optional per-transition history summary from supporting servers.
            const entryHistory =
              (entry as DeltaEntryWithOptionalHistory).history ??
              (singleFinalEntry ? since.history : undefined);
            updateMirrorsOnRemoteTransition(state, {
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
            clearServerMirrors(state);
          }
          state.confirmedRevision = Math.max(state.confirmedRevision, since.currentRevision);
          state.confirmedHistory = { ...since.history };
          reconcileMirrorsWithHistory(state, state.confirmedHistory);
        }
      }
    }

    // Drain catchUpBuffer strictly for events with revision > catchUpRevision.
    const catchUpRevision = state.confirmedRevision;
    const buffered = state.catchUpBuffer.splice(0, state.catchUpBuffer.length);
    const newer = buffered
      .filter((ev) => ev.revision > catchUpRevision)
      .sort((a, b) => a.revision - b.revision);

    for (const ev of newer) {
      if (ev.revision <= state.confirmedRevision) {
        continue;
      }
      if (
        state.inFlight &&
        !state.inFlight.settledByFeed &&
        ev.mutationId !== undefined &&
        resolveMutationIdAlias(state, ev.mutationId) === state.inFlight.entry.mutationId &&
        ev.baseRevision === state.confirmedRevision
      ) {
        const omitted = ev.deltaOmitted || ev.delta === undefined;
        if (omitted && !canPromoteInFlight(state.inFlight.entry)) {
          recordSettledMutationId(state, state.inFlight.entry.mutationId);
          state.inFlight.settledByFeed = true;
          state.snapshotRecoveryRequested = true;
          needsAnotherPass = true;
          break;
        }
        settleInFlightFromFeed(state, state.inFlight, ev);
        continue;
      }
      if (
        ev.baseRevision === state.confirmedRevision &&
        !ev.deltaOmitted &&
        ev.delta !== undefined
      ) {
        applyContiguousRemoteEvent(state, ev);
      } else {
        // Another gap or omitted delta arrived during catch-up; loop once more.
        needsAnotherPass = true;
        break;
      }
    }
    if (state.snapshotRecoveryRequested) {
      needsAnotherPass = true;
    }
  }

  if (!state.disposed) {
    replayOptimisticStateAndEmit(state);
    emitHistoryChange(state);
  }
}
