// @vitest-environment jsdom
import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";

import { renderHook, act, host } from "../render.js";

import { createDefaultDocument } from "../../src/components/types/index.js";
import { useCanvasGeometryActions } from "../../src/components/hooks/useCanvasGeometryActions.js";
import { useSketchStore } from "../instance.js";

describe("asset import", () => {
  const originalCreateImageBitmap = global.createImageBitmap;

  beforeEach(() => {
    vi.spyOn(host.media, "readBytes").mockResolvedValue(new ArrayBuffer(16));
    global.createImageBitmap = vi.fn(async () => ({
      width: 64,
      height: 48,
      close: vi.fn()
    })) as typeof createImageBitmap;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    global.createImageBitmap = originalCreateImageBitmap;
  });

  it("creates a locked imported layer from a dropped asset and keeps undo history", async () => {
    const document = createDefaultDocument(32, 32);
    document.canvas.backgroundColor = "#ffffff";
    act(() => {
      useSketchStore.getState().setDocument(document);
      useSketchStore.getState().pushHistory("rename layer");
    });
    const historyBefore = useSketchStore.getState().history;
    const pushHistory = vi.fn();

    const { result } = renderHook(() =>
      useCanvasGeometryActions({
        canvasRef: { current: null },
        document,
        pushHistory,
        updateLayerData: vi.fn(),
        setZoom: vi.fn(),
        setPan: vi.fn(),
        resizeCanvas: vi.fn(),
        offsetAllPaintLayersTransform: vi.fn(),
        commitPixelLayerChange: vi.fn(),
        syncPixelLayerFromCanvas: (() => null) as (
          layerId: string
        ) => string | null,
        reconcileAllLayerTransforms: vi.fn(),
        syncSketchOutputsNow: vi.fn()
      })
    );

    await act(async () => {
      await result.current.handleDropAsset({
        id: "asset-1", name: "Reference", content_type: "image/png"
      });
    });

    expect(pushHistory).toHaveBeenCalledWith("import asset", undefined, { timing: "before" });
    // The edit lands in the live document without resetting history.
    expect(useSketchStore.getState().history).toBe(historyBefore);
    expect(useSketchStore.getState().document).toEqual(
      expect.objectContaining({
        activeLayerId: expect.any(String),
        layers: expect.arrayContaining([
          expect.objectContaining({
            name: "Reference",
            locked: true,
            imageReference: expect.objectContaining({
              uri: "asset://asset-1",
              naturalWidth: 64,
              naturalHeight: 48,
              objectFit: "fill"
            })
          })
        ])
      })
    );
  });
});
