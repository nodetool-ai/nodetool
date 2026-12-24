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
import type { CanvasDocument } from "../types";
import { useNotificationStore } from "../../../stores/NotificationStore";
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
});
