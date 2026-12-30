import type { DraftWatcher } from "@nodetool-ai/editor-kit/documentSync";
import { requireTimelineService } from "../services.js";
import type { TimelineSequenceResponse } from "@nodetool-ai/protocol/api-schemas/timeline.js";
/**
 * useTimelineExternalSync
 *
 * Keeps the open sequence current when something outside this browser writes
 * the row — an agent running headless timeline doc-ops, the CLI, another tab.
 *
 * The backend broadcasts every write as a `resource_change` carrying the new
 * `updated_at` and, when the writer attached them, the ops it was made with.
 * `documentSync` compares the token against what this editor last saved with.
 * A clean editor takes the server copy (refetch + reload the store, which
 * also re-baselines autosave, with undo history rebased rather than cleared);
 * a dirty one merges the external change per
 * merge unit — draft wins, refused values land in the conflict banner, and
 * no undo entry is recorded for work the user did not make (ADR 0001).
 */
import { useEffect } from "react";

import {
  isOlderUpdatedAt,
  timelineTemporalOf,
  useTimelineStoreApi
} from "../stores/TimelineStore.js";
import {
  mergeTimelineDocuments,
  timelineConflictKey
} from "../stores/merge.js";
import { adoptExternalTimelineSequence } from "./useLoadTimelineIntoStore.js";
import {
  applyAcceptedTimelineConflict,
  listableTimelineConflicts,
  rebaseTimelineSnapshots,
  timelineMergeDocumentOf,
  timelineMergeDocumentOfSequence,
  timelineTypedDocumentOf,
  withHistoryPaused
} from "./timelineExternalMerge.js";

export function useTimelineExternalSync(sequenceId: string | null): void {
  const store = useTimelineStoreApi();
  const { services, sync } = store;
  const { conflicts: useConflictStore } = sync;

  useEffect(() => {
    if (!sequenceId || !services.watchDraft) return;
    let mounted = true;
    const isCurrent = (): boolean => mounted && store.getState().sequenceId === sequenceId;
    const refreshLive = (): boolean => {
      const session = store.getState().liveSession;
      if (!session || session.isDisposed() || session.sequenceId !== sequenceId) {
        return false;
      }
      void session.reconcile().catch((error: unknown) => {
        if (isCurrent() && !session.isDisposed()) {
          services.notify?.reportError(error instanceof Error ? error : new Error(String(error)), "timeline-reconcile");
        }
      });
      return true;
    };
    /** Take the server copy wholesale — the clean-editor path. */
    const adopt = (
      sequence: TimelineSequenceResponse
    ): void => {
      // The store may have moved on to another sequence while the fetch was
      // in flight — loading this one over it would be the clobber the whole
      // mechanism exists to avoid.
      if (!mounted || store.getState().sequenceId !== sequenceId) return;
      // Fetches settle out of order. A copy that is not newer than the token
      // this editor already holds would replace newer work with older work.
      const held = store.getState().baseUpdatedAt;
      if (
        isOlderUpdatedAt(sequence.updatedAt, held) ||
        sequence.updatedAt === held
      ) {
        return;
      }
      services.cacheSequence?.(sequence);
      adoptExternalTimelineSequence(store, sequence);
    };
    const watcher: DraftWatcher = {
      localRevision: () => {
        const state = store.getState();
        return state.sequenceId === sequenceId ? state.baseUpdatedAt : null;
      },
      isDirty: () => sync.isDirty(sequenceId),
      reload: () => {
        if (!isCurrent() || refreshLive()) {
          return;
        }
        void (async () => {
          const sequence = await requireTimelineService(services, "getSequence")({
            id: sequenceId
          });
          if (!isCurrent() || refreshLive()) {
            return;
          }
          // A render may finish while this clean-editor reload is in flight.
          // Re-route the already-observed external change so the dirty path
          // merges it with the completed render rather than overwriting it.
          if (sync.isDirty(sequenceId)) {
            watcher.merge({ updatedAt: sequence.updatedAt });
            return;
          }
          adopt(sequence);
        })().catch((error: unknown) => {
          services.notify?.reportError(error instanceof Error ? error : new Error(String(error)), "timeline-reload");
        });
      },
      merge: (notice) => {
        if (!isCurrent() || refreshLive()) {
          return;
        }
        void (async () => {
          let sequence: TimelineSequenceResponse;
          try {
            sequence = await requireTimelineService(services, "getSequence")({ id: sequenceId });
          } catch (error) {
            console.error("Failed to fetch timeline for merge", error);
            return;
          }
          const before = store.getState();
          if (!isCurrent() || refreshLive()) {
            return;
          }

          // The user's own autosave can land while the fetch is in flight. The
          // store then holds that save's token and the just-saved document as
          // the merge base, while the copy we fetched predates the save — every
          // unit the save wrote would read as "draft equals base, server
          // differs" and the merge would hand the user's edits back to the
          // older server value. A copy that is not newer than what we already
          // hold has nothing to merge in.
          if (isOlderUpdatedAt(sequence.updatedAt, before.baseUpdatedAt)) {
            return;
          }
          if (sequence.updatedAt === before.baseUpdatedAt) return;

          // The editor may have gone clean during the fetch (the autosave
          // landed and the user stopped editing). Nothing to protect, so take
          // the server copy whole instead of merging against a stale base.
          if (!sync.isDirty(sequenceId)) {
            adopt(sequence);
            return;
          }

          const draft = timelineMergeDocumentOf(before);
          // The document as this editor last read or wrote it; without one
          // (a merge racing the initial load) the draft stands in as base.
          const base = before.syncedDocument ?? draft;
          const serverDoc = timelineMergeDocumentOfSequence(sequence, base);
          const { doc, conflicts, nextBase } = mergeTimelineDocuments(
            base,
            draft,
            serverDoc,
            notice.ops
          );

          // No history entry: merged external work never enters the undo
          // stack (ADR 0001). Reflow happens inside the action.
          withHistoryPaused(store, () => {
            store.getState().applyExternalMerge(timelineTypedDocumentOf(doc));
          });

          // External values adopted by the merge must also be reflected in
          // both undo directions. Otherwise undo restores a checkpoint from
          // before the agent write and removes the agent's clips or tracks.
          // Conflicted units are unchanged in `doc`, so their old checkpoint
          // values remain available for the user's later accept/discard choice.
          const beforeDoc = draft;
          const rebasedTemporal = timelineTemporalOf(store);
          store.temporal.setState({
            pastStates: rebaseTimelineSnapshots(
              rebasedTemporal.pastStates,
              beforeDoc,
              doc
            ),
            futureStates: rebaseTimelineSnapshots(
              rebasedTemporal.futureStates,
              beforeDoc,
              doc
            )
          });
          // The merge base for the next external change is what the SERVER
          // now holds — not the merged draft; snapshotting the draft here
          // would let a second external write clobber local clip edits —
          // except in the units the draft refused, which keep the base they
          // had. Rolling those forward too makes the refusal permanent and
          // silent: the next write reads them as unchanged on the server, so
          // the draft wins with nothing listed and the external value can
          // never be taken again.
          store
            .getState()
            .setBaseUpdatedAt(
              sequence.updatedAt,
              timelineTypedDocumentOf(nextBase)
            );

          useConflictStore
            .getState()
            .addConflicts(
              timelineConflictKey(sequenceId),
              listableTimelineConflicts(conflicts),
              {
                onAccept: (unitId) => {
                  if (!isCurrent()) { return; }
                  const key = timelineConflictKey(sequenceId);
                  const entry = useConflictStore.getState().byKey[key];
                  const conflict = entry?.conflicts.find(
                    (c) => c.unit.id === unitId
                  );
                  if (!conflict) return;
                  applyAcceptedTimelineConflict(store.getState(), conflict);
                },
                // Discard keeps the draft exactly as the merge left it, which
                // for every reason — dangling included — means changing nothing
                // and dropping the offer.
                onDiscard: () => {}
              }
            );
        })();
      }
    };
    const stop = services.watchDraft(sequenceId, watcher);
    return () => {
      mounted = false;
      stop();
    };
  }, [sequenceId, store, services, sync, useConflictStore]);
}

export default useTimelineExternalSync;
