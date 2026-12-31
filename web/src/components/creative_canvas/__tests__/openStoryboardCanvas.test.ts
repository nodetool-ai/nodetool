import { beforeEach, describe, expect, it, jest } from "@jest/globals";

import {
  createFallbackCreativeCanvasHost,
  registerCreativeCanvasHost
} from "../creativeCanvasHost";
import { openStoryboardOnCanvas } from "../openStoryboardCanvas";
import { createServerCanvas, saveServerCanvas } from "../canvasPersistence";
import { emptyDocument } from "../CreativeCanvasStore";
import { useAssetStore } from "../../../stores/AssetStore";
import {
  useStoryboardStore,
  workspaceStoryboardStore
} from "../../../editor_host/storyboard/StoryboardStore";
import { useWorkspaceTabsStore } from "../../../stores/WorkspaceTabsStore";
import { asMock } from "../../../test-utils/doubles";

jest.mock("../canvasPersistence", () => {
  const actual = jest.requireActual(
    "../canvasPersistence"
  ) as typeof import("../canvasPersistence");
  return {
    ...actual,
    createServerCanvas: jest.fn(),
    saveServerCanvas: jest.fn()
  };
});

const createServerCanvasMock = asMock(createServerCanvas);
const saveServerCanvasMock = asMock(saveServerCanvas);

describe("openStoryboardOnCanvas (O-FE-30)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    registerCreativeCanvasHost(
      createFallbackCreativeCanvasHost({ storyboardStore: workspaceStoryboardStore })
    );
    useWorkspaceTabsStore.setState({ tabs: [], activeTabId: null });
    useStoryboardStore.setState({ boards: {}, serverRevisions: {}, history: {} });
  });

  it("creates, saves initial content, and opens the canvas tab on success", async () => {
    const createdDoc = { ...emptyDocument("canvas-1", "proj-1"), title: "Storyboard canvas" };
    createServerCanvasMock.mockResolvedValue({
      id: "canvas-1",
      title: "Storyboard canvas",
      doc: createdDoc,
      updatedAt: "rev-1"
    });
    saveServerCanvasMock.mockResolvedValue("rev-2");
    const deleteSpy = jest
      .spyOn(useAssetStore.getState(), "delete")
      .mockResolvedValue(["canvas-1"]);

    try {
      const id = await openStoryboardOnCanvas({
        storyboardId: "board-1",
        projectId: "proj-1"
      });
      expect(id).toBe("canvas-1");
      expect(saveServerCanvasMock).toHaveBeenCalledTimes(1);
      expect(deleteSpy).not.toHaveBeenCalled();
      expect(
        useWorkspaceTabsStore
          .getState()
          .tabs.some((tab) => tab.type === "canvas" && tab.ref === "canvas-1")
      ).toBe(true);
    } finally {
      deleteSpy.mockRestore();
    }
  });

  it("deletes the empty created canvas asset and rethrows when initial save fails", async () => {
    const createdDoc = { ...emptyDocument("canvas-orphan", "proj-1"), title: "Storyboard canvas" };
    createServerCanvasMock.mockResolvedValue({
      id: "canvas-orphan",
      title: "Storyboard canvas",
      doc: createdDoc,
      updatedAt: "rev-1"
    });
    saveServerCanvasMock.mockRejectedValue(new Error("Storage unavailable"));
    const deleteSpy = jest
      .spyOn(useAssetStore.getState(), "delete")
      .mockResolvedValue(["canvas-orphan"]);

    try {
      await expect(
        openStoryboardOnCanvas({
          storyboardId: "board-1",
          projectId: "proj-1"
        })
      ).rejects.toThrow("Storage unavailable");

      expect(deleteSpy).toHaveBeenCalledWith("canvas-orphan");
      expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(0);
    } finally {
      deleteSpy.mockRestore();
    }
  });

  it("rethrows the original save error even if asset cleanup also fails", async () => {
    const createdDoc = { ...emptyDocument("canvas-orphan-2", "proj-1"), title: "Storyboard canvas" };
    createServerCanvasMock.mockResolvedValue({
      id: "canvas-orphan-2",
      title: "Storyboard canvas",
      doc: createdDoc,
      updatedAt: "rev-1"
    });
    saveServerCanvasMock.mockRejectedValue(new Error("Initial save failed"));
    const deleteSpy = jest
      .spyOn(useAssetStore.getState(), "delete")
      .mockRejectedValue(new Error("Delete failed too"));
    const consoleErrorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    try {
      await expect(
        openStoryboardOnCanvas({
          storyboardId: "board-1",
          projectId: "proj-1"
        })
      ).rejects.toThrow("Initial save failed");

      expect(deleteSpy).toHaveBeenCalledWith("canvas-orphan-2");
    } finally {
      deleteSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
  });
});
