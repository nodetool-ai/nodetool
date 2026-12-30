// @vitest-environment jsdom
import { testSketch } from "../instance.js";
/**
 * Tests for tool handler architecture (Phase 3).
 *
 * Tests verify:
 * - getToolHandler returns correct handler types for all tools
 * - Tool handler instances are cached (singletons)
 * - Shape tools share a single handler
 * - All tool handlers implement the ToolHandler interface
 * - Individual tool handler basic behavior
 */

import { getToolHandler } from "../instance.js";
import { installGlobal, stub } from "../doubles.js";
import type { ToolPointerEvent } from "../instance.js";
import type { ToolRuntime } from "../../src/components/tools/types.js";
import { BrushTool } from "../../src/components/tools/BrushTool.js";
import { PencilTool } from "../../src/components/tools/PencilTool.js";
import { EraserTool } from "../../src/components/tools/EraserTool.js";
import { MoveTool } from "../../src/components/tools/MoveTool.js";
import { TransformTool } from "../../src/components/tools/TransformTool.js";
import { FillTool } from "../../src/components/tools/FillTool.js";
import { ShapeTool } from "../../src/components/tools/ShapeTool.js";
import { GradientTool } from "../../src/components/tools/GradientTool.js";
import { CropTool } from "../../src/components/tools/CropTool.js";
import { SelectTool } from "../../src/components/tools/SelectTool.js";
import { ColorPickerTool, sampleColorHex } from "../../src/components/tools/ColorPickerTool.js";
import { BlurTool } from "../../src/components/tools/BlurTool.js";
import { CloneStampTool } from "../../src/components/tools/CloneStampTool.js";
import { SegmentTool } from "../../src/components/tools/SegmentTool.js";
import type { SketchTool } from "../../src/components/types/index.js";
import { createDefaultDocument, createDefaultLayer, makeAffineTransform } from "../../src/components/types/index.js";
import { aff } from "./_transformFixtures.js";
import { rectSelectionMask, selectionHitTest } from "../../src/components/selection/index.js";
import { useSketchStore } from "../instance.js";
import * as magicWandAsync from "../../src/components/selection/magicWandAsync.js";
import { makeToolContext } from "./_toolContextFixture.js";

// Snapping has its own tests. These drags start a few pixels from the
// canvas edge, where snapping would move them onto it.
beforeEach(() => {
  useSketchStore.setState({ snapEnabled: false });
});

const isNumber = (value: unknown): value is number =>
  typeof value === "number";

// ─── Test helpers ──────────────────────────────────────────────────────────

function makePointerEvent(
  overrides?: Partial<ToolPointerEvent>
): ToolPointerEvent {
  return {
    point: { x: 10, y: 10 },
    pressure: 0.5,
    nativeEvent: stub<React.PointerEvent>({
      altKey: false,
      shiftKey: false,
      button: 0,
      clientX: 10,
      clientY: 10,
      pointerId: 1
    }),
    ...overrides
  };
}

/**
 * Create a minimal Canvas2D mock that is sufficient for fill and gradient
 * tool tests that generate temporary overlay canvases.
 */
function makeMock2dContext(
  canvas: HTMLCanvasElement
): CanvasRenderingContext2D {
  const gradient = { addColorStop: vi.fn() };
  // SAFETY: `createImageData` is overloaded (width/height, or an existing
  // ImageData); this double answers the width/height call, the only form the
  // fill and gradient tools make.
  const createImageData = ((width: number, height: number): ImageData => ({
    data: new Uint8ClampedArray(width * height * 4),
    width,
    height,
    colorSpace: "srgb"
  })) as CanvasRenderingContext2D["createImageData"];
  return stub<CanvasRenderingContext2D>({
    canvas,
    getImageData: vi.fn(() => ({
      data: new Uint8ClampedArray(canvas.width * canvas.height * 4),
      width: canvas.width,
      height: canvas.height,
      colorSpace: "srgb" as const
    })),
    putImageData: vi.fn(),
    createImageData,
    save: vi.fn(),
    restore: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    createLinearGradient: vi.fn(() => gradient),
    createRadialGradient: vi.fn(() => gradient)
  });
}

function makeImageData(
  width: number,
  height: number,
  fill: [number, number, number, number]
): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = fill[0];
    data[i + 1] = fill[1];
    data[i + 2] = fill[2];
    data[i + 3] = fill[3];
  }
  return { data, width, height, colorSpace: "srgb" } as ImageData;
}

// ─── Factory tests ─────────────────────────────────────────────────────────

describe("getToolHandler factory", () => {
  it("returns correct handler types for all tools", () => {
    const expected: SketchTool[] = [
      "brush",
      "pencil",
      "eraser",
      "move",
      "transform",
      "fill",
      "shape",
      "gradient",
      "crop",
      "select",
      "eyedropper",
      "blur",
      "clone_stamp",
      "adjust",
      "segment"
    ];
    for (const tool of expected) {
      const handler = getToolHandler(tool);
      expect(handler.toolId).toBe(tool);
    }
  });

  it("caches handler instances (singletons)", () => {
    const a = getToolHandler("brush");
    const b = getToolHandler("brush");
    expect(a).toBe(b);
  });

  it("returns the single ShapeTool for the shape tool", () => {
    const shape = getToolHandler("shape");
    expect(shape).toBeInstanceOf(ShapeTool);
  });
});

// ─── Interface compliance tests ────────────────────────────────────────────

describe("tool handler interface compliance", () => {
  const toolClasses = [
    BrushTool,
    PencilTool,
    EraserTool,
    MoveTool,
    TransformTool,
    FillTool,
    ShapeTool,
    GradientTool,
    CropTool,
    SelectTool,
    ColorPickerTool,
    BlurTool,
    CloneStampTool
  ];

  for (const ToolClass of toolClasses) {
    it(`${ToolClass.name} implements ToolHandler`, () => {
      const handler = new ToolClass(testSketch.editor);
      expect(handler.toolId).toEqual(expect.any(String));
      // At least onDown should exist for all tools
      expect(handler.onDown).toEqual(expect.any(Function));
    });
  }
});

// ─── Individual tool behavior tests ─────────────────────────────────────

describe("MoveTool", () => {
  it("starts a move gesture on pointer down", () => {
    const tool = new MoveTool(testSketch.editor);
    const ctx = makeToolContext();
    const event = makePointerEvent();
    const result = tool.onDown(ctx, event);
    expect(result).toBe(true);
    expect(ctx.onStrokeStart).toHaveBeenCalled();
  });

  it("invokes setLayerTransformPreview during move (not the store)", () => {
    const tool = new MoveTool(testSketch.editor);
    const ctx = makeToolContext();
    tool.onDown(ctx, makePointerEvent({ point: { x: 10, y: 10 } }));
    // A 10px move stays clear of every snap line on the 64px canvas.
    tool.onMove!(ctx, makePointerEvent({ point: { x: 20, y: 20 } }), []);
    // Preview now includes the full transform (scale/rotation preserved via
    // mergeTransformPreview) plus a matrix — not just {x, y}.
    expect(ctx.setLayerTransformPreview).toHaveBeenCalledWith(
      ctx.doc.activeLayerId,
      expect.objectContaining({ x: 10, y: 10, scaleX: 1, scaleY: 1, rotation: 0 })
    );
    // Store must NOT be updated on every move — only on pointer-up.
    expect(ctx.onLayerTransformChange).not.toHaveBeenCalled();
  });

  it("calls onStrokeEnd on pointer up", () => {
    const tool = new MoveTool(testSketch.editor);
    const ctx = makeToolContext();
    tool.onDown(ctx, makePointerEvent());
    tool.onUp!(ctx, makePointerEvent());
    expect(ctx.onStrokeEnd).toHaveBeenCalledWith(ctx.doc.activeLayerId, null, undefined, {
      syncDocumentFromCanvas: false
    });
  });

  it("syncActiveLayer refreshes gizmo when idle", () => {
    const tool = new MoveTool(testSketch.editor);
    const doc = createDefaultDocument(64, 64);
    const layer2 = {
      ...doc.layers[0],
      id: "layer-2",
      name: "Layer 2"
    };
    doc.layers = [doc.layers[0], layer2];
    const ctx = makeToolContext({ doc });
    tool.onActivate!(ctx);
    vi.mocked(ctx.clearGizmo).mockClear();

    tool.syncActiveLayer({
      ...ctx,
      doc: { ...doc, activeLayerId: layer2.id }
    });
    expect(ctx.clearGizmo).toHaveBeenCalled();
  });

  it("syncActiveLayer is a no-op while a move gesture is active", () => {
    const tool = new MoveTool(testSketch.editor);
    const ctx = makeToolContext();
    tool.onDown(ctx, makePointerEvent());
    vi.mocked(ctx.clearGizmo).mockClear();
    tool.syncActiveLayer(ctx);
    expect(ctx.clearGizmo).not.toHaveBeenCalled();
  });

  it("returns false when the active layer is locked without an image reference", () => {
    const tool = new MoveTool(testSketch.editor);
    const doc = createDefaultDocument(64, 64);
    const active = doc.layers.find((l) => l.id === doc.activeLayerId);
    if (active) {
      active.locked = true;
    }
    const ctx = makeToolContext({ doc });
    expect(tool.onDown(ctx, makePointerEvent())).toBe(false);
  });

  it("allows move when the active layer is locked but image-backed", () => {
    const tool = new MoveTool(testSketch.editor);
    const doc = createDefaultDocument(64, 64);
    const refLayer = createDefaultLayer("Ref", "raster", 64, 64);
    refLayer.locked = true;
    refLayer.imageReference = {
      uri: "https://example.com/x.png",
      naturalWidth: 64,
      naturalHeight: 64,
      objectFit: "fill"
    };
    doc.layers = [refLayer];
    doc.activeLayerId = refLayer.id;
    const ctx = makeToolContext({ doc });
    expect(tool.onDown(ctx, makePointerEvent())).toBe(true);
  });

  it("does not auto-pick another layer when move auto-select is disabled", () => {
    useSketchStore.setState((state) => ({
      ...state,
      toolSettings: {
        ...state.toolSettings,
        move: {
          ...state.toolSettings.move,
          autoSelect: false
        }
      }
    }));

    const tool = new MoveTool(testSketch.editor);
    const doc = createDefaultDocument(128, 128);
    const activeLayer = doc.layers[0];
    activeLayer.contentBounds = { x: 0, y: 0, width: 64, height: 64 };

    const topLayer = createDefaultLayer("Top", "raster", 64, 64);
    topLayer.contentBounds = { x: 0, y: 0, width: 64, height: 64 };
    doc.layers = [activeLayer, topLayer];
    doc.activeLayerId = activeLayer.id;

    const bottomCanvas = document.createElement("canvas");
    bottomCanvas.width = 64;
    bottomCanvas.height = 64;
    bottomCanvas.getContext("2d")!.fillRect(0, 0, 64, 64);

    const topCanvas = document.createElement("canvas");
    topCanvas.width = 64;
    topCanvas.height = 64;
    topCanvas.getContext("2d")!.fillRect(0, 0, 64, 64);

    const onAutoPickLayer = vi.fn((layerId: string) => {
      doc.activeLayerId = layerId;
    });
    const ctx = makeToolContext({
      doc,
      layerCanvasesRef: {
        current: new Map<string, HTMLCanvasElement>([
          [activeLayer.id, bottomCanvas],
          [topLayer.id, topCanvas]
        ])
      },
      onAutoPickLayer
    });

    expect(tool.onDown(ctx, makePointerEvent({ point: { x: 16, y: 16 } }))).toBe(true);
    expect(onAutoPickLayer).not.toHaveBeenCalled();
    expect(doc.activeLayerId).toBe(activeLayer.id);
  });
});

describe("TransformTool", () => {
  it("stores original transform on activation", () => {
    const tool = new TransformTool(testSketch.editor);
    const doc = createDefaultDocument(64, 64);
    const layer = doc.layers[0];
    layer.transform = makeAffineTransform({ x: 5, y: 10, scaleX: 2, scaleY: 1.5, rotation: 0.5 });
    const ctx = makeToolContext({ doc });
    tool.onActivate!(ctx);
    const orig = aff(tool.getOriginalTransform());
    expect(orig.x).toBe(5);
    expect(orig.y).toBe(10);
    expect(orig.scaleX).toBe(2);
    expect(orig.scaleY).toBe(1.5);
    expect(orig.rotation).toBe(0.5);
  });

  it("returns false when the active layer is locked", () => {
    const tool = new TransformTool(testSketch.editor);
    const doc = createDefaultDocument(64, 64);
    const layer = doc.layers[0];
    layer.locked = true;
    const ctx = makeToolContext({ doc });
    expect(tool.onDown(ctx, makePointerEvent({ point: { x: 32, y: 32 } }))).toBe(false);
  });

  it("starts a move gesture when clicking inside the layer bounds", () => {
    const tool = new TransformTool(testSketch.editor);
    const doc = createDefaultDocument(64, 64);
    const ctx = makeToolContext({ doc });
    tool.onActivate!(ctx);
    // Click inside 64x64 layer, away from center to avoid pivot crosshair
    const result = tool.onDown(ctx, makePointerEvent({ point: { x: 15, y: 15 } }));
    expect(result).toBe(true);
    expect(ctx.onStrokeStart).toHaveBeenCalled();
  });

  it("translates the layer when dragging with move handle", () => {
    const tool = new TransformTool(testSketch.editor);
    const doc = createDefaultDocument(64, 64);
    const ctx = makeToolContext({ doc });
    tool.onActivate!(ctx);
    // Start drag inside box, away from center to avoid pivot crosshair
    tool.onDown(ctx, makePointerEvent({ point: { x: 15, y: 15 } }));
    tool.onMove!(ctx, makePointerEvent({ point: { x: 25, y: 20 } }));
    // During drag, the transform is applied via the preview-only path
    // (setLayerTransformPreview) for performance — not via onLayerTransformChange.
    expect(ctx.setLayerTransformPreview).toHaveBeenCalledWith(
      doc.activeLayerId,
      expect.objectContaining({ x: 10, y: 5 })
    );
    // The document commit happens on pointer-up.
    expect(ctx.onLayerTransformChange).not.toHaveBeenCalled();
    tool.onUp!(ctx);
    expect(ctx.onLayerTransformChange).toHaveBeenCalledWith(
      doc.activeLayerId,
      expect.objectContaining({ x: 10, y: 5 })
    );
  });

  it("translates the custom pivot with the layer during a move drag", () => {
    const tool = new TransformTool(testSketch.editor);
    const doc = createDefaultDocument(64, 64);
    const ctx = makeToolContext({ doc });
    tool.onActivate!(ctx);

    expect(tool.onDown(ctx, makePointerEvent({ point: { x: 32, y: 32 } }))).toBe(true);
    tool.onMove!(ctx, makePointerEvent({ point: { x: 84, y: 32 } }));
    tool.onUp!(ctx);
    expect(tool.getPivotPoint()).toEqual({ x: 84, y: 32 });

    expect(tool.onDown(ctx, makePointerEvent({ point: { x: 15, y: 15 } }))).toBe(true);
    tool.onMove!(ctx, makePointerEvent({ point: { x: 25, y: 20 } }));
    expect(tool.getPivotPoint()).toEqual({ x: 94, y: 37 });
    tool.onUp!(ctx);
    expect(tool.getPivotPoint()).toEqual({ x: 94, y: 37 });
  });

  it("clears gestureActive on pointer up so syncActiveLayer follows a new active layer", () => {
    const tool = new TransformTool(testSketch.editor);
    const doc = createDefaultDocument(64, 64);
    const layer2 = {
      ...doc.layers[0],
      id: "layer-2",
      name: "Layer 2",
      transform: makeAffineTransform({ x: 100, y: 50 })
    };
    doc.layers = [doc.layers[0], layer2];

    const ctx = makeToolContext({ doc });
    tool.onActivate!(ctx);
    tool.onDown(ctx, makePointerEvent({ point: { x: 15, y: 15 } }));
    tool.onUp!(ctx);

    tool.syncActiveLayer({
      ...ctx,
      doc: { ...doc, activeLayerId: layer2.id }
    });
    expect(aff(tool.getOriginalTransform()).x).toBe(100);
    expect(aff(tool.getOriginalTransform()).y).toBe(50);
  });

  it("calls onStrokeEnd on pointer up", () => {
    const tool = new TransformTool(testSketch.editor);
    const doc = createDefaultDocument(64, 64);
    const ctx = makeToolContext({ doc });
    tool.onActivate!(ctx);
    // Click inside box, away from center to avoid pivot crosshair
    tool.onDown(ctx, makePointerEvent({ point: { x: 15, y: 15 } }));
    tool.onUp!(ctx);
    expect(ctx.onStrokeEnd).toHaveBeenCalledWith(
      doc.activeLayerId,
      null,
      undefined,
      { syncDocumentFromCanvas: false }
    );
  });

  it("clears overlay on deactivation", () => {
    const tool = new TransformTool(testSketch.editor);
    const ctx = makeToolContext();
    tool.onActivate!(ctx);
    tool.onDeactivate!(ctx);
    expect(ctx.clearOverlay).toHaveBeenCalled();
    expect(ctx.drawSelectionOverlay).toHaveBeenCalled();
  });

  it("publishes a non-null gizmo snapshot on activation", () => {
    const tool = new TransformTool(testSketch.editor);
    const doc = createDefaultDocument(64, 64);
    const ctx = makeToolContext({ doc });
    tool.onActivate!(ctx);
    // Transform gizmo is React/SVG — assert on the snapshot the
    // <TransformGizmo /> component subscribes to.
    expect(tool.getGizmoSnapshot()).not.toBeNull();
  });

  it("notifies gizmo subscribers and clears canvas on deactivation", () => {
    const tool = new TransformTool(testSketch.editor);
    const doc = createDefaultDocument(64, 64);
    const ctx = makeToolContext({ doc });
    tool.onActivate!(ctx);
    const listener = vi.fn();
    const unsubscribe = tool.subscribeGizmo(listener);
    tool.onDeactivate!(ctx);
    expect(listener).toHaveBeenCalled();
    // Defensive sweep: MoveTool / CropTool share the gizmo canvas, so
    // deactivation still calls ctx.clearGizmo.
    expect(ctx.clearGizmo).toHaveBeenCalled();
    expect(tool.getGizmoSnapshot()).toBeNull();
    unsubscribe();
  });

  it("re-grabs a custom pivot after moving it outside the box", () => {
    const tool = new TransformTool(testSketch.editor);
    const doc = createDefaultDocument(64, 64);
    const ctx = makeToolContext({ doc });
    tool.onActivate!(ctx);

    expect(tool.onDown(ctx, makePointerEvent({ point: { x: 32, y: 32 } }))).toBe(true);
    tool.onMove!(ctx, makePointerEvent({ point: { x: 84, y: 32 } }));
    tool.onUp!(ctx);
    expect(tool.getPivotPoint()).toEqual({ x: 84, y: 32 });

    expect(tool.getHoverCursor(ctx, { x: 84, y: 32 })).toBe("crosshair");
    expect(tool.onDown(ctx, makePointerEvent({ point: { x: 84, y: 32 } }))).toBe(true);

    tool.onMove!(ctx, makePointerEvent({ point: { x: 90, y: 32 } }));
    expect(tool.getPivotPoint()).toEqual({ x: 90, y: 32 });
  });

  it("clears a custom pivot when auto-pick switches to a different layer", () => {
    useSketchStore.setState((state) => ({
      ...state,
      toolSettings: {
        ...state.toolSettings,
        transform: {
          ...state.toolSettings.transform,
          autoSelect: true
        }
      }
    }));

    const tool = new TransformTool(testSketch.editor);
    const doc = createDefaultDocument(256, 256);
    const activeLayer = doc.layers[0];
    activeLayer.contentBounds = { x: 0, y: 0, width: 32, height: 32 };

    const pickedLayer = createDefaultLayer("Picked", "raster", 32, 32);
    pickedLayer.transform = makeAffineTransform({ x: 150, y: 0 });
    pickedLayer.contentBounds = { x: 0, y: 0, width: 32, height: 32 };
    doc.layers = [activeLayer, pickedLayer];
    doc.activeLayerId = activeLayer.id;

    const activeCanvas = document.createElement("canvas");
    activeCanvas.width = 32;
    activeCanvas.height = 32;
    const activeCtx = activeCanvas.getContext("2d")!;
    activeCtx.fillStyle = "#000";
    activeCtx.fillRect(0, 0, 32, 32);

    const pickedCanvas = document.createElement("canvas");
    pickedCanvas.width = 32;
    pickedCanvas.height = 32;
    const pickedCtx = pickedCanvas.getContext("2d")!;
    pickedCtx.fillStyle = "#000";
    pickedCtx.fillRect(0, 0, 32, 32);

    const layerCanvases = new Map<string, HTMLCanvasElement>([
      [activeLayer.id, activeCanvas],
      [pickedLayer.id, pickedCanvas]
    ]);
    const onAutoPickLayer = vi.fn((layerId: string) => {
      doc.activeLayerId = layerId;
    });
    const ctx = makeToolContext({ doc, layerCanvasesRef: { current: layerCanvases }, onAutoPickLayer });

    tool.onActivate!(ctx);

    expect(tool.onDown(ctx, makePointerEvent({ point: { x: 16, y: 16 } }))).toBe(true);
    tool.onMove!(ctx, makePointerEvent({ point: { x: 52, y: 16 } }));
    tool.onUp!(ctx);
    expect(tool.getPivotPoint()).toEqual({ x: 52, y: 16 });

    expect(tool.onDown(ctx, makePointerEvent({ point: { x: 160, y: 16 } }))).toBe(false);
    expect(onAutoPickLayer).toHaveBeenCalledWith(pickedLayer.id);
    expect(tool.getPivotPoint()).toBeNull();
  });

  it("collapses layers-panel multi-select transform when only one target paints at the pointer", () => {
    useSketchStore.setState((state) => ({
      ...state,
      toolSettings: {
        ...state.toolSettings,
        transform: {
          ...state.toolSettings.transform,
          autoSelect: true
        }
      }
    }));

    const tool = new TransformTool(testSketch.editor);
    const doc = createDefaultDocument(256, 256);
    const bottom = doc.layers[0];
    bottom.contentBounds = { x: 0, y: 0, width: 32, height: 32 };

    const top = createDefaultLayer("Top", "raster", 32, 32);
    top.transform = makeAffineTransform({ x: 140, y: 0 });
    top.contentBounds = { x: 0, y: 0, width: 32, height: 32 };
    doc.layers = [bottom, top];
    doc.activeLayerId = top.id;

    const bottomCanvas = document.createElement("canvas");
    bottomCanvas.width = 32;
    bottomCanvas.height = 32;
    bottomCanvas.getContext("2d")!.fillRect(0, 0, 32, 32);

    const topCanvas = document.createElement("canvas");
    topCanvas.width = 32;
    topCanvas.height = 32;
    topCanvas.getContext("2d")!.fillRect(0, 0, 32, 32);

    const onAutoPickLayer = vi.fn((layerId: string) => {
      doc.activeLayerId = layerId;
      useSketchStore.setState((s) => ({
        selectedLayerIds: [],
        document: { ...s.document, activeLayerId: layerId }
      }));
    });

    useSketchStore.setState((s) => ({
      ...s,
      selectedLayerIds: [bottom.id, top.id]
    }));

    const ctx = makeToolContext({
      doc,
      layerCanvasesRef: {
        current: new Map([
          [bottom.id, bottomCanvas],
          [top.id, topCanvas]
        ])
      },
      onAutoPickLayer
    });

    tool.onActivate!(ctx);
    expect(tool.getMultiTargetLayerIds().length).toBe(2);

    expect(tool.onDown(ctx, makePointerEvent({ point: { x: 10, y: 10 } }))).toBe(false);
    expect(onAutoPickLayer).toHaveBeenCalledWith(bottom.id);
    expect(tool.getMultiTargetLayerIds()).toEqual([bottom.id]);

    useSketchStore.setState((s) => ({
      ...s,
      selectedLayerIds: []
    }));
  });

  it("auto-retargets on interior move clicks when a different layer's content is on top", () => {
    useSketchStore.setState((state) => ({
      ...state,
      toolSettings: {
        ...state.toolSettings,
        transform: {
          ...state.toolSettings.transform,
          autoSelect: true
        }
      }
    }));

    const tool = new TransformTool(testSketch.editor);
    const doc = createDefaultDocument(128, 128);
    const activeLayer = doc.layers[0];
    activeLayer.contentBounds = { x: 0, y: 0, width: 64, height: 64 };

    const topLayer = createDefaultLayer("Top", "raster", 64, 64);
    topLayer.contentBounds = { x: 0, y: 0, width: 64, height: 64 };
    doc.layers = [activeLayer, topLayer];
    doc.activeLayerId = activeLayer.id;

    const bottomCanvas = document.createElement("canvas");
    bottomCanvas.width = 64;
    bottomCanvas.height = 64;
    bottomCanvas.getContext("2d")!.fillRect(0, 0, 64, 64);

    const topCanvas = document.createElement("canvas");
    topCanvas.width = 64;
    topCanvas.height = 64;
    topCanvas.getContext("2d")!.fillRect(0, 0, 64, 64);

    const onAutoPickLayer = vi.fn((layerId: string) => {
      doc.activeLayerId = layerId;
    });
    const ctx = makeToolContext({
      doc,
      layerCanvasesRef: {
        current: new Map<string, HTMLCanvasElement>([
          [activeLayer.id, bottomCanvas],
          [topLayer.id, topCanvas]
        ])
      },
      onAutoPickLayer
    });

    tool.onActivate!(ctx);

    // Click lands in both layers' bboxes and topLayer paints opaque pixel
    // on top — Affinity-style retarget kicks in (returns false to release the
    // pointer; user clicks again to start the actual transform on the new
    // target).
    expect(tool.onDown(ctx, makePointerEvent({ point: { x: 16, y: 16 } }))).toBe(false);
    expect(onAutoPickLayer).toHaveBeenCalledWith(topLayer.id);
    expect(doc.activeLayerId).toBe(topLayer.id);
  });

  it("keeps handle hits on the current target ahead of auto-retargeting", () => {
    useSketchStore.setState((state) => ({
      ...state,
      toolSettings: {
        ...state.toolSettings,
        transform: {
          ...state.toolSettings.transform,
          autoSelect: true
        }
      }
    }));

    const tool = new TransformTool(testSketch.editor);
    const doc = createDefaultDocument(128, 128);
    const activeLayer = doc.layers[0];
    activeLayer.contentBounds = { x: 0, y: 0, width: 32, height: 32 };

    const topLayer = createDefaultLayer("Top", "raster", 32, 32);
    topLayer.contentBounds = { x: 0, y: 0, width: 32, height: 32 };
    doc.layers = [activeLayer, topLayer];
    doc.activeLayerId = activeLayer.id;

    const bottomCanvas = document.createElement("canvas");
    bottomCanvas.width = 32;
    bottomCanvas.height = 32;
    bottomCanvas.getContext("2d")!.fillRect(0, 0, 32, 32);

    const topCanvas = document.createElement("canvas");
    topCanvas.width = 32;
    topCanvas.height = 32;
    topCanvas.getContext("2d")!.fillRect(0, 0, 32, 32);

    const onAutoPickLayer = vi.fn((layerId: string) => {
      doc.activeLayerId = layerId;
    });
    const ctx = makeToolContext({
      doc,
      layerCanvasesRef: {
        current: new Map<string, HTMLCanvasElement>([
          [activeLayer.id, bottomCanvas],
          [topLayer.id, topCanvas]
        ])
      },
      onAutoPickLayer
    });

    tool.onActivate!(ctx);

    expect(tool.onDown(ctx, makePointerEvent({ point: { x: 0, y: 0 } }))).toBe(true);
    expect(onAutoPickLayer).not.toHaveBeenCalled();
    expect(doc.activeLayerId).toBe(activeLayer.id);
  });
});

describe("ColorPickerTool", () => {
  it("returns a sampled color only to the editor that owns the tool", () => {
    const tool = new ColorPickerTool();
    const container = window.document.createElement("div");
    const dispatchSpy = vi.spyOn(container, "dispatchEvent");
    const readback = vi.fn(() => makeImageData(4, 4, [18, 52, 86, 255]));
    const ctx = makeToolContext({
      getFullCompositeImageData: readback,
      containerRef: { current: container }
    });
    tool.onDown(ctx, makePointerEvent({ point: { x: 1, y: 1 } }));
    expect(readback).toHaveBeenCalledTimes(1);
    expect(ctx.onEyedropperPick).toHaveBeenCalledWith("#123456");
    expect(dispatchSpy).not.toHaveBeenCalled();
    dispatchSpy.mockRestore();
  });
});

describe("SelectTool", () => {
  it("starts a new selection on pointer down", () => {
    vi.useFakeTimers();
    const tool = new SelectTool(testSketch.editor);
    const ctx = makeToolContext();
    const result = tool.onDown(ctx, makePointerEvent({ point: { x: 5, y: 5 } }));
    expect(result).toBe(true);
    // Selection clear is deferred to avoid blocking the pointer-down handler
    vi.runAllTimers();
    expect(ctx.onSelectionChange).toHaveBeenCalledWith(null);
    vi.useRealTimers();
  });

  it("starts moving selection when clicking inside existing selection", () => {
    const tool = new SelectTool(testSketch.editor);
    const ctx = makeToolContext({
      selection: rectSelectionMask(64, 64, 0, 0, 20, 20)
    });
    const result = tool.onDown(ctx, makePointerEvent({ point: { x: 10, y: 10 } }));
    expect(result).toBe(true);
    // Selection change should NOT be called for move
    expect(ctx.onSelectionChange).not.toHaveBeenCalled();
  });

  it("starts a new marquee after a selection move is cancelled", () => {
    const tool = new SelectTool(testSketch.editor);
    const setSelectionOriginOverride = vi.fn();
    const ctx = makeToolContext({
      selection: rectSelectionMask(64, 64, 0, 0, 20, 20),
      setSelectionOriginOverride
    });
    tool.onDown(ctx, makePointerEvent({ point: { x: 10, y: 10 } }));
    tool.onMove!(ctx, makePointerEvent({ point: { x: 15, y: 15 } }), []);
    tool.onCancel(ctx);
    expect(setSelectionOriginOverride).toHaveBeenLastCalledWith(null);

    tool.onDown(ctx, makePointerEvent({ point: { x: 40, y: 40 } }));
    tool.onMove!(ctx, makePointerEvent({ point: { x: 50, y: 50 } }), []);
    expect(ctx.drawOverlaySelection).toHaveBeenLastCalledWith(
      { x: 40, y: 40 },
      { x: 50, y: 50 }
    );
  });

  it("calls drawOverlaySelection during drag", () => {
    const tool = new SelectTool(testSketch.editor);
    const ctx = makeToolContext();
    tool.onDown(ctx, makePointerEvent({ point: { x: 5, y: 5 } }));
    tool.onMove!(ctx, makePointerEvent({ point: { x: 20, y: 20 } }), []);
    expect(ctx.drawOverlaySelection).toHaveBeenCalledWith(
      { x: 5, y: 5 },
      { x: 20, y: 20 }
    );
  });

  it("adds to a marquee after subtracting when the Alt keyup is missed", () => {
    vi.useFakeTimers();
    try {
      const tool = new SelectTool(testSketch.editor);
      const ctx = makeToolContext({
        activeTool: "select",
        selection: rectSelectionMask(64, 64, 0, 0, 32, 32),
        onSelectionChange: (selection) => {
          ctx.selection = selection;
        }
      });

      ctx.altHeldRef.current = true;
      tool.onDown(ctx, makePointerEvent({
        point: { x: 20, y: 20 },
        nativeEvent: stub<React.PointerEvent>({
          altKey: true,
          shiftKey: false,
          clientX: 20,
          clientY: 20
        })
      }));
      tool.onMove(ctx, makePointerEvent({ point: { x: 25, y: 25 } }));
      ctx.mousePositionRef.current = { x: 25, y: 25 };
      tool.onUp(ctx);
      vi.runAllTimers();
      expect(selectionHitTest(ctx.selection!, 5, 5)).toBe(true);
      expect(selectionHitTest(ctx.selection!, 20, 20)).toBe(false);

      ctx.shiftHeldRef.current = true;
      tool.onDown(ctx, makePointerEvent({
        point: { x: 40, y: 40 },
        nativeEvent: stub<React.PointerEvent>({
          altKey: false,
          shiftKey: true,
          clientX: 40,
          clientY: 40
        })
      }));
      tool.onMove(ctx, makePointerEvent({ point: { x: 50, y: 50 } }));
      ctx.mousePositionRef.current = { x: 50, y: 50 };
      tool.onUp(ctx);
      vi.runAllTimers();
      expect(ctx.selection).not.toBeNull();
      expect(selectionHitTest(ctx.selection!, 5, 5)).toBe(true);
      expect(selectionHitTest(ctx.selection!, 20, 20)).toBe(false);
      expect(selectionHitTest(ctx.selection!, 45, 45)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("marquee: Shift held from pointer-down for add does not constrain until Shift is released and pressed again", () => {
    const tool = new SelectTool(testSketch.editor);
    const shiftHeldRef = { current: true };
    const ctx = makeToolContext({ shiftHeldRef });

    tool.onDown(ctx, makePointerEvent({
      point: { x: 5, y: 5 },
      nativeEvent: stub<React.PointerEvent>({
        altKey: false,
        shiftKey: true,
        clientX: 5,
        clientY: 5
      })
    }));

    tool.onMove!(ctx, makePointerEvent({ point: { x: 20, y: 25 } }), []);
    expect(ctx.drawOverlaySelection).toHaveBeenLastCalledWith(
      { x: 5, y: 5 },
      { x: 20, y: 25 }
    );

    shiftHeldRef.current = false;
    tool.onMove!(ctx, makePointerEvent({ point: { x: 20, y: 30 } }), []);
    expect(ctx.drawOverlaySelection).toHaveBeenLastCalledWith(
      { x: 5, y: 5 },
      { x: 20, y: 30 }
    );

    shiftHeldRef.current = true;
    tool.onMove!(ctx, makePointerEvent({ point: { x: 20, y: 35 } }), []);
    expect(ctx.drawOverlaySelection).toHaveBeenLastCalledWith(
      { x: 5, y: 5 },
      { x: 35, y: 35 }
    );
  });

  it("marquee: Shift during drag still constrains when Shift was not down at pointer-down (replace)", () => {
    const tool = new SelectTool(testSketch.editor);
    const shiftHeldRef = { current: false };
    const ctx = makeToolContext({ shiftHeldRef });
    tool.onDown(ctx, makePointerEvent({ point: { x: 5, y: 5 } }));
    shiftHeldRef.current = true;
    tool.onMove!(ctx, makePointerEvent({ point: { x: 20, y: 35 } }), []);
    expect(ctx.drawOverlaySelection).toHaveBeenLastCalledWith(
      { x: 5, y: 5 },
      { x: 35, y: 35 }
    );
  });

  it("runs magic-wand selection through the async worker path", async () => {
    const tool = new SelectTool(testSketch.editor);
    const doc = createDefaultDocument(32, 32);
    doc.toolSettings.select.mode = "magic_wand";
    doc.toolSettings.select.sampleAllLayers = true;
    const imageData = makeImageData(32, 32, [255, 0, 0, 255]);
    const runMagicWandSelectionAsync = vi
      .spyOn(magicWandAsync, "runMagicWandSelectionAsync")
      .mockResolvedValue(new Uint8ClampedArray(32 * 32).fill(255));
    const requestAnimationFrameSpy = vi
      .spyOn(globalThis, "requestAnimationFrame")
      .mockImplementation((cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      });
    const ctx = makeToolContext({
      doc,
      getFullCompositeImageData: vi.fn(() => imageData)
    });

    const result = tool.onDown(ctx, makePointerEvent({ point: { x: 12, y: 14 } }));
    await Promise.resolve();

    expect(result).toBe(false);
    expect(runMagicWandSelectionAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        width: 32,
        height: 32,
        seedX: 12,
        seedY: 14,
        contiguous: true
      }),
      expect.any(AbortSignal)
    );
    expect(ctx.onSelectionChange).toHaveBeenCalledWith(
      expect.objectContaining({
        width: 32,
        height: 32
      })
    );

    requestAnimationFrameSpy.mockRestore();
    runMagicWandSelectionAsync.mockRestore();
  });

  it("ignores stale magic-wand results after cancel", async () => {
    const tool = new SelectTool(testSketch.editor);
    const doc = createDefaultDocument(16, 16);
    doc.toolSettings.select.mode = "magic_wand";
    let resolveMask: ((mask: Uint8ClampedArray) => void) | null = null;
    const runMagicWandSelectionAsync = vi
      .spyOn(magicWandAsync, "runMagicWandSelectionAsync")
      .mockImplementation(
        () =>
          new Promise<Uint8ClampedArray>((resolve) => {
            resolveMask = (mask: Uint8ClampedArray) => resolve(mask);
          })
      );
    const requestAnimationFrameSpy = vi
      .spyOn(globalThis, "requestAnimationFrame")
      .mockImplementation((cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      });
    const ctx = makeToolContext({
      doc,
      getFullCompositeImageData: vi.fn(() => makeImageData(16, 16, [0, 0, 0, 255]))
    });

    tool.onDown(ctx, makePointerEvent({ point: { x: 4, y: 4 } }));
    tool.onCancel?.(ctx);
    const rm = resolveMask as ((mask: Uint8ClampedArray) => void) | null;
    if (rm) rm(new Uint8ClampedArray(16 * 16).fill(255));
    await Promise.resolve();

    expect(ctx.onSelectionChange).not.toHaveBeenCalled();

    requestAnimationFrameSpy.mockRestore();
    runMagicWandSelectionAsync.mockRestore();
  });
});

describe("CropTool", () => {
  it("starts a crop gesture on pointer down", () => {
    const tool = new CropTool(testSketch.editor);
    const ctx = makeToolContext();
    const result = tool.onDown(ctx, makePointerEvent());
    expect(result).toBe(true);
  });

  it("calls drawGizmo during drag", () => {
    const tool = new CropTool(testSketch.editor);
    const ctx = makeToolContext();
    tool.onDown(ctx, makePointerEvent({ point: { x: 5, y: 5 } }));
    tool.onMove!(ctx, makePointerEvent({ point: { x: 30, y: 30 } }), []);
    expect(ctx.drawGizmo).toHaveBeenCalled();
  });

  it("defers onCropComplete until commitPending after pointer up", () => {
    const tool = new CropTool(testSketch.editor);
    const onCropComplete = vi.fn();
    const ctx = makeToolContext({ onCropComplete });
    tool.onDown(ctx, makePointerEvent({ point: { x: 5, y: 5 } }));
    tool.onMove!(ctx, makePointerEvent({ point: { x: 40, y: 40 } }), []);
    tool.onUp(ctx, makePointerEvent({ point: { x: 40, y: 40 } }));
    expect(onCropComplete).not.toHaveBeenCalled();
    tool.commitPending(ctx);
    expect(onCropComplete).toHaveBeenCalledTimes(1);
    expect(onCropComplete).toHaveBeenCalledWith(
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
      expect.any(Number)
    );
  });

  it("commitPending finalizes marquee and crops when Enter runs before pointer up", () => {
    const tool = new CropTool(testSketch.editor);
    const onCropComplete = vi.fn();
    const ctx = makeToolContext({ onCropComplete });
    tool.onDown(ctx, makePointerEvent({ point: { x: 5, y: 5 } }));
    tool.onMove!(ctx, makePointerEvent({ point: { x: 40, y: 40 } }), []);
    expect(onCropComplete).not.toHaveBeenCalled();
    tool.commitPending(ctx);
    expect(onCropComplete).toHaveBeenCalledTimes(1);
  });

  it("commitPending commits during edge resize without pointer up", () => {
    const tool = new CropTool(testSketch.editor);
    const onCropComplete = vi.fn();
    const ctx = makeToolContext({ onCropComplete });
    tool.onDown(ctx, makePointerEvent({ point: { x: 8, y: 8 } }));
    tool.onMove!(ctx, makePointerEvent({ point: { x: 48, y: 48 } }), []);
    tool.onUp(ctx, makePointerEvent({ point: { x: 48, y: 48 } }));
    expect(onCropComplete).not.toHaveBeenCalled();

    tool.onDown(ctx, makePointerEvent({ point: { x: 8, y: 8 } }));
    tool.onMove!(ctx, makePointerEvent({ point: { x: 12, y: 12 } }), []);
    tool.commitPending(ctx);
    expect(onCropComplete).toHaveBeenCalledTimes(1);
  });
});

describe("ShapeTool", () => {
  it("starts a shape gesture on pointer down", () => {
    const tool = new ShapeTool(testSketch.editor);
    const ctx = makeToolContext({ activeTool: "shape" });
    const result = tool.onDown(ctx, makePointerEvent());
    expect(result).toBe(true);
    expect(ctx.onStrokeStart).toHaveBeenCalled();
  });

  it("calls drawOverlayShape during drag", () => {
    const tool = new ShapeTool(testSketch.editor);
    const ctx = makeToolContext({ activeTool: "shape" });
    tool.onDown(ctx, makePointerEvent({ point: { x: 5, y: 5 } }));
    tool.onMove!(ctx, makePointerEvent({ point: { x: 25, y: 25 } }), []);
    expect(ctx.drawOverlayShape).toHaveBeenCalledWith(
      { x: 5, y: 5 },
      { x: 25, y: 25 }
    );
  });

  it("expands raster bounds instead of reconciling transformed layers", () => {
    const tool = new ShapeTool(testSketch.editor);
    const layerId = "shape_layer";
    const canvasMap = new Map<string, HTMLCanvasElement>();
    const canvas = window.document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    canvasMap.set(layerId, canvas);
    const overlayCanvas = window.document.createElement("canvas");
    overlayCanvas.width = 64;
    overlayCanvas.height = 64;
    const baseDoc = createDefaultDocument(64, 64);
    const ctx = makeToolContext({
      activeTool: "shape",
      doc: {
        ...baseDoc,
        activeLayerId: layerId,
        layers: [
          {
            ...baseDoc.layers[0],
            id: layerId,
            transform: makeAffineTransform({ x: 16, y: 8 }),
            contentBounds: { x: 0, y: 0, width: 64, height: 64 }
          }
        ]
      },
      overlayCanvasRef: { current: overlayCanvas },
      gizmoCanvasRef: { current: null },
      layerCanvasesRef: { current: canvasMap },
      getOrCreateLayerCanvas: vi.fn((requestedLayerId: string) => {
        const found = canvasMap.get(requestedLayerId);
        if (!found) {
          throw new Error(`missing canvas for ${requestedLayerId}`);
        }
        return found;
      })
    });

    const fakeCtx = stub<CanvasRenderingContext2D>({
      drawImage: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      strokeRect: vi.fn(),
      fillRect: vi.fn(),
      fill: vi.fn(),
      ellipse: vi.fn()
    });
    // SAFETY: `getContext` is overloaded over every context id; this double
    // answers the "2d" id, the only one the code under test asks for.
    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockImplementation((((contextId: string) =>
        contextId === "2d" ? fakeCtx : null)) as typeof HTMLCanvasElement.prototype.getContext);

    try {
      tool.onDown(ctx, makePointerEvent());
      tool.onUp(ctx, makePointerEvent());

      expect(ctx.onStrokeEnd).toHaveBeenCalledWith(layerId, null, {
        x: -16,
        y: -8,
        width: 80,
        height: 72
      });
    } finally {
      getContextSpy.mockRestore();
    }
  });
});

describe("GradientTool", () => {
  it("starts a gradient gesture on pointer down", () => {
    const tool = new GradientTool();
    const ctx = makeToolContext({ activeTool: "gradient" });
    const result = tool.onDown(ctx, makePointerEvent());
    expect(result).toBe(true);
    expect(ctx.onStrokeStart).toHaveBeenCalled();
  });

  it("calls drawOverlayGradient during drag", () => {
    const tool = new GradientTool();
    const ctx = makeToolContext({ activeTool: "gradient" });
    tool.onDown(ctx, makePointerEvent({ point: { x: 5, y: 5 } }));
    tool.onMove!(ctx, makePointerEvent({ point: { x: 50, y: 50 } }), []);
    expect(ctx.drawOverlayGradient).toHaveBeenCalledWith(
      { x: 5, y: 5 },
      { x: 50, y: 50 }
    );
  });

  it("rejects starting a gradient outside the active selection", () => {
    const tool = new GradientTool();
    const ctx = makeToolContext({
      activeTool: "gradient",
      selection: rectSelectionMask(64, 64, 30, 30, 10, 10)
    });
    const result = tool.onDown(ctx, makePointerEvent({ point: { x: 5, y: 5 } }));
    expect(result).toBe(false);
    expect(ctx.onStrokeStart).not.toHaveBeenCalled();
  });

  it("routes selection-constrained gradients through the runtime mask helper", () => {
    const tool = new GradientTool();
    const runtime = stub<ToolRuntime>({
      applyLayerSourceBySelectionMask: vi.fn()
    });
    const ctx = makeToolContext({
      activeTool: "gradient",
      selection: rectSelectionMask(64, 64, 0, 0, 64, 64),
      runtime,
      getOrCreateLayerCanvas: vi.fn(() => {
        const canvas = window.document.createElement("canvas");
        canvas.width = 64;
        canvas.height = 64;
        return canvas;
      })
    });
    // SAFETY: `getContext` is overloaded over every context id; this double
    // answers the "2d" id, the only one the code under test asks for.
    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockImplementation((function (
        this: HTMLCanvasElement,
        contextId: string
      ) {
        return contextId === "2d" ? makeMock2dContext(this) : null;
      }) as HTMLCanvasElement["getContext"]);

    try {
      expect(tool.onDown(ctx, makePointerEvent({ point: { x: 10, y: 10 } }))).toBe(true);
      tool.onMove!(ctx, makePointerEvent({ point: { x: 20, y: 20 } }), []);
      tool.onUp!(ctx, makePointerEvent({ point: { x: 20, y: 20 } }));

      expect(runtime.applyLayerSourceBySelectionMask).toHaveBeenCalledWith(
        ctx.doc.activeLayerId,
        0,
        0,
        ctx.selection,
        expect.any(HTMLCanvasElement)
      );
    } finally {
      getContextSpy.mockRestore();
    }
  });
});

describe("FillTool", () => {
  it("calls getOrCreateLayerCanvas on pointer down", () => {
    const tool = new FillTool();
    const ctx = makeToolContext({ activeTool: "fill" });
    tool.onDown(ctx, makePointerEvent());
    // Fill needs a real canvas context; in JSDOM getContext returns null
    // so it returns false before calling onStrokeStart.
    // We just verify no crash and getOrCreateLayerCanvas was called.
    expect(ctx.getOrCreateLayerCanvas).toHaveBeenCalledWith(ctx.doc.activeLayerId);
  });

  it("returns false when click is outside selection", () => {
    const tool = new FillTool();
    const ctx = makeToolContext({
      activeTool: "fill",
      selection: rectSelectionMask(64, 64, 50, 50, 10, 10)
    });
    const result = tool.onDown(ctx, makePointerEvent({ point: { x: 5, y: 5 } }));
    expect(result).toBe(false);
    expect(ctx.getOrCreateLayerCanvas).not.toHaveBeenCalled();
  });

  it("routes selection-constrained fills through the runtime mask helper", () => {
    const tool = new FillTool();
    const runtime = stub<ToolRuntime>({
      applyLayerSourceBySelectionMask: vi.fn()
    });
    const ctx = makeToolContext({
      activeTool: "fill",
      foregroundColor: "#ff0000",
      selection: rectSelectionMask(64, 64, 0, 0, 64, 64),
      runtime,
      getOrCreateLayerCanvas: vi.fn(() => {
        const canvas = window.document.createElement("canvas");
        canvas.width = 64;
        canvas.height = 64;
        return canvas;
      })
    });
    // SAFETY: `getContext` is overloaded over every context id; this double
    // answers the "2d" id, the only one the code under test asks for.
    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockImplementation((function (
        this: HTMLCanvasElement,
        contextId: string
      ) {
        return contextId === "2d" ? makeMock2dContext(this) : null;
      }) as HTMLCanvasElement["getContext"]);

    try {
      tool.onDown(ctx, makePointerEvent({ point: { x: 10, y: 10 } }));

      expect(runtime.applyLayerSourceBySelectionMask).toHaveBeenCalledWith(
        ctx.doc.activeLayerId,
        0,
        0,
        ctx.selection,
        expect.any(HTMLCanvasElement)
      );
    } finally {
      getContextSpy.mockRestore();
    }
  });
});

describe("BrushTool", () => {
  it("starts a brush stroke on pointer down", () => {
    const tool = new BrushTool();
    const ctx = makeToolContext({ activeTool: "brush" });
    const result = tool.onDown(ctx, makePointerEvent());
    expect(result).toBe(true);
    expect(ctx.onStrokeStart).toHaveBeenCalled();
    // Should have created an active stroke buffer
    expect(ctx.activeStrokeRef.current).not.toBeNull();
    expect(ctx.activeStrokeRef.current?.compositeOp).toBe("source-over");
  });

  it("calls onStrokeEnd on pointer up", () => {
    const tool = new BrushTool();
    const ctx = makeToolContext({ activeTool: "brush" });
    tool.onDown(ctx, makePointerEvent());
    tool.onUp!(ctx, makePointerEvent());
    // BrushEngine uses "buffered" mode, so end() defers the merge via pendingCommit.
    // Drain the pending commit to trigger onStrokeEnd (mirrors rAF in production).
    const stroke = ctx.activeStrokeRef.current;
    if (stroke?.pendingCommit) {
      stroke.pendingCommit();
      stroke.pendingCommit = null;
    }
    expect(ctx.onStrokeEnd).toHaveBeenCalledWith(
      ctx.doc.activeLayerId, null, { x: 0, y: 0, width: 64, height: 64 }
    );
    expect(ctx.activeStrokeRef.current).toBeNull();
  });
});

describe("EraserTool", () => {
  it("creates destination-out stroke buffer on pointer down", () => {
    const tool = new EraserTool();
    const ctx = makeToolContext({ activeTool: "eraser" });
    const fakeCtx = stub<CanvasRenderingContext2D>({
      clearRect: vi.fn(),
      drawImage: vi.fn(),
      restore: vi.fn()
    });
    // SAFETY: `getContext` is overloaded over every context id; this double
    // answers the "2d" id, the only one the code under test asks for.
    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockImplementation((((contextId: string) =>
        contextId === "2d" ? fakeCtx : null)) as typeof HTMLCanvasElement.prototype.getContext);

    try {
      const result = tool.onDown(ctx, makePointerEvent());
      expect(result).toBe(true);
      expect(ctx.activeStrokeRef.current).not.toBeNull();
      expect(ctx.activeStrokeRef.current?.compositeOp).toBe("destination-out");
    } finally {
      getContextSpy.mockRestore();
    }
  });
});

describe("BlurTool", () => {
  it("returns true on pointer down for active layer", () => {
    const tool = new BlurTool();
    const ctx = makeToolContext({ activeTool: "blur" });
    class MockImageData implements ImageData {
      data: Uint8ClampedArray<ArrayBuffer>;
      width: number;
      height: number;
      readonly colorSpace = "srgb";

      constructor(
        dataOrWidth: Uint8ClampedArray<ArrayBuffer> | number,
        width?: number,
        height?: number
      ) {
        if (isNumber(dataOrWidth)) {
          this.width = dataOrWidth;
          this.height = width ?? 0;
          this.data = new Uint8ClampedArray(this.width * this.height * 4);
          return;
        }
        this.data = dataOrWidth;
        this.width = width ?? 0;
        this.height = height ?? 0;
      }
    }
    const originalImageData = globalThis.ImageData;
    const fakeCtx = stub<CanvasRenderingContext2D>({
      getImageData: vi.fn((_x: number, _y: number, width: number, height: number) =>
        new MockImageData(Math.max(1, width), Math.max(1, height))
      ),
      putImageData: vi.fn(),
      drawImage: vi.fn(),
      restore: vi.fn()
    });
    installGlobal("ImageData", MockImageData);
    // SAFETY: `getContext` is overloaded over every context id; this double
    // answers the "2d" id, the only one the code under test asks for.
    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockImplementation((((contextId: string) =>
        contextId === "2d" ? fakeCtx : null)) as typeof HTMLCanvasElement.prototype.getContext);

    try {
      const result = tool.onDown(ctx, makePointerEvent());
      expect(result).toBe(true);
      expect(ctx.onStrokeStart).toHaveBeenCalled();
    } finally {
      getContextSpy.mockRestore();
      globalThis.ImageData = originalImageData;
    }
  });
});

describe("CloneStampTool", () => {
  it("returns false when no clone source is set", () => {
    const tool = new CloneStampTool();
    const ctx = makeToolContext({ activeTool: "clone_stamp" });
    const result = tool.onDown(ctx, makePointerEvent());
    // Clone stamp requires Alt+click to set source first
    expect(result).toBeFalsy();
  });
});

// ─── sampleColorHex ──────────────────────────────────────────────────────────

describe("sampleColorHex", () => {
  // sampleColorHex imported at module level

  it("returns hex color from composite readback (not display canvas)", () => {
    // sampleColorHex now always uses readbackComposite via
    // getFullCompositeImageData — display chrome (checkerboard) never leaks.
    const width = 4;
    const height = 4;
    const data = new Uint8ClampedArray(width * height * 4);
    // Set pixel at (1,1) to red
    const idx = (1 * width + 1) * 4;
    data[idx] = 255;
    data[idx + 1] = 0;
    data[idx + 2] = 0;
    data[idx + 3] = 255;
    const imageData = { data, width, height } as ImageData;

    const toolCtx = makeToolContext({
      getFullCompositeImageData: vi.fn(() => imageData)
    });
    const hex = sampleColorHex(toolCtx, { x: 1, y: 1 });
    expect(hex).toBe("#ff0000");
  });

  it("returns hex from getFullCompositeImageData when display canvas unavailable", () => {
    // Create a mock ImageData-like object (JSDOM doesn't have ImageData constructor)
    const width = 4;
    const height = 4;
    const data = new Uint8ClampedArray(width * height * 4);
    // Set pixel at (2,2) to green
    const idx = (2 * width + 2) * 4;
    data[idx] = 0;
    data[idx + 1] = 255;
    data[idx + 2] = 0;
    data[idx + 3] = 255;

    const imageData = { data, width, height } as ImageData;

    const toolCtx = makeToolContext({
      displayCanvasRef: { current: null },
      getFullCompositeImageData: vi.fn(() => imageData)
    });
    const hex = sampleColorHex(toolCtx, { x: 2, y: 2 });
    expect(hex).toBe("#00ff00");
  });

  it("returns null when point is out of bounds", () => {
    const width = 4;
    const height = 4;
    const data = new Uint8ClampedArray(width * height * 4);
    const imageData = { data, width, height } as ImageData;

    const toolCtx = makeToolContext({
      displayCanvasRef: { current: null },
      getFullCompositeImageData: vi.fn(() => imageData)
    });
    expect(sampleColorHex(toolCtx, { x: -1, y: 0 })).toBeNull();
    expect(sampleColorHex(toolCtx, { x: 10, y: 0 })).toBeNull();
  });

  it("returns null when no display canvas and no readback", () => {
    const toolCtx = makeToolContext({
      displayCanvasRef: { current: null },
      getFullCompositeImageData: undefined
    });
    expect(sampleColorHex(toolCtx, { x: 0, y: 0 })).toBeNull();
  });
});

// ─── Async tool lifecycle (onCommit / onCancel / getProgress) ────────────────

describe("ToolHandler async lifecycle", () => {
  it("onCommit, onCancel, getProgress are optional on ToolHandler interface", () => {
    // A minimal handler with no async methods should work fine
    const handler = getToolHandler("brush");
    expect(handler.onCommit).toBeUndefined();
    expect(handler.onCancel).toBeUndefined();
    expect(handler.getProgress).toBeUndefined();
  });

  it("SegmentTool deactivation clears collected prompts", () => {
    // SegmentTool has onDeactivate which clears prompts —
    // verify the lifecycle pattern works
    const tool = new SegmentTool();
    const ctx = makeToolContext();

    tool.onActivate!(ctx);
    // Simulate collecting some prompts
    tool.onDown(ctx, makePointerEvent({ point: { x: 10, y: 10 } }));

    // Deactivate should clear state
    tool.onDeactivate!(ctx);
    expect(tool.getPointPrompts()).toHaveLength(0);
  });
});
