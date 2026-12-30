import { describe, expect, it, beforeEach, afterEach } from "@jest/globals";
import { stub } from "../../../../../test-utils/doubles";
import { createCompositor } from "@nodetool-ai/timeline-editor/components/preview/gpu/createCompositor";

/**
 * Minimal fake canvas: vends a stub 2D context and refuses WebGPU, so the
 * factory exercises its fallback path without a real GPU. jsdom's own
 * `<canvas>` returns null for every `getContext`, which would also fall back
 * — but a stub lets us assert the Canvas2D path actually initialises.
 */
function fakeCanvas(): HTMLCanvasElement {
  const ctx2d = stub<CanvasRenderingContext2D>({
    setTransform() {},
    fillRect() {},
    drawImage() {},
    save() {},
    restore() {},
    beginPath() {},
    moveTo() {},
    arcTo() {},
    closePath() {},
    clip() {},
    fillStyle: "",
    filter: "none",
    globalAlpha: 1,
    globalCompositeOperation: "source-over"
  });
  // SAFETY: `getContext` is overloaded over every context id; this canvas
  // answers "2d" and refuses the rest, which is what the compositor asks.
  const getContext = ((type: string) =>
    type === "2d" ? ctx2d : null) as HTMLCanvasElement["getContext"];
  return stub<HTMLCanvasElement>({ width: 320, height: 180, getContext });
}

describe("createCompositor", () => {
  const originalGpu = (navigator as { gpu?: unknown }).gpu;

  beforeEach(() => {
    // Ensure WebGPU looks unavailable regardless of the host environment.
    Object.defineProperty(navigator, "gpu", {
      value: undefined,
      configurable: true
    });
  });

  afterEach(() => {
    Object.defineProperty(navigator, "gpu", {
      value: originalGpu,
      configurable: true
    });
  });

  it("falls back to the Canvas2D backend when WebGPU is unavailable", async () => {
    const { backend, init, compositor } = await createCompositor(fakeCanvas());
    expect(backend).toBe("canvas2d");
    expect(init.ok).toBe(true);
    // The fallback compositor honours the shared interface.
    expect(compositor.render).toEqual(expect.any(Function));
    compositor.dispose();
  });

  it("reports failure when neither backend can initialise", async () => {
    const blankCanvas = stub<HTMLCanvasElement>({
      width: 10,
      height: 10,
      getContext: () => null
    });
    const { backend, init } = await createCompositor(blankCanvas);
    expect(backend).toBe("canvas2d");
    expect(init.ok).toBe(false);
  });
});
