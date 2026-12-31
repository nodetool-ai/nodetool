import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { ClipVersion, Shot } from "@nodetool-ai/protocol";

import {
  createFallbackCreativeCanvasHost,
  registerCreativeCanvasHost
} from "../creativeCanvasHost";
import { createCreativeCanvasStore, emptyDocument } from "../CreativeCanvasStore";
import { intersects } from "../layout";
import { addRenderingTake, describeTake, shownTake, showTakes } from "../takes";
import type { TakeItem } from "../types";
import {
  useStoryboardStore,
  workspaceStoryboardStore
} from "../../../editor_host/storyboard/StoryboardStore";

jest.mock("../../../trpc/client", () => ({ trpc: {}, trpcClient: {} }));

const BOARD = "board-canvas-takes";

const version = (id: string, patch: Partial<ClipVersion> = {}): ClipVersion => ({
  type: "video",
  uri: `asset://${id}`,
  asset_id: id,
  ...patch
});

const second = version("t2", {
  take: {
    id: "take-2",
    from_asset_id: "t1",
    note_ids: [],
    direction: "The clock lies flat."
  }
});

const owner = (versions: ClipVersion[]): Shot => ({
  type: "shot",
  id: "own",
  index: 0,
  action: "a",
  status: "rendered",
  clip: versions[0],
  clip_versions: versions
});

const seed = (versions: ClipVersion[]): void => {
  const store = useStoryboardStore.getState();
  store.ensureBoard(BOARD);
  store.upsertShot(BOARD, owner(versions));
  store.upsertShot(BOARD, {
    type: "shot",
    id: "next",
    index: 1,
    action: "b",
    status: "rendered",
    covered_by: { shot_id: "own", start_seconds: 4, end_seconds: 9 }
  });
};

const newCanvas = () => createCreativeCanvasStore(emptyDocument("canvas-takes"));

const takeItems = (store: ReturnType<typeof newCanvas>): TakeItem[] =>
  store.getState().items.filter((item): item is TakeItem => item.type === "take");

beforeEach(() => {
  registerCreativeCanvasHost(
    createFallbackCreativeCanvasHost({ storyboardStore: workspaceStoryboardStore })
  );
  useStoryboardStore.setState({ boards: {}, serverRevisions: {}, history: {} });
});

describe("showTakes", () => {
  it("adds each take of the covering shot once, joined to the take it came from", () => {
    seed([version("t1"), second]);
    const store = newCanvas();

    const ids = showTakes(store, BOARD, "next");
    expect(showTakes(store, BOARD, "own")).toEqual(ids);

    const cards = takeItems(store);
    expect(cards.map((card) => [card.shotId, card.assetId])).toEqual([
      ["own", "t1"],
      ["own", "t2"]
    ]);
    expect(intersects(cards[0], cards[1])).toBe(false);
    expect(store.getState().relationships).toEqual([
      expect.objectContaining({
        source: cards[0].id,
        target: cards[1].id,
        type: "derived_from"
      })
    ]);
  });
});

describe("a card made before its take is rendered", () => {
  it("shows the take when it lands, and is not added a second time", () => {
    seed([version("t1")]);
    const store = newCanvas();
    showTakes(store, BOARD, "own");
    const id = addRenderingTake(store, takeItems(store)[0], "take-2");
    const card = takeItems(store).find((item) => item.id === id)!;

    expect(shownTake(card, owner([version("t1")]))).toBeNull();
    expect(shownTake(card, owner([version("t1"), second]))).toMatchObject({
      number: 2,
      inFilm: false
    });

    seed([version("t1"), second]);
    expect(showTakes(store, BOARD, "own")).toHaveLength(2);
  });
});

describe("describeTake", () => {
  it("tells the agent the number, the state and the direction", () => {
    seed([version("t1"), second]);
    const store = newCanvas();
    showTakes(store, BOARD, "own");
    const board = useStoryboardStore.getState().getBoard(BOARD);
    const [first, next] = takeItems(store).map((card) => describeTake(card, board));
    expect(first).toContain("video take 1 (in the film)");
    expect(next).toContain("video take 2");
    expect(next).toContain("The clock lies flat.");
  });
});
