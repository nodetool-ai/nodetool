import { describe, expect, it } from "vitest";
import {
  absoluteRect,
  absoluteRects,
  clampCoordinate,
  clampExtent,
  clampGroupDelta,
  GRID_GAP,
  intersects,
  placeGroupBeside,
  placeItemBeside,
  sortPaintOrder,
  type CanvasBox,
  type CoordinateLimits,
  type PaintOrderItem
} from "../src/layout.js";

describe("crowded canvas placement", () => {
  it("finds space after repeated notes at the same insertion point", () => {
    const anchor = { x: -120, y: -84, width: 0, height: 0 };
    const size = { width: 240, height: 168 };
    const notes: CanvasBox[] = [];
    for (let i = 0; i < 130; i++) {
      const box = placeItemBeside(anchor, size, notes);
      expect(notes.find((note) => intersects(box, note, GRID_GAP))).toBeUndefined();
      notes.push({ id: String(i), type: "note", ...box });
    }
  });

  it.each(["right", "below"] as const)("keeps a group clear of a long line of frames (%s)", (direction) => {
    const anchor = { x: 0, y: 0, width: 200, height: 220 };
    const cell = { width: 100, height: 80 };
    const first = placeGroupBeside(anchor, 1, cell, [], direction).frame;
    const dx = direction === "below" ? first.width + 2 * GRID_GAP : 0;
    const dy = direction === "right" ? first.height + 2 * GRID_GAP : 0;
    const frames = Array.from({ length: 1_000 }, (_, i) => ({
      ...first, type: "frame", id: String(i), x: first.x + i * dx, y: first.y + i * dy
    }));
    const distant = { ...first, id: "far", x: first.x + 2_000 * dx, y: first.y + 2_000 * dy };
    const obstacles = [distant, ...frames.reverse()];
    const { frame, cells } = placeGroupBeside(anchor, 1, cell, obstacles, direction);
    expect(obstacles.find((box) => intersects(frame, box, GRID_GAP))).toBeUndefined();
    expect(frame).toMatchObject({ x: first.x + frames.length * dx, y: first.y + frames.length * dy });
    expect(cells[0].x).toBeGreaterThan(frame.x);
    expect(cells[0].y).toBeGreaterThan(frame.y);
  });
});

describe("coordinate clamping and rigid group deltas", () => {
  const limits: CoordinateLimits = {
    minCoordinate: -1_000_000,
    maxCoordinate: 1_000_000,
    minExtent: 1,
    maxExtent: 100_000
  };

  it("clamps coordinates and extents including non-finite values", () => {
    expect(clampCoordinate(500, limits)).toBe(500);
    expect(clampCoordinate(2_000_000, limits)).toBe(1_000_000);
    expect(clampCoordinate(-2_000_000, limits)).toBe(-1_000_000);
    expect(clampCoordinate(Number.NaN, limits)).toBe(0);
    expect(clampCoordinate(Number.NaN, { minCoordinate: 50, maxCoordinate: 100 })).toBe(50);
    expect(clampCoordinate(Number.POSITIVE_INFINITY, limits)).toBe(1_000_000);
    expect(clampCoordinate(Number.NEGATIVE_INFINITY, limits)).toBe(-1_000_000);
    expect(clampCoordinate(42)).toBe(42);

    expect(clampExtent(50, limits)).toBe(50);
    expect(clampExtent(-10, limits)).toBe(1);
    expect(clampExtent(200_000, limits)).toBe(100_000);
    expect(clampExtent(Number.NaN, limits)).toBe(1);
    expect(clampExtent(Number.NaN, { minExtent: 40, maxExtent: 100_000 })).toBe(40);
    expect(clampExtent(Number.POSITIVE_INFINITY, limits)).toBe(100_000);
    expect(clampExtent(Number.NEGATIVE_INFINITY, limits)).toBe(1);
    expect(clampExtent(-5)).toBe(0);
  });

  it("clamps a group delta rigidly without distorting relative offsets", () => {
    const origins = {
      frame: { x: 1_000_000 - 200, y: -1_000_000 + 50 },
      child: { x: 1_000_000 - 40, y: -1_000_000 + 120 }
    };
    const delta = clampGroupDelta(origins, { x: 500, y: -500 }, limits);
    expect(delta).toEqual({ x: 40, y: -50 });
    expect(origins.frame.x + delta.x).toBe(1_000_000 - 160);
    expect(origins.child.x + delta.x).toBe(1_000_000);
    expect(origins.frame.y + delta.y).toBe(-1_000_000);
    expect(origins.child.y + delta.y).toBe(-1_000_000 + 70);

    // Pinned item blocks the entire group along the blocked axis.
    expect(
      clampGroupDelta(
        [
          { x: 1_000_000, y: -1_000_000 },
          { x: 1_000_000 - 100, y: -1_000_000 + 100 }
        ],
        { x: 25, y: -25 },
        limits
      )
    ).toEqual({ x: 0, y: 0 });
  });

  it("handles empty groups, non-finite inputs, oversized spans, and unconstrained limits", () => {
    expect(clampGroupDelta([], { x: 10, y: 20 }, limits)).toEqual({ x: 0, y: 0 });
    expect(clampGroupDelta({}, { x: 10, y: 20 }, limits)).toEqual({ x: 0, y: 0 });
    expect(clampGroupDelta([{ x: 0, y: 0 }], { x: Number.NaN, y: 10 }, limits)).toEqual({ x: 0, y: 0 });
    expect(clampGroupDelta([{ x: 0, y: 0 }], { x: 10, y: Number.POSITIVE_INFINITY }, limits)).toEqual({ x: 0, y: 0 });
    expect(clampGroupDelta([{ x: Number.NaN, y: 0 }], { x: 10, y: 10 }, limits)).toEqual({ x: 0, y: 0 });
    // Group span wider than coordinate bounds yields 0 on that axis.
    expect(
      clampGroupDelta([{ x: -200, y: 0 }, { x: 200, y: 0 }], { x: 50, y: 10 }, {
        minCoordinate: -50,
        maxCoordinate: 50
      })
    ).toEqual({ x: 0, y: 10 });
    expect(clampGroupDelta([{ x: 10, y: 20 }], { x: 500, y: -300 })).toEqual({ x: 500, y: -300 });
  });
});

describe("absoluteRects", () => {
  it("resolves nested parent chains regardless of order and matches absoluteRect", () => {
    const items: CanvasBox[] = [
      { id: "grandchild", parentId: "child", x: 3, y: 4, width: 20, height: 10 },
      { id: "orphan", parentId: "missing", x: 7, y: 8, width: 30, height: 40 },
      { id: "child", parentId: "root", x: 10, y: 20, width: 100, height: 80 },
      { id: "root", x: 100, y: 200, width: 300, height: 250 }
    ];
    const rects = absoluteRects(items);
    for (const item of items) {
      expect(rects.get(item.id)).toEqual(absoluteRect(item, items));
    }
    expect(rects.get("grandchild")).toEqual({ x: 113, y: 224, width: 20, height: 10 });
    expect(rects.get("orphan")).toEqual({ x: 7, y: 8, width: 30, height: 40 });
  });

  it("terminates cleanly on self-parent and multi-node cycles", () => {
    const self: CanvasBox = { id: "self", parentId: "self", x: 30, y: 40, width: 100, height: 80 };
    const a: CanvasBox = { id: "a", parentId: "b", x: 10, y: 20, width: 50, height: 60 };
    const b: CanvasBox = { id: "b", parentId: "a", x: 50, y: 60, width: 70, height: 80 };
    const c: CanvasBox = { id: "c", parentId: "a", x: 5, y: 5, width: 10, height: 10 };

    const rects = absoluteRects([self, a, b, c]);
    expect(rects.get("self")).toEqual({ x: 30, y: 40, width: 100, height: 80 });
    expect(rects.get("a")).toEqual({ x: 60, y: 80, width: 50, height: 60 });
    expect(rects.get("b")).toEqual({ x: 50, y: 60, width: 70, height: 80 });
    expect(rects.get("c")).toEqual({ x: 65, y: 85, width: 10, height: 10 });
  });

  it("handles deep chains iteratively without blowing the call stack", () => {
    const depth = 20_000;
    const chain: CanvasBox[] = Array.from({ length: depth }, (_, i) => ({
      id: `n${i}`,
      ...(i > 0 ? { parentId: `n${i - 1}` } : {}),
      x: 1,
      y: 2,
      width: 10,
      height: 10
    })).reverse();
    const rects = absoluteRects(chain);
    expect(rects.get(`n${depth - 1}`)).toEqual({ x: depth, y: depth * 2, width: 10, height: 10 });
  });
});

describe("sortPaintOrder", () => {
  it("sorts ready items ascending by z and preserves input order on ties", () => {
    const items: PaintOrderItem[] = [
      { id: "a", z: 2 },
      { id: "b" },
      { id: "c", z: 2 },
      { id: "frame", z: -1_000_000 },
      { id: "d", z: 0 },
      { id: "nan", z: Number.NaN }
    ];
    const sorted = sortPaintOrder(items);
    expect(sorted.map((item) => item.id)).toEqual(["frame", "b", "d", "nan", "a", "c"]);
    // Does not mutate input.
    expect(items.map((item) => item.id)).toEqual(["a", "b", "c", "frame", "d", "nan"]);
  });

  it("places parents before descendants regardless of input order or child z", () => {
    const items: PaintOrderItem[] = [
      { id: "grandchild", parentId: "child", z: -10 },
      { id: "child", parentId: "parent", z: 0 },
      { id: "sibling-mid", z: 2 },
      { id: "parent", z: 1 },
      { id: "child-high", parentId: "parent", z: 5 }
    ];
    const sorted = sortPaintOrder(items);
    expect(sorted.map((item) => item.id)).toEqual([
      "parent",
      "child",
      "grandchild",
      "sibling-mid",
      "child-high"
    ]);
  });

  it("emits every item once when handed orphans, self-parents, or parent cycles", () => {
    const items: PaintOrderItem[] = [
      { id: "orphan", parentId: "missing", z: 0 },
      { id: "self", parentId: "self", z: 0 },
      { id: "a", parentId: "b", z: 2 },
      { id: "b", parentId: "a", z: 1 },
      { id: "c", parentId: "a", z: 0 }
    ];
    const sorted = sortPaintOrder(items);
    expect(sorted.map((item) => item.id)).toEqual(["orphan", "self", "b", "a", "c"]);
  });
});
