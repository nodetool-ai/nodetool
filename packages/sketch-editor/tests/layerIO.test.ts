import { afterEach, expect, it, vi } from "vitest";

import { findContentRect } from "../src/components/rendering/canvas2d/layerIO.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each([[48, 32], [64, 800], [240, 16], [384, 512]])(
  "preserves fully painted layers at %i by %i when detecting transparent margins",
  (width, height) => {
    const proxy = {
      width: 0,
      height: 0,
      getContext: () => ({
        drawImage() {},
        getImageData: () => ({
          data: new Uint8ClampedArray(proxy.width * proxy.height * 4).fill(255)
        })
      })
    };
    vi.stubGlobal("window", { document: { createElement: () => proxy } });
    expect(findContentRect({ width, height } as HTMLCanvasElement)).toEqual({
      x: 0, y: 0, width, height
    });
  }
);
