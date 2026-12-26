import { describe, it, expect, vi } from "vitest";
import { compositeLayersHeadless } from "../src/compositor/headless.js";
import { WebGPULayerCompositor } from "../src/compositor/compositor.js";
import { blendModeGpuId } from "../src/blend/blendModes.js";
import { createNodeGPUDevice } from "../src/node.js";

/**
 * End-to-end proof of the headless (server-side) compositing path: upload two
 * straight-alpha RGBA layers, blend them through `WebGPULayerCompositor`, and
 * read the pixels back. Requires a real `GPUDevice` (browser `navigator.gpu`
 * or the Node Dawn `webgpu` package); skips when none is available, exactly
 * like the canary smoke test.
 */
async function tryGetDevice(): Promise<GPUDevice | null> {
  const nav = (globalThis as { navigator?: { gpu?: GPU } }).navigator;
  if (nav?.gpu) {
    const adapter = await nav.gpu.requestAdapter();
    return (await adapter?.requestDevice()) ?? null;
  }
  // Use the production Node/Dawn acquisition path so this test exercises the
  // same global-install behaviour the server relies on (without it, typegpu's
  // layout builder throws `GPUShaderStage is not defined`).
  try {
    return await createNodeGPUDevice();
  } catch {
    return null;
  }
}

function solid(
  width: number,
  height: number,
  rgba: [number, number, number, number]
): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    out[i * 4] = rgba[0];
    out[i * 4 + 1] = rgba[1];
    out[i * 4 + 2] = rgba[2];
    out[i * 4 + 3] = rgba[3];
  }
  return out;
}

const device = await tryGetDevice();

describe.skipIf(!device)("headless composite (GPU)", () => {
  it("an opaque top layer fully covers the base", async () => {
    const dev = device as GPUDevice;
    const result = await compositeLayersHeadless(
      dev,
      [
        {
          rgba: solid(2, 2, [255, 0, 0, 255]),
          width: 2,
          height: 2,
          opacity: 1,
          blendModeId: blendModeGpuId("normal")
        },
        {
          rgba: solid(2, 2, [0, 0, 255, 255]),
          width: 2,
          height: 2,
          opacity: 1,
          blendModeId: blendModeGpuId("normal")
        }
      ],
      2,
      2
    );
    expect(result.width).toBe(2);
    expect(result.height).toBe(2);
    for (let i = 0; i < 4; i++) {
      expect(result.rgba[i * 4]).toBe(0);
      expect(result.rgba[i * 4 + 2]).toBe(255);
      expect(result.rgba[i * 4 + 3]).toBe(255);
    }
  });

  it("a half-opacity normal layer blends 50/50 with the base", async () => {
    const dev = device as GPUDevice;
    const result = await compositeLayersHeadless(
      dev,
      [
        {
          rgba: solid(2, 2, [255, 0, 0, 255]),
          width: 2,
          height: 2,
          opacity: 1,
          blendModeId: blendModeGpuId("normal")
        },
        {
          rgba: solid(2, 2, [0, 0, 255, 255]),
          width: 2,
          height: 2,
          opacity: 0.5,
          blendModeId: blendModeGpuId("normal")
        }
      ],
      2,
      2
    );
    // co = 0.5*blue + 0.5*red ≈ (127, 0, 127), αo = 1.
    expect(Math.abs(result.rgba[0] - 127)).toBeLessThanOrEqual(2);
    expect(result.rgba[1]).toBe(0);
    expect(Math.abs(result.rgba[2] - 127)).toBeLessThanOrEqual(2);
    expect(result.rgba[3]).toBe(255);
  });

  it("returns straight (un-premultiplied) alpha for a semi-transparent result", async () => {
    // A single half-opacity layer over the transparent seed yields a partial
    // alpha. The readback must be straight-alpha — i.e. the GPU un-premultiply
    // pass divides RGB back out, so the colour is preserved at α≈128, not the
    // premultiplied (~128,0,0) it is stored as.
    const dev = device as GPUDevice;
    const result = await compositeLayersHeadless(
      dev,
      [
        {
          rgba: solid(2, 2, [255, 0, 0, 255]),
          width: 2,
          height: 2,
          opacity: 0.5,
          blendModeId: blendModeGpuId("normal")
        }
      ],
      2,
      2
    );
    // Straight alpha: red stays ~255 (not halved), alpha ≈ 128.
    expect(result.rgba[0]).toBeGreaterThanOrEqual(250);
    expect(result.rgba[1]).toBe(0);
    expect(result.rgba[2]).toBe(0);
    expect(Math.abs(result.rgba[3] - 128)).toBeLessThanOrEqual(2);
  });

  it("destroys compositor and uploaded layer textures if writeTexture fails mid-loop", async () => {
    const dev = device as GPUDevice;
    const origCreateTexture = dev.createTexture.bind(dev);
    const origWriteTexture = dev.queue.writeTexture.bind(dev.queue);
    const createdTextures: Array<{ label: string; destroy: ReturnType<typeof vi.spyOn> }> = [];
    const disposeSpy = vi.spyOn(WebGPULayerCompositor.prototype, "dispose");

    const createTexSpy = vi.spyOn(dev, "createTexture").mockImplementation((desc) => {
      const tex = origCreateTexture(desc);
      createdTextures.push({
        label: desc.label ?? "",
        destroy: vi.spyOn(tex, "destroy")
      });
      return tex;
    });

    let writeCalls = 0;
    const writeTexSpy = vi.spyOn(dev.queue, "writeTexture").mockImplementation((...args) => {
      if (++writeCalls === 2) {
        throw new Error("injected writeTexture failure");
      }
      return origWriteTexture(...args);
    });

    try {
      await expect(
        compositeLayersHeadless(
          dev,
          [
            {
              rgba: solid(2, 2, [255, 0, 0, 255]),
              width: 2,
              height: 2,
              opacity: 1,
              blendModeId: blendModeGpuId("normal")
            },
            {
              rgba: solid(2, 2, [0, 0, 255, 255]),
              width: 2,
              height: 2,
              opacity: 1,
              blendModeId: blendModeGpuId("normal")
            }
          ],
          2,
          2
        )
      ).rejects.toThrow("injected writeTexture failure");

      expect(disposeSpy).toHaveBeenCalledTimes(1);
      expect(createdTextures.length).toBeGreaterThanOrEqual(4);
      for (const entry of createdTextures) {
        expect(entry.destroy).toHaveBeenCalledTimes(1);
      }
    } finally {
      writeTexSpy.mockRestore();
      createTexSpy.mockRestore();
      disposeSpy.mockRestore();
    }
  });

  it("destroys readback buffer, resolved texture, sources, and compositor if mapAsync rejects", async () => {
    const dev = device as GPUDevice;
    const origCreateTexture = dev.createTexture.bind(dev);
    const origCreateBuffer = dev.createBuffer.bind(dev);
    const createdTextures: Array<{ label: string; destroy: ReturnType<typeof vi.spyOn> }> = [];
    let readbackUnmap: ReturnType<typeof vi.spyOn> | undefined;
    let readbackDestroy: ReturnType<typeof vi.spyOn> | undefined;
    const disposeSpy = vi.spyOn(WebGPULayerCompositor.prototype, "dispose");

    const createTexSpy = vi.spyOn(dev, "createTexture").mockImplementation((desc) => {
      const tex = origCreateTexture(desc);
      createdTextures.push({
        label: desc.label ?? "",
        destroy: vi.spyOn(tex, "destroy")
      });
      return tex;
    });

    const createBufSpy = vi.spyOn(dev, "createBuffer").mockImplementation((desc) => {
      const buf = origCreateBuffer(desc);
      if (desc.label === "headless-composite-readback") {
        vi.spyOn(buf, "mapAsync").mockRejectedValue(new Error("injected mapAsync failure"));
        readbackUnmap = vi.spyOn(buf, "unmap");
        readbackDestroy = vi.spyOn(buf, "destroy");
      }
      return buf;
    });

    try {
      await expect(
        compositeLayersHeadless(
          dev,
          [
            {
              rgba: solid(2, 2, [255, 0, 0, 255]),
              width: 2,
              height: 2,
              opacity: 1,
              blendModeId: blendModeGpuId("normal")
            }
          ],
          2,
          2
        )
      ).rejects.toThrow("injected mapAsync failure");

      expect(readbackUnmap).not.toHaveBeenCalled();
      expect(readbackDestroy).toHaveBeenCalledTimes(1);
      expect(disposeSpy).toHaveBeenCalledTimes(1);
      expect(createdTextures.some((t) => t.label === "headless-composite-resolved")).toBe(true);
      for (const entry of createdTextures) {
        expect(entry.destroy).toHaveBeenCalledTimes(1);
      }
    } finally {
      createBufSpy.mockRestore();
      createTexSpy.mockRestore();
      disposeSpy.mockRestore();
    }
  });
});
