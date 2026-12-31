/**
 * Canvas2DRuntime
 *
 * Canvas2D implementation of the SketchRuntime interface.
 * Thin facade that delegates to focused sub-modules under `./canvas2d/`.
 *
 * Accepts an external Map for layer canvas storage so that existing
 * hooks (usePointerHandlers) can continue to access layer canvases
 * directly via ref during the migration.
 */

import { getVectorSourceImage, setVectorSource } from "./vectorSource.js";
import { fitImageRect } from "./canvasUtils.js";

import type {
  SketchRuntime,
  ActiveStrokeInfo,
  DirtyRect,
  ResolvedLayerBitmap
} from "./types.js";
import type {
  LayerContentBounds,
  LayerEffect,
  LayerImageObjectFit,
  Selection,
  SketchDocument
} from "../types/index.js";
import {
  getCanvasRasterBounds,
  setCanvasRasterBounds
} from "../transform/geometry/layerGeometry.js";

import {
  getDefaultRasterBounds,
  deserializeLayerData,
  getLayerDataFromCanvas,
  getCanvasSerializedData
} from "./canvas2d/layerIO.js";
import { asResolvedMediaUrl, type MediaPort, type ResolvedMediaUrl } from "@nodetool-ai/editor-kit/ports";
import { combineSelections } from "@nodetool-ai/image-editor/raster.js";
import {
  trimSelectionMask,
  type SelectionCombineOp
} from "../selection/index.js";
import { evaluateLayerEffectsCPU } from "./canvas2d/resolvedOutput.js";
import {
  compositeToDisplayCanvas,
  renderDocumentComposite,
  drawLayerToContext as drawLayerToContextFn,
  type StrokeTempState
} from "./canvas2d/composite.js";
import {
  reconcileLayerToDocumentSpace as reconcileLayerFn,
  cropLayers as cropLayersFn,
  flipLayer as flipLayerFn,
  rotateLayer180 as rotateLayer180Fn,
  nudgeLayer as nudgeLayerFn,
  applyAdjustments as applyAdjustmentsFn,
  invertLayerColors as invertLayerColorsFn
} from "./canvas2d/reconcile.js";
import {
  flattenToDataUrl as flattenToDataUrlFn,
  getMaskDataUrl as getMaskDataUrlFn,
  flattenVisible as flattenVisibleFn,
  flattenToCanvas as flattenToCanvasFn,
  renderLayerToCanvas as renderLayerToCanvasFn,
  readbackComposite as readbackCompositeFn,
  clearLayerBySelectionMask as clearLayerBySelectionMaskFn,
  fillLayerBySelectionMask as fillLayerBySelectionMaskFn,
  applyLayerSourceBySelectionMask as applyLayerSourceBySelectionMaskFn,
  trimLayerToBounds as trimLayerToBoundsFn,
  mergeLayerDown as mergeLayerDownFn
} from "./canvas2d/maskAndExport.js";

export class Canvas2DRuntime implements SketchRuntime {
  /**
   * Off-screen layer canvases keyed by layer ID.
   * This map is shared with the React hooks that created the runtime,
   * so changes here are visible to pointer handlers and vice-versa.
   */
  private layerCanvases: Map<string, HTMLCanvasElement>;

  /** Reusable temp canvas for stroke compositing. */
  private strokeTempCanvas: HTMLCanvasElement | null = null;
  /** CPU-side selection snapshot for tool flows that route commits through the runtime. */
  private currentSelection: Selection | null = null;
  /** Temp canvas for FX-evaluated layer content. */
  private fxTempCanvas: HTMLCanvasElement | null = null;

  /**
   * FX result cache: avoids recomputing effects on every composite when
   * neither the source raster nor effect params have changed.
   * Keyed by layer ID → { serialized effect params, cached result canvas }.
   */
  private fxCache: Map<string, { key: string; canvas: HTMLCanvasElement }> = new Map();

  /**
   * Current zoom level, updated by the compositing hook so that
   * the checkerboard pattern can maintain a constant screen-pixel size.
   */
  zoom = 1;

  /**
   * Generation counter per layer for setLayerData. Each call increments the
   * generation; img.onload checks it and bails out if superseded, preventing
   * a stale (e.g. pre-stroke) image from overwriting live-painted pixels.
   */
  private layerLoadGenerations: Map<string, number> = new Map();

  /** Dedicated readback canvas for readbackComposite. */
  private readbackCanvas: HTMLCanvasElement | null = null;

  constructor(layerCanvases?: Map<string, HTMLCanvasElement>, private readonly media?: MediaPort) {
    this.layerCanvases = layerCanvases ?? new Map();
  }

  // ─── Bound callbacks for sub-module injection ──────────────────────────

  /**
   * Bound wrapper for evaluateLayerEffects so sub-module functions receive a
   * stable callback without needing to manage `this` binding themselves.
   */
  private readonly boundEvaluateLayerEffects = (
    layerId: string,
    source: HTMLCanvasElement,
    effects: LayerEffect[]
  ): ResolvedLayerBitmap => this.evaluateLayerEffects(layerId, source, effects);

  private readonly boundRenderDocComposite = (
    ctx: CanvasRenderingContext2D,
    doc: SketchDocument,
    isolatedLayerId: string | null | undefined,
    activeStroke: ActiveStrokeInfo | null
  ): void => {
    this.renderDocumentCompositeToContext(ctx, doc, isolatedLayerId, activeStroke);
  };

  private readonly boundDrawLayerToContext = (
    ctx: CanvasRenderingContext2D,
    doc: SketchDocument,
    layerId: string,
    includeOpacity?: boolean
  ): void => {
    drawLayerToContextFn(
      ctx,
      doc,
      layerId,
      this.layerCanvases,
      this.boundEvaluateLayerEffects,
      includeOpacity
    );
  };

  // ─── Layer canvas management ─────────────────────────────────────────

  getOrCreateLayerCanvas(
    layerId: string,
    width: number,
    height: number
  ): HTMLCanvasElement {
    let canvas = this.layerCanvases.get(layerId);
    if (!canvas) {
      canvas = window.document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      // Acquire the 2D context immediately so the canvas always has an active
      // rendering context. copyExternalImageToTexture (used by WebGPURuntime)
      // requires the source canvas to have been initialized with a context.
      canvas.getContext("2d", { willReadFrequently: true });
      setCanvasRasterBounds(canvas, { x: 0, y: 0, width, height });
      this.layerCanvases.set(layerId, canvas);
    }
    return canvas;
  }

  getLayerCanvas(layerId: string): HTMLCanvasElement | undefined {
    return this.layerCanvases.get(layerId);
  }

  deleteLayerCanvas(layerId: string): void {
    this.supersedePendingLoad(layerId);
    this.layerCanvases.delete(layerId);
  }

  /**
   * Invalidate any image load still in flight for a layer, so it cannot
   * redraw over pixels written since or recreate a deleted layer. Returns the
   * generation of the caller's own load.
   */
  private supersedePendingLoad(layerId: string): number {
    const gen = (this.layerLoadGenerations.get(layerId) ?? 0) + 1;
    this.layerLoadGenerations.set(layerId, gen);
    return gen;
  }

  invalidateLayer(layerId: string): void {
    // Canvas2D reads directly from the authoritative layer canvases, so
    // there is no extra invalidation work to do here — except clearing
    // the FX result cache so effects are recomputed from the new source.
    this.fxCache.delete(layerId);
  }

  // ─── Compositing ─────────────────────────────────────────────────────

  compositeToDisplay(
    targetCanvas: HTMLCanvasElement,
    doc: SketchDocument,
    isolatedLayerId: string | null | undefined,
    activeStroke: ActiveStrokeInfo | null,
    dirtyRect?: DirtyRect | null,
    viewportZoom?: number
  ): void {
    if (
      viewportZoom != null &&
      Number.isFinite(viewportZoom) &&
      viewportZoom > 0
    ) {
      this.zoom = viewportZoom;
    }
    const nextState = compositeToDisplayCanvas(
      targetCanvas,
      doc,
      isolatedLayerId,
      activeStroke,
      this.zoom,
      this.layerCanvases,
      this.boundEvaluateLayerEffects,
      this.getStrokeTempState(),
      dirtyRect
    );
    this.applyStrokeTempState(nextState);
  }

  // ─── Internal compositing helpers ────────────────────────────────────

  private getStrokeTempState(): StrokeTempState {
    return { strokeTempCanvas: this.strokeTempCanvas };
  }

  private applyStrokeTempState(state: StrokeTempState): void {
    this.strokeTempCanvas = state.strokeTempCanvas;
  }

  /**
   * Render document pixels only: visibility, opacity, blend modes, transforms,
   * effects, and optional active-stroke preview. This excludes display-only
   * chrome such as the checkerboard background.
   */
  private renderDocumentCompositeToContext(
    ctx: CanvasRenderingContext2D,
    doc: SketchDocument,
    isolatedLayerId: string | null | undefined,
    activeStroke: ActiveStrokeInfo | null
  ): void {
    const nextState = renderDocumentComposite(
      ctx,
      doc,
      isolatedLayerId,
      activeStroke,
      this.layerCanvases,
      this.boundEvaluateLayerEffects,
      this.getStrokeTempState()
    );
    this.applyStrokeTempState(nextState);
  }

  // ─── Readback / export ───────────────────────────────────────────────

  getLayerData(layerId: string): string | null {
    const canvas = this.layerCanvases.get(layerId);
    if (!canvas) {
      return null;
    }
    return getLayerDataFromCanvas(canvas);
  }

  snapshotLayerCanvas(layerId: string): HTMLCanvasElement | null {
    const source = this.layerCanvases.get(layerId);
    if (!source) {
      return null;
    }
    const snapshot = window.document.createElement("canvas");
    snapshot.width = source.width;
    snapshot.height = source.height;
    setVectorSource(snapshot, getVectorSourceImage(source) ?? null);
    const rasterBounds = getCanvasRasterBounds(source);
    if (rasterBounds) {
      setCanvasRasterBounds(snapshot, rasterBounds);
    }
    const ctx = snapshot.getContext("2d");
    if (ctx) {
      ctx.drawImage(source, 0, 0);
    }
    return snapshot;
  }

  flattenToDataUrl(doc: SketchDocument): string {
    return flattenToDataUrlFn(doc, this.boundRenderDocComposite);
  }

  getMaskDataUrl(doc: SketchDocument): string | null {
    return getMaskDataUrlFn(doc, this.boundDrawLayerToContext);
  }

  flattenVisible(doc: SketchDocument): string {
    return flattenVisibleFn(doc, this.boundRenderDocComposite);
  }

  flattenToCanvas(doc: SketchDocument): HTMLCanvasElement | null {
    return flattenToCanvasFn(doc, this.boundRenderDocComposite);
  }

  renderLayerToCanvas(
    doc: SketchDocument,
    layerId: string
  ): HTMLCanvasElement | null {
    return renderLayerToCanvasFn(doc, layerId, this.boundDrawLayerToContext);
  }

  // ─── Layer operations ────────────────────────────────────────────────

  setLayerData(
    layerId: string,
    data: string | null,
    bounds: LayerContentBounds,
    onComplete?: () => void,
    imageFit?: LayerImageObjectFit
  ): void {
    const gen = this.supersedePendingLoad(layerId);
    // Short-circuit: if the data we're being asked to hydrate from is the
    // SAME string we just serialized off of this layer's live canvas, the
    // canvas is already pixel-identical. Re-decoding and redrawing would
    // race with any stroke painted onto the live canvas between the
    // serialize and this call, intermittently wiping just-drawn pixels.
    const existing = this.layerCanvases.get(layerId);
    if (
      existing &&
      data != null &&
      getCanvasSerializedData(existing) === data
    ) {
      onComplete?.();
      return;
    }
    const defaultBounds = getDefaultRasterBounds(bounds);
    const decoded = deserializeLayerData(data, defaultBounds);
    const desiredWidth = decoded.bounds.width;
    const desiredHeight = decoded.bounds.height;

    if (!decoded.image) {
      // No image: resize and clear immediately (canvas is already blank).
      const canvas = this.getOrCreateLayerCanvas(
        layerId,
        desiredWidth,
        desiredHeight
      );
      if (canvas.width !== desiredWidth || canvas.height !== desiredHeight) {
        canvas.width = desiredWidth;
        canvas.height = desiredHeight;
      } else {
        canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
      }
      setVectorSource(canvas, null);
      setCanvasRasterBounds(canvas, decoded.bounds);
      onComplete?.();
      return;
    }

    /** Shared finalization: resize canvas, draw the decoded source, and notify. */
    const finalize = (source: ImageBitmap | HTMLImageElement) => {
      const isImageBitmap =
        typeof ImageBitmap !== "undefined" && source instanceof ImageBitmap;
      // Bail out if a newer setLayerData call has already taken over.
      if (this.layerLoadGenerations.get(layerId) !== gen) {
        if (isImageBitmap) {
          source.close();
        }
        return;
      }
      const canvas = this.getOrCreateLayerCanvas(
        layerId,
        desiredWidth,
        desiredHeight
      );
      if (canvas.width !== desiredWidth || canvas.height !== desiredHeight) {
        // Assigning width/height also clears the canvas; no clearRect needed.
        canvas.width = desiredWidth;
        canvas.height = desiredHeight;
      } else {
        canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
      }
      setCanvasRasterBounds(canvas, decoded.bounds);
      setVectorSource(canvas, source instanceof HTMLImageElement && decoded.image?.startsWith("data:image/svg+xml") ? source : null);
      const ctx = canvas.getContext("2d");
      if (ctx) {
        const sourceWidth =
          source instanceof HTMLImageElement ? source.naturalWidth : source.width;
        const sourceHeight =
          source instanceof HTMLImageElement
            ? source.naturalHeight
            : source.height;
        const rect = fitImageRect(
          sourceWidth,
          sourceHeight,
          desiredWidth,
          desiredHeight,
          imageFit
        );
        ctx.drawImage(source, rect.x, rect.y, rect.width, rect.height);
      }
      if (isImageBitmap) {
        source.close();
      }
      onComplete?.();
    };

    const source = decoded.image;
    const direct = /^(data|blob):/.test(source) ? asResolvedMediaUrl(source) : null;
    if (direct) {
      this.loadWithImageElement(direct, gen, layerId, finalize);
      return;
    }
    const media = this.media;
    if (!media) {
      const resolved = asResolvedMediaUrl(source);
      if (resolved) {
        this.loadWithImageElement(resolved, gen, layerId, finalize);
      }
      return;
    }
    const resolveForImage = async (): Promise<void> => {
      const url = await media.resolve(source);
      if (url && this.layerLoadGenerations.get(layerId) === gen) {
        this.loadWithImageElement(url, gen, layerId, finalize, () => media.release?.(url));
      } else if (url) {
        media.release?.(url);
      }
    };
    const load = typeof createImageBitmap === "function"
      ? media.readBytes(source).then((bytes) => createImageBitmap(new Blob([bytes])))
          .then(finalize, resolveForImage)
      : resolveForImage();
    void load.catch(() => {
      if (this.layerLoadGenerations.get(layerId) === gen) {
        onComplete?.();
      }
    });
  }

  private loadWithImageElement(
    src: ResolvedMediaUrl,
    gen: number,
    layerId: string,
    finalize: (source: HTMLImageElement) => void,
    release?: () => void
  ): void {
    const img = new Image();
    img.onload = () => {
      try {
        if (this.layerLoadGenerations.get(layerId) === gen) {
          finalize(img);
        }
      } finally {
        release?.();
      }
    };
    img.onerror = () => release?.();
    img.src = src;
  }

  restoreLayerCanvas(layerId: string, source: HTMLCanvasElement): void {
    this.supersedePendingLoad(layerId);
    const canvas = this.getOrCreateLayerCanvas(
      layerId,
      source.width,
      source.height
    );
    if (canvas.width !== source.width || canvas.height !== source.height) {
      canvas.width = source.width;
      canvas.height = source.height;
    }
    setVectorSource(canvas, getVectorSourceImage(source) ?? null);
    setCanvasRasterBounds(
      canvas,
      getCanvasRasterBounds(source) ?? {
        x: 0,
        y: 0,
        width: source.width,
        height: source.height
      }
    );
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return;
    }
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(source, 0, 0);
  }

  clearLayer(layerId: string): void {
    const canvas = this.layerCanvases.get(layerId);
    if (!canvas) {
      return;
    }
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }

  clearLayerRect(
    layerId: string,
    x: number,
    y: number,
    width: number,
    height: number
  ): void {
    const canvas = this.layerCanvases.get(layerId);
    if (!canvas) {
      return;
    }
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.clearRect(x, y, width, height);
    }
  }

  flipLayer(layerId: string, direction: "horizontal" | "vertical"): void {
    flipLayerFn(this.layerCanvases, layerId, direction);
  }

  rotateLayer180(layerId: string): void {
    rotateLayer180Fn(this.layerCanvases, layerId);
  }

  fillLayerWithColor(layerId: string, color: string): void {
    const canvas = this.layerCanvases.get(layerId);
    if (!canvas) {
      return;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return;
    }
    ctx.save();
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  }

  fillLayerRect(
    layerId: string,
    x: number,
    y: number,
    width: number,
    height: number,
    color: string
  ): void {
    const canvas = this.layerCanvases.get(layerId);
    if (!canvas) {
      return;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return;
    }
    ctx.save();
    ctx.fillStyle = color;
    ctx.fillRect(x, y, width, height);
    ctx.restore();
  }

  clearLayerBySelectionMask(
    layerId: string,
    offsetX: number,
    offsetY: number,
    mask: Selection
  ): void {
    clearLayerBySelectionMaskFn(this.layerCanvases, layerId, offsetX, offsetY, mask);
  }

  fillLayerBySelectionMask(
    layerId: string,
    offsetX: number,
    offsetY: number,
    mask: Selection,
    color: string
  ): void {
    fillLayerBySelectionMaskFn(this.layerCanvases, layerId, offsetX, offsetY, mask, color);
  }

  applyLayerSourceBySelectionMask(
    layerId: string,
    offsetX: number,
    offsetY: number,
    mask: Selection,
    source: CanvasImageSource,
    compositeOp: GlobalCompositeOperation = "source-over"
  ): void {
    applyLayerSourceBySelectionMaskFn(
      this.layerCanvases,
      layerId,
      offsetX,
      offsetY,
      mask,
      source,
      compositeOp
    );
  }

  nudgeLayer(layerId: string, dx: number, dy: number): void {
    nudgeLayerFn(this.layerCanvases, layerId, dx, dy);
  }

  trimLayerToBounds(
    layerId: string
  ): { data: string; bounds: LayerContentBounds } | null {
    return trimLayerToBoundsFn(this.layerCanvases, layerId);
  }

  mergeLayerDown(
    upperLayerId: string,
    lowerLayerId: string,
    doc: SketchDocument
  ): string | undefined {
    return mergeLayerDownFn(
      this.layerCanvases,
      upperLayerId,
      lowerLayerId,
      doc,
      this.boundDrawLayerToContext
    );
  }

  cropLayers(x: number, y: number, width: number, height: number): void {
    cropLayersFn(this.layerCanvases, x, y, width, height);
  }

  applyAdjustments(
    doc: SketchDocument,
    brightness: number,
    contrast: number,
    saturation: number
  ): void {
    applyAdjustmentsFn(doc, this.layerCanvases, brightness, contrast, saturation);
  }

  invertLayerColors(doc: SketchDocument, selection?: { width: number; height: number; data: Uint8ClampedArray; originX?: number; originY?: number } | null): void {
    invertLayerColorsFn(doc, this.layerCanvases, selection);
  }

  reconcileLayerToDocumentSpace(
    layerId: string,
    doc: SketchDocument
  ): string | null {
    return reconcileLayerFn(layerId, doc, this.layerCanvases);
  }

  // ─── Effects evaluation ──────────────────────────────────────────────

  evaluateLayerEffects(
    layerId: string,
    source: HTMLCanvasElement,
    effects: LayerEffect[] | null
  ): ResolvedLayerBitmap {
    const { result, fxTempCanvas } = evaluateLayerEffectsCPU(
      layerId,
      source,
      effects,
      this.fxCache,
      this.fxTempCanvas
    );
    this.fxTempCanvas = fxTempCanvas;
    return result;
  }

  getResolvedLayerOutput(
    doc: SketchDocument,
    layerId: string
  ): ResolvedLayerBitmap | null {
    const layer = doc.layers.find((l) => l.id === layerId);
    if (!layer) {
      return null;
    }
    const canvas = this.layerCanvases.get(layerId);
    if (!canvas) {
      return null;
    }
    return this.evaluateLayerEffects(layerId, canvas, layer.effects);
  }

  // ─── Composite readback ─────────────────────────────────────────────

  readbackComposite(
    doc: SketchDocument,
    isolatedLayerId: string | null | undefined,
    activeStroke: ActiveStrokeInfo | null
  ): ImageData | null {
    const { imageData, readbackCanvas } = readbackCompositeFn(
      doc,
      isolatedLayerId,
      activeStroke,
      this.boundRenderDocComposite,
      this.readbackCanvas
    );
    this.readbackCanvas = readbackCanvas;
    return imageData;
  }

  // ─── Lifecycle ───────────────────────────────────────────────────────

  setSelection(sel: Selection | null): void {
    this.currentSelection = sel;
  }

  applySelectionOverlay(
    overlay: Selection,
    op: SelectionCombineOp
  ): Selection | null {
    const normalizedOverlay = trimSelectionMask(overlay);
    if (!normalizedOverlay) {
      return this.currentSelection;
    }
    const base = op === "replace" ? null : this.currentSelection;
    const nextSelection = trimSelectionMask(combineSelections(base, normalizedOverlay, op));
    this.currentSelection = nextSelection;
    return nextSelection;
  }

  dispose(): void {
    this.layerLoadGenerations.clear();
    this.layerCanvases.clear();
    this.strokeTempCanvas = null;
    this.fxTempCanvas = null;
    this.fxCache.clear();
    this.readbackCanvas = null;
    this.currentSelection = null;
  }
}
