import { beforeEach, describe, expect, it, jest } from "@jest/globals";

import {
  createFallbackCreativeCanvasHost,
  registerCreativeCanvasHost
} from "../creativeCanvasHost";
import { beatsToShots, canMakeStoryboardFromSelection } from "../beatsToShots";
import { makeStoryboardFromSelection } from "../commands";
import { createCreativeCanvasStore, emptyDocument } from "../CreativeCanvasStore";
import { trpcClient } from "../../../trpc/client";
import { queryClient } from "../../../queryClient";
import {
  useStoryboardStore,
  workspaceStoryboardStore
} from "../../../editor_host/storyboard/StoryboardStore";
import { useNotificationStore } from "../../../stores/NotificationStore";
import { asMock } from "../../../test-utils/doubles";
import type {
  CanvasItem,
  CanvasRelationship,
  FrameItem,
  ImageItem,
  InkItem,
  LinkedItem,
  NoteItem,
  StoryboardShotItem,
  StoryboardStripItem,
  TextItem
} from "../types";

jest.mock("../../../trpc/client", () => ({
  trpc: { useUtils: jest.fn() },
  trpcClient: {
    storyboards: {
      get: { query: jest.fn() },
      create: { mutate: jest.fn() },
      update: { mutate: jest.fn() }
    }
  }
}));

const createMutate = asMock(trpcClient.storyboards.create.mutate);

const hex = (ch: string): string => ch.repeat(32);

const card = (
  id: string,
  content: string,
  x: number,
  y = 260,
  patch: Partial<NoteItem> = {}
): NoteItem => ({
  id,
  type: "note",
  x,
  y,
  width: 240,
  height: 120,
  content,
  createdBy: "agent",
  ...patch
});

const text = (
  id: string,
  content: string,
  x: number,
  y = 260,
  patch: Partial<TextItem> = {}
): TextItem => ({
  id,
  type: "text",
  x,
  y,
  width: 240,
  height: 64,
  content,
  createdBy: "user",
  ...patch
});

const image = (
  id: string,
  x: number,
  y = 20,
  patch: Partial<ImageItem> = {}
): ImageItem => ({
  id,
  type: "image",
  x,
  y,
  width: 240,
  height: 160,
  mediaKey: `media-${id}`,
  assetId: hex(id.slice(-1) || "a"),
  createdBy: "user",
  ...patch
});

const frame = (
  id: string,
  title: string,
  x: number,
  y: number,
  width: number,
  height: number
): FrameItem => ({
  id,
  type: "frame",
  title,
  x,
  y,
  width,
  height,
  createdBy: "user"
});

const arrow = (
  id: string,
  source: string,
  target: string,
  type: CanvasRelationship["type"] = "annotation",
  label?: string
): CanvasRelationship => {
  const relationship: CanvasRelationship = {
    id,
    source,
    target,
    type
  };
  if (label) {
    relationship.label = label;
  }
  return relationship;
};

describe("beatsToShots", () => {
  it("orders a horizontal row left to right even with vertical jitter", () => {
    const items: CanvasItem[] = [
      card("b3", "The turn", 640, 290),
      card("b1", "She sits alone", 0, 250),
      card("b2", "The door swings open", 320, 220),
      card("b4", "She stands up", 960, 270)
    ];

    const result = beatsToShots(
      { items, relationships: [], title: "Midnight Laundry" },
      ["b3", "b1", "b2", "b4"]
    );

    expect(result.title).toBe("Midnight Laundry");
    expect(result.shots.map((shot) => shot.action)).toEqual([
      "She sits alone",
      "The door swings open",
      "The turn",
      "She stands up"
    ]);
    expect(result.shots.map((shot) => shot.index)).toEqual([0, 1, 2, 3]);
    expect(result.shots.every((shot) => shot.still === null)).toBe(true);
  });

  it("preserves reading order across a two-row grid of beats", () => {
    const items: CanvasItem[] = [
      card("b4", "Beat 4", 0, 220),
      card("b2", "Beat 2", 284, 0),
      card("b6", "Beat 6", 568, 220),
      card("b1", "Beat 1", 0, 0),
      card("b5", "Beat 5", 284, 220),
      card("b3", "Beat 3", 568, 0)
    ];

    const result = beatsToShots(
      { items, relationships: [] },
      items.map((it) => it.id)
    );

    expect(result.shots.map((shot) => shot.action)).toEqual([
      "Beat 1",
      "Beat 2",
      "Beat 3",
      "Beat 4",
      "Beat 5",
      "Beat 6"
    ]);
  });

  it("pairs stills above cards, leaves missing stills null, prefers picked, and ignores set_aside", () => {
    const c1 = card("c1", "She sits alone", 0, 260);
    const c2 = card("c2", "The door swings open", 300, 260);
    const c3 = card("c3", "Water hits the floor", 600, 260);

    const rejected = image("img-a", 0, 20, { status: "set_aside" });
    const candidate = image("img-b", 300, 20, { status: "candidate" });
    const picked = image("img-c", 310, 40, { status: "picked" });
    const linkedStill: LinkedItem = {
      id: "lnk-d",
      type: "linked",
      kind: "asset",
      refId: hex("d"),
      title: "Spill still",
      contentType: "image/png",
      x: 600,
      y: 20,
      width: 240,
      height: 160,
      createdBy: "user"
    };

    const items: CanvasItem[] = [c1, c2, c3, rejected, candidate, picked, linkedStill];
    const result = beatsToShots(
      { items, relationships: [] },
      items.map((it) => it.id)
    );

    expect(result.shots).toHaveLength(3);
    // Beat 1 only had a set_aside still -> missing still
    expect(result.shots[0].still).toBeNull();
    // Beat 2 had candidate + picked -> picked wins
    expect(result.shots[1].still?.id).toBe("img-c");
    // Beat 3 matched linked image asset
    expect(result.shots[2].still?.id).toBe("lnk-d");
  });

  it("collects pinned notes, ink stroke words, and connected notes onto the matching shot", () => {
    const c1 = card("c1", "She waits", 0, 260);
    const c2 = card("c2", "The door swings open", 300, 260);
    const still2 = image("img-2", 300, 20, { status: "picked" });

    // Pinned note on her face — not in selectedIds, attached via parentId
    const pinned: NoteItem = {
      id: "pin-1",
      type: "note",
      parentId: still2.id,
      pin: { x: 0.4, y: 0.3 },
      x: 260,
      y: 0,
      width: 200,
      height: 72,
      content: "calm for too long",
      createdBy: "user"
    };
    // Ink circle on the empty washer with stroke words
    const stroke: InkItem = {
      id: "ink-1",
      type: "ink",
      parentId: still2.id,
      x: 40,
      y: 50,
      width: 60,
      height: 60,
      points: [[0, 0], [60, 60]],
      text: "this is the villain",
      createdBy: "user"
    };
    // Agent critique note sitting beside Beat 1 with an arrow
    const critique = card("crit-1", "Only says 'and then' — give it a turn", 0, 440, {
      createdBy: "user"
    });

    const items: CanvasItem[] = [c1, c2, still2, pinned, stroke, critique];
    const relationships: CanvasRelationship[] = [
      arrow("r-1", critique.id, c1.id, "annotation")
    ];

    const result = beatsToShots(
      { items, relationships },
      [c1.id, c2.id, still2.id, critique.id]
    );

    expect(result.shots).toHaveLength(2);
    expect(result.shots[0].notes).toBe("Only says 'and then' — give it a turn");
    expect(result.shots[1].action).toBe("The door swings open");
    expect(result.shots[1].still?.id).toBe(still2.id);
    expect(result.shots[1].notes).toBe("calm for too long\nthis is the villain");
  });

  it("treats agent critique notes and card-to-note arrows below the row as remarks", () => {
    const u1 = card("u1", "She sits", 0, 100, { createdBy: "user" });
    const u2 = card("u2", "Then she walks", 300, 100, { createdBy: "user" });
    const u3 = card("u3", "The washer opens", 600, 100, { createdBy: "user" });
    const agentCritique = card("ac", "Only says 'and then'", 300, 300, { createdBy: "agent" });
    const userRemark = card("ur", "keep the room quiet", 600, 300, { createdBy: "user" });

    const items: CanvasItem[] = [u1, u2, u3, agentCritique, userRemark];
    const relationships: CanvasRelationship[] = [
      arrow("r-agent", agentCritique.id, u2.id, "annotation"),
      arrow("r-user", u3.id, userRemark.id, "annotation")
    ];

    const result = beatsToShots(
      { items, relationships },
      items.map((it) => it.id)
    );

    expect(result.shots).toHaveLength(3);
    expect(result.shots[0].notes).toBeUndefined();
    expect(result.shots[1].notes).toBe("Only says 'and then'");
    expect(result.shots[2].notes).toBe("keep the room quiet");
  });

  it("pulls in an arrow-linked reference photo and a picked derived_from still even when only the row is selected", () => {
    const c1 = card("c1", "Hook\n\nEmpty laundromat at 2am.", 0, 260);
    const c2 = card("c2", "The door swings open", 300, 260);
    const c3 = card("c3", "The turn\n\nShe steps toward the spinning drum.", 600, 260);

    const wavePhoto = image("wave", -400, 0);
    const takeA = image("take-a", 600, 500, { status: "candidate" });
    const takeB = image("take-b", 900, 500, { status: "picked" });

    const items: CanvasItem[] = [c1, c2, c3, wavePhoto, takeA, takeB];
    const relationships: CanvasRelationship[] = [
      arrow("r-wave", wavePhoto.id, c2.id, "annotation"),
      arrow("r-a", c3.id, takeA.id, "derived_from"),
      arrow("r-b", c3.id, takeB.id, "derived_from")
    ];

    const result = beatsToShots(
      { items, relationships },
      [c1.id, c2.id, c3.id]
    );

    expect(result.shots).toHaveLength(3);
    expect(result.shots[0]).toMatchObject({
      slug: "Hook",
      action: "Empty laundromat at 2am.",
      still: null
    });
    expect(result.shots[1].still?.id).toBe("wave");
    expect(result.shots[2]).toMatchObject({
      slug: "The turn",
      action: "She steps toward the spinning drum."
    });
    expect(result.shots[2].still?.id).toBe("take-b");
  });

  it("expands a single outer container frame into its contained beats and adopts its title", () => {
    const outer = frame("f-all", "Midnight Laundry Beats", 0, 0, 960, 300);
    const c1 = card("c1", "Hook", 32, 80);
    const c2 = card("c2", "Before", 316, 80);
    const c3 = card("c3", "Turn", 600, 80);

    const result = beatsToShots(
      { items: [outer, c1, c2, c3], relationships: [] },
      [outer.id]
    );

    expect(result.title).toBe("Midnight Laundry Beats");
    expect(result.shots.map((shot) => shot.action)).toEqual(["Hook", "Before", "Turn"]);
  });

  it("turns multiple peer beat frames into one shot per frame", () => {
    const f1 = frame("f1", "Hook", 0, 0, 300, 420);
    const f2 = frame("f2", "The door", 340, 0, 300, 420);
    const c1 = text("c1", "Fluorescent hum in an empty room.", 24, 240);
    const c2 = text("c2", "Washer 4 clicks open by itself.", 364, 240);
    const s2 = image("s2", 364, 60, { status: "picked" });
    const noteInF2 = card("n2", "hold two seconds longer", 364, 340, {
      createdBy: "user",
      height: 60
    });

    const items: CanvasItem[] = [f1, f2, c1, c2, s2, noteInF2];
    const relationships: CanvasRelationship[] = [
      arrow("r1", noteInF2.id, c2.id, "annotation")
    ];

    const result = beatsToShots({ items, relationships }, [f1.id, f2.id]);

    expect(result.shots).toHaveLength(2);
    expect(result.shots[0]).toMatchObject({
      slug: "Hook",
      action: "Fluorescent hum in an empty room.",
      still: null
    });
    expect(result.shots[1]).toMatchObject({
      slug: "The door",
      action: "Washer 4 clicks open by itself.",
      notes: "hold two seconds longer"
    });
    expect(result.shots[1].still?.id).toBe("s2");
  });

  it("handles a stills-only row with a wide board heading and a feedback note", () => {
    const heading = text("h1", "Midnight Laundry", 0, 0, { width: 640, height: 40 });
    const i1 = image("i1", 0, 120, { caption: "Shot 01 · the wave" });
    const i2 = image("i2", 320, 120, { caption: "Shot 02 · the door" });
    const feedback = card("n1", "Light from inside", 320, 380, { createdBy: "user" });

    const items: CanvasItem[] = [heading, i1, i2, feedback];
    const relationships: CanvasRelationship[] = [
      arrow("r1", feedback.id, i2.id, "annotation", "fix this")
    ];

    const result = beatsToShots(
      { items, relationships },
      items.map((it) => it.id)
    );

    expect(result.title).toBe("Midnight Laundry");
    expect(result.shots).toHaveLength(2);
    expect(result.shots[0]).toMatchObject({
      action: "Shot 01 · the wave"
    });
    expect(result.shots[0].still?.id).toBe("i1");
    expect(result.shots[1]).toMatchObject({
      action: "Shot 02 · the door",
      notes: "fix this: Light from inside"
    });
    expect(result.shots[1].still?.id).toBe("i2");
  });

  it("gates Make storyboard visibility in canMakeStoryboardFromSelection", () => {
    const c1 = card("c1", "Beat 1", 0, 0);
    const c2 = card("c2", "Beat 2", 300, 0);
    const outer = frame("f1", "Beats", -20, -60, 600, 220);
    const emptyFrame = frame("f2", "Empty", 800, 0, 300, 200);
    const shotNode: StoryboardShotItem = {
      id: "sbshot:s1:1",
      type: "storyboard-shot",
      storyboardId: "sb-1",
      shotId: "1",
      stripId: "s1",
      parentId: "s1",
      x: 16,
      y: 96,
      width: 196,
      height: 156,
      createdBy: "user"
    };

    const board = { items: [outer, c1, c2, emptyFrame, shotNode], relationships: [] };

    expect(canMakeStoryboardFromSelection(board, [c1.id])).toBe(false);
    expect(canMakeStoryboardFromSelection(board, [c1.id, c2.id])).toBe(true);
    expect(canMakeStoryboardFromSelection(board, [outer.id])).toBe(true);
    expect(canMakeStoryboardFromSelection(board, [emptyFrame.id])).toBe(false);
    expect(canMakeStoryboardFromSelection(board, [shotNode.id])).toBe(false);
  });
});

describe("makeStoryboardFromSelection", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    registerCreativeCanvasHost(
      createFallbackCreativeCanvasHost({ storyboardStore: workspaceStoryboardStore })
    );
    useStoryboardStore.setState({ boards: {}, serverRevisions: {}, history: {} });
    useNotificationStore.setState({ notifications: [] });
    createMutate.mockImplementation(async (input: { id?: string; name: string }) => ({
      id: input.id ?? hex("f"),
      projectId: "proj-1",
      name: input.name,
      document: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "rev-1"
    }));
  });

  it("creates a live storyboard from selected beats and places its strip below the row", async () => {
    const c1 = card("c1", "She sits alone", 0, 240);
    const c2 = card("c2", "The door swings open", 300, 240);
    const s2 = image("s2", 300, 20, { status: "picked", assetId: hex("2") });
    const pin: NoteItem = {
      id: "pin-2",
      type: "note",
      parentId: s2.id,
      pin: { x: 0.5, y: 0.5 },
      x: 260,
      y: 0,
      width: 200,
      height: 72,
      content: "calm for too long",
      createdBy: "user"
    };

    const store = createCreativeCanvasStore({
      ...emptyDocument("canvas-1", "proj-1"),
      title: "Midnight Laundry",
      items: [c1, c2, s2, pin]
    });
    store.getState().setSelection([c1.id, c2.id, s2.id]);
    const invalidateSpy = jest
      .spyOn(queryClient, "invalidateQueries")
      .mockResolvedValue(undefined);

    const created = await makeStoryboardFromSelection(store);

    expect(created).not.toBeNull();
    expect(created?.shotCount).toBe(2);
    expect(createMutate).toHaveBeenCalledTimes(1);

    const board = useStoryboardStore.getState().getBoard(created!.storyboardId);
    expect(board).toBeDefined();
    expect(board?.shots).toHaveLength(2);
    expect(board?.shots[0]).toMatchObject({
      index: 0,
      action: "She sits alone",
      status: "planned"
    });
    expect(board?.shots[1]).toMatchObject({
      index: 1,
      action: "The door swings open",
      notes: "calm for too long",
      status: "keyframe_ready"
    });
    expect(board?.shots[1].keyframe?.asset_id).toBe(hex("2"));
    expect(board?.beats).toHaveLength(2);
    expect(board?.beats?.[1].shot_id).toBe(board?.shots[1].id);
    // Loaded as one initial board: no extra undo entries in StoryboardStore.
    expect(useStoryboardStore.getState().history[created!.storyboardId]).toBeUndefined();

    // Strip placed below the selected row, with child shot nodes and derived_from links.
    const state = store.getState();
    const strip = state.items.find(
      (item): item is StoryboardStripItem =>
        item.type === "storyboard-strip" && item.id === created?.stripId
    );
    expect(strip).toBeDefined();
    expect(strip!.y).toBeGreaterThan(c2.y + c2.height);

    const childShots = state.items.filter(
      (item): item is StoryboardShotItem =>
        item.type === "storyboard-shot" && item.stripId === strip!.id
    );
    expect(childShots).toHaveLength(2);
    expect(
      state.relationships.some(
        (rel) =>
          rel.type === "derived_from" &&
          rel.source === s2.id &&
          rel.target === childShots[1].id
      )
    ).toBe(true);

    // Loose beat cards stay untouched on the wall.
    expect(state.items.find((it) => it.id === c1.id)).toEqual(c1);
    expect(state.items.find((it) => it.id === c2.id)).toEqual(c2);

    invalidateSpy.mockRestore();
  });
});
