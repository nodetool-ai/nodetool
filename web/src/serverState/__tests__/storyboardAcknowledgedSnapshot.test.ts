import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

import {
  clearAcknowledgedStoryboardSnapshot,
  clearAllAcknowledgedStoryboardSnapshots,
  getAcknowledgedStoryboardSnapshot,
  setAcknowledgedStoryboardSnapshot
} from "../storyboardAcknowledgedSnapshot";
import {
  blankStoryboardFields,
  useStoryboardStore,
  type StoryboardBoard
} from "../../editor_host/storyboard/StoryboardStore";

const makeBoard = (id: string, title = "Board"): StoryboardBoard => ({
  ...blankStoryboardFields(),
  id,
  title,
  look_preset_ids: [],
  updatedAt: 0
});

describe("storyboardAcknowledgedSnapshot (F34 / O-FE-4)", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    clearAllAcknowledgedStoryboardSnapshots();
    useStoryboardStore.setState({ boards: {}, serverRevisions: {}, history: {} });
  });

  afterEach(() => {
    clearAllAcknowledgedStoryboardSnapshots();
    jest.useRealTimers();
  });

  it("retains observerless snapshots past 10 minutes until explicitly cleared", () => {
    const board = makeBoard("board-gc", "Long-lived board");
    setAcknowledgedStoryboardSnapshot("board-gc", "rev-1", board);

    // Advance well past TanStack Query's default 5-minute (300_000 ms) gcTime.
    jest.advanceTimersByTime(600_000);
    jest.advanceTimersByTime(60_000);

    expect(getAcknowledgedStoryboardSnapshot("board-gc", "rev-1")).toEqual(board);
    expect(getAcknowledgedStoryboardSnapshot("board-gc", "rev-other")).toBeNull();

    clearAcknowledgedStoryboardSnapshot("board-gc");
    expect(getAcknowledgedStoryboardSnapshot("board-gc", "rev-1")).toBeNull();
  });

  it("clears the snapshot when the board is removed from StoryboardStore", () => {
    const store = useStoryboardStore.getState();
    store.ensureBoard("board-remove");
    const board = makeBoard("board-remove", "Removable");
    store.setServerRevision("board-remove", "rev-1", board);

    jest.advanceTimersByTime(600_000);
    expect(getAcknowledgedStoryboardSnapshot("board-remove", "rev-1")).toEqual(
      board
    );

    store.removeBoard("board-remove");
    expect(getAcknowledgedStoryboardSnapshot("board-remove", "rev-1")).toBeNull();
  });
});
