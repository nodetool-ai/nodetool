import { requireTimelineService } from "../services.js";
/**
 * useTimelineSave — imperative "Save now" for the timeline editor.
 *
 * Autosave ({@link useTimelineAutosave}) covers the common case, but the Save
 * button lets the user force an immediate PATCH of the current document and see
 * explicit feedback. Reads the live snapshot straight from the TimelineStore
 * and rolls `baseUpdatedAt` forward from the response, same as autosave. The
 * document payload itself comes from the shared `buildTimelineDocumentPayload`
 * (see `timelineDocumentPayload.ts`) so this can never send a different field
 * set than autosave does.
 */
import { useCallback, useState } from "react";
import type { TimelineSetup } from "@nodetool-ai/timeline";

import {
  isOlderUpdatedAt,
  useTimelineStoreApi
} from "../stores/TimelineStore.js";
import { buildTimelineDocumentPayload } from "./timelineDocumentPayload.js";
import { isString } from "@nodetool-ai/editor-kit/predicates";

interface UseTimelineSaveResult {
  /** PATCH the current document immediately. Resolves when the save settles. */
  save: () => Promise<void>;
  isSaving: boolean;
}

/**
 * Persist the current timeline snapshot and resolve only after server
 * acknowledgement. With an editor open the write goes through its autosave
 * controller, so it queues behind an in-flight save instead of racing it. The
 * direct write is the fallback for a store no editor is autosaving.
 */
export async function persistTimelineDocument(
  store: ReturnType<typeof useTimelineStoreApi>,
  setupOverride?: TimelineSetup | null
): Promise<void> {
  const state = store.getState();
  if (!state.sequenceId) {
    throw new Error("Save the timeline before starting generation.");
  }
  if (setupOverride === undefined) {
    const live = state.liveSession;
    if (live && !live.isDisposed() && live.sequenceId === state.sequenceId) {
      await live.checkpoint({ saveType: "manual" });
      return;
    }
    const queued = store.sync.save?.(state.sequenceId);
    if (queued) {
      const result = await queued;
      if (!result.ok) throw new Error(result.error);
      return;
    }
  }
  const sent = {
    ...state,
    ...(setupOverride !== undefined && { setup: setupOverride })
  };
  const response = await requireTimelineService(store.services, "updateSequence")({
    id: state.sequenceId,
    baseUpdatedAt: state.baseUpdatedAt ?? undefined,
    editingInstance: store.services.editingInstance,
    document: buildTimelineDocumentPayload(sent)
  });
  const updatedAt = response?.updatedAt;
  if (
    isString(updatedAt) &&
    store.getState().sequenceId === state.sequenceId &&
    !isOlderUpdatedAt(updatedAt, store.getState().baseUpdatedAt)
  ) {
    store.getState().setBaseUpdatedAt(updatedAt, {
      tracks: state.tracks,
      trackFolders: state.trackFolders,
      clips: state.clips,
      markers: state.markers,
      mediaTracks: state.mediaTracks,
      transcript: state.transcript,
      scriptEnabled: state.scriptEnabled,
      fps: state.fps,
      width: state.width,
      height: state.height,
      storyboardMaterializations: state.storyboardMaterializations,
      camera2d: state.camera2d ?? null,
      tempo: sent.tempo,
      master: sent.master,
      setup: sent.setup ?? null
    });
  }
}

export function useTimelineSave(): UseTimelineSaveResult {
  const store = useTimelineStoreApi();
  const [isSaving, setIsSaving] = useState(false);

  const save = useCallback(async () => {
    const state = store.getState();
    if (!state.sequenceId) return;
    setIsSaving(true);
    try {
      await persistTimelineDocument(store);
    } catch (error) {
      console.error("Timeline save failed:", error);
      store.services.notify?.notify({
        message: "Could not save the timeline — please try again.",
        severity: "error",
        dedupeKey: "timeline-save-failed",
        replaceExisting: true
      });
    } finally {
      setIsSaving(false);
    }
  }, [store]);

  return { save, isSaving };
}
