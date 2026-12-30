import type { MediaPort } from "@nodetool-ai/editor-kit/ports";
/**
 * WebGPURuntime
 *
 * Thin WebGPU coordinator implementing the SketchRuntime interface.
 * Delegates GPU texture management (`WebGPUTexturePool`), selection mask
 * uploads/refinement/overlay (`WebGPUSelectionMask`), frame compositing
 * (`WebGPUCompositorPass`), affine layer effects (`SketchLayerEffects`),
 * and CPU-side pixel mutations/readback (`Canvas2DRuntime`).
 */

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
import type { SelectionCombineOp } from "../selection/index.js";
import { Canvas2DRuntime } from "./Canvas2DRuntime.js";
import { SketchLayerEffects } from "./SketchLayerEffects.js";
import { WebGPUTexturePool } from "./webgpuTexturePool.js";
import {
  WebGPUSelectionMask,
  type SelectionAntsViewportParams
} from "./webgpuSelectionMask.js";
import { WebGPUCompositorPass } from "./webgpuCompositorPass.js";

export class WebGPURuntime implements SketchRuntime {
  private readonly layerCanvases: Map<string, HTMLCanvasElement>;
  private readonly cpuRuntime: Canvas2DRuntime;
  private readonly layerEffects: SketchLayerEffects;
  private readonly textures: WebGPUTexturePool;
  private readonly selectionMask: WebGPUSelectionMask;
  private readonly compositorPass: WebGPUCompositorPass;

  /**
   * Current zoom level – used to scale the checkerboard cell so
   * the visual size stays constant on screen.
   */
  zoom = 1;

  /** Called after compositing when the runtime needs continuous redraws (ants animation). */
  onNeedsRedraw?: () => void;

  private _deviceLost = false;
  private readonly _onDeviceLost?: () => void;

  constructor(
    device: GPUDevice,
    layerCanvases?: Map<string, HTMLCanvasElement>,
    onDeviceLost?: () => void,
    media?: MediaPort
  ) {
    const presentationFormat = navigator.gpu.getPreferredCanvasFormat();
    this.layerCanvases = layerCanvases ?? new Map();
    this.cpuRuntime = new Canvas2DRuntime(this.layerCanvases, media);
    this.layerEffects = new SketchLayerEffects(device);
    this.textures = new WebGPUTexturePool(device);
    this.selectionMask = new WebGPUSelectionMask(device, presentationFormat);
    this.compositorPass = new WebGPUCompositorPass(device, presentationFormat);
    this._onDeviceLost = onDeviceLost;

    device.lost.then((info) => {
      console.error("[WebGPU] Device lost:", info.message, info.reason);
      this._deviceLost = true;
      this._onDeviceLost?.();
    });
  }

  private markLayerDirty(layerId: string): void {
    this.textures.markDirty(layerId);
    this.layerEffects.invalidate(layerId);
    this.cpuRuntime.invalidateLayer(layerId);
  }

  // ─── Selection mask & overlay ────────────────────────────────────────

  setSelectionOriginOverride(pos: { x: number; y: number } | null): void {
    this.selectionMask.setSelectionOriginOverride(pos);
  }

  setSelectionPreviewMode(mode: "ants" | "mask"): void {
    this.selectionMask.setSelectionPreviewMode(mode);
  }

  setSelectionAntsOverlayCanvas(canvas: HTMLCanvasElement | null): void {
    this.selectionMask.setSelectionAntsOverlayCanvas(canvas);
  }

  setSelectionAntsViewport(params: SelectionAntsViewportParams): void {
    this.selectionMask.setSelectionAntsViewport(params);
  }

  setSelection(sel: Selection | null): void {
    this.selectionMask.setSelection(sel);
  }

  setSelectionAfterGpuOp(sel: Selection | null): void {
    this.selectionMask.setSelectionAfterGpuOp(sel);
  }

  applySelectionOverlay(
    overlay: Selection,
    op: SelectionCombineOp
  ): Selection | null {
    return this.selectionMask.applySelectionOverlay(overlay, op);
  }

  featherSelectionGpu(radius: number): Promise<Selection | null> {
    return this.selectionMask.featherSelectionGpu(radius, this._deviceLost);
  }

  expandSelectionGpu(radius: number): Promise<Selection | null> {
    return this.selectionMask.expandSelectionGpu(radius, this._deviceLost);
  }

  contractSelectionGpu(radius: number): Promise<Selection | null> {
    return this.selectionMask.contractSelectionGpu(radius, this._deviceLost);
  }

  smoothSelectionGpu(strength: number): Promise<Selection | null> {
    return this.selectionMask.smoothSelectionGpu(strength, this._deviceLost);
  }

  // ─── Display compositing ─────────────────────────────────────────────

  configureContext(canvas: HTMLCanvasElement): void {
    this.compositorPass.configureContext(canvas);
  }

  compositeToDisplay(
    targetCanvas: HTMLCanvasElement,
    doc: SketchDocument,
    isolatedLayerId: string | null | undefined,
    activeStroke: ActiveStrokeInfo | null,
    _dirtyRect?: DirtyRect | null,
    viewportZoom?: number
  ): void {
    if (this._deviceLost) {
      return;
    }
    if (
      viewportZoom != null &&
      Number.isFinite(viewportZoom) &&
      viewportZoom > 0
    ) {
      this.zoom = viewportZoom;
    }

    const needsAnimatedRedraw = this.compositorPass.compositeFrame({
      targetCanvas,
      doc,
      isolatedLayerId,
      activeStroke,
      zoom: this.zoom,
      textures: this.textures,
      selectionMask: this.selectionMask,
      layerEffects: this.layerEffects,
      layerCanvases: this.layerCanvases,
      cpuRuntime: this.cpuRuntime
    });
    if (needsAnimatedRedraw) {
      this.onNeedsRedraw?.();
    }
  }

  // ─── SketchRuntime: Layer canvas management ──────────────────────────

  getOrCreateLayerCanvas(
    layerId: string,
    width: number,
    height: number
  ): HTMLCanvasElement {
    const canvas = this.cpuRuntime.getOrCreateLayerCanvas(
      layerId,
      width,
      height
    );
    this.markLayerDirty(layerId);
    return canvas;
  }

  getLayerCanvas(layerId: string): HTMLCanvasElement | undefined {
    return this.cpuRuntime.getLayerCanvas(layerId);
  }

  deleteLayerCanvas(layerId: string): void {
    this.cpuRuntime.deleteLayerCanvas(layerId);
    this.textures.deleteLayer(layerId);
    this.layerEffects.delete(layerId);
  }

  invalidateLayer(layerId: string): void {
    this.markLayerDirty(layerId);
  }

  // ─── SketchRuntime: Readback / export ────────────────────────────────

  getLayerData(layerId: string): string | null {
    return this.cpuRuntime.getLayerData(layerId);
  }

  snapshotLayerCanvas(layerId: string): HTMLCanvasElement | null {
    return this.cpuRuntime.snapshotLayerCanvas(layerId);
  }

  flattenToDataUrl(doc: SketchDocument): string {
    return this.cpuRuntime.flattenToDataUrl(doc);
  }

  getMaskDataUrl(doc: SketchDocument): string | null {
    return this.cpuRuntime.getMaskDataUrl(doc);
  }

  flattenVisible(doc: SketchDocument): string {
    return this.cpuRuntime.flattenVisible(doc);
  }

  flattenToCanvas(doc: SketchDocument): HTMLCanvasElement | null {
    return this.cpuRuntime.flattenToCanvas(doc);
  }

  renderLayerToCanvas(
    doc: SketchDocument,
    layerId: string
  ): HTMLCanvasElement | null {
    return this.cpuRuntime.renderLayerToCanvas(doc, layerId);
  }

  // ─── SketchRuntime: Layer operations ─────────────────────────────────

  setLayerData(
    layerId: string,
    data: string | null,
    bounds: LayerContentBounds,
    onComplete?: () => void,
    imageFit?: LayerImageObjectFit
  ): void {
    this.cpuRuntime.setLayerData(
      layerId,
      data,
      bounds,
      () => {
        this.markLayerDirty(layerId);
        onComplete?.();
      },
      imageFit
    );
  }

  restoreLayerCanvas(layerId: string, source: HTMLCanvasElement): void {
    this.cpuRuntime.restoreLayerCanvas(layerId, source);
    this.markLayerDirty(layerId);
  }

  clearLayer(layerId: string): void {
    this.cpuRuntime.clearLayer(layerId);
    this.markLayerDirty(layerId);
  }

  clearLayerRect(
    layerId: string,
    x: number,
    y: number,
    width: number,
    height: number
  ): void {
    this.cpuRuntime.clearLayerRect(layerId, x, y, width, height);
    this.markLayerDirty(layerId);
  }

  flipLayer(layerId: string, direction: "horizontal" | "vertical"): void {
    this.cpuRuntime.flipLayer(layerId, direction);
    this.markLayerDirty(layerId);
  }

  rotateLayer180(layerId: string): void {
    this.cpuRuntime.rotateLayer180(layerId);
    this.markLayerDirty(layerId);
  }

  fillLayerWithColor(layerId: string, color: string): void {
    this.cpuRuntime.fillLayerWithColor(layerId, color);
    this.markLayerDirty(layerId);
  }

  fillLayerRect(
    layerId: string,
    x: number,
    y: number,
    width: number,
    height: number,
    color: string
  ): void {
    this.cpuRuntime.fillLayerRect(layerId, x, y, width, height, color);
    this.markLayerDirty(layerId);
  }

  clearLayerBySelectionMask(
    layerId: string,
    offsetX: number,
    offsetY: number,
    mask: Selection
  ): void {
    this.cpuRuntime.clearLayerBySelectionMask(layerId, offsetX, offsetY, mask);
    this.markLayerDirty(layerId);
  }

  fillLayerBySelectionMask(
    layerId: string,
    offsetX: number,
    offsetY: number,
    mask: Selection,
    color: string
  ): void {
    this.cpuRuntime.fillLayerBySelectionMask(
      layerId,
      offsetX,
      offsetY,
      mask,
      color
    );
    this.markLayerDirty(layerId);
  }

  applyLayerSourceBySelectionMask(
    layerId: string,
    offsetX: number,
    offsetY: number,
    mask: Selection,
    source: CanvasImageSource,
    compositeOp: GlobalCompositeOperation = "source-over"
  ): void {
    this.cpuRuntime.applyLayerSourceBySelectionMask(
      layerId,
      offsetX,
      offsetY,
      mask,
      source,
      compositeOp
    );
    this.markLayerDirty(layerId);
  }

  nudgeLayer(layerId: string, dx: number, dy: number): void {
    this.cpuRuntime.nudgeLayer(layerId, dx, dy);
    this.markLayerDirty(layerId);
  }

  trimLayerToBounds(
    layerId: string
  ): { data: string; bounds: LayerContentBounds } | null {
    const result = this.cpuRuntime.trimLayerToBounds(layerId);
    if (result) {
      this.markLayerDirty(layerId);
    }
    return result;
  }

  mergeLayerDown(
    upperLayerId: string,
    lowerLayerId: string,
    doc: SketchDocument
  ): string | undefined {
    const result = this.cpuRuntime.mergeLayerDown(
      upperLayerId,
      lowerLayerId,
      doc
    );
    this.textures.deleteLayer(upperLayerId);
    this.layerEffects.delete(upperLayerId);
    this.markLayerDirty(lowerLayerId);
    return result;
  }

  cropLayers(x: number, y: number, width: number, height: number): void {
    this.cpuRuntime.cropLayers(x, y, width, height);
    this.textures.invalidateAllTextures((layerId) => this.markLayerDirty(layerId));
  }

  applyAdjustments(
    doc: SketchDocument,
    brightness: number,
    contrast: number,
    saturation: number
  ): void {
    this.cpuRuntime.applyAdjustments(doc, brightness, contrast, saturation);
    if (doc.activeLayerId) {
      this.markLayerDirty(doc.activeLayerId);
    }
  }

  invertLayerColors(
    doc: SketchDocument,
    selection?: {
      width: number;
      height: number;
      data: Uint8ClampedArray;
      originX?: number;
      originY?: number;
    } | null
  ): void {
    this.cpuRuntime.invertLayerColors(doc, selection);
    if (doc.activeLayerId) {
      this.markLayerDirty(doc.activeLayerId);
    }
  }

  reconcileLayerToDocumentSpace(
    layerId: string,
    doc: SketchDocument
  ): string | null {
    const result = this.cpuRuntime.reconcileLayerToDocumentSpace(layerId, doc);
    if (result !== null) {
      this.markLayerDirty(layerId);
    }
    return result;
  }

  // ─── Effects evaluation & composite readback ─────────────────────────

  evaluateLayerEffects(
    layerId: string,
    source: HTMLCanvasElement,
    effects: LayerEffect[] | null
  ): ResolvedLayerBitmap {
    return this.cpuRuntime.evaluateLayerEffects(layerId, source, effects);
  }

  getResolvedLayerOutput(
    doc: SketchDocument,
    layerId: string
  ): ResolvedLayerBitmap | null {
    return this.cpuRuntime.getResolvedLayerOutput(doc, layerId);
  }

  readbackComposite(
    doc: SketchDocument,
    isolatedLayerId: string | null | undefined,
    activeStroke: ActiveStrokeInfo | null
  ): ImageData | null {
    return this.cpuRuntime.readbackComposite(doc, isolatedLayerId, activeStroke);
  }

  // ─── Lifecycle ───────────────────────────────────────────────────────

  dispose(): void {
    this.textures.dispose();
    this.selectionMask.dispose();
    this.compositorPass.dispose();
    this.layerEffects.dispose();
    this.cpuRuntime.dispose();
  }
}
