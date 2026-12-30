/**
 * useHistoryActions
 *
 * Undo/redo handlers that replay layer snapshots onto the canvas.
 */

import { useSketchInstance } from "../../stores/SketchInstance.js";
import { useCallback, type RefObject } from "react";
import type { SketchCanvasRef } from "../SketchCanvas.js";
import type { HistoryEntry } from "../types/index.js";

interface UseHistoryActionsParams {
  canvasRef: RefObject<SketchCanvasRef | null>;
  undo: (
    layerCanvasSnapshots?: Record<string, HTMLCanvasElement | null>
  ) => HistoryEntry | null;
  redo: () => HistoryEntry | null;
  currentLayerIds?: string[];
  /** Flush deferred pixel syncs before undo so the tip snapshot is accurate. */
  flushBeforeUndo?: () => void;
}

function captureLayerCanvasSnapshots(
  canvasRef: RefObject<SketchCanvasRef | null>,
  layerIds: readonly string[] | undefined
): Record<string, HTMLCanvasElement | null> | undefined {
  const canvas = canvasRef.current;
  if (!canvas || !layerIds || layerIds.length === 0) {
    return undefined;
  }

  const snapshots: Record<string, HTMLCanvasElement | null> = {};
  let hasSnapshot = false;
  for (const layerId of layerIds) {
    const snapshot = canvas.snapshotLayerCanvas(layerId);
    snapshots[layerId] = snapshot;
    if (snapshot) {
      hasSnapshot = true;
    }
  }
  return hasSnapshot ? snapshots : undefined;
}

function restoreEntry(
  entry: HistoryEntry,
  canvasRef: RefObject<SketchCanvasRef | null>
): void {
  const canvas = canvasRef.current;
  if (!canvas) {
    return;
  }

  const vectorIds = new Set(entry.layerStructure.filter((layer) => layer.type === "vector").map((layer) => layer.id));
  const boundsByLayerId = new Map(
    entry.layerStructure.map((layer) => [layer.id, layer.contentBounds])
  );

  if (entry.restoreMode === "structure-only") {
    for (const [layerId, data] of Object.entries(entry.layerSnapshots)) {
      const currentData = canvas.getLayerData(layerId);
      if (currentData === data && !entry.layerCanvasSnapshots?.[layerId]) {
        continue;
      }
      const canvasSnapshot = vectorIds.has(layerId) ? undefined : entry.layerCanvasSnapshots?.[layerId];
      if (canvasSnapshot) {
        canvas.restoreLayerCanvas(layerId, canvasSnapshot);
      } else {
        canvas.setLayerData(layerId, data, boundsByLayerId.get(layerId));
      }
    }
    canvas.redrawDisplay();
    return;
  }

  for (const [layerId, data] of Object.entries(entry.layerSnapshots)) {
    const canvasSnapshot = vectorIds.has(layerId) ? undefined : entry.layerCanvasSnapshots?.[layerId];
    if (canvasSnapshot) {
      canvas.restoreLayerCanvas(layerId, canvasSnapshot);
    } else {
      canvas.setLayerData(layerId, data, boundsByLayerId.get(layerId));
    }
  }
}

export interface UseHistoryActionsReturn {
  handleUndo: () => void;
  handleRedo: () => void;
}

export function useHistoryActions({
  canvasRef,
  undo,
  redo,
  currentLayerIds,
  flushBeforeUndo
}: UseHistoryActionsParams): UseHistoryActionsReturn {
  const instance = useSketchInstance();
  const handleUndo = useCallback(() => {
    // Flush deferred pixel syncs so the undo tip-snapshot captures the latest
    // layer.data, otherwise redo to the tip restores stale pixels.
    if (flushBeforeUndo) {
      flushBeforeUndo();
    }
    if (instance.live) {
      void instance.live.undo().catch(() => instance.session.getState().markSaveFailed(false));
      return;
    }
    const entry = undo(captureLayerCanvasSnapshots(canvasRef, currentLayerIds));
    if (entry) {
      restoreEntry(entry, canvasRef);
    }
  }, [instance, undo, canvasRef, currentLayerIds, flushBeforeUndo]);

  const handleRedo = useCallback(() => {
    if (instance.live) {
      void instance.live.redo().catch(() => instance.session.getState().markSaveFailed(false));
      return;
    }
    const entry = redo();
    if (entry) {
      restoreEntry(entry, canvasRef);
    }
  }, [instance, redo, canvasRef]);

  return { handleUndo, handleRedo };
}
