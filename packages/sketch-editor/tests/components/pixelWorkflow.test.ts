// @vitest-environment jsdom
/**
 * Tests for pixel-workflow affordances:
 * - Pixel grid overlay (drawPixelGrid)
 * - Pencil snap-to-pixel
 * - PIXEL_GRID_MIN_ZOOM threshold
 */

import {
  drawPixelGrid,
  PIXEL_GRID_FULL_OPACITY_ZOOM,
  PIXEL_GRID_MIN_ZOOM
} from "../../src/components/drawingUtils.js";
import { stub } from "../doubles.js";
import { PencilEngine } from "../../src/components/painting/PencilEngine.js";

// ─── drawPixelGrid tests ────────────────────────────────────────────────────

/** A 2D context double that also records the drawing calls made through it. */
type RecordingContext2D = CanvasRenderingContext2D & {
  _calls: { method: string; args: unknown[] }[];
};

describe("drawPixelGrid", () => {
  function createMockCtx(): RecordingContext2D {
    const calls: { method: string; args: unknown[] }[] = [];
    return stub<RecordingContext2D>({
      save: vi.fn(() => calls.push({ method: "save", args: [] })),
      restore: vi.fn(() => calls.push({ method: "restore", args: [] })),
      beginPath: vi.fn(() => calls.push({ method: "beginPath", args: [] })),
      moveTo: vi.fn((...a: number[]) =>
        calls.push({ method: "moveTo", args: a })
      ),
      lineTo: vi.fn((...a: number[]) =>
        calls.push({ method: "lineTo", args: a })
      ),
      stroke: vi.fn(() => calls.push({ method: "stroke", args: [] })),
      set strokeStyle(_v: string) {},
      set lineWidth(_v: number) {},
      _calls: calls
    });
  }

  it("does nothing below the minimum zoom threshold", () => {
    const ctx = createMockCtx();
    drawPixelGrid(ctx, 10, 10, PIXEL_GRID_MIN_ZOOM - 1);
    expect(ctx.save).not.toHaveBeenCalled();
    expect(ctx.stroke).not.toHaveBeenCalled();
  });

  it("draws grid lines at the minimum zoom threshold (2000%)", () => {
    const ctx = createMockCtx();
    drawPixelGrid(ctx, 4, 4, PIXEL_GRID_MIN_ZOOM);
    expect(ctx.save).toHaveBeenCalled();
    expect(ctx.stroke).toHaveBeenCalled();
    expect(ctx.restore).toHaveBeenCalled();
    // For a 4×4 canvas: 5 vertical + 5 horizontal = 10 moveTo calls
    expect(ctx.moveTo).toHaveBeenCalledTimes(10);
  });

  it("uses non-zero light-gray stroke alpha at grid threshold", () => {
    let strokeStyle = "";
    const ctx = stub<CanvasRenderingContext2D>({
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      set strokeStyle(v: string) {
        strokeStyle = v;
      }
    });
    drawPixelGrid(ctx, 4, 4, PIXEL_GRID_MIN_ZOOM);
    const m = strokeStyle.match(
      /rgba\(\s*200\s*,\s*200\s*,\s*200\s*,\s*([\d.]+)\s*\)/
    );
    expect(m).not.toBeNull();
    expect(parseFloat(m![1])).toBeGreaterThan(0);
  });

  it("draws correct number of grid lines for given dimensions", () => {
    const ctx = createMockCtx();
    drawPixelGrid(ctx, 8, 6, PIXEL_GRID_FULL_OPACITY_ZOOM);
    // 9 vertical lines (x=0..8) + 7 horizontal lines (y=0..6) = 16 moveTo calls
    expect(ctx.moveTo).toHaveBeenCalledTimes(16);
    expect(ctx.lineTo).toHaveBeenCalledTimes(16);
  });

  it("PIXEL_GRID_MIN_ZOOM is 20 (2000%)", () => {
    expect(PIXEL_GRID_MIN_ZOOM).toBe(20);
  });
});

// ─── PencilEngine snap-to-pixel tests ───────────────────────────────────────

describe("PencilEngine snap-to-pixel", () => {
  it("stabilize() snaps to the pixel containing the pointer (floor)", () => {
    const engine = new PencilEngine({
      size: 1, opacity: 1, color: "#000000",
      pressureSensitivity: false, pressureAffects: "size",
      pressureMinScale: 0.1, pressureCurve: 1, stabilizer: 0
    });
    expect(engine.stabilize({ x: 3.7, y: 4.2 })).toEqual({ x: 3, y: 4 });
    expect(engine.stabilize({ x: 0.5, y: 0.5 })).toEqual({ x: 0, y: 0 });
    expect(engine.stabilize({ x: 0.3, y: 2.9 })).toEqual({ x: 0, y: 2 });
    expect(engine.stabilize({ x: 10.1, y: 7.8 })).toEqual({ x: 10, y: 7 });
  });

  it("evaluate() snaps coordinates to integers", () => {
    const engine = new PencilEngine({
      size: 1, opacity: 1, color: "#000000",
      pressureSensitivity: false, pressureAffects: "size",
      pressureMinScale: 0.1, pressureCurve: 1, stabilizer: 0
    });
    engine.beginStroke();

    // Create a mock context to verify snapped coordinates (pencil uses fillRect dabs)
    const fillCalls: { x: number; y: number }[] = [];
    const ctx = stub<CanvasRenderingContext2D>({
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      fillRect: vi.fn((x: number, y: number) => {
        fillCalls.push({ x, y });
      }),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      globalAlpha: 1,
      globalCompositeOperation: "source-over",
      fillStyle: "",
      imageSmoothingEnabled: true
    });

    // Draw a line with fractional coordinates
    engine.evaluate(
      { x: 1.3, y: 2.7 },
      { x: 3.8, y: 4.1 },
      ctx,
      0.5,
      0
    );

    expect(fillCalls.length).toBeGreaterThan(0);
    // fillRect dabs should be at integer coordinates (snapped from 1.3→1, 2.7→3, etc.)
    for (const call of fillCalls) {
      expect(Number.isInteger(call.x)).toBe(true);
      expect(Number.isInteger(call.y)).toBe(true);
    }
  });
});
