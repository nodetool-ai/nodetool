import { useEffect, useEffectEvent } from "react";
import { useHost } from "@nodetool-ai/editor-kit/host";
import { structuralEqual } from "@nodetool-ai/editor-kit/documentMerge";
import type { CoreHost } from "@nodetool-ai/editor-kit/ports";

import {
  useTimelineStoreApi,
  timelineTemporalOf
} from "../stores/TimelineStore.js";
import {
  createTimelineLiveSession,
  timelineStateToLiveDocument
} from "../stores/timelineLiveSession.js";
import {
  rebaseTimelineSnapshots,
  timelineMergeDocumentOf,
  withHistoryPaused
} from "./timelineExternalMerge.js";

import {
  applyTimelineSequenceToStore,
  clearTimelineSequence,
  storeSequenceOf,
  type WireSequence
} from "../timelineSnapshot.js";

export {
  applyTimelineSequenceToStore,
  type WireSequence
} from "../timelineSnapshot.js";

export interface UseLoadTimelineIntoStoreOptions {
  /** Set to false for a detached draft or a player with no live subscription. */
  readonly live?: boolean;
  readonly onLiveError?: (error: Error) => void;
}

type TimelineStoreApi = ReturnType<typeof useTimelineStoreApi>;

export function attachTimelineLiveSession(
  store: TimelineStoreApi,
  sequenceId: string,
  host: CoreHost,
  onError?: (error: Error) => void
): () => void {
  const state = store.getState();
  if (
    sequenceId.length === 0 ||
    state.sequenceId !== sequenceId ||
    typeof state.attachLiveSession !== "function"
  ) {
    return () => {};
  }
  const existing = state.liveSession;
  if (
    existing &&
    !existing.isDisposed() &&
    existing.sequenceId === sequenceId
  ) {
    return () => {};
  }
  const needsLiveWriter =
    !store.services.updateSequence &&
    !host.readOnly &&
    !store.services.readOnly;
  let cancelled = false;
  let attached = false;
  function start(baseline: typeof state) {
    const session = createTimelineLiveSession({
      sequenceId,
      initialDocument: timelineStateToLiveDocument(baseline),
      documents: host.documents,
      editingInstance: store.services.editingInstance,
      userId: host.userId,
      readOnly: host.readOnly || store.services.readOnly,
      onReadOnlyAttempt: store.services.onReadOnlyAttempt,
      onConflict(notice) {
        host.notify.notify({ severity: "warning", message: notice.message });
      },
      onReconcileError(error) {
        host.notify.reportError(
          error instanceof Error ? error : new Error(String(error)),
          "timeline-reconcile"
        );
      },
      fetchInitialSnapshot: true,
      onDelta: (delta) => {
        const cur = store.getState();
        if (cur.liveSession === session && cur.sequenceId === sequenceId) {
          cur.applyLiveDelta(delta);
        }
      },
      onSnapshotReset: (doc, revision) => {
        const cur = store.getState();
        if (
          cur.liveSession === session &&
          cur.sequenceId === sequenceId &&
          !store.sync.isDirty(sequenceId)
        ) {
          cur.applyLiveSnapshot(doc, revision);
        }
      },
      onHistoryChange: (history) => {
        const cur = store.getState();
        if (cur.liveSession === session && cur.sequenceId === sequenceId) {
          cur.setLiveHistory(history);
        }
      },
      onRevisionChange: (revision) => {
        const cur = store.getState();
        if (cur.liveSession === session && cur.sequenceId === sequenceId) {
          cur.setLiveRevision(revision);
        }
      }
    });
    return session;
  }

  let session = start(state);
  async function attach(
    baseline: typeof state,
    allowRefresh: boolean
  ): Promise<void> {
    await session.ready;
    const cur = store.getState();
    if (cancelled || session.isDisposed() || cur.sequenceId !== sequenceId) {
      session.dispose();
      return;
    }
    // With no draft writer isDirty() cannot see programmatic edits made
    // while the editor is waiting for its initial revision.
    const dirty =
      store.sync.isDirty(sequenceId) ||
      (needsLiveWriter &&
        cur.syncedDocument &&
        !structuralEqual(
          timelineMergeDocumentOf(cur),
          timelineMergeDocumentOf(cur.syncedDocument)
        ));
    if (cur.baseUpdatedAt !== baseline.baseUpdatedAt || dirty) {
      session.dispose();
      // An acknowledged draft save also advances the token. Leave that
      // writer and its undo history in place.
      if (!needsLiveWriter) {
        return;
      }
      if (dirty) {
        throw new Error(
          "The timeline has unsaved changes. Live editing could not start."
        );
      }
      if (!allowRefresh) {
        throw new Error(
          "The timeline changed again while opening. Reopen it to load the latest version."
        );
      }
      // A clean external reload beat the initial read. Subscribe before
      // reading again so writes during the refresh still reach this view.
      session = start(cur);
      return attach(cur, false);
    }
    cur.attachLiveSession(session);
    attached = true;
    const snapshot = session.getConfirmedDoc();
    if (snapshot) {
      cur.applyLiveSnapshot(snapshot, session.getConfirmedRevision());
    }
  }
  void attach(state, true).catch((reason: unknown) => {
    session.dispose();
    if (!cancelled && store.getState().sequenceId === sequenceId) {
      const error =
        reason instanceof Error ? reason : new Error(String(reason));
      host.notify.reportError(error, "timeline-session");
      onError?.(error);
    }
  });
  return () => {
    cancelled = true;
    if (store.getState().liveSession === session) {
      store.getState().detachLiveSession();
    } else if (!attached) {
      // Once attached the store owns teardown. Clearing the previous
      // sequence can already be flushing the rest of its edit queue.
      session.dispose();
    }
  };
}

/**
 * Take an externally written copy of the open sequence while the editor has
 * no unsaved edits, keeping the undo history.
 *
 * The load runs with recording paused, so it adds no undo entry, and every
 * past and future snapshot is rebased onto the adopted document the way an
 * external merge rebases them (ADR 0001). Undo then steps back through the
 * user's own edits without removing the external change. `loadSequence`
 * re-baselines autosave exactly as a first load does.
 */
export function adoptExternalTimelineSequence(
  store: TimelineStoreApi,
  sequence: WireSequence
): void {
  const before = timelineMergeDocumentOf(store.getState());
  withHistoryPaused(store, () => {
    store.getState().loadSequence(storeSequenceOf(sequence));
  });
  const after = timelineMergeDocumentOf(store.getState());
  const temporal = timelineTemporalOf(store);
  store.temporal.setState({
    pastStates: rebaseTimelineSnapshots(temporal.pastStates, before, after),
    futureStates: rebaseTimelineSnapshots(temporal.futureStates, before, after)
  });
}

/** Load each sequence once and release its session when the view changes. */
export function useLoadTimelineIntoStore(
  sequence: WireSequence | undefined | null,
  options: UseLoadTimelineIntoStoreOptions = {}
): void {
  const store = useTimelineStoreApi();
  const host = useHost();
  const enableLive = options.live !== false;
  const { onLiveError } = options;

  const sequenceId = sequence?.id ?? null;

  // Read the latest query value once per document. Background refetches can
  // produce new objects for the same ID while the user has unsaved edits.
  const load = useEffectEvent(() => {
    if (sequence) {
      applyTimelineSequenceToStore(store, sequence);
    }
  });

  useEffect(() => {
    // A caller can supply a preloaded instance, even one used by another host.
    clearTimelineSequence(store);
    load();
    return () => clearTimelineSequence(store);
  }, [store, host, sequenceId]);

  useEffect(() => {
    if (!sequenceId || !enableLive) {
      return;
    }
    return attachTimelineLiveSession(store, sequenceId, host, onLiveError);
  }, [sequenceId, store, enableLive, host, onLiveError]);
}
