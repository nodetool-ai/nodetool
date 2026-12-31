import { describe, expect, it } from "vitest";
import {
  buildSvgPath,
  computeResizeRect,
  pointToPolylineDistance,
  pointToSegmentDistance,
  resolveVisibleItems
} from "../src/geometry.js";
import type { ItemResizeConfig, StageItem } from "../src/types.js";

describe("geometry helpers", () => {
  it("computes point-to-segment and polyline distance accurately", () => {
    expect(pointToSegmentDistance({ x: 5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBeCloseTo(3, 6);
    expect(pointToSegmentDistance({ x: -3, y: 4 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBeCloseTo(5, 6);
    expect(pointToSegmentDistance({ x: 3, y: 4 }, { x: 0, y: 0 }, { x: 0, y: 0 })).toBeCloseTo(5, 6);
    expect(pointToPolylineDistance({ x: 5, y: 5 }, [])).toBe(Infinity);
    expect(pointToPolylineDistance({ x: 3, y: 4 }, [{ x: 0, y: 0 }])).toBeCloseTo(5, 6);
    expect(
      pointToPolylineDistance({ x: 10, y: 5 }, [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 10 }
      ])
    ).toBeCloseTo(0, 6);
  });

  it("builds SVG paths cleanly", () => {
    expect(buildSvgPath([])).toBe("");
    expect(buildSvgPath([[10, 20]])).toBe("M 10 20 L 10 20");
    expect(buildSvgPath([[0, 0], [10, 5], [20, 15]])).toBe("M 0 0 L 10 5 L 20 15");
  });

  it("filters hidden items and descendants of hidden parents without cycling", () => {
    const items: StageItem[] = [
      { id: "p", type: "frame", x: 0, y: 0, width: 100, height: 100, hidden: true, data: {} },
      { id: "c", type: "note", x: 10, y: 10, width: 50, height: 50, parentId: "p", data: {} },
      { id: "v", type: "note", x: 200, y: 0, width: 50, height: 50, data: {} },
      { id: "cycA", type: "note", x: 0, y: 0, width: 10, height: 10, parentId: "cycB", data: {} },
      { id: "cycB", type: "note", x: 0, y: 0, width: 10, height: 10, parentId: "cycA", data: {} }
    ];
    expect(resolveVisibleItems(items).map((i) => i.id)).toEqual(["v", "cycA", "cycB"]);
  });

  describe("computeResizeRect", () => {
    const base = { x: 100, y: 100, width: 200, height: 100 };
    const allHandles: ItemResizeConfig = {
      handles: ["n", "ne", "e", "se", "s", "sw", "w", "nw"],
      min: { width: 40, height: 20 },
      max: { width: 400, height: 300 }
    };

    it("supports all 8 handles with correct edge anchoring", () => {
      expect(computeResizeRect(base, "se", 30, 20, allHandles, false)).toEqual({
        x: 100,
        y: 100,
        width: 230,
        height: 120
      });
      expect(computeResizeRect(base, "nw", -20, -10, allHandles, false)).toEqual({
        x: 80,
        y: 90,
        width: 220,
        height: 110
      });
      expect(computeResizeRect(base, "ne", 25, -15, allHandles, false)).toEqual({
        x: 100,
        y: 85,
        width: 225,
        height: 115
      });
      expect(computeResizeRect(base, "sw", -15, 25, allHandles, false)).toEqual({
        x: 85,
        y: 100,
        width: 215,
        height: 125
      });
      expect(computeResizeRect(base, "n", 99, -20, allHandles, false)).toEqual({
        x: 100,
        y: 80,
        width: 200,
        height: 120
      });
      expect(computeResizeRect(base, "s", 99, 20, allHandles, false)).toEqual({
        x: 100,
        y: 100,
        width: 200,
        height: 120
      });
      expect(computeResizeRect(base, "w", 50, 99, allHandles, false)).toEqual({
        x: 150,
        y: 100,
        width: 150,
        height: 100
      });
      expect(computeResizeRect(base, "e", 50, 99, allHandles, false)).toEqual({
        x: 100,
        y: 100,
        width: 250,
        height: 100
      });
    });

    it("clamps minimum width on west handle while anchoring right edge", () => {
      const rect = computeResizeRect(base, "w", 500, 0, allHandles, false);
      expect(rect).toEqual({ x: 260, y: 100, width: 40, height: 100 });
    });

    it("locks aspect ratio for keepAspect: true and keepAspect: 'shift'", () => {
      const locked: ItemResizeConfig = { ...allHandles, keepAspect: true };
      const r1 = computeResizeRect(base, "se", 100, 10, locked, false);
      expect(r1.width).toBeCloseTo(300, 5);
      expect(r1.height).toBeCloseTo(150, 5);
      expect(r1.width / r1.height).toBeCloseTo(2, 5);

      const shiftLocked: ItemResizeConfig = { ...allHandles, keepAspect: "shift" };
      const unlocked = computeResizeRect(base, "se", 100, 10, shiftLocked, false);
      expect(unlocked).toEqual({ x: 100, y: 100, width: 300, height: 110 });
      const withShift = computeResizeRect(base, "se", 100, 10, shiftLocked, true);
      expect(withShift.width / withShift.height).toBeCloseTo(2, 5);
    });

    it("enforces axis restriction and coordinate limits", () => {
      const xOnly: ItemResizeConfig = { ...allHandles, axis: "x" };
      expect(computeResizeRect(base, "se", 40, 80, xOnly, false)).toEqual({
        x: 100,
        y: 100,
        width: 240,
        height: 100
      });

      const yOnly: ItemResizeConfig = { ...allHandles, axis: "y" };
      expect(computeResizeRect(base, "nw", -40, -30, yOnly, false)).toEqual({
        x: 100,
        y: 70,
        width: 200,
        height: 130
      });

      const clamped = computeResizeRect(base, "nw", -200, -200, allHandles, false, {
        minCoordinate: 50,
        maxCoordinate: 500
      });
      expect(clamped.x).toBe(50);
      expect(clamped.y).toBe(50);
      expect(clamped.width).toBe(250);
      expect(clamped.height).toBe(150);
    });

    it("preserves keepAspect ratio at minCoordinate and maxCoordinate bounds on corner and side handles (ASTRA-16)", () => {
      const rectBase = { x: 0, y: 0, width: 100, height: 50 };
      const locked: ItemResizeConfig = {
        handles: ["n", "ne", "e", "se", "s", "sw", "w", "nw"],
        keepAspect: true,
        min: { width: 20, height: 10 },
        max: { width: 500, height: 500 }
      };

      // NW corner clamped by minCoordinate = -10 (right=100, bottom=50 -> x=-10 caps scale at 1.1).
      const nw = computeResizeRect(rectBase, "nw", -40, -40, locked, false, { minCoordinate: -10 });
      expect(nw.x).toBeCloseTo(-10, 6);
      expect(nw.y).toBeCloseTo(-5, 6);
      expect(nw.width).toBeCloseTo(110, 6);
      expect(nw.height).toBeCloseTo(55, 6);
      expect(nw.width / nw.height).toBeCloseTo(2, 6);

      // NE corner clamped by minCoordinate = -10 on north edge (bottom=50 -> y=-10 caps scale at 1.2).
      const ne = computeResizeRect(rectBase, "ne", 80, -40, locked, false, { minCoordinate: -10 });
      expect(ne.x).toBe(0);
      expect(ne.y).toBeCloseTo(-10, 6);
      expect(ne.width).toBeCloseTo(120, 6);
      expect(ne.height).toBeCloseTo(60, 6);
      expect(ne.width / ne.height).toBeCloseTo(2, 6);

      // East side handle (centered Y) clamped by minCoordinate = -10 (centerY=25 -> y=-10 caps scale at 1.4).
      const east = computeResizeRect(rectBase, "e", 100, 0, locked, false, { minCoordinate: -10 });
      expect(east.x).toBe(0);
      expect(east.y).toBeCloseTo(-10, 6);
      expect(east.width).toBeCloseTo(140, 6);
      expect(east.height).toBeCloseTo(70, 6);
      expect(east.width / east.height).toBeCloseTo(2, 6);

      // South side handle (centered X) clamped by minCoordinate = -10 (centerX=50 -> x=-10 caps scale at 1.2).
      const south = computeResizeRect(rectBase, "s", 0, 60, locked, false, { minCoordinate: -10 });
      expect(south.x).toBeCloseTo(-10, 6);
      expect(south.y).toBe(0);
      expect(south.width).toBeCloseTo(120, 6);
      expect(south.height).toBeCloseTo(60, 6);
      expect(south.width / south.height).toBeCloseTo(2, 6);

      // NW shrink clamped by maxCoordinate = 450 (base at 400,400 size 200x100 -> right=600, minScale=0.75).
      const shrinkBase = { x: 400, y: 400, width: 200, height: 100 };
      const nwShrink = computeResizeRect(shrinkBase, "nw", 160, 80, locked, false, {
        maxCoordinate: 450
      });
      expect(nwShrink.x).toBeCloseTo(450, 6);
      expect(nwShrink.y).toBeCloseTo(425, 6);
      expect(nwShrink.width).toBeCloseTo(150, 6);
      expect(nwShrink.height).toBeCloseTo(75, 6);
      expect(nwShrink.width / nwShrink.height).toBeCloseTo(2, 6);
    });
  });
});
