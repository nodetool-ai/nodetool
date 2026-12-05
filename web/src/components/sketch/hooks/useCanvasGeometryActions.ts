/**
 * useCanvasGeometryActions
 *
 * Canvas resize, zoom, crop, clear, fill, clipboard, adjustments,
 * context menu, drop image, and trim operations.
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction
} from "react";
import type { Asset } from "../../../stores/ApiTypes";
import { useNotificationStore } from "../../../stores/NotificationStore";
import { useSketchInstance } from "../../../stores/sketch/SketchInstance";
import type { SketchCanvasRef } from "../SketchCanvas";
import {
  createDefaultLayer,
  IDENTITY_AFFINE,
  isAffineTransform,
  type LayerContentBounds,
  type LayerTransform,
  type Point,
  type PushHistoryOptions,
  type SketchDocument
} from "../types";
import {
  getCanvasRasterBounds,
  getLayerGeometry
} from "../transform/geometry/layerGeometry";
import { getSelectionBounds, selectionHasAnyPixels } from "../selection";
import { computeFitView } from "../sketchCanvasPresentation.helpers";
import {
  buildSketchInternalClipboardCanvas,
  drawSketchPasteOnLayerContext,
  resolveSketchPasteImageCanvas,
  writeImageCanvasToSystemClipboardPng
} from "../sketchClipboard";
import { notifyMutationError } from "../../../utils/notifyMutationError";
import { decodePsd } from "../psd/psdDecoder";
import { isPsdFile, pixelsToPngDataUrl } from "../psd/psdFile";
import { importPsdIntoSketch } from "../psd/sketchPsd";
import { resolveAssetUri } from "../../node/output/hooks";
import {
  captureAlphaSnapshot,
  restoreAlphaFromSnapshot
} from "../painting/alphaLock";

// ── Module-level helpers ────────────────────────────────────────────

function getNonTransparentCanvasBounds(
  canvas: HTMLCanvasElement
): LayerContentBounds | null {
  if (canvas.width === 0 || canvas.height === 0) {
    return null;
  }

  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    return null;
  }

  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let minX = canvas.width;
  let minY = canvas.height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < canvas.height; y += 1) {
    const rowOffset = y * canvas.width * 4;
    for (let x = 0; x < canvas.width; x += 1) {
      if (imageData[rowOffset + x * 4 + 3] === 0) {
        continue;
      }
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }

  if (maxX < minX || maxY < minY) {
    return null;
  }

  const rasterBounds = getCanvasRasterBounds(canvas) ?? {
    x: 0,
    y: 0,
    width: canvas.width,
    height: canvas.height
  };

  return {
    x: rasterBounds.x + minX,
    y: rasterBounds.y + minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1
  };
}

function drawLayerSnapshotWithTransform(
  ctx: CanvasRenderingContext2D,
  source: HTMLCanvasElement,
  compositeOffset: Point,
  transform: LayerTransform
): void {
  const scaleX = isAffineTransform(transform) ? transform.scaleX : 1;
  const scaleY = isAffineTransform(transform) ? transform.scaleY : 1;
  const rotation = isAffineTransform(transform) ? transform.rotation : 0;

  if (scaleX !== 1 || scaleY !== 1 || rotation !== 0) {
    const centerX = compositeOffset.x + source.width / 2;
    const centerY = compositeOffset.y + source.height / 2;
    ctx.translate(centerX, centerY);
    ctx.rotate(rotation);
    ctx.scale(scaleX, scaleY);
    ctx.drawImage(source, -source.width / 2, -source.height / 2);
    return;
  }

  ctx.drawImage(source, compositeOffset.x, compositeOffset.y);
}

function getTransformedLayerExtents(
  source: HTMLCanvasElement,
  compositeOffset: Point,
  transform: LayerTransform
): LayerContentBounds {
  const scaleX = isAffineTransform(transform) ? transform.scaleX : 1;
  const scaleY = isAffineTransform(transform) ? transform.scaleY : 1;
  const rotation = isAffineTransform(transform) ? transform.rotation : 0;
  const centerX = compositeOffset.x + source.width / 2;
  const centerY = compositeOffset.y + source.height / 2;

  const corners = [
    { x: compositeOffset.x, y: compositeOffset.y },
    { x: compositeOffset.x + source.width, y: compositeOffset.y },
    {
      x: compositeOffset.x + source.width,
      y: compositeOffset.y + source.height
    },
    { x: compositeOffset.x, y: compositeOffset.y + source.height }
  ];

  const transformedCorners = corners.map((corner) => {
    const localX = (corner.x - centerX) * scaleX;
    const localY = (corner.y - centerY) * scaleY;
    const rotatedX = localX * Math.cos(rotation) - localY * Math.sin(rotation);
    const rotatedY = localX * Math.sin(rotation) + localY * Math.cos(rotation);
    return {
      x: centerX + rotatedX,
      y: centerY + rotatedY
    };
  });

  const minX = Math.min(...transformedCorners.map((corner) => corner.x));
  const minY = Math.min(...transformedCorners.map((corner) => corner.y));
  const maxX = Math.max(...transformedCorners.map((corner) => corner.x));
  const maxY = Math.max(...transformedCorners.map((corner) => corner.y));

  return {
    x: Math.floor(minX),
    y: Math.floor(minY),
    width: Math.max(1, Math.ceil(maxX) - Math.floor(minX)),
    height: Math.max(1, Math.ceil(maxY) - Math.floor(minY))
  };
}

// ── Hook ─────────────────────────────────────────────────────────────

interface UseCanvasGeometryActionsParams {
  canvasRef: RefObject<SketchCanvasRef | null>;
  document: SketchDocument;
  pushHistory: (
    label: string,
    layerCanvasSnapshots?: Record<string, HTMLCanvasElement | null>,
    options?: PushHistoryOptions
  ) => void;
  updateLayerData: (layerId: string, data: string | null) => void;
  setZoom: (zoom: number) => void;
  setPan: (pan: Point) => void;
  resizeCanvas: (width: number, height: number) => void;
  offsetAllPaintLayersTransform: (dx: number, dy: number) => void;
  commitPixelLayerChange: (
    layerId: string,
    data: string | null,
    bounds?: LayerContentBounds
  ) => void;
  syncPixelLayerFromCanvas: (
    layerId: string,
    bounds?: LayerContentBounds
  ) => string | null;
  reconcileAllLayerTransforms: () => void;
  syncSketchOutputsNow: () => void;
}

interface HandlePasteOptions {
  targetLayerId?: string;
  pasteAnchorDocument?: Point | null;
  /** False when the caller already pushed the checkpoint for this edit. */
  recordHistory?: boolean;
}

export interface UseCanvasGeometryActionsReturn {
  nudgePanForCanvasPixelDelta: (dW: number, dH: number) => void;
  handleCanvasResize: (width: number, height: number) => void;
  handleCanvasResizeStart: () => void;
  handleCanvasResizeDrag: (
    width: number,
    height: number,
    options?: { translateLayers?: Point; resizeFromCenter?: boolean }
  ) => void;
  handleZoomIn: () => void;
  handleZoomOut: () => void;
  handleZoomFit: () => void;
  handleCropComplete: (
    x: number,
    y: number,
    width: number,
    height: number
  ) => void;
  handleCropCanvasToActiveLayerVisiblePixels: () => void;
  handleCropCanvasToActiveLayerExtents: () => void;
  handleCropCanvasToSelection: () => void;
  finalizeCanvasCrop: (
    x: number,
    y: number,
    width: number,
    height: number
  ) => void;
  handleClearLayer: (options?: { recordHistory?: boolean }) => void;
  handleFillLayerWithColor: (color: string) => void;
  handleTrimLayerToBounds: () => void;
  contextMenu: { x: number; y: number } | null;
  handleContextMenu: (x: number, y: number) => void;
  handleContextMenuClose: () => void;
  transformContextMenu: { x: number; y: number } | null;
  handleTransformContextMenu: (x: number, y: number) => void;
  handleTransformContextMenuClose: () => void;
  /** Copy the active layer or selection. Returns the copy's document-space top-left. */
  handleCopy: () => Point | null;
  handleCut: () => void;
  handlePaste: (
    preferInternalClipboardFirst?: boolean,
    options?: HandlePasteOptions
  ) => Promise<void>;
  handlePasteAsNewLayer: (
    createLayer: () => string | null,
    options?: { preferInternalClipboardFirst?: boolean }
  ) => Promise<string | null>;
  handleDropImage: (file: File) => Promise<void>;
  handleDropAsset: (asset: Asset) => Promise<void>;
  /** Import a Photoshop file's layers; see `importPsdIntoSketch`. */
  handleImportPsd: (file: File) => Promise<void>;
  adjBrightness: number;
  adjContrast: number;
  adjSaturation: number;
  setAdjBrightness: Dispatch<SetStateAction<number>>;
  setAdjContrast: Dispatch<SetStateAction<number>>;
  setAdjSaturation: Dispatch<SetStateAction<number>>;
  handleApplyAdjustments: () => void;
  handleCancelAdjustments: () => void;
  handleInvertLayerColors: () => void;
}

export function useCanvasGeometryActions({
  canvasRef,
  document,
  pushHistory,
  updateLayerData,
  setZoom,
  setPan,
  resizeCanvas,
  offsetAllPaintLayersTransform,
  commitPixelLayerChange,
  syncPixelLayerFromCanvas,
  reconcileAllLayerTransforms,
  syncSketchOutputsNow
}: UseCanvasGeometryActionsParams): UseCanvasGeometryActionsReturn {
  // This editor's own store. Agent tools address a tab by id, and a paste or
  // an asset drop can settle after a tab switch, so the focused editor that
  // `useSketchStore.getState()` resolves to may be another document.
  const { editor } = useSketchInstance();
  // ─── Canvas crop finalization ──────────────────────────────────
  const finalizeCanvasCrop = useCallback(
    (x: number, y: number, width: number, height: number) => {
      if (!canvasRef.current) {
        return;
      }
      canvasRef.current.cropCanvas(x, y, width, height);
      const state = editor.getState();
      const nextDocument = {
        ...state.document,
        canvas: {
          ...state.document.canvas,
          width,
          height
        },
        layers: state.document.layers.map((layer) => layer.type === "vector" ? layer : ({
          ...layer,
          transform: { ...IDENTITY_AFFINE },
          contentBounds: {
            x: 0,
            y: 0,
            width,
            height
          }
        })),
        guides: state.document.guides?.map((guide) => ({
          ...guide,
          position: guide.position - (guide.orientation === "horizontal" ? y : x)
        })),
        metadata: {
          ...state.document.metadata,
          updatedAt: new Date().toISOString()
        }
      };
      editor.setState((state) => ({
        ...state,
        document: nextDocument
      }));
      for (const layer of nextDocument.layers) {
        if (layer.type === "vector") {
          editor.getState().offsetLayerTransform(layer.id, -x, -y);
          continue;
        }
        const data = canvasRef.current.getLayerData(layer.id);
        updateLayerData(layer.id, data);
      }
    },
    [editor, updateLayerData, canvasRef]
  );

  // ─── Clear active layer (or selection area) ────────────────────
  const handleClearLayer = useCallback((options?: { recordHistory?: boolean }) => {
    const recordHistory = options?.recordHistory !== false;
    const activeLayerId = document.activeLayerId;
    if (!activeLayerId || !canvasRef.current) {
      return;
    }
    const layer = document.layers.find((entry) => entry.id === activeLayerId);
    if (
      !layer ||
      layer.locked ||
      layer.type === "vector" ||
      layer.type === "group"
    ) {
      return;
    }
    const sel = editor.getState().selection;
    if (sel && selectionHasAnyPixels(sel)) {
      if (recordHistory) {
        pushHistory("clear selection", undefined, { timing: "before" });
      }
      const layerCanvas = canvasRef.current.getLayerCanvas(activeLayerId);
      const offset = getLayerGeometry(layer, layerCanvas, {
        width: Math.max(
          1,
          layer.contentBounds?.width ?? document.canvas.width
        ),
        height: Math.max(
          1,
          layer.contentBounds?.height ?? document.canvas.height
        )
      }).compositeOffset;
      canvasRef.current.clearLayerBySelectionMask(
        activeLayerId,
        offset.x,
        offset.y,
        sel
      );
      syncPixelLayerFromCanvas(activeLayerId);
    } else {
      if (recordHistory) {
        pushHistory("clear layer", undefined, { timing: "before" });
      }
      canvasRef.current.clearLayer(activeLayerId);
      commitPixelLayerChange(activeLayerId, null);
    }
  }, [
    editor,
    document.activeLayerId,
    document.layers,
    document.canvas.width,
    document.canvas.height,
    pushHistory,
    commitPixelLayerChange,
    syncPixelLayerFromCanvas,
    canvasRef
  ]);

  // ─── Fill layer with color (respects selection) ────────────────
  const handleFillLayerWithColor = useCallback(
    (color: string) => {
      const activeLayerId = document.activeLayerId;
      const layer = document.layers.find((l) => l.id === activeLayerId);
      if (!activeLayerId || !canvasRef.current || !layer || layer.locked) {
        return;
      }
      // Lock Transparency keeps every pixel's alpha, as the Fill tool does.
      const alphaBefore = layer.alphaLock
        ? canvasRef.current.snapshotLayerCanvas(activeLayerId)
        : null;
      const sel = editor.getState().selection;
      if (sel && selectionHasAnyPixels(sel)) {
        pushHistory("fill selection", undefined, { timing: "before" });
        const layerCanvas = canvasRef.current.getLayerCanvas(activeLayerId);
        const offset = getLayerGeometry(layer, layerCanvas, {
          width: Math.max(
            1,
            layer.contentBounds?.width ?? document.canvas.width
          ),
          height: Math.max(
            1,
            layer.contentBounds?.height ?? document.canvas.height
          )
        }).compositeOffset;
        canvasRef.current.fillLayerBySelectionMask(
          activeLayerId,
          offset.x,
          offset.y,
          sel,
          color
        );
      } else {
        pushHistory("fill layer", undefined, { timing: "before" });
        canvasRef.current.fillLayerWithColor(activeLayerId, color);
      }
      if (alphaBefore) {
        const filled = canvasRef.current.snapshotLayerCanvas(activeLayerId);
        const alpha = captureAlphaSnapshot(alphaBefore);
        if (filled && alpha) {
          restoreAlphaFromSnapshot(filled, alpha);
          canvasRef.current.restoreLayerCanvas(activeLayerId, filled);
        }
      }
      syncPixelLayerFromCanvas(activeLayerId);
      canvasRef.current.redrawDisplay();
    },
    [
      editor,
      document.activeLayerId,
      document.layers,
      document.canvas.width,
      document.canvas.height,
      pushHistory,
      syncPixelLayerFromCanvas,
      canvasRef
    ]
  );

  // ─── Trim layer to bounds ──────────────────────────────────────
  const handleTrimLayerToBounds = useCallback(() => {
    const activeLayerId = document.activeLayerId;
    const layer = document.layers.find((entry) => entry.id === activeLayerId);
    if (
      !activeLayerId ||
      !canvasRef.current ||
      !layer ||
      layer.locked ||
      layer.type === "group" ||
      layer.type === "mask"
    ) {
      return;
    }

    pushHistory("trim layer", undefined, { timing: "before" });
    const trimmed = canvasRef.current.trimLayerToBounds(activeLayerId);
    if (!trimmed) {
      return;
    }

    commitPixelLayerChange(activeLayerId, trimmed.data, trimmed.bounds);
    canvasRef.current.setLayerData(
      activeLayerId,
      trimmed.data,
      trimmed.bounds
    );

    syncSketchOutputsNow();
  }, [
    document.activeLayerId,
    document.layers,
    pushHistory,
    commitPixelLayerChange,
    syncSketchOutputsNow,
    canvasRef
  ]);

  // ─── Canvas resize ─────────────────────────────────────────────
  const nudgePanForCanvasPixelDelta = useCallback(
    (dW: number, dH: number) => {
      if (dW === 0 && dH === 0) {
        return;
      }
      const { pan: p, zoom } = editor.getState();
      setPan({
        x: p.x + (dW / 2) * zoom,
        y: p.y + (dH / 2) * zoom
      });
    },
    [editor, setPan]
  );

  const handleCanvasResize = useCallback(
    (width: number, height: number) => {
      const { document: doc } = editor.getState();
      const dW = width - doc.canvas.width;
      const dH = height - doc.canvas.height;
      editor.getState().commitPendingEdit();
      resizeCanvas(width, height);
      nudgePanForCanvasPixelDelta(dW, dH);
      pushHistory("resize canvas");
    },
    [editor, pushHistory, resizeCanvas, nudgePanForCanvasPixelDelta]
  );

  /** Push a single history snapshot before a drag-resize begins. */
  const handleCanvasResizeStart = useCallback(() => {
    pushHistory("resize canvas", undefined, { timing: "before" });
  }, [pushHistory]);

  /** Apply new canvas dimensions during a drag-resize (no history push). */
  const handleCanvasResizeDrag = useCallback(
    (
      width: number,
      height: number,
      options?: { translateLayers?: Point; resizeFromCenter?: boolean }
    ) => {
      const { document: doc } = editor.getState();
      const dW = width - doc.canvas.width;
      const dH = height - doc.canvas.height;
      if (dW === 0 && dH === 0) {
        return;
      }
      resizeCanvas(width, height);
      const t = options?.translateLayers;
      if (t && (t.x !== 0 || t.y !== 0)) {
        offsetAllPaintLayersTransform(t.x, t.y);
        editor.getState().offsetGuides(t.x, t.y);
      }
      const hasLayerTranslate = t != null && (t.x !== 0 || t.y !== 0);
      if (!options?.resizeFromCenter && !hasLayerTranslate) {
        nudgePanForCanvasPixelDelta(dW, dH);
      }
    },
    [editor, resizeCanvas, offsetAllPaintLayersTransform, nudgePanForCanvasPixelDelta]
  );

  // ─── Zoom handlers ─────────────────────────────────────────────
  const handleZoomIn = useCallback(() => {
    const { zoom } = editor.getState();
    setZoom(zoom * 1.3);
  }, [editor, setZoom]);
  const handleZoomOut = useCallback(
    () => {
      const { zoom } = editor.getState();
      setZoom(zoom / 1.3);
    },
    [editor, setZoom]
  );
  /**
   * Fit the whole artboard into the viewport, below the floating tool bar,
   * and centre it there. Falls back to 100% when the viewport size is not yet
   * known. `setZoom` clamps the result to the sketch zoom range.
   */
  const handleZoomFit = useCallback(() => {
    const canvas = canvasRef.current;
    const viewport = canvas?.getViewportSize() ?? null;
    if (!canvas || !viewport) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
      return;
    }
    const { document: doc } = editor.getState();
    const topBar = canvas
      .getViewportElement()
      ?.closest(".sketch-editor")
      ?.querySelector(".sketch-tool-top-bar");
    const topInset = topBar?.getBoundingClientRect().height ?? 0;
    const fit = computeFitView(
      viewport.width,
      viewport.height,
      doc.canvas.width,
      doc.canvas.height,
      topInset
    );
    setZoom(fit.zoom);
    setPan(fit.pan);
  }, [editor, canvasRef, setZoom, setPan]);

  // ─── Crop completion ───────────────────────────────────────────
  const handleCropComplete = useCallback(
    (x: number, y: number, width: number, height: number) => {
      if (!canvasRef.current) {
        return;
      }
      editor.getState().commitPendingEdit();
      reconcileAllLayerTransforms();
      finalizeCanvasCrop(x, y, width, height);
      pushHistory("crop");
    },
    [editor, pushHistory, canvasRef, reconcileAllLayerTransforms, finalizeCanvasCrop]
  );

  const handleCropCanvasToActiveLayerVisiblePixels = useCallback(() => {
    const activeLayerId = document.activeLayerId;
    const activeLayer = document.layers.find(
      (layer) => layer.id === activeLayerId
    );
    if (
      !activeLayerId ||
      !canvasRef.current ||
      !activeLayer ||
      activeLayer.type === "group" ||
      activeLayer.type === "mask"
    ) {
      return;
    }

    const source = canvasRef.current.snapshotLayerCanvas(activeLayerId);
    if (!source) {
      return;
    }

    const probe = window.document.createElement("canvas");
    probe.width = document.canvas.width;
    probe.height = document.canvas.height;
    const probeCtx = probe.getContext("2d");
    if (!probeCtx) {
      return;
    }

    const compositeOffset = getLayerGeometry(activeLayer, source, { width: source.width, height: source.height }).compositeOffset;
    drawLayerSnapshotWithTransform(
      probeCtx,
      source,
      compositeOffset,
      activeLayer.transform
    );

    const cropBounds = getNonTransparentCanvasBounds(probe);
    if (!cropBounds) {
      return;
    }

    editor.getState().commitPendingEdit();
    reconcileAllLayerTransforms();
    finalizeCanvasCrop(
      cropBounds.x,
      cropBounds.y,
      cropBounds.width,
      cropBounds.height
    );
    pushHistory("crop to active layer visible pixels");
  }, [
    editor,
    document.activeLayerId,
    document.layers,
    document.canvas.width,
    document.canvas.height,
    canvasRef,
    pushHistory,
    reconcileAllLayerTransforms,
    finalizeCanvasCrop
  ]);

  const handleCropCanvasToActiveLayerExtents = useCallback(() => {
    const activeLayerId = document.activeLayerId;
    const activeLayer = document.layers.find(
      (layer) => layer.id === activeLayerId
    );
    if (
      !activeLayerId ||
      !canvasRef.current ||
      !activeLayer ||
      activeLayer.type === "group" ||
      activeLayer.type === "mask"
    ) {
      return;
    }

    const source = canvasRef.current.snapshotLayerCanvas(activeLayerId);
    if (!source) {
      return;
    }

    const compositeOffset = getLayerGeometry(activeLayer, source, { width: source.width, height: source.height }).compositeOffset;
    const cropBounds = getTransformedLayerExtents(
      source,
      compositeOffset,
      activeLayer.transform
    );

    editor.getState().commitPendingEdit();
    reconcileAllLayerTransforms();
    finalizeCanvasCrop(
      cropBounds.x,
      cropBounds.y,
      cropBounds.width,
      cropBounds.height
    );
    pushHistory("crop to active layer extents");
  }, [
    editor,
    document.activeLayerId,
    document.layers,
    canvasRef,
    pushHistory,
    reconcileAllLayerTransforms,
    finalizeCanvasCrop
  ]);

  const handleCropCanvasToSelection = useCallback(() => {
    const store = editor.getState();
    const sel = store.selection;
    if (!sel) return;
    const bounds = getSelectionBounds(sel);
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return;

    // Clamp the selection bbox to the current canvas: a selection mask
    // can extend outside the document (e.g. after nudging the mask off
    // the canvas, or when the mask grid was bigger than the doc to
    // begin with). Cropping to the raw bbox then produces a canvas that
    // overshoots the visible area on one or more sides, leaving an
    // empty strip and making the crop look imprecise. Intersect with
    // [0, 0, docW, docH] before passing to finalizeCanvasCrop.
    const { width: docW, height: docH } = store.document.canvas;
    const minX = Math.max(0, bounds.x);
    const minY = Math.max(0, bounds.y);
    const maxX = Math.min(docW, bounds.x + bounds.width);
    const maxY = Math.min(docH, bounds.y + bounds.height);
    const cropW = maxX - minX;
    const cropH = maxY - minY;
    if (cropW <= 0 || cropH <= 0) {
      // Selection lies entirely outside the canvas — nothing meaningful
      // to crop to. Clear the selection but skip the crop so the user
      // doesn't end up with a zero-sized document.
      store.setSelection(null);
      return;
    }

    editor.getState().commitPendingEdit();
    reconcileAllLayerTransforms();
    finalizeCanvasCrop(minX, minY, cropW, cropH);
    // Drop the selection: after the canvas is cropped to the bbox, the
    // selection's document-space origin no longer points anywhere
    // meaningful (it referred to the pre-crop document) and showing it
    // at the wrong place is more confusing than just clearing it.
    editor.getState().setSelection(null);
    pushHistory("crop to selection");
  }, [editor, reconcileAllLayerTransforms, finalizeCanvasCrop, pushHistory]);

  // ─── Context menu ──────────────────────────────────────────────
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
  } | null>(null);

  const handleContextMenu = useCallback((x: number, y: number) => {
    setContextMenu({ x, y });
  }, []);

  const handleContextMenuClose = useCallback(() => {
    setContextMenu(null);
  }, []);

  // ─── Transform context menu (right-click inside bounding box) ──
  const [transformContextMenu, setTransformContextMenu] = useState<{
    x: number;
    y: number;
  } | null>(null);

  const handleTransformContextMenu = useCallback((x: number, y: number) => {
    setTransformContextMenu({ x, y });
  }, []);

  const handleTransformContextMenuClose = useCallback(() => {
    setTransformContextMenu(null);
  }, []);

  // ─── Clipboard (cut / copy / paste) ─────────────────────────────
  const clipboardCanvasRef = useRef<HTMLCanvasElement | null>(null);

  /** Copy the selected region (or full layer) to the internal clipboard. */
  const handleCopy = useCallback((): Point | null => {
    if (!canvasRef.current) {
      return null;
    }
    const layerId = document.activeLayerId;
    if (!layerId) {
      return null;
    }
    const layer = document.layers.find((l) => l.id === layerId);
    if (!layer) {
      return null;
    }
    const snapshot = canvasRef.current.snapshotLayerCanvas(layerId);
    if (!snapshot) {
      return null;
    }

    const sel = editor.getState().selection;
    const tmp = buildSketchInternalClipboardCanvas({
      snapshot,
      layer,
      documentCanvasWidth: document.canvas.width,
      documentCanvasHeight: document.canvas.height,
      selection: sel
    });
    if (!tmp) {
      return null;
    }

    clipboardCanvasRef.current = tmp;
    writeImageCanvasToSystemClipboardPng(tmp);
    // A selection copy starts at the selection's top-left; a whole-layer copy
    // is the layer raster, which starts at the layer's composite offset.
    const bounds = sel && selectionHasAnyPixels(sel) ? getSelectionBounds(sel) : null;
    if (bounds && bounds.width > 0 && bounds.height > 0) {
      return { x: bounds.x, y: bounds.y };
    }
    return getLayerGeometry(layer, snapshot, {
      width: document.canvas.width,
      height: document.canvas.height
    }).compositeOffset;
  }, [
    editor,
    canvasRef,
    document.activeLayerId,
    document.layers,
    document.canvas.width,
    document.canvas.height
  ]);

  /** Cut = copy + clear selection region. */
  const handleCut = useCallback(() => {
    handleCopy();
    handleClearLayer();
  }, [handleCopy, handleClearLayer]);

  /**
   * Paste from the OS clipboard and/or the in-app pixel buffer.
   * @param preferInternalClipboardFirst — When true (Ctrl+Shift+V), use the in-app buffer first
   *   so masked in-sketch copies keep correct alpha; default Ctrl+V prefers other apps' clipboard.
   */
  const handlePaste = useCallback(
    async (
      preferInternalClipboardFirst = false,
      options?: HandlePasteOptions
    ) => {
      if (!canvasRef.current) {
        return;
      }
      // Read the live store rather than the closure document so that
      // callers like `handleLayerViaCopy` — which add a new layer and
      // immediately paste into it inside the same tick — can target the
      // freshly-added layer. The React closure still holds the
      // pre-add document and would otherwise miss the new layer.
      const liveDoc = editor.getState().document;
      const layerId = options?.targetLayerId ?? liveDoc.activeLayerId;
      if (!layerId) {
        return;
      }

      // Vector layers hold no pixels, and locked layers reject pixel edits.
      if (
        liveDoc.layers.some(
          (layer) => layer.id === layerId && (layer.type === "vector" || layer.locked)
        )
      ) {
        return;
      }
      const imageToPaste = await resolveSketchPasteImageCanvas({
        internalBuffer: clipboardCanvasRef.current,
        preferInternalClipboardFirst
      });
      if (!imageToPaste) {
        return;
      }

      if (options?.recordHistory !== false) {
        pushHistory("paste", undefined, { timing: "before" });
      }

      const pasteSnapshot = canvasRef.current.snapshotLayerCanvas(layerId);
      if (!pasteSnapshot) {
        return;
      }
      const ctx = pasteSnapshot.getContext("2d");
      if (!ctx) {
        return;
      }

      const layer = liveDoc.layers.find((l) => l.id === layerId);
      if (!layer) {
        return;
      }
      const offset = getLayerGeometry(
        layer,
        pasteSnapshot,
        {
          width: liveDoc.canvas.width,
          height: liveDoc.canvas.height
        }
      ).compositeOffset;

      const pasteDoc =
        options && "pasteAnchorDocument" in options
          ? options.pasteAnchorDocument ?? null
          : canvasRef.current.getPasteAnchorDocumentPoint();
      const sel = editor.getState().selection;
      const bounds = sel ? getSelectionBounds(sel) : null;

      drawSketchPasteOnLayerContext(ctx, imageToPaste, {
        offset,
        pasteAnchorDocument: pasteDoc,
        selectionBounds: bounds
      });

      canvasRef.current.restoreLayerCanvas(layerId, pasteSnapshot);
      syncPixelLayerFromCanvas(layerId);
      canvasRef.current.redrawDisplay();
    },
    [
      editor,
      canvasRef,
      document.activeLayerId,
      document.canvas.height,
      document.canvas.width,
      document.layers,
      pushHistory,
      syncPixelLayerFromCanvas
    ]
  );

  /**
   * Photoshop-style paste: create a NEW layer containing the resolved
   * clipboard image, anchored so the image is centered on the last known
   * pointer position (falling back to the document center). Returns the
   * new layer id (or null when nothing was on the clipboard).
   *
   * Pasting into a fresh, doc-sized layer avoids two pitfalls of the
   * paste-into-active-layer flow: the image isn't clipped by the active
   * layer's content-bounds, and existing pixels can't be visually
   * "lost" by an unexpected composite. The active layer is left
   * untouched; the new layer becomes active.
   */
  const handlePasteAsNewLayer = useCallback(
    async (
      createLayer: () => string | null,
      options?: { preferInternalClipboardFirst?: boolean }
    ): Promise<string | null> => {
      if (!canvasRef.current) {
        return null;
      }
      const imageToPaste = await resolveSketchPasteImageCanvas({
        internalBuffer: clipboardCanvasRef.current,
        preferInternalClipboardFirst:
          options?.preferInternalClipboardFirst ?? false
      });
      if (!imageToPaste) {
        return null;
      }

      // One undo step removes the new layer with its pixels, so the
      // checkpoint goes before the layer exists and `createLayer` records
      // no history of its own.
      pushHistory("paste", undefined, { timing: "before" });
      const newLayerId = createLayer();
      if (!newLayerId) {
        return null;
      }
      // Materialize a doc-sized canvas in the runtime so snapshot/restore
      // operate on a real buffer. Without this, `snapshotLayerCanvas`
      // returns null on the freshly-added layer (reconciliation hasn't
      // run yet) and the paste silently bails.
      canvasRef.current.setLayerData(newLayerId, null);

      const snapshot = canvasRef.current.snapshotLayerCanvas(newLayerId);
      if (!snapshot) {
        return newLayerId;
      }
      const ctx = snapshot.getContext("2d");
      if (!ctx) {
        return newLayerId;
      }

      const liveDoc = editor.getState().document;
      const docWidth = liveDoc.canvas.width;
      const docHeight = liveDoc.canvas.height;
      const anchor =
        canvasRef.current.getPasteAnchorDocumentPoint() ?? {
          x: Math.round(docWidth / 2),
          y: Math.round(docHeight / 2)
        };
      const destX = Math.round(anchor.x - imageToPaste.width / 2);
      const destY = Math.round(anchor.y - imageToPaste.height / 2);
      ctx.drawImage(imageToPaste, destX, destY);

      canvasRef.current.restoreLayerCanvas(newLayerId, snapshot);
      syncPixelLayerFromCanvas(newLayerId);
      canvasRef.current.redrawDisplay();
      return newLayerId;
    },
    [editor, canvasRef, pushHistory, syncPixelLayerFromCanvas]
  );

  const handleImportPsd = useCallback(
    async (file: File) => {
      let next: SketchDocument;
      let unsupportedBlendKeys: string[];
      try {
        const psd = decodePsd(new Uint8Array(await file.arrayBuffer()));
        unsupportedBlendKeys = psd.unsupportedBlendKeys;
        // Decoding can take a while. Build on the document as it is now.
        editor.getState().commitPendingEdit();
        next = importPsdIntoSketch(
          editor.getState().document,
          psd,
          file.name.replace(/\.psd$/i, ""),
          pixelsToPngDataUrl
        );
      } catch (error) {
        notifyMutationError("import the PSD", error);
        return;
      }
      pushHistory("import PSD", undefined, { timing: "before" });
      const { document: current, replaceDocument } = editor.getState();
      const resized =
        next.canvas.width !== current.canvas.width ||
        next.canvas.height !== current.canvas.height;
      if (resized) {
        resizeCanvas(next.canvas.width, next.canvas.height);
      }
      replaceDocument(next);
      if (resized) {
        handleZoomFit();
      }
      if (unsupportedBlendKeys.length > 0) {
        useNotificationStore.getState().addNotification({
          type: "warning",
          content: `Imported as Normal: Photoshop blend modes ${unsupportedBlendKeys
            .map((key) => `"${key.trim()}"`)
            .join(", ")} have no sketch equivalent.`
        });
      }
    },
    [editor, pushHistory, resizeCanvas, handleZoomFit]
  );

  /** Import a dropped or externally-provided image file as a new layer. */
  const handleDropImage = useCallback(
    async (file: File) => {
      if (!canvasRef.current) {
        return;
      }
      if (isPsdFile(file)) {
        await handleImportPsd(file);
        return;
      }
      if (!file.type.startsWith("image/")) {
        return;
      }

      if (file.type === "image/svg+xml" || file.name.toLowerCase().endsWith(".svg")) {
        try {
          editor.getState().addVectorLayer(file.name.replace(/\.svg$/i, ""), await file.text());
        } catch (error) {
          notifyMutationError("import the SVG layer", error);
        }
        return;
      }
      const bitmap = await createImageBitmap(file);
      const tmp = window.document.createElement("canvas");
      tmp.width = bitmap.width;
      tmp.height = bitmap.height;
      const tmpCtx = tmp.getContext("2d");
      if (tmpCtx) {
        tmpCtx.drawImage(bitmap, 0, 0);
      }
      bitmap.close();

      // A dropped file becomes its own layer at the document origin, as a
      // dropped asset or a paste does. Drawing it into the active layer put
      // it wherever that layer had been moved and clipped it to the
      // layer's pixels. One undo step removes the layer with its pixels.
      pushHistory("drop image", undefined, { timing: "before" });
      const layerId = editor
        .getState()
        .addLayer(file.name.replace(/\.[^.]+$/, "") || undefined);
      // The runtime creates the new layer's canvas only on the next render,
      // so create it now.
      canvasRef.current.setLayerData(layerId, null);
      const snapshot = canvasRef.current.snapshotLayerCanvas(layerId);
      const ctx = snapshot?.getContext("2d");
      if (!snapshot || !ctx) {
        return;
      }
      ctx.drawImage(tmp, 0, 0);

      canvasRef.current.restoreLayerCanvas(layerId, snapshot);
      syncPixelLayerFromCanvas(layerId);
      canvasRef.current.redrawDisplay();
    },
    [editor, canvasRef, pushHistory, syncPixelLayerFromCanvas, handleImportPsd]
  );

  const handleDropAsset = useCallback(
    async (asset: Asset) => {
      try {
        const assetUri = `asset://${asset.id}`;
        const sourceUrl = resolveAssetUri(asset.get_url ?? assetUri);
        const response = await fetch(sourceUrl);
        if (!response.ok) {
          throw new Error(`Failed to load dropped asset ${asset.id}`);
        }
        const blob = await response.blob();
        const bitmap = await createImageBitmap(blob);
        // The download can take seconds. Build on the document as it is now,
        // not as it was at the drop, so strokes made meanwhile are kept.
        const liveDoc = editor.getState().document;
        const nextLayer = createDefaultLayer(
          asset.name || `Imported ${liveDoc.layers.length + 1}`,
          "raster",
          bitmap.width,
          bitmap.height
        );
        bitmap.close();
        nextLayer.locked = true;
        nextLayer.exposedAsInput = false;
        nextLayer.exposedAsOutput = false;
        nextLayer.imageReference = {
          uri: assetUri,
          naturalWidth: nextLayer.contentBounds.width,
          naturalHeight: nextLayer.contentBounds.height,
          objectFit: "fill"
        };

        // Add the layer to the document as it is after the fetch, and keep
        // undo history: `setDocument` would reset it.
        pushHistory("import asset", undefined, { timing: "before" });
        const { document: liveDocument, replaceDocument } = editor.getState();
        replaceDocument({
          ...liveDocument,
          layers: [...liveDocument.layers, nextLayer],
          activeLayerId: nextLayer.id,
          metadata: {
            ...liveDocument.metadata,
            updatedAt: new Date().toISOString()
          }
        });
      } catch (error) {
        console.error("Failed to import dropped asset:", error);
      }
    },
    [editor, pushHistory]
  );

  // ─── Adjustment preview (auto-apply with snapshot) ─────────────
  const adjustmentBaseRef = useRef<HTMLCanvasElement | null>(null);
  const [adjBrightness, setAdjBrightness] = useState(0);
  const [adjContrast, setAdjContrast] = useState(0);
  const [adjSaturation, setAdjSaturation] = useState(0);
  const adjustDebounceRef = useRef<number | null>(null);

  const handleAdjustmentPreview = useCallback(
    (brightness: number, contrast: number, saturation: number) => {
      if (!canvasRef.current) {
        return;
      }
      const layerId = document.activeLayerId;
      if (!layerId) {
        return;
      }
      if (editor.getState().document.layers.some((layer) => layer.id === layerId && layer.type === "vector")) {
        return;
      }
      const allZero =
        brightness === 0 && contrast === 0 && saturation === 0;
      if (allZero) {
        if (adjustmentBaseRef.current !== null) {
          canvasRef.current.restoreLayerCanvas(
            layerId,
            adjustmentBaseRef.current
          );
          syncPixelLayerFromCanvas(layerId);
        }
        return;
      }
      if (adjustmentBaseRef.current === null) {
        // The preview is recorded as one edit when applied. Record a pending
        // stroke first so it keeps its own undo step.
        editor.getState().commitPendingEdit();
        adjustmentBaseRef.current =
          canvasRef.current.snapshotLayerCanvas(layerId);
      }
      if (adjustmentBaseRef.current) {
        canvasRef.current.restoreLayerCanvas(
          layerId,
          adjustmentBaseRef.current
        );
      }
      canvasRef.current.applyAdjustments(brightness, contrast, saturation);
      syncPixelLayerFromCanvas(layerId);
    },
    [document.activeLayerId, editor, syncPixelLayerFromCanvas, canvasRef]
  );

  /** Commit the current adjustment preview — exactly one undo step. */
  const handleApplyAdjustments = useCallback(() => {
    if (adjustmentBaseRef.current !== null) {
      pushHistory("adjustments");
    }
    adjustmentBaseRef.current = null;
    setAdjBrightness(0);
    setAdjContrast(0);
    setAdjSaturation(0);
  }, [pushHistory]);

  /** Cancel adjustment preview — restore the original pixels, no undo step. */
  const handleCancelAdjustments = useCallback(() => {
    if (!canvasRef.current) {
      return;
    }
    const layerId = document.activeLayerId;
    if (!layerId) {
      return;
    }
    if (adjustmentBaseRef.current !== null) {
      canvasRef.current.restoreLayerCanvas(
        layerId,
        adjustmentBaseRef.current
      );
      syncPixelLayerFromCanvas(layerId);
      adjustmentBaseRef.current = null;
    }
    setAdjBrightness(0);
    setAdjContrast(0);
    setAdjSaturation(0);
  }, [document.activeLayerId, syncPixelLayerFromCanvas, canvasRef]);

  /** Invert colors of the active layer (respects selection mask). */
  const handleInvertLayerColors = useCallback(() => {
    if (!canvasRef.current) {
      return;
    }
    const layerId = document.activeLayerId;
    if (!layerId) {
      return;
    }
    if (editor.getState().document.layers.some((layer) => layer.id === layerId && layer.type === "vector")) {
      return;
    }
    const sel = editor.getState().selection;
    const hasSelection = sel && selectionHasAnyPixels(sel);
    pushHistory("invert colors", undefined, { timing: "before" });
    canvasRef.current.invertLayerColors(hasSelection ? sel : null);
    syncPixelLayerFromCanvas(layerId);
    syncSketchOutputsNow();
  }, [editor, document.activeLayerId, pushHistory, syncPixelLayerFromCanvas, syncSketchOutputsNow, canvasRef]);

  // Auto-apply adjustments with 100ms debounce
  useEffect(() => {
    if (adjustDebounceRef.current !== null) {
      clearTimeout(adjustDebounceRef.current);
    }
    adjustDebounceRef.current = window.setTimeout(() => {
      handleAdjustmentPreview(adjBrightness, adjContrast, adjSaturation);
      adjustDebounceRef.current = null;
    }, 100);
    return () => {
      if (adjustDebounceRef.current !== null) {
        clearTimeout(adjustDebounceRef.current);
      }
    };
  }, [adjBrightness, adjContrast, adjSaturation, handleAdjustmentPreview]);

  return {
    nudgePanForCanvasPixelDelta,
    handleCanvasResize,
    handleCanvasResizeStart,
    handleCanvasResizeDrag,
    handleZoomIn,
    handleZoomOut,
    handleZoomFit,
    handleCropComplete,
    handleCropCanvasToActiveLayerVisiblePixels,
    handleCropCanvasToActiveLayerExtents,
    handleCropCanvasToSelection,
    finalizeCanvasCrop,
    handleClearLayer,
    handleFillLayerWithColor,
    handleTrimLayerToBounds,
    contextMenu,
    handleContextMenu,
    handleContextMenuClose,
    transformContextMenu,
    handleTransformContextMenu,
    handleTransformContextMenuClose,
    handleCopy,
    handleCut,
    handlePaste,
    handlePasteAsNewLayer,
    handleDropImage,
    handleDropAsset,
    handleImportPsd,
    adjBrightness,
    adjContrast,
    adjSaturation,
    setAdjBrightness,
    setAdjContrast,
    setAdjSaturation,
    handleApplyAdjustments,
    handleCancelAdjustments,
    handleInvertLayerColors
  };
}
