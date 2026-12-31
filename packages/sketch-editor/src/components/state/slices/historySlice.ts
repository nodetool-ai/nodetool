/**
 * History Slice — undo/redo history management with delta snapshots.
 *
 * Delta history: each entry stores raster data only for layers that changed
 * since the previous entry, rather than full snapshots of every layer.
 * The first entry (index 0) always holds all layers as a baseline.
 *
 * Reconstruction: to get a layer's data at a given history index, walk
 * backward from that index until an entry with a snapshot for that layer
 * is found. This is O(history_length) per layer but bounded by
 * MAX_HISTORY_SIZE (30).
 */

import type { StateCreator } from "zustand";
import type { SketchStore } from "../useSketchStore.js";
import type {
  HistoryEntry,
  LayerStructureSnapshot,
  Layer,
  PushHistoryOptions,
  SketchDocument
} from "../../types/index.js";
import { MAX_HISTORY_SIZE } from "../../types/index.js";
import { selectionHasAnyPixels } from "../../selection/index.js";

/** Action label of a snapshot that records an edit a checkpoint was pushed ahead of. `historyRows` reads it. */
const UNRECORDED_TIP_ACTION = "current state";

function cloneHistoryValue<T>(value: T): T {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Resolve a layer's raster data at a given history index by walking
 * backward through delta entries to find the most recent snapshot.
 * Returns `null` if no snapshot is found (new/empty layer).
 */
function resolveLayerData(
  history: HistoryEntry[],
  upToIndex: number,
  layerId: string
): string | null {
  for (let i = upToIndex; i >= 0; i--) {
    const entry = history[i];
    if (layerId in entry.layerSnapshots) {
      return entry.layerSnapshots[layerId] ?? null;
    }
  }
  return null;
}

/**
 * Resolve the layer structure at a given history index. Selection-only
 * entries don't capture structure (`layerStructure: []`) and never change
 * it, so walk backward to the nearest entry that did capture one.
 */
function resolveLayerStructure(
  history: HistoryEntry[],
  upToIndex: number
): LayerStructureSnapshot[] {
  for (let i = upToIndex; i >= 0; i--) {
    if (history[i].layerStructure.length > 0) {
      return history[i].layerStructure;
    }
  }
  return [];
}

/**
 * Build a LayerStructureSnapshot array from current document layers.
 */
function captureLayerStructure(layers: readonly Layer[]): LayerStructureSnapshot[] {
  return layers.map((l) => ({
    id: l.id,
    name: l.name,
    type: l.type,
    visible: l.visible,
    opacity: l.opacity,
    locked: l.locked,
    alphaLock: l.alphaLock,
    blendMode: l.blendMode,
    transform: cloneHistoryValue(l.transform),
    contentBounds: cloneHistoryValue(l.contentBounds),
    exposedAsInput: l.exposedAsInput,
    exposedAsOutput: l.exposedAsOutput,
    imageReference: cloneHistoryValue(l.imageReference),
    parentId: l.parentId,
    collapsed: l.collapsed,
    segmentationMeta: cloneHistoryValue(l.segmentationMeta),
    effects: cloneHistoryValue(l.effects)
  }));
}

function captureDocumentCanvas(
  canvas: SketchDocument["canvas"]
): SketchDocument["canvas"] {
  return { ...canvas };
}

/**
 * A full snapshot of the live document, recorded as the unrecorded edit that
 * follows a pre-edit checkpoint. The caller sets `selection` and `timestamp`.
 */
function captureLiveStateEntry(
  document: SketchDocument,
  layerCanvasSnapshots: Record<string, HTMLCanvasElement | null> | undefined
): Omit<HistoryEntry, "selection" | "timestamp"> {
  const layerSnapshots: Record<string, string | null> = {};
  for (const layer of document.layers) {
    layerSnapshots[layer.id] = layer.data;
  }
  return {
    layerSnapshots,
    layerCanvasSnapshots,
    layerStructure: captureLayerStructure(document.layers),
    documentCanvas: captureDocumentCanvas(document.canvas),
    activeLayerId: document.activeLayerId,
    maskLayerId: document.maskLayerId,
    guides: document.guides ?? [],
    restoreMode: "full",
    action: UNRECORDED_TIP_ACTION
  };
}

/**
 * The history a freshly loaded document starts with: one "Open" checkpoint
 * holding the document as loaded. Without it, an edit pushed after it ran
 * (add layer, select all) would become the first entry and could never be
 * undone, because no entry would hold the state before it.
 */
export function initialHistory(
  document: SketchDocument,
  selection: HistoryEntry["selection"]
): { history: HistoryEntry[]; historyIndex: number } {
  return {
    history: [
      {
        ...captureLiveStateEntry(document, undefined),
        action: "open",
        timing: "before",
        selection,
        timestamp: Date.now()
      }
    ],
    historyIndex: 0
  };
}

/** Which layer units an external merge took out of the draft's hands. */
interface ExternalLayerOwnership {
  /** Layers the external write added or rewrote; the merged value wins. */
  changedLayerIds: ReadonlySet<string>;
  /** Layers the external write removed from the draft. */
  removedLayerIds: ReadonlySet<string>;
}

/**
 * Re-baseline the undo stack after an external merge.
 *
 * Invariant (ADR 0001): once a merge has landed, every history entry differs
 * from the merged document only in the units the *user* changed. Each entry
 * therefore carries the merged value — structure, props and bitmap — for
 * every layer the external write owns, and drops the layers it removed. No
 * undo step can then revert (and autosave away) work the editor did not do.
 * Layers the draft won are left exactly as the entry recorded them, so the
 * user's own undo, including of their own deletes, stays intact.
 */
export function rebaselineHistoryForMerge(
  history: HistoryEntry[],
  mergedLayers: readonly Layer[],
  external: ExternalLayerOwnership
): HistoryEntry[] {
  if (history.length === 0) return history;
  const { changedLayerIds, removedLayerIds } = external;
  if (changedLayerIds.size === 0 && removedLayerIds.size === 0) return history;

  const mergedById = new Map(mergedLayers.map((layer) => [layer.id, layer]));
  const mergedIndexById = new Map(
    mergedLayers.map((layer, index) => [layer.id, index])
  );
  const mergedStructureById = new Map(
    captureLayerStructure(mergedLayers).map((snapshot) => [
      snapshot.id,
      snapshot
    ])
  );

  let historyChanged = false;
  const next = history.map((entry) => {
    let entryChanged = false;

    const layerSnapshots = { ...entry.layerSnapshots };
    for (const id of changedLayerIds) {
      const data = mergedById.get(id)?.data ?? null;
      if (!(id in layerSnapshots) || layerSnapshots[id] !== data) {
        layerSnapshots[id] = data;
        entryChanged = true;
      }
    }
    for (const id of removedLayerIds) {
      if (id in layerSnapshots) {
        delete layerSnapshots[id];
        entryChanged = true;
      }
    }

    // A runtime canvas snapshot outranks the data URL on restore, so a stale
    // one would re-paint the pre-merge bitmap.
    let layerCanvasSnapshots = entry.layerCanvasSnapshots;
    if (layerCanvasSnapshots) {
      const stale = Object.keys(layerCanvasSnapshots).filter(
        (id) => changedLayerIds.has(id) || removedLayerIds.has(id)
      );
      if (stale.length > 0) {
        const kept = { ...layerCanvasSnapshots };
        for (const id of stale) delete kept[id];
        layerCanvasSnapshots = kept;
        entryChanged = true;
      }
    }

    // Selection-only entries capture no structure and never change it; they
    // resolve theirs from an earlier entry, which this pass already fixed.
    let layerStructure = entry.layerStructure;
    if (layerStructure.length > 0) {
      const rebased: LayerStructureSnapshot[] = [];
      for (const snapshot of layerStructure) {
        if (removedLayerIds.has(snapshot.id)) continue;
        rebased.push(
          changedLayerIds.has(snapshot.id)
            ? mergedStructureById.get(snapshot.id) ?? snapshot
            : snapshot
        );
      }
      const present = new Set(rebased.map((snapshot) => snapshot.id));
      for (const layer of mergedLayers) {
        if (present.has(layer.id) || !changedLayerIds.has(layer.id)) continue;
        const snapshot = mergedStructureById.get(layer.id);
        if (!snapshot) continue;
        // Externally added: place it where the merged document holds it,
        // not at the bottom of the stack.
        const at = Math.min(
          mergedIndexById.get(layer.id) ?? rebased.length,
          rebased.length
        );
        rebased.splice(at, 0, snapshot);
      }
      if (
        rebased.length !== layerStructure.length ||
        rebased.some((snapshot, i) => snapshot !== layerStructure[i])
      ) {
        layerStructure = rebased;
        entryChanged = true;
      }
    }

    if (!entryChanged) return entry;
    historyChanged = true;
    return { ...entry, layerSnapshots, layerCanvasSnapshots, layerStructure };
  });

  return historyChanged ? next : history;
}

/**
 * Serialize layer structure for equality comparison without cloning.
 * JSON.stringify only reads its input, so the per-layer `structuredClone`
 * that `captureLayerStructure` performs (needed for snapshot immutability)
 * is pure overhead on the compare path. Both sides of a comparison must go
 * through this same mapper so key order is identical.
 */
function serializeStructureForCompare(
  layers: readonly Layer[] | readonly LayerStructureSnapshot[]
): string {
  return JSON.stringify(
    layers.map((l) => ({
      id: l.id,
      name: l.name,
      type: l.type,
      visible: l.visible,
      opacity: l.opacity,
      locked: l.locked,
      alphaLock: l.alphaLock,
      blendMode: l.blendMode,
      transform: l.transform,
      contentBounds: l.contentBounds,
      exposedAsInput: l.exposedAsInput,
      exposedAsOutput: l.exposedAsOutput,
      imageReference: l.imageReference,
      parentId: l.parentId,
      collapsed: l.collapsed,
      segmentationMeta: l.segmentationMeta,
      effects: l.effects
    }))
  );
}

/**
 * Whether the live document is *ahead* of the snapshot stored at `index` —
 * i.e. there are uncommitted edits since that checkpoint.
 *
 * `pushHistory` is called with two conventions across the editor:
 *  - push-after-mutate (layer ops): the entry already reflects the live state.
 *  - push-before-mutate (strokes, transforms): the entry holds the *pre*-edit
 *    state and the live document is one edit ahead.
 *
 * `undo` uses this to decide whether it must first append a "current state"
 * tip entry (so redo can return to the uncommitted edit) and step back from
 * that tip, versus simply stepping back one checkpoint. Comparing the actual
 * state — not a convention flag — keeps undo correct regardless of how the
 * caller pushed. Short-circuits on the first difference; the common stroke
 * case is caught immediately by the layer-data check.
 */
function isLiveStateAhead(
  document: SketchDocument,
  history: HistoryEntry[],
  index: number
): boolean {
  const entry = history[index];
  const canvas = document.canvas;
  const ec = entry.documentCanvas;
  if (
    ec &&
    (canvas.width !== ec.width ||
      canvas.height !== ec.height ||
      canvas.backgroundColor !== ec.backgroundColor)
  ) {
    return true;
  }
  if (document.activeLayerId !== entry.activeLayerId) {
    return true;
  }
  if ((document.maskLayerId ?? null) !== (entry.maskLayerId ?? null)) {
    return true;
  }

  // Raster data — the common case for strokes/fills/paste.
  for (const layer of document.layers) {
    const stored = resolveLayerData(history, index, layer.id);
    if ((layer.data ?? null) !== (stored ?? null)) {
      return true;
    }
  }

  // Layer structure (order + metadata) — the case for transforms, opacity,
  // visibility, etc. Selection isn't compared: selection edits always commit
  // via a push, so they never leave an uncommitted tip.
  const storedStructure = resolveLayerStructure(history, index);
  if (storedStructure.length !== document.layers.length) {
    return true;
  }
  return (
    serializeStructureForCompare(document.layers) !==
    serializeStructureForCompare(storedStructure)
  );
}

/**
 * Identity-keyed cache for {@link isLiveStateAhead}. `canUndo()` is evaluated
 * inside component selectors, which re-run on every store write (including
 * high-frequency cursor-position updates). Document, history array, and index
 * are immutable snapshots, so the last answer can be reused until any of them
 * changes identity.
 */
const liveStateAheadCache = new WeakMap<
  SketchDocument,
  { history: HistoryEntry[]; index: number; result: boolean }
>();

function isLiveStateAheadCached(
  document: SketchDocument,
  history: HistoryEntry[],
  index: number
): boolean {
  const cached = liveStateAheadCache.get(document);
  if (cached && cached.history === history && cached.index === index) {
    return cached.result;
  }
  const result = isLiveStateAhead(document, history, index);
  liveStateAheadCache.set(document, { history, index, result });
  return result;
}

/**
 * Whether the live document holds an edit the history has not recorded yet:
 * the current checkpoint is the last one and was pushed before its edit ran.
 * The History panel shows that edit as the newest row.
 */
export function hasUncommittedHistoryTip(state: {
  document: SketchDocument;
  history: HistoryEntry[];
  historyIndex: number;
}): boolean {
  return (
    state.historyIndex >= 0 &&
    state.historyIndex === state.history.length - 1 &&
    isLiveStateAheadCached(state.document, state.history, state.historyIndex)
  );
}

/**
 * Trim `history` (mutated in place) to `MAX_HISTORY_SIZE`, merging the dropped
 * baseline's layer data forward so reconstruction stays correct. Returns the
 * number of entries dropped from the front (0 or 1) so callers can adjust the
 * active index.
 */
function trimHistoryInPlace(history: HistoryEntry[]): number {
  if (history.length <= MAX_HISTORY_SIZE) {
    return 0;
  }
  const dropped = history.shift()!;
  const oldest = history[0];
  // The dropped entry (former baseline) may hold data for layers absent from
  // the new oldest — e.g. layers removed between the two. Spread to avoid
  // mutating the existing entry (Zustand state must be immutable).
  history[0] = {
    ...oldest,
    layerSnapshots: { ...dropped.layerSnapshots, ...oldest.layerSnapshots },
    changedLayerIds: undefined
  };
  return 1;
}

export interface HistorySlice {
  history: HistoryEntry[];
  historyIndex: number;
  pushHistory: (
    action: string,
    layerCanvasSnapshots?: Record<string, HTMLCanvasElement | null>,
    options?: PushHistoryOptions
  ) => void;
  undo: (
    layerCanvasSnapshots?: Record<string, HTMLCanvasElement | null>
  ) => HistoryEntry | null;
  redo: () => HistoryEntry | null;
  canUndo: () => boolean;
  canRedo: () => boolean;
  /**
   * Record the edit a pre-edit checkpoint is still waiting on (a stroke, a
   * transform) as its own entry. Called before an edit that is recorded after
   * it runs, so that edit gets its own undo step instead of sharing one with
   * the stroke before it.
   */
  commitPendingEdit: () => void;
}

export const createHistorySlice: StateCreator<
  SketchStore,
  [],
  [],
  HistorySlice
> = (set, get) => ({
  history: [],
  historyIndex: -1,

  pushHistory: (
    action: string,
    layerCanvasSnapshots?: Record<string, HTMLCanvasElement | null>,
    options?: PushHistoryOptions
  ) => {
    const state = get();
    const restoreMode = options?.restoreMode ?? "full";

    // Truncate future history first so prevEntry is accurate
    const newHistory = state.history.slice(0, state.historyIndex + 1);
    const tipIndex = newHistory.length - 1;
    const liveAhead =
      tipIndex >= 0 && isLiveStateAhead(state.document, newHistory, tipIndex);

    if (options?.selectionOnly && liveAhead) {
      // The tip was pushed before an edit that is still unrecorded (a stroke,
      // a transform). A selection entry holds no layers, so it would resolve
      // to the pre-edit pixels and the first undo would only drop the
      // selection while the edit stayed. Record the edit first, with the
      // selection and guides it ran under.
      newHistory.push({
        ...captureLiveStateEntry(state.document, undefined),
        selection: newHistory[tipIndex]!.selection,
        guides: newHistory[tipIndex]!.guides ?? state.document.guides ?? [],
        timestamp: Date.now()
      });
      trimHistoryInPlace(newHistory);
    } else if (
      !options?.selectionOnly &&
      options?.timing === "before" &&
      tipIndex >= 0 &&
      !liveAhead &&
      newHistory[tipIndex]!.timing === "before" &&
      newHistory[tipIndex]!.selection === state.selection
    ) {
      // The tip is a pre-edit checkpoint whose edit never landed or was
      // undone, and the live state still equals it. Pushing another one
      // would repeat the same state: the History panel would show the undone
      // edit as a row, and one undo would do nothing. Replace it instead.
      newHistory.pop();
    }

    // Fast path: selection-only changes don't need layer data or structure.
    // Undo/redo of these entries restores the selection without touching layers.
    const entry: HistoryEntry = options?.selectionOnly
      ? {
          changedLayerIds: [],
          layerSnapshots: {},
          layerStructure: [],
          documentCanvas: captureDocumentCanvas(state.document.canvas),
          activeLayerId: state.document.activeLayerId,
          maskLayerId: state.document.maskLayerId,
          selection: state.selection,
          guides: state.document.guides ?? [],
          restoreMode: "structure-only",
          action,
          timestamp: Date.now()
        }
      : (() => {
          const prevEntry = newHistory.length > 0 ? newHistory[newHistory.length - 1] : null;

          // Build delta snapshot: only include layers whose data changed
          const snapshot: Record<string, string | null> = {};
          const changedLayerIds: string[] = [];

          for (const layer of state.document.layers) {
            if (!prevEntry) {
              snapshot[layer.id] = layer.data;
              changedLayerIds.push(layer.id);
            } else {
              const prevData = resolveLayerData(newHistory, newHistory.length - 1, layer.id);
              if (prevData !== layer.data) {
                snapshot[layer.id] = layer.data;
                changedLayerIds.push(layer.id);
              }
            }
          }

          return {
            changedLayerIds,
            layerSnapshots: snapshot,
            layerCanvasSnapshots,
            layerStructure: captureLayerStructure(state.document.layers),
            documentCanvas: captureDocumentCanvas(state.document.canvas),
            activeLayerId: state.document.activeLayerId,
            maskLayerId: state.document.maskLayerId,
            selection: state.selection,
            guides: state.document.guides ?? [],
            restoreMode,
            action,
            timestamp: Date.now()
          };
        })();
    if (options?.timing === "before") {
      entry.timing = "before";
    }

    newHistory.push(entry);
    trimHistoryInPlace(newHistory);

    set({
      history: newHistory,
      historyIndex: newHistory.length - 1
    });
  },

  undo: (layerCanvasSnapshots?: Record<string, HTMLCanvasElement | null>) => {
    const state = get();
    if (state.historyIndex < 0) {
      return null;
    }

    // Detect an uncommitted edit ahead of the current checkpoint. This happens
    // with push-before-mutate callers (strokes, transforms): `historyIndex`
    // points at the pre-edit snapshot while the live document is one edit
    // ahead. Only the tip can be dirty — undo/redo and push-after callers
    // always leave the live state equal to the entry at `historyIndex`.
    const dirtyTip =
      state.historyIndex === state.history.length - 1 &&
      isLiveStateAheadCached(state.document, state.history, state.historyIndex);

    let history = state.history;
    let newIndex: number;
    if (dirtyTip) {
      // Append a full snapshot of the live state so redo can return to it,
      // then step back from that tip to the current checkpoint (a single
      // step back from the live edit — not two).
      const tipEntry: HistoryEntry = {
        ...captureLiveStateEntry(state.document, layerCanvasSnapshots),
        selection: state.selection,
        timestamp: Date.now()
      };
      history = [...state.history, tipEntry];
      const dropped = trimHistoryInPlace(history);
      newIndex = state.historyIndex - dropped;
    } else {
      // Live state already matches the tip — step back one checkpoint.
      if (state.historyIndex <= 0) {
        return null;
      }
      newIndex = state.historyIndex - 1;
    }

    const entry = history[newIndex];
    if (!entry) {
      return null;
    }

    let layers: Layer[];
    // Build resolved snapshots for all layers so that the returned entry
    // can be used to restore runtime canvases (useHistoryActions).
    const resolvedSnapshots: Record<string, string | null> = {};
    if (entry.layerStructure && entry.layerStructure.length > 0) {
      layers = entry.layerStructure.map((ls) => {
        const data = resolveLayerData(history, newIndex, ls.id);
        resolvedSnapshots[ls.id] = data;
        return { ...ls, data };
      });
    } else {
      layers = state.document.layers.map((l) => {
        const data = entry.layerSnapshots[l.id] ?? l.data;
        resolvedSnapshots[l.id] = data;
        return { ...l, data };
      });
    }

    // Return a resolved copy so restoreEntry can restore all layer canvases
    const resolvedEntry: HistoryEntry = {
      ...entry,
      layerSnapshots: resolvedSnapshots
    };

    const restoredSelection = entry.selection !== undefined ? entry.selection : null;
    set({
      document: {
        ...state.document,
        canvas: entry.documentCanvas ?? state.document.canvas,
        layers,
        activeLayerId:
          entry.activeLayerId ?? state.document.activeLayerId,
        maskLayerId:
          entry.maskLayerId !== undefined
            ? entry.maskLayerId
            : state.document.maskLayerId,
        guides: entry.guides ?? state.document.guides
      },
      selection: restoredSelection,
      hasActiveSelection: selectionHasAnyPixels(restoredSelection),
      history,
      historyIndex: newIndex
    });
    return resolvedEntry;
  },

  redo: () => {
    const state = get();
    if (state.historyIndex >= state.history.length - 1) {
      return null;
    }
    const newIndex = state.historyIndex + 1;
    const entry = state.history[newIndex];
    if (!entry) {
      return null;
    }

    let layers: Layer[];
    const resolvedSnapshots: Record<string, string | null> = {};
    if (entry.layerStructure && entry.layerStructure.length > 0) {
      layers = entry.layerStructure.map((ls) => {
        const data = resolveLayerData(state.history, newIndex, ls.id);
        resolvedSnapshots[ls.id] = data;
        return { ...ls, data };
      });
    } else {
      layers = state.document.layers.map((l) => {
        const data = entry.layerSnapshots[l.id] ?? l.data;
        resolvedSnapshots[l.id] = data;
        return { ...l, data };
      });
    }

    const resolvedEntry: HistoryEntry = {
      ...entry,
      layerSnapshots: resolvedSnapshots
    };

    const restoredSelection = entry.selection !== undefined ? entry.selection : null;
    set({
      document: {
        ...state.document,
        canvas: entry.documentCanvas ?? state.document.canvas,
        layers,
        activeLayerId:
          entry.activeLayerId ?? state.document.activeLayerId,
        maskLayerId:
          entry.maskLayerId !== undefined
            ? entry.maskLayerId
            : state.document.maskLayerId,
        guides: entry.guides ?? state.document.guides
      },
      selection: restoredSelection,
      hasActiveSelection: selectionHasAnyPixels(restoredSelection),
      historyIndex: newIndex
    });
    return resolvedEntry;
  },

  canUndo: () => {
    const state = get();
    if (state.historyIndex > 0) {
      return true;
    }
    // A single checkpoint with an uncommitted edit ahead of it (e.g. the first
    // stroke on a fresh document) is still undoable — back to that checkpoint.
    return (
      state.historyIndex === 0 &&
      state.historyIndex === state.history.length - 1 &&
      isLiveStateAheadCached(state.document, state.history, 0)
    );
  },
  canRedo: () => get().historyIndex < get().history.length - 1,

  commitPendingEdit: () => {
    const state = get();
    const tip = state.history[state.historyIndex];
    if (
      !tip ||
      tip.timing !== "before" ||
      state.historyIndex !== state.history.length - 1 ||
      !isLiveStateAhead(state.document, state.history, state.historyIndex)
    ) {
      return;
    }
    const history = [
      ...state.history,
      {
        ...captureLiveStateEntry(state.document, undefined),
        selection: state.selection,
        timestamp: Date.now()
      }
    ];
    trimHistoryInPlace(history);
    set({ history, historyIndex: history.length - 1 });
  }
});
