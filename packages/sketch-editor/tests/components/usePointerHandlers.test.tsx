/**
 * @vitest-environment jsdom
 */
import React from "react";
import { renderHook as renderReactHook } from "@testing-library/react";
import { createSketchInstance, SketchProvider } from "../../src/stores/SketchInstance.js";
import { stub } from "../doubles.js";
import { act, renderHook } from "../render.js";
import { usePointerHandlers } from "../../src/components/sketchCanvasHooks/usePointerHandlers.js";
import { getToolHandler } from "../instance.js";
import { testSketch as tools } from "../instance.js";
import type { ToolHandler } from "../instance.js";
import { TransformTool } from "../../src/components/tools/TransformTool.js";
import { MoveTool } from "../../src/components/tools/MoveTool.js";
import { createDefaultDocument } from "../../src/components/types/index.js";
import type { UsePointerHandlersParams } from "../../src/components/sketchCanvasHooks/usePointerHandlers.js";

function makeParams(): UsePointerHandlersParams {
  const doc = createDefaultDocument(64, 64);
  const container = document.createElement("div");
  const displayCanvas = document.createElement("canvas");
  const overlayCanvas = document.createElement("canvas");
  const cursorCanvas = document.createElement("canvas");
  const gizmoCanvas = document.createElement("canvas");

  return {
    doc,
    activeTool: "brush",
    interactionTool: "brush",
    zoom: 1,
    pan: { x: 0, y: 0 },
    mirrorX: false,
    mirrorY: false,
    symmetryMode: "off",
    symmetryRays: 6,
    selection: null,
    selectStartRef: { current: null },
    lassoPointsRef: { current: [] },
    displayCanvasRef: { current: displayCanvas },
    overlayCanvasRef: { current: overlayCanvas },
    cursorCanvasRef: { current: cursorCanvas },
    gizmoCanvasRef: { current: gizmoCanvas },
    containerRef: { current: container },
    layerCanvasesRef: { current: new Map() },
    mousePositionRef: { current: { x: 0, y: 0 } },
    activeStrokeRef: { current: null },
    runtime: {
      readbackComposite: vi.fn(() => null)
    } as never,
    getOrCreateLayerCanvas: vi.fn(() => document.createElement("canvas")),
    invalidateLayer: vi.fn(),
    redraw: vi.fn(),
    redrawDirty: vi.fn(),
    requestRedraw: vi.fn(),
    requestDirtyRedraw: vi.fn(),
    clearOverlay: vi.fn(),
    drawSelectionOverlay: vi.fn(),
    appendSelectionOverlay: vi.fn(),
    drawOverlayShape: vi.fn(),
    drawOverlayGradient: vi.fn(),
    drawOverlayCrop: vi.fn(),
    drawOverlaySelection: vi.fn(),
    drawOverlayLassoPreview: vi.fn(),
    drawCursor: vi.fn(),
    clearGizmo: vi.fn(),
    drawGizmo: vi.fn(),
    onZoomChange: vi.fn(),
    onPanChange: vi.fn(),
    onStrokeStart: vi.fn(),
    onStrokeEnd: vi.fn(),
    onLayerTransformChange: vi.fn(),
    onLayerContentBoundsChange: vi.fn(),
    onBrushSizeChange: vi.fn(),
    onContextMenu: vi.fn(),
    onTransformContextMenu: vi.fn(),
    onCropComplete: vi.fn(),
    onEyedropperPick: undefined,
    isolatedLayerId: null,
    onSelectionChange: vi.fn(),
    onAutoPickLayer: vi.fn(),
    foregroundColor: "#000000",
    onCanvasLeave: vi.fn(),
    setLayerTransformPreview: vi.fn(),
    clearLayerTransformPreview: vi.fn()
  };
}

describe("usePointerHandlers", () => {
  it("addresses the new tool registry after an instance change", () => {
    const first = createSketchInstance();
    const second = createSketchInstance();
    const firstCancel = vi.fn();
    const secondCancel = vi.fn();
    first.getToolHandler("brush").onCancel = firstCancel;
    second.getToolHandler("brush").onCancel = secondCancel;
    let active = first;
    const params = makeParams();
    const { result, rerender, unmount } = renderReactHook(() => usePointerHandlers(params), {
      wrapper: ({ children }) => <SketchProvider instance={active}>{children}</SketchProvider>
    });
    active = second;
    rerender();
    act(() => { result.current.cancelActiveTool(); });
    expect(secondCancel).toHaveBeenCalledOnce();
    expect(firstCancel).not.toHaveBeenCalled();
    unmount();
  });

  it("commits after pointer up and cancels through the active tool lifecycle", async () => {
    const params = makeParams();
    const events: string[] = [];
    const onCommit = vi.fn(async () => { events.push("commit"); });
    const onCancel = vi.fn();
    const handler: ToolHandler = {
      toolId: "brush",
      onDown: vi.fn(() => true),
      onUp: vi.fn(() => { events.push("up"); }),
      onCommit,
      onCancel
    };
    const realGetToolHandler = tools.getToolHandler;
    const factory = vi.spyOn(tools, "getToolHandler").mockImplementation(
      (tool) => tool === "brush" ? handler : realGetToolHandler(tool)
    );
    try {
      const { result, rerender, unmount } = renderHook(
        (hookParams: UsePointerHandlersParams) => usePointerHandlers(hookParams),
        { initialProps: params }
      );
      const target = document.createElement("div");
      target.setPointerCapture = vi.fn();
      const event = stub<React.PointerEvent>({
        button: 0,
        clientX: 10,
        clientY: 10,
        pointerId: 1,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        nativeEvent: {} as PointerEvent,
        target
      });
      act(() => { result.current.handlePointerDown(event); });
      expect(handler.onDown).toHaveBeenCalledTimes(1);
      expect(onCommit).not.toHaveBeenCalled();
      await act(async () => { result.current.handlePointerUp(event); });
      expect(events).toEqual(["up", "commit"]);
      expect(onCommit).toHaveBeenCalledTimes(1);
      expect(onCommit).toHaveBeenCalledWith(expect.objectContaining({ doc: params.doc }));
      act(() => { result.current.cancelActiveTool(); });
      expect(onCancel).toHaveBeenCalledTimes(1);
      rerender({ ...params, activeTool: "select", interactionTool: "select" });
      expect(onCancel).toHaveBeenCalledTimes(2);
      unmount();
    } finally {
      factory.mockRestore();
    }
  });

  it("shows grabbing cursor while actively panning", () => {
    const params = makeParams();
    const target = document.createElement("div");
    (target as HTMLElement).setPointerCapture = vi.fn();

    const { result } = renderHook(() => usePointerHandlers(params));

    act(() => {
      result.current.handlePointerDown(stub<React.PointerEvent>({
        button: 1,
        clientX: 100,
        clientY: 120,
        pointerId: 1,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        nativeEvent: {} as PointerEvent,
        target
      }));
    });

    expect(result.current.containerCursor).toBe("grabbing");

    act(() => {
      result.current.handlePointerUp(stub<React.PointerEvent>({
        clientX: 100,
        clientY: 120,
        nativeEvent: {} as PointerEvent
      }));
    });

    expect(result.current.containerCursor).toBe("none");
  });

  it("shows grab cursor while Space is held (before pan drag)", () => {
    const params = makeParams();
    const { result } = renderHook(() => usePointerHandlers(params));

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", bubbles: true })
      );
    });

    expect(result.current.containerCursor).toBe("grab");

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keyup", { key: " ", bubbles: true })
      );
    });

    expect(result.current.containerCursor).toBe("none");
  });

  it("re-syncs TransformTool state when the active layer changes while transform stays active", () => {
    const initialDoc = createDefaultDocument(64, 64);
    initialDoc.layers[0].contentBounds = { x: 0, y: 0, width: 32, height: 32 };

    const nextLayer = {
      ...initialDoc.layers[0],
      id: "layer-2",
      name: "Layer 2",
      transform: { kind: "affine" as const, x: 40, y: 12, scaleX: 1, scaleY: 1, rotation: 0 },
      contentBounds: { x: 0, y: 0, width: 20, height: 20 }
    };
    initialDoc.layers = [initialDoc.layers[0], nextLayer];

    const params = makeParams();
    params.doc = initialDoc;

    const { rerender } = renderHook((hookParams: UsePointerHandlersParams) => usePointerHandlers(hookParams), {
      initialProps: params
    });

    rerender({
      ...params,
      activeTool: "transform",
      interactionTool: "transform"
    });

    const transformTool = getToolHandler("transform") as TransformTool;
    const originalT0 = transformTool.getOriginalTransform();
    expect(originalT0.kind === "affine" ? originalT0.x : NaN).toBe(0);

    const gizmoListener = vi.fn();
    const unsubscribe = transformTool.subscribeGizmo(gizmoListener);
    const updatedDoc = {
      ...initialDoc,
      activeLayerId: nextLayer.id
    };
    rerender({
      ...params,
      activeTool: "transform",
      interactionTool: "transform",
      doc: updatedDoc
    });

    const originalT1 = transformTool.getOriginalTransform();
    expect(originalT1.kind === "affine" ? originalT1.x : NaN).toBe(40);
    // Snapshot subscribers fire when syncActiveLayer reconciles to the new layer.
    expect(gizmoListener).toHaveBeenCalled();
    unsubscribe();
  });

  it("re-syncs MoveTool gizmo when the active layer changes while move stays active", () => {
    const initialDoc = createDefaultDocument(64, 64);
    const nextLayer = {
      ...initialDoc.layers[0],
      id: "layer-2",
      name: "Layer 2"
    };
    initialDoc.layers = [initialDoc.layers[0], nextLayer];

    const params = makeParams();
    params.doc = initialDoc;

    const { rerender } = renderHook((hookParams: UsePointerHandlersParams) => usePointerHandlers(hookParams), {
      initialProps: params
    });

    rerender({
      ...params,
      activeTool: "move",
      interactionTool: "move"
    });

    const moveTool = getToolHandler("move") as MoveTool;
    expect(moveTool).toBeInstanceOf(MoveTool);

    vi.mocked(params.clearGizmo).mockClear();
    const updatedDoc = {
      ...initialDoc,
      activeLayerId: nextLayer.id
    };
    rerender({
      ...params,
      activeTool: "move",
      interactionTool: "move",
      doc: updatedDoc
    });

    expect(params.clearGizmo).toHaveBeenCalled();
  });
});
