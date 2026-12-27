import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createExecutor } from "../src/executor.js";
import { createGPUContextFromDevice, type GPUContext } from "../src/context.js";
import { createLabeledTexture, LabeledTexture } from "../src/texture.js";
import { passthroughV1 } from "../src/shaders/_canary/passthrough/v1/module.js";
import { createNodeGPUDevice } from "../src/node.js";
import * as d from "typegpu/data";
import {
  consumePremulDebugWarnings,
  encodePremulValidationPass,
  isPremulDebugEnabled,
  resetPremulDebugCache,
  setPremulDebugEnabled
} from "../src/debug/premulValidator.js";

/**
 * Item 5 of the shader-pool invariant enforcement plan: prove the runtime
 * debug pass detects premul invariant violations (rgb > a) and stays silent
 * on valid premul inputs.
 *
 * Requires a real `GPUDevice`. Skips cleanly without one (same pattern as the
 * other GPU-bound tests in this package).
 */
async function tryGetDevice(): Promise<GPUDevice | null> {
  const nav = (globalThis as { navigator?: { gpu?: GPU } }).navigator;
  if (nav?.gpu) {
    const adapter = await nav.gpu.requestAdapter();
    return (await adapter?.requestDevice()) ?? null;
  }
  try {
    return await createNodeGPUDevice();
  } catch {
    return null;
  }
}

const device = await tryGetDevice();

describe.skipIf(!device)("premul debug validator (GPU)", () => {
  beforeAll(() => {
    // Flip the gate via the test hook so we don't depend on env-var ordering
    // relative to module load. The env-flag path is exercised in unit form
    // below.
    setPremulDebugEnabled(true);
  });

  afterAll(() => {
    setPremulDebugEnabled(false);
    resetPremulDebugCache();
  });

  it("env-flag gate honors NODETOOL_GPU_DEBUG=premul", () => {
    resetPremulDebugCache();
    const env = (
      globalThis as { process?: { env?: Record<string, string | undefined> } }
    ).process?.env;
    const prev = env?.NODETOOL_GPU_DEBUG;
    if (env) env.NODETOOL_GPU_DEBUG = "premul,otherflag";
    try {
      expect(isPremulDebugEnabled()).toBe(true);
    } finally {
      if (env) {
        if (prev === undefined) delete env.NODETOOL_GPU_DEBUG;
        else env.NODETOOL_GPU_DEBUG = prev;
      }
      // Restore the explicit-on state for the rest of the suite.
      setPremulDebugEnabled(true);
    }
  });

  it("reports zero violations for a valid premul input (identity copy)", async () => {
    const gpuDevice = device as GPUDevice;
    const ctx = createGPUContextFromDevice(gpuDevice);
    const executor = createExecutor();

    const width = 4;
    const height = 4;
    // Valid premul texels: rgb <= a everywhere.
    // Use a=200 and rgb=100 — every channel safely under alpha.
    const pixels = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      pixels[i * 4 + 0] = 100;
      pixels[i * 4 + 1] = 100;
      pixels[i * 4 + 2] = 100;
      pixels[i * 4 + 3] = 200;
    }

    const source = createLabeledTexture(gpuDevice, {
      label: "valid-premul-source",
      width,
      height,
      format: "rgba8unorm",
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT
    });
    gpuDevice.queue.writeTexture(
      { texture: source.texture },
      pixels,
      { bytesPerRow: width * 4, rowsPerImage: height },
      { width, height }
    );

    // Output needs TEXTURE_BINDING so the validator can sample it.
    const output = createLabeledTexture(gpuDevice, {
      label: "valid-premul-output",
      width,
      height,
      format: "rgba8unorm",
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC
    });

    const encoder = gpuDevice.createCommandEncoder();
    executor.encode({
      ctx,
      module: passthroughV1,
      encoder,
      inputs: { source },
      output,
      params: passthroughV1.paramDefaults,
      dispatch: { kind: "fragment" }
    });
    gpuDevice.queue.submit([encoder.finish()]);

    const violations = await consumePremulDebugWarnings(ctx);
    expect(violations).toHaveLength(1);
    const [v] = violations;
    expect(v.moduleKey).toBe("_canary.passthrough@1");
    expect(v.totalChecked).toBe(width * height);
    expect(v.rgbExceedsA).toBe(0);
    expect(v.negative).toBe(0);
    expect(v.nan).toBe(0);

    source.destroy();
    output.destroy();
    ctx.scratch.dispose();
  });

  it("flags rgb > a violations on a malformed premul texture", async () => {
    const gpuDevice = device as GPUDevice;
    const ctx = createGPUContextFromDevice(gpuDevice);
    const executor = createExecutor();

    const width = 4;
    const height = 4;
    // Deliberately invalid premul: rgb=255, a=128 — every texel violates.
    const pixels = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      pixels[i * 4 + 0] = 255;
      pixels[i * 4 + 1] = 255;
      pixels[i * 4 + 2] = 255;
      pixels[i * 4 + 3] = 128;
    }

    const source = createLabeledTexture(gpuDevice, {
      label: "invalid-premul-source",
      width,
      height,
      format: "rgba8unorm",
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT
    });
    gpuDevice.queue.writeTexture(
      { texture: source.texture },
      pixels,
      { bytesPerRow: width * 4, rowsPerImage: height },
      { width, height }
    );

    const output = createLabeledTexture(gpuDevice, {
      label: "invalid-premul-output",
      width,
      height,
      format: "rgba8unorm",
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC
    });

    const encoder = gpuDevice.createCommandEncoder();
    // tint = identity (1,1,1,1) so the output is a byte-exact copy of the
    // invalid source.
    executor.encode({
      ctx,
      module: passthroughV1,
      encoder,
      inputs: { source },
      output,
      params: { tint: d.vec4f(1, 1, 1, 1) },
      dispatch: { kind: "fragment" }
    });
    gpuDevice.queue.submit([encoder.finish()]);

    const violations = await consumePremulDebugWarnings(ctx);
    expect(violations).toHaveLength(1);
    const [v] = violations;
    expect(v.moduleKey).toBe("_canary.passthrough@1");
    expect(v.totalChecked).toBe(width * height);
    expect(v.rgbExceedsA).toBe(width * height);
    expect(v.negative).toBe(0);
    expect(v.nan).toBe(0);

    source.destroy();
    output.destroy();
    ctx.scratch.dispose();
  });

  it("returns empty list when no validation passes were encoded", async () => {
    const gpuDevice = device as GPUDevice;
    const ctx = createGPUContextFromDevice(gpuDevice);
    const violations = await consumePremulDebugWarnings(ctx);
    expect(violations).toEqual([]);
  });
});

describe("premul debug validator buffer cleanup (CPU)", () => {
  async function withWebGPUFlagGlobals<T>(fn: () => Promise<T> | T): Promise<T> {
    const g = globalThis as Record<string, unknown>;
    const defaults: Record<string, Record<string, number>> = {
      GPUTextureUsage: { TEXTURE_BINDING: 0x04 },
      GPUShaderStage: { COMPUTE: 0x04 },
      GPUBufferUsage: {
        MAP_READ: 0x01,
        COPY_SRC: 0x04,
        COPY_DST: 0x08,
        STORAGE: 0x80
      },
      GPUMapMode: { READ: 0x01 }
    };
    const added: string[] = [];
    for (const [k, v] of Object.entries(defaults)) {
      if (!(k in g)) {
        g[k] = v;
        added.push(k);
      }
    }
    try {
      return await fn();
    } finally {
      for (const k of added) {
        delete g[k];
      }
    }
  }

  interface MockBuf {
    label: string;
    mapAsync: ReturnType<typeof vi.fn>;
    getMappedRange: ReturnType<typeof vi.fn>;
    unmap: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
  }

  function makeFakeEnv(options: {
    failMapAtReadbackIndex?: number;
    failGetMappedRangeAtReadbackIndex?: number;
    failCopyAtCall?: number;
  }) {
    const buffers: MockBuf[] = [];
    let readbackCount = 0;
    let copyCount = 0;

    const fakeDevice = {
      createBindGroupLayout: vi.fn(() => ({})),
      createShaderModule: vi.fn(() => ({})),
      createPipelineLayout: vi.fn(() => ({})),
      createComputePipeline: vi.fn(() => ({})),
      createBindGroup: vi.fn(() => ({})),
      createBuffer: vi.fn((desc: { label?: string }) => {
        const isReadback = desc.label === "premul-validator-readback";
        const rbIdx = isReadback ? readbackCount++ : -1;
        const buf: MockBuf = {
          label: desc.label ?? "",
          mapAsync: vi.fn(async () => {
            if (isReadback && rbIdx === options.failMapAtReadbackIndex) {
              throw new Error(`injected mapAsync failure #${rbIdx}`);
            }
          }),
          getMappedRange: vi.fn(() => {
            if (isReadback && rbIdx === options.failGetMappedRangeAtReadbackIndex) {
              throw new Error(`injected getMappedRange failure #${rbIdx}`);
            }
            return new Uint32Array([0, 0, 0, 16]).buffer;
          }),
          unmap: vi.fn(),
          destroy: vi.fn()
        };
        buffers.push(buf);
        return buf as unknown as GPUBuffer;
      }),
      queue: {
        writeBuffer: vi.fn()
      }
    } as unknown as GPUDevice;

    const fakeCtx = { device: fakeDevice } as unknown as GPUContext;
    const fakePass = {
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      dispatchWorkgroups: vi.fn(),
      end: vi.fn()
    };
    const fakeEncoder = {
      beginComputePass: vi.fn(() => fakePass),
      copyBufferToBuffer: vi.fn(() => {
        if (++copyCount === options.failCopyAtCall) {
          throw new Error("injected copyBufferToBuffer failure");
        }
      })
    } as unknown as GPUCommandEncoder;

    const fakeOutput = new LabeledTexture(
      {
        usage: 0x04,
        createView: () => ({})
      } as unknown as GPUTexture,
      {
        label: "out",
        format: "rgba8unorm",
        width: 4,
        height: 4,
        meta: { colorSpace: "srgb", alpha: "premultiplied", bindingKind: "texture_2d" }
      }
    );

    return { buffers, fakeCtx, fakeEncoder, fakeOutput };
  }

  it("destroys current and remaining queued buffers when mapAsync fails mid-batch", async () => {
    await withWebGPUFlagGlobals(async () => {
      const { buffers, fakeCtx, fakeEncoder, fakeOutput } = makeFakeEnv({
        failMapAtReadbackIndex: 1
      });

      for (let i = 0; i < 3; i++) {
        encodePremulValidationPass({
          ctx: fakeCtx,
          module: passthroughV1,
          encoder: fakeEncoder,
          output: fakeOutput
        });
      }
      expect(buffers).toHaveLength(6); // 3 counters + 3 readbacks

      await expect(consumePremulDebugWarnings(fakeCtx)).rejects.toThrow(
        "injected mapAsync failure #1"
      );

      // Every single buffer (succeeded #0, failed #1, and remaining #2) must be destroyed.
      for (const buf of buffers) {
        expect(buf.destroy).toHaveBeenCalledTimes(1);
      }
      // Only entry #0 mapped cleanly; #1 rejected in mapAsync and #2 never mapped.
      const readbacks = buffers.filter((b) => b.label === "premul-validator-readback");
      expect(readbacks[0].unmap).toHaveBeenCalledTimes(1);
      expect(readbacks[1].unmap).not.toHaveBeenCalled();
      expect(readbacks[2].unmap).not.toHaveBeenCalled();
    });
  });

  it("unmaps and destroys the failing entry plus remaining queued buffers when getMappedRange throws", async () => {
    await withWebGPUFlagGlobals(async () => {
      const { buffers, fakeCtx, fakeEncoder, fakeOutput } = makeFakeEnv({
        failGetMappedRangeAtReadbackIndex: 0
      });

      for (let i = 0; i < 2; i++) {
        encodePremulValidationPass({
          ctx: fakeCtx,
          module: passthroughV1,
          encoder: fakeEncoder,
          output: fakeOutput
        });
      }
      expect(buffers).toHaveLength(4);

      await expect(consumePremulDebugWarnings(fakeCtx)).rejects.toThrow(
        "injected getMappedRange failure #0"
      );

      for (const buf of buffers) {
        expect(buf.destroy).toHaveBeenCalledTimes(1);
      }
      const readbacks = buffers.filter((b) => b.label === "premul-validator-readback");
      expect(readbacks[0].unmap).toHaveBeenCalledTimes(1);
      expect(readbacks[1].unmap).not.toHaveBeenCalled();
    });
  });

  it("destroys counters and readback buffers if encodePremulValidationPass throws before queuing", async () => {
    await withWebGPUFlagGlobals(() => {
      const { buffers, fakeCtx, fakeEncoder, fakeOutput } = makeFakeEnv({
        failCopyAtCall: 1
      });

      expect(() =>
        encodePremulValidationPass({
          ctx: fakeCtx,
          module: passthroughV1,
          encoder: fakeEncoder,
          output: fakeOutput
        })
      ).toThrow("injected copyBufferToBuffer failure");

      expect(buffers).toHaveLength(2);
      for (const buf of buffers) {
        expect(buf.destroy).toHaveBeenCalledTimes(1);
      }
    });
  });
});
