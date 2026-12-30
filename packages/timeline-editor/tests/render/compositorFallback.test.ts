import { afterEach, describe, expect, it, vi } from "vitest";
import { createCompositor } from "../../src/components/preview/gpu/createCompositor.js";
import { logPreviewFailure } from "../../src/components/preview/previewFailure.js";

const init = vi.hoisted(() => vi.fn());
const dispose = vi.hoisted(() => vi.fn());
vi.mock("../../src/components/preview/gpu/compositor.js", () => ({
  WebGPUCompositor: class {
    init = init;
    dispose = dispose;
  }
}));
vi.mock("../../src/components/preview/previewFailure.js", () => ({
  logPreviewFailure: vi.fn()
}));

describe("preview fallback", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it.each([
    { unavailable: true, reason: "No adapter", reports: 0 },
    { unavailable: false, reason: "Shader failed", reports: 1 }
  ])("falls back to Canvas2D after $reason", async ({ unavailable, reason, reports }) => {
    vi.stubGlobal("navigator", { gpu: {} });
    init.mockResolvedValue({ ok: false, unavailable, reason });
    const canvas = { width: 10, height: 10, getContext: () => ({}) } as unknown as HTMLCanvasElement;
    const result = await createCompositor(canvas);
    expect(result.backend).toBe("canvas2d");
    expect(result.init.ok).toBe(true);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(logPreviewFailure).toHaveBeenCalledTimes(reports);
    result.compositor.dispose();
  });
});
