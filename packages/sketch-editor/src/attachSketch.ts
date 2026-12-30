import type { DocumentCheckpointOutcome, DocumentHistorySummary } from "@nodetool-ai/protocol";
import type { LayerWorkflowBinding } from "@nodetool-ai/image-editor";
import { createDocumentSyncController } from "@nodetool-ai/editor-kit/documentSync";
import { createExtraDocumentLiveSession } from "@nodetool-ai/editor-kit/extras";
import type { CoreHost } from "@nodetool-ai/editor-kit/ports";
import type { MergeConflict } from "@nodetool-ai/editor-kit/documentMerge";
import { getErrorMessage, isPermanentSaveError } from "@nodetool-ai/editor-kit/saveErrors";

import { hydrateSketchStore } from "./components/state/useSketchStore.js";
import { rebaselineHistoryForMerge } from "./components/state/slices/historySlice.js";
import { createDefaultDocument, type Layer } from "./components/types/index.js";
import { resetSketchInstance, type SketchInstance } from "./stores/SketchInstance.js";
import { buildSnapshot, externalizeOversizedBitmaps } from "./stores/bitmaps.js";
import { mergeSketchDocuments, sketchExternalLayerOwnership } from "./stores/merge.js";
import {
  computeImageDocumentHash,
  fromPersistedSketchEditorState,
  MAX_PERSISTED_IMAGE_DOCUMENT_BYTES,
  SKETCH_DOCUMENT_AUTOSAVE_DEBOUNCE_MS,
  toPersistedSketchEditorState,
  type PersistedSketchEditorState
} from "./stores/persistence.js";

export interface SketchPayload {
  readonly sketch: PersistedSketchEditorState;
  readonly layerBindings: LayerWorkflowBinding[];
}

export interface SketchAttachment {
  readonly editingInstance: string;
  readonly ready: Promise<void>;
  getHistory(): DocumentHistorySummary;
  getConfirmedRevision(): number;
  getConflicts(): readonly MergeConflict[];
  resolveConflict(unitId: string, decision: "accept" | "discard"): void;
  reconcile(): Promise<void>;
  flush(): Promise<void>;
  undo(): Promise<void>;
  redo(): Promise<void>;
  checkpoint(): Promise<DocumentCheckpointOutcome>;
  dispose(): void;
}

export interface SketchAttachmentOptions {
  readonly name?: string;
  readonly updatedAt?: string;
  readonly canUpload?: boolean;
  readonly onSaved?: (doc: SketchPayload, updatedAt: string) => void;
  readonly onConflicts?: (conflicts: MergeConflict[], actions: {
    onAccept(unitId: string): void;
    onDiscard(unitId: string): void;
  }) => void;
}

function readPayload(instance: SketchInstance): SketchPayload {
  return {
    sketch: toPersistedSketchEditorState(buildSnapshot(instance.editor)),
    layerBindings: Object.values(instance.session.getState().bindings)
  };
}

function cachePayload(payload: SketchPayload) {
  return { sketch: { ...payload.sketch }, layerBindings: payload.layerBindings };
}

// A layer and its workflow binding have the same document ID. The banner
// and headless callers need distinct keys to answer both offers.
function conflictOffer(conflict: MergeConflict): MergeConflict {
  const { unit } = conflict;
  if (unit.kind !== "binding") {
    return conflict;
  }
  return { ...conflict, unit: { ...unit, id: "binding:" + unit.id } };
}

/**
 * The canvas owns transient gesture state. Each committed edit is persisted as
 * one Extras operation, including the binding table and serialized history.
 * A local bitmap upload can finish after a tab switch or a remote edit.
 */
export function attachSketch(
  instance: SketchInstance,
  host: CoreHost,
  documentId: string,
  options: SketchAttachmentOptions = {}
): SketchAttachment {
  if (instance.live) {
    throw new Error("This sketch instance already has a document.");
  }
  resetSketchInstance(instance);
  const { session, editor } = instance;
  // A pending upload belongs to the project that opened this session, even
  // if its host is switched to another project before the close flush.
  const { documents, userId, readOnly, media, notify } = host;
  const pending = new Map<string, MergeConflict>();
  const uploaded = new Map<string, string>();
  let version = 0;
  let writing = false;
  let closed = false;
  let base: SketchPayload | undefined;

  function resolveConflict(unitId: string, decision: "accept" | "discard"): void {
    const conflict = pending.get(unitId);
    if (closed || !conflict || !base) {
      return;
    }
    pending.delete(unitId);
    if (decision === "accept") {
      const { unit, external } = conflict;
      const draft = editor.getState();
      if (unit.kind === "layer") {
        draft.pushHistory("Accept external layer");
        if (external == null) {
          draft.removeLayer(unit.id);
        } else {
          const incoming = external as Layer;
          const current = draft.document.layers;
          const layers = current.some((layer) => layer.id === unit.id)
            ? current.map((layer) => layer.id === unit.id ? incoming : layer)
            : [...current, incoming];
          editor.setState({ document: { ...draft.document, layers } });
        }
      } else if (unit.kind === "binding") {
        if (external == null) {
          session.getState().removeBinding(unit.id);
        } else {
          session.getState().upsertBinding(external as LayerWorkflowBinding);
        }
      } else if (unit.kind === "field") {
        draft.pushHistory("Accept external canvas");
        editor.setState({ document: { ...draft.document, canvas: base.sketch.canvas } });
      } else if (unit.kind === "document") {
        hydrateSketchStore(editor, fromPersistedSketchEditorState(base.sketch));
        session.getState().setBindings(base.layerBindings);
      }
    }
    if (!pending.size) {
      session.setState({ hasConflict: false });
      dirty();
    }
  }

  function receive(payload: SketchPayload): void {
    if (closed || writing) {
      return;
    }
    const server = { sketch: payload.sketch, layerBindings: payload.layerBindings ?? [] };
    const previous = base;
    base = server;
    const state = session.getState();
    const saved = cachePayload(server);
    const offers: MergeConflict[] = [];
    let next = server;
    if (previous && instance.unsavedEdits.current) {
      const current = readPayload(instance);
      const project = (value: SketchPayload) => ({
        layers: value.sketch.layers, canvas: value.sketch.canvas, layerBindings: value.layerBindings
      });
      const remoteResize = server.sketch.canvas.width !== previous.sketch.canvas.width ||
        server.sketch.canvas.height !== previous.sketch.canvas.height;
      const merged = remoteResize ? {
        doc: project(current),
        conflicts: [{
          unit: { kind: "document", id: "document", label: "document" },
          external: server,
          reason: "replaced" as const
        }]
      } : mergeSketchDocuments(project(previous), project(current), project(server), undefined, {
        // Extras replaces an entire sketch with no per-layer operation list.
        // Its stream still provides both revisions for a three-way merge.
        mergeWithoutOps: true
      });
      const layers = merged.doc.layers as PersistedSketchEditorState["layers"];
      const history = rebaselineHistoryForMerge(
        editor.getState().history, layers, sketchExternalLayerOwnership(project(current), merged.doc)
      );
      next = {
        sketch: {
          ...current.sketch,
          layers, history,
          canvas: merged.doc.canvas as PersistedSketchEditorState["canvas"]
        },
        layerBindings: merged.doc.layerBindings as LayerWorkflowBinding[]
      };
      ++version;
      for (const conflict of merged.conflicts) {
        const offer = conflictOffer(conflict);
        pending.set(offer.unit.id, conflict);
        offers.push(offer);
      }
    }
    instance.hydrating.current = true;
    try {
      const snapshot = fromPersistedSketchEditorState(next.sketch);
      if (previous) {
        // Keep this canvas's tool and viewport during remote updates and undo.
        const { activeTool, pan, zoom } = editor.getState();
        hydrateSketchStore(editor, { ...snapshot, activeTool, pan, zoom });
      } else {
        hydrateSketchStore(editor, snapshot);
      }
      state.setBindings(next.layerBindings);
      state.setLoadedDocument({
        id: documentId,
        name: state.name || options.name || "",
        updatedAt: state.baseUpdatedAt ?? options.updatedAt ?? ""
      }, computeImageDocumentHash(server.sketch, server.layerBindings), saved);
      state.markHydrated(documentId);
      if (pending.size) {
        session.setState({ hasConflict: true });
      }
    } finally {
      instance.hydrating.current = false;
    }
    // A host can resolve an offer synchronously. Apply that choice to the
    // hydrated draft so a subsequent store reset cannot overwrite it.
    if (offers.length) {
      options.onConflicts?.(offers, {
        onAccept: (id) => resolveConflict(id, "accept"),
        onDiscard: (id) => resolveConflict(id, "discard")
      });
      if (pending.size) {
        notify.notify({ severity: "warning", message: "This sketch also changed elsewhere. Review the conflicting layers." });
      }
    }
  }

  const live = createExtraDocumentLiveSession<SketchPayload>({
    documents, userId, readOnly,
    kind: "image_document", documentId,
    initialDocument: { sketch: createDefaultDocument(), layerBindings: [] },
    fetchInitialSnapshot: true,
    onSnapshotReset: receive,
    onDelta: (_, doc) => receive(doc),
    onConflict: (notice) => {
      session.getState().markSaveFailed(true);
      notify.notify({ severity: "warning", message: notice.message });
    },
    onReconcileError: (error) => notify.reportError(new Error(getErrorMessage(error)), "Refresh sketch")
  });

  const sync = createDocumentSyncController({
    debounceMs: SKETCH_DOCUMENT_AUTOSAVE_DEBOUNCE_MS,
    getDraft: () => !closed && !pending.size && instance.unsavedEdits.current ? { version, ...readPayload(instance) } : null,
    getRevision: () => String(live.getConfirmedRevision()),
    isDirty: () => instance.unsavedEdits.current,
    canSave: (flush) => flush || !editor.getState().isDrawing,
    recoverCasConflict: () => live.reconcile(),
    isRetryableError: (error) => !isPermanentSaveError(error),
    async save(draft) {
      const state = session.getState();
      state.markSaving();
      try {
        const { sketch, byteLength } = await externalizeOversizedBitmaps(
          options.canUpload === false ? null : media, draft.sketch, draft.layerBindings, uploaded,
          { requireWrappedData: true }
        );
        if (closed || draft.version !== version) {
          // A change during an upload invalidates the snapshot. The next
          // serial save reuses uploaded bytes with the current metadata.
          return { updatedAt: state.baseUpdatedAt ?? "" };
        }
        if (byteLength > MAX_PERSISTED_IMAGE_DOCUMENT_BYTES) {
          throw new Error("Sketch data exceeds 10 MB even after uploading the layers.");
        }
        const payload = { sketch, layerBindings: draft.layerBindings };
        const hash = computeImageDocumentHash(sketch, payload.layerBindings);
        let updatedAt = state.baseUpdatedAt ?? "";
        if (state.lastServerHash !== hash) {
          writing = true;
          const result = live.applyOp({ op: "replaceSketch", document: payload }, { label: "Edit sketch" });
          writing = false;
          if (!result?.ok) {
            throw new Error(result?.message ?? "The sketch is no longer writable.");
          }
          const outcome = await result.settled;
          updatedAt = outcome?.updatedAt ?? updatedAt;
          if (closed) {
            return { updatedAt };
          }
          base = payload;
          options.onSaved?.(payload, updatedAt);
        }
        state.markSaved(updatedAt, hash, cachePayload(payload));
        instance.unsavedEdits.current = draft.version !== version;
        return { updatedAt };
      } catch (error) {
        writing = false;
        state.markSaveFailed(session.getState().hasConflict);
        notify.notify({ severity: "error", message: getErrorMessage(error), dedupeKey: "sketch:" + documentId });
        throw error;
      }
    }
  });

  function dirty(): void {
    if (readOnly || closed || instance.hydrating.current || !live.isReady()) {
      return;
    }
    ++version;
    instance.unsavedEdits.current = true;
    sync.markDirty();
  }
  const stopEditor = editor.subscribe((state, last) => {
    if (state.document !== last.document || state.activeTool !== last.activeTool ||
        state.history !== last.history || state.historyIndex !== last.historyIndex ||
        state.toolSettings !== last.toolSettings) {
      dirty();
    }
  });
  const stopSession = session.subscribe((state, last) => {
    if (state.bindings !== last.bindings) {
      dirty();
    }
  });

  async function flush(): Promise<void> {
    await live.ready;
    while (!closed && instance.unsavedEdits.current) {
      if (pending.size) {
        throw new Error("Resolve the conflicting sketch changes before saving.");
      }
      const result = await sync.flush();
      if (!result.ok) {
        throw new Error(result.error);
      }
    }
    await live.flush();
  }

  async function travel(direction: "undo" | "redo"): Promise<void> {
    await flush();
    const action = live[direction]();
    await action?.settled;
    await live.flush();
    const doc = live.getOptimisticDoc();
    if (doc && !closed) {
      receive(doc);
    }
  }

  const attachment: SketchAttachment = {
    editingInstance: live.editingInstance,
    ready: live.ready,
    getHistory: () => live.getHistorySummary(),
    getConfirmedRevision: () => live.getConfirmedRevision(),
    getConflicts: () => Array.from(pending.values(), conflictOffer),
    resolveConflict,
    reconcile: () => live.reconcile(),
    flush,
    undo: () => travel("undo"),
    redo: () => travel("redo"),
    async checkpoint() {
      await flush();
      return live.checkpoint({ saveType: "checkpoint" });
    },
    dispose() {
      if (closed) {
        return;
      }
      closed = true;
      stopEditor();
      stopSession();
      sync.dispose();
      live.dispose();
      pending.clear();
      uploaded.clear();
      instance.live = null;
      instance.documentSync.current = null;
    }
  };
  instance.live = attachment;
  instance.documentSync.current = sync;
  return attachment;
}
