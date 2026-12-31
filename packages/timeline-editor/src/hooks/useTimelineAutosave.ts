import { useCallback, useEffect } from "react";

import {
  createDocumentSyncController,
  type DocumentSyncController
} from "@nodetool-ai/editor-kit/documentSync";
import {
  isOlderUpdatedAt,
  timelineTemporalOf,
  useTimelineStoreApi,
  type TimelineStoreState
} from "../stores/TimelineStore.js";
import {
  mergeTimelineDocuments,
  timelineConflictKey
} from "../stores/merge.js";
import { isString } from "@nodetool-ai/editor-kit/predicates";
import { requireTimelineService } from "../services.js";
import { buildTimelineDocumentPayload } from "./timelineDocumentPayload.js";
import {
  applyAcceptedTimelineConflict,
  listableTimelineConflicts,
  rebaseTimelineSnapshots,
  timelineMergeDocumentOf,
  timelineMergeDocumentOfSequence,
  timelineTypedDocumentOf,
  withHistoryPaused
} from "./timelineExternalMerge.js";

interface DocumentSnapshot {
  sequenceId: string | null;
  baseUpdatedAt: string | null;
  fps: TimelineStoreState["fps"];
  width: TimelineStoreState["width"];
  height: TimelineStoreState["height"];
  tracks: TimelineStoreState["tracks"];
  trackFolders: TimelineStoreState["trackFolders"];
  clips: TimelineStoreState["clips"];
  markers: TimelineStoreState["markers"];
  mediaTracks: TimelineStoreState["mediaTracks"];
  transcript: TimelineStoreState["transcript"];
  scriptEnabled: TimelineStoreState["scriptEnabled"];
  tempo: TimelineStoreState["tempo"];
  music: TimelineStoreState["music"];
  master: TimelineStoreState["master"];
  storyboardMaterializations: TimelineStoreState["storyboardMaterializations"];
  camera2d: TimelineStoreState["camera2d"];
  setup: NonNullable<TimelineStoreState["setup"]> | undefined;
}

const pickSnapshot = (state: TimelineStoreState): DocumentSnapshot => ({
  sequenceId: state.sequenceId,
  baseUpdatedAt: state.baseUpdatedAt,
  fps: state.fps,
  width: state.width,
  height: state.height,
  ...buildTimelineDocumentPayload(state)
});

const sameDocument = (
  a: DocumentSnapshot | null,
  b: DocumentSnapshot | null
): boolean =>
  a !== null &&
  b !== null &&
  a.sequenceId === b.sequenceId &&
  a.fps === b.fps &&
  a.width === b.width &&
  a.height === b.height &&
  a.tracks === b.tracks &&
  a.trackFolders === b.trackFolders &&
  a.clips === b.clips &&
  a.storyboardMaterializations === b.storyboardMaterializations &&
  a.markers === b.markers &&
  a.mediaTracks === b.mediaTracks &&
  a.transcript === b.transcript &&
  a.scriptEnabled === b.scriptEnabled &&
  a.tempo === b.tempo &&
  a.music === b.music &&
  a.master === b.master &&
  a.camera2d === b.camera2d &&
  a.setup === b.setup;

type TimelineStore = ReturnType<typeof useTimelineStoreApi>;

/**
 * One controller owns one loaded sequence. All completion callbacks close over
 * this writer, even if the same store reopens the same ID before a save returns.
 */
function createWriter(store: TimelineStore, initial: TimelineStoreState, debounceMs: number) {
  const { sync, services } = store;
  if (!initial.sequenceId || services.readOnly || !services.updateSequence) {
    return null;
  }

  const { sequenceId } = initial;
  const owner = Symbol(sequenceId);
  const useConflictStore = sync.conflicts;
  let latest = pickSnapshot(initial);
  let base = initial.syncedDocument;
  let lastSaved: DocumentSnapshot | null = latest;
  let closed = false;
  const isCurrent = (): boolean => !closed && store.getState().sequenceId === sequenceId;
  const isDirty = (): boolean => !sameDocument(latest, lastSaved);
  const controller: DocumentSyncController = createDocumentSyncController<DocumentSnapshot>({
    debounceMs,
    getDraft: () => latest,
    getRevision: () => latest.baseUpdatedAt,
    isDirty,
    canSave: flush => flush || timelineTemporalOf(store).isTracking,
    save: async (snapshot, revision) => {
      if (!snapshot.sequenceId) {
        return { updatedAt: revision };
      }
      const settingsChanged =
        lastSaved === null ||
        lastSaved.sequenceId !== snapshot.sequenceId ||
        lastSaved.fps !== snapshot.fps ||
        lastSaved.width !== snapshot.width ||
        lastSaved.height !== snapshot.height;
      const response = await requireTimelineService(services, "updateSequence")({
        id: snapshot.sequenceId,
        baseUpdatedAt: revision,
        editingInstance: services.editingInstance,
        ...(settingsChanged && {
          fps: snapshot.fps,
          width: snapshot.width,
          height: snapshot.height
        }),
        document: buildTimelineDocumentPayload(snapshot)
      });
      services.onPersisted?.(snapshot.sequenceId, snapshot.clips);
      const updatedAt = response.updatedAt;
      const token = isString(updatedAt) ? updatedAt : revision;
      if (!isOlderUpdatedAt(token, latest.baseUpdatedAt)) {
        const confirmed = timelineTypedDocumentOf(timelineMergeDocumentOf(snapshot));
        lastSaved = snapshot;
        // A follow-up flush after close must use this acknowledgement, even
        // when there is no longer a mounted store to receive it.
        base = confirmed;
        latest = { ...latest, baseUpdatedAt: token };
        if (isCurrent()) {
          store.getState().setBaseUpdatedAt(token, confirmed);
        }
      }
      return { updatedAt: token };
    },
    recoverCasConflict: async () => {
      const sequence = await requireTimelineService(services, "getSequence")({ id: sequenceId });
      if (isOlderUpdatedAt(sequence.updatedAt, latest.baseUpdatedAt)) {
        return;
      }
      if (!isCurrent()) {
        // A late CAS response belongs to the frozen closing draft. Never read
        // the next view's state or move its revision forward.
        const draft = timelineMergeDocumentOf(latest);
        const previous = base ?? draft;
        const server = timelineMergeDocumentOfSequence(sequence, previous);
        const { doc, nextBase } = mergeTimelineDocuments(
          previous, draft, server, undefined, { mergeWithoutOps: true }
        );
        base = timelineTypedDocumentOf(nextBase);
        latest = {
          ...latest,
          ...timelineTypedDocumentOf(doc),
          ...buildTimelineDocumentPayload(timelineTypedDocumentOf(doc)),
          baseUpdatedAt: sequence.updatedAt
        };
        return;
      }
      const before = store.getState();
      const draft = timelineMergeDocumentOf(before);
      const previous = base ?? draft;
      const server = timelineMergeDocumentOfSequence(sequence, previous);
      const { doc, conflicts, nextBase } = mergeTimelineDocuments(
        previous,
        draft,
        server,
        undefined,
        { mergeWithoutOps: true }
      );
      withHistoryPaused(store, () => {
        store
          .getState()
          .applyExternalMerge(timelineTypedDocumentOf(doc));
      });
      const rebasedTemporal = timelineTemporalOf(store);
      store.temporal.setState({
        pastStates: rebaseTimelineSnapshots(
          rebasedTemporal.pastStates,
          draft,
          doc
        ),
        futureStates: rebaseTimelineSnapshots(
          rebasedTemporal.futureStates,
          draft,
          doc
        )
      });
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
                (candidate) => candidate.unit.id === unitId
              );
              if (!conflict) return;
              applyAcceptedTimelineConflict(store.getState(), conflict);
            },
            onDiscard: () => {}
          }
        );
    },
    isCasConflict: (error) =>
      error instanceof Error && /modified since last (read|load)/i.test(error.message),
    onStatus: (status) => {
      services.publishDraft?.(sequenceId, status, owner);
      if (status === "error") {
        services.notify?.notify({
          message: "Timeline autosave failed. Your last edit may be unsaved.",
          severity: "warning",
          dedupeKey: "timeline-autosave-failed",
          replaceExisting: true
        });
      }
    }
  });

  let pendingMigration: DocumentSnapshot | null = null;
  function migrate(): boolean {
    if (!sync.transcriptMigrated) {
      return false;
    }
    sync.transcriptMigrated = false;
    // Persist the legacy transcript only once the view survives mount.
    // StrictMode immediately disposes its first writer before this microtask.
    lastSaved = null;
    const loaded = latest;
    pendingMigration = loaded;
    void Promise.resolve().then(() => {
      if (pendingMigration !== loaded || closed) {
        return;
      }
      pendingMigration = null;
      if (isDirty() && !controller.isSaving()) {
        controller.markDirty();
      }
    });
    return true;
  }

  migrate();
  return {
    isDirty,
    changed(state: TimelineStoreState): void {
      const snapshot = pickSnapshot(state);
      const changed = !sameDocument(snapshot, latest);
      // A load swaps the document and token together. Advancing just the token
      // is an acknowledgement, which can arrive after more edits.
      const replaced = changed && state.baseUpdatedAt !== latest.baseUpdatedAt;
      latest = snapshot;
      base = state.syncedDocument;
      if (migrate() || !changed) {
        return;
      }
      if (replaced || (state.liveSession && !state.liveSession.isDisposed())) {
        lastSaved = snapshot;
        if (!controller.isSaving()) {
          services.publishDraft?.(sequenceId, "reloaded", owner);
        }
        return;
      }
      if (!isDirty() && !controller.isSaving()) {
        services.publishDraft?.(sequenceId, "saved", owner);
        return;
      }
      controller.markDirty();
    },
    async save(): Promise<import("../services.js").TimelineSaveResult> {
      const result = await controller.flush();
      if (!result.ok) {
        return result;
      }
      return {
        ok: true, updatedAt: result.updatedAt,
        sent: lastSaved ? timelineTypedDocumentOf(timelineMergeDocumentOf(lastSaved)) : null
      };
    },
    close(): void {
      closed = true;
      if (sameDocument(latest, pendingMigration) && !controller.isSaving()) {
        lastSaved = latest;
      }
      controller.dispose();
    }
  };
}

export function useTimelineAutosave(
  options: { debounceMs?: number } = {}
): UseTimelineAutosaveResult {
  const store = useTimelineStoreApi();
  const debounceMs = options.debounceMs ?? 750;
  const flush = useCallback(async (): Promise<TimelineAutosaveFlushResult> => {
    const id = store.getState().sequenceId;
    if (!id) {
      return { ok: true, updatedAt: null };
    }
    return store.sync.save?.(id) ?? { ok: false, error: "Timeline autosave is not ready." };
  }, [store]);

  useEffect(() => {
    if (store.services.readOnly) {
      return;
    }
    const { sync } = store;
    let writer = createWriter(store, store.getState(), debounceMs);
    function currentLive(id: string) {
      const { liveSession } = store.getState();
      return liveSession?.sequenceId === id && !liveSession.isDisposed() ? liveSession : null;
    }
    sync.isDirty = id => store.getState().sequenceId === id &&
      (currentLive(id)?.hasPendingMutations() ?? writer?.isDirty() ?? false);
    sync.save = id => {
      if (store.getState().sequenceId !== id) {
        return null;
      }
      const live = currentLive(id);
      if (!live) {
        return writer?.save() ?? null;
      }
      return live.flush().then(
        () => ({ ok: true, updatedAt: store.getState().sequenceId === id ? store.getState().baseUpdatedAt : null, sent: null }),
        (error: unknown) => ({ ok: false, error: error instanceof Error ? error.message : "Could not save this timeline." })
      );
    };
    const unsubscribe = store.subscribe((state, previous) => {
      if (state.sequenceId !== previous.sequenceId) {
        writer?.close();
        writer = createWriter(store, state, debounceMs);
      } else {
        writer?.changed(state);
      }
    });
    return () => {
      unsubscribe();
      sync.isDirty = () => false;
      sync.save = undefined;
      writer?.close();
    };
  }, [debounceMs, store]);

  return { flush };
}

export type TimelineAutosaveFlushResult =
  | { ok: true; updatedAt: string | null }
  | { ok: false; error: string };

export interface UseTimelineAutosaveResult {
  flush: () => Promise<TimelineAutosaveFlushResult>;
}

export default useTimelineAutosave;
