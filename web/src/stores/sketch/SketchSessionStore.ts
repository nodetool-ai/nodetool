/**
 * SketchSessionStore
 *
 * One store that owns everything tied to the lifetime of the currently open
 * standalone sketch document:
 *
 *   1. Document metadata (`documentId`, `name`, `baseUpdatedAt`, save state).
 *   2. The per-layer `LayerWorkflowBinding` side-table plus the in-memory
 *      `extras` (input asset hashes + workflow drift token) that feed the
 *      dependency hash.
 *
 * Previously this state lived in two stores (`SketchDocumentStore` +
 * `SketchLayerBindingsStore`). They shared the same per-document lifecycle
 * and the same autosave path, so splitting them just bought us cross-store
 * race conditions — most visibly the LIFO unmount cleanup that nuked the
 * bindings before the autosave flush could read them.
 *
 * Hooks that survive a route change (in-flight WS jobs) live in
 * `SketchGenerationStore`; DOM refs live in `SketchCanvasRefStore`. The
 * editor state itself (layers, canvas, viewport, tool) stays in
 * `useSketchStore` because the in-node sketch modal shares it.
 */

import { useEffect, useMemo, useRef } from "react";
import { create, type StoreApi, type UseBoundStore } from "zustand";
import type {
  LayerStatus,
  LayerVersion,
  LayerWorkflowBinding
} from "@nodetool-ai/image-editor";
import {
  decodeSketchLayerData,
  encodeSketchLayerData,
  SERIALIZED_LAYER_DATA_PREFIX,
  type SketchLayerBounds
} from "@nodetool-ai/protocol/api-schemas/sketch.js";

import { type SketchDocument, type SketchTool } from "../../components/sketch/types";
import type { SketchStore } from "../../components/sketch/state";
import { rebaselineHistoryForMerge } from "../../components/sketch/state/slices/historySlice";
import {
  useSketchInstance,
  type SketchInstance
} from "./SketchInstance";
import { trpc, trpcClient } from "../../trpc/client";
import { useNotificationStore } from "../NotificationStore";
import {
  createDocumentSyncController,
  registerDocumentSync,
  type DocumentSyncController
} from "../documentSync";
import { reportDocumentConflicts } from "../documentConflictReporter";
import type { MergeConflict } from "../documentMerge";
import type { DocumentOp } from "@nodetool-ai/protocol";
import {
  mergeSketchDocuments,
  sketchExternalLayerOwnership,
  type SketchMergeDoc
} from "./merge";
import { useAssetStore } from "../AssetStore";
import { useLastModelStore, modelKindForBinding } from "../lastModelStore";
import {
  computeLayerDependencyHash,
  type LayerDependencyHashInput
} from "../../lib/sketch/dependencyHash";
import { isGuestPage } from "../../lib/guestSession";
import {
  computeImageDocumentHash,
  DEFAULT_SKETCH_ACTIVE_TOOL,
  fromPersistedSketchEditorState,
  getDataUrlByteLength,
  getImageDocumentByteLength,
  MAX_INLINE_LAYER_BYTES,
  MAX_PERSISTED_IMAGE_DOCUMENT_BYTES,
  SKETCH_DOCUMENT_AUTOSAVE_DEBOUNCE_MS,
  stripHistoryCanvasSnapshots,
  toPersistedSketchEditorState,
  type PersistedSketchEditorState,
  type SketchPersistenceSnapshot
} from "./persistence";

import type { sketch } from "@nodetool-ai/protocol/api-schemas";
type ImageDocumentData = sketch.ImageDocumentData;

export type { LayerWorkflowBinding };

type SketchDocumentResponse = Awaited<ReturnType<typeof trpcClient.sketch.get.query>>;
type SketchSaveResult = Pick<SketchDocumentResponse, "updatedAt">;

interface ExternalizationResult {
  sketch: PersistedSketchEditorState;
  byteLength: number;
  externalizedLayerIds: string[];
}

interface RecordGeneratedVersionInput {
  /** Newly appended version (already persisted server-side). */
  version: LayerVersion;
  /** Hash recorded against the version — becomes the new `lastGeneratedHash`. */
  dependencyHash: string;
  /** Asset id resolved from the job output. */
  assetId: string;
}

/**
 * Per-layer values that affect the dependency hash but are not part of the
 * persisted `LayerWorkflowBinding` shape on the server.
 */
interface LayerHashExtras {
  /** Sorted-but-otherwise-opaque hashes of input assets fed into the layer. */
  inputAssetHashes: string[];
  /**
   * Monotonically increasing token bumped by `markStaleForWorkflow` to
   * invalidate every binding referencing a workflow whose graph has drifted.
   */
  workflowDriftToken: number;
}

const EMPTY_EXTRAS: LayerHashExtras = {
  inputAssetHashes: [],
  workflowDriftToken: 0
};

export interface SketchSessionState {
  // ── Document metadata ────────────────────────────────────────────────
  documentId: string | null;
  /**
   * Id of the document whose content the editor has actually hydrated into
   * the global sketch store. Distinct from `documentId` (set the moment a
   * document's *metadata* loads, before the editor mounts): the lifecycle
   * hook uses this to decide whether a freshly-mounted editor still needs to
   * seed the global store, vs. a revisit where the in-memory edits should win.
   */
  hydratedDocumentId: string | null;
  name: string;
  baseUpdatedAt: string | null;
  lastServerHash: string | null;
  /**
   * The persisted document as the editor last read or wrote it — the merge
   * base for an external change into a dirty draft (ADR 0001). Set on load
   * and refreshed by every landed save.
   */
  lastSavedDocument: {
    sketch: Record<string, unknown>;
    layerBindings: LayerWorkflowBinding[];
  } | null;
  saveState: "idle" | "saving" | "error";
  hasConflict: boolean;

  // ── Bindings + hash extras ──────────────────────────────────────────
  bindings: Record<string, LayerWorkflowBinding>;
  extras: Record<string, LayerHashExtras>;

  // ── Document lifecycle ──────────────────────────────────────────────
  setLoadedDocument: (
    response: Pick<SketchDocumentResponse, "id" | "name" | "updatedAt">,
    serverHash: string,
    saved?: { sketch: Record<string, unknown>; layerBindings: LayerWorkflowBinding[] }
  ) => void;
  /** Update the in-memory document name (kept in sync with the workspace tab). */
  setName: (name: string) => void;
  /** Record that the editor has seeded the global store from this document. */
  markHydrated: (documentId: string) => void;
  /**
   * Forget that seeding, so the next `initialEditorState` re-hydrates the
   * global store. Used when the server copy has to replace the canvas —
   * a document rewritten outside this browser.
   */
  clearHydrated: () => void;
  markSaving: () => void;
  markSaved: (
    updatedAt: string,
    serverHash: string,
    saved?: { sketch: Record<string, unknown>; layerBindings: LayerWorkflowBinding[] }
  ) => void;
  markSaveFailed: (conflict: boolean) => void;
  reset: () => void;

  // ── Binding actions ─────────────────────────────────────────────────
  setBindings: (bindings: LayerWorkflowBinding[]) => void;
  upsertBinding: (binding: LayerWorkflowBinding) => void;
  removeBinding: (layerId: string) => void;
  setParamOverride: (
    layerId: string,
    inputName: string,
    value: unknown
  ) => void;
  patchBinding: (
    layerId: string,
    patch: Partial<LayerWorkflowBinding>
  ) => void;
  setSelectedOutputNodeId: (
    layerId: string,
    selectedOutputNodeId: string
  ) => void;
  setInputAssetHashes: (layerId: string, hashes: string[]) => void;
  setStatus: (layerId: string, status: LayerStatus) => void;
  recordGeneratedVersion: (
    layerId: string,
    input: RecordGeneratedVersionInput
  ) => void;
  applyInputDrift: (
    workflowId: string,
    added: Array<{ name: string; defaultValue: unknown }>,
    removed: string[]
  ) => void;
  markStaleForWorkflow: (workflowId: string) => void;
  restoreVersion: (layerId: string, versionId: string) => void;
  setLocked: (layerId: string, locked: boolean) => void;
  revert: (layerId: string) => void;
  setBindingsOutputNode: (
    workflowId: string,
    selectedOutputNodeId: string
  ) => void;
}

function isWorkflowBound(binding: LayerWorkflowBinding): boolean {
  // Legacy data with no `kind` defaults to workflow.
  return !binding.kind || binding.kind === "workflow";
}

function recomputeBinding(
  binding: LayerWorkflowBinding,
  extras: LayerHashExtras
): LayerWorkflowBinding {
  // Direct-gen bindings don't track workflow drift — their status is set
  // explicitly by the job hook and shouldn't be touched by the hash machinery.
  if (!isWorkflowBound(binding)) {
    return binding;
  }
  const hashInput: LayerDependencyHashInput = {
    workflowId: `${binding.workflowId}:${binding.selectedOutputNodeId ?? ""}:${extras.workflowDriftToken}`,
    workflowUpdatedAt: "",
    paramOverrides: binding.paramOverrides ?? {},
    inputAssetHashes: extras.inputAssetHashes
  };
  const dependencyHash = computeLayerDependencyHash(hashInput);
  const status = deriveStatus({ ...binding, dependencyHash });
  return { ...binding, dependencyHash, status };
}

function deriveStatus(binding: LayerWorkflowBinding): LayerStatus {
  if (binding.status === "queued" || binding.status === "generating") {
    return binding.status;
  }
  if (binding.status === "failed") return "failed";
  if (binding.status === "locked") return "locked";
  if (binding.status === "missing") return "missing";
  if (!binding.lastGeneratedHash) return "draft";
  if (
    binding.dependencyHash &&
    binding.dependencyHash !== binding.lastGeneratedHash
  ) {
    return "stale";
  }
  return "generated";
}

const getExtras = (
  extras: Record<string, LayerHashExtras>,
  layerId: string
): LayerHashExtras => extras[layerId] ?? EMPTY_EXTRAS;

export type SketchSessionStoreApi = UseBoundStore<
  StoreApi<SketchSessionState>
>;

/** Create an isolated session/bindings store for one sketch-editor instance. */
export const createSketchSessionStore = (): SketchSessionStoreApi =>
  create<SketchSessionState>((set, get) => ({
  // Document metadata ----------------------------------------------------
  documentId: null,
  hydratedDocumentId: null,
  name: "",
  baseUpdatedAt: null,
  lastServerHash: null,
  lastSavedDocument: null,
  saveState: "idle",
  hasConflict: false,

  // Bindings -------------------------------------------------------------
  bindings: {},
  extras: {},

  setLoadedDocument: (response, serverHash, saved) =>
    set({
      documentId: response.id,
      name: response.name,
      baseUpdatedAt: response.updatedAt,
      lastServerHash: serverHash,
      lastSavedDocument: saved ?? null,
      saveState: "idle",
      hasConflict: false
    }),
  setName: (name) => set((state) => (state.name === name ? state : { name })),
  markHydrated: (documentId) => set({ hydratedDocumentId: documentId }),
  clearHydrated: () => set({ hydratedDocumentId: null }),
  markSaving: () => set({ saveState: "saving", hasConflict: false }),
  markSaved: (updatedAt, serverHash, saved) =>
    set(
      saved
        ? {
            baseUpdatedAt: updatedAt,
            lastServerHash: serverHash,
            lastSavedDocument: saved,
            saveState: "idle",
            hasConflict: false
          }
        : {
            baseUpdatedAt: updatedAt,
            lastServerHash: serverHash,
            saveState: "idle",
            hasConflict: false
          }
    ),
  markSaveFailed: (conflict) => set({ saveState: "error", hasConflict: conflict }),
  reset: () =>
    set({
      documentId: null,
      hydratedDocumentId: null,
      name: "",
      baseUpdatedAt: null,
      lastServerHash: null,
      lastSavedDocument: null,
      saveState: "idle",
      hasConflict: false,
      bindings: {},
      extras: {}
    }),

  setBindings: (incoming) =>
    set(() => {
      // Loading bindings from the persisted document resets per-layer
      // hash extras: any in-memory drift token / asset hashes belonged to
      // the previous document.
      const nextBindings: Record<string, LayerWorkflowBinding> = {};
      const nextExtras: Record<string, LayerHashExtras> = {};
      for (const b of incoming) {
        nextExtras[b.layerId] = { ...EMPTY_EXTRAS };
        nextBindings[b.layerId] = recomputeBinding(b, nextExtras[b.layerId]);
      }
      return { bindings: nextBindings, extras: nextExtras };
    }),

  upsertBinding: (binding) => {
    set((state) => {
      const extras = getExtras(state.extras, binding.layerId);
      const nextBinding = recomputeBinding(binding, extras);
      const nextBindings = {
        ...state.bindings,
        [binding.layerId]: nextBinding
      };
      return {
        bindings: nextBindings,
        extras: state.extras[binding.layerId]
          ? state.extras
          : { ...state.extras, [binding.layerId]: { ...EMPTY_EXTRAS } }
      };
    });
    if (binding.provider && binding.model) {
      const kind = modelKindForBinding(binding.kind);
      if (kind) {
        useLastModelStore
          .getState()
          .remember(kind, { provider: binding.provider, model: binding.model });
      }
    }
  },

  removeBinding: (layerId) =>
    set((state) => {
      if (!(layerId in state.bindings)) {
        return state;
      }
      const nextBindings = { ...state.bindings };
      delete nextBindings[layerId];
      const nextExtras = { ...state.extras };
      delete nextExtras[layerId];
      return { bindings: nextBindings, extras: nextExtras };
    }),

  setParamOverride: (layerId, inputName, value) =>
    set((state) => {
      const binding = state.bindings[layerId];
      if (!binding) return state;
      const nextOverrides = {
        ...(binding.paramOverrides ?? {}),
        [inputName]: value
      };
      const updated = recomputeBinding(
        { ...binding, paramOverrides: nextOverrides },
        getExtras(state.extras, layerId)
      );
      return { bindings: { ...state.bindings, [layerId]: updated } };
    }),

  patchBinding: (layerId, patch) => {
    set((state) => {
      const binding = state.bindings[layerId];
      if (!binding) return state;
      const merged = { ...binding, ...patch };
      const updated = recomputeBinding(
        merged,
        getExtras(state.extras, layerId)
      );
      return { bindings: { ...state.bindings, [layerId]: updated } };
    });
    if (patch.provider && patch.model) {
      const kind = modelKindForBinding(get().bindings[layerId]?.kind);
      if (kind) {
        useLastModelStore
          .getState()
          .remember(kind, { provider: patch.provider, model: patch.model });
      }
    }
  },

  setSelectedOutputNodeId: (layerId, selectedOutputNodeId) =>
    set((state) => {
      const binding = state.bindings[layerId];
      if (!binding || binding.selectedOutputNodeId === selectedOutputNodeId) {
        return state;
      }
      const updated = recomputeBinding(
        { ...binding, selectedOutputNodeId },
        getExtras(state.extras, layerId)
      );
      return { bindings: { ...state.bindings, [layerId]: updated } };
    }),

  setInputAssetHashes: (layerId, hashes) =>
    set((state) => {
      const binding = state.bindings[layerId];
      if (!binding) return state;
      const prev = getExtras(state.extras, layerId);
      const nextExtras: LayerHashExtras = {
        ...prev,
        inputAssetHashes: [...hashes]
      };
      const updated = recomputeBinding(binding, nextExtras);
      return {
        bindings: { ...state.bindings, [layerId]: updated },
        extras: { ...state.extras, [layerId]: nextExtras }
      };
    }),

  setStatus: (layerId, status) =>
    set((state) => {
      const binding = state.bindings[layerId];
      if (!binding || binding.status === status) return state;
      return {
        bindings: { ...state.bindings, [layerId]: { ...binding, status } }
      };
    }),

  recordGeneratedVersion: (layerId, input) =>
    set((state) => {
      const binding = state.bindings[layerId];
      if (!binding) return state;
      const versions = [...binding.versions, input.version];
      const updated: LayerWorkflowBinding = {
        ...binding,
        versions,
        currentAssetId: input.assetId,
        lastGeneratedHash: input.dependencyHash,
        dependencyHash: input.dependencyHash,
        status: "generated"
      };
      return { bindings: { ...state.bindings, [layerId]: updated } };
    }),

  applyInputDrift: (workflowId, added, removed) =>
    set((state) => {
      let mutated = false;
      const removedSet = new Set(removed);
      const nextBindings: Record<string, LayerWorkflowBinding> = {};
      for (const [layerId, binding] of Object.entries(state.bindings)) {
        if (binding.workflowId !== workflowId) {
          nextBindings[layerId] = binding;
          continue;
        }
        const overrides = { ...(binding.paramOverrides ?? {}) };
        let touched = false;
        for (const key of Object.keys(overrides)) {
          if (removedSet.has(key)) {
            delete overrides[key];
            touched = true;
          }
        }
        for (const { name, defaultValue } of added) {
          if (!(name in overrides)) {
            overrides[name] = defaultValue;
            touched = true;
          }
        }
        if (!touched) {
          nextBindings[layerId] = binding;
          continue;
        }
        mutated = true;
        nextBindings[layerId] = recomputeBinding(
          { ...binding, paramOverrides: overrides },
          getExtras(state.extras, layerId)
        );
      }
      return mutated ? { bindings: nextBindings } : state;
    }),

  markStaleForWorkflow: (workflowId) =>
    set((state) => {
      let mutated = false;
      const nextBindings: Record<string, LayerWorkflowBinding> = {};
      const nextExtras = { ...state.extras } satisfies Record<string, LayerHashExtras>;
      for (const [layerId, binding] of Object.entries(state.bindings)) {
        if (binding.workflowId !== workflowId) {
          nextBindings[layerId] = binding;
          continue;
        }
        const prev = getExtras(state.extras, layerId);
        const bumped: LayerHashExtras = {
          ...prev,
          workflowDriftToken: prev.workflowDriftToken + 1
        };
        nextExtras[layerId] = bumped;
        nextBindings[layerId] = recomputeBinding(binding, bumped);
        mutated = true;
      }
      return mutated
        ? { bindings: nextBindings, extras: nextExtras }
        : state;
    }),

  restoreVersion: (layerId, versionId) =>
    set((state) => {
      const binding = state.bindings[layerId];
      if (!binding) return state;
      const version = binding.versions.find((v) => v.id === versionId);
      if (!version || version.status !== "success") return state;
      const restored: LayerWorkflowBinding = {
        ...binding,
        currentAssetId: version.assetId,
        paramOverrides: { ...version.paramOverridesSnapshot },
        lastGeneratedHash: version.dependencyHash
      };
      const updated = recomputeBinding(
        restored,
        getExtras(state.extras, layerId)
      );
      return { bindings: { ...state.bindings, [layerId]: updated } };
    }),

  setLocked: (layerId, locked) =>
    set((state) => {
      const binding = state.bindings[layerId];
      if (!binding) return state;
      if (locked) {
        if (binding.status === "locked") return state;
        return {
          bindings: {
            ...state.bindings,
            [layerId]: { ...binding, status: "locked" }
          }
        };
      }
      const cleared: LayerWorkflowBinding = { ...binding, status: "draft" };
      const updated = recomputeBinding(
        cleared,
        getExtras(state.extras, layerId)
      );
      return { bindings: { ...state.bindings, [layerId]: updated } };
    }),

  revert: (layerId) =>
    set((state) => {
      const binding = state.bindings[layerId];
      if (!binding) return state;
      const reverted: LayerWorkflowBinding = {
        ...binding,
        currentAssetId: undefined,
        lastGeneratedHash: undefined,
        status: "draft"
      };
      const updated = recomputeBinding(
        reverted,
        getExtras(state.extras, layerId)
      );
      return { bindings: { ...state.bindings, [layerId]: updated } };
    }),

  setBindingsOutputNode: (workflowId, selectedOutputNodeId) =>
    set((state) => {
      let mutated = false;
      const nextBindings: Record<string, LayerWorkflowBinding> = {};
      for (const [layerId, binding] of Object.entries(state.bindings)) {
        if (
          binding.workflowId !== workflowId ||
          binding.selectedOutputNodeId === selectedOutputNodeId
        ) {
          nextBindings[layerId] = binding;
          continue;
        }
        mutated = true;
        nextBindings[layerId] = recomputeBinding(
          { ...binding, selectedOutputNodeId },
          getExtras(state.extras, layerId)
        );
      }
      return mutated ? { bindings: nextBindings } : state;
    })
}));

// Context-bound hooks (the reactive `useSketchSessionStore` + `useLayerBinding`)
// are defined against the active instance in the instance module and
// re-exported here so existing imports keep resolving from this path.
export {
  useSketchSessionStore,
  useSketchSessionStoreApi,
  useLayerBinding
} from "./SketchInstance";

// ── Autosave helpers ────────────────────────────────────────────────────

function sanitizeLayerFileName(name: string, index: number): string {
  const base = name
    .trim()
    .replace(/[^a-z0-9-_]+/gi, "-")
    .replace(/^-+|-+$/g, "");
  return `${base || "layer"}-${index + 1}.png`;
}

async function dataUrlToFile(dataUrl: string, fileName: string): Promise<File> {
  const match = dataUrl.match(/^data:([^;]+);base64,/);
  const mimeType = match?.[1] ?? "image/png";
  const blob = await fetch(dataUrl).then((response) => {
    if (!response.ok) {
      throw new Error("Failed to convert layer data into an uploadable blob");
    }
    return response.blob();
  });
  return new File([blob], fileName, { type: mimeType });
}

async function externalizeOversizedBitmaps(
  sketch: PersistedSketchEditorState,
  layerBindings: LayerWorkflowBinding[],
  uploadedRefs: Map<string, string>
): Promise<ExternalizationResult> {
  const nextSketch = structuredClone(sketch);
  const externalizedLayerIds = new Set<string>();
  const inlineBytes = getImageDocumentByteLength(nextSketch, layerBindings);
  if (isGuestPage()) {
    // A guest has no library to upload to, so the bitmaps stay in the
    // document. The undo history is the part that can go when it is too large.
    const tooLarge = inlineBytes > MAX_PERSISTED_IMAGE_DOCUMENT_BYTES;
    if (tooLarge) {
      nextSketch.history = [];
      nextSketch.historyIndex = -1;
    }
    return {
      sketch: nextSketch,
      byteLength: tooLarge
        ? getImageDocumentByteLength(nextSketch, layerBindings)
        : inlineBytes,
      externalizedLayerIds: []
    };
  }
  const fitsInline = inlineBytes <= MAX_PERSISTED_IMAGE_DOCUMENT_BYTES;
  const hasUploadedBitmaps = uploadedRefs.size > 0;

  type Candidate = {
    data: string;
    image: string;
    bounds: SketchLayerBounds | undefined;
    bytes: number;
    replace: (uri: string, bounds: SketchLayerBounds | undefined) => number;
    fileName: string;
    layerId?: string;
  };

  const candidates: Candidate[] = [];
  const decodedLayers = new Map<string, ReturnType<typeof decodeSketchLayerData>>();
  const addCandidate = (
    data: string | null,
    fileName: string,
    replace: Candidate["replace"],
    layerId?: string
  ): void => {
    if (!data || (fitsInline && !hasUploadedBitmaps && data.length <= MAX_INLINE_LAYER_BYTES)) {
      return;
    }
    let image: string | null = data;
    let bounds: SketchLayerBounds | undefined;
    if (data.startsWith(SERIALIZED_LAYER_DATA_PREFIX)) {
      let decoded = decodedLayers.get(data);
      if (!decoded) {
        decoded = decodeSketchLayerData(
          data,
          nextSketch.canvas.width,
          nextSketch.canvas.height
        );
        decodedLayers.set(data, decoded);
      }
      ({ image, bounds } = decoded);
    }
    if (image?.startsWith("data:")) {
      candidates.push({
        data,
        image,
        bounds,
        bytes: getDataUrlByteLength(image),
        replace,
        fileName,
        layerId
      });
    }
  };

  nextSketch.layers.forEach((layer, index) => {
    addCandidate(
      layer.data,
      sanitizeLayerFileName(layer.name, index),
      (uri, bounds) => {
        if (bounds) {
          layer.data = encodeSketchLayerData(uri, bounds);
          return layer.data.length;
        }
        layer.data = null;
        layer.imageReference = {
          uri,
          naturalWidth: Math.max(
            1,
            layer.contentBounds?.width ?? nextSketch.canvas.width
          ),
          naturalHeight: Math.max(
            1,
            layer.contentBounds?.height ?? nextSketch.canvas.height
          ),
          objectFit: "fill"
        };
        return uri.length + 512;
      },
      layer.id
    );
  });

  nextSketch.history?.forEach((entry, entryIndex) => {
    Object.entries(entry.layerSnapshots).forEach(([layerId, snapshot]) => {
      addCandidate(snapshot, sanitizeLayerFileName(layerId, entryIndex), (uri, bounds) => {
        const replacement = bounds ? encodeSketchLayerData(uri, bounds) : uri;
        entry.layerSnapshots[layerId] = replacement;
        return replacement.length;
      });
    });
  });

  if (hasUploadedBitmaps) {
    const liveImages = new Set(candidates.map(({ image }) => image));
    for (const image of uploadedRefs.keys()) {
      if (!liveImages.has(image)) {
        uploadedRefs.delete(image);
      }
    }
  }
  candidates.sort((a, b) => b.bytes - a.bytes);

  // Serializing the whole document is O(total bytes); do it once and track the
  // running total as candidates are externalized instead of re-serializing per
  // iteration. Legacy layer replacements reserve space for the imageReference
  // object. Recheck the exact size if any bitmap was externalized.
  let totalBytes = inlineBytes;
  let replacedBitmap = false;

  for (const candidate of candidates) {
    let uri = uploadedRefs.get(candidate.image);
    if (
      !uri &&
      candidate.bytes <= MAX_INLINE_LAYER_BYTES &&
      totalBytes <= MAX_PERSISTED_IMAGE_DOCUMENT_BYTES
    ) {
      continue;
    }

    if (!uri) {
      const asset = await useAssetStore.getState().createAsset(
        await dataUrlToFile(candidate.image, candidate.fileName)
      );
      uri = `asset://${asset.id}`;
      uploadedRefs.set(candidate.image, uri);
    }

    const replacementBytes = candidate.replace(uri, candidate.bounds);
    totalBytes += replacementBytes - candidate.data.length;
    replacedBitmap = true;
    if (candidate.layerId) {
      externalizedLayerIds.add(candidate.layerId);
    }
  }

  return {
    sketch: nextSketch,
    byteLength: replacedBitmap
      ? getImageDocumentByteLength(nextSketch, layerBindings)
      : inlineBytes,
    externalizedLayerIds: [...externalizedLayerIds]
  };
}

function buildSnapshot(
  editorStore: StoreApi<SketchStore>
): SketchPersistenceSnapshot {
  const sketchState = editorStore.getState();
  return {
    // Tool settings live in their own slice. The copy inside the document is
    // only the value it was loaded with.
    document: { ...sketchState.document, toolSettings: sketchState.toolSettings },
    activeTool: sketchState.activeTool ?? DEFAULT_SKETCH_ACTIVE_TOOL,
    zoom: sketchState.zoom,
    pan: sketchState.pan,
    history: stripHistoryCanvasSnapshots(sketchState.history),
    historyIndex: sketchState.historyIndex
  };
}

/**
 * Whether a save failed on the server's optimistic-concurrency check.
 * `sketch.update` reports "modified since last read (optimistic concurrency
 * conflict)" and `sketch.patch` reports "modified concurrently".
 */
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
  const prepared = await externalizeOversizedBitmaps(sketch, layerBindings, uploadedRefs);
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
