import { useEffect, useMemo, useRef } from "react";
import type { DocumentOp } from "@nodetool-ai/protocol";
import type { sketch } from "@nodetool-ai/protocol/api-schemas";
import type { SketchDocument, SketchTool } from "@nodetool-ai/sketch-editor/model";
import {
  type LayerWorkflowBinding, type SketchStore, type SketchInstance, type SketchMergeDoc, type PersistedSketchEditorState,
  type SketchPersistenceSnapshot, mergeSketchDocuments, sketchExternalLayerOwnership, rebaselineHistoryForMerge,
  externalizeOversizedBitmaps, buildSnapshot, computeImageDocumentHash, fromPersistedSketchEditorState,
  MAX_PERSISTED_IMAGE_DOCUMENT_BYTES, SKETCH_DOCUMENT_AUTOSAVE_DEBOUNCE_MS, toPersistedSketchEditorState
} from "@nodetool-ai/sketch-editor/session";
import { useSketchInstance } from "./SketchInstance";
import { getWebEditorHost } from "../../webEditorHost";
import { trpc, trpcClient } from "../../../trpc/client";
import { useNotificationStore } from "../../../stores/NotificationStore";
import { createDocumentSyncController, registerDocumentSync, type DocumentSyncController } from "../../../stores/documentSync";
import { reportDocumentConflicts } from "../../../stores/documentConflictReporter";
import type { MergeConflict } from "../../../stores/documentMerge";
import { isGuestPage } from "../../../lib/guestSession";

export type { LayerWorkflowBinding, SketchSessionState, SketchSessionStoreApi } from "@nodetool-ai/sketch-editor/session";
export { createSketchSessionStore } from "@nodetool-ai/sketch-editor/session";
export { useSketchSessionStore, useSketchSessionStoreApi, useLayerBinding } from "./SketchInstance";
type ImageDocumentData = sketch.ImageDocumentData;
type SketchDocumentResponse = Awaited<ReturnType<typeof trpcClient.sketch.get.query>>;
type SketchSaveResult = Pick<SketchDocumentResponse, "updatedAt">;

export function isSketchCasConflictMessage(message: string): boolean {
  return /modified since last read|modified concurrently/i.test(message);
}

async function saveSnapshot(
  instance: SketchInstance,
  documentId: string,
  name: string,
  revisionOverride?: string,
  onSaved?: (response: SketchDocumentResponse) => void,
  uploadedRefs = new Map<string, string>()
): Promise<SketchSaveResult> {
  const session = instance.session;
  const layerBindings = Object.values(session.getState().bindings);
  const snapshot = buildSnapshot(instance.editor);
  const sketch = toPersistedSketchEditorState(snapshot);
  const prepared = await externalizeOversizedBitmaps(
    isGuestPage() ? null : getWebEditorHost().media, sketch, layerBindings, uploadedRefs
  );
  const nextHash = computeImageDocumentHash(prepared.sketch, layerBindings);
  const store = session.getState();
  if (nextHash === store.lastServerHash) {
    return { updatedAt: store.baseUpdatedAt ?? "" };
  }

  if (prepared.byteLength > MAX_PERSISTED_IMAGE_DOCUMENT_BYTES) {
    session.getState().markSaveFailed(false);
    useNotificationStore.getState().addNotification({
      content:
        "Sketch autosave was skipped because the sketch data, including undo history, still exceeds 10 MB.",
      type: "warning",
      alert: false,
      dedupeKey: `sketch-autosave-too-large:${documentId}`,
      replaceExisting: true
    });
    return { updatedAt: store.baseUpdatedAt ?? "" };
  }

  if (prepared.externalizedLayerIds.length > 0) {
    useNotificationStore.getState().addNotification({
      content:
        "Large sketch layer data was externalized to assets so the document can be saved safely.",
      type: "warning",
      alert: false,
      dedupeKey: `sketch-externalized:${documentId}`,
      replaceExisting: true
    });
  }

  session.getState().markSaving();

  const response = await trpcClient.sketch.update.mutate({
      id: documentId,
      name: session.getState().name || name,
      width: prepared.sketch.canvas.width,
      height: prepared.sketch.canvas.height,
      backgroundColor: prepared.sketch.canvas.backgroundColor,
      baseUpdatedAt: revisionOverride ?? store.baseUpdatedAt ?? undefined,
      document: {
        // The editor's `SketchDocument` and the wire schema describe one
        // payload with incompatible types: closed interfaces here
        // (`ToolSettings`, `LayerStructureSnapshot`), open `z.record` shapes
        // there. Neither is assignable to the other in either direction.
        sketch: prepared.sketch as unknown as ImageDocumentData["sketch"],
        layerBindings
      }
    });
    session.getState().markSaved(response.updatedAt, nextHash, {
      sketch: prepared.sketch as unknown as Record<string, unknown>,
      layerBindings
    });
    // Mirror the freshly-saved document into the trpc query cache so a
    // remount of `SketchEditorPage` doesn't hydrate from a pre-edit cached
    // payload. Without this the page query (`staleTime: Infinity`,
    // `refetchOnMount: false`) returns the snapshot fetched on first load,
    // so any edits saved during the session vanish on revisit until gcTime
    // expires.
    onSaved?.(response);
    return { updatedAt: response.updatedAt };
}

export async function saveSketchDocument(
  instance: SketchInstance,
  onSaved?: (response: SketchDocumentResponse) => void
): Promise<void> {
  const store = instance.session.getState();
  if (!store.documentId) {
    return;
  }
  if (instance.live) {
    await instance.live.checkpoint();
    return;
  }
  if (instance.documentSync.current) {
    await instance.documentSync.current.flush();
    return;
  }
    await saveSnapshot(instance, store.documentId, store.name, undefined, onSaved);
}

/** Persist a rename. Sets session.name first so a concurrent autosave cannot clobber it. */
export async function renameSketchDocument(
  instance: SketchInstance,
  name: string
): Promise<void> {
  const trimmed = name.trim();
  const store = instance.session.getState();
  if (!store.documentId || trimmed.length === 0) {
    return;
  }
  instance.session.getState().setName(trimmed);

  await instance.live?.flush();
  const persist = async () => {
    const session = instance.session.getState();
    if (!session.documentId) {
      return;
    }
    const response = await trpcClient.sketch.update.mutate({
      id: session.documentId,
      name: trimmed,
      baseUpdatedAt: session.baseUpdatedAt ?? undefined
    });
    instance.session.setState({
      baseUpdatedAt: response.updatedAt,
      saveState: "idle",
      hasConflict: false
    });
  };

  try {
    await persist();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!isSketchCasConflictMessage(message)) {
      throw error;
    }
    await persist();
  }
}

/** Autosave for a detached row with no live document session. */
export function useStandaloneSketchDocument(
  response: SketchDocumentResponse | undefined,
  enabled = true,
  /** Loads and follows the document, and saves nothing. */
  readOnly = false
): SketchPersistenceSnapshot | null {
  const instance = useSketchInstance();
  const editorStore = instance.editor;
  const sessionStore = instance.session;
  // `instance.unsavedEdits`: whether editor/binding state changed since the
  // last save attempt. Store mutations only flip this flag — the expensive
  // serialize/hash runs once inside the debounced save (`saveSnapshot`), never
  // on the mutation path. It lives on the instance so the cloud window's
  // drafts can read it.
  // Saves still waiting for the server. Kept outside the sync controller,
  // which is rebuilt whenever the cached response changes, so a save started
  // by an earlier controller still counts.
  const savesInFlightRef = useRef(new Set<Promise<unknown>>());
  const bitmapUploadsRef = useRef({ documentId: "", refs: new Map<string, string>() });
  // Keep the latest trpc utils available to the autosave callback. Reassign
  // on every render so the closure inside `saveSnapshot` sees the current
  // utils object even though it lives outside any React effect.
  const utils = trpc.useUtils();
  const utilsRef = useRef(utils);
  utilsRef.current = utils;

  const initialState = useMemo(() => {
    if (!response) {
      return null;
    }
    return fromPersistedSketchEditorState(response.document.sketch);
  }, [response]);

  useEffect(() => {
    if (!enabled || !response || !initialState) {
      sessionStore.getState().reset();
      return;
    }
    const serverHash = computeImageDocumentHash(
      toPersistedSketchEditorState(initialState),
      response.document.layerBindings ?? []
    );
    instance.unsavedEdits.current = false;
    const session = sessionStore.getState();
    session.setLoadedDocument(
      {
        id: response.id,
        name: response.name,
        updatedAt: response.updatedAt
      },
      serverHash,
      // Round-trip through the editor persist shape so the merge base
      // matches the draft. A raw server row missing layer defaults would
      // make every layer look draft-changed.
      {
        sketch: toPersistedSketchEditorState(
          initialState
        ) as unknown as Record<string, unknown>,
        layerBindings: response.document.layerBindings ?? []
      }
    );
    session.setBindings(response.document.layerBindings ?? []);
  }, [enabled, initialState, response, sessionStore, instance]);

  useEffect(() => {
    if (!enabled || !response || !initialState) {
      return;
    }

    let alive = true;
    let controller: DocumentSyncController;
    const schedule = (): void => {
      if (readOnly) return;
      instance.unsavedEdits.current = true;
      controller.markDirty();
    };
    if (bitmapUploadsRef.current.documentId !== response.id) {
      bitmapUploadsRef.current = { documentId: response.id, refs: new Map() };
    }
    const uploadedRefs = bitmapUploadsRef.current.refs;

    // Writes from outside this browser (agent doc-ops, CLI, another tab) come
    // in as `resource_change`. A clean editor re-hydrates from the server copy
    // — dropping the hydration marker is what lets the refetched document back
    // past the lifecycle gate. A dirty one merges the external change per
    // merge unit (layer, binding, canvas): draft wins, refused values land in
    // the conflict banner, and no undo entry is recorded for them (ADR 0001).
    const mergeExternal = (notice: { ops?: DocumentOp[] }): Promise<void> => {
      const session = sessionStore.getState();
      const base = session.lastSavedDocument;
      if (!base) return Promise.resolve();
      return (async () => {
        let fresh: SketchDocumentResponse;
        try {
          fresh = await trpcClient.sketch.get.query({ id: response.id });
        } catch (error) {
          console.error("Failed to fetch sketch for merge", error);
          return;
        }
        if (!alive) return;

        const persistSketch = (raw: unknown): PersistedSketchEditorState =>
          toPersistedSketchEditorState(fromPersistedSketchEditorState(raw));
        const draftSketch = toPersistedSketchEditorState(
          buildSnapshot(instance.editor)
        );
        const baseSketch = persistSketch(base.sketch);
        const serverSketch = persistSketch(fresh.document.sketch);
        const baseDoc: SketchMergeDoc = {
          layers: baseSketch.layers ?? [],
          layerBindings: base.layerBindings,
          canvas: baseSketch.canvas ?? draftSketch.canvas
        };
        const draftDoc: SketchMergeDoc = {
          layers: draftSketch.layers ?? [],
          layerBindings: Object.values(sessionStore.getState().bindings),
          canvas: draftSketch.canvas
        };
        const serverDoc: SketchMergeDoc = {
          layers: serverSketch.layers ?? [],
          layerBindings: fresh.document.layerBindings ?? [],
          canvas: serverSketch.canvas ?? draftSketch.canvas
        };

        const { doc, conflicts, nextBase } = mergeSketchDocuments(
          baseDoc,
          draftDoc,
          serverDoc,
          notice.ops
        );

        // Apply without touching undo history or selection (ADR 0001).
        // `setDocument` would reset history/selectedLayerIds, so write the
        // document directly.
        const mergedPersisted: typeof draftSketch = {
          ...draftSketch,
          layers: doc.layers as typeof draftSketch.layers,
          canvas: doc.canvas as typeof draftSketch.canvas
        };
        const restored = fromPersistedSketchEditorState(mergedPersisted);
        // Re-baseline the undo stack onto the merged document so Cmd-Z can
        // only revert the user's own edits (ADR 0001).
        const rebased = rebaselineHistoryForMerge(
          editorStore.getState().history,
          restored.document.layers,
          sketchExternalLayerOwnership(draftDoc, doc)
        );
        instance.hydrating.current = true;
        try {
          if (rebased !== editorStore.getState().history) {
            editorStore.setState({
              document: restored.document,
              history: rebased
            });
          } else {
            editorStore.setState({
              document: restored.document
            });
          }
          sessionStore.getState().setBindings(
            doc.layerBindings as LayerWorkflowBinding[]
          );
        } finally {
          instance.hydrating.current = false;
        }
        // Roll the merge base to what the server now holds, not the merged
        // draft, and advance the CAS token. The next autosave then persists
        // the merged document on top of the external write. The units the
        // draft refused keep the base they had: rolling those forward too
        // makes the refusal permanent and silent, because the next write
        // reads them as unchanged on the server and the draft wins with
        // nothing listed. The hash stays the server's — it answers "has this
        // editor drifted from the row", not "what did the merge take".
        const serverHash = computeImageDocumentHash(
          toPersistedSketchEditorState(
            fromPersistedSketchEditorState(
              fresh.document.sketch as unknown as PersistedSketchEditorState
            )
          ),
          fresh.document.layerBindings ?? []
        );
        sessionStore.getState().markSaved(fresh.updatedAt, serverHash, {
          sketch: {
            ...(serverSketch as unknown as Record<string, unknown>),
            layers: nextBase.layers,
            canvas: nextBase.canvas
          },
          layerBindings: nextBase.layerBindings as LayerWorkflowBinding[]
        });
        const replaced = conflicts.some(
          (conflict) => conflict.reason === "replaced"
        );
        if (!replaced) {
          schedule();
        }

        // Name id-less units (a whole-document replacement) by kind so the
        // banner's accept can address them.
        const listed = conflicts.map((conflict) =>
          conflict.unit.id
            ? conflict
            : { ...conflict, unit: { ...conflict.unit, id: conflict.unit.kind } }
        );
        reportDocumentConflicts(
          `imagedocument:${response.id}`,
          listed,
          {
            onAccept: (unitId) => {
              acceptConflict(unitId, fresh, listed);
            },
            onDiscard: () => {
              if (replaced) {
                schedule();
              }
            }
          }
        );
      })();
    };

    /** Take one refused external value into the draft as an undoable edit. */
    const acceptConflict = (
      unitId: string,
      fresh: SketchDocumentResponse,
      listed: MergeConflict[]
    ): void => {
      const conflict = listed.find((c) => c.unit.id === unitId);
      if (!conflict) return;

      if (conflict.reason === "replaced") {
        // Take the whole server copy: drop hydration so the refetched
        // document re-seeds the editor.
        sessionStore.getState().markSaved(fresh.updatedAt, computeImageDocumentHash(
          toPersistedSketchEditorState(
            fromPersistedSketchEditorState(fresh.document.sketch)
          ),
          fresh.document.layerBindings ?? []
        ));
        sessionStore
          .getState()
          .setBindings(fresh.document.layerBindings ?? []);
        sessionStore.getState().clearHydrated();
        void utilsRef.current.sketch.get.invalidate({ id: response.id });
        return;
      }

      if (conflict.unit.kind === "layer") {
        const layers = editorStore.getState().document.layers;
        if (conflict.external != null) {
          const incoming = conflict.external as SketchDocument["layers"][number];
          editorStore.getState().pushHistory("Accept external change");
          const exists = layers.some((l) => l.id === incoming.id);
          const nextLayers = exists
            ? layers.map((l) => (l.id === incoming.id ? incoming : l))
            : [...layers, incoming];
          editorStore.setState({
            document: { ...editorStore.getState().document, layers: nextLayers }
          });
        } else {
          editorStore.getState().pushHistory("Accept external delete");
          editorStore.getState().removeLayer(conflict.unit.id);
        }
        return;
      }
      if (conflict.unit.kind === "binding" && conflict.external != null) {
        sessionStore
          .getState()
          .upsertBinding(conflict.external as LayerWorkflowBinding);
        return;
      }
      if (conflict.unit.kind === "field" && conflict.external != null) {
        const canvas = conflict.external as SketchMergeDoc["canvas"];
        editorStore.getState().pushHistory("Accept external canvas");
        editorStore.getState().resizeCanvas(canvas.width, canvas.height);
        if (canvas.backgroundColor !== undefined) {
          editorStore.getState().setCanvasBackgroundColor(canvas.backgroundColor);
        }
      }
    };

    const unwatchDocument = registerDocumentSync("imagedocument", response.id, {
      localRevision: () => sessionStore.getState().baseUpdatedAt,
      isDirty: () =>
        instance.unsavedEdits.current ||
        controller.isSaving() ||
        savesInFlightRef.current.size > 0 ||
        sessionStore.getState().hasConflict,
      reload: () => {
        sessionStore.getState().clearHydrated();
        void utilsRef.current.sketch.get.invalidate({ id: response.id });
      },
      merge: async (notice) => {
        // A save's own change notice can arrive before its response. Wait
        // for the saves, then skip the notice if it was one of them.
        await Promise.allSettled([...savesInFlightRef.current]);
        if (!alive) return;
        if (notice.updatedAt && notice.updatedAt === sessionStore.getState().baseUpdatedAt) {
          return;
        }
        await mergeExternal(notice);
      }
    });

    controller = createDocumentSyncController<SketchPersistenceSnapshot>({
      debounceMs: SKETCH_DOCUMENT_AUTOSAVE_DEBOUNCE_MS,
      getDraft: () => buildSnapshot(editorStore),
      getRevision: () => sessionStore.getState().baseUpdatedAt,
      isDirty: () => instance.unsavedEdits.current,
      save: async (_draft, revision) => {
        instance.unsavedEdits.current = false;
        const current = sessionStore.getState();
        let saved: Awaited<ReturnType<typeof saveSnapshot>>;
        const pending = saveSnapshot(
          instance,
          current.documentId as string,
          current.name,
          revision,
          (response) =>
            utilsRef.current.sketch.get.setData({ id: response.id }, response),
          uploadedRefs
        );
        savesInFlightRef.current.add(pending);
        try {
          saved = await pending;
        } catch (error) {
          // The edits were not persisted: keep them dirty so the retry and
          // the unmount flush still save, and an external change merges
          // instead of reloading over them.
          instance.unsavedEdits.current = true;
          throw error;
        } finally {
          savesInFlightRef.current.delete(pending);
        }
        return { updatedAt: saved.updatedAt };
      },
      recoverCasConflict: async () => {
        await mergeExternal({});
      },
      isCasConflict: (error) => isSketchCasConflictMessage(String(error)),
      onStatus: (status) => {
        if (status === "error") {
          sessionStore.getState().markSaveFailed(false);
        }
      }
    });
    instance.documentSync.current = controller;

    type SelectedFields = {
      document: SketchStore["document"];
      activeTool: SketchTool;
      historyIndex: number;
      historyLength: number;
    };
    const selectPersistenceFields = (state: SketchStore): SelectedFields => ({
      document: state.document,
      activeTool: state.activeTool,
      historyIndex: state.historyIndex,
      historyLength: state.history.length
    });
    let prevSelected = selectPersistenceFields(editorStore.getState());

    const unsubscribeSketch = editorStore.subscribe((state) => {
      const nextSelected = selectPersistenceFields(state);
      if (
        nextSelected.document === prevSelected.document &&
        nextSelected.activeTool === prevSelected.activeTool &&
        nextSelected.historyIndex === prevSelected.historyIndex &&
        nextSelected.historyLength === prevSelected.historyLength
      ) {
        return;
      }
      prevSelected = nextSelected;
      if (instance.hydrating.current) {
        return;
      }
      schedule();
    });

    // Subscribe to the merged session store too — bindings live here now,
    // and a binding change still needs to trigger a save.
    let prevBindings = sessionStore.getState().bindings;
    const unsubscribeSession = sessionStore.subscribe((state) => {
      if (state.bindings === prevBindings) return;
      prevBindings = state.bindings;
      if (instance.hydrating.current) {
        return;
      }
      schedule();
    });

    return () => {
      alive = false;
      unwatchDocument();
      unsubscribeSketch();
      unsubscribeSession();
      controller.dispose();
      instance.documentSync.current = null;
    };
  }, [
    enabled,
    readOnly,
    initialState,
    response,
    editorStore,
    sessionStore,
    instance
  ]);

  return initialState;
}
