import React from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { NodeProps } from "@xyflow/react";

import mockTheme from "../../../__mocks__/themeMock";
import { addImageFiles } from "../commands";
import { canvasNodeTypes, type CanvasNode } from "../CanvasNodes";
import { CanvasToolbar } from "../CanvasToolbar";
import {
  CreativeCanvasStoreContext,
  createCreativeCanvasStore,
  emptyDocument
} from "../CreativeCanvasStore";
import {
  getMediaFile,
  loadImage,
  putMediaWithUrl,
  useMediaUrl
} from "../mediaStore";
import type { ImageItem } from "../types";
import { useAssetStore } from "../../../stores/AssetStore";
import { useNotificationStore } from "../../../stores/NotificationStore";
import { asMock } from "../../../test-utils/doubles";

jest.mock("@xyflow/react", () => ({
  Handle: () => null,
  NodeResizer: () => null,
  Position: { Top: "top" },
  useReactFlow: () => ({ fitView: jest.fn() })
}));

jest.mock("../mediaStore", () => {
  const actual = jest.requireActual(
    "../mediaStore"
  ) as typeof import("../mediaStore");
  return {
    ...actual,
    getMediaFile: jest.fn(),
    loadImage: jest.fn(),
    putMediaWithUrl: jest.fn(),
    useMediaUrl: jest.fn()
  };
});

const getMediaFileMock = asMock(getMediaFile);
const loadImageMock = asMock(loadImage);
const putMediaWithUrlMock = asMock(putMediaWithUrl);
const useMediaUrlMock = asMock(useMediaUrl);

const hex = (ch: string): string => ch.repeat(32);

describe("canvas image upload failure tracking & retry (F24)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useNotificationStore.setState({ notifications: [] });
    putMediaWithUrlMock.mockResolvedValue("blob:local-preview");
    loadImageMock.mockResolvedValue({ width: 800, height: 600 } as HTMLImageElement);
    useMediaUrlMock.mockReturnValue("blob:local-preview");
  });

  it("tracks pending and failed upload status, notifies the user, and distinguishes unsynced state in toolbar", async () => {
    let rejectUpload!: (error: Error) => void;
    const createAssetSpy = jest
      .spyOn(useAssetStore.getState(), "createAsset")
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectUpload = reject;
          })
      );

    const store = createCreativeCanvasStore({
      ...emptyDocument("board-upload", "proj-1")
    });
    store.getState().setSaveStatus("saved");

    const file = new File([new Uint8Array([1, 2, 3])], "scene.png", {
      type: "image/png"
    });
    const uploadPromise = addImageFiles(store, [file], { x: 20, y: 20 });

    // While upload is in flight, item should appear in pending upload state.
    await waitFor(() => {
      const img = store.getState().items[0] as ImageItem | undefined;
      expect(img?.type).toBe("image");
      expect((img as unknown as { uploadStatus?: string })?.uploadStatus).toBe(
        "pending"
      );
    });

    rejectUpload(new Error("Upload network timeout"));
    const createdIds = await uploadPromise;
    expect(createdIds).toHaveLength(1);

    const failedItem = store.getState().items[0] as ImageItem & {
      uploadStatus?: string;
      uploadError?: string;
    };
    expect(failedItem.assetId).toBeUndefined();
    expect(failedItem.uploadStatus).toBe("failed");
    expect(failedItem.uploadError).toMatch(/timeout/i);

    // User was notified of the upload failure.
    const notifications = useNotificationStore.getState().notifications;
    expect(notifications.length).toBeGreaterThan(0);

    // Toolbar must NOT falsely display "Saved" while media upload failed.
    render(
      <ThemeProvider theme={mockTheme}>
        <CreativeCanvasStoreContext.Provider value={store}>
          <CanvasToolbar onAddImages={jest.fn()} onGenerateImage={jest.fn()} />
        </CreativeCanvasStoreContext.Provider>
      </ThemeProvider>
    );
    expect(screen.queryByText("Saved")).toBeNull();
    expect(screen.getByText(/upload failed|local/i)).toBeTruthy();

    createAssetSpy.mockRestore();
  });

  it("surfaces failed upload on ImageNodeView with a working retry button", async () => {
    const uploadedAssetId = hex("7");
    const file = new File([new Uint8Array([9, 8, 7])], "Mood frame.png", {
      type: "image/png"
    });
    getMediaFileMock.mockResolvedValue(file);
    const createAssetSpy = jest
      .spyOn(useAssetStore.getState(), "createAsset")
      .mockResolvedValue({ id: uploadedAssetId } as Awaited<
        ReturnType<ReturnType<typeof useAssetStore.getState>["createAsset"]>
      >);

    const failedImage: ImageItem = {
      id: "img-fail-1",
      type: "image",
      x: 0,
      y: 0,
      width: 240,
      height: 180,
      mediaKey: "local-key-1",
      caption: "Mood frame",
      createdBy: "user",
      uploadStatus: "failed",
      uploadError: "Server unreachable"
    };

    const store = createCreativeCanvasStore({
      ...emptyDocument("board-retry", "proj-1"),
      items: [failedImage]
    });
    store.getState().setSaveStatus("saved");

    const ImageNode = canvasNodeTypes.image;
    const user = userEvent.setup();

    render(
      <ThemeProvider theme={mockTheme}>
        <CreativeCanvasStoreContext.Provider value={store}>
          <CanvasToolbar onAddImages={jest.fn()} onGenerateImage={jest.fn()} />
          <ImageNode
            {...({
              id: failedImage.id,
              type: "image",
              data: { item: failedImage },
              selected: false
            } as unknown as NodeProps<CanvasNode>)}
          />
        </CreativeCanvasStoreContext.Provider>
      </ThemeProvider>
    );

    expect(screen.queryByText("Saved")).toBeNull();
    const retryButton = screen.getByRole("button", { name: /retry.*upload/i });
    await act(async () => {
      await user.click(retryButton);
    });

    await waitFor(() => {
      const updated = store.getState().itemsById[failedImage.id] as ImageItem;
      expect(updated.assetId).toBe(uploadedAssetId);
      expect(updated.uploadStatus).toBeUndefined();
      expect(updated.uploadError).toBeUndefined();
    });

    // Once synced, the toolbar returns to reporting "Saved".
    expect(screen.getByText("Saved")).toBeTruthy();

    createAssetSpy.mockRestore();
  });

  it("shows unavailable state when local-only media is missing on another device and reports retry failure", async () => {
    useMediaUrlMock.mockReturnValue(null);
    getMediaFileMock.mockResolvedValue(null);

    const orphanLocalImage: ImageItem = {
      id: "img-orphan-1",
      type: "image",
      x: 0,
      y: 0,
      width: 240,
      height: 180,
      mediaKey: "missing-idb-key",
      createdBy: "user",
      uploadStatus: "failed",
      uploadError: "Offline"
    };

    const store = createCreativeCanvasStore({
      ...emptyDocument("board-other-device", "proj-1"),
      items: [orphanLocalImage]
    });
    const ImageNode = canvasNodeTypes.image;
    const user = userEvent.setup();

    render(
      <ThemeProvider theme={mockTheme}>
        <CreativeCanvasStoreContext.Provider value={store}>
          <ImageNode
            {...({
              id: orphanLocalImage.id,
              type: "image",
              data: { item: orphanLocalImage },
              selected: false
            } as unknown as NodeProps<CanvasNode>)}
          />
        </CreativeCanvasStoreContext.Provider>
      </ThemeProvider>
    );

    expect(screen.getByText(/local image unavailable/i)).toBeTruthy();
    await act(async () => {
      await user.click(screen.getByRole("button", { name: /retry.*upload/i }));
    });

    await waitFor(() => {
      const item = store.getState().itemsById[orphanLocalImage.id] as ImageItem;
      expect(item.uploadStatus).toBe("failed");
      expect(item.uploadError).toMatch(/unavailable/i);
    });
    expect(useNotificationStore.getState().notifications.length).toBeGreaterThan(0);
  });
});
