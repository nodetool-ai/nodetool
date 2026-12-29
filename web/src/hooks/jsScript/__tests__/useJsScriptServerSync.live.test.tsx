/**
 * @jest-environment jsdom
 *
 * Integration tests for `ASTRA-DOC-WEB-16`: `useJsScriptServerSync` attaches a
 * real `ExtraDocumentLiveSession` (`jsscript`) after initial load, disables
 * competing legacy `jsScripts.update` autosaves while attached, and disposes
 * on final unmount.
 */
import { renderHook, waitFor } from "@testing-library/react";
import { act } from "react";
import { trpc, trpcClient } from "../../../trpc/client";
import {
  emptyJsScriptDocument,
  useJsScriptStore
} from "../../../stores/jsScript/JsScriptStore";
import { getExtraLiveSession } from "../../../stores/extraDocumentLiveSession";
import { useJsScriptServerSync } from "../useJsScriptServerSync";

jest.mock("../../../trpc/client", () => ({
  trpc: { useUtils: jest.fn() },
  trpcClient: {
    jsScripts: {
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

const getQuery = trpcClient.jsScripts.get.query as jest.Mock;
const updateMutate = trpcClient.jsScripts.update.mutate as jest.Mock;
const liveGetSnapshot = (
  trpcClient as unknown as {
    documents: { live: { getSnapshot: { query: jest.Mock } } };
  }
).documents.live.getSnapshot.query;

beforeEach(() => {
  jest.clearAllMocks();
  useJsScriptStore.setState({
    scripts: {},
    serverRevisions: {},
    saveStatus: {},
    lastRun: {},
    lastTest: {},
    running: {},
    history: {},
    liveSessions: {},
    liveHistories: {},
    liveRevisions: {}
  });
  (trpc.useUtils as jest.Mock).mockReturnValue({
    jsScripts: { list: { invalidate: jest.fn() } }
  });
  const doc = emptyJsScriptDocument();
  getQuery.mockResolvedValue({
    id: "js-live-attach",
    name: "Pilot JS",
    document: doc,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "rev-1"
  });
  liveGetSnapshot.mockResolvedValue({
    kind: "jsscript",
    id: "js-live-attach",
    revision: 1,
    document: { ...doc, name: "Pilot JS" },
    history: {
      canUndo: false,
      canRedo: false,
      undoDepth: 0,
      redoDepth: 0
    }
  });
});

describe("useJsScriptServerSync live session lifecycle (ASTRA-DOC-WEB-16)", () => {
  it("attaches one ref-counted live session, disables legacy autosave, and disposes on final unmount", async () => {
    const first = renderHook(() => useJsScriptServerSync("js-live-attach"));
    await waitFor(() => {
      expect(
        useJsScriptStore.getState().liveSessions["js-live-attach"]
      ).toBeDefined();
    });
    const session = useJsScriptStore.getState().liveSessions["js-live-attach"]!;
    await act(async () => {
      await session.ready;
    });
    expect(getExtraLiveSession("jsscript", "js-live-attach")).toBe(session);

    const second = renderHook(() => useJsScriptServerSync("js-live-attach"));
    await waitFor(() => {
      expect(getQuery).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(second.result.current).toBe("ready");
    });
    expect(useJsScriptStore.getState().liveSessions["js-live-attach"]).toBe(
      session
    );

    act(() => {
      useJsScriptStore
        .getState()
        .setDescription("js-live-attach", "Updated description");
    });
    expect(updateMutate).not.toHaveBeenCalled();

    first.unmount();
    expect(session.isDisposed()).toBe(false);

    second.unmount();
    expect(session.isDisposed()).toBe(true);
    expect(
      useJsScriptStore.getState().liveSessions["js-live-attach"]
    ).toBeUndefined();
    expect(getExtraLiveSession("jsscript", "js-live-attach")).toBeUndefined();
  });
});
