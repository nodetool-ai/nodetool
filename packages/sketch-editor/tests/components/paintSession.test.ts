// @vitest-environment jsdom
import { testSketch } from "../instance.js";
/**
 * Tests for Phase 4: Shared Paint Architecture.
 *
 * Tests verify:
 * - CoordinateMapper document↔layer coordinate mapping
 * - PaintEngine interface compliance for BrushEngine/PencilEngine/EraserEngine
 * - PaintSession lifecycle (begin → move → end)
 * - Stroke buffer creation for buffered engines
 * - Stroke buffer pool (acquire/release) for reduced allocation cost
 * - Direct painting for non-buffered engines (pencil)
 * - Alpha-lock snapshot and restore
 * - Shift+click straight line through PaintSession
 * - Dirty-rect tracking through PaintSession
 * - BrushTool/PencilTool/EraserTool integration with PaintSession
 * - ShapeTool transform-aware commit
 * - Stroke start uses deferred redraw (requestRedraw) not synchronous redraw
 */

import { CoordinateMapper } from "../../src/components/painting/CoordinateMapper.js";
import { stub } from "../doubles.js";
import { BrushEngine } from "../../src/components/painting/BrushEngine.js";
import { PencilEngine } from "../../src/components/painting/PencilEngine.js";
import { EraserEngine } from "../../src/components/painting/EraserEngine.js";
import { PaintSession, acquireStrokeBuffer, releaseStrokeBuffer } from "../../src/components/painting/PaintSession.js";
import { BrushTool } from "../../src/components/tools/BrushTool.js";
import { PencilTool } from "../../src/components/tools/PencilTool.js";
import { EraserTool } from "../../src/components/tools/EraserTool.js";
import { ShapeTool } from "../../src/components/tools/ShapeTool.js";
import type { ToolPointerEvent } from "../../src/components/tools/types.js";
import {
  createDefaultDocument,
  DEFAULT_BRUSH_SETTINGS,
  DEFAULT_PENCIL_SETTINGS,
  DEFAULT_ERASER_SETTINGS,
  makeAffineTransform
} from "../../src/components/types/index.js";
import { makeToolContext } from "./_toolContextFixture.js";
import { useSketchStore } from "../instance.js";

// Snapping has its own tests. These drags start a few pixels from the
// canvas edge, where snapping would move them onto it.
beforeEach(() => {
  useSketchStore.setState({ snapEnabled: false });
});

// ─── Test helpers ──────────────────────────────────────────────────────────

function makePointerEvent(
  overrides?: Partial<ToolPointerEvent>
): ToolPointerEvent {
  return {
    point: { x: 10, y: 10 },
    pressure: 0.5,
    nativeEvent: stub<React.PointerEvent>({
      altKey: false,
      button: 0,
      clientX: 10,
      clientY: 10,
      pointerId: 1
    }),
    ...overrides
  };
}

// ─── CoordinateMapper tests ────────────────────────────────────────────────

describe("CoordinateMapper", () => {
  it("converts document-space point to layer-local with zero transform", () => {
    const mapper = new CoordinateMapper({
      layerTransform: makeAffineTransform({ x: 0, y: 0 })
    });
    const local = mapper.docToLayer({ x: 50, y: 30 });
    expect(local).toEqual({ x: 50, y: 30 });
  });

  it("converts document-space point to layer-local with non-zero transform", () => {
    const mapper = new CoordinateMapper({
      layerTransform: makeAffineTransform({ x: 10, y: 20 })
    });
    const local = mapper.docToLayer({ x: 50, y: 30 });
    expect(local).toEqual({ x: 40, y: 10 });
  });

  it("converts layer-local point back to document-space", () => {
    const mapper = new CoordinateMapper({
      layerTransform: makeAffineTransform({ x: 10, y: 20 })
    });
    const doc = mapper.layerToDoc({ x: 40, y: 10 });
    expect(doc).toEqual({ x: 50, y: 30 });
  });

  it("round-trips correctly", () => {
    const mapper = new CoordinateMapper({
      layerTransform: makeAffineTransform({ x: -5, y: 15 })
    });
    const original = { x: 100, y: 200 };
    const local = mapper.docToLayer(original);
    const back = mapper.layerToDoc(local);
    expect(back).toEqual(original);
  });

  it("reports hasOffset correctly", () => {
    expect(
      new CoordinateMapper({ layerTransform: makeAffineTransform({ x: 0, y: 0 }) }).hasOffset
    ).toBe(false);
    expect(
      new CoordinateMapper({ layerTransform: makeAffineTransform({ x: 1, y: 0 }) }).hasOffset
    ).toBe(true);
    expect(
      new CoordinateMapper({ layerTransform: makeAffineTransform({ x: 0, y: -1 }) }).hasOffset
    ).toBe(true);
  });

  it("converts dirty rect from layer-space to document-space", () => {
    const mapper = new CoordinateMapper({
      layerTransform: makeAffineTransform({ x: 10, y: 20 })
    });
    const dirty = { minX: 5, minY: 5, maxX: 15, maxY: 25 };
    const docDirty = mapper.dirtyToDoc(dirty);
    expect(docDirty).toEqual({ x: 15, y: 25, w: 10, h: 20 });
  });

  it("accounts for raster bounds offset in both directions", () => {
    const mapper = new CoordinateMapper({
      layerTransform: makeAffineTransform({ x: 30, y: 15 }),
      rasterBounds: { x: -20, y: -10 }
    });
    expect(mapper.docToLayer({ x: 30, y: 15 })).toEqual({ x: 20, y: 10 });
    expect(mapper.layerToDoc({ x: 20, y: 10 })).toEqual({ x: 30, y: 15 });
    expect(mapper.offset).toEqual({ x: 10, y: 5 });
  });

  it("exposes offset as a Point", () => {
    const mapper = new CoordinateMapper({
      layerTransform: makeAffineTransform({ x: 7, y: -3 })
    });
    expect(mapper.offset).toEqual({ x: 7, y: -3 });
  });
});

// ─── PaintEngine interface tests ───────────────────────────────────────────

describe("PaintEngine implementations", () => {
  describe("BrushEngine", () => {
    it("has correct engine properties", () => {
      const engine = new BrushEngine({
        size: 10,
        opacity: 1,
        hardness: 0.8,
        color: "#000000",
        brushType: "round",
        pressureSensitivity: true,
        pressureAffects: "size",
        roundness: 1,
        angle: 0,
        pressureMinScale: 0.06,
        pressureCurve: 1,
        stabilizer: 0
      });
      expect(engine.engineId).toBe("brush");
      expect(engine.compositeOp).toBe("source-over");
      expect(engine.bufferMode).toBe("buffered");
      expect(engine.hasStabilizer).toBe(true);
      expect(engine.dabOnDown).toBe(false);
    });

    it("returns null dirty rect before any strokes", () => {
      const engine = new BrushEngine({
        size: 10,
        opacity: 1,
        hardness: 0.8,
        color: "#000000",
        brushType: "round",
        pressureSensitivity: true,
        pressureAffects: "size",
        roundness: 1,
        angle: 0,
        pressureMinScale: 0.06,
        pressureCurve: 1,
        stabilizer: 0
      });
      engine.beginStroke();
      expect(engine.getDirtyRect()).toBeNull();
    });

    it("stabilizes points with a moving average", () => {
      const engine = new BrushEngine({
        size: 10,
        opacity: 1,
        hardness: 0.8,
        color: "#000000",
        brushType: "round",
        pressureSensitivity: true,
        pressureAffects: "size",
        roundness: 1,
        angle: 0,
        pressureMinScale: 0.06,
        pressureCurve: 1,
        stabilizer: 1
      });
      engine.beginStroke();
      const p1 = engine.stabilize({ x: 0, y: 0 });
      expect(p1).toEqual({ x: 0, y: 0 });
      const p2 = engine.stabilize({ x: 10, y: 10 });
      expect(p2.x).toBe(5); // average of 0 and 10
      expect(p2.y).toBe(5);
    });

    it("makes higher smoothing values ramp up more aggressively", () => {
      const engine = new BrushEngine({
        size: 10,
        opacity: 1,
        hardness: 0.8,
        color: "#000000",
        brushType: "round",
        pressureSensitivity: true,
        pressureAffects: "size",
        roundness: 1,
        angle: 0,
        pressureMinScale: 0.06,
        pressureCurve: 1,
        stabilizer: 0.5
      });
      engine.beginStroke();
      engine.stabilize({ x: 0, y: 0 });
      engine.stabilize({ x: 10, y: 10 });
      engine.stabilize({ x: 20, y: 20 });
      const p4 = engine.stabilize({ x: 30, y: 30 });
      expect(p4.x).toBe(15);
      expect(p4.y).toBe(15);
    });

    it("supports lazy brush stroke assist", () => {
      const engine = new BrushEngine({
        size: 10,
        opacity: 1,
        hardness: 0.8,
        color: "#000000",
        brushType: "round",
        pressureSensitivity: true,
        pressureAffects: "size",
        roundness: 1,
        angle: 0,
        pressureMinScale: 0.06,
        pressureCurve: 1,
        stabilizer: 0,
        strokeAssist: {
          preset: "custom",
          mode: "lazy",
          strength: 0.5,
          snapMode: "off",
          snapStrength: 0.75,
          angleIncrement: 45
        }
      });
      engine.beginStroke();
      engine.stabilize({ x: 0, y: 0 });
      const p2 = engine.stabilize({ x: 50, y: 0 });
      expect(p2.x).toBe(31);
      expect(p2.y).toBe(0);
    });

    it("can angle-snap assisted strokes", () => {
      const engine = new BrushEngine({
        size: 10,
        opacity: 1,
        hardness: 0.8,
        color: "#000000",
        brushType: "round",
        pressureSensitivity: true,
        pressureAffects: "size",
        roundness: 1,
        angle: 0,
        pressureMinScale: 0.06,
        pressureCurve: 1,
        stabilizer: 0,
        strokeAssist: {
          preset: "custom",
          mode: "lazy",
          strength: 0.25,
          snapMode: "angle",
          snapStrength: 1,
          angleIncrement: 45
        }
      });
      engine.beginStroke();
      engine.stabilize({ x: 0, y: 0 });
      const p2 = engine.stabilize({ x: 30, y: 10 });
      expect(p2.x).toBeGreaterThan(0);
      expect(p2.y).toBe(0);
    });
  });

  describe("PencilEngine", () => {
    it("has correct engine properties", () => {
      const engine = new PencilEngine({
        size: 1,
        opacity: 1,
        color: "#000000",
        pressureSensitivity: true,
        pressureAffects: "size",
        pressureMinScale: 0.06,
        pressureCurve: 1,
        stabilizer: 0
      });
      expect(engine.engineId).toBe("pencil");
      expect(engine.compositeOp).toBe("source-over");
      expect(engine.bufferMode).toBe("buffered");
      expect(engine.hasStabilizer).toBe(true);
      expect(engine.dabOnDown).toBe(true);
    });

    it("stabilize snaps to pixel centres", () => {
      const engine = new PencilEngine({
        size: 1,
        opacity: 1,
        color: "#000000",
        pressureSensitivity: true,
        pressureAffects: "size",
        pressureMinScale: 0.06,
        pressureCurve: 1,
        stabilizer: 0
      });
      engine.beginStroke();
      const pt = { x: 42, y: 17 };
      expect(engine.stabilize(pt)).toEqual(pt);
    });
  });

  describe("EraserEngine", () => {
    it("has correct engine properties", () => {
      const engine = new EraserEngine(
        DEFAULT_ERASER_SETTINGS,
        DEFAULT_BRUSH_SETTINGS,
        DEFAULT_PENCIL_SETTINGS
      );
      expect(engine.engineId).toBe("eraser");
      expect(engine.compositeOp).toBe("destination-out");
      expect(engine.bufferMode).toBe("buffered");
      expect(engine.hasStabilizer).toBe(true);
      expect(engine.dabOnDown).toBe(false);
    });

    it("stabilizes points with a moving average", () => {
      const engine = new EraserEngine(
        { ...DEFAULT_ERASER_SETTINGS, stabilizer: 1 },
        DEFAULT_BRUSH_SETTINGS,
        DEFAULT_PENCIL_SETTINGS
      );
      engine.beginStroke();
      engine.stabilize({ x: 0, y: 0 });
      const p2 = engine.stabilize({ x: 20, y: 20 });
      expect(p2.x).toBe(10);
      expect(p2.y).toBe(10);
    });
  });
});

// ─── PaintSession lifecycle tests ──────────────────────────────────────────

describe("PaintSession", () => {
  it("begin returns false when no active layer", () => {
    const engine = new BrushEngine({
      size: 10,
      opacity: 1,
      hardness: 0.8,
      color: "#000000",
      brushType: "round",
      pressureSensitivity: true,
      pressureAffects: "size",
      roundness: 1,
      angle: 0,
      pressureMinScale: 0.06,
      pressureCurve: 1,
      stabilizer: 0
    });
    const session = new PaintSession(engine);
    const ctx = makeToolContext();
    // Remove all layers
    ctx.doc.layers = [];
    ctx.doc.activeLayerId = "nonexistent";
    const result = session.begin(ctx, makePointerEvent());
    expect(result).toBe(false);
    expect(session.isActive).toBe(false);
  });

  it("begin creates a stroke buffer for buffered engines", () => {
    const engine = new BrushEngine({
      size: 10,
      opacity: 1,
      hardness: 0.8,
      color: "#000000",
      brushType: "round",
      pressureSensitivity: true,
      pressureAffects: "size",
      roundness: 1,
      angle: 0,
      pressureMinScale: 0.06,
      pressureCurve: 1,
      stabilizer: 0
    });
    const session = new PaintSession(engine);
    const ctx = makeToolContext();
    const result = session.begin(ctx, makePointerEvent());
    expect(result).toBe(true);
    expect(session.isActive).toBe(true);
    expect(ctx.onStrokeStart).toHaveBeenCalled();
    expect(ctx.activeStrokeRef.current).not.toBeNull();
    expect(ctx.activeStrokeRef.current?.compositeOp).toBe("source-over");
  });

  it("begin creates stroke buffer for pencil engine (now buffered)", () => {
    const engine = new PencilEngine({
      size: 1,
      opacity: 1,
      color: "#000000",
      pressureSensitivity: true,
      pressureAffects: "size",
      pressureMinScale: 0.06,
      pressureCurve: 1,
      stabilizer: 0
    });
    const session = new PaintSession(engine);
    const ctx = makeToolContext();
    const result = session.begin(ctx, makePointerEvent());
    expect(result).toBe(true);
    // Pencil is now buffered — stroke buffer is created
    expect(ctx.activeStrokeRef.current).not.toBeNull();
    expect(ctx.activeStrokeRef.current?.compositeOp).toBe("source-over");
  });

  it("end calls onStrokeEnd and clears active stroke", () => {
    const engine = new BrushEngine({
      size: 10,
      opacity: 1,
      hardness: 0.8,
      color: "#000000",
      brushType: "round",
      pressureSensitivity: true,
      pressureAffects: "size",
      roundness: 1,
      angle: 0,
      pressureMinScale: 0.06,
      pressureCurve: 1,
      stabilizer: 0
    });
    const session = new PaintSession(engine);
    const ctx = makeToolContext();
    session.begin(ctx, makePointerEvent());
    session.end(ctx, makePointerEvent({ point: { x: 20, y: 20 } }));

    // end() defers the buffer merge + onStrokeEnd to a pendingCommit closure
    // that is normally drained at rAF time. Drain it here manually.
    const stroke = ctx.activeStrokeRef.current;
    if (stroke?.pendingCommit) {
      stroke.pendingCommit();
    }

    // The stroke's raster bounds are tagged on the layer canvas mid-stroke and
    // read back at commit, so they round-trip through `layerCanvasesRef`.
    expect(ctx.onStrokeEnd).toHaveBeenCalledWith(
      ctx.doc.activeLayerId, null, { x: 0, y: 0, width: 64, height: 64 }
    );
    expect(ctx.activeStrokeRef.current).toBeNull();
    expect(session.isActive).toBe(false);
  });

  it("end saves last stroke endpoint for Shift+click", () => {
    const engine = new BrushEngine({
      size: 10,
      opacity: 1,
      hardness: 0.8,
      color: "#000000",
      brushType: "round",
      pressureSensitivity: true,
      pressureAffects: "size",
      roundness: 1,
      angle: 0,
      pressureMinScale: 0.06,
      pressureCurve: 1,
      stabilizer: 0
    });
    const session = new PaintSession(engine);
    const ctx = makeToolContext();
    session.begin(ctx, makePointerEvent());
    session.end(ctx, makePointerEvent({ point: { x: 30, y: 40 } }));
    expect(session.getLastStrokeEnd()).toEqual({ x: 30, y: 40 });
  });

  it("eraser creates destination-out stroke buffer", () => {
    const engine = new EraserEngine(
      DEFAULT_ERASER_SETTINGS,
      DEFAULT_BRUSH_SETTINGS,
      DEFAULT_PENCIL_SETTINGS
    );
    const session = new PaintSession(engine);
    const ctx = makeToolContext();
    session.begin(ctx, makePointerEvent());
    expect(ctx.activeStrokeRef.current).not.toBeNull();
    expect(ctx.activeStrokeRef.current?.compositeOp).toBe("destination-out");
  });

  it("move without begin is a no-op", () => {
    const engine = new BrushEngine({
      size: 10,
      opacity: 1,
      hardness: 0.8,
      color: "#000000",
      brushType: "round",
      pressureSensitivity: true,
      pressureAffects: "size",
      roundness: 1,
      angle: 0,
      pressureMinScale: 0.06,
      pressureCurve: 1,
      stabilizer: 0
    });
    const session = new PaintSession(engine);
    const ctx = makeToolContext();
    // Should not throw
    session.move(ctx, makePointerEvent(), [makePointerEvent()]);
    expect(ctx.redrawDirty).not.toHaveBeenCalled();
    expect(ctx.requestRedraw).not.toHaveBeenCalled();
  });

  it("end without begin is a no-op", () => {
    const engine = new BrushEngine({
      size: 10,
      opacity: 1,
      hardness: 0.8,
      color: "#000000",
      brushType: "round",
      pressureSensitivity: true,
      pressureAffects: "size",
      roundness: 1,
      angle: 0,
      pressureMinScale: 0.06,
      pressureCurve: 1,
      stabilizer: 0
    });
    const session = new PaintSession(engine);
    const ctx = makeToolContext();
    // Should not throw
    session.end(ctx, makePointerEvent());
    expect(ctx.onStrokeEnd).not.toHaveBeenCalled();
  });

  it("setEngine allows changing engine between strokes", () => {
    const brushEngine = new BrushEngine({
      size: 10,
      opacity: 1,
      hardness: 0.8,
      color: "#000000",
      brushType: "round",
      pressureSensitivity: true,
      pressureAffects: "size",
      roundness: 1,
      angle: 0,
      pressureMinScale: 0.06,
      pressureCurve: 1,
      stabilizer: 0
    });
    const eraserEngine = new EraserEngine(
      DEFAULT_ERASER_SETTINGS,
      DEFAULT_BRUSH_SETTINGS,
      DEFAULT_PENCIL_SETTINGS
    );
    const session = new PaintSession(brushEngine);

    // First stroke with brush
    const ctx1 = makeToolContext();
    session.begin(ctx1, makePointerEvent());
    expect(ctx1.activeStrokeRef.current?.compositeOp).toBe("source-over");
    session.end(ctx1, makePointerEvent());

    // Switch to eraser
    session.setEngine(eraserEngine);
    const ctx2 = makeToolContext();
    session.begin(ctx2, makePointerEvent());
    expect(ctx2.activeStrokeRef.current?.compositeOp).toBe("destination-out");
    session.end(ctx2, makePointerEvent());
  });

  it("expands the backing raster for transformed painting without reconcile", () => {
    const engine = new BrushEngine({
      size: 10,
      opacity: 1,
      hardness: 0.8,
      color: "#000000",
      brushType: "round",
      pressureSensitivity: true,
      pressureAffects: "size",
      roundness: 1,
      angle: 0,
      pressureMinScale: 0.06,
      pressureCurve: 1,
      stabilizer: 0
    });
    const session = new PaintSession(engine);
    const canvasMap = new Map<string, HTMLCanvasElement>();
    const layerId = "layer_transform";
    const existingCanvas = window.document.createElement("canvas");
    existingCanvas.width = 64;
    existingCanvas.height = 64;
    canvasMap.set(layerId, existingCanvas);
    const ctx = makeToolContext({
      doc: {
        ...createDefaultDocument(64, 64),
        activeLayerId: layerId,
        layers: [
          {
            ...createDefaultDocument(64, 64).layers[0],
            id: layerId,
            transform: makeAffineTransform({ x: 20, y: 10 }),
            contentBounds: { x: 0, y: 0, width: 64, height: 64 }
          }
        ]
      },
      layerCanvasesRef: { current: canvasMap },
      getOrCreateLayerCanvas: vi.fn((requestedLayerId: string) => {
        const canvas = canvasMap.get(requestedLayerId);
        if (!canvas) {
          throw new Error(`missing canvas for ${requestedLayerId}`);
        }
        return canvas;
      })
    });

    const fakeCtx = stub<CanvasRenderingContext2D>({
      drawImage: vi.fn(),
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      getImageData: vi.fn(),
      putImageData: vi.fn()
    });
    // SAFETY: `getContext` is overloaded over every context id; this double
    // answers the "2d" id, the only one the code under test asks for.
    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockImplementation((((contextId: string) =>
        contextId === "2d" ? fakeCtx : null)) as typeof HTMLCanvasElement.prototype.getContext);

    try {
      expect(session.begin(ctx, makePointerEvent())).toBe(true);
      // ensureLayerRasterBounds expands the canvas in-place via
      // layerCanvasesRef and returns updated bounds. The expanded canvas
      // is stored on the canvas map — verify the backing raster grew.
      const updatedCanvas = canvasMap.get(layerId)!;
      expect(updatedCanvas.width).toBeGreaterThanOrEqual(64);
      expect(updatedCanvas.height).toBeGreaterThanOrEqual(64);
    } finally {
      getContextSpy.mockRestore();
    }
  });
});

// ─── Tool integration tests (using PaintSession) ──────────────────────────

describe("BrushTool (PaintSession)", () => {
  it("starts a brush stroke on pointer down", () => {
    const tool = new BrushTool();
    const ctx = makeToolContext({ activeTool: "brush" });
    const result = tool.onDown(ctx, makePointerEvent());
    expect(result).toBe(true);
    expect(ctx.onStrokeStart).toHaveBeenCalled();
    expect(ctx.activeStrokeRef.current).not.toBeNull();
    expect(ctx.activeStrokeRef.current?.compositeOp).toBe("source-over");
  });

  it("calls onStrokeEnd on pointer up", () => {
    const tool = new BrushTool();
    const ctx = makeToolContext({ activeTool: "brush" });
    tool.onDown(ctx, makePointerEvent());
    tool.onUp!(ctx, makePointerEvent());
    // Buffered tools defer onStrokeEnd to a pendingCommit closure
    const stroke = ctx.activeStrokeRef.current;
    if (stroke?.pendingCommit) {
      stroke.pendingCommit();
    }
    expect(ctx.onStrokeEnd).toHaveBeenCalledWith(
      ctx.doc.activeLayerId, null, { x: 0, y: 0, width: 64, height: 64 }
    );
    expect(ctx.activeStrokeRef.current).toBeNull();
  });

  it("handles full stroke lifecycle without crash", () => {
    const tool = new BrushTool();
    const ctx = makeToolContext({ activeTool: "brush" });
    tool.onDown(ctx, makePointerEvent({ point: { x: 5, y: 5 } }));
    tool.onMove!(
      ctx,
      makePointerEvent({ point: { x: 15, y: 15 } }),
      [makePointerEvent({ point: { x: 15, y: 15 } })]
    );
    tool.onUp!(ctx, makePointerEvent({ point: { x: 20, y: 20 } }));
    const stroke = ctx.activeStrokeRef.current;
    if (stroke?.pendingCommit) {
      stroke.pendingCommit();
    }
    expect(ctx.onStrokeStart).toHaveBeenCalled();
    expect(ctx.onStrokeEnd).toHaveBeenCalled();
  });
});

describe("PencilTool (PaintSession)", () => {
  it("creates stroke buffer (pencil is now buffered)", () => {
    const tool = new PencilTool();
    const ctx = makeToolContext({ activeTool: "pencil" });
    tool.onDown(ctx, makePointerEvent());
    // Pencil is now buffered — stroke buffer is created
    expect(ctx.activeStrokeRef.current).not.toBeNull();
    expect(ctx.activeStrokeRef.current?.compositeOp).toBe("source-over");
  });

  it("calls onStrokeEnd on pointer up", () => {
    const tool = new PencilTool();
    const ctx = makeToolContext({ activeTool: "pencil" });
    tool.onDown(ctx, makePointerEvent());
    tool.onUp!(ctx, makePointerEvent());
    // Pencil is now buffered — drain pendingCommit
    const stroke = ctx.activeStrokeRef.current;
    if (stroke?.pendingCommit) {
      stroke.pendingCommit();
    }
    expect(ctx.onStrokeEnd).toHaveBeenCalledWith(
      ctx.doc.activeLayerId, null, { x: 0, y: 0, width: 64, height: 64 }
    );
  });
});

describe("EraserTool (PaintSession)", () => {
  it("creates destination-out stroke buffer on pointer down", () => {
    const tool = new EraserTool();
    const ctx = makeToolContext({ activeTool: "eraser" });
    const result = tool.onDown(ctx, makePointerEvent());
    expect(result).toBe(true);
    expect(ctx.activeStrokeRef.current).not.toBeNull();
    expect(ctx.activeStrokeRef.current?.compositeOp).toBe("destination-out");
  });

  it("calls onStrokeEnd on pointer up", () => {
    const tool = new EraserTool();
    const ctx = makeToolContext({ activeTool: "eraser" });
    tool.onDown(ctx, makePointerEvent());
    tool.onUp!(ctx, makePointerEvent());
    const stroke = ctx.activeStrokeRef.current;
    if (stroke?.pendingCommit) {
      stroke.pendingCommit();
    }
    expect(ctx.onStrokeEnd).toHaveBeenCalledWith(
      ctx.doc.activeLayerId, null, { x: 0, y: 0, width: 64, height: 64 }
    );
  });
});

describe("ShapeTool (transform-aware commit)", () => {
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

  it("calls onStrokeEnd on pointer up", () => {
    const fakeCtx = stub<CanvasRenderingContext2D>({
      drawImage: vi.fn(),
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      strokeRect: vi.fn(),
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      arc: vi.fn(),
      ellipse: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      setLineDash: vi.fn(),
      lineWidth: 1,
      strokeStyle: "",
      fillStyle: "",
      globalAlpha: 1,
      lineCap: "butt",
      lineJoin: "miter"
    });
    // SAFETY: `getContext` is overloaded over every context id; this double
    // answers the "2d" id, the only one the code under test asks for.
    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockImplementation((((contextId: string) =>
        contextId === "2d" ? fakeCtx : null)) as typeof HTMLCanvasElement.prototype.getContext);

    try {
      const tool = new ShapeTool(testSketch.editor);
      const ctx = makeToolContext({ activeTool: "shape" });
      // ShapeTool.onUp reads from overlayCanvasRef
      const overlayCanvas = window.document.createElement("canvas");
      overlayCanvas.width = 64;
      overlayCanvas.height = 64;
      ctx.overlayCanvasRef.current = overlayCanvas;
      tool.onDown(ctx, makePointerEvent());
      tool.onUp!(ctx, makePointerEvent());
      expect(ctx.onStrokeEnd).toHaveBeenCalledWith(
        ctx.doc.activeLayerId, null, { x: 0, y: 0, width: 64, height: 64 }
      );
    } finally {
      getContextSpy.mockRestore();
    }
  });
});

// ─── Stroke-start latency regression tests ─────────────────────────────────

describe("PaintSession stroke-start latency optimizations", () => {
  it("begin() uses requestRedraw (deferred) instead of synchronous redraw", () => {
    const engine = new BrushEngine({
      size: 10,
      opacity: 1,
      hardness: 0.8,
      color: "#000000",
      brushType: "round",
      pressureSensitivity: true,
      pressureAffects: "size",
      roundness: 1,
      angle: 0,
      pressureMinScale: 0.06,
      pressureCurve: 1,
      stabilizer: 0
    });
    const session = new PaintSession(engine);
    const ctx = makeToolContext();
    session.begin(ctx, makePointerEvent());

    // The synchronous redraw must NOT be called during begin();
    // only the deferred requestRedraw should fire.
    expect(ctx.redraw).not.toHaveBeenCalled();
    expect(ctx.requestRedraw).toHaveBeenCalled();
  });

  it("move() continues to use deferred or dirty redraw, not synchronous redraw", () => {
    const engine = new BrushEngine({
      size: 10,
      opacity: 1,
      hardness: 0.8,
      color: "#000000",
      brushType: "round",
      pressureSensitivity: true,
      pressureAffects: "size",
      roundness: 1,
      angle: 0,
      pressureMinScale: 0.06,
      pressureCurve: 1,
      stabilizer: 0
    });
    const session = new PaintSession(engine);
    const ctx = makeToolContext();
    session.begin(ctx, makePointerEvent());

    vi.mocked(ctx.redraw).mockClear();
    vi.mocked(ctx.requestRedraw).mockClear();

    session.move(
      ctx,
      makePointerEvent({ point: { x: 30, y: 30 } }),
      [makePointerEvent({ point: { x: 30, y: 30 } })]
    );

    expect(ctx.redraw).not.toHaveBeenCalled();
  });

  it("move() repaints only the segment it painted, not the whole stroke", () => {
    const engine = new BrushEngine({ ...DEFAULT_BRUSH_SETTINGS, size: 10, stabilizer: 0 });
    const session = new PaintSession(engine);
    const ctx = makeToolContext();
    session.begin(ctx, makePointerEvent());
    session.move(
      ctx,
      makePointerEvent({ point: { x: 30, y: 30 } }),
      [makePointerEvent({ point: { x: 30, y: 30 } })]
    );
    vi.mocked(ctx.redrawDirty).mockClear();

    session.move(
      ctx,
      makePointerEvent({ point: { x: 60, y: 60 } }),
      [makePointerEvent({ point: { x: 60, y: 60 } })]
    );

    expect(ctx.redrawDirty).toHaveBeenCalledTimes(1);
    const [x, y, w, h] = vi.mocked(ctx.redrawDirty).mock.calls[0];
    // The segment runs from (30,30) to (60,60); the stroke began at (10,10).
    expect(x).toBeGreaterThan(10);
    expect(y).toBeGreaterThan(10);
    expect(x + w).toBeGreaterThanOrEqual(60);
    expect(y + h).toBeGreaterThanOrEqual(60);
    // The commit still covers the whole stroke.
    expect(engine.getDirtyRect()?.minX).toBeLessThanOrEqual(10);
  });
});

// ─── Stroke buffer pool tests ──────────────────────────────────────────────

describe("Stroke buffer pool (acquireStrokeBuffer / releaseStrokeBuffer)", () => {
  it("acquireStrokeBuffer returns a canvas of the requested size", () => {
    const canvas = acquireStrokeBuffer(100, 200);
    expect(canvas.width).toBe(100);
    expect(canvas.height).toBe(200);
  });

  it("releaseStrokeBuffer allows the same canvas to be reused", () => {
    const canvas = acquireStrokeBuffer(64, 64);
    releaseStrokeBuffer(canvas);
    const reused = acquireStrokeBuffer(64, 64);
    expect(reused).toBe(canvas);
  });

  it("recycled canvas is cleared before reuse", () => {
    const canvas = acquireStrokeBuffer(4, 4);
    const drawCtx = canvas.getContext("2d")!;
    drawCtx.fillStyle = "#ff0000";
    drawCtx.fillRect(0, 0, 4, 4);

    releaseStrokeBuffer(canvas);
    const reused = acquireStrokeBuffer(4, 4);
    const pixel = reused.getContext("2d")!.getImageData(0, 0, 1, 1).data;
    expect(pixel[3]).toBe(0); // alpha should be 0 (cleared)
  });

  it("resizes recycled canvas when dimensions differ", () => {
    const canvas = acquireStrokeBuffer(64, 64);
    releaseStrokeBuffer(canvas);
    const reused = acquireStrokeBuffer(128, 256);
    expect(reused).toBe(canvas);
    expect(reused.width).toBe(128);
    expect(reused.height).toBe(256);
  });

  it("does not exceed pool limit", () => {
    const canvases: HTMLCanvasElement[] = [];
    // Release more than the pool limit (3)
    for (let i = 0; i < 5; i++) {
      canvases.push(acquireStrokeBuffer(32, 32));
    }
    for (const c of canvases) {
      releaseStrokeBuffer(c);
    }
    // Acquire back — only up to pool max should be recycled
    const recycled = new Set<HTMLCanvasElement>();
    for (let i = 0; i < 5; i++) {
      recycled.add(acquireStrokeBuffer(32, 32));
    }
    // At least some should be recycled (pool max is 3)
    const originalSet = new Set(canvases);
    let recycledCount = 0;
    for (const c of recycled) {
      if (originalSet.has(c)) {
        recycledCount++;
      }
    }
    expect(recycledCount).toBeLessThanOrEqual(3);
    expect(recycledCount).toBeGreaterThan(0);
  });
});
