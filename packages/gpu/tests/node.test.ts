import { describe, it, expect, vi, afterEach } from "vitest";
import { getNodeGPUDevice } from "../src/node.js";
import { checkRenderTexture } from "../src/resourceValidation.js";

describe("getNodeGPUDevice cache invalidation", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("evicts the cached Dawn device after device.lost settles and acquires a fresh one", async () => {
    let first: GPUDevice;
    try {
      first = await getNodeGPUDevice();
    } catch {
      // No Vulkan/Dawn adapter available in this environment; covered by unit test below.
      return;
    }

    expect(await getNodeGPUDevice()).toBe(first);

    first.destroy();
    await first.lost;

    const second = await getNodeGPUDevice();
    expect(second).not.toBe(first);
    expect(await getNodeGPUDevice()).toBe(second);

    await checkRenderTexture(
      second,
      2,
      2,
      "rgba8unorm",
      GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC
    );
  });

  it("reacquires a device when a cached device's lost promise resolves (mocked Dawn)", async () => {
    vi.resetModules();

    let resolveLost1!: (info: GPUDeviceLostInfo) => void;
    let resolveLost2!: (info: GPUDeviceLostInfo) => void;
    const device1 = {
      label: "mock-device-1",
      lost: new Promise<GPUDeviceLostInfo>((resolve) => {
        resolveLost1 = resolve;
      })
    } as unknown as GPUDevice;
    const device2 = {
      label: "mock-device-2",
      lost: new Promise<GPUDeviceLostInfo>((resolve) => {
        resolveLost2 = resolve;
      })
    } as unknown as GPUDevice;

    const devices = [device1, device2];
    const requestDevice = vi.fn(async () => {
      const next = devices.shift();
      if (!next) {
        throw new Error("no more mock devices");
      }
      return next;
    });

    vi.doMock("webgpu", () => ({
      globals: undefined,
      create: () => ({
        requestAdapter: async () => ({
          requestDevice
        })
      })
    }));

    try {
      const mod = await import("../src/node.js");
      const first = await mod.getNodeGPUDevice();
      expect(first).toBe(device1);
      expect(await mod.getNodeGPUDevice()).toBe(device1);
      expect(requestDevice).toHaveBeenCalledTimes(1);

      resolveLost1({ reason: "destroyed", message: "test loss" } as GPUDeviceLostInfo);
      await device1.lost;

      const second = await mod.getNodeGPUDevice();
      expect(second).toBe(device2);
      expect(requestDevice).toHaveBeenCalledTimes(2);

      // Keep device2 clean on teardown.
      resolveLost2({ reason: "destroyed", message: "cleanup" } as GPUDeviceLostInfo);
      await device2.lost;
    } finally {
      vi.doUnmock("webgpu");
      vi.resetModules();
    }
  });
});
