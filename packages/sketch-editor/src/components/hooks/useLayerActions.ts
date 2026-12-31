/**
 * useLayerActions
 *
 * Layer mutation handlers that wrap store operations with history tracking
 * and canvas-ref synchronisation.
 */

import { useCallback, type RefObject } from "react";
import type { SketchCanvasRef } from "../SketchCanvas.js";
import type { BlendMode, PushHistoryOptions, SketchDocument } from "../types/index.js";
import { findLayerMoveTargetIndex, findMergeDownTargetIndex } from "../types/index.js";
import { useSketchStore } from "../state/index.js";
import { useSketchInstance } from "../../stores/SketchInstance.js";
import { getMergeSelectedLayersPlan } from "../layerMergeSelection.js";

interface UseLayerActionsParams {
  canvasRef: RefObject<SketchCanvasRef | null>;
  document: SketchDocument;
  pushHistory: (label: string, layerCanvasSnapshots?: Record<string, HTMLCanvasElement | null>, options?: PushHistoryOptions) => void;
  addLayer: (name?: string, type?: "raster" | "mask") => string;
  removeLayer: (layerId: string) => void;
  duplicateLayer: (layerId: string) => void;
  reorderLayers: (fromIndex: number, toIndex: number) => void;
  toggleLayerVisibility: (layerId: string) => void;
  setLayerOpacity: (layerId: string, opacity: number) => void;
  setLayerBlendMode: (layerId: string, blendMode: BlendMode) => void;
  renameLayer: (layerId: string, name: string) => void;
  updateLayerData: (layerId: string, data: string | null) => void;
  setMaskLayer: (layerId: string | null) => void;
  toggleAlphaLock: (layerId: string) => void;
  toggleLayerExposedInput: (layerId: string) => void;
  toggleLayerExposedOutput: (layerId: string) => void;
  mergeLayerDown: (upperLayerId: string) => void;
  flattenVisible: () => void;
  addGroup: (name?: string) => string;
  toggleGroupCollapsed: (groupId: string) => void;
  moveLayerToGroup: (layerId: string, groupId: string | null) => void;
  ungroupLayer: (groupId: string) => void;
  groupLayers: (layerIds: string[]) => void;
}

interface HandleAddLayerOptions {
  fillColor?: string | null;
  name?: string;
  type?: "raster" | "mask";
}

export interface UseLayerActionsReturn {
  handleAddLayer: (options?: HandleAddLayerOptions) => string;
  handleRemoveLayer: (layerId: string) => void;
  handleDuplicateLayer: (layerId: string) => void;
  handleReorderLayers: (fromIndex: number, toIndex: number) => void;
  handleMoveActiveLayer: (direction: "up" | "down") => void;
  handleToggleVisibility: (layerId: string) => void;
  /**
   * Set a layer's opacity. Pass `commit: false` for intermediate slider
   * values so a drag records one history entry, not one per step.
   */
  handleSetLayerOpacity: (layerId: string, opacity: number, commit?: boolean) => void;
  handleSetLayerBlendMode: (layerId: string, blendMode: BlendMode) => void;
  handleRenameLayer: (layerId: string, name: string) => void;
  handleSetMaskLayer: (layerId: string | null) => void;
  handleToggleAlphaLock: (layerId: string) => void;
  handleToggleExposedInput: (layerId: string) => void;
  handleToggleExposedOutput: (layerId: string) => void;
  handleFlipHorizontal: () => void;
  handleFlipVertical: () => void;
  handleRotate180: () => void;
  handleMergeDown: () => void;
  /** Merge a named layer down; returns the surviving layer id, or null. */
  handleMergeLayerDown: (upperLayerId: string) => string | null;
  handleFlattenVisible: () => void;
  handleAddGroup: (name?: string) => void;
  handleToggleGroupCollapsed: (groupId: string) => void;
  handleMoveLayerToGroup: (layerId: string, groupId: string | null) => void;
  handleUngroupLayer: (groupId: string) => void;
  handleGroupSelectedLayers: () => void;
  handleMergeSelectedLayers: () => void;
  handleDeleteSelectedLayers: () => void;
}

export function useLayerActions({
  canvasRef,
  document,
  pushHistory,
  addLayer,
  removeLayer,
  duplicateLayer,
  reorderLayers,
  toggleLayerVisibility,
  setLayerOpacity,
  setLayerBlendMode,
  renameLayer,
  updateLayerData,
  setMaskLayer,
  toggleAlphaLock,
  toggleLayerExposedInput,
  toggleLayerExposedOutput,
  mergeLayerDown,
  flattenVisible,
  addGroup,
  toggleGroupCollapsed,
  moveLayerToGroup,
  ungroupLayer,
  groupLayers
}: UseLayerActionsParams): UseLayerActionsReturn {
  // This editor's own store. Agent tools address a tab by id, and a paste or
  // an asset drop can settle after a tab switch, so the focused editor that
  // `useSketchStore.getState()` resolves to may be another document.
  const { editor } = useSketchInstance();
  // Layer edits here are recorded after they run. Record a stroke or
  // transform still pending on its pre-edit checkpoint first, so one undo
  // never reverts both.
  const commitPendingEdit = useSketchStore((s) => s.commitPendingEdit);
  const handleAddLayer = useCallback(
    (options?: HandleAddLayerOptions) => {
      commitPendingEdit();
      const fillColor = options?.fillColor;
      const newLayerId = addLayer(options?.name, options?.type);
      if (fillColor && canvasRef.current) {
        requestAnimationFrame(() => {
          if (canvasRef.current) {
            canvasRef.current.fillLayerWithColor(newLayerId, fillColor);
            const data = canvasRef.current.getLayerData(newLayerId);
            if (data) {
              updateLayerData(newLayerId, data);
            }
            pushHistory("add layer");
          }
        });
      } else {
        pushHistory("add layer");
      }
      return newLayerId;
    },
    [commitPendingEdit, pushHistory, addLayer, updateLayerData, canvasRef]
  );

  const handleRemoveLayer = useCallback(
    (layerId: string) => {
      commitPendingEdit();
      removeLayer(layerId);
      pushHistory("remove layer");
    },
    [commitPendingEdit, pushHistory, removeLayer]
  );

  const handleDuplicateLayer = useCallback(
    (layerId: string) => {
      commitPendingEdit();
      // When the target is part of an explicit multi-layer selection,
      // duplicate every selected layer in document order. The store's
      // duplicateLayer inserts each clone directly above its source and
      // clears `selectedLayerIds` per call, so we snapshot the selection
      // up front and re-select the newly created layers afterwards so
      // the user can keep operating on the duplicates as a group.
      const { selectedLayerIds } = editor.getState();
      const isMultiTarget =
        selectedLayerIds.length >= 2 && selectedLayerIds.includes(layerId);
      if (!isMultiTarget) {
        duplicateLayer(layerId);
        pushHistory("duplicate layer");
        return;
      }
      const selectedSet = new Set(selectedLayerIds);
      // Iterate top → bottom: each insertion happens at sourceIdx+1, and
      // walking top-down means earlier insertions never shift indices of
      // sources we still need to read by id (we read by id anyway, but
      // this also keeps the resulting clones in the same relative order
      // as the originals).
      const orderedSources = editor
        .getState()
        .document.layers.filter((l) => selectedSet.has(l.id))
        .map((l) => l.id);
      const newIds: string[] = [];
      for (let i = orderedSources.length - 1; i >= 0; i -= 1) {
        const beforeIds = new Set(
          editor.getState().document.layers.map((l) => l.id)
        );
        duplicateLayer(orderedSources[i]);
        const afterLayers = editor.getState().document.layers;
        const created = afterLayers.find((l) => !beforeIds.has(l.id));
        if (created) {
          newIds.push(created.id);
        }
      }
      if (newIds.length >= 2) {
        editor.setState({
          selectedLayerIds: newIds,
          layerShiftRangeAnchorId: newIds[0]
        });
      }
      pushHistory("duplicate layers");
    },
    [commitPendingEdit, editor, pushHistory, duplicateLayer]
  );

  const scheduleDisplayRedraw = useCallback(() => {
    requestAnimationFrame(() => {
      canvasRef.current?.redrawDisplay();
    });
  }, [canvasRef]);

  const handleReorderLayers = useCallback(
    (fromIndex: number, toIndex: number) => {
      commitPendingEdit();
      reorderLayers(fromIndex, toIndex);
      pushHistory("reorder layers");
      scheduleDisplayRedraw();
    },
    [commitPendingEdit, pushHistory, reorderLayers, scheduleDisplayRedraw]
  );

  /**
   * Keyboard reorder of the active layer within its sibling list. A no-op when
   * the neighbor in the move direction is a group or lives under a different
   * parent (see `findLayerMoveTargetIndex`), so groups stay intact.
   */
  const handleMoveActiveLayer = useCallback(
    (direction: "up" | "down") => {
      commitPendingEdit();
      const { document: doc } = editor.getState();
      const activeId = doc.activeLayerId;
      if (!activeId) {
        return;
      }
      const fromIndex = doc.layers.findIndex((l) => l.id === activeId);
      const toIndex = findLayerMoveTargetIndex(doc.layers, activeId, direction);
      if (fromIndex < 0 || toIndex < 0) {
        return;
      }
      reorderLayers(fromIndex, toIndex);
      pushHistory(direction === "up" ? "move layer up" : "move layer down");
      scheduleDisplayRedraw();
    },
    [commitPendingEdit, editor, pushHistory, reorderLayers, scheduleDisplayRedraw]
  );

  const syncLayerDataFromCanvas = useCallback(
    (layerId: string) => {
      const data = canvasRef.current?.getLayerData(layerId) ?? null;
      updateLayerData(layerId, data);
      return data;
    },
    [canvasRef, updateLayerData]
  );

  const handleToggleVisibility = useCallback(
    (layerId: string) => {
      commitPendingEdit();
      toggleLayerVisibility(layerId);
      pushHistory("toggle visibility");
      scheduleDisplayRedraw();
    },
    [commitPendingEdit, pushHistory, toggleLayerVisibility, scheduleDisplayRedraw]
  );

  const handleSetLayerOpacity = useCallback(
    (layerId: string, opacity: number, commit = true) => {
      commitPendingEdit();
      setLayerOpacity(layerId, opacity);
      if (commit) {
        pushHistory("change opacity");
      }
      scheduleDisplayRedraw();
    },
    [commitPendingEdit, pushHistory, setLayerOpacity, scheduleDisplayRedraw]
  );

  const handleSetLayerBlendMode = useCallback(
    (layerId: string, blendMode: BlendMode) => {
      commitPendingEdit();
      setLayerBlendMode(layerId, blendMode);
      pushHistory("change blend mode");
      scheduleDisplayRedraw();
    },
    [commitPendingEdit, pushHistory, setLayerBlendMode, scheduleDisplayRedraw]
  );

  const handleRenameLayer = useCallback(
    (layerId: string, name: string) => {
      commitPendingEdit();
      renameLayer(layerId, name);
      pushHistory("rename layer");
    },
    [commitPendingEdit, pushHistory, renameLayer]
  );

  const handleSetMaskLayer = useCallback(
    (layerId: string | null) => {
      commitPendingEdit();
      setMaskLayer(layerId);
      pushHistory("set mask layer");
      scheduleDisplayRedraw();
    },
    [commitPendingEdit, pushHistory, setMaskLayer, scheduleDisplayRedraw]
  );

  const handleToggleAlphaLock = useCallback(
    (layerId: string) => {
      commitPendingEdit();
      toggleAlphaLock(layerId);
      pushHistory("toggle alpha lock");
    },
    [commitPendingEdit, pushHistory, toggleAlphaLock]
  );

  const handleToggleExposedInput = useCallback(
    (layerId: string) => {
      commitPendingEdit();
      toggleLayerExposedInput(layerId);
      pushHistory("toggle exposed input");
    },
    [commitPendingEdit, pushHistory, toggleLayerExposedInput]
  );

  const handleToggleExposedOutput = useCallback(
    (layerId: string) => {
      commitPendingEdit();
      toggleLayerExposedOutput(layerId);
      pushHistory("toggle exposed output");
    },
    [commitPendingEdit, pushHistory, toggleLayerExposedOutput]
  );

  const handleFlipLayer = useCallback((
    direction: "horizontal" | "vertical",
    historyLabel: "flip horizontal" | "flip vertical"
  ) => {
    const layerId = document.activeLayerId;
    if (!layerId || !canvasRef.current) {
      return;
    }
    const layer = document.layers.find((l) => l.id === layerId);
    if (!layer || layer.locked) {
      return;
    }
    pushHistory(historyLabel, undefined, { timing: "before" });
    canvasRef.current.flipLayer(layerId, direction);
    syncLayerDataFromCanvas(layerId);
  }, [
    document.activeLayerId,
    document.layers,
    pushHistory,
    syncLayerDataFromCanvas,
    canvasRef
  ]);

  const handleFlipHorizontal = useCallback(
    () => handleFlipLayer("horizontal", "flip horizontal"),
    [handleFlipLayer]
  );

  const handleFlipVertical = useCallback(
    () => handleFlipLayer("vertical", "flip vertical"),
    [handleFlipLayer]
  );

  const handleRotate180 = useCallback(() => {
    const layerId = document.activeLayerId;
    if (!layerId || !canvasRef.current) {
      return;
    }
    const layer = document.layers.find((l) => l.id === layerId);
    if (!layer || layer.locked) {
      return;
    }
    pushHistory("rotate 180", undefined, { timing: "before" });
    canvasRef.current.rotateLayer180(layerId);
    syncLayerDataFromCanvas(layerId);
  }, [
    document.activeLayerId,
    document.layers,
    pushHistory,
    syncLayerDataFromCanvas,
    canvasRef
  ]);

  // Merge is an explicit destructive bake flow: runtime rebases both layers
  // into document-space pixels, then the store drops the upper layer and keeps
  // the lower layer at identity transform/full document bounds. Running only
  // the store half discards every pixel the upper layer carried.
  const mergeLayerDownPair = useCallback(
    (upperLayerId: string, lowerLayerId: string) => {
      const mergedData = canvasRef.current?.mergeLayerDown(
        upperLayerId,
        lowerLayerId
      );
      mergeLayerDown(upperLayerId);
      if (mergedData) {
        updateLayerData(lowerLayerId, mergedData);
      }
    },
    [canvasRef, mergeLayerDown, updateLayerData]
  );

  /**
   * Merge a named layer into the sibling below it and return the survivor's id,
   * or null when the layer has no legal merge target. Reads the live store so
   * an agent call landing between renders does not merge against a stale stack.
   */
  const handleMergeLayerDown = useCallback(
    (upperLayerId: string): string | null => {
      if (!canvasRef.current) {
        return null;
      }
      const layers = editor.getState().document.layers;
      // Sibling-aware target: never merges into a parent group or across
      // parents, never targets a locked layer. Mirrors the panel's
      // `canMergeDown` so the disabled state and the action stay in sync.
      const lowerIdx = findMergeDownTargetIndex(layers, upperLayerId);
      if (lowerIdx === -1) {
        return null;
      }
      const lower = layers[lowerIdx];
      pushHistory("merge down", undefined, { timing: "before" });
      mergeLayerDownPair(upperLayerId, lower.id);
      return lower.id;
    },
    [editor, canvasRef, pushHistory, mergeLayerDownPair]
  );

  const handleMergeDown = useCallback(() => {
    const activeId = document.activeLayerId;
    if (!activeId) {
      return;
    }
    handleMergeLayerDown(activeId);
  }, [document.activeLayerId, handleMergeLayerDown]);

  const handleFlattenVisible = useCallback(() => {
    if (!canvasRef.current) {
      return;
    }
    // Flatten is also a destructive bake flow: runtime composites all visible
    // layers into one document-space raster and the store replaces the layer stack.
    pushHistory("flatten visible", undefined, { timing: "before" });
    const flatData = canvasRef.current.flattenVisible();
    flattenVisible();
    const newState = editor.getState();
    if (newState.document.layers.length > 0 && flatData) {
      updateLayerData(newState.document.layers[0].id, flatData);
      canvasRef.current.setLayerData(newState.document.layers[0].id, flatData);
    }
  }, [editor, pushHistory, flattenVisible, updateLayerData, canvasRef]);

  const handleAddGroup = useCallback(
    (name?: string) => {
      commitPendingEdit();
      addGroup(name);
      pushHistory("add group");
    },
    [commitPendingEdit, pushHistory, addGroup]
  );

  const handleToggleGroupCollapsed = useCallback(
    (groupId: string) => {
      commitPendingEdit();
      toggleGroupCollapsed(groupId);
      pushHistory("toggle group collapse");
    },
    [commitPendingEdit, pushHistory, toggleGroupCollapsed]
  );

  const handleMoveLayerToGroup = useCallback(
    (layerId: string, groupId: string | null) => {
      commitPendingEdit();
      moveLayerToGroup(layerId, groupId);
      pushHistory("move layer to group");
    },
    [commitPendingEdit, pushHistory, moveLayerToGroup]
  );

  const handleUngroupLayer = useCallback(
    (groupId: string) => {
      commitPendingEdit();
      ungroupLayer(groupId);
      pushHistory("ungroup");
    },
    [commitPendingEdit, pushHistory, ungroupLayer]
  );

  const handleGroupSelectedLayers = useCallback(() => {
    commitPendingEdit();
    const ids = editor.getState().selectedLayerIds;
    if (ids.length < 2) {
      return;
    }
    groupLayers(ids);
    pushHistory("group layers");
  }, [commitPendingEdit, editor, pushHistory, groupLayers]);

  const handleDeleteSelectedLayers = useCallback(() => {
    commitPendingEdit();
    const ids = [...editor.getState().selectedLayerIds];
    if (ids.length < 2) {
      return;
    }
    const layerIds = new Set(document.layers.map((l) => l.id));
    let toRemove = ids.filter((id) => layerIds.has(id));
    if (toRemove.length === 0) {
      return;
    }
    if (document.layers.length - toRemove.length < 1) {
      const removeSet = new Set(toRemove);
      const keepId = [...document.layers]
        .reverse()
        .find((l) => removeSet.has(l.id))?.id;
      if (!keepId) {
        return;
      }
      toRemove = toRemove.filter((id) => id !== keepId);
      if (toRemove.length === 0) {
        return;
      }
    }
    const toRemoveSet = new Set(toRemove);
    const sorted: string[] = [];
    for (let i = document.layers.length - 1; i >= 0; i--) {
      const l = document.layers[i];
      if (toRemoveSet.has(l.id)) {
        sorted.push(l.id);
      }
    }
    for (const id of sorted) {
      removeLayer(id);
    }
    pushHistory("remove layers");
  }, [commitPendingEdit, editor, document.layers, pushHistory, removeLayer]);

  const handleMergeSelectedLayers = useCallback(() => {
    if (!canvasRef.current) {
      return;
    }

    const selectedLayerIds = editor.getState().selectedLayerIds;
    const plan = getMergeSelectedLayersPlan(document.layers, selectedLayerIds);
    if (!plan) {
      return;
    }

    pushHistory("merge selected", undefined, { timing: "before" });

    for (const { upperLayerId, lowerLayerId } of plan.mergePairs) {
      mergeLayerDownPair(upperLayerId, lowerLayerId);
    }
  }, [editor, canvasRef, document.layers, mergeLayerDownPair, pushHistory]);

  return {
    handleAddLayer,
    handleRemoveLayer,
    handleDuplicateLayer,
    handleReorderLayers,
    handleMoveActiveLayer,
    handleToggleVisibility,
    handleSetLayerOpacity,
    handleSetLayerBlendMode,
    handleRenameLayer,
    handleSetMaskLayer,
    handleToggleAlphaLock,
    handleToggleExposedInput,
    handleToggleExposedOutput,
    handleFlipHorizontal,
    handleFlipVertical,
    handleRotate180,
    handleMergeDown,
    handleMergeLayerDown,
    handleFlattenVisible,
    handleAddGroup,
    handleToggleGroupCollapsed,
    handleMoveLayerToGroup,
    handleUngroupLayer,
    handleGroupSelectedLayers,
    handleMergeSelectedLayers,
    handleDeleteSelectedLayers
  };
}
