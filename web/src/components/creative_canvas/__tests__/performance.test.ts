/**
 * Regression checks for creative canvas hot-path performance invariants:
 * - O(1) `itemsById` index stays synchronized across every store mutation
 * - Live drag/resize updates (`setPositions`, `setSize`, `setMeasuredHeight`)
 *   do not bump `structureVersion`, do not allocate on no-op coordinates, and
 *   keep unchanged item references identical for React.memo / structural sharing
 * - Transient hover updates (`setHoveredId`) do not bump `revision` or
 *   `structureVersion` and are excluded from `serializeDocument`
 */

import {
  createCreativeCanvasStore,
  emptyDocument,
  serializeDocument
} from "../CreativeCanvasStore";
import type { ImageItem, StoryboardShotItem, StoryboardStripItem, TextItem } from "../types";

const makeText = (id: string, x: number, y: number): TextItem => ({
  id,
  type: "text",
  x,
  y,
  width: 240,
  height: 40,
  content: `Item ${id}`,
  createdBy: "user"
});

describe("CreativeCanvasStore hot-path performance invariants", () => {
  it("keeps itemsById in sync and avoids structureVersion churn on drag and resize", () => {
    const initial = emptyDocument("board-perf");
    initial.items = Array.from({ length: 50 }, (_, i) => makeText(`item-${i}`, i * 20, i * 10));
    const store = createCreativeCanvasStore(initial);

    const startState = store.getState();
    expect(Object.keys(startState.itemsById)).toHaveLength(50);
    expect(startState.itemsById["item-12"]).toBe(startState.items[12]);

    const initialStructureVersion = startState.structureVersion;
    const unchangedBefore = startState.items[0];
    const movedBefore = startState.items[12];

    // Live drag moves only one item: unchanged items preserve exact identity,
    // itemsById updates the moved entry, and structureVersion stays stable.
    store.getState().setPositions({ "item-12": { x: 999, y: 888 } });
    const afterDrag = store.getState();
    expect(afterDrag.structureVersion).toBe(initialStructureVersion);
    expect(afterDrag.items[0]).toBe(unchangedBefore);
    expect(afterDrag.itemsById["item-0"]).toBe(unchangedBefore);
    expect(afterDrag.items[12]).not.toBe(movedBefore);
    expect(afterDrag.itemsById["item-12"]).toBe(afterDrag.items[12]);
    expect(afterDrag.itemsById["item-12"]).toMatchObject({ x: 999, y: 888 });

    // No-op setPositions must not bump revision or allocate a new items array.
    const revBeforeNoop = afterDrag.revision;
    const itemsBeforeNoop = afterDrag.items;
    store.getState().setPositions({ "item-12": { x: 999, y: 888 } });
    expect(store.getState().revision).toBe(revBeforeNoop);
    expect(store.getState().items).toBe(itemsBeforeNoop);

    // Resize updates itemsById without bumping structureVersion.
    store.getState().setSize("item-12", 420, 90);
    expect(store.getState().structureVersion).toBe(initialStructureVersion);
    expect(store.getState().itemsById["item-12"]).toMatchObject({ width: 420, height: 90 });

    // Measured height updates itemsById without bumping structureVersion or revision.
    const revBeforeMeasure = store.getState().revision;
    store.getState().setMeasuredHeight("item-12", 140);
    expect(store.getState().structureVersion).toBe(initialStructureVersion);
    expect(store.getState().revision).toBe(revBeforeMeasure);
    expect(store.getState().itemsById["item-12"]).toMatchObject({ height: 140 });
  });

  it("keeps transient hover state out of revision, structureVersion, and serialized docs", () => {
    const store = createCreativeCanvasStore(emptyDocument("board-hover"));
    store.getState().addItems([makeText("t1", 0, 0)]);

    const rev = store.getState().revision;
    const sv = store.getState().structureVersion;

    store.getState().setHoveredId("t1");
    expect(store.getState().hoveredId).toBe("t1");
    expect(store.getState().revision).toBe(rev);
    expect(store.getState().structureVersion).toBe(sv);

    // Identical hover id is a no-op for subscribers.
    let notifications = 0;
    const unsub = store.subscribe(() => {
      notifications += 1;
    });
    store.getState().setHoveredId("t1");
    expect(notifications).toBe(0);
    store.getState().setHoveredId(null);
    expect(notifications).toBe(1);
    unsub();

    const serialized = serializeDocument(store.getState()) as unknown as Record<string, unknown>;
    expect(serialized.hoveredId).toBeUndefined();
    expect(serialized.itemsById).toBeUndefined();
    expect(serialized.structureVersion).toBeUndefined();
  });

  it("synchronizes itemsById and structureVersion across add, update, fillSlot, syncStoryboardShots, remove, undo, and redo", () => {
    const store = createCreativeCanvasStore(emptyDocument("board-sync"));
    const strip: StoryboardStripItem = {
      id: "strip-1",
      type: "storyboard-strip",
      storyboardId: "sb-1",
      x: 0,
      y: 0,
      width: 500,
      height: 240,
      createdBy: "user"
    };
    store.getState().addItems([strip]);
    expect(store.getState().itemsById["strip-1"]).toBeDefined();
    const afterAddSv = store.getState().structureVersion;

    const shot: StoryboardShotItem = {
      id: "sbshot:strip-1:shot-1",
      type: "storyboard-shot",
      storyboardId: "sb-1",
      shotId: "shot-1",
      stripId: "strip-1",
      parentId: "strip-1",
      x: 20,
      y: 80,
      width: 196,
      height: 156,
      createdBy: "user"
    };
    store.getState().syncStoryboardShots("strip-1", [shot], { width: 520, height: 260 });
    expect(store.getState().itemsById[shot.id]).toBeDefined();
    expect(store.getState().structureVersion).toBeGreaterThan(afterAddSv);

    store.getState().addItems([
      {
        id: "slot-1",
        type: "slot",
        requestId: "req-1",
        index: 0,
        x: 10,
        y: 10,
        width: 200,
        height: 200,
        createdBy: "user"
      }
    ]);
    const filled: ImageItem = {
      id: "slot-1",
      type: "image",
      x: 10,
      y: 10,
      width: 200,
      height: 200,
      mediaKey: "media-1",
      assetId: "a".repeat(32),
      createdBy: "user"
    };
    store.getState().fillSlot("slot-1", filled);
    expect(store.getState().itemsById["slot-1"]).toBe(filled);

    store.getState().removeItems(["slot-1"]);
    expect(store.getState().itemsById["slot-1"]).toBeUndefined();

    store.getState().undo();
    expect(store.getState().itemsById["slot-1"]).toBe(filled);

    store.getState().redo();
    expect(store.getState().itemsById["slot-1"]).toBeUndefined();

    // Direct store.setState writes keep itemsById, structureVersion, and tags synced.
    const svBeforeDirect = store.getState().structureVersion;
    const extra = makeText("direct-1", 5, 5);
    store.setState((state) => ({ items: [...state.items, extra] }));
    expect(store.getState().itemsById["direct-1"]).toBe(extra);
    expect(store.getState().structureVersion).toBeGreaterThan(svBeforeDirect);
    expect(store.getState().tags["direct-1"]).toBeDefined();
  });
});
