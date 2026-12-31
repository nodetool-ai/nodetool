import { create, type StoreApi, type UseBoundStore } from "zustand";
import type {
  LayerStatus,
  LayerVersion,
  LayerWorkflowBinding
} from "@nodetool-ai/image-editor";
import {
  computeLayerDependencyHash,
  type LayerDependencyHashInput
} from "../lib/dependencyHash.js";
export type { LayerWorkflowBinding };

export type RememberModel = (kind: LayerWorkflowBinding["kind"], model: { provider: string; model: string }) => void;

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
   * the editor store. Distinct from `documentId` (set the moment a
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
    response: { id: string; name: string; updatedAt: string },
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
export const createSketchSessionStore = (remember?: RememberModel): SketchSessionStoreApi =>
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
      remember?.(binding.kind, { provider: binding.provider, model: binding.model });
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
      remember?.(get().bindings[layerId]?.kind, { provider: patch.provider, model: patch.model });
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
} from "./SketchInstance.js";

