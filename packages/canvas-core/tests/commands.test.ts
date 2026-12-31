import { describe, expect, it } from "vitest";
import {
  absoluteRect,
  applyCanvasCommand,
  beginCanvasDrag,
  boundsOf,
  emptyDocument,
  hitTestCanvas,
  resolveCanvasDrag,
  strokeGeometry,
  type CanvasCommand,
  type CanvasDocument,
  type CanvasItem,
  type ImageItem
} from "../src/index.js";

const image = (id: string, x: number, y: number): ImageItem => ({
  id, x, y, width: 100, height: 50, type: "image", mediaKey: id, createdBy: "user"
});

function board(...items: CanvasItem[]): CanvasDocument {
  return { ...emptyDocument("test"), items };
}

describe("portable canvas edits", () => {
  it("uses supplied IDs, stable tags and one revision for each group or move", () => {
    const first = board(image("a", 100, 50), image("b", 220, 55), image("far", 900, 0));
    const group: CanvasCommand = { type: "group", ids: ["a", "b"], id: "frame", title: "Ideas" };
    const grouped = applyCanvasCommand(first, group);
    expect(grouped.items[3]).toMatchObject({ type: "frame", title: "Ideas", x: 76, y: -6 });
    expect(grouped.tags).toEqual({ a: 1, b: 2, far: 3, frame: 4 });
    expect(applyCanvasCommand(grouped, group)).toBe(grouped);
    const move: CanvasCommand = { type: "move", ids: ["frame", "a"], dx: 20, dy: -10 };
    const moved = applyCanvasCommand(grouped, move);
    expect(moved.items.map(({ x, y }) => [x, y])).toEqual([[120, 40], [240, 45], [900, 0], [96, -16]]);
    expect(moved.items[2]).toBe(first.items[2]);
    expect(moved.revision).toBe(2);
    expect(first.items).toHaveLength(3);
    expect(first.items[0].x).toBe(100);
    expect(applyCanvasCommand(structuredClone(grouped), structuredClone(move))).toEqual(moved);
  });

  it("keeps every drag relative to its start and honors explicit positions", () => {
    const frame = { id: "frame", type: "frame", x: 5, y: 5, width: 300, height: 200 };
    const child = { ...image("a", 20, 20), version: 3, z: 2 };
    const nested = { ...image("b", 20, 20), parentId: "a" };
    const drag = beginCanvasDrag([frame, child, nested], ["frame"]);
    expect(resolveCanvasDrag(drag, { frame: { x: 10, y: 10 } })).toEqual({
      frame: { x: 10, y: 10 }, a: { x: 25, y: 25 }
    });
    expect(resolveCanvasDrag(structuredClone(drag), { frame: { x: 15, y: 15 } }).a).toEqual({ x: 30, y: 30 });
    expect(resolveCanvasDrag(drag, { frame: { x: 20, y: 20 }, a: { x: 90, y: 90 } }).a).toEqual({ x: 90, y: 90 });
  });

  it("carries named card IDs through a serialized drag", () => {
    const frame = { id: "frame", type: "frame", x: 0, y: 0, width: 300, height: 200 };
    const card = image("__proto__", 20, 20);
    const drag = structuredClone(beginCanvasDrag([frame, card], [frame.id]));
    const positions = resolveCanvasDrag(drag, { frame: { x: 10, y: 5 } });
    expect(structuredClone(positions)).toEqual({
      frame: { x: 10, y: 5 }, [card.id]: { x: 30, y: 25 }
    });
  });

  it("measures large selections without spreading them onto the call stack", () => {
    const selection = Array.from({ length: 150_000 }, (_, x) => ({ x, y: -x, width: 3, height: 7 }));
    expect(boundsOf(selection)).toEqual({ x: 0, y: -149999, width: 150002, height: 150006 });
    expect(boundsOf([])).toBeNull();
  });

  it("places and resizes a card without rewriting the other cards", () => {
    const initial = board(image("a", 0, 0));
    const placed = applyCanvasCommand(initial, { type: "place", item: image("b", 200, 10) });
    const resized = applyCanvasCommand(placed, { type: "resize", id: "b", width: 60, height: 80 });
    expect(resized.items[1]).toMatchObject({ x: 200, y: 10, width: 60, height: 80 });
    expect(resized.items[0]).toBe(initial.items[0]);
    expect(applyCanvasCommand(resized, { type: "resize", id: "b", width: 0, height: 5 })).toBe(resized);
    expect(applyCanvasCommand(resized, { type: "move", ids: ["a"], dx: Infinity, dy: 0 })).toBe(resized);
  });

  it("compares images by left edge and toggles only eligible decisions", () => {
    const initial = board(image("right", 400, 0), { ...image("left", 100, 0), height: 100 });
    const compared = applyCanvasCommand(initial, { type: "compare", id: "frame", ids: ["right", "left"] });
    expect(compared.items[0]).toMatchObject({ type: "frame", title: "Compare" });
    expect(compared.items[1]).toMatchObject({ id: "right", x: 248, height: 100, width: 200 });
    expect(compared.items[2]).toMatchObject({ id: "left", x: 124, height: 100, width: 100 });
    const pick: CanvasCommand = { type: "decision", ids: ["left", "frame"], status: "picked" };
    const picked = applyCanvasCommand(compared, pick);
    expect(picked.items[0]).toBe(compared.items[0]);
    expect(picked.items[2]).toMatchObject({ status: "picked" });
    expect(applyCanvasCommand(picked, pick).items[2]).toMatchObject({ status: "candidate" });
  });

  it("keeps a pinned note local to a nested parent after a move", () => {
    const initial = board(image("a", 10, 10), { ...image("b", 120, 30), parentId: "a" });
    const pinned = applyCanvasCommand(initial, {
      type: "pin", id: "note", parentId: "b", at: { x: 180, y: 65 }, content: "Try blue"
    });
    const note = pinned.items[2];
    expect(note).toMatchObject({ parentId: "b", pin: { x: 0.5, y: 0.5 }, content: "Try blue" });
    const before = absoluteRect(note, pinned.items);
    const moved = applyCanvasCommand(pinned, { type: "move", ids: ["a", "b", "note"], dx: 10, dy: 20 });
    expect(absoluteRect(moved.items[2], moved.items)).toEqual({ ...before, x: before.x + 10, y: before.y + 20 });
  });

  it("records freehand points relative to their stroke and the smallest picture", () => {
    const initial = board(image("a", 10, 10), { ...image("b", 5, 5), width: 30, height: 30, parentId: "a" });
    const marks: [number, number][] = [[19, 20], [23, 16], [25, 30]];
    const ink = applyCanvasCommand(initial, { type: "ink", id: "ink", points: marks, color: "blue" });
    expect(ink.items[2]).toMatchObject({
      x: 4, y: 1, width: 6, height: 14, parentId: "b", color: "blue", points: [[0, 4], [4, 0], [6, 14]]
    });
    const long = Array.from({ length: 150_000 }, (_, i): [number, number] => [i / 10, -5]);
    const geometry = strokeGeometry(long);
    expect(geometry?.height).toBe(1);
    expect(geometry?.points.at(-1)).toEqual([14999.9, 0]);
    expect(strokeGeometry([[0, 0]])).toBeNull();
    expect(strokeGeometry([[NaN, 0], [1, 2]])).toBeNull();
  });

  it("hits pictures before frames and annotates empty space with a single note", () => {
    const initial = board(
      { type: "frame", id: "frame", title: "", x: 0, y: 0, width: 50, height: 50, createdBy: "user" },
      image("a", 10, 10),
      image("b", 120, 10)
    );
    const start = { x: 20, y: 20 };
    expect(hitTestCanvas(initial.items, start, "arrow")?.id).toBe("a");
    const arrow: CanvasCommand = { type: "arrow", id: "link", noteId: "note", start, end: { x: 150, y: 25 } };
    expect(applyCanvasCommand(initial, { ...arrow, end: start })).toBe(initial);
    const linked = applyCanvasCommand(initial, arrow);
    expect(linked.relationships[0]).toMatchObject({ source: "a", target: "b", type: "annotation" });
    expect(linked.items).toHaveLength(3);
    const noted = applyCanvasCommand(initial, { ...arrow, end: { x: 350, y: 400 } });
    expect(noted.items[3]).toMatchObject({ type: "note", id: "note", x: 240, y: 380 });
    expect(noted.relationships[0]).toMatchObject({ source: "a", target: "note" });
    expect(noted.tags).toMatchObject({ note: 4, link: 5 });
    expect(noted.revision).toBe(1);
  });
});
