import { describe, expect, it } from "@jest/globals";

import {
  GRID_GAP,
  estimateTextHeight,
  intersects,
  placeItemBeside,
  type Rect
} from "../layout";
import { createCreativeCanvasStore, emptyDocument } from "../CreativeCanvasStore";
import { setDecision } from "../commands";
import type { CanvasItem, ImageItem, LinkedItem, NoteItem, StoryboardShotItem, TextItem } from "../types";

describe("creative canvas layout", () => {
  it("places 4 consecutive long text cards and a sticky note with zero overlap", () => {
    const anchor: Rect = { x: 100, y: 100, width: 300, height: 200 };
    const items: CanvasItem[] = [
      {
        id: "img-1",
        type: "image",
        x: anchor.x,
        y: anchor.y,
        width: anchor.width,
        height: anchor.height,
        mediaKey: "k1",
        caption: "Anchor still",
        createdBy: "user"
      }
    ];

    const drafts: Array<{ kind: "text" | "note"; content: string }> = [
      {
        kind: "text",
        content:
          "Scene 01 lighting breakdown.\nKeep the sodium-vapor glow coming from the laundromat glass so the wet pavement catches warm amber highlights.\nAvoid streetlamp spill on the left edge."
      },
      {
        kind: "text",
        content:
          "Shot 02 camera direction.\nHold a medium two-shot at 50mm while she waits by the dryer bank. Let the drum rotation carry the rhythm instead of cutting early."
      },
      {
        kind: "text",
        content:
          "Wardrobe continuity notes.\nKeep the olive wool coat damp at the shoulders and collar across shots 01 through 04.\nCheck the scarf knot before the doorway turn."
      },
      {
        kind: "note",
        content:
          "Agent reminder: keep her face consistent with shot 01 and push the contrast inside the doorway glass."
      }
    ];

    const placed: Rect[] = [];
    for (const [index, draft] of drafts.entries()) {
      const width = draft.kind === "note" ? 260 : 360;
      const height = estimateTextHeight(draft.content, width, draft.kind);
      const rect = placeItemBeside(anchor, { width, height }, items, "right");
      placed.push(rect);
      const created: TextItem | NoteItem =
        draft.kind === "note"
          ? { id: `item-${index}`, type: "note", ...rect, content: draft.content, createdBy: "agent" }
          : { id: `item-${index}`, type: "text", ...rect, content: draft.content, createdBy: "agent" };
      items.push(created);
    }

    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        expect(intersects(placed[i], placed[j])).toBe(false);
        expect(intersects(placed[i], placed[j], GRID_GAP - 1)).toBe(false);
      }
    }
  });

  it("places items at point anchors without extra group offset and avoids overlap", () => {
    const pointAnchor: Rect = { x: 200, y: 150, width: 0, height: 0 };
    const first = placeItemBeside(pointAnchor, { width: 360, height: 120 }, [], "right");
    expect(first.x).toBe(200);
    expect(first.y).toBe(150);

    const existing: TextItem = {
      id: "t1",
      type: "text",
      ...first,
      content: "First card",
      createdBy: "agent"
    };
    const second = placeItemBeside(pointAnchor, { width: 360, height: 120 }, [existing], "right");
    expect(intersects(first, second)).toBe(false);
  });

  it("enforces minimum heights in estimateTextHeight", () => {
    expect(estimateTextHeight("", 360, "text")).toBeGreaterThanOrEqual(48);
    expect(estimateTextHeight("Short", 260, "note")).toBeGreaterThanOrEqual(120);
  });
});

describe("creative canvas store measured height & decisions", () => {
  it("updates measured height silently without pushing history or bumping revision", () => {
    const doc = emptyDocument("board-1");
    const textItem: TextItem = {
      id: "t1",
      type: "text",
      x: 0,
      y: 0,
      width: 360,
      height: 80,
      content: "Hello",
      createdBy: "agent"
    };
    doc.items = [textItem];
    const store = createCreativeCanvasStore(doc);

    store.getState().setMeasuredHeight("t1", 81.4);
    expect(store.getState().items[0].height).toBe(80);
    expect(store.getState().revision).toBe(0);
    expect(store.getState().past).toHaveLength(0);

    store.getState().setMeasuredHeight("t1", 142.3);
    expect(store.getState().items[0].height).toBe(143);
    expect(store.getState().revision).toBe(0);
    expect(store.getState().past).toHaveLength(0);
  });

  it("applies setDecision only to image and linked items, not storyboard-shot", () => {
    const doc = emptyDocument("board-2");
    const imageItem: ImageItem = {
      id: "img-1",
      type: "image",
      x: 0,
      y: 0,
      width: 200,
      height: 150,
      mediaKey: "m1",
      createdBy: "user"
    };
    const linkedItem: LinkedItem = {
      id: "lnk-1",
      type: "linked",
      kind: "asset",
      refId: "asset-1",
      x: 240,
      y: 0,
      width: 200,
      height: 150,
      createdBy: "user"
    };
    const shotItem: StoryboardShotItem = {
      id: "shot-1",
      type: "storyboard-shot",
      storyboardId: "sb-1",
      shotId: "s-1",
      stripId: "strip-1",
      x: 480,
      y: 0,
      width: 200,
      height: 150,
      createdBy: "user"
    };
    doc.items = [imageItem, linkedItem, shotItem];
    const store = createCreativeCanvasStore(doc);

    setDecision(store, ["img-1", "lnk-1", "shot-1"], "picked");

    const updated = store.getState().items;
    expect((updated[0] as ImageItem).status).toBe("picked");
    expect((updated[1] as LinkedItem).status).toBe("picked");
    expect((updated[2] as StoryboardShotItem).status).toBeUndefined();
  });
});
