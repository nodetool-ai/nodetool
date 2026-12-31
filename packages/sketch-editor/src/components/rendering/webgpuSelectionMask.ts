/**
 * WebGPUSelectionMask
 *
 * Owns the GPU r8unorm selection mask texture, selection overlay canvas
 * context, and marching-ants / rubylith overlay render pass. Delegates GPU
 * mask refinement ops (feather / expand / contract / smooth) to
 * `WebGPUMaskRefiner`.
 */

import { FULLSCREEN_QUAD_VERTEX } from "@nodetool-ai/gpu/webgpu";
import { combineSelections } from "@nodetool-ai/image-editor/raster.js";
import type { Selection } from "../types/index.js";
import {
  trimSelectionMask,
  type SelectionCombineOp
} from "../selection/index.js";
import { SELECTION_ANTS_FRAGMENT } from "./shaders.js";
import { WebGPUMaskRefiner } from "./webgpuMaskRefiner.js";

/** Hardware source-over blend for selection overlay rendering. */
const SOURCE_OVER_BLEND: GPUBlendState = {
  color: {
    srcFactor: "src-alpha",
    dstFactor: "one-minus-src-alpha",
    operation: "add"
  },
  alpha: {
    srcFactor: "one",
    dstFactor: "one-minus-src-alpha",
    operation: "add"
  }
};

export interface SelectionAntsViewportParams {
  viewportWidthCss: number;
  viewportHeightCss: number;
  panXCss: number;
  panYCss: number;
  marginCss: number;
  dpr: number;
}

export class WebGPUSelectionMask {
  private readonly device: GPUDevice;
  private readonly presentationFormat: GPUTextureFormat;
  private readonly refiner: WebGPUMaskRefiner;

  // ── Overlay canvas context state ────────────────────────────────────
  private selectionAntsCanvas: HTMLCanvasElement | null = null;
  private selectionAntsContext: GPUCanvasContext | null = null;
  private configuredSelectionAntsPixelWidth = 0;
  private configuredSelectionAntsPixelHeight = 0;
  private selectionAntsViewportWidthCss = 0;
  private selectionAntsViewportHeightCss = 0;
  private selectionAntsPanXCss = 0;
  private selectionAntsPanYCss = 0;
  private selectionAntsMarginCss = 0;
  private selectionAntsDpr = 1;

  // ── Overlay pipelines ───────────────────────────────────────────────
  private selectionAntsPipeline: GPURenderPipeline | null = null;
  private selectionMaskOverlayPipeline: GPURenderPipeline | null = null;
  private selectionAntsBindGroupLayout: GPUBindGroupLayout | null = null;
  private selectionPreviewMode: "ants" | "mask" = "ants";
  private selectionOriginOverride: { x: number; y: number } | null = null;

  // ── Selection mask texture ──────────────────────────────────────────
  private maskTexture: GPUTexture | null = null;
  private maskDirty = false;
  private currentSelection: Selection | null = null;

  constructor(device: GPUDevice, presentationFormat: GPUTextureFormat) {
    this.device = device;
    this.presentationFormat = presentationFormat;
    this.refiner = new WebGPUMaskRefiner(device);
    this.initPipelines();
  }

  private initPipelines(): void {
    const device = this.device;

    const antsModule = device.createShaderModule({
      label: "ants-frag",
      code: FULLSCREEN_QUAD_VERTEX + SELECTION_ANTS_FRAGMENT
    });

    this.selectionAntsBindGroupLayout = device.createBindGroupLayout({
      label: "ants-bgl",
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: "uniform" }
        },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: "float" }
        }
      ]
    });

    const antsPipelineLayout = device.createPipelineLayout({
      bindGroupLayouts: [this.selectionAntsBindGroupLayout]
    });

    this.selectionAntsPipeline = device.createRenderPipeline({
      label: "ants-pipeline",
      layout: antsPipelineLayout,
      vertex: { module: antsModule, entryPoint: "vs_main" },
      fragment: {
        module: antsModule,
        entryPoint: "fs_ants",
        targets: [
          {
            format: this.presentationFormat,
            blend: SOURCE_OVER_BLEND
          }
        ]
      },
      primitive: { topology: "triangle-strip", stripIndexFormat: undefined }
    });

    this.selectionMaskOverlayPipeline = device.createRenderPipeline({
      label: "mask-overlay-pipeline",
      layout: antsPipelineLayout,
      vertex: { module: antsModule, entryPoint: "vs_main" },
      fragment: {
        module: antsModule,
        entryPoint: "fs_mask_overlay",
        targets: [
          {
            format: this.presentationFormat,
            blend: SOURCE_OVER_BLEND
          }
        ]
      },
      primitive: { topology: "triangle-strip", stripIndexFormat: undefined }
    });
  }

  // ── Configuration & selection state ─────────────────────────────────

  setSelectionOriginOverride(pos: { x: number; y: number } | null): void {
    this.selectionOriginOverride = pos;
  }

  setSelectionPreviewMode(mode: "ants" | "mask"): void {
    this.selectionPreviewMode = mode;
  }

  setSelectionAntsOverlayCanvas(canvas: HTMLCanvasElement | null): void {
    if (this.selectionAntsCanvas !== canvas || canvas === null) {
      this.selectionAntsContext = null;
      this.configuredSelectionAntsPixelWidth = 0;
      this.configuredSelectionAntsPixelHeight = 0;
    }
    this.selectionAntsCanvas = canvas;
  }

  setSelectionAntsViewport(params: SelectionAntsViewportParams): void {
    this.selectionAntsViewportWidthCss = params.viewportWidthCss;
    this.selectionAntsViewportHeightCss = params.viewportHeightCss;
    this.selectionAntsPanXCss = params.panXCss;
    this.selectionAntsPanYCss = params.panYCss;
    this.selectionAntsMarginCss = params.marginCss;
    this.selectionAntsDpr = params.dpr;
  }

  setSelection(sel: Selection | null): void {
    const prev = this.currentSelection;
    this.currentSelection = sel;
    if (sel?.data !== prev?.data) {
      if (sel !== null) {
        this.maskDirty = true;
      } else {
        this.maskTexture?.destroy();
        this.maskTexture = null;
        this.maskDirty = false;
      }
    }
  }

  /**
   * Adopt a CPU Selection returned by a GPU refine op without invalidating
   * the GPU-resident mask.
   */
  setSelectionAfterGpuOp(sel: Selection | null): void {
    this.currentSelection = sel;
    this.maskDirty = false;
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
    this.setSelection(nextSelection);
    return nextSelection;
  }

  syncMaskTexture(): void {
    if (this.maskDirty) {
      this.uploadMaskTexture();
    }
  }

  private ensureMaskTextureReady = (): GPUTexture | null => {
    if (this.maskDirty || !this.maskTexture) {
      this.uploadMaskTexture();
    }
    return this.maskTexture;
  };

  private uploadMaskTexture(): void {
    const sel = this.currentSelection;
    if (!sel || sel.width <= 0 || sel.height <= 0) {
      return;
    }
    const { width, height, data } = sel;

    if (
      !this.maskTexture ||
      this.maskTexture.width !== width ||
      this.maskTexture.height !== height
    ) {
      this.maskTexture?.destroy();
      this.maskTexture = this.device.createTexture({
        label: "selection-mask",
        size: { width: Math.max(1, width), height: Math.max(1, height) },
        format: "r8unorm",
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.RENDER_ATTACHMENT |
          GPUTextureUsage.COPY_SRC
      });
    }

    // writeTexture requires bytesPerRow to be a multiple of 256.
    const alignedBytesPerRow = Math.ceil(width / 256) * 256;
    const u8Data = new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength);
    if (alignedBytesPerRow === width) {
      this.device.queue.writeTexture(
        { texture: this.maskTexture },
        u8Data,
        { bytesPerRow: width, rowsPerImage: height },
        { width, height }
      );
    } else {
      const padded = new Uint8Array(alignedBytesPerRow * height);
      for (let row = 0; row < height; row++) {
        padded.set(
          data.subarray(row * width, (row + 1) * width),
          row * alignedBytesPerRow
        );
      }
      this.device.queue.writeTexture(
        { texture: this.maskTexture },
        padded,
        { bytesPerRow: alignedBytesPerRow, rowsPerImage: height },
        { width, height }
      );
    }

    this.maskDirty = false;
  }

  // ── Mask refine (delegated to WebGPUMaskRefiner) ────────────────────

  featherSelectionGpu(radius: number, deviceLost: boolean): Promise<Selection | null> {
    if (!this.currentSelection) {
      return Promise.resolve(null);
    }
    return this.refiner.feather(
      this.currentSelection,
      this.ensureMaskTextureReady,
      radius,
      deviceLost
    );
  }

  expandSelectionGpu(radius: number, deviceLost: boolean): Promise<Selection | null> {
    if (!this.currentSelection) {
      return Promise.resolve(null);
    }
    return this.refiner.expand(
      this.currentSelection,
      this.ensureMaskTextureReady,
      radius,
      deviceLost
    );
  }

  contractSelectionGpu(radius: number, deviceLost: boolean): Promise<Selection | null> {
    if (!this.currentSelection) {
      return Promise.resolve(null);
    }
    return this.refiner.contract(
      this.currentSelection,
      this.ensureMaskTextureReady,
      radius,
      deviceLost
    );
  }

  smoothSelectionGpu(strength: number, deviceLost: boolean): Promise<Selection | null> {
    if (!this.currentSelection) {
      return Promise.resolve(null);
    }
    return this.refiner.smooth(
      this.currentSelection,
      this.ensureMaskTextureReady,
      strength,
      deviceLost
    );
  }

  // ── Overlay pass (marching ants / rubylith mask) ────────────────────

  private configureSelectionAntsContext(): GPUTextureView | null {
    const canvas = this.selectionAntsCanvas;
    if (!canvas || canvas.width <= 0 || canvas.height <= 0) {
      return null;
    }
    const w = canvas.width;
    const h = canvas.height;
    if (
      this.selectionAntsContext &&
      w === this.configuredSelectionAntsPixelWidth &&
      h === this.configuredSelectionAntsPixelHeight
    ) {
      return this.selectionAntsContext.getCurrentTexture().createView();
    }
    const ctx = canvas.getContext("webgpu");
    if (!ctx) {
      throw new Error("Failed to get WebGPU context from selection ants canvas");
    }
    this.selectionAntsContext = ctx;
    ctx.configure({
      device: this.device,
      format: this.presentationFormat,
      alphaMode: "premultiplied"
    });
    this.configuredSelectionAntsPixelWidth = w;
    this.configuredSelectionAntsPixelHeight = h;
    return ctx.getCurrentTexture().createView();
  }

  private drawSelectionAnts(
    encoder: GPUCommandEncoder,
    targetView: GPUTextureView,
    docCanvasW: number,
    docCanvasH: number,
    zoom: number
  ): void {
    const pipeline =
      this.selectionPreviewMode === "mask"
        ? this.selectionMaskOverlayPipeline
        : this.selectionAntsPipeline;
    if (
      !pipeline ||
      !this.selectionAntsBindGroupLayout ||
      !this.maskTexture ||
      !this.currentSelection
    ) {
      return;
    }
    const sel = this.currentSelection;
    const originX = this.selectionOriginOverride?.x ?? sel.originX ?? 0;
    const originY = this.selectionOriginOverride?.y ?? sel.originY ?? 0;
    const canvasPhase = (performance.now() * 0.018) % 256;
    const uniformData = new Float32Array([
      docCanvasW, docCanvasH,
      originX, originY,
      sel.width, sel.height,
      this.selectionAntsViewportWidthCss * this.selectionAntsDpr,
      this.selectionAntsViewportHeightCss * this.selectionAntsDpr,
      this.selectionAntsMarginCss * this.selectionAntsDpr,
      this.selectionAntsMarginCss * this.selectionAntsDpr,
      this.selectionAntsPanXCss * this.selectionAntsDpr,
      this.selectionAntsPanYCss * this.selectionAntsDpr,
      canvasPhase, zoom, this.selectionAntsDpr, 0
    ]);
    const uniformBuffer = this.device.createBuffer({
      size: uniformData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    this.device.queue.writeBuffer(uniformBuffer, 0, uniformData);

    const bindGroup = this.device.createBindGroup({
      layout: this.selectionAntsBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: uniformBuffer } },
        { binding: 1, resource: this.maskTexture.createView() }
      ]
    });

    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: targetView,
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
          loadOp: "clear",
          storeOp: "store"
        }
      ]
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(4);
    pass.end();
  }

  /**
   * Encode the selection overlay pass (marching ants or mask rubylith) onto the
   * dedicated selection canvas if configured. Returns `true` when animated ants
   * were drawn and the caller should schedule continuous redraws.
   */
  encodeOverlayPass(
    encoder: GPUCommandEncoder,
    docCanvasW: number,
    docCanvasH: number,
    zoom: number
  ): boolean {
    const selectionAntsView = this.configureSelectionAntsContext();
    if (!selectionAntsView) {
      return false;
    }
    if (
      this.maskTexture &&
      this.currentSelection &&
      this.selectionAntsPipeline
    ) {
      this.drawSelectionAnts(
        encoder,
        selectionAntsView,
        docCanvasW,
        docCanvasH,
        zoom
      );
      return this.selectionPreviewMode === "ants";
    }
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: selectionAntsView,
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
          loadOp: "clear",
          storeOp: "store"
        }
      ]
    });
    pass.end();
    return false;
  }

  dispose(): void {
    this.refiner.dispose();
    this.maskTexture?.destroy();
    this.maskTexture = null;
    this.currentSelection = null;
    this.selectionAntsContext = null;
    this.selectionAntsCanvas = null;
  }
}
