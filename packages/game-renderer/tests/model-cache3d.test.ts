import { describe, expect, it, vi } from "vitest";
import { GameModelCache3D } from "../src/renderer3d/assets/cache.js";
import { triangleGlb } from "./fixtures/game3d.js";

describe("GameModelCache3D", () => {
  it("evicts rejected model loads so a subsequent get retries and succeeds", async () => {
    const bytes = triangleGlb();
    let attempts = 0;
    const resolveModel = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("Transient model load error");
      }
      return { bytes };
    });
    const controller = new AbortController();
    const cache = new GameModelCache3D({ canvas: {} as HTMLCanvasElement, resolveModel }, controller);
    try {
      await expect(cache.get("hero")).rejects.toThrow("Transient model load error");
      const loaded = await cache.get("hero");
      const cachedAgain = await cache.get("hero");
      expect(cachedAgain).toBe(loaded);
      expect(resolveModel).toHaveBeenCalledTimes(2);
    } finally {
      cache.dispose();
    }
  });

  it("retries after a missing-model rejection once the model becomes available", async () => {
    const bytes = triangleGlb();
    const resolveModel = vi.fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ bytes });
    const controller = new AbortController();
    const cache = new GameModelCache3D({ canvas: {} as HTMLCanvasElement, resolveModel }, controller);
    try {
      await expect(cache.get("prop")).rejects.toThrow("Model asset prop is missing");
      const loaded = await cache.get("prop");
      expect(loaded.gltf.scene.children.length).toBeGreaterThan(0);
      expect(resolveModel).toHaveBeenCalledTimes(2);
    } finally {
      cache.dispose();
    }
  });
});
