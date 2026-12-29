/**
 * @jest-environment jsdom
 *
 * Integration tests for `ASTRA-DOC-WEB-16`: `useStoryboardServerSync` attaches
 * a real `StoryboardLiveSession` after initial load, disables competing legacy
 * `storyboards.update` autosaves while attached, and disposes on unmount.
 */
import { renderHook, waitFor } from "@testing-library/react";
import { act } from "react";
import { trpc, trpcClient } from "../../../trpc/client";
import { useStoryboardStore } from "../../../stores/storyboard/StoryboardStore";
import { getStoryboardLiveSession } from "../../../stores/storyboard/storyboardLiveSession";
import { useStoryboardServerSync } from "../useStoryboardServerSync";

jest.mock("../../../trpc/client", () => ({
  trpc: { useUtils: jest.fn() },
  trpcClient: {
    storyboards: {
      get: { query: jest.fn() },
      create: { mutate: jest.fn() },
      update: { mutate: jest.fn() }
    },
    documents: {
      live: {
        getSnapshot: { query: jest.fn() },
        getDeltasSince: { query: jest.fn() },
        applyOp: { mutate: jest.fn() },
        applyBatch: { mutate: jest.fn() },
        undo: { mutate: jest.fn() },
        redo: { mutate: jest.fn() },
        checkpoint: { mutate: jest.fn() },
        emitUiHint: { mutate: jest.fn() }
      }
    }
  }
}));

const getQuery = trpcClient.storyboards.get.query as jest.Mock;
const updateMutate = trpcClient.storyboards.update.mutate as jest.Mock;
const liveGetSnapshot = (
  trpcClient as unknown as {
    documents: { live: { getSnapshot: { query: jest.Mock } } };
  }
).documents.live.getSnapshot.query;

const baseBoardDoc = {
  screenplay: null,
  shots: [],
  brief: "Coastal noir",
  style: "35mm",
  entityIds: [],
  aspectRatio: "16:9",
  setupStage: "done",
  genre: "",
  directorModel: null,
  imageModel: null,
  videoModel: null
};

beforeEach(() => {
  jest.clearAllMocks();
  useStoryboardStore.setState({
    boards: {},
    serverRevisions: {},
    history: {},
    liveSessions: {},
    liveHistories: {},
    liveRevisions: {}
  });
  (trpc.useUtils as jest.Mock).mockReturnValue({
    storyboards: { list: { invalidate: jest.fn() } }
  });
  getQuery.mockResolvedValue({
    id: "board-live-attach",
    name: "Pilot Board",
    document: baseBoardDoc,
    timelineId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "rev-1"
  });
  liveGetSnapshot.mockResolvedValue({
    kind: "storyboard",
    id: "board-live-attach",
    revision: 1,
    document: { ...baseBoardDoc, name: "Pilot Board" },
    history: {
      canUndo: false,
      canRedo: false,
      undoDepth: 0,
      redoDepth: 0
    }
  });
});

describe("useStoryboardServerSync live session lifecycle (ASTRA-DOC-WEB-16)", () => {
  it("attaches one ref-counted live session, disables legacy autosave, and disposes on final unmount", async () => {
    const first = renderHook(() =>
      useStoryboardServerSync("board-live-attach")
    );
    await waitFor(() => {
      expect(
        useStoryboardStore.getState().liveSessions["board-live-attach"]
      ).toBeDefined();
    });
    const session =
      useStoryboardStore.getState().liveSessions["board-live-attach"]!;
    await act(async () => {
      await session.ready;
    });
    expect(getStoryboardLiveSession("board-live-attach")).toBe(session);

    const second = renderHook(() =>
      useStoryboardServerSync("board-live-attach")
    );
    await waitFor(() => {
      expect(getQuery).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(second.result.current).toBe("ready");
    });
    expect(
      useStoryboardStore.getState().liveSessions["board-live-attach"]
    ).toBe(session);

    act(() => {
      useStoryboardStore.getState().setBrief("board-live-attach", "Updated");
    });
    expect(updateMutate).not.toHaveBeenCalled();

    first.unmount();
    expect(session.isDisposed()).toBe(false);

    second.unmount();
    expect(session.isDisposed()).toBe(true);
    expect(
      useStoryboardStore.getState().liveSessions["board-live-attach"]
    ).toBeUndefined();
    expect(getStoryboardLiveSession("board-live-attach")).toBeUndefined();
  });
});
