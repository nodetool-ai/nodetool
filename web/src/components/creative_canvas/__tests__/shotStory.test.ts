import { describe, expect, it, jest } from "@jest/globals";
import type { Shot } from "@nodetool-ai/protocol";

import { createCreativeCanvasStore, emptyDocument } from "../CreativeCanvasStore";
import { intersects } from "../layout";
import { addClipDraft, startShotStory, storyShotOf } from "../shotStory";
import type { ImageItem } from "../types";

jest.mock("../../../trpc/client", () => ({ trpc: {}, trpcClient: {} }));

const shot = (patch: Partial<Shot> = {}): Shot => ({
  type: "shot",
  id: "s1",
  index: 0,
  slug: "Pier",
  action: "Marta crosses the pier.",
  status: "rendered",
  keyframe: { type: "image", uri: "asset://still-1", asset_id: "still-1" },
  clip: { type: "video", uri: "asset://clip-1", asset_id: "clip-1" },
  ...patch
});

const start = (patch: Partial<Shot> = {}) =>
  startShotStory("board", { shots: [shot(patch)], aspectRatio: "16:9" }, "s1");

describe("startShotStory", () => {
  it("copies the words, the still and the clip, joined from left to right", () => {
    const story = start()!;
    expect(story.items.map((item) => item.type)).toEqual(["text", "image", "take"]);
    const [words, still, take] = story.items;
    expect(still).toMatchObject({ assetId: "still-1" });
    expect(take).toMatchObject({ assetId: "clip-1" });
    expect(words.x).toBeLessThan(still.x);
    expect(still.x).toBeLessThan(take.x);
    expect(story.relationships.map((line) => [line.source, line.target])).toEqual([
      [words.id, still.id],
      [still.id, take.id]
    ]);
  });

  it("has no start without a still", () => {
    expect(start({ keyframe: undefined })).toBeNull();
  });
});

describe("a still made in the story", () => {
  const setup = () => {
    const story = start()!;
    const first = story.items[1] as ImageItem;
    const made: ImageItem = {
      id: "made",
      type: "image",
      x: 1200,
      y: 80,
      width: 260,
      height: 146,
      mediaKey: "",
      assetId: "still-2",
      createdBy: "user"
    };
    const loose: ImageItem = { ...made, id: "loose", x: 3000 };
    const store = createCreativeCanvasStore({
      ...emptyDocument("canvas"),
      items: [...story.items, made, loose],
      relationships: [
        ...story.relationships,
        { id: "line", source: first.id, target: "made", type: "derived_from" }
      ]
    });
    return { store, made };
  };

  it("belongs to the shot it came from, and an unrelated image does not", () => {
    const { store } = setup();
    expect(storyShotOf(store.getState(), "made")).toEqual({
      storyboardId: "board",
      shotId: "s1"
    });
    expect(storyShotOf(store.getState(), "loose")).toBeNull();
  });

  it("gets its own clip card and leaves every earlier card as it was", () => {
    const { store, made } = setup();
    const before = store.getState().items;
    const id = addClipDraft(store, made, "still-2", {
      storyboardId: "board",
      shotId: "s1"
    });
    const items = store.getState().items;
    expect(items.slice(0, before.length)).toEqual(before);
    const card = items.find((item) => item.id === id)!;
    expect(card).toMatchObject({ type: "take", stillAssetId: "still-2" });
    expect(before.some((item) => intersects(item, card))).toBe(false);
    expect(store.getState().relationships.at(-1)).toMatchObject({
      source: "made",
      target: id
    });
  });
});
