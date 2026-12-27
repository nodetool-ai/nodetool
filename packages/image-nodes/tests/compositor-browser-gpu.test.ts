/**
 * Regression test for CompositorNode on the browser path: verifies it reuses
 * the cached GPUContext from `getGpuContext()` instead of allocating a fresh
 * uncached WebGPU GPUDevice on every invocation.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { RAW_RGBA_MIME } from "@nodetool-ai/protocol";

const fakeDevice = { label: "cached-browser-device" } as unknown as GPUDevice;
const createBrowserGPUContext = vi.fn(async () => ({
  device: fakeDevice
}));
const compositeLayersHeadless = vi.fn(
  async (
    _device: GPUDevice,
    _layers: unknown,
    width: number,
    height: number
  ) => ({
    rgba: new Uint8Array(width * height * 4),
    width,
    height
  })
);

vi.mock("@nodetool-ai/config", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@nodetool-ai/config")>();
  return {
    ...actual,
    IS_NODE: false
  };
});

vi.mock("@nodetool-ai/gpu/webgpu", () => ({
  createBrowserGPUContext,
  compositeLayersHeadless
}));

const { CompositorNode } = await import("../src/nodes/image.js");

describe("CompositorNode browser GPU context reuse", () => {
  beforeEach(() => {
    compositeLayersHeadless.mockClear();
  });

  it("reuses the cached browser GPUContext across invocations", async () => {
    const rawLayer = {
      type: "image",
      data: new Uint8Array(4 * 4 * 4),
      mimeType: RAW_RGBA_MIME,
      width: 4,
      height: 4
    };

    const runOnce = async () => {
      const node = new CompositorNode();
      node.assign({
        layers: [{ opacity: 1, blend_mode: "over", visible: true }],
        image_0: rawLayer
      });
      return node.process();
    };

    await runOnce();
    await runOnce();
    await runOnce();

    expect(createBrowserGPUContext).toHaveBeenCalledTimes(1);
    expect(compositeLayersHeadless).toHaveBeenCalledTimes(3);
    for (const call of compositeLayersHeadless.mock.calls) {
      expect(call[0]).toBe(fakeDevice);
    }
  });
});
