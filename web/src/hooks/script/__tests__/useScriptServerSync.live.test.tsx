/**
 * @jest-environment jsdom
 *
 * Integration tests for `ASTRA-DOC-WEB-16`: `useScriptServerSync` attaches a
 * real `ScriptLiveSession` after initial load, disables competing legacy
 * `scripts.update` autosaves while attached, ref-counts multiple mounts of the
 * same scriptId, and disposes on final release.
 */
import { renderHook, waitFor } from "@testing-library/react";
import { act } from "react";
import { trpc, trpcClient } from "../../../trpc/client";
import { useScriptStore } from "../../../stores/script/ScriptStore";
import { getScriptLiveSession } from "../../../stores/script/scriptLiveSession";
import { useScriptServerSync } from "../useScriptServerSync";

jest.mock("../../../trpc/client", () => ({
  trpc: { useUtils: jest.fn() },
  trpcClient: {
    scripts: {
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

const getQuery = trpcClient.scripts.get.query as jest.Mock;
const updateMutate = trpcClient.scripts.update.mutate as jest.Mock;
const liveGetSnapshot = (
  trpcClient as unknown as {
    documents: { live: { getSnapshot: { query: jest.Mock } } };
  }
).documents.live.getSnapshot.query;

beforeEach(() => {
  jest.clearAllMocks();
  useScriptStore.setState({
    scripts: {},
    serverRevisions: {},
    saveStatus: {},
    voicingLineIds: {},
    history: {},
    liveSessions: {},
    liveHistories: {},
    liveRevisions: {}
  });
  (trpc.useUtils as jest.Mock).mockReturnValue({
    scripts: { list: { invalidate: jest.fn() } }
  });
  getQuery.mockResolvedValue({
    id: "script-live-attach",
    name: "Pilot",
    document: { cast: [], sections: [] },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "rev-1"
  });
  liveGetSnapshot.mockResolvedValue({
    kind: "script",
    id: "script-live-attach",
    revision: 1,
    document: { name: "Pilot", cast: [], sections: [] },
    history: {
      canUndo: false,
      canRedo: false,
      undoDepth: 0,
      redoDepth: 0
    }
  });
});

describe("useScriptServerSync live session lifecycle (ASTRA-DOC-WEB-16)", () => {
  it("attaches one ref-counted live session, disables legacy autosave, and disposes on final unmount", async () => {
    const first = renderHook(() => useScriptServerSync("script-live-attach"));
    await waitFor(() => {
      expect(
        useScriptStore.getState().liveSessions["script-live-attach"]
      ).toBeDefined();
    });
    const session = useScriptStore.getState().liveSessions["script-live-attach"]!;
    await act(async () => {
      await session.ready;
    });
    expect(getScriptLiveSession("script-live-attach")).toBe(session);
    expect(session.isDisposed()).toBe(false);

    // Mount a second subscriber for the same scriptId: shares the same session.
    const second = renderHook(() => useScriptServerSync("script-live-attach"));
    expect(useScriptStore.getState().liveSessions["script-live-attach"]).toBe(
      session
    );

    // Editing while attached must NOT trigger legacy `scripts.update`.
    act(() => {
      useScriptStore.getState().setTitle("script-live-attach", "Pilot Updated");
    });
    expect(updateMutate).not.toHaveBeenCalled();

    // Unmounting only the first subscriber keeps the session alive.
    first.unmount();
    expect(session.isDisposed()).toBe(false);

    // Final unmount disposes and detaches the live session (after handover settles).
    second.unmount();
    await waitFor(() => {
      expect(session.isDisposed()).toBe(true);
    });
    expect(
      useScriptStore.getState().liveSessions["script-live-attach"]
    ).toBeUndefined();
    expect(getScriptLiveSession("script-live-attach")).toBeUndefined();
  });
});
