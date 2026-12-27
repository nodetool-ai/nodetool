import { describe, expect, it, jest } from "@jest/globals";

import { itemsNamedIn } from "../agentActivity";
import { askAgent, planImages } from "../agentView";
import { createCanvasAgentHandler } from "../canvasAgentBridge";
import { tagAnchors } from "../canvasCapture";
import { boardFacts, changeLines, collectRemarks, remarksSummary } from "../canvasRemarks";
import { pinNoteAt } from "../commands";
import { createCreativeCanvasStore, emptyDocument } from "../CreativeCanvasStore";
import {
  absoluteRect,
  arrowGeometry,
  bestComposerPlace,
  composerPlaces,
  coverCrop,
  intersects,
  pictureRect,
  strokeWordsBox
} from "../layout";
import type { CanvasItem, CanvasRelationship, ImageItem, InkItem, NoteItem } from "../types";

const image = (id: string, x = 0, patch: Partial<ImageItem> = {}): ImageItem => ({
  id, type: "image", x, y: 0, width: 320, height: 180, mediaKey: id, assetId: `asset-${id}`,
  caption: `Shot ${id}`, createdBy: "user", ...patch
});
const note = (id: string, content: string, x = 0, y = 600): NoteItem => ({
  id, type: "note", x, y, width: 220, height: 100, content, createdBy: "user"
});
const ink = (id: string, parentId: string, patch: Partial<InkItem> = {}): InkItem => ({
  id, type: "ink", parentId, x: 32, y: 90, width: 96, height: 45,
  points: [[0, 0], [96, 45]], createdBy: "user", ...patch
});
const arrow = (id: string, source: string, target: string, label?: string): CanvasRelationship => ({
  id, source, target, type: "annotation", label
});

const makeStore = (items: CanvasItem[] = [], relationships: CanvasRelationship[] = []) =>
  createCreativeCanvasStore({ ...emptyDocument("canvas"), items, relationships });
const makeAgent = (store: ReturnType<typeof makeStore>) =>
  createCanvasAgentHandler(store, { fitToItems: jest.fn(), viewportCenter: () => ({ x: 0, y: 0 }) });

describe("item numbers", () => {
  it("stay with an item through undo and redo, and are never reused", () => {
    const store = makeStore([image("a")]);
    expect(store.getState().tags).toEqual({ a: 1 });
    store.getState().addItems([image("b", 400)]);
    store.getState().removeItems(["b"]);
    store.getState().addItems([image("c", 800)]);
    expect(store.getState().tags).toMatchObject({ a: 1, b: 2, c: 3 });
    store.getState().undo();
    store.getState().undo();
    expect(store.getState().items.map((item) => item.id)).toEqual(["a", "b"]);
    expect(store.getState().tags.b).toBe(2);
  });

  it("cover arrows and items written past the store actions", () => {
    const store = makeStore([image("a"), image("b", 400)]);
    store.getState().addRelationship(arrow("r", "a", "b"));
    store.setState((state) => ({ items: [...state.items, image("c", 800)] }));
    expect(store.getState().tags).toEqual({ a: 1, b: 2, r: 3, c: 4 });
  });

  it("name items and arrows in the agent's tools", () => {
    const store = makeStore([image("a"), image("b", 400)], [arrow("r", "a", "b")]);
    const agent = makeAgent(store);
    expect(agent.setDecision({ itemIds: ["2"], status: "picked" })).toEqual(["b"]);
    expect(agent.removeItems(["#3"])).toEqual(["r"]);
    expect(store.getState().relationships).toEqual([]);
    expect(() => agent.focus(["9"])).toThrow('No item "9"');
  });

  it("point the cursor, but not when the number is only a word", () => {
    const items = [image("a"), image("b", 400)];
    const tags = { a: 1, b: 2 };
    expect(itemsNamedIn({ target: "2", text: "1" }, items, tags)).toEqual(["b"]);
    expect(itemsNamedIn([["1"]], items, tags)).toEqual(["a"]);
  });
});

describe("remarks", () => {
  const board = () =>
    makeStore(
      [image("ref"), image("door", 900), note("n", "Light from inside"), note("far", "Other", 4000),
        ink("s1", "door", { text: "warm" }), ink("s2", "door")],
      [arrow("r1", "n", "door", "fix this"), arrow("r2", "ref", "door", "color")]
    );

  it("give the agent the note at the other end of an arrow", () => {
    const store = board();
    store.getState().setSelection(["door"]);
    const state = makeAgent(store).getState("selection");
    expect(state.items.find((item) => item.id === "n")?.content).toBe("Light from inside");
    expect(state.items.find((item) => item.id === "s1")).toMatchObject({ content: "warm", tag: 5 });
    expect(state.items.some((item) => item.id === "far")).toBe(false);
  });

  it("come with the request in words", () => {
    const store = board();
    const state = store.getState();
    const facts = boardFacts(state, {
      selectedIds: ["door"], region: null, roles: { door: "subject" }, previous: null
    }).join("\n");
    expect(facts).toContain('2: image "Shot door", asset_id asset-door, role subject');
    expect(facts).toContain('note 3: "Light from inside"');
    expect(facts).toContain('stroke 5 on 2 (10-40% across, 50-75% down): "warm"');
    expect(facts).toContain("strokes on 2 without words: 1");
    expect(facts).toContain('arrow 8 from 1 to 2: "color"');
    expect(facts).not.toContain("Other");
    expect(remarksSummary(collectRemarks(state, ["door"]))).toBe("1 note, 2 strokes, 2 arrows");
  });

  it("list what changed since the last request", () => {
    const store = board();
    const before = store.getState();
    store.getState().updateItem("n", { content: "Colder" } as Partial<CanvasItem>);
    store.getState().setPositions({ ref: { x: 50, y: 0 } });
    store.getState().addItems([image("mine", 2000), image("agent", 2400, { createdBy: "agent" })]);
    store.getState().removeItems(["far"]);
    expect(changeLines(before, store.getState())).toEqual([
      "added: 9", "edited: 3", "moved: 1", "removed: 4"
    ]);
  });
});

describe("pinned notes", () => {
  it("keep the spot when the picture is resized, and leave with it", () => {
    const store = makeStore([image("a")]);
    const id = pinNoteAt(store, "a", { x: 80, y: 90 });
    const pinned = store.getState().items.find((item) => item.id === id);
    expect(pinned).toMatchObject({ parentId: "a", pin: { x: 0.25, y: 0.5 } });
    expect(store.getState().editingId).toBe(id);
    store.getState().removeItems(["a"]);
    expect(store.getState().items).toEqual([]);
  });

  it("do not cover the pictures around it", () => {
    const row = [image("a", 0), image("b", 350), image("c", 700)];
    const store = makeStore(row);
    const id = pinNoteAt(store, "b", { x: 500, y: 90 });
    const { items } = store.getState();
    const rect = absoluteRect(items.find((item) => item.id === id)!, items);
    expect(row.some((item) => intersects(rect, item))).toBe(false);
  });
});

describe("pinned notes and arrows", () => {
  it("does not land on an arrow that leads to the picture", () => {
    const store = makeStore(
      [image("a"), note("n", "Light from inside", 40, 400)],
      [arrow("r", "n", "a", "fix this")]
    );
    const id = pinNoteAt(store, "a", { x: 150, y: 150 });
    const { items } = store.getState();
    const rect = absoluteRect(items.find((item) => item.id === id)!, items);
    const { label } = arrowGeometry(items[1], items[0]);
    expect(intersects(rect, { ...label, width: 1, height: 1 })).toBe(false);
    expect(intersects(rect, items[0])).toBe(false);
  });
});

describe("words on strokes", () => {
  const parent = image("a");

  it("stay on the marked picture near its right edge", () => {
    const stroke = ink("s", "a", { x: 220, y: 60, text: "less crouched" });
    const words = strokeWordsBox(stroke, [parent, stroke]);
    expect(words.side).toBe("left");
    expect(stroke.x + words.x).toBeGreaterThanOrEqual(0);
  });

  it("do not move when a later stroke is drawn, and the later words make room", () => {
    const first = ink("s1", "a", { x: 0, y: 60, width: 60, height: 40, text: "more water" });
    const second = ink("s2", "a", { x: 230, y: 60, width: 60, height: 40, text: "sit up" });
    const alone = strokeWordsBox(first, [parent, first]);
    expect(strokeWordsBox(first, [parent, first, second])).toEqual(alone);
    const a = { ...alone, x: alone.x + first.x, y: alone.y + first.y };
    const words = strokeWordsBox(second, [parent, first, second]);
    expect(intersects({ ...words, x: words.x + second.x, y: words.y + second.y }, a)).toBe(false);
  });

  it("are placed quickly on a picture full of strokes", () => {
    const strokes = Array.from({ length: 200 }, (_, i) =>
      ink(`s${i}`, "a", { x: (i * 13) % 280, y: (i * 7) % 150, width: 20, height: 20, text: "x" })
    );
    const started = performance.now();
    strokeWordsBox(strokes[199], [parent, ...strokes]);
    expect(performance.now() - started).toBeLessThan(200);
  });
});

describe("the composer", () => {
  const frame = { width: 1500, height: 900 };
  const size = { width: 440, height: 260 };
  const target = { x: 715, y: 142, width: 272, height: 187 };

  it("leaves the notes of the request readable", () => {
    const remarks = [
      { x: 590, y: 346, width: 187, height: 58 },
      { x: 716, y: 440, width: 204, height: 75 }
    ];
    const space = { target, remarks, others: [], size, frame };
    const place = composerPlaces(space)[bestComposerPlace(space)];
    expect([target, ...remarks].some((rect) => intersects(place, rect))).toBe(false);
  });

  it("stays in the window when the picture is at its edge", () => {
    const space = { target: { ...target, x: 1300, y: 760 }, remarks: [], others: [], size, frame };
    for (const place of composerPlaces(space)) {
      expect(place.x + place.width).toBeLessThanOrEqual(frame.width);
      expect(place.y + place.height).toBeLessThanOrEqual(frame.height);
    }
  });
});

describe("the picture for the agent", () => {
  it("crops a wide still like the screen does, without a stretch", () => {
    expect(coverCrop({ width: 1000, height: 500 }, { width: 100, height: 100 })).toEqual({
      x: 250, y: 0, width: 500, height: 500
    });
  });

  it("knows that a storyboard shot shows its still above a caption", () => {
    const shot: CanvasItem = {
      id: "s", type: "storyboard-shot", storyboardId: "b", shotId: "1", stripId: "p",
      x: 0, y: 0, width: 196, height: 156, createdBy: "user"
    };
    expect(pictureRect(shot)).toEqual({ x: 1, y: 1, width: 194, height: 108 });
  });

  it("adds a close view only when the view does not show the selection well", () => {
    const store = makeStore([image("a")]);
    store.getState().setFrame({ width: 1600, height: 900, dark: true });
    store.getState().setSelection(["a"]);
    expect(planImages(store.getState()).map(({ item }) => item?.id ?? "view")).toEqual(["view", "a"]);
    store.getState().setViewport({ x: 100, y: 100, zoom: 4 });
    expect(planImages(store.getState()).map(({ item }) => item?.id ?? "view")).toEqual(["view"]);
    store.getState().setViewport({ x: -9000, y: 0, zoom: 4 });
    expect(planImages(store.getState())).toHaveLength(2);
  });

  it("names large items, groups and the selection, and skips silent strokes", () => {
    const store = makeStore([
      image("a"), image("tiny", 400, { width: 20, height: 20 }),
      ink("s1", "a", { text: "warm" }), ink("s2", "a")
    ]);
    const region = { x: 0, y: 0, width: 1000, height: 1000 };
    const names = () => tagAnchors(store.getState(), region, 1).map((anchor) => anchor.id);
    expect(names()).toEqual(["a", "s1"]);
    store.getState().setSelection(["tiny"]);
    expect(names()).toEqual(["a", "tiny", "s1"]);
  });

  it("goes out with the typed text, and the words arrive without a picture too", async () => {
    const store = makeStore([image("a")]);
    store.getState().setSelection(["a"]);
    store.getState().setSendPicture(false);
    askAgent(store, "make 1 warmer");
    const turn = store.getState().agentTurn;
    expect(turn).toMatchObject({ prompt: "make 1 warmer", phase: "sending" });
    const view = await turn!.view!;
    expect(view.images).toEqual([]);
    expect(view.facts).toContain("[Canvas view]");
    expect(view.facts).toContain('1: image "Shot a"');
    expect(store.getState().lastSeen?.items).toHaveLength(1);
  });
});
