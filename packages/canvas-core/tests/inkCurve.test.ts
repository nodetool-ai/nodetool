import { describe, expect, it, vi } from "vitest";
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
} from "../src/inkCurve.js";

describe("@nodetool-ai/canvas-core/inkCurve", () => {
  it("builds identical smoothed quadratic Bézier geometry for SVG and 2D canvas", () => {
    const points: [number, number][] = [
      [0, 0],
      [120, 0],
      [120, 120],
      [240, 120]
    ];

    expect(inkPath(points)).toBe("M 0 0 Q 120 0 120 60 Q 120 120 180 120 L 240 120");

    const ops: string[] = [];
    const ctx = {
      beginPath: vi.fn(() => {
        ops.push("beginPath");
      }),
      moveTo: vi.fn((x: number, y: number) => {
        ops.push(`M ${x} ${y}`);
      }),
      quadraticCurveTo: vi.fn((cx: number, cy: number, x: number, y: number) => {
        ops.push(`Q ${cx} ${cy} ${x} ${y}`);
      }),
      lineTo: vi.fn((x: number, y: number) => {
        ops.push(`L ${x} ${y}`);
      })
    };

    expect(traceInkCurve(ctx, points, { x: 10, y: 20 })).toBe(true);
    expect(ops).toEqual([
      "beginPath",
      "M 10 20",
      "Q 130 20 130 80",
      "Q 130 140 190 140",
      "L 250 140"
    ]);
  });

  it("hits centerline points on sparse curved strokes at zoom 2 and zoom 4", () => {
    const points: [number, number][] = [
      [0, 0],
      [400, 0],
      [400, 400]
    ];
    const curve = buildInkCurve(points);
    const quad = curve.segments[0];
    expect(quad?.kind).toBe("quad");
    if (!quad || quad.kind !== "quad") {
      return;
    }

    for (const zoom of [1, 2, 4]) {
      for (const t of [0.05, 0.25, 0.5, 0.75, 0.95]) {
        const onCenterline = evaluateQuadBezier(quad.from, quad.control, quad.to, t);
        expect(distanceToInkCurve(points, onCenterline)).toBeLessThan(1e-6);
        expect(hitTestInkStroke(points, onCenterline, INK_WIDTH, zoom)).toBe(true);
      }
    }

    expect(distanceToInkCurve(points, { x: 400, y: 0 })).toBeGreaterThan(90);
    expect(hitTestInkStroke(points, { x: 400, y: 0 }, INK_WIDTH, 2)).toBe(false);
  });

  it("handles flat segments and adaptive subdivision within error bound", () => {
    expect(
      distanceToQuadBezier({ x: 50, y: 3 }, { x: 0, y: 0 }, { x: 50, y: 0 }, { x: 100, y: 0 })
    ).toBeCloseTo(3, 6);

    const sampled = sampleInkCurve(
      [
        [0, 0],
        [400, 0],
        [400, 400]
      ],
      0.25
    );
    expect(sampled.length).toBeGreaterThan(20);
  });
});
