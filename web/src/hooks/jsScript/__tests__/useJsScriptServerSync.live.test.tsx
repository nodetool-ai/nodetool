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
import { useConflictStore } from "../../../stores/ConflictStore";
import { useDocumentDraftStore } from "../../../stores/DocumentDraftStore";
import { tabId } from "../../../stores/WorkspaceTabsStore";
import * as extraLiveSessionModule from "../../../stores/extraDocumentLiveSession";
import { getExtraLiveSession } from "../../../stores/extraDocumentLiveSession";
import { flushJsScriptSave } from "../jsScriptSaveRegistry";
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

  it("ASTRA-WEB-ST-4: preserves buffered edits as dirty and persists them on flush when live WASM init fails", async () => {
    let rejectCore: (error: Error) => void = () => undefined;
    const realCreate = extraLiveSessionModule.createExtraDocumentLiveSession;
    const createSpy = jest
      .spyOn(extraLiveSessionModule, "createExtraDocumentLiveSession")
      .mockImplementation((options) =>
        realCreate({
          ...options,
          loadExtraCore: () =>
            new Promise((_resolve, reject) => {
              rejectCore = reject;
            })
        })
      );

    updateMutate.mockResolvedValue({
      id: "js-live-attach",
      name: "Pilot JS",
      document: { ...emptyJsScriptDocument(), code: "console.log('edited');" },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "rev-2"
    });

    const rendered = renderHook(() => useJsScriptServerSync("js-live-attach"));
    await waitFor(() => {
      expect(
        useJsScriptStore.getState().liveSessions["js-live-attach"]
      ).toBeDefined();
    });
    const session = useJsScriptStore.getState().liveSessions["js-live-attach"]!;
    expect(session.isReady()).toBe(false);

    // User edits code while live session initialization is still pending.
    act(() => {
      useJsScriptStore
        .getState()
        .setCode("js-live-attach", "console.log('edited');");
    });
    expect(
      useJsScriptStore.getState().scripts["js-live-attach"]?.document.code
    ).toBe("console.log('edited');");

    // WASM load fails -> session disposes and detaches, falling back to legacy save.
    await act(async () => {
      rejectCore(new Error("WASM load failed"));
      await session.ready.catch(() => undefined);
    });

    expect(
      useJsScriptStore.getState().liveSessions["js-live-attach"]
    ).toBeUndefined();
    expect(useJsScriptStore.getState().saveStatus["js-live-attach"]).toBe(
      "unsaved"
    );

    // Explicit flush must actually persist the buffered edit rather than returning clean.
    const flushResult = await flushJsScriptSave("js-live-attach");
    expect(flushResult).toEqual({ ok: true, updatedAt: "rev-2" });
    expect(updateMutate).toHaveBeenCalledTimes(1);
    expect(updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "js-live-attach",
        baseUpdatedAt: "rev-1",
        document: expect.objectContaining({ code: "console.log('edited');" })
      })
    );

    rendered.unmount();
    createSpy.mockRestore();
  });

  it("ASTRA-WEB-ST-4: flush called while live init is pending falls back to legacy save if init fails", async () => {
    let rejectCore: (error: Error) => void = () => undefined;
    const realCreate = extraLiveSessionModule.createExtraDocumentLiveSession;
    const createSpy = jest
      .spyOn(extraLiveSessionModule, "createExtraDocumentLiveSession")
      .mockImplementation((options) =>
        realCreate({
          ...options,
          loadExtraCore: () =>
            new Promise((_resolve, reject) => {
              rejectCore = reject;
            })
        })
      );

    updateMutate.mockResolvedValue({
      id: "js-live-attach",
      name: "Pilot JS",
      document: { ...emptyJsScriptDocument(), code: "return 42;" },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "rev-3"
    });

    const rendered = renderHook(() => useJsScriptServerSync("js-live-attach"));
    await waitFor(() => {
      expect(
        useJsScriptStore.getState().liveSessions["js-live-attach"]
      ).toBeDefined();
    });

    act(() => {
      useJsScriptStore.getState().setCode("js-live-attach", "return 42;");
    });

    // Caller triggers flush before WASM init fails.
    const flushPromise = flushJsScriptSave("js-live-attach");
    await act(async () => {
      rejectCore(new Error("WASM load failed"));
      await Promise.resolve();
    });

    const flushResult = await flushPromise;
    expect(flushResult).toEqual({ ok: true, updatedAt: "rev-3" });
    expect(updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "js-live-attach",
        document: expect.objectContaining({ code: "return 42;" })
      })
    );

    rendered.unmount();
    createSpy.mockRestore();
  });

  it("ASTRA-R2-WEB-3: registers init code conflict in ConflictStore and protects the tab until resolved", async () => {
    useConflictStore.getState().clear("jsscript:js-live-attach");
    useDocumentDraftStore.setState({ dirtyTabs: {}, savingTabs: {}, codeDrafts: {} });
    const jsTabId = tabId("jsscript", "js-live-attach");
    const core = await extraLiveSessionModule.loadExtraWasmModule();

    let releaseCore: (
      mod: Awaited<ReturnType<typeof extraLiveSessionModule.loadExtraWasmModule>>
    ) => void = () => undefined;
    const realCreate = extraLiveSessionModule.createExtraDocumentLiveSession;
    const createSpy = jest
      .spyOn(extraLiveSessionModule, "createExtraDocumentLiveSession")
      .mockImplementation((options) =>
        realCreate({
          ...options,
          loadExtraCore: () =>
            new Promise((resolve) => {
              releaseCore = resolve;
            })
        })
      );

    getQuery.mockResolvedValueOnce({
      id: "js-live-attach",
      name: "Pilot JS",
      document: { ...emptyJsScriptDocument(), code: "a();" },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "rev-1"
    });
    const liveApplyOp = (
      trpcClient as unknown as {
        documents: { live: { applyOp: { mutate: jest.Mock } } };
      }
    ).documents.live.applyOp.mutate;
    liveGetSnapshot.mockResolvedValueOnce({
      kind: "jsscript",
      id: "js-live-attach",
      revision: 4,
      document: {
        ...emptyJsScriptDocument(),
        name: "Pilot JS",
        code: "x();a();"
      },
      history: { canUndo: false, canRedo: false, undoDepth: 0, redoDepth: 0 }
    });
    liveApplyOp.mockImplementation(
      async (req: { op: Record<string, unknown> }) => ({
        revision: 5,
        mutationId: "m-restore",
        delta: {
          kind: "jsscript",
          id: "js-live-attach",
          revision: 5,
          fields: req.op
        },
        history: { canUndo: true, canRedo: false, undoDepth: 1, redoDepth: 0 }
      })
    );

    const rendered = renderHook(() => useJsScriptServerSync("js-live-attach"));
    await waitFor(() => {
      expect(
        useJsScriptStore.getState().liveSessions["js-live-attach"]
      ).toBeDefined();
    });
    const session = useJsScriptStore.getState().liveSessions["js-live-attach"]!;

    // Buffered local code edit while init is pending.
    act(() => {
      useJsScriptStore.getState().setCode("js-live-attach", "a();b();");
    });

    await act(async () => {
      releaseCore(core);
      await session.ready;
    });

    const conflictEntry =
      useConflictStore.getState().byKey["jsscript:js-live-attach"];
    expect(conflictEntry?.conflicts).toHaveLength(1);
    expect(conflictEntry?.conflicts[0]?.external).toBe("a();b();");
    expect(useDocumentDraftStore.getState().dirtyTabs[jsTabId]).toBe(true);
    expect(useJsScriptStore.getState().saveStatus["js-live-attach"]).toBe(
      "unsaved"
    );

    // Accepting restores local code and clears dirty conflict protection.
    act(() => {
      useConflictStore.getState().accept("jsscript:js-live-attach", "code");
    });
    expect(
      useJsScriptStore.getState().scripts["js-live-attach"]?.document.code
    ).toBe("a();b();");
    expect(useDocumentDraftStore.getState().dirtyTabs[jsTabId]).toBe(false);

    rendered.unmount();
    createSpy.mockRestore();
  });
});
