import { describe, expect, it, jest } from "@jest/globals";

import {
  INK_WIDTH,
  buildInkCurve,
  distanceToInkCurve,
  distanceToQuadBezier,
  evaluateQuadBezier,
  hitTestInkStroke,
  inkPath,
  sampleInkCurve,
  traceInkCurve
} from "@nodetool-ai/canvas-core/inkCurve";

describe("inkCurve", () => {
  it("builds identical smoothed quadratic Bézier geometry for SVG and 2D canvas", () => {
    const points: [number, number][] = [
      [0, 0],
      [120, 0],
      [120, 120],
      [240, 120]
    ];

    const svg = inkPath(points);
    expect(svg).toBe("M 0 0 Q 120 0 120 60 Q 120 120 180 120 L 240 120");

    const ops: string[] = [];
    const ctx = {
      beginPath: jest.fn(() => ops.push("beginPath")),
      moveTo: jest.fn((x: number, y: number) => ops.push(`M ${x} ${y}`)),
      quadraticCurveTo: jest.fn(
        (cx: number, cy: number, x: number, y: number) =>
          ops.push(`Q ${cx} ${cy} ${x} ${y}`)
      ),
      lineTo: jest.fn((x: number, y: number) => ops.push(`L ${x} ${y}`))
    };

    const traced = traceInkCurve(ctx, points, { x: 10, y: 20 });
    expect(traced).toBe(true);
    expect(ops).toEqual([
      "beginPath",
      "M 10 20",
      "Q 130 20 130 80",
      "Q 130 140 190 140",
      "L 250 140"
    ]);
  });

  it("handles empty, single-point, and two-point strokes cleanly", () => {
    expect(inkPath([])).toBe("");
    expect(inkPath([[5, 7]])).toBe("M 5 7");
    expect(inkPath([[0, 0], [10, 20]])).toBe("M 0 0 L 10 20");

    const ctx = {
      beginPath: jest.fn(),
      moveTo: jest.fn(),
      quadraticCurveTo: jest.fn(),
      lineTo: jest.fn()
    };
    expect(traceInkCurve(ctx, [])).toBe(false);
    expect(traceInkCurve(ctx, [[5, 7]])).toBe(false);
    expect(ctx.beginPath).not.toHaveBeenCalled();

    expect(hitTestInkStroke([], { x: 0, y: 0 }, INK_WIDTH, 2)).toBe(false);
    expect(hitTestInkStroke([[5, 7]], { x: 6, y: 7 }, INK_WIDTH, 2)).toBe(true);
    expect(hitTestInkStroke([[5, 7]], { x: 20, y: 7 }, INK_WIDTH, 2)).toBe(false);
  });

  it("hits centerline points on sparse highly curved strokes at zoom 2 and zoom 4", () => {
    // Sparse 3-point curve whose quadratic Bézier arcs deeply away from the
    // raw chord and from coarse fixed-step chord approximations.
    const points: [number, number][] = [
      [0, 0],
      [400, 0],
      [400, 400]
    ];
    const curve = buildInkCurve(points);
    const quad = curve.segments[0];
    expect(quad.kind).toBe("quad");
    if (quad.kind !== "quad") {
      return;
    }

    for (const zoom of [1, 2, 4]) {
      for (const t of [0.05, 0.25, 0.5, 0.75, 0.95]) {
        const onCenterline = evaluateQuadBezier(
          quad.from,
          quad.control,
          quad.to,
          t
        );
        expect(distanceToInkCurve(points, onCenterline)).toBeLessThan(1e-6);
        expect(hitTestInkStroke(points, onCenterline, INK_WIDTH, zoom)).toBe(true);
      }
    }

    // The raw polyline corner (400, 0) is NOT on the smoothed Bézier curve (~96.1 units away).
    expect(distanceToInkCurve(points, { x: 400, y: 0 })).toBeGreaterThan(90);
    expect(hitTestInkStroke(points, { x: 400, y: 0 }, INK_WIDTH, 2)).toBe(false);

    // Empty interior point far from the stroke must miss.
    expect(hitTestInkStroke(points, { x: 100, y: 300 }, INK_WIDTH, 2)).toBe(false);
  });

  it("respects exact screen-space and stroke-width hit tolerance at zoom 2", () => {
    const points: [number, number][] = [
      [0, 0],
      [200, 0],
      [200, 200]
    ];
    const curve = buildInkCurve(points);
    const quad = curve.segments[0];
    if (quad.kind !== "quad") {
      throw new Error("Expected quadratic segment");
    }
    // At t = 0.5, curve passes through (150, 25); unit normal points along (-1, 2)/sqrt(5)
    // Wait: compute exact tangent and normal at t = 0.5.
    const pt = evaluateQuadBezier(quad.from, quad.control, quad.to, 0.5);
    const tx = 2 * (1 - 0.5) * (quad.control.x - quad.from.x) + 2 * 0.5 * (quad.to.x - quad.control.x);
    const ty = 2 * (1 - 0.5) * (quad.control.y - quad.from.y) + 2 * 0.5 * (quad.to.y - quad.control.y);
    const len = Math.hypot(tx, ty);
    const nx = -ty / len;
    const ny = tx / len;

    // At zoom = 2 and strokeWidth = 4, tolerance = max(6/2, 4/2) = 3 canvas units.
    const inside = { x: pt.x + nx * 2.8, y: pt.y + ny * 2.8 };
    const outside = { x: pt.x + nx * 3.4, y: pt.y + ny * 3.4 };
    expect(hitTestInkStroke(points, inside, INK_WIDTH, 2)).toBe(true);
    expect(hitTestInkStroke(points, outside, INK_WIDTH, 2)).toBe(false);
  });

  it("handles collinear and nearly flat quadratic segments without NaN", () => {
    const distFlat = distanceToQuadBezier(
      { x: 50, y: 3 },
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 100, y: 0 }
    );
    expect(distFlat).toBeCloseTo(3, 6);

    const distNearlyFlat = distanceToQuadBezier(
      { x: 50, y: 5 },
      { x: 0, y: 0 },
      { x: 50, y: 1e-5 },
      { x: 100, y: 0 }
    );
    expect(distNearlyFlat).toBeCloseTo(5, 4);
  });

  it("adaptively subdivides sparse curves to stay within the requested error bound", () => {
    const points: [number, number][] = [
      [0, 0],
      [400, 0],
      [400, 400]
    ];
    const sampled = sampleInkCurve(points, 0.25);
    expect(sampled.length).toBeGreaterThan(20);
    const curve = buildInkCurve(points);
    const quad = curve.segments[0];
    if (quad.kind !== "quad") {
      throw new Error("Expected quad");
    }
    const mid = evaluateQuadBezier(quad.from, quad.control, quad.to, 0.5);
    let minDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < sampled.length - 1; i++) {
      const a = sampled[i];
      const b = sampled[i + 1];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const lenSq = dx * dx + dy * dy;
      const t = lenSq > 0 ? Math.max(0, Math.min(1, ((mid.x - a.x) * dx + (mid.y - a.y) * dy) / lenSq)) : 0;
      const d = Math.hypot(mid.x - (a.x + t * dx), mid.y - (a.y + t * dy));
      if (d < minDist) {
        minDist = d;
      }
    }
    expect(minDist).toBeLessThanOrEqual(0.25);
  });
});
