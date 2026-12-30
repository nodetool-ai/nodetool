import { describe, expect, it } from "vitest";
import {
  beginCanvasDrag,
  hitTestCanvas,
  resolveCanvasDrag
} from "../src/gestures.js";
import { absoluteRects, type CanvasBox } from "../src/layout.js";

describe("beginCanvasDrag carriesContained and absoluteRects", () => {
  it("supports a custom carriesContained predicate", () => {
    const group: CanvasBox = { id: "group", type: "group", x: 0, y: 0, width: 300, height: 200 };
    const frame: CanvasBox = { id: "frame", type: "frame", x: 400, y: 0, width: 300, height: 200 };
    const insideGroup: CanvasBox = { id: "a", type: "note", x: 50, y: 50, width: 80, height: 40 };
    const insideFrame: CanvasBox = { id: "b", type: "note", x: 450, y: 50, width: 80, height: 40 };
    const items = [group, frame, insideGroup, insideFrame];

    // Default carries frames only.
    const defaultDrag = beginCanvasDrag(items, ["group", "frame"]);
    expect(defaultDrag.carried.group).toBeUndefined();
    expect(defaultDrag.carried.frame).toEqual(["b"]);

    // Custom predicate carries "group" only.
    const customDrag = beginCanvasDrag(items, ["group", "frame"], {
      carriesContained: (box) => box.type === "group"
    });
    expect(customDrag.carried.group).toEqual(["a"]);
    expect(customDrag.carried.frame).toBeUndefined();
    expect(resolveCanvasDrag(customDrag, { group: { x: 10, y: 20 }, frame: { x: 410, y: 20 } })).toEqual({
      group: { x: 10, y: 20 },
      frame: { x: 410, y: 20 },
      a: { x: 60, y: 70 }
    });
  });

  it("prevents a smaller custom carrier from carrying a larger custom carrier", () => {
    const big: CanvasBox = { id: "big", type: "zone", x: 0, y: 0, width: 400, height: 400 };
    const small: CanvasBox = { id: "small", type: "zone", x: 150, y: 150, width: 100, height: 100 };
    const carriesContained = (box: CanvasBox) => box.type === "zone";

    expect(beginCanvasDrag([big, small], ["small"], { carriesContained }).carried.small).toEqual([]);
    expect(beginCanvasDrag([big, small], ["big"], { carriesContained }).carried.big).toEqual(["small"]);
  });

  it("resolves nested carrier containment in board-absolute coordinates without carrying ancestors", () => {
    const parent: CanvasBox = { id: "parent", type: "container", x: 500, y: 500, width: 50, height: 50 };
    const nestedFrame: CanvasBox = {
      id: "frame",
      type: "frame",
      parentId: "parent",
      x: -20,
      y: -20,
      width: 300,
      height: 200
    };
    const topLevelInside: CanvasBox = { id: "free", type: "note", x: 550, y: 550, width: 60, height: 40 };
    const topLevelAtLocalCoords: CanvasBox = { id: "local", type: "note", x: 10, y: 10, width: 60, height: 40 };

    const drag = beginCanvasDrag([parent, nestedFrame, topLevelInside, topLevelAtLocalCoords], ["frame"]);
    expect(drag.carried.frame).toEqual(["free"]);
    expect(drag.origins.parent).toBeUndefined();
    expect(drag.origins.local).toBeUndefined();
  });

  it("moves cards carried by a selected nested container when its ancestor is also selected (ASTRA-13)", () => {
    const parent: CanvasBox = { id: "parent", type: "container", x: 500, y: 500, width: 100, height: 100 };
    const nestedFrame: CanvasBox = {
      id: "frame",
      type: "frame",
      parentId: "parent",
      x: -20,
      y: -20,
      width: 300,
      height: 200
    };
    const free: CanvasBox = { id: "free", type: "note", x: 550, y: 550, width: 60, height: 40 };
    const drag = beginCanvasDrag([parent, nestedFrame, free], ["parent", "frame"]);

    expect(drag.ids).toEqual(["parent"]);
    expect(drag.carried.parent).toEqual(["free"]);
    expect(resolveCanvasDrag(drag, { parent: { x: 530, y: 540 } })).toEqual({
      parent: { x: 530, y: 540 },
      free: { x: 580, y: 590 }
    });

    // Also propagates through a carried intermediate ancestor (outer -> mid -> nestedFrame -> card).
    const outer: CanvasBox = { id: "outer", type: "frame", x: 0, y: 0, width: 400, height: 400 };
    const mid: CanvasBox = { id: "mid", type: "note", x: 50, y: 50, width: 80, height: 80 };
    const deepFrame: CanvasBox = {
      id: "deep",
      type: "frame",
      parentId: "mid",
      x: 300,
      y: 0,
      width: 200,
      height: 200
    };
    const carriedByDeep: CanvasBox = { id: "deep-card", type: "note", x: 400, y: 100, width: 50, height: 50 };
    const chainDrag = beginCanvasDrag([outer, mid, deepFrame, carriedByDeep], ["outer", "deep"]);
    expect(chainDrag.ids).toEqual(["outer"]);
    expect(resolveCanvasDrag(chainDrag, { outer: { x: 25, y: 15 } })).toEqual({
      outer: { x: 25, y: 15 },
      mid: { x: 75, y: 65 },
      "deep-card": { x: 425, y: 115 }
    });
  });

  it("excludes locked items from carried sets and direct selection (ASTRA-14)", () => {
    const frame: CanvasBox = { id: "frame", type: "frame", x: 0, y: 0, width: 300, height: 200 };
    const unlocked: CanvasBox = { id: "u", type: "note", x: 40, y: 40, width: 60, height: 40 };
    const locked: CanvasBox = { id: "l", type: "note", x: 140, y: 40, width: 60, height: 40, locked: true };
    const drag = beginCanvasDrag([frame, unlocked, locked], ["frame", "l"]);

    expect(drag.ids).toEqual(["frame"]);
    expect(drag.carried.frame).toEqual(["u"]);
    expect(drag.origins.l).toBeUndefined();
    expect(resolveCanvasDrag(drag, { frame: { x: 20, y: 10 } })).toEqual({
      frame: { x: 20, y: 10 },
      u: { x: 60, y: 50 }
    });
  });
});

describe("hitTestCanvas", () => {
  it("accepts plain CanvasBox[] and optional pre-computed absoluteRects", () => {
    const boxes: CanvasBox[] = [
      { id: "frame", type: "frame", x: 0, y: 0, width: 300, height: 300 },
      { id: "strip", type: "storyboard-strip", x: 10, y: 10, width: 200, height: 150 },
      { id: "shot", type: "storyboard-shot", parentId: "strip", x: 20, y: 30, width: 100, height: 80 },
      { id: "ink", type: "ink", parentId: "shot", x: 10, y: 10, width: 20, height: 20 },
      { id: "take", type: "take", x: 220, y: 20, width: 60, height: 60 },
      { id: "text", type: "text", x: 10, y: 200, width: 100, height: 40 }
    ];
    const rects = absoluteRects(boxes);

    // Hits nested shot in board-absolute coords (30..130, 40..120), ignoring ink and storyboard-strip.
    expect(hitTestCanvas(boxes, { x: 45, y: 55 }, "ink", rects)?.id).toBe("shot");
    expect(hitTestCanvas(boxes, { x: 45, y: 55 }, "arrow")?.id).toBe("shot");

    // Ink hits take, arrow ignores take and falls back to enclosing frame.
    expect(hitTestCanvas(boxes, { x: 240, y: 40 }, "ink", rects)?.id).toBe("take");
    expect(hitTestCanvas(boxes, { x: 240, y: 40 }, "arrow", rects)?.id).toBe("frame");

    // Ink ignores text and frame; arrow hits text.
    expect(hitTestCanvas(boxes, { x: 30, y: 215 }, "ink", rects)).toBeUndefined();
    expect(hitTestCanvas(boxes, { x: 30, y: 215 }, "arrow", rects)?.id).toBe("text");

    // Uses overridden preview rects when supplied.
    const previewRects = new Map(rects);
    previewRects.set("shot", { x: 900, y: 900, width: 100, height: 80 });
    expect(hitTestCanvas(boxes, { x: 950, y: 940 }, "arrow", previewRects)?.id).toBe("shot");
    expect(hitTestCanvas(boxes, { x: 45, y: 55 }, "arrow", previewRects)?.id).toBe("frame");
  });

  it("returns undefined for non-finite points", () => {
    const boxes: CanvasBox[] = [{ id: "a", type: "image", x: 0, y: 0, width: 100, height: 100 }];
    expect(hitTestCanvas(boxes, { x: Number.NaN, y: 50 }, "ink")).toBeUndefined();
    expect(hitTestCanvas(boxes, { x: 50, y: Number.POSITIVE_INFINITY }, "arrow")).toBeUndefined();
  });
});
