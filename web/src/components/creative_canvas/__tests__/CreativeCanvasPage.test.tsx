import React from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { StoreApi } from "zustand";

import mockTheme from "../../../__mocks__/themeMock";
import { CanvasDocumentHost } from "../CreativeCanvasPage";
import {
  emptyDocument,
  useCreativeCanvasStoreApi,
  type CreativeCanvasState
} from "../CreativeCanvasStore";
import {
  createServerCanvas,
  loadServerCanvas,
  saveServerCanvas,
  saveServerCanvasCopy
} from "../canvasPersistence";
import { hasCanvasRenamer, renameOpenCanvas } from "../canvasRenameRegistry";
import type { CanvasDocument } from "../types";
import { useNotificationStore } from "../../../stores/NotificationStore";
import { useDocumentDraftStore } from "../../../stores/DocumentDraftStore";
import { tabId } from "../../../stores/WorkspaceTabsStore";
import { asMock } from "../../../test-utils/doubles";

let capturedStore: StoreApi<CreativeCanvasState> | null = null;

jest.mock("@xyflow/react", () => ({
  ReactFlowProvider: ({ children }: { children?: React.ReactNode }) => (
    <>{children}</>
  )
}));

jest.mock("../CreativeCanvas", () => ({
  CreativeCanvas: () => {
    capturedStore = useCreativeCanvasStoreApi();
    return <div data-testid="mock-creative-canvas" />;
  }
}));

jest.mock("../CanvasAgentPanel", () => ({
  __esModule: true,
  default: () => null
}));

jest.mock("../canvasPersistence", () => {
  const actual = jest.requireActual(
    "../canvasPersistence"
  ) as typeof import("../canvasPersistence");
  return {
    ...actual,
    loadServerCanvas: jest.fn(),
    saveServerCanvas: jest.fn(),
    saveServerCanvasCopy: jest.fn(),
    createServerCanvas: jest.fn()
  };
});

const loadServerCanvasMock = asMock(loadServerCanvas);
const saveServerCanvasMock = asMock(saveServerCanvas);
const saveServerCanvasCopyMock = asMock(saveServerCanvasCopy);
const createServerCanvasMock = asMock(createServerCanvas);

const hex = (ch: string): string => ch.repeat(32);

const renderHost = (canvasId = hex("a")) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <CanvasDocumentHost canvasId={canvasId} projectId="proj-1" />
    </ThemeProvider>
  );

describe("CanvasDocumentHost persistence (F1 & F2)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    capturedStore = null;
    useNotificationStore.setState({ notifications: [] });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("serializes unmount flush behind an in-flight save so newer edits commit last (F2)", async () => {
    const canvasId = hex("a");
    loadServerCanvasMock.mockResolvedValue({
      doc: { ...emptyDocument(canvasId, "proj-1"), title: "Rev A" },
      serverUpdatedAt: "rev-A"
    });

    let resolveFirstSave!: (value: string) => void;
    const savedRevisions: Array<{
      title: string;
      expectedUpdatedAt: string | null | undefined;
    }> = [];

    saveServerCanvasMock.mockImplementation(
      (doc: CanvasDocument, expectedUpdatedAt?: string | null) => {
        savedRevisions.push({ title: doc.title, expectedUpdatedAt });
        if (savedRevisions.length === 1) {
          return new Promise<string>((resolve) => {
            resolveFirstSave = resolve;
          });
        }
        return Promise.resolve("rev-C");
      }
    );

    const { unmount } = renderHost(canvasId);

    await waitFor(() => {
      expect(capturedStore).not.toBeNull();
    });

    // Edit 1 -> Rev B, let debounce trigger in-flight save.
    act(() => {
      capturedStore!.getState().setTitle("Rev B");
    });
    act(() => {
      jest.advanceTimersByTime(500);
    });

    expect(saveServerCanvasMock).toHaveBeenCalledTimes(1);
    expect(savedRevisions[0]).toEqual({
      title: "Rev B",
      expectedUpdatedAt: "rev-A"
    });

    // Edit 2 -> Rev C while Rev B save is still in flight, then unmount immediately.
    act(() => {
      capturedStore!.getState().setTitle("Rev C");
    });
    unmount();

    // Must NOT fire Rev C concurrently while Rev B is still in flight!
    expect(saveServerCanvasMock).toHaveBeenCalledTimes(1);

    // Once Rev B finishes with "rev-B", the queue must automatically flush Rev C with "rev-B".
    await act(async () => {
      resolveFirstSave("rev-B");
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(saveServerCanvasMock).toHaveBeenCalledTimes(2);
    expect(savedRevisions[1]).toEqual({
      title: "Rev C",
      expectedUpdatedAt: "rev-B"
    });
  });

  it("handles CAS conflict without overwriting concurrent changes or falsely reporting saved (F1)", async () => {
    const canvasId = hex("b");
    loadServerCanvasMock.mockResolvedValue({
      doc: { ...emptyDocument(canvasId, "proj-1"), title: "Initial" },
      serverUpdatedAt: "rev-A"
    });

    const conflictError = Object.assign(
      new Error("Asset was modified since last read (optimistic concurrency conflict)"),
      { data: { code: "CONFLICT", apiCode: "ALREADY_EXISTS" } }
    );
    saveServerCanvasMock.mockRejectedValueOnce(conflictError);

    renderHost(canvasId);

    await waitFor(() => {
      expect(capturedStore).not.toBeNull();
    });

    act(() => {
      capturedStore!.getState().setTitle("Local Edit 1");
    });
    await act(async () => {
      jest.advanceTimersByTime(500);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(saveServerCanvasMock).toHaveBeenCalledTimes(1);
    expect(capturedStore!.getState().saveStatus).not.toBe("saved");
    expect(capturedStore!.getState().saveStatus).toBe("conflict");
    expect(screen.getByRole("alert")).toBeTruthy();

    // Subsequent edits while conflicted must NOT silently overwrite the server.
    act(() => {
      capturedStore!.getState().setTitle("Local Edit 2");
    });
    await act(async () => {
      jest.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    expect(saveServerCanvasMock).toHaveBeenCalledTimes(1);
    expect(capturedStore!.getState().saveStatus).toBe("conflict");
    expect(createServerCanvasMock).not.toHaveBeenCalled();

    // User can preserve local edits as a copy without losing server edits.
    saveServerCanvasCopyMock.mockResolvedValueOnce({
      id: hex("e"),
      title: "Local Edit 2 (Copy)",
      updatedAt: "rev-copy"
    });
    const saveCopyBtn = screen.getByRole("button", { name: /save as copy/i });
    await act(async () => {
      saveCopyBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(saveServerCanvasCopyMock).toHaveBeenCalledTimes(1);
    expect(saveServerCanvasCopyMock.mock.calls[0][0]).toMatchObject({
      title: "Local Edit 2"
    });

    // User can reload latest server revision cleanly.
    loadServerCanvasMock.mockResolvedValueOnce({
      doc: { ...emptyDocument(canvasId, "proj-1"), title: "Server Latest" },
      serverUpdatedAt: "rev-server-2"
    });
    const reloadBtn = screen.getByRole("button", { name: /reload latest/i });
    await act(async () => {
      reloadBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(capturedStore!.getState().title).toBe("Server Latest");
    });
    expect(capturedStore!.getState().saveStatus).toBe("idle");
  });

  it("does not flush pending unmount edits after a conflict (F1 & F2)", async () => {
    const canvasId = hex("c");
    loadServerCanvasMock.mockResolvedValue({
      doc: { ...emptyDocument(canvasId, "proj-1"), title: "Rev A" },
      serverUpdatedAt: "rev-A"
    });

    let rejectFirstSave!: (error: Error) => void;
    saveServerCanvasMock.mockImplementationOnce(
      () =>
        new Promise<string>((_resolve, reject) => {
          rejectFirstSave = reject;
        })
    );

    const { unmount } = renderHost(canvasId);
    await waitFor(() => {
      expect(capturedStore).not.toBeNull();
    });

    act(() => {
      capturedStore!.getState().setTitle("Rev B");
    });
    act(() => {
      jest.advanceTimersByTime(500);
    });
    expect(saveServerCanvasMock).toHaveBeenCalledTimes(1);

    act(() => {
      capturedStore!.getState().setTitle("Rev C");
    });
    unmount();

    await act(async () => {
      rejectFirstSave(
        Object.assign(new Error("Asset was modified since last read"), {
          data: { code: "CONFLICT" }
        })
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(saveServerCanvasMock).toHaveBeenCalledTimes(1);
  });

  it("serializes open canvas renames and advances serverUpdatedAt so subsequent autosaves never conflict (O-FE-5)", async () => {
    const canvasId = hex("d");
    const onTitleChange = jest.fn();
    loadServerCanvasMock.mockResolvedValue({
      doc: { ...emptyDocument(canvasId, "proj-1"), title: "Initial Title" },
      serverUpdatedAt: "rev-1"
    });

    const savedCalls: Array<{
      title: string;
      expectedUpdatedAt: string | null | undefined;
    }> = [];
    saveServerCanvasMock.mockImplementation(
      (doc: CanvasDocument, expectedUpdatedAt?: string | null) => {
        savedCalls.push({ title: doc.title, expectedUpdatedAt });
        return Promise.resolve(`rev-${savedCalls.length + 1}`);
      }
    );

    const { unmount } = render(
      <ThemeProvider theme={mockTheme}>
        <CanvasDocumentHost
          canvasId={canvasId}
          projectId="proj-1"
          onTitleChange={onTitleChange}
        />
      </ThemeProvider>
    );

    await waitFor(() => {
      expect(capturedStore).not.toBeNull();
      expect(hasCanvasRenamer(canvasId)).toBe(true);
    });

    // Rename through the open-canvas registry (as useRenameDocument does for an open canvas tab).
    await act(async () => {
      const handled = await renameOpenCanvas(canvasId, "Renamed Board");
      expect(handled).toBe(true);
    });

    expect(savedCalls).toEqual([
      { title: "Renamed Board", expectedUpdatedAt: "rev-1" }
    ]);
    expect(capturedStore!.getState().title).toBe("Renamed Board");
    expect(capturedStore!.getState().saveStatus).toBe("saved");
    expect(onTitleChange).toHaveBeenCalledWith("Renamed Board");

    // Subsequent edit autosaves against the updated revision ("rev-2"), with zero conflicts.
    act(() => {
      capturedStore!.getState().setViewport({ x: 42, y: 12, zoom: 1.5 });
    });
    await act(async () => {
      jest.advanceTimersByTime(500);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(savedCalls).toEqual([
      { title: "Renamed Board", expectedUpdatedAt: "rev-1" },
      { title: "Renamed Board", expectedUpdatedAt: "rev-2" }
    ]);
    expect(capturedStore!.getState().saveStatus).toBe("saved");

    unmount();
    expect(hasCanvasRenamer(canvasId)).toBe(false);
  });

  it("reverts canvas title and rejects when an open-canvas rename save fails (O-FE-5)", async () => {
    const canvasId = hex("e");
    loadServerCanvasMock.mockResolvedValue({
      doc: { ...emptyDocument(canvasId, "proj-1"), title: "Original" },
      serverUpdatedAt: "rev-1"
    });
    saveServerCanvasMock.mockRejectedValueOnce(new Error("Rename failed"));
    const consoleErrorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    try {
      renderHost(canvasId);
      await waitFor(() => {
        expect(capturedStore).not.toBeNull();
      });

      await act(async () => {
        await expect(renameOpenCanvas(canvasId, "Bad Title")).rejects.toThrow(
          "Rename failed"
        );
      });

      expect(capturedStore!.getState().title).toBe("Original");
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("renders ErrorBanner with Retry when loading the canvas fails (O-FE-14)", async () => {
    const canvasId = hex("f");
    loadServerCanvasMock
      .mockRejectedValueOnce(new Error("Network down"))
      .mockResolvedValueOnce({
        doc: { ...emptyDocument(canvasId, "proj-1"), title: "Recovered Board" },
        serverUpdatedAt: "rev-1"
      });

    renderHost(canvasId);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Network down");

    const retryBtn = screen.getByRole("button", { name: /try again/i });
    await act(async () => {
      retryBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(capturedStore).not.toBeNull();
    });
    expect(capturedStore!.getState().title).toBe("Recovered Board");
    expect(loadServerCanvasMock).toHaveBeenCalledTimes(2);
  });

  it("retries failed saves with exponential backoff and displays non-blocking ErrorBanner (O-FE-15)", async () => {
    const canvasId = hex("1");
    loadServerCanvasMock.mockResolvedValue({
      doc: { ...emptyDocument(canvasId, "proj-1"), title: "Draft" },
      serverUpdatedAt: "rev-1"
    });
    saveServerCanvasMock.mockRejectedValue(new Error("Temporary outage"));
    const consoleErrorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    try {
      renderHost(canvasId);
      await waitFor(() => {
        expect(capturedStore).not.toBeNull();
      });

      act(() => {
        capturedStore!.getState().setTitle("Unsaved Edit");
      });

      // Initial debounced save fails.
      await act(async () => {
        jest.advanceTimersByTime(450);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(saveServerCanvasMock).toHaveBeenCalledTimes(1);
      expect(capturedStore!.getState().saveStatus).toBe("error");
      expect(screen.getByRole("alert").textContent).toContain("Temporary outage");
      expect(screen.getByRole("button", { name: /retry save/i })).toBeTruthy();

      // Retry 1 after 2s.
      await act(async () => {
        jest.advanceTimersByTime(2_000);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(saveServerCanvasMock).toHaveBeenCalledTimes(2);

      // Retry 2 after 5s.
      await act(async () => {
        jest.advanceTimersByTime(5_000);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(saveServerCanvasMock).toHaveBeenCalledTimes(3);

      // Retry 3 after 10s.
      await act(async () => {
        jest.advanceTimersByTime(10_000);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(saveServerCanvasMock).toHaveBeenCalledTimes(4);

      // No further automatic retries after 3 automatic attempts.
      await act(async () => {
        jest.advanceTimersByTime(60_000);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(saveServerCanvasMock).toHaveBeenCalledTimes(4);

      // Manual "Retry save" button succeeds and clears the banner.
      saveServerCanvasMock.mockResolvedValueOnce("rev-2");
      const retrySaveBtn = screen.getByRole("button", { name: /retry save/i });
      await act(async () => {
        retrySaveBtn.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(saveServerCanvasMock).toHaveBeenCalledTimes(5);
      expect(capturedStore!.getState().saveStatus).toBe("saved");
      expect(screen.queryByRole("alert")).toBeNull();
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("cancels scheduled save retries on unmount, makes one final save attempt, and notifies on failure (O-FE-15, O-FE-34)", async () => {
    const canvasId = hex("2");
    loadServerCanvasMock.mockResolvedValue({
      doc: { ...emptyDocument(canvasId, "proj-1"), title: "Draft" },
      serverUpdatedAt: "rev-1"
    });
    saveServerCanvasMock.mockRejectedValue(new Error("Offline"));
    const consoleErrorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    try {
      const { unmount } = renderHost(canvasId);
      await waitFor(() => {
        expect(capturedStore).not.toBeNull();
      });

      act(() => {
        capturedStore!.getState().setTitle("Offline edit");
      });
      await act(async () => {
        jest.advanceTimersByTime(450);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(saveServerCanvasMock).toHaveBeenCalledTimes(1);

      // Unmount before the 2s retry timer fires: cancels retry timer and makes one final flush attempt.
      await act(async () => {
        unmount();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(saveServerCanvasMock).toHaveBeenCalledTimes(2);
      expect(useNotificationStore.getState().notifications).toEqual([
        expect.objectContaining({
          type: "error",
          content: expect.stringContaining("Offline")
        })
      ]);

      // No further scheduled retries run after unmount.
      await act(async () => {
        jest.advanceTimersByTime(30_000);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(saveServerCanvasMock).toHaveBeenCalledTimes(2);
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("saves pending edits in one final unmount flush after a transient failure without notifying an error (O-FE-34)", async () => {
    const canvasId = hex("3");
    loadServerCanvasMock.mockResolvedValue({
      doc: { ...emptyDocument(canvasId, "proj-1"), title: "Draft" },
      serverUpdatedAt: "rev-1"
    });
    saveServerCanvasMock
      .mockRejectedValueOnce(new Error("Transient blip"))
      .mockResolvedValueOnce("rev-2");
    const consoleErrorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    try {
      const { unmount } = renderHost(canvasId);
      await waitFor(() => {
        expect(capturedStore).not.toBeNull();
      });

      act(() => {
        capturedStore!.getState().setTitle("Recovered on close");
      });
      await act(async () => {
        jest.advanceTimersByTime(450);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(saveServerCanvasMock).toHaveBeenCalledTimes(1);

      await act(async () => {
        unmount();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(saveServerCanvasMock).toHaveBeenCalledTimes(2);
      expect(saveServerCanvasMock.mock.calls[1][0]).toMatchObject({
        title: "Recovered on close"
      });
      expect(useNotificationStore.getState().notifications).toHaveLength(0);
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("recovers pre-existing pending edits with error banner and backoff retry when a tab rename fails transiently (O-FE-35)", async () => {
    const canvasId = hex("4");
    loadServerCanvasMock.mockResolvedValue({
      doc: { ...emptyDocument(canvasId, "proj-1"), title: "Original" },
      serverUpdatedAt: "rev-1"
    });
    saveServerCanvasMock
      .mockRejectedValueOnce(new Error("Temporary outage"))
      .mockResolvedValueOnce("rev-2");
    const consoleErrorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    try {
      renderHost(canvasId);
      await waitFor(() => {
        expect(capturedStore).not.toBeNull();
      });

      // User edits canvas; debounce has not expired yet.
      act(() => {
        capturedStore!.getState().addItems([
          {
            id: "text-pending-1",
            type: "text",
            x: 10,
            y: 20,
            width: 200,
            height: 40,
            content: "Unsaved note",
            createdBy: "user"
          }
        ]);
      });
      act(() => {
        jest.advanceTimersByTime(100);
      });
      expect(saveServerCanvasMock).not.toHaveBeenCalled();

      // Before 400ms debounce expires, user renames the tab and the save fails transiently.
      await act(async () => {
        await expect(
          renameOpenCanvas(canvasId, "Renamed Tab")
        ).rejects.toThrow("Temporary outage");
      });

      expect(saveServerCanvasMock).toHaveBeenCalledTimes(1);
      expect(capturedStore!.getState().title).toBe("Original");
      expect(capturedStore!.getState().saveStatus).toBe("error");
      expect(screen.getByRole("alert").textContent).toContain("Temporary outage");
      expect(screen.getByRole("button", { name: /retry save/i })).toBeTruthy();

      // Exponential backoff retry fires after 2s and saves the pending edits with the restored title.
      await act(async () => {
        jest.advanceTimersByTime(2_000);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(saveServerCanvasMock).toHaveBeenCalledTimes(2);
      expect(saveServerCanvasMock.mock.calls[1][0]).toMatchObject({
        title: "Original",
        items: [
          expect.objectContaining({
            id: "text-pending-1",
            content: "Unsaved note"
          })
        ]
      });
      expect(capturedStore!.getState().saveStatus).toBe("saved");
      expect(screen.queryByRole("alert")).toBeNull();
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("attempts a final unmount save for pending edits after a failed tab rename (O-FE-34, O-FE-35)", async () => {
    const canvasId = hex("5");
    loadServerCanvasMock.mockResolvedValue({
      doc: { ...emptyDocument(canvasId, "proj-1"), title: "Original" },
      serverUpdatedAt: "rev-1"
    });
    saveServerCanvasMock
      .mockRejectedValueOnce(new Error("Temporary outage"))
      .mockResolvedValueOnce("rev-2");
    const consoleErrorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    try {
      const { unmount } = renderHost(canvasId);
      await waitFor(() => {
        expect(capturedStore).not.toBeNull();
      });

      act(() => {
        capturedStore!.getState().addItems([
          {
            id: "text-unmount-1",
            type: "text",
            x: 0,
            y: 0,
            width: 160,
            height: 40,
            content: "Keep on unmount",
            createdBy: "user"
          }
        ]);
      });

      await act(async () => {
        await expect(
          renameOpenCanvas(canvasId, "Failed Rename")
        ).rejects.toThrow("Temporary outage");
      });
      expect(saveServerCanvasMock).toHaveBeenCalledTimes(1);

      // Unmount before the 2s backoff timer fires -> makes one final flush with the pending edit.
      await act(async () => {
        unmount();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(saveServerCanvasMock).toHaveBeenCalledTimes(2);
      expect(saveServerCanvasMock.mock.calls[1][0]).toMatchObject({
        title: "Original",
        items: [
          expect.objectContaining({
            id: "text-unmount-1",
            content: "Keep on unmount"
          })
        ]
      });
      expect(useNotificationStore.getState().notifications).toHaveLength(0);
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("ASTRA-WEB-UI-8: registers dirty, saving, error, and conflicted canvas states in DocumentDraftStore for close protection", async () => {
    const canvasId = hex("9");
    const canvasTabId = tabId("canvas", canvasId);
    useDocumentDraftStore.setState({ dirtyTabs: {}, savingTabs: {}, codeDrafts: {} });
    loadServerCanvasMock.mockResolvedValue({
      doc: { ...emptyDocument(canvasId, "proj-1"), title: "Initial" },
      serverUpdatedAt: "rev-A"
    });

    const conflictError = Object.assign(
      new Error("Asset was modified since last read (optimistic concurrency conflict)"),
      { data: { code: "CONFLICT", apiCode: "ALREADY_EXISTS" } }
    );
    saveServerCanvasMock.mockRejectedValueOnce(conflictError);

    renderHost(canvasId);
    await waitFor(() => {
      expect(capturedStore).not.toBeNull();
    });
    expect(useDocumentDraftStore.getState().dirtyTabs[canvasTabId]).toBe(false);

    // Local edit marks tab dirty before debounce fires.
    act(() => {
      capturedStore!.getState().setTitle("Conflicted draft");
    });
    expect(useDocumentDraftStore.getState().dirtyTabs[canvasTabId]).toBe(true);

    // Save hits conflict: tab MUST remain registered as dirty so close asks before losing the draft.
    await act(async () => {
      jest.advanceTimersByTime(500);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(capturedStore!.getState().saveStatus).toBe("conflict");
    expect(useDocumentDraftStore.getState().dirtyTabs[canvasTabId]).toBe(true);
    expect(useDocumentDraftStore.getState().savingTabs[canvasTabId]).toBe(false);

    // Saving a copy preserves the draft and clears close-protection dirty state.
    saveServerCanvasCopyMock.mockResolvedValueOnce({
      id: hex("8"),
      title: "Conflicted draft (Copy)",
      updatedAt: "rev-copy"
    });
    await act(async () => {
      screen.getByRole("button", { name: /save as copy/i }).click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(useDocumentDraftStore.getState().dirtyTabs[canvasTabId]).toBe(false);

    // Editing again while conflicted re-marks dirty until saved as copy or reloaded.
    act(() => {
      capturedStore!.getState().setTitle("Conflicted draft 2");
    });
    expect(useDocumentDraftStore.getState().dirtyTabs[canvasTabId]).toBe(true);

    // Explicit reload clears dirty state.
    loadServerCanvasMock.mockResolvedValueOnce({
      doc: { ...emptyDocument(canvasId, "proj-1"), title: "Server Latest" },
      serverUpdatedAt: "rev-B"
    });
    await act(async () => {
      screen.getByRole("button", { name: /reload latest/i }).click();
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(capturedStore!.getState().title).toBe("Server Latest");
    });
    expect(useDocumentDraftStore.getState().dirtyTabs[canvasTabId]).toBe(false);
  });

  it("ASTRA-R2-WEB-5: preserves dirty close protection when the user edits the canvas while Save as copy is in flight", async () => {
    const canvasId = hex("a");
    const canvasTabId = tabId("canvas", canvasId);
    useDocumentDraftStore.setState({ dirtyTabs: {}, savingTabs: {}, codeDrafts: {} });
    loadServerCanvasMock.mockResolvedValue({
      doc: { ...emptyDocument(canvasId, "proj-1"), title: "Initial" },
      serverUpdatedAt: "rev-A"
    });

    const conflictError = Object.assign(
      new Error("Asset was modified since last read (optimistic concurrency conflict)"),
      { data: { code: "CONFLICT", apiCode: "ALREADY_EXISTS" } }
    );
    saveServerCanvasMock.mockRejectedValueOnce(conflictError);

    renderHost(canvasId);
    await waitFor(() => {
      expect(capturedStore).not.toBeNull();
    });

    // Enter conflict state with local document A.
    act(() => {
      capturedStore!.getState().setTitle("Draft A");
    });
    await act(async () => {
      jest.advanceTimersByTime(500);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(capturedStore!.getState().saveStatus).toBe("conflict");
    expect(useDocumentDraftStore.getState().dirtyTabs[canvasTabId]).toBe(true);

    // Start Save as copy (captures Draft A), keep request pending.
    let resolveCopy!: (value: { id: string; title: string; updatedAt: string }) => void;
    saveServerCanvasCopyMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCopy = resolve;
        })
    );
    act(() => {
      screen.getByRole("button", { name: /save as copy/i }).click();
    });

    // User edits canvas to Draft B while copy of A is still in flight.
    act(() => {
      capturedStore!.getState().setTitle("Draft B");
    });

    // Copy of A resolves -> Draft B was NOT copied, so tab MUST remain protected.
    await act(async () => {
      resolveCopy({
        id: hex("b"),
        title: "Draft A (Copy)",
        updatedAt: "rev-copy"
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(useDocumentDraftStore.getState().dirtyTabs[canvasTabId]).toBe(true);
  });
});
