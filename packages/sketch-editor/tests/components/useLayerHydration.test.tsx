/**
 * @vitest-environment jsdom
 */
import React from "react";
import { stub } from "../doubles.js";
import { act, renderHook } from "../render.js";
import { useLayerHydration } from "../../src/components/sketchCanvasHooks/useLayerHydration.js";
import type { DisplayFrameCoordinator } from "../../src/components/sketchCanvasHooks/DisplayFrameCoordinator.js";
import { createDefaultDocument } from "../../src/components/types/index.js";
import type { SketchRuntime } from "../../src/components/rendering/index.js";

describe("useLayerHydration", () => {
  it("hydrates image-backed layers from imageReference uri when layer data is null", () => {
    const doc = createDefaultDocument(64, 64);
    const layer = doc.layers[0];
    layer.locked = true;
    layer.data = null;
    layer.imageReference = {
      uri: "https://example.com/source.png",
      naturalWidth: 64,
      naturalHeight: 64,
      objectFit: "fill"
    };

    const runtime = stub<SketchRuntime>({
      deleteLayerCanvas: vi.fn(),
      setLayerData: vi.fn(),
    });

    const layerCanvasesRef = {
      current: new Map<string, HTMLCanvasElement>()
    };

    const getOrCreateLayerCanvas = vi.fn(() => {
      const canvas = window.document.createElement("canvas");
      canvas.width = 64;
      canvas.height = 64;
      layerCanvasesRef.current.set(layer.id, canvas);
      return canvas;
    });

    renderHook(() =>
      useLayerHydration({
        doc,
        runtime,
        layerCanvasesRef,
        runtimeRef: { current: runtime },
        getOrCreateLayerCanvas,
        invalidateLayer: vi.fn(),
        requestRedraw: vi.fn()
      })
    );

    expect(vi.mocked(runtime.setLayerData)).toHaveBeenCalledWith(
      layer.id,
      layer.imageReference.uri,
      expect.any(Object),
      expect.any(Function),
      layer.imageReference.objectFit
    );
  });

  // The locator is handed on verbatim: an `asset://` reference resolves to the
  // asset's own `get_url`, an async lookup the runtime does right before it
  // loads the image. Rewriting it to `/api/storage/<id>` here would 404.
  it("passes an asset-backed imageReference uri through to the runtime", () => {
    const doc = createDefaultDocument(64, 64);
    const layer = doc.layers[0];
    layer.locked = true;
    layer.data = null;
    layer.imageReference = {
      uri: "asset://input-layer.png",
      naturalWidth: 64,
      naturalHeight: 64,
      objectFit: "fill"
    };

    const runtime = stub<SketchRuntime>({
      deleteLayerCanvas: vi.fn(),
      setLayerData: vi.fn(),
    });

    const layerCanvasesRef = {
      current: new Map<string, HTMLCanvasElement>()
    };

    const getOrCreateLayerCanvas = vi.fn(() => {
      const canvas = window.document.createElement("canvas");
      canvas.width = 64;
      canvas.height = 64;
      layerCanvasesRef.current.set(layer.id, canvas);
      return canvas;
    });

    renderHook(() =>
      useLayerHydration({
        doc,
        runtime,
        layerCanvasesRef,
        runtimeRef: { current: runtime },
        getOrCreateLayerCanvas,
        invalidateLayer: vi.fn(),
        requestRedraw: vi.fn()
      })
    );

    expect(vi.mocked(runtime.setLayerData)).toHaveBeenCalledWith(
      layer.id,
      "asset://input-layer.png",
      expect.any(Object),
      expect.any(Function),
      layer.imageReference.objectFit
    );
  });

  it("marks hydration complete only after all async layer decodes finish", () => {
    const doc = createDefaultDocument(64, 64);
    doc.layers[0].data = "data:image/png;base64,layer-1";
    const extraLayer = {
      ...doc.layers[0],
      id: "layer-2",
      name: "Layer 2",
      data: "data:image/png;base64,layer-2"
    };
    doc.layers = [doc.layers[0], extraLayer];

    const setLayerDataCallbacks: Array<() => void> = [];
    const runtime = stub<SketchRuntime>({
      deleteLayerCanvas: vi.fn(),
      setLayerData: vi.fn(
        (
          _layerId: string,
          _data: string | null,
          _bounds: unknown,
          onComplete?: () => void
        ) => {
          if (onComplete) {
            setLayerDataCallbacks.push(onComplete);
          }
        }
      )
    });

    const layerCanvasesRef = {
      current: new Map<string, HTMLCanvasElement>()
    };
    const getOrCreateLayerCanvas = vi.fn((layerId: string) => {
      const canvas = window.document.createElement("canvas");
      canvas.width = 64;
      canvas.height = 64;
      layerCanvasesRef.current.set(layerId, canvas);
      return canvas;
    });
    const invalidateLayer = vi.fn();
    const requestRedraw = vi.fn();
    const markHydrationScheduled = vi.fn();
    const markHydrationComplete = vi.fn();
    const coordinatorRef = {
      current: stub<DisplayFrameCoordinator>({
        markHydrationScheduled,
        markHydrationComplete
      })
    } as React.MutableRefObject<DisplayFrameCoordinator | null>;

    renderHook(() =>
      useLayerHydration({
        doc,
        runtime,
        layerCanvasesRef,
        runtimeRef: { current: runtime },
        getOrCreateLayerCanvas,
        invalidateLayer,
        requestRedraw,
        coordinatorRef
      })
    );

    expect(markHydrationComplete).not.toHaveBeenCalled();
    expect(markHydrationScheduled).toHaveBeenCalledTimes(1);
    expect(setLayerDataCallbacks).toHaveLength(2);

    act(() => {
      setLayerDataCallbacks[0]();
    });
    expect(markHydrationComplete).not.toHaveBeenCalled();

    act(() => {
      setLayerDataCallbacks[1]();
    });
    expect(markHydrationComplete).toHaveBeenCalledTimes(1);
    expect(invalidateLayer).toHaveBeenCalledTimes(2);
    expect(requestRedraw).toHaveBeenCalledTimes(2);
  });

  it("ignores stale hydration callbacks from a superseded cycle", () => {
    const initialDoc = createDefaultDocument(64, 64);
    initialDoc.layers[0].data = "data:image/png;base64,initial";

    const nextDoc = createDefaultDocument(64, 64);
    nextDoc.layers[0].data = "data:image/png;base64,next";

    const callbacksBySource = new Map<string, () => void>();
    const runtime = stub<SketchRuntime>({
      deleteLayerCanvas: vi.fn(),
      setLayerData: vi.fn(
        (
          _layerId: string,
          data: string | null,
          _bounds: unknown,
          onComplete?: () => void
        ) => {
          if (data && onComplete) {
            callbacksBySource.set(data, onComplete);
          }
        }
      )
    });

    const layerCanvasesRef = {
      current: new Map<string, HTMLCanvasElement>()
    };
    const getOrCreateLayerCanvas = vi.fn((layerId: string) => {
      const canvas = window.document.createElement("canvas");
      canvas.width = 64;
      canvas.height = 64;
      layerCanvasesRef.current.set(layerId, canvas);
      return canvas;
    });
    const invalidateLayer = vi.fn();
    const requestRedraw = vi.fn();
    const markHydrationScheduled = vi.fn();
    const markHydrationComplete = vi.fn();
    const coordinatorRef = {
      current: stub<DisplayFrameCoordinator>({
        markHydrationScheduled,
        markHydrationComplete
      })
    } as React.MutableRefObject<DisplayFrameCoordinator | null>;

    const { rerender } = renderHook(
      ({ doc }) =>
        useLayerHydration({
          doc,
          runtime,
          layerCanvasesRef,
          runtimeRef: { current: runtime },
          getOrCreateLayerCanvas,
          invalidateLayer,
          requestRedraw,
          coordinatorRef
        }),
      {
        initialProps: { doc: initialDoc }
      }
    );

    rerender({ doc: nextDoc });

    expect(markHydrationScheduled).toHaveBeenCalledTimes(2);

    callbacksBySource.get("data:image/png;base64,initial")?.();
    expect(invalidateLayer).not.toHaveBeenCalled();
    expect(requestRedraw).not.toHaveBeenCalled();
    expect(markHydrationComplete).not.toHaveBeenCalled();

    callbacksBySource.get("data:image/png;base64,next")?.();
    expect(invalidateLayer).toHaveBeenCalledTimes(1);
    expect(requestRedraw).toHaveBeenCalledTimes(1);
    expect(markHydrationComplete).toHaveBeenCalledTimes(1);
  });
});
