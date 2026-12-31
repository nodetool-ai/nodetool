/**
 * WebGPUMaskRefiner
 *
 * Separable GPU mask refinement passes (feather / expand / contract / smooth)
 * operating in-place on an r8unorm selection mask texture with scratch ping-pong
 * and reusable mappable readback buffer.
 */

import { FULLSCREEN_QUAD_VERTEX } from "@nodetool-ai/gpu/webgpu";
import type { Selection } from "../types/index.js";
import { MASK_BLUR_FRAGMENT } from "./shaders.js";

export class WebGPUMaskRefiner {
  private readonly device: GPUDevice;

  private maskBlurPipelineH: GPURenderPipeline | null = null;
  private maskBlurPipelineV: GPURenderPipeline | null = null;
  private maskDilatePipelineH: GPURenderPipeline | null = null;
  private maskDilatePipelineV: GPURenderPipeline | null = null;
  private maskErodePipelineH: GPURenderPipeline | null = null;
  private maskErodePipelineV: GPURenderPipeline | null = null;
  private maskBlurBindGroupLayout: GPUBindGroupLayout | null = null;
  private maskBlurSampler: GPUSampler | null = null;
  private maskScratchTexture: GPUTexture | null = null;
  private maskScratchWidth = 0;
  private maskScratchHeight = 0;
  private maskReadbackBuffer: GPUBuffer | null = null;
  private maskReadbackBufferSize = 0;
  private maskBlurUniformBuffer: GPUBuffer | null = null;

  constructor(device: GPUDevice) {
    this.device = device;
    this.initPipelines();
  }

  private initPipelines(): void {
    const device = this.device;

    const maskBlurModule = device.createShaderModule({
      label: "mask-blur-frag",
      code: FULLSCREEN_QUAD_VERTEX + MASK_BLUR_FRAGMENT
    });

    this.maskBlurBindGroupLayout = device.createBindGroupLayout({
      label: "mask-blur-bgl",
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
        },
        {
          binding: 2,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: "filtering" }
        }
      ]
    });

    const maskBlurPipelineLayout = device.createPipelineLayout({
      bindGroupLayouts: [this.maskBlurBindGroupLayout]
    });

    const maskBlurTargets: GPUColorTargetState[] = [{ format: "r8unorm" }];
    const mkRefinePipeline = (
      label: string,
      entryPoint: string
    ): GPURenderPipeline =>
      device.createRenderPipeline({
        label,
        layout: maskBlurPipelineLayout,
        vertex: { module: maskBlurModule, entryPoint: "vs_main" },
        fragment: { module: maskBlurModule, entryPoint, targets: maskBlurTargets },
        primitive: { topology: "triangle-strip", stripIndexFormat: undefined }
      });

    this.maskBlurPipelineH = mkRefinePipeline("mask-blur-h-pipeline", "fs_mask_blur_h");
    this.maskBlurPipelineV = mkRefinePipeline("mask-blur-v-pipeline", "fs_mask_blur_v");
    this.maskDilatePipelineH = mkRefinePipeline("mask-dilate-h-pipeline", "fs_mask_dilate_h");
    this.maskDilatePipelineV = mkRefinePipeline("mask-dilate-v-pipeline", "fs_mask_dilate_v");
    this.maskErodePipelineH = mkRefinePipeline("mask-erode-h-pipeline", "fs_mask_erode_h");
    this.maskErodePipelineV = mkRefinePipeline("mask-erode-v-pipeline", "fs_mask_erode_v");

    this.maskBlurSampler = device.createSampler({
      label: "mask-blur-sampler",
      magFilter: "linear",
      minFilter: "linear",
      addressModeU: "clamp-to-edge",
      addressModeV: "clamp-to-edge"
    });

    this.maskBlurUniformBuffer = device.createBuffer({
      label: "mask-blur-uniforms",
      size: 16, // single vec4f
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
  }

  private ensureScratchTexture(width: number, height: number): GPUTexture {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    if (
      this.maskScratchTexture &&
      this.maskScratchWidth === w &&
      this.maskScratchHeight === h
    ) {
      return this.maskScratchTexture;
    }
    this.maskScratchTexture?.destroy();
    this.maskScratchTexture = this.device.createTexture({
      label: "mask-scratch",
      size: { width: w, height: h },
      format: "r8unorm",
      usage:
        GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT
    });
    this.maskScratchWidth = w;
    this.maskScratchHeight = h;
    return this.maskScratchTexture;
  }

  private ensureReadbackBuffer(byteSize: number): GPUBuffer {
    const size = Math.max(16, byteSize);
    if (this.maskReadbackBuffer && this.maskReadbackBufferSize >= size) {
      return this.maskReadbackBuffer;
    }
    this.maskReadbackBuffer?.destroy();
    this.maskReadbackBuffer = this.device.createBuffer({
      label: "mask-readback",
      size,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
    });
    this.maskReadbackBufferSize = size;
    return this.maskReadbackBuffer;
  }

  private encodeRefinePass(
    encoder: GPUCommandEncoder,
    pipeline: GPURenderPipeline,
    label: string,
    source: GPUTexture,
    target: GPUTexture,
    radiusPx: number,
    width: number,
    height: number
  ): void {
    if (
      !this.maskBlurBindGroupLayout ||
      !this.maskBlurSampler ||
      !this.maskBlurUniformBuffer
    ) {
      return;
    }
    const uniformData = new Float32Array([
      Math.max(0, Math.floor(radiusPx)),
      1 / Math.max(1, width),
      1 / Math.max(1, height),
      0
    ]);
    this.device.queue.writeBuffer(
      this.maskBlurUniformBuffer,
      0,
      uniformData.buffer,
      uniformData.byteOffset,
      uniformData.byteLength
    );

    const bindGroup = this.device.createBindGroup({
      label: `${label}-bg`,
      layout: this.maskBlurBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: this.maskBlurUniformBuffer } },
        { binding: 1, resource: source.createView() },
        { binding: 2, resource: this.maskBlurSampler }
      ]
    });

    const pass = encoder.beginRenderPass({
      label: `${label}-pass`,
      colorAttachments: [
        {
          view: target.createView(),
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

  private async readMaskTextureToCpu(
    source: GPUTexture,
    width: number,
    height: number
  ): Promise<Uint8ClampedArray> {
    const alignedBytesPerRow = Math.ceil(width / 256) * 256;
    const totalBytes = alignedBytesPerRow * height;
    const buffer = this.ensureReadbackBuffer(totalBytes);

    const encoder = this.device.createCommandEncoder({ label: "mask-readback" });
    encoder.copyTextureToBuffer(
      { texture: source },
      {
        buffer,
        bytesPerRow: alignedBytesPerRow,
        rowsPerImage: height
      },
      { width, height }
    );
    this.device.queue.submit([encoder.finish()]);

    await buffer.mapAsync(GPUMapMode.READ, 0, totalBytes);
    const padded = new Uint8Array(buffer.getMappedRange(0, totalBytes));
    const out = new Uint8ClampedArray(width * height);
    if (alignedBytesPerRow === width) {
      out.set(padded.subarray(0, width * height));
    } else {
      for (let y = 0; y < height; y++) {
        const srcStart = y * alignedBytesPerRow;
        out.set(padded.subarray(srcStart, srcStart + width), y * width);
      }
    }
    buffer.unmap();
    return out;
  }

  private async runRefine(
    pipelineH: GPURenderPipeline | null,
    pipelineV: GPURenderPipeline | null,
    label: string,
    sel: Selection,
    ensureMaskTexture: () => GPUTexture | null,
    radius: number,
    passes: number,
    perPassRadius: (r: number) => number,
    deviceLost: boolean
  ): Promise<Selection | null> {
    if (deviceLost || sel.width <= 0 || sel.height <= 0) {
      return null;
    }
    if (!pipelineH || !pipelineV || !this.maskBlurBindGroupLayout) {
      return null;
    }
    const r = Math.max(0, Math.floor(radius));
    if (r <= 0) {
      return {
        width: sel.width,
        height: sel.height,
        data: new Uint8ClampedArray(sel.data),
        originX: sel.originX,
        originY: sel.originY
      };
    }
    const maskTex = ensureMaskTexture();
    if (!maskTex) {
      return null;
    }
    const { width, height } = sel;
    const scratch = this.ensureScratchTexture(width, height);
    const passRadius = perPassRadius(r);

    const encoder = this.device.createCommandEncoder({ label: `mask-${label}` });
    for (let pass = 0; pass < passes; pass++) {
      this.encodeRefinePass(
        encoder, pipelineH, `${label}-h`, maskTex, scratch, passRadius, width, height
      );
      this.encodeRefinePass(
        encoder, pipelineV, `${label}-v`, scratch, maskTex, passRadius, width, height
      );
    }
    this.device.queue.submit([encoder.finish()]);

    const data = await this.readMaskTextureToCpu(maskTex, width, height);
    return {
      width,
      height,
      data,
      originX: sel.originX,
      originY: sel.originY
    };
  }

  feather(
    sel: Selection,
    ensureMaskTexture: () => GPUTexture | null,
    radius: number,
    deviceLost: boolean
  ): Promise<Selection | null> {
    // Match CPU `featherMaskAlpha`: 3 box-blur passes with radius ≈ r/2.
    return this.runRefine(
      this.maskBlurPipelineH,
      this.maskBlurPipelineV,
      "blur",
      sel,
      ensureMaskTexture,
      radius,
      3,
      (r) => Math.max(1, Math.round(r / 2)),
      deviceLost
    );
  }

  expand(
    sel: Selection,
    ensureMaskTexture: () => GPUTexture | null,
    radius: number,
    deviceLost: boolean
  ): Promise<Selection | null> {
    return this.runRefine(
      this.maskDilatePipelineH,
      this.maskDilatePipelineV,
      "dilate",
      sel,
      ensureMaskTexture,
      radius,
      1,
      (r) => r,
      deviceLost
    );
  }

  contract(
    sel: Selection,
    ensureMaskTexture: () => GPUTexture | null,
    radius: number,
    deviceLost: boolean
  ): Promise<Selection | null> {
    return this.runRefine(
      this.maskErodePipelineH,
      this.maskErodePipelineV,
      "erode",
      sel,
      ensureMaskTexture,
      radius,
      1,
      (r) => r,
      deviceLost
    );
  }

  async smooth(
    sel: Selection,
    ensureMaskTexture: () => GPUTexture | null,
    strength: number,
    deviceLost: boolean
  ): Promise<Selection | null> {
    const s = Math.max(1, Math.min(8, Math.round(strength)));
    const feathered = await this.feather(sel, ensureMaskTexture, s, deviceLost);
    if (!feathered) {
      return null;
    }
    const out = feathered.data;
    for (let i = 0; i < out.length; i++) {
      out[i] = out[i] >= 128 ? 255 : 0;
    }
    return feathered;
  }

  dispose(): void {
    this.maskScratchTexture?.destroy();
    this.maskScratchTexture = null;
    this.maskScratchWidth = 0;
    this.maskScratchHeight = 0;
    this.maskReadbackBuffer?.destroy();
    this.maskReadbackBuffer = null;
    this.maskReadbackBufferSize = 0;
    this.maskBlurUniformBuffer?.destroy();
    this.maskBlurUniformBuffer = null;
  }
}
