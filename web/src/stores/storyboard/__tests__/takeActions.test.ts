/**
 * @jest-environment jsdom
 *
 * Takes: where a note goes, what a pick changes, and what the direction is
 * with and without a language model.
 */

jest.mock("../../../lib/websocket/GlobalWebSocketManager", () => ({
  globalWebSocketManager: {
    ensureConnection: jest.fn().mockResolvedValue(undefined),
    subscribe: jest.fn().mockReturnValue(() => {}),
    send: jest.fn()
  }
}));
const mockModel: { current: { provider: string; id: string } | null } = {
  current: null
};
jest.mock("../../GlobalChatStore", () => ({
  __esModule: true,
  default: { getState: () => ({ selectedModel: mockModel.current }) }
}));
const mockRpc = jest.fn();
jest.mock("../../../lib/websocket/rpcRequest", () => ({
  rpcRequest: (...args: unknown[]) => mockRpc(...args)
}));
jest.mock("../../../editor_host/storyboardTimelineSync", () => ({
  syncShotClipToTimeline: jest.fn().mockResolvedValue(true)
}));

import type { ClipVersion, Shot } from "@nodetool-ai/protocol";
import { useStoryboardStore } from "../../../editor_host/storyboard/StoryboardStore";
import {
  changeTakeNote,
  markTake,
  pickTake,
  writeTakeDirection
} from "../../../editor_host/storyboard/takeActions";
import { syncShotClipToTimeline } from "../../../editor_host/storyboardTimelineSync";

const BOARD = "board-takes";
const target = { boardId: BOARD, shotId: "own" };

const take = (id: string, patch: Partial<ClipVersion> = {}): ClipVersion => ({
  type: "video",
  uri: `asset://${id}`,
  asset_id: id,
  covers: [
    { shot_id: "own", start_seconds: 0, end_seconds: 4 },
    { shot_id: "next", start_seconds: 4, end_seconds: 9 }
  ],
  ...patch
});

const shots = (): Shot[] =>
  useStoryboardStore.getState().getBoard(BOARD)?.shots ?? [];

beforeEach(() => {
  jest.clearAllMocks();
  mockModel.current = null;
  useStoryboardStore.setState({ boards: {}, serverRevisions: {}, history: {} });
  const store = useStoryboardStore.getState();
  store.ensureBoard(BOARD);
  store.upsertShot(BOARD, {
    type: "shot",
    id: "own",
    index: 0,
    action: "a",
    status: "rendered",
    clip: take("t1"),
    clip_versions: [
      take("t1"),
      take("t2", {
        covers: [
          { shot_id: "own", start_seconds: 0, end_seconds: 5 },
          { shot_id: "next", start_seconds: 5, end_seconds: 10 }
        ]
      })
    ]
  });
  store.upsertShot(BOARD, {
    type: "shot",
    id: "next",
    index: 1,
    action: "b",
    status: "rendered",
    covered_by: { shot_id: "own", start_seconds: 4, end_seconds: 9 }
  });
});

describe("markTake", () => {
  it("puts marks of the same moment in one note, and another moment in its own", () => {
    const first = markTake(target, "t1", 2);
    const again = markTake(target, "t1", 2.02, {
      kind: "note",
      x: 0.5,
      y: 0.5,
      text: "here"
    });
    const later = markTake(target, "t1", 3);

    expect(again).toBe(first);
    expect(later).not.toBe(first);
    expect(shots()[0].take_notes).toHaveLength(2);
    expect(shots()[0].take_notes?.[0].marks).toHaveLength(1);
  });
});

describe("pickTake", () => {
  it("puts the take in the film for every shot that plays from it", async () => {
    await pickTake(target, "t2");

    expect(shots()[0].clip?.asset_id).toBe("t2");
    expect(shots()[1].covered_by).toEqual({
      shot_id: "own",
      start_seconds: 5,
      end_seconds: 10
    });
    expect(
      (syncShotClipToTimeline as jest.Mock).mock.calls.map((call) => call[1])
    ).toEqual(["own", "next"]);
    expect(syncShotClipToTimeline).toHaveBeenNthCalledWith(
      1,
      BOARD,
      "own",
      "t2",
      { sourceWindow: { startSeconds: 0, endSeconds: 5 } }
    );
    expect(syncShotClipToTimeline).toHaveBeenNthCalledWith(
      2,
      BOARD,
      "next",
      "t2",
      { sourceWindow: { startSeconds: 5, endSeconds: 10 } }
    );
  });

  it("clears follower coverage and skips former followers when picking a standalone clip (F20)", async () => {
    const store = useStoryboardStore.getState();
    store.appendShotClipVersion(BOARD, "own", {
      type: "video",
      uri: "asset://solo",
      asset_id: "solo",
      duration: 6
    });

    await pickTake(target, "solo");

    expect(shots()[0].clip?.asset_id).toBe("solo");
    expect(shots()[1].covered_by).toBeNull();
    expect(
      (syncShotClipToTimeline as jest.Mock).mock.calls.map((call) => call[1])
    ).toEqual(["own"]);
  });

  it("serializes rapid take picks so stale take A cannot overwrite take B on followers (F22)", async () => {
    const syncMock = syncShotClipToTimeline as jest.Mock;
    let releaseFirstOwner: () => void = () => {};
    const synced: Array<{ shotId: string; assetId: string }> = [];
    syncMock.mockImplementation(
      (_boardId: string, shotId: string, assetId: string) => {
        synced.push({ shotId, assetId });
        if (synced.length === 1) {
          return new Promise<boolean>((resolve) => {
            releaseFirstOwner = () => resolve(true);
          });
        }
        return Promise.resolve(true);
      }
    );

    const pickA = pickTake(target, "t2");
    // While t2's owner sync is still pending, user switches back to t1.
    const pickB = pickTake(target, "t1");
    releaseFirstOwner();
    await Promise.all([pickA, pickB]);

    // t2 must never touch "next" after t1 superseded it, and t1 must sync both
    // shots in order after the in-flight call settles.
    expect(synced).toEqual([
      { shotId: "own", assetId: "t2" },
      { shotId: "own", assetId: "t1" },
      { shotId: "next", assetId: "t1" }
    ]);
  });

  it("drops an intermediate queued pick entirely when superseded before its turn (F22)", async () => {
    const syncMock = syncShotClipToTimeline as jest.Mock;
    let releaseFirstOwner: () => void = () => {};
    const synced: Array<{ shotId: string; assetId: string }> = [];
    syncMock.mockImplementation(
      (_boardId: string, shotId: string, assetId: string) => {
        synced.push({ shotId, assetId });
        if (synced.length === 1) {
          return new Promise<boolean>((resolve) => {
            releaseFirstOwner = () => resolve(true);
          });
        }
        return Promise.resolve(true);
      }
    );

    const pickA = pickTake(target, "t2");
    const pickB = pickTake(target, "t1");
    const pickC = pickTake(target, "t2");
    releaseFirstOwner();
    await Promise.all([pickA, pickB, pickC]);

    // Intermediate pickB ("t1") never runs at all; final pickC ("t2") wins.
    expect(synced).toEqual([
      { shotId: "own", assetId: "t2" },
      { shotId: "own", assetId: "t2" },
      { shotId: "next", assetId: "t2" }
    ]);
  });

  it("passes sourceWindow: null when picking a standalone take with unknown duration after a bounded scene clip (F21)", async () => {
    const store = useStoryboardStore.getState();
    store.appendShotClipVersion(BOARD, "own", {
      type: "video",
      uri: "asset://solo-no-duration",
      asset_id: "solo-no-duration",
      waits_for_pick: true
    });

    await pickTake(target, "solo-no-duration");

    expect(shots()[0].clip?.asset_id).toBe("solo-no-duration");
    expect(shots()[0].clip?.waits_for_pick).toBeUndefined();
    expect(shots()[1].covered_by).toBeNull();
    expect(syncShotClipToTimeline).toHaveBeenCalledTimes(1);
    expect(syncShotClipToTimeline).toHaveBeenCalledWith(
      BOARD,
      "own",
      "solo-no-duration",
      { sourceWindow: null }
    );
  });

  it("does not abort scene follower sync when picking a take on an unrelated shot (F28)", async () => {
    const store = useStoryboardStore.getState();
    store.upsertShot(BOARD, {
      type: "shot",
      id: "s5",
      index: 2,
      action: "unrelated shot",
      status: "rendered",
      clip: { type: "video", uri: "asset://s5-old", asset_id: "s5-old", duration: 4 },
      clip_versions: [
        { type: "video", uri: "asset://s5-old", asset_id: "s5-old", duration: 4 },
        { type: "video", uri: "asset://s5-new", asset_id: "s5-new", duration: 4 }
      ]
    });

    const syncMock = syncShotClipToTimeline as jest.Mock;
    let releaseFirstOwner: () => void = () => {};
    const synced: Array<{ shotId: string; assetId: string }> = [];
    syncMock.mockImplementation(
      (_boardId: string, shotId: string, assetId: string) => {
        synced.push({ shotId, assetId });
        if (synced.length === 1) {
          return new Promise<boolean>((resolve) => {
            releaseFirstOwner = () => resolve(true);
          });
        }
        return Promise.resolve(true);
      }
    );

    const pickScene = pickTake(target, "t2");
    // While "own" sync for scene [own, next] is pending, pick a take on unrelated "s5".
    const pickUnrelated = pickTake({ boardId: BOARD, shotId: "s5" }, "s5-new");
    releaseFirstOwner();
    await Promise.all([pickScene, pickUnrelated]);

    expect(synced).toEqual([
      { shotId: "own", assetId: "t2" },
      { shotId: "next", assetId: "t2" },
      { shotId: "s5", assetId: "s5-new" }
    ]);
  });

  it("supersedes a follower shot when a newer pick directly targets that follower while its owner sync is pending (F28)", async () => {
    const store = useStoryboardStore.getState();
    store.appendShotClipVersion(BOARD, "next", {
      type: "video",
      uri: "asset://next-solo",
      asset_id: "next-solo",
      duration: 5
    });

    const syncMock = syncShotClipToTimeline as jest.Mock;
    let releaseFirstOwner: () => void = () => {};
    const synced: Array<{ shotId: string; assetId: string }> = [];
    syncMock.mockImplementation(
      (_boardId: string, shotId: string, assetId: string) => {
        synced.push({ shotId, assetId });
        if (synced.length === 1) {
          return new Promise<boolean>((resolve) => {
            releaseFirstOwner = () => resolve(true);
          });
        }
        return Promise.resolve(true);
      }
    );

    const pickScene = pickTake(target, "t2");
    const pickFollowerOwn = pickTake(
      { boardId: BOARD, shotId: "next" },
      "next-solo"
    );
    releaseFirstOwner();
    await Promise.all([pickScene, pickFollowerOwn]);

    expect(synced).toEqual([
      { shotId: "own", assetId: "t2" },
      { shotId: "next", assetId: "next-solo" }
    ]);
  });
});

describe("writeTakeDirection", () => {
  const input = {
    prompt: "A kitchen at dawn.",
    clipSeconds: 9,
    pictures: new Map<string, string>()
  };
  const withNote = (): string => {
    const id = markTake(target, "t1", 2);
    changeTakeNote(target, id, { text: "the clock must lie flat" });
    return id;
  };

  it("keeps the creator's words when no model is set", async () => {
    withNote();
    const result = await writeTakeDirection(target, take("t1"), input);
    expect(mockRpc).not.toHaveBeenCalled();
    expect(result.written).toBe(false);
    expect(result.text).toContain("the clock must lie flat");
  });

  it("hands the model the prompt, the words and the marked picture", async () => {
    mockModel.current = { provider: "fake", id: "writer" };
    mockRpc.mockResolvedValue({ text: " The clock lies flat. " });
    const id = withNote();
    const result = await writeTakeDirection(target, take("t1"), {
      ...input,
      pictures: new Map([[id, "data:image/jpeg;base64,MARKED"]])
    });
    expect(result).toEqual({ text: "The clock lies flat.", written: true });
    const sent = JSON.stringify(mockRpc.mock.calls[0]);
    expect(sent).toContain("A kitchen at dawn.");
    expect(sent).toContain("the clock must lie flat");
    expect(sent).toContain("base64,MARKED");
  });

  it("falls back to the creator's words when the model fails", async () => {
    mockModel.current = { provider: "fake", id: "writer" };
    mockRpc.mockRejectedValue(new Error("offline"));
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    withNote();
    const result = await writeTakeDirection(target, take("t1"), input);
    warn.mockRestore();
    expect(result.written).toBe(false);
    expect(result.text).toContain("the clock must lie flat");
  });

  it("asks no model when nothing was noted", async () => {
    mockModel.current = { provider: "fake", id: "writer" };
    const result = await writeTakeDirection(
      target,
      take("t1", {
        take: {
          id: "x",
          from_asset_id: "t0",
          note_ids: [],
          direction: "Slower."
        }
      }),
      input
    );
    expect(mockRpc).not.toHaveBeenCalled();
    expect(result).toEqual({ text: "Slower.", written: true });
  });
});
