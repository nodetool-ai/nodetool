import React from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { NodeProps } from "@xyflow/react";

import mockTheme from "../../../__mocks__/themeMock";
import { parseCanvasDocument } from "../canvasPersistence";
import { addImageFiles, retryImageUpload } from "../commands";
import { canvasNodeTypes, type CanvasNode } from "../CanvasNodes";
import { CanvasToolbar } from "../CanvasToolbar";
import {
  CreativeCanvasStoreContext,
  createCreativeCanvasStore,
  emptyDocument
} from "../CreativeCanvasStore";
import { resetImageUploadState } from "../imageUploadState";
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
    resetImageUploadState();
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

  describe("F29: orphaned pending upload recovery across reload and undo/redo", () => {
    it("transitions a reloaded persisted pending image to retryable failed and allows retry", async () => {
      const uploadedAssetId = hex("c");
      const file = new File([new Uint8Array([4, 5, 6])], "Reloaded.png", {
        type: "image/png"
      });
      getMediaFileMock.mockResolvedValue(file);
      const createAssetSpy = jest
        .spyOn(useAssetStore.getState(), "createAsset")
        .mockResolvedValue({ id: uploadedAssetId } as Awaited<
          ReturnType<ReturnType<typeof useAssetStore.getState>["createAsset"]>
        >);

      const parsed = parseCanvasDocument({
        id: "board-reloaded-pending",
        title: "Reloaded",
        revision: 2,
        items: [
          {
            id: "img-stuck-pending",
            type: "image",
            x: 0,
            y: 0,
            width: 240,
            height: 180,
            mediaKey: "reloaded-key-1",
            caption: "Reloaded",
            uploadStatus: "pending",
            createdBy: "user"
          }
        ]
      });

      const reloadedItem = parsed.items[0] as ImageItem;
      expect(reloadedItem.uploadStatus).toBe("failed");

      const store = createCreativeCanvasStore({
        ...emptyDocument("board-reloaded-pending", "proj-1"),
        items: parsed.items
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
                id: reloadedItem.id,
                type: "image",
                data: { item: store.getState().itemsById[reloadedItem.id] },
                selected: false
              } as unknown as NodeProps<CanvasNode>)}
            />
          </CreativeCanvasStoreContext.Provider>
        </ThemeProvider>
      );

      // Toolbar warns of failed upload and node exposes retry button.
      expect(screen.queryByText("Saved")).toBeNull();
      expect(screen.getByText("Local only · upload failed")).toBeTruthy();
      expect(screen.getByText("Upload failed")).toBeTruthy();
      const retryButton = screen.getByRole("button", { name: /retry.*upload/i });
      await act(async () => {
        await user.click(retryButton);
      });

      await waitFor(() => {
        const synced = store.getState().itemsById[reloadedItem.id] as ImageItem;
        expect(synced.assetId).toBe(uploadedAssetId);
        expect(synced.uploadStatus).toBeUndefined();
      });
      expect(screen.getByText("Saved")).toBeTruthy();
      createAssetSpy.mockRestore();
    });

    it("reconciles a pending snapshot back to synced assetId when undoing after upload completed", async () => {
      const uploadedAssetId = hex("d");
      let resolveUpload!: (value: { id: string }) => void;
      const createAssetSpy = jest
        .spyOn(useAssetStore.getState(), "createAsset")
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveUpload = resolve as (value: { id: string }) => void;
            }) as ReturnType<ReturnType<typeof useAssetStore.getState>["createAsset"]>
        );

      const store = createCreativeCanvasStore(
        emptyDocument("board-undo-synced", "proj-1")
      );
      const file = new File([new Uint8Array([1, 2, 3])], "hero.png", {
        type: "image/png"
      });
      const uploadPromise = addImageFiles(store, [file], { x: 10, y: 10 });

      await waitFor(() => {
        expect(store.getState().items).toHaveLength(1);
      });
      const imageId = store.getState().items[0].id;
      expect((store.getState().itemsById[imageId] as ImageItem).uploadStatus).toBe(
        "pending"
      );

      // Retry must reject while the upload is genuinely in flight.
      expect(await retryImageUpload(store, imageId)).toBe(false);

      // Unrelated edit captures a snapshot in `past` while the image is still "pending".
      store.getState().addItems([
        {
          id: "text-while-pending",
          type: "text",
          x: 300,
          y: 10,
          width: 180,
          height: 32,
          content: "Caption note",
          createdBy: "user"
        }
      ]);

      // Upload finishes cleanly.
      resolveUpload({ id: uploadedAssetId });
      await uploadPromise;
      expect((store.getState().itemsById[imageId] as ImageItem).assetId).toBe(
        uploadedAssetId
      );

      // Undo restores the snapshot taken while "pending" -> must reconcile to synced assetId!
      store.getState().undo();
      const restored = store.getState().itemsById[imageId] as ImageItem;
      expect(restored.assetId).toBe(uploadedAssetId);
      expect(restored.uploadStatus).toBeUndefined();
      expect(restored.uploadError).toBeUndefined();

      createAssetSpy.mockRestore();
    });

    it("transitions a pending snapshot to retryable failed when undoing after upload failed", async () => {
      let rejectUpload!: (error: Error) => void;
      const createAssetSpy = jest
        .spyOn(useAssetStore.getState(), "createAsset")
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              rejectUpload = reject;
            }) as ReturnType<ReturnType<typeof useAssetStore.getState>["createAsset"]>
        );

      const store = createCreativeCanvasStore(
        emptyDocument("board-undo-failed", "proj-1")
      );
      const file = new File([new Uint8Array([1, 2, 3])], "drop.png", {
        type: "image/png"
      });
      const uploadPromise = addImageFiles(store, [file], { x: 10, y: 10 });

      await waitFor(() => {
        expect(store.getState().items).toHaveLength(1);
      });
      const imageId = store.getState().items[0].id;

      // Capture a snapshot in `past` while the image is still "pending".
      store.getState().addItems([
        {
          id: "text-during-fail",
          type: "text",
          x: 300,
          y: 10,
          width: 180,
          height: 32,
          content: "Note",
          createdBy: "user"
        }
      ]);

      // Upload fails.
      rejectUpload(new Error("Connection reset"));
      await uploadPromise;
      expect((store.getState().itemsById[imageId] as ImageItem).uploadStatus).toBe(
        "failed"
      );

      // Undo restores the "pending" snapshot -> must become retryable "failed", never stuck "pending"!
      store.getState().undo();
      const restored = store.getState().itemsById[imageId] as ImageItem;
      expect(restored.uploadStatus).toBe("failed");
      expect(restored.uploadError).toMatch(/connection reset/i);

      // Retrying now succeeds.
      const retryAssetId = hex("e");
      getMediaFileMock.mockResolvedValueOnce(file);
      createAssetSpy.mockResolvedValueOnce({ id: retryAssetId } as Awaited<
        ReturnType<ReturnType<typeof useAssetStore.getState>["createAsset"]>
      >);

      expect(await retryImageUpload(store, imageId)).toBe(true);
      const synced = store.getState().itemsById[imageId] as ImageItem;
      expect(synced.assetId).toBe(retryAssetId);
      expect(synced.uploadStatus).toBeUndefined();

      createAssetSpy.mockRestore();
    });

    it("accepts retryImageUpload on an orphaned in-memory pending item", async () => {
      const retryAssetId = hex("f");
      const file = new File([new Uint8Array([7, 7, 7])], "orphan.png", {
        type: "image/png"
      });
      getMediaFileMock.mockResolvedValueOnce(file);
      const createAssetSpy = jest
        .spyOn(useAssetStore.getState(), "createAsset")
        .mockResolvedValueOnce({ id: retryAssetId } as Awaited<
          ReturnType<ReturnType<typeof useAssetStore.getState>["createAsset"]>
        >);

      const store = createCreativeCanvasStore(emptyDocument("board-orphan", "proj-1"));
      // Inject an orphaned pending item directly without starting an active upload.
      store.setState({
        items: [
          {
            id: "orphan-pending",
            type: "image",
            x: 0,
            y: 0,
            width: 200,
            height: 140,
            mediaKey: "orphan-media-key",
            uploadStatus: "pending",
            createdBy: "user"
          }
        ]
      });

      expect(await retryImageUpload(store, "orphan-pending")).toBe(true);
      const updated = store.getState().itemsById["orphan-pending"] as ImageItem;
      expect(updated.assetId).toBe(retryAssetId);
      expect(updated.uploadStatus).toBeUndefined();

      createAssetSpy.mockRestore();
    });
  });

  describe("O-FE-12: per-file error isolation and skip notifications in addImageFiles", () => {
    it("imports valid images when a corrupt image and non-image file are in the same batch and notifies the user", async () => {
      const uploadedAssetId = hex("5");
      const createAssetSpy = jest
        .spyOn(useAssetStore.getState(), "createAsset")
        .mockResolvedValue({ id: uploadedAssetId } as Awaited<
          ReturnType<ReturnType<typeof useAssetStore.getState>["createAsset"]>
        >);

      let decodeCall = 0;
      loadImageMock.mockImplementation(async () => {
        decodeCall += 1;
        if (decodeCall === 1) {
          throw new Error("Corrupt image bytes");
        }
        return { width: 640, height: 480 } as HTMLImageElement;
      });

      const store = createCreativeCanvasStore(
        emptyDocument("board-batch-mixed", "proj-1")
      );
      const corruptFile = new File([new Uint8Array([0])], "broken.png", {
        type: "image/png"
      });
      const textFile = new File(["hello"], "notes.txt", {
        type: "text/plain"
      });
      const validFile = new File([new Uint8Array([1, 2, 3])], "good.png", {
        type: "image/png"
      });

      const createdIds = await addImageFiles(
        store,
        [corruptFile, textFile, validFile],
        { x: 10, y: 20 }
      );

      expect(createdIds).toHaveLength(1);
      const createdItem = store.getState().itemsById[createdIds[0]] as ImageItem;
      expect(createdItem.caption).toBe("good");
      expect(createdItem.assetId).toBe(uploadedAssetId);

      const notifications = useNotificationStore.getState().notifications;
      const skipNotice = notifications.find((n) =>
        String(n.content).includes("Skipped")
      );
      expect(skipNotice).toBeDefined();
      expect(skipNotice?.type).toBe("warning");
      expect(String(skipNotice?.content)).toMatch(/1 non-image file/i);
      expect(String(skipNotice?.content)).toMatch(/1 unreadable image/i);

      createAssetSpy.mockRestore();
    });

    it("surfaces an error notification and returns empty array when all dropped files are skipped", async () => {
      loadImageMock.mockRejectedValue(new Error("Bad header"));
      const store = createCreativeCanvasStore(
        emptyDocument("board-batch-all-bad", "proj-1")
      );
      const corrupt = new File([new Uint8Array([0])], "corrupt.jpg", {
        type: "image/jpeg"
      });
      const pdf = new File(["%PDF"], "script.pdf", {
        type: "application/pdf"
      });

      const createdIds = await addImageFiles(store, [corrupt, pdf], { x: 0, y: 0 });
      expect(createdIds).toEqual([]);
      expect(store.getState().items).toHaveLength(0);

      const notifications = useNotificationStore.getState().notifications;
      expect(notifications).toHaveLength(1);
      expect(notifications[0].type).toBe("error");
      expect(String(notifications[0].content)).toMatch(/1 non-image file/i);
      expect(String(notifications[0].content)).toMatch(/1 unreadable image/i);
    });
  });
});
