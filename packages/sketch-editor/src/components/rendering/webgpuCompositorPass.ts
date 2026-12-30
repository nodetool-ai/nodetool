/**
 * WebGPUCompositorPass
 *
 * Owns display GPUCanvasContext configuration, the checkerboard background
 * pipeline, the shared WebGPULayerCompositor ping-pong engine, inverse affine
 * transform calculation, and full-frame compositing submission.
 */

import { blendModeGpuId } from "@nodetool-ai/gpu";
import {
  FULLSCREEN_QUAD_VERTEX,
  WebGPULayerCompositor
} from "@nodetool-ai/gpu/webgpu";
import type { ActiveStrokeInfo } from "./types.js";
import {
  getAncestorGroupOpacityProduct,
  isLayerCompositeVisible,
  type Layer,
  type SketchDocument
} from "../types/index.js";
import type { Canvas2DRuntime } from "./Canvas2DRuntime.js";
import type { SketchLayerEffects } from "./SketchLayerEffects.js";
import { checkerboardDocumentCellPx } from "../drawingUtils.js";
import { getLayerGeometry } from "../transform/geometry/layerGeometry.js";
import { CHECKERBOARD_FRAGMENT } from "./shaders.js";
import type { WebGPUTexturePool } from "./webgpuTexturePool.js";
import type { WebGPUSelectionMask } from "./webgpuSelectionMask.js";

/** 2×3 affine matrix mapping screen pixels → layer texels. */
export interface InverseAffine {
  a: number; b: number; tx: number;
  c: number; d: number; ty: number;
}

/**
 * Compute the inverse affine matrix that maps screen pixels → layer texels.
 *
 * Forward transform (texel → screen):
 *   1. Center texel at origin: p - (texW/2, texH/2)
 *   2. Scale: × (scaleX, scaleY)
 *   3. Rotate: × R(rotation)
 *   4. Translate to screen: + compositeCenter
 */
export function computeInverseAffine(
  layer: Pick<Layer, "transform" | "contentBounds">,
  layerCanvas: HTMLCanvasElement | undefined,
  texW: number,
  texH: number
): InverseAffine {
  const compositeOffset = getLayerGeometry(
    layer,
    layerCanvas,
    { width: texW, height: texH }
  ).compositeOffset;

  const t = layer.transform;
  // Quad transforms are baked to a doc-sized texture upstream
  // (`bakeLayerToDocCanvas`), so by the time we get here the layer is sampled
  // at identity. Defensive fallback for unexpected callers.
  if (t.kind !== "affine") {
    return {
      a: 1, b: 0, tx: 0,
      c: 0, d: 1, ty: 0
    };
  }
  const sx = t.scaleX;
  const sy = t.scaleY;
  const rot = t.rotation;

  if (sx === 1 && sy === 1 && rot === 0) {
    return {
      a: 1, b: 0, tx: -compositeOffset.x,
      c: 0, d: 1, ty: -compositeOffset.y
    };
  }

  // Center of the layer in screen space
  const csx = compositeOffset.x + texW / 2;
  const csy = compositeOffset.y + texH / 2;

  // Inverse rotation + scale: S^-1 × R^-1
  const cosR = Math.cos(rot);
  const sinR = Math.sin(rot);
  const a = cosR / sx;
  const b = sinR / sx;
  const c = -sinR / sy;
  const d = cosR / sy;

  return {
    a, b,
    tx: -a * csx - b * csy + texW / 2,
    c, d,
    ty: -c * csx - d * csy + texH / 2
  };
}

export interface CompositeFrameParams {
  targetCanvas: HTMLCanvasElement;
  doc: SketchDocument;
  isolatedLayerId: string | null | undefined;
  activeStroke: ActiveStrokeInfo | null;
  zoom: number;
  textures: WebGPUTexturePool;
  selectionMask: WebGPUSelectionMask;
  layerEffects: SketchLayerEffects;
  layerCanvases: Map<string, HTMLCanvasElement>;
  cpuRuntime: Canvas2DRuntime;
}

export class WebGPUCompositorPass {
  private readonly device: GPUDevice;
  private readonly presentationFormat: GPUTextureFormat;

  private context: GPUCanvasContext | null = null;
  private targetCanvas: HTMLCanvasElement | null = null;
  private configuredCanvasPixelWidth = 0;
  private configuredCanvasPixelHeight = 0;

  private checkerboardPipeline: GPURenderPipeline | null = null;
  private checkerboardBindGroupLayout: GPUBindGroupLayout | null = null;
  private compositor: WebGPULayerCompositor | null = null;

  constructor(device: GPUDevice, presentationFormat: GPUTextureFormat) {
    this.device = device;
    this.presentationFormat = presentationFormat;
    this.initPipelines();
  }

  private initPipelines(): void {
    const device = this.device;

    const checkerboardModule = device.createShaderModule({
      label: "checkerboard-frag",
      code: FULLSCREEN_QUAD_VERTEX + CHECKERBOARD_FRAGMENT
    });

    this.checkerboardBindGroupLayout = device.createBindGroupLayout({
      label: "checkerboard-bgl",
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: "uniform" }
        }
      ]
    });

    this.checkerboardPipeline = device.createRenderPipeline({
      label: "checkerboard-pipeline",
      layout: device.createPipelineLayout({
        bindGroupLayouts: [this.checkerboardBindGroupLayout]
      }),
      vertex: {
        module: checkerboardModule,
        entryPoint: "vs_main"
      },
      fragment: {
        module: checkerboardModule,
        entryPoint: "fs_checkerboard",
        targets: [{ format: this.presentationFormat }]
      },
      primitive: { topology: "triangle-strip", stripIndexFormat: undefined }
    });

    // Shared layer-compositing engine, nearest filtering for pixel-exact paint.
    this.compositor = new WebGPULayerCompositor(
      device,
      this.presentationFormat,
      "nearest",
      "sketch"
    );
  }

  /**
   * Configure the WebGPU context for the given display canvas.
   * Must be called before compositeFrame.
   */
  configureContext(canvas: HTMLCanvasElement): void {
    const w = canvas.width;
    const h = canvas.height;
    if (
      this.targetCanvas === canvas &&
      this.context &&
      w === this.configuredCanvasPixelWidth &&
      h === this.configuredCanvasPixelHeight
    ) {
      return;
    }
    this.targetCanvas = canvas;
    const ctx = canvas.getContext("webgpu");
    if (!ctx) {
      throw new Error("Failed to get WebGPU context from canvas");
    }
    this.context = ctx;
    ctx.configure({
      device: this.device,
      format: this.presentationFormat,
      alphaMode: "premultiplied"
    });
    this.configuredCanvasPixelWidth = w;
    this.configuredCanvasPixelHeight = h;

    this.compositor?.ensureSize(w, h);
  }

  /**
   * Composite all visible layers + checkerboard + selection overlay and submit
   * to the GPU queue. Returns `true` when animated selection ants require
   * continuous redraws.
   */
  compositeFrame(params: CompositeFrameParams): boolean {
    const {
      targetCanvas,
      doc,
      isolatedLayerId,
      activeStroke,
      zoom,
      textures,
      selectionMask,
      layerEffects,
      layerCanvases,
      cpuRuntime
    } = params;

    this.configureContext(targetCanvas);
    if (!this.context || !this.compositor) {
      return false;
    }
    const pingPongA = this.compositor.textureA;
    const pingPongB = this.compositor.textureB;
    if (!pingPongA || !pingPongB) {
      return false;
    }

    textures.syncLayerTextures(layerCanvases);
    selectionMask.syncMaskTexture();

    const device = this.device;
    const swapChainView = this.context.getCurrentTexture().createView();
    const encoder = device.createCommandEncoder({ label: "composite-frame" });

    const fullW = targetCanvas.width;
    const fullH = targetCanvas.height;

    let readTex = pingPongA;
    let writeTex = pingPongB;

    // ── Pass 1: Checkerboard → readTex ───────────────────────────────
    {
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: readTex.createView(),
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
            loadOp: "clear",
            storeOp: "store"
          }
        ]
      });

      if (this.checkerboardPipeline && this.checkerboardBindGroupLayout) {
        const effectiveCell = checkerboardDocumentCellPx(zoom);
        const uniformData = new Float32Array([
          fullW, fullH, effectiveCell, 0.0,
          0x2a / 255, 0x2a / 255, 0x2a / 255, 1.0,
          0x3a / 255, 0x3a / 255, 0x3a / 255, 1.0
        ]);
        const uniformBuffer = device.createBuffer({
          size: uniformData.byteLength,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
        });
        device.queue.writeBuffer(uniformBuffer, 0, uniformData);

        const bindGroup = device.createBindGroup({
          layout: this.checkerboardBindGroupLayout,
          entries: [{ binding: 0, resource: { buffer: uniformBuffer } }]
        });

        pass.setPipeline(this.checkerboardPipeline);
        pass.setBindGroup(0, bindGroup);
        pass.draw(4);
      }

      pass.end();
    }

    // ── Pass 2: Layer compositing (ping-pong) ────────────────────────
    this.compositor.beginFrame();
    const mergeTex =
      activeStroke != null
        ? textures.uploadStrokeMergePreview(layerCanvases, activeStroke)
        : null;

    for (const layer of doc.layers) {
      if (layer.type === "group") {
        continue;
      }
      if (!isLayerCompositeVisible(doc.layers, layer, isolatedLayerId)) {
        continue;
      }
      if (isolatedLayerId && layer.id !== isolatedLayerId) {
        continue;
      }

      let srcTex = textures.getLayerTexture(layer.id);
      if (!srcTex) {
        continue;
      }

      const strokeTexture = activeStroke?.layerId === layer.id ? mergeTex : null;
      if (strokeTexture) {
        srcTex = strokeTexture;
      }

      const opacityScale = getAncestorGroupOpacityProduct(
        doc.layers,
        layer,
        isolatedLayerId
      );
      const finalOpacity = layer.opacity * opacityScale;
      const blendModeId = blendModeGpuId(layer.blendMode);

      // SVG geometry and non-affine transforms render into document space
      // before the GPU blends them. Raster affine layers sample directly.
      let invAffine: InverseAffine;
      if (layer.transform.kind === "affine" && layer.type !== "vector") {
        srcTex = layerEffects.encode(
          encoder,
          layer.id,
          srcTex,
          layer.effects,
          strokeTexture !== null
        );
        invAffine = computeInverseAffine(
          layer,
          layerCanvases.get(layer.id),
          srcTex.width,
          srcTex.height
        );
      } else {
        layerEffects.delete(layer.id);
        const rawCanvas = layerCanvases.get(layer.id);
        const fxSurface = rawCanvas
          ? cpuRuntime.evaluateLayerEffects(layer.id, rawCanvas, layer.effects).surface
          : null;
        const baked = fxSurface
          ? textures.bakeLayerToDocCanvas(layer.id, layer, fxSurface, fullW, fullH)
          : null;
        if (baked) {
          srcTex = textures.uploadQuadBakeTexture(layer.id, baked);
          invAffine = { a: 1, b: 0, tx: 0, c: 0, d: 1, ty: 0 };
        } else {
          invAffine = computeInverseAffine(
            layer,
            layerCanvases.get(layer.id),
            srcTex.width,
            srcTex.height
          );
        }
      }

      this.compositor.renderBlendPass(encoder, readTex, writeTex, {
        source: srcTex,
        opacity: finalOpacity,
        blendModeId,
        canvasW: fullW,
        canvasH: fullH,
        invAffine
      });

      const tmp = readTex;
      readTex = writeTex;
      writeTex = tmp;
    }

    // ── Pass 3: Blit readTex → swap chain ────────────────────────────
    this.compositor.blit(encoder, readTex, swapChainView);

    // ── Pass 4: Selection overlay (marching ants or mask rubylith) ───
    const needsAnimatedRedraw = selectionMask.encodeOverlayPass(
      encoder,
      doc.canvas.width,
      doc.canvas.height,
      zoom
    );

    device.queue.submit([encoder.finish()]);
    return needsAnimatedRedraw;
  }

  dispose(): void {
    this.compositor?.dispose();
    this.compositor = null;
    this.context = null;
    this.targetCanvas = null;
  }
}
