import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import type { NodeProps } from "@xyflow/react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { ScriptDocumentSchema } from "@nodetool-ai/protocol/api-schemas/scripts.js";

import mockTheme from "../../../__mocks__/themeMock";
import {
  CreativeCanvasStoreContext,
  createCreativeCanvasStore,
  emptyDocument
} from "../CreativeCanvasStore";
import type { CanvasNode } from "../CanvasNodes";
import { LinkedNodeView } from "../LinkedNodeView";
import {
  buildUpdatedScriptDocument,
  renameLinkedResource
} from "../linkedEdits";
import type { LinkedItem } from "../types";
import { trpc, trpcClient } from "../../../trpc/client";
import { useResolvedMedia } from "../../../hooks/useResolvedMediaUri";
import { useNotificationStore } from "../../../stores/NotificationStore";
import { useWorkspaceTabsStore } from "../../../stores/WorkspaceTabsStore";
import { useStoryboardStore } from "../../../stores/storyboard/StoryboardStore";
import { useScriptStore } from "../../../stores/script/ScriptStore";
import { getActiveSketchInstance } from "../../../stores/sketch/SketchInstance";
import { asMock } from "../../../test-utils/doubles";

jest.mock("@xyflow/react", () => ({
  Handle: () => null,
  NodeResizer: () => null,
  Position: { Top: "top" }
}));

jest.mock("../../../hooks/useResolvedMediaUri", () => ({
  useResolvedMedia: jest.fn()
}));

jest.mock("../../../trpc/client", () => ({
  trpc: {
    useUtils: jest.fn(),
    assets: { get: { useQuery: jest.fn() } },
    scripts: { get: { useQuery: jest.fn() } },
    sketch: { get: { useQuery: jest.fn() } },
    timeline: { get: { useQuery: jest.fn() } },
    storyboards: { get: { useQuery: jest.fn() } },
    workflows: { get: { useQuery: jest.fn() } }
  },
  trpcClient: {
    assets: { update: { mutate: jest.fn() } },
    scripts: {
      get: { query: jest.fn() },
      update: { mutate: jest.fn() }
    },
    storyboards: {
      get: { query: jest.fn() },
      update: { mutate: jest.fn() }
    },
    sketch: { update: { mutate: jest.fn() } },
    timeline: { update: { mutate: jest.fn() } },
    workflows: { update: { mutate: jest.fn() } }
  }
}));

const useUtilsMock = asMock(trpc.useUtils);
const useAssetQueryMock = asMock(trpc.assets.get.useQuery);
const useScriptQueryMock = asMock(trpc.scripts.get.useQuery);
const useResolvedMediaMock = asMock(useResolvedMedia);
const assetUpdateMutate = asMock(trpcClient.assets.update.mutate);
const scriptUpdateMutate = asMock(trpcClient.scripts.update.mutate);
const storyboardUpdateMutate = asMock(trpcClient.storyboards.update.mutate);
const sketchUpdateMutate = asMock(trpcClient.sketch.update.mutate);

const linkedItem = (patch: Partial<LinkedItem>): LinkedItem => ({
  id: "linked-1",
  type: "linked",
  kind: "document",
  refId: "asset-doc-1",
  title: "Notes.md",
  contentType: "text/markdown",
  x: 0,
  y: 0,
  width: 320,
  height: 240,
  createdBy: "user",
  ...patch
});

const renderLinked = (item: LinkedItem, editing = false) => {
  const store = createCreativeCanvasStore({
    ...emptyDocument("canvas-1"),
    items: [item]
  });
  if (editing) {
    store.getState().setEditing(item.id);
  }
  const nodeProps = {
    id: item.id,
    data: { item },
    selected: false
  } as NodeProps<CanvasNode>;
  const view = render(
    <ThemeProvider theme={mockTheme}>
      <CreativeCanvasStoreContext.Provider value={store}>
        <LinkedNodeView {...nodeProps} />
      </CreativeCanvasStoreContext.Provider>
    </ThemeProvider>
  );
  return { store, view, nodeProps };
};

const originalFetch = global.fetch;

const mockFetchResponse = (init: {
  ok: boolean;
  status?: number;
  text?: () => Promise<string>;
}): Response => init as Response;

describe("LinkedNodeView & linkedEdits (O-FE-1, O-FE-2, O-FE-6)", () => {
  let fetchMock: jest.Mock<typeof global.fetch>;

  beforeEach(() => {
    jest.resetAllMocks();
    fetchMock = jest.fn<typeof global.fetch>();
    global.fetch = fetchMock;
    useNotificationStore.setState({ notifications: [] });
    useWorkspaceTabsStore.setState({ tabs: [], activeTabId: null });
    useStoryboardStore.setState({ boards: {}, serverRevisions: {}, history: {} });
    useScriptStore.setState({ scripts: {}, serverRevisions: {}, history: {} });
    getActiveSketchInstance().session.getState().reset();
    useUtilsMock.mockReturnValue({
      scripts: {
        get: {
          setData: jest.fn()
        }
      }
    });
    useResolvedMediaMock.mockReturnValue({
      url: "https://example.test/doc.md",
      thumbUrl: undefined,
      contentType: "text/markdown",
      pending: false
    });
    useAssetQueryMock.mockReturnValue({
      data: {
        id: "asset-doc-1",
        name: "Notes.md",
        content_type: "text/markdown",
        updated_at: "rev-doc-1"
      },
      isLoading: false,
      isError: false,
      error: null,
      refetch: jest.fn()
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  describe("O-FE-1: linked text/document inline editing", () => {
    it("blocks opening/saving on load failure, shows ErrorBanner with Retry, and never overwrites with empty text", async () => {
      fetchMock
        .mockResolvedValueOnce(mockFetchResponse({ ok: false, status: 500 }))
        .mockResolvedValueOnce(
          mockFetchResponse({ ok: true, text: async () => "Loaded text" })
        );

      const item = linkedItem({});
      const { store } = renderLinked(item, true);

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("HTTP 500");
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(store.getState().editingId).toBeNull();
      expect(assetUpdateMutate).not.toHaveBeenCalled();

      // Clicking Retry re-fetches and loads content.
      await userEvent.click(screen.getByRole("button", { name: /try again/i }));
      await waitFor(() => {
        expect(screen.getByText("Loaded text")).toBeInTheDocument();
      });
    });

    it("sends expected_updated_at on save, advances loadedRevision, and preserves in-progress draft on background updates", async () => {
      fetchMock
        .mockResolvedValueOnce(
          mockFetchResponse({ ok: true, text: async () => "Initial body" })
        )
        .mockResolvedValueOnce(
          mockFetchResponse({ ok: true, text: async () => "Background update" })
        );
      assetUpdateMutate
        .mockResolvedValueOnce({ id: "asset-doc-1", updated_at: "rev-doc-2" })
        .mockResolvedValueOnce({ id: "asset-doc-1", updated_at: "rev-doc-3" });

      const item = linkedItem({});
      const { store, view, nodeProps } = renderLinked(item, false);

      await waitFor(() => {
        expect(screen.getByText("Initial body")).toBeInTheDocument();
      });

      // Enter edit mode and type a draft.
      act(() => {
        store.getState().setEditing(item.id);
      });
      const textarea = await screen.findByRole("textbox");
      expect(textarea).toHaveValue("Initial body");
      fireEvent.change(textarea, { target: { value: "My active draft" } });

      // Simulate a background revision update while the user is actively editing.
      useAssetQueryMock.mockReturnValue({
        data: {
          id: "asset-doc-1",
          name: "Notes.md",
          content_type: "text/markdown",
          updated_at: "rev-bg"
        },
        isLoading: false,
        isError: false,
        error: null,
        refetch: jest.fn()
      });
      view.rerender(
        <ThemeProvider theme={mockTheme}>
          <CreativeCanvasStoreContext.Provider value={store}>
            <LinkedNodeView {...nodeProps} data={{ item: { ...item } }} />
          </CreativeCanvasStoreContext.Provider>
        </ThemeProvider>
      );

      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledTimes(2);
      });
      // In-progress draft must NOT be clobbered by background content.
      expect(screen.getByRole("textbox")).toHaveValue("My active draft");

      // Saving must send the revision the edit started from ("rev-doc-1"), not "rev-bg".
      await userEvent.click(screen.getByRole("button", { name: /save document/i }));
      await waitFor(() => {
        expect(assetUpdateMutate).toHaveBeenCalledWith({
          id: "asset-doc-1",
          data: "My active draft",
          expected_updated_at: "rev-doc-1"
        });
      });

      // Re-opening edit mode uses the returned updated_at ("rev-doc-2") on next save.
      act(() => {
        store.getState().setEditing(item.id);
      });
      const textarea2 = await screen.findByRole("textbox");
      fireEvent.change(textarea2, { target: { value: "Second edit" } });
      await userEvent.click(screen.getByRole("button", { name: /save document/i }));

      await waitFor(() => {
        expect(assetUpdateMutate).toHaveBeenLastCalledWith({
          id: "asset-doc-1",
          data: "Second edit",
          expected_updated_at: "rev-doc-2"
        });
      });
    });

    it("displays save failures visibly in ErrorBanner and preserves draft", async () => {
      fetchMock.mockResolvedValueOnce(
        mockFetchResponse({ ok: true, text: async () => "Start" })
      );
      assetUpdateMutate.mockRejectedValueOnce(
        new Error("Asset was modified since last read")
      );
      const consoleErrorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => undefined);

      try {
        const item = linkedItem({});
        const { store } = renderLinked(item, true);

        const textarea = await screen.findByRole("textbox");
        fireEvent.change(textarea, { target: { value: "Unsaved edit" } });
        await userEvent.click(screen.getByRole("button", { name: /save document/i }));

        const alert = await screen.findByRole("alert");
        expect(alert.textContent).toContain("Asset was modified since last read");
        expect(screen.getByRole("textbox")).toHaveValue("Unsaved edit");
        expect(store.getState().editingId).toBe(item.id);
      } finally {
        consoleErrorSpy.mockRestore();
      }
    });
  });

  describe("O-FE-2: linked script sections[].lines editor", () => {
    const sampleTake = {
      id: "take-1",
      assetId: "audio-1",
      durationMs: 2400,
      words: [],
      textSnapshot: "Welcome back.",
      voiceSnapshot: null,
      createdAt: "2026-01-01T00:00:00.000Z"
    };

    const sampleScriptDoc: ScriptDocumentSchema = {
      cast: [
        { id: "spk-1", name: "Maya" },
        { id: "spk-2", name: "Leo" }
      ],
      sections: [
        {
          id: "sec-1",
          title: "Opening",
          lines: [
            {
              id: "line-a",
              speakerId: "spk-1",
              text: "Welcome back.",
              takes: [sampleTake],
              currentTakeId: "take-1"
            },
            {
              id: "line-b",
              speakerId: "spk-2",
              text: "Good to be here.",
              takes: []
            }
          ]
        },
        {
          id: "sec-2",
          title: "Closing",
          lines: [
            {
              id: "line-c",
              speakerId: "spk-1",
              text: "See you soon.",
              takes: []
            }
          ]
        }
      ]
    };

    it("reads lines from document.sections, displays real counts/content, edits by line ID, and saves strict sections with baseUpdatedAt", async () => {
      useScriptQueryMock.mockReturnValue({
        data: {
          id: "script-1",
          name: "Episode 1",
          document: sampleScriptDoc,
          updatedAt: "script-rev-1"
        },
        isLoading: false,
        isError: false,
        error: null,
        refetch: jest.fn()
      });
      scriptUpdateMutate.mockResolvedValueOnce({
        id: "script-1",
        updatedAt: "script-rev-2"
      });

      const item = linkedItem({
        kind: "script",
        refId: "script-1",
        title: "Episode 1",
        contentType: undefined
      });
      const { store } = renderLinked(item, false);

      expect(screen.getByText("3 lines")).toBeInTheDocument();
      expect(screen.getByText("Maya: Welcome back.")).toBeInTheDocument();
      expect(screen.getByText("Leo: Good to be here.")).toBeInTheDocument();
      expect(screen.getByText("Maya: See you soon.")).toBeInTheDocument();

      // Enter inline editing.
      act(() => {
        store.getState().setEditing(item.id);
      });

      const firstInput = await screen.findByLabelText("Maya line 1");
      // Press Enter on line 1 to insert a new line right after line-a.
      fireEvent.keyDown(firstInput, { key: "Enter" });

      // Edit the newly inserted row and line-b.
      const inputs = screen.getAllByPlaceholderText("Write a line…");
      expect(inputs).toHaveLength(4);
      fireEvent.change(inputs[1], { target: { value: "Inserted line" } });
      fireEvent.change(inputs[2], { target: { value: "Updated Leo line" } });

      await userEvent.click(screen.getByRole("button", { name: /save script/i }));

      await waitFor(() => {
        expect(scriptUpdateMutate).toHaveBeenCalledTimes(1);
      });
      const callArg = scriptUpdateMutate.mock.calls[0][0] as {
        id: string;
        baseUpdatedAt?: string;
        document: ScriptDocumentSchema & { lines?: unknown };
      };
      expect(callArg.id).toBe("script-1");
      expect(callArg.baseUpdatedAt).toBe("script-rev-1");
      expect(callArg.document.lines).toBeUndefined();
      expect(callArg.document.sections).toHaveLength(2);
      expect(callArg.document.sections[0].lines).toHaveLength(3);
      // line-a keeps its voice take.
      expect(callArg.document.sections[0].lines[0]).toMatchObject({
        id: "line-a",
        text: "Welcome back.",
        takes: [sampleTake],
        currentTakeId: "take-1"
      });
      // Inserted line gets a fresh id and empty takes (never inherits line-b's or line-a's takes).
      expect(callArg.document.sections[0].lines[1].id).not.toBe("line-a");
      expect(callArg.document.sections[0].lines[1].id).not.toBe("line-b");
      expect(callArg.document.sections[0].lines[1].text).toBe("Inserted line");
      expect(callArg.document.sections[0].lines[1].takes).toEqual([]);
      // line-b keeps its own id and speakerId even though its index shifted from 1 to 2!
      expect(callArg.document.sections[0].lines[2]).toMatchObject({
        id: "line-b",
        speakerId: "spk-2",
        text: "Updated Leo line",
        takes: []
      });
      // Section 2 stays intact.
      expect(callArg.document.sections[1]).toEqual(sampleScriptDoc.sections[1]);
    });

    it("preserves voice takes strictly by line ID when rows are inserted at index 0 or reordered", () => {
      const takeB = { ...sampleTake, id: "take-b", assetId: "audio-b" };
      const original: ScriptDocumentSchema = {
        cast: [{ id: "spk-1", name: "Maya" }],
        sections: [
          {
            id: "sec-1",
            title: "Act 1",
            lines: [
              {
                id: "line-1",
                speakerId: "spk-1",
                text: "First",
                direction: "calm",
                takes: [sampleTake],
                currentTakeId: "take-1"
              },
              {
                id: "line-2",
                speakerId: "spk-1",
                text: "Second",
                takes: [takeB],
                currentTakeId: "take-b"
              }
            ]
          }
        ]
      };

      const updated = buildUpdatedScriptDocument(original, [
        {
          id: "sec-1",
          title: "Act 1",
          lines: [
            { id: "line-new", speakerId: null, text: "Brand new intro" },
            { id: "line-2", speakerId: "spk-1", text: "Second moved up" },
            { id: "line-1", speakerId: "spk-1", text: "First moved down" }
          ]
        }
      ]);

      expect(updated.sections[0].lines[0]).toEqual({
        id: "line-new",
        speakerId: null,
        text: "Brand new intro",
        takes: []
      });
      expect(updated.sections[0].lines[1]).toMatchObject({
        id: "line-2",
        text: "Second moved up",
        takes: [takeB],
        currentTakeId: "take-b"
      });
      expect(updated.sections[0].lines[2]).toMatchObject({
        id: "line-1",
        text: "First moved down",
        direction: "calm",
        takes: [sampleTake],
        currentTakeId: "take-1"
      });
    });

    it("displays script save errors visibly in ErrorBanner", async () => {
      useScriptQueryMock.mockReturnValue({
        data: {
          id: "script-1",
          name: "Episode 1",
          document: sampleScriptDoc,
          updatedAt: "script-rev-1"
        },
        isLoading: false,
        isError: false,
        error: null,
        refetch: jest.fn()
      });
      scriptUpdateMutate.mockRejectedValueOnce(new Error("Script conflict"));
      const consoleErrorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => undefined);

      try {
        const item = linkedItem({
          kind: "script",
          refId: "script-1",
          title: "Episode 1",
          contentType: undefined
        });
        renderLinked(item, true);

        await screen.findByLabelText("Maya line 1");
        await userEvent.click(screen.getByRole("button", { name: /save script/i }));

        const alert = await screen.findByRole("alert");
        expect(alert.textContent).toContain("Script conflict");
      } finally {
        consoleErrorSpy.mockRestore();
      }
    });

    it("preserves an open script draft when a background refetch fails while data is loaded, but blocks editing on initial load failure (O-FE-2a)", async () => {
      const refetchMock = jest.fn();
      useScriptQueryMock.mockReturnValue({
        data: undefined,
        isLoading: false,
        isError: true,
        error: new Error("Initial script load failed"),
        refetch: refetchMock
      });

      const item = linkedItem({
        kind: "script",
        refId: "script-1",
        title: "Episode 1",
        contentType: undefined
      });
      const initialFail = renderLinked(item, true);
      const loadAlert = await screen.findByRole("alert");
      expect(loadAlert.textContent).toContain("Initial script load failed");
      expect(initialFail.store.getState().editingId).toBeNull();
      initialFail.view.unmount();

      const loadedScript = {
        id: "script-1",
        projectId: "proj-1",
        name: "Episode 1",
        document: sampleScriptDoc,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "script-rev-1"
      };
      useScriptQueryMock.mockReturnValue({
        data: loadedScript,
        isLoading: false,
        isError: false,
        error: null,
        refetch: refetchMock
      });

      const { store, view, nodeProps } = renderLinked(item, false);
      act(() => {
        store.getState().setEditing(item.id);
      });

      const firstInput = await screen.findByLabelText("Maya line 1");
      fireEvent.change(firstInput, {
        target: { value: "Draft surviving background refetch error" }
      });

      // Background refetch fails while TanStack Query retains existing `data`.
      useScriptQueryMock.mockReturnValue({
        data: loadedScript,
        isLoading: false,
        isError: true,
        error: new Error("Transient refetch error"),
        refetch: refetchMock
      });
      view.rerender(
        <ThemeProvider theme={mockTheme}>
          <CreativeCanvasStoreContext.Provider value={store}>
            <LinkedNodeView {...nodeProps} data={{ item: { ...item } }} />
          </CreativeCanvasStoreContext.Provider>
        </ThemeProvider>
      );

      // Editor must stay open, draft must stay intact, and load ErrorBanner must not replace it.
      expect(store.getState().editingId).toBe(item.id);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByLabelText("Maya line 1")).toHaveValue(
        "Draft surviving background refetch error"
      );

      // User can still save their draft cleanly.
      scriptUpdateMutate.mockResolvedValueOnce({
        ...loadedScript,
        updatedAt: "script-rev-2"
      });
      await userEvent.click(screen.getByRole("button", { name: /save script/i }));
      await waitFor(() => {
        expect(scriptUpdateMutate).toHaveBeenCalledTimes(1);
      });
      const savedCall = scriptUpdateMutate.mock.calls[0][0] as {
        baseUpdatedAt?: string;
        document: ScriptDocumentSchema;
      };
      expect(savedCall.baseUpdatedAt).toBe("script-rev-1");
      expect(savedCall.document.sections[0].lines[0].text).toBe(
        "Draft surviving background refetch error"
      );
    });

    it("updates the scripts.get query cache before closing the editor so an immediate reopen shows saved lines and never reverts (O-FE-2b)", async () => {
      type CachedScriptEntry = {
        id: string;
        projectId: string;
        name: string;
        document: ScriptDocumentSchema;
        createdAt: string;
        updatedAt: string;
      };
      let cachedScript: CachedScriptEntry = {
        id: "script-1",
        projectId: "proj-1",
        name: "Episode 1",
        document: sampleScriptDoc,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "script-rev-1"
      };
      const listeners = new Set<() => void>();
      const order: string[] = [];

      const setDataMock = jest.fn(
        (
          _input: { id: string },
          next:
            | CachedScriptEntry
            | ((prev: CachedScriptEntry | undefined) => CachedScriptEntry)
        ) => {
          order.push("setData");
          cachedScript = typeof next === "function" ? next(cachedScript) : next;
          for (const listener of listeners) {
            listener();
          }
        }
      );

      useUtilsMock.mockReturnValue({
        scripts: {
          get: {
            setData: setDataMock
          }
        }
      });
      useScriptQueryMock.mockImplementation(() => {
        const data = React.useSyncExternalStore(
          (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
          () => cachedScript
        );
        return {
          data,
          isLoading: false,
          isError: false,
          error: null,
          refetch: jest.fn()
        };
      });

      const firstSavedDoc: ScriptDocumentSchema = {
        ...sampleScriptDoc,
        sections: [
          {
            ...sampleScriptDoc.sections[0],
            lines: [
              {
                ...sampleScriptDoc.sections[0].lines[0],
                text: "First saved line"
              },
              sampleScriptDoc.sections[0].lines[1]
            ]
          },
          sampleScriptDoc.sections[1]
        ]
      };
      scriptUpdateMutate
        .mockResolvedValueOnce({
          ...cachedScript,
          document: firstSavedDoc,
          updatedAt: "script-rev-2"
        })
        .mockResolvedValueOnce({
          ...cachedScript,
          document: {
            ...firstSavedDoc,
            sections: [
              {
                ...firstSavedDoc.sections[0],
                lines: [
                  firstSavedDoc.sections[0].lines[0],
                  {
                    ...firstSavedDoc.sections[0].lines[1],
                    text: "Second saved line"
                  }
                ]
              },
              firstSavedDoc.sections[1]
            ]
          },
          updatedAt: "script-rev-3"
        });

      const item = linkedItem({
        kind: "script",
        refId: "script-1",
        title: "Episode 1",
        contentType: undefined
      });
      const { store } = renderLinked(item, true);
      const unsubscribe = store.subscribe((state, prev) => {
        if (prev.editingId !== null && state.editingId === null) {
          order.push("doneEditing");
        }
      });

      try {
        const line1 = await screen.findByLabelText("Maya line 1");
        fireEvent.change(line1, { target: { value: "First saved line" } });
        await userEvent.click(screen.getByRole("button", { name: /save script/i }));

        await waitFor(() => {
          expect(store.getState().editingId).toBeNull();
        });
        expect(setDataMock).toHaveBeenCalledWith(
          { id: "script-1" },
          expect.objectContaining({
            id: "script-1",
            updatedAt: "script-rev-2",
            document: firstSavedDoc
          })
        );
        expect(order).toEqual(["setData", "doneEditing"]);
        expect(screen.getByText("Maya: First saved line")).toBeInTheDocument();

        // Immediately re-open the editor before any background refetch finishes.
        act(() => {
          store.getState().setEditing(item.id);
        });
        const reopenedLine1 = await screen.findByLabelText("Maya line 1");
        expect(reopenedLine1).toHaveValue("First saved line");

        // Perform a fast second edit and save; line 1 must NOT revert to stale text.
        const reopenedLine2 = screen.getByLabelText("Leo line 2");
        fireEvent.change(reopenedLine2, { target: { value: "Second saved line" } });
        await userEvent.click(screen.getByRole("button", { name: /save script/i }));

        await waitFor(() => {
          expect(scriptUpdateMutate).toHaveBeenCalledTimes(2);
        });
        const secondCall = scriptUpdateMutate.mock.calls[1][0] as {
          baseUpdatedAt?: string;
          document: ScriptDocumentSchema;
        };
        expect(secondCall.baseUpdatedAt).toBe("script-rev-2");
        expect(secondCall.document.sections[0].lines[0].text).toBe(
          "First saved line"
        );
        expect(secondCall.document.sections[0].lines[1].text).toBe(
          "Second saved line"
        );
      } finally {
        unsubscribe();
      }
    });
  });

  describe("O-FE-6: linked resource rename sync & rollback", () => {
    it("routes storyboard and script renames through renameTitledDocument with CAS revision", async () => {
      useStoryboardStore.getState().ensureBoard("sb-1");
      useStoryboardStore.getState().setServerRevision("sb-1", "sb-rev-1");
      useWorkspaceTabsStore.getState().openTab({
        type: "storyboard",
        ref: "sb-1",
        title: "Old Board"
      });
      storyboardUpdateMutate.mockResolvedValueOnce({ updatedAt: "sb-rev-2" });

      await renameLinkedResource(
        linkedItem({ kind: "storyboard", refId: "sb-1", title: "Old Board" }),
        "New Board"
      );

      expect(storyboardUpdateMutate).toHaveBeenCalledWith({
        id: "sb-1",
        name: "New Board",
        baseUpdatedAt: "sb-rev-1"
      });
      expect(useStoryboardStore.getState().serverRevisions["sb-1"]).toBe("sb-rev-2");
      expect(useStoryboardStore.getState().boards["sb-1"]?.title).toBe("New Board");
      expect(
        useWorkspaceTabsStore.getState().tabs.find((t) => t.ref === "sb-1")?.title
      ).toBe("New Board");

      useScriptStore.getState().ensureScript("sc-1");
      useScriptStore.getState().setServerRevision("sc-1", "sc-rev-1");
      useWorkspaceTabsStore.getState().openTab({
        type: "script",
        ref: "sc-1",
        title: "Old Script"
      });
      scriptUpdateMutate.mockResolvedValueOnce({ updatedAt: "sc-rev-2" });

      await renameLinkedResource(
        linkedItem({ kind: "script", refId: "sc-1", title: "Old Script" }),
        "New Script"
      );

      expect(scriptUpdateMutate).toHaveBeenCalledWith({
        id: "sc-1",
        name: "New Script",
        baseUpdatedAt: "sc-rev-1"
      });
      expect(useScriptStore.getState().serverRevisions["sc-1"]).toBe("sc-rev-2");
      expect(useScriptStore.getState().scripts["sc-1"]?.title).toBe("New Script");
      expect(
        useWorkspaceTabsStore.getState().tabs.find((t) => t.ref === "sc-1")?.title
      ).toBe("New Script");
    });

    it("routes linked sketch renames through renameSketchDocument when the sketch is open in the active editor", async () => {
      const instance = getActiveSketchInstance();
      instance.session.getState().setLoadedDocument(
        { id: "sk-1", name: "Old Sketch", updatedAt: "sk-rev-1" },
        "hash-1"
      );
      useWorkspaceTabsStore.getState().openTab({
        type: "sketch",
        ref: "sk-1",
        title: "Old Sketch"
      });
      sketchUpdateMutate.mockResolvedValueOnce({
        id: "sk-1",
        name: "Renamed Sketch",
        updatedAt: "sk-rev-2"
      });

      await renameLinkedResource(
        linkedItem({ kind: "sketch", refId: "sk-1", title: "Old Sketch" }),
        "Renamed Sketch"
      );

      expect(sketchUpdateMutate).toHaveBeenCalledWith({
        id: "sk-1",
        name: "Renamed Sketch",
        baseUpdatedAt: "sk-rev-1"
      });
      expect(instance.session.getState().name).toBe("Renamed Sketch");
      expect(instance.session.getState().baseUpdatedAt).toBe("sk-rev-2");
      expect(
        useWorkspaceTabsStore.getState().tabs.find((t) => t.ref === "sk-1")?.title
      ).toBe("Renamed Sketch");

      // A sketch not loaded in the active editor still renames via trpcClient.sketch.update without touching the active session.
      sketchUpdateMutate.mockResolvedValueOnce({
        id: "sk-2",
        name: "Closed Sketch",
        updatedAt: "sk-other-2"
      });
      await renameLinkedResource(
        linkedItem({ kind: "sketch", refId: "sk-2", title: "Old Closed Sketch" }),
        "Closed Sketch"
      );

      expect(sketchUpdateMutate).toHaveBeenLastCalledWith({
        id: "sk-2",
        name: "Closed Sketch"
      });
      expect(instance.session.getState().name).toBe("Renamed Sketch");
      expect(instance.session.getState().baseUpdatedAt).toBe("sk-rev-2");
    });

    it("updates open workspace tab titles for audio, video, and 3D assets", async () => {
      const tabsStore = useWorkspaceTabsStore.getState();
      tabsStore.openTab({ type: "audio", ref: "aud-1", title: "Old Audio" });
      tabsStore.openTab({ type: "model3d", ref: "mod-1", title: "Old Model" });
      tabsStore.openTab({ type: "document", ref: "asset://vid-1", title: "Old Video" });
      tabsStore.openTab({ type: "timeline", ref: "tl-vid-1", title: "Old Video" });

      assetUpdateMutate
        .mockResolvedValueOnce({ id: "aud-1", content_type: "audio/mpeg", name: "Voice.mp3" })
        .mockResolvedValueOnce({ id: "mod-1", content_type: "model/gltf-binary", name: "Hero.glb" })
        .mockResolvedValueOnce({
          id: "vid-1",
          content_type: "video/mp4",
          name: "Promo.mp4",
          timeline_id: "tl-vid-1"
        });

      await renameLinkedResource(
        linkedItem({ kind: "asset", refId: "aud-1", contentType: "audio/mpeg", title: "Old Audio" }),
        "Voice.mp3"
      );
      await renameLinkedResource(
        linkedItem({ kind: "asset", refId: "mod-1", contentType: "model/gltf-binary", title: "Old Model" }),
        "Hero.glb"
      );
      await renameLinkedResource(
        linkedItem({ kind: "asset", refId: "vid-1", contentType: "video/mp4", title: "Old Video" }),
        "Promo.mp4"
      );

      const tabs = useWorkspaceTabsStore.getState().tabs;
      expect(tabs.find((t) => t.type === "audio" && t.ref === "aud-1")?.title).toBe("Voice.mp3");
      expect(tabs.find((t) => t.type === "model3d" && t.ref === "mod-1")?.title).toBe("Hero.glb");
      expect(tabs.find((t) => t.type === "document" && t.ref === "asset://vid-1")?.title).toBe("Promo.mp4");
      expect(tabs.find((t) => t.type === "timeline" && t.ref === "tl-vid-1")?.title).toBe("Promo.mp4");
    });

    it("reverts optimistic card title and notifies the user when a linked rename fails", async () => {
      fetchMock.mockResolvedValueOnce(
        mockFetchResponse({ ok: true, text: async () => "Hello" })
      );
      assetUpdateMutate.mockRejectedValueOnce(new Error("Permission denied"));
      const consoleErrorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => undefined);

      try {
        const item = linkedItem({ title: "Original.md" });
        useAssetQueryMock.mockReturnValue({
          data: {
            id: "asset-doc-1",
            name: "Original.md",
            content_type: "text/markdown",
            updated_at: "rev-1"
          },
          isLoading: false,
          isError: false,
          error: null,
          refetch: jest.fn()
        });
        const { store } = renderLinked(item, false);

        await waitFor(() => {
          expect(screen.getByText("Hello")).toBeInTheDocument();
        });

        const titleNodes = screen.getAllByText("Original.md");
        await userEvent.dblClick(titleNodes[titleNodes.length - 1]);
        const input = screen.getByLabelText("Rename Document");
        fireEvent.change(input, { target: { value: "Failed.md" } });
        fireEvent.keyDown(input, { key: "Enter" });

        await waitFor(() => {
          expect(useNotificationStore.getState().notifications).toHaveLength(1);
        });
        expect(useNotificationStore.getState().notifications[0]?.content).toContain(
          "Permission denied"
        );
        expect(
          (store.getState().itemsById[item.id] as LinkedItem | undefined)?.title
        ).toBe("Original.md");
      } finally {
        consoleErrorSpy.mockRestore();
      }
    });
  });
});
