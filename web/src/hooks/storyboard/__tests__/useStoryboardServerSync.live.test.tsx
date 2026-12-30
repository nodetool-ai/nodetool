/**
 * @jest-environment jsdom
 *
 * Integration tests for `ASTRA-DOC-WEB-16`: `useStoryboardServerSync` attaches
 * a real `StoryboardLiveSession` after initial load, disables competing legacy
 * `storyboards.update` autosaves while attached, and disposes on unmount.
 */
import { webDocumentFeed } from "../../../editor_host/documentFeed";
import { renderHook, waitFor } from "@testing-library/react";
import { act } from "react";
import { trpc, trpcClient } from "../../../trpc/client";
import { useStoryboardStore } from "../../../editor_host/storyboard/StoryboardStore";
import { useStoryboardServerSync } from "../../../editor_host/storyboard/useStoryboardServerSync";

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
  const apply = jest.mocked(trpcClient.documents.live.applyOp.mutate);
  apply.mockResolvedValue({
    kind: "storyboard",
    id: "board-live-attach",
    baseRevision: 1,
    revision: 2,
    updatedAt: "rev-2",
    replayed: false,
    delta: { kind: "storyboard", meta: { set: { brief: "Updated" }, unset: [] } },
    history: { canUndo: true, canRedo: false, undoDepth: 1, redoDepth: 0, undoLabel: "Edit", redoLabel: "" }
  });
  liveGetSnapshot.mockResolvedValue({
    schemaVersion: 1,
    projectId: "personal:1",
    updatedAt: "rev-1",
    kind: "storyboard",
    id: "board-live-attach",
    revision: 1,
    document: { ...baseBoardDoc, name: "Pilot Board" },
    history: {
      undoLabel: "",
      redoLabel: "",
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
    expect(webDocumentFeed.has("storyboard", "board-live-attach")).toBe(true);

    const second = renderHook(() =>
      useStoryboardServerSync("board-live-attach")
    );
    // A follower reuses the writer and its load, avoiding a stale reload.
    expect(getQuery).toHaveBeenCalledTimes(1);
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
    await waitFor(() => expect(trpcClient.documents.live.applyOp.mutate).toHaveBeenCalledTimes(1));

    first.unmount();
    expect(session.isDisposed()).toBe(false);

    second.unmount();
    await waitFor(() => expect(session.isDisposed()).toBe(true));
    expect(
      useStoryboardStore.getState().liveSessions["board-live-attach"]
    ).toBeUndefined();
    expect(webDocumentFeed.has("storyboard", "board-live-attach")).toBe(false);
  });
});
