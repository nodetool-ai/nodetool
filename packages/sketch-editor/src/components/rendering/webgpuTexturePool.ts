/**
 * WebGPUTexturePool
 *
 * Manages per-layer GPU textures, dirty upload tracking, transient active-stroke
 * merge preview surfaces, and doc-space quad/vector bake textures for WebGPURuntime.
 */

import { drawWithTransform } from "./canvas2d/composite.js";
import type { ActiveStrokeInfo } from "./types.js";
import type { Layer } from "../types/index.js";

export class WebGPUTexturePool {
  private readonly device: GPUDevice;
  private readonly layerTextures = new Map<string, GPUTexture>();
  private readonly dirtyLayers = new Set<string>();

  /** CPU merge (layer + stroke buffer) uploaded each frame while a buffered stroke is active. */
  private strokeMergeCpuCanvas: HTMLCanvasElement | null = null;
  private strokeMergeTexture: GPUTexture | null = null;

  /**
   * Per-layer doc-sized CPU canvases and GPU textures for layers whose
   * transform is `quad` or whose type is `vector`. Cached per-layer because
   * two such layers can co-exist in one frame and overwriting a shared texture
   * across draws within the same submission has undefined ordering.
   */
  private readonly quadBakeCanvases = new Map<string, HTMLCanvasElement>();
  private readonly quadBakeTextures = new Map<string, GPUTexture>();

  constructor(device: GPUDevice) {
    this.device = device;
  }

  markDirty(layerId: string): void {
    this.dirtyLayers.add(layerId);
  }

  getLayerTexture(layerId: string): GPUTexture | undefined {
    return this.layerTextures.get(layerId);
  }

  private getOrCreateLayerTexture(
    layerId: string,
    width: number,
    height: number
  ): GPUTexture {
    const existing = this.layerTextures.get(layerId);
    if (existing && existing.width === width && existing.height === height) {
      return existing;
    }
    if (existing) {
      existing.destroy();
    }
    const texture = this.device.createTexture({
      label: `layer-${layerId}`,
      size: { width: Math.max(1, width), height: Math.max(1, height) },
      format: "rgba8unorm",
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT
    });
    this.layerTextures.set(layerId, texture);
    return texture;
  }

  private uploadLayerToGPU(
    layerId: string,
    layerCanvases: Map<string, HTMLCanvasElement>
  ): void {
    const canvas = layerCanvases.get(layerId);
    if (!canvas || canvas.width === 0 || canvas.height === 0) {
      return;
    }
    // Always ensure the GPU texture entry exists so the compositing loop
    // doesn't skip this layer due to a missing texture.
    const texture = this.getOrCreateLayerTexture(
      layerId,
      canvas.width,
      canvas.height
    );
    // copyExternalImageToTexture requires an active 2D context on the source canvas.
    if (!canvas.getContext("2d")) {
      return;
    }
    this.device.queue.copyExternalImageToTexture(
      { source: canvas, flipY: false },
      { texture },
      { width: canvas.width, height: canvas.height }
    );
  }

  /**
   * Upload layers that need a GPU texture update: dirty layers AND layers
   * whose texture doesn't exist yet (handles the initial switch from
   * Canvas2DRuntime where all existing CPU canvases have no GPU counterpart).
   */
  syncLayerTextures(layerCanvases: Map<string, HTMLCanvasElement>): void {
    for (const [layerId] of layerCanvases) {
      if (this.dirtyLayers.has(layerId) || !this.layerTextures.has(layerId)) {
        this.uploadLayerToGPU(layerId, layerCanvases);
      }
    }
    this.dirtyLayers.clear();
  }

  /**
   * Rasterize layer canvas + stroke buffer on CPU (same as Canvas2DRuntime) and
   * upload to a transient GPU texture for compositing.
   */
  uploadStrokeMergePreview(
    layerCanvases: Map<string, HTMLCanvasElement>,
    stroke: ActiveStrokeInfo
  ): GPUTexture | null {
    const layerCanvas = layerCanvases.get(stroke.layerId);
    if (!layerCanvas || layerCanvas.width <= 0 || layerCanvas.height <= 0) {
      return null;
    }
    if (!layerCanvas.getContext("2d")) {
      return null;
    }
    if (!stroke.buffer.getContext("2d")) {
      return null;
    }
    const w = layerCanvas.width;
    const h = layerCanvas.height;
    if (
      !this.strokeMergeCpuCanvas ||
      this.strokeMergeCpuCanvas.width !== w ||
      this.strokeMergeCpuCanvas.height !== h
    ) {
      this.strokeMergeCpuCanvas = document.createElement("canvas");
      this.strokeMergeCpuCanvas.width = w;
      this.strokeMergeCpuCanvas.height = h;
    }
    const sctx = this.strokeMergeCpuCanvas.getContext("2d");
    if (!sctx) {
      return null;
    }
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    sctx.globalAlpha = 1;
    sctx.globalCompositeOperation = "source-over";
    sctx.clearRect(0, 0, w, h);
    sctx.drawImage(layerCanvas, 0, 0);
    sctx.save();
    sctx.globalAlpha = stroke.opacity;
    sctx.globalCompositeOperation = stroke.compositeOp;
    sctx.drawImage(stroke.buffer, 0, 0);
    sctx.restore();

    if (
      !this.strokeMergeTexture ||
      this.strokeMergeTexture.width !== w ||
      this.strokeMergeTexture.height !== h
    ) {
      this.strokeMergeTexture?.destroy();
      this.strokeMergeTexture = this.device.createTexture({
        label: "stroke-merge-preview",
        size: { width: w, height: h },
        format: "rgba8unorm",
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.RENDER_ATTACHMENT
      });
    }
    this.device.queue.copyExternalImageToTexture(
      { source: this.strokeMergeCpuCanvas, flipY: false },
      { texture: this.strokeMergeTexture },
      { width: w, height: h }
    );
    return this.strokeMergeTexture;
  }

  /**
   * Render vector geometry or a quad transform onto a document-sized surface.
   * Reuse the surface per layer for the GPU upload.
   */
  bakeLayerToDocCanvas(
    layerId: string,
    layer: Layer,
    source: HTMLCanvasElement,
    docW: number,
    docH: number
  ): HTMLCanvasElement | null {
    if (docW <= 0 || docH <= 0) {
      return null;
    }
    let bake = this.quadBakeCanvases.get(layerId);
    if (!bake || bake.width !== docW || bake.height !== docH) {
      bake = window.document.createElement("canvas");
      bake.width = docW;
      bake.height = docH;
      this.quadBakeCanvases.set(layerId, bake);
      this.quadBakeTextures.get(layerId)?.destroy();
      this.quadBakeTextures.delete(layerId);
    }
    const ctx = bake.getContext("2d");
    if (!ctx) {
      return null;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, docW, docH);
    drawWithTransform(
      ctx,
      source,
      {
        x: layer.contentBounds.x + (layer.transform.kind === "affine" ? layer.transform.x : 0),
        y: layer.contentBounds.y + (layer.transform.kind === "affine" ? layer.transform.y : 0)
      },
      layer
    );
    return bake;
  }

  uploadQuadBakeTexture(
    layerId: string,
    canvas: HTMLCanvasElement
  ): GPUTexture {
    let texture = this.quadBakeTextures.get(layerId);
    if (
      !texture ||
      texture.width !== canvas.width ||
      texture.height !== canvas.height
    ) {
      texture?.destroy();
      texture = this.device.createTexture({
        label: `quad-bake-${layerId}`,
        size: {
          width: Math.max(1, canvas.width),
          height: Math.max(1, canvas.height)
        },
        format: "rgba8unorm",
        // RENDER_ATTACHMENT is required by `copyExternalImageToTexture`.
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.RENDER_ATTACHMENT
      });
      this.quadBakeTextures.set(layerId, texture);
    }
    this.device.queue.copyExternalImageToTexture(
      { source: canvas, flipY: false },
      { texture },
      { width: canvas.width, height: canvas.height }
    );
    return texture;
  }

  deleteLayer(layerId: string): void {
    const texture = this.layerTextures.get(layerId);
    if (texture) {
      texture.destroy();
      this.layerTextures.delete(layerId);
    }
    this.dirtyLayers.delete(layerId);
    this.quadBakeTextures.get(layerId)?.destroy();
    this.quadBakeTextures.delete(layerId);
    this.quadBakeCanvases.delete(layerId);
  }

  /** Destroy all cached layer textures and notify callback for each affected layer ID. */
  invalidateAllTextures(onEachLayerId: (layerId: string) => void): void {
    for (const [layerId, texture] of this.layerTextures) {
      texture.destroy();
      this.layerTextures.delete(layerId);
      onEachLayerId(layerId);
    }
  }

  dispose(): void {
    for (const [, texture] of this.layerTextures) {
      texture.destroy();
    }
    this.layerTextures.clear();
    if (this.strokeMergeTexture) {
      this.strokeMergeTexture.destroy();
      this.strokeMergeTexture = null;
    }
    this.strokeMergeCpuCanvas = null;
    for (const [, texture] of this.quadBakeTextures) {
      texture.destroy();
    }
    this.quadBakeTextures.clear();
    this.quadBakeCanvases.clear();
    this.dirtyLayers.clear();
  }
}
