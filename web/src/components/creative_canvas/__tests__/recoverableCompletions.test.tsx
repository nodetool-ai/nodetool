import React from "react";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

import mockTheme from "../../../__mocks__/themeMock";
import { CanvasToolbar } from "../CanvasToolbar";
import {
  CreativeCanvasStoreContext,
  createCreativeCanvasStore,
  emptyDocument
} from "../CreativeCanvasStore";
import { runImageGeneration } from "../generation";
import { loadImage, useMediaUrl } from "../mediaStore";
import type { ImageItem } from "../types";
import { rpcRequest } from "../../../lib/websocket/rpcRequest";
import { resolveMediaUri } from "../../../utils/resolveMediaUri";
import { asMock } from "../../../test-utils/doubles";

jest.mock("@xyflow/react", () => ({
  useReactFlow: () => ({ fitView: jest.fn() })
}));

jest.mock("../../../lib/websocket/rpcRequest", () => ({
  rpcRequest: jest.fn()
}));

jest.mock("../mediaStore", () => {
  const actual = jest.requireActual(
    "../mediaStore"
  ) as typeof import("../mediaStore");
  return {
    ...actual,
    loadImage: jest.fn(),
    useMediaUrl: jest.fn()
  };
});

jest.mock("../../../utils/resolveMediaUri", () => {
  const actual = jest.requireActual(
    "../../../utils/resolveMediaUri"
  ) as typeof import("../../../utils/resolveMediaUri");
  return {
    ...actual,
    resolveMediaUri: jest.fn(),
    resolveStaticMediaUri: jest.fn(() => "https://assets.example/recovered.png")
  };
});

const rpcRequestMock = asMock(rpcRequest);
const loadImageMock = asMock(loadImage);
const useMediaUrlMock = asMock(useMediaUrl);
const resolveMediaUriMock = asMock(resolveMediaUri);

const hex = (ch: string): string => ch.repeat(32);

const flushAsync = async (turns = 8): Promise<void> => {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
};

const defaultModel = {
  provider: "fal",
  id: "fal-ai/flux-2-pro",
  name: "Flux 2 Pro"
};

describe("RecoverableCompletionsControl in CanvasToolbar (F17)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useMediaUrlMock.mockReturnValue(null);
    resolveMediaUriMock.mockResolvedValue("https://assets.example/recovered.png");
    loadImageMock.mockResolvedValue({ width: 1280, height: 720 } as HTMLImageElement);
  });

  it("surfaces orphaned paid completions in the toolbar and lets the user place on canvas or dismiss", async () => {
    const assetA = hex("a");
    const assetB = hex("b");
    const resolvers: Array<(value: { asset_ids: string[] }) => void> = [];
    rpcRequestMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve);
        })
    );

    const store = createCreativeCanvasStore(emptyDocument("board-ui-recover"));
    const user = userEvent.setup();
    const testQueryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });

    render(
      <QueryClientProvider client={testQueryClient}>
        <ThemeProvider theme={mockTheme}>
          <CreativeCanvasStoreContext.Provider value={store}>
            <CanvasToolbar onAddImages={jest.fn()} onGenerateImage={jest.fn()} />
          </CreativeCanvasStoreContext.Provider>
        </ThemeProvider>
      </QueryClientProvider>
    );

    // No recovery control before any completion is orphaned.
    expect(screen.queryByRole("button", { name: /finished generation/i })).toBeNull();

    // Start generation -> undo -> unrelated edit (clears future).
    let request!: ReturnType<typeof runImageGeneration>;
    await act(async () => {
      request = runImageGeneration(store, {
        prompt: "Rainy neon alley",
        inputs: [],
        count: 2,
        model: defaultModel,
        aspectRatio: "16:9",
        resolution: "1K"
      });
      await flushAsync(2);
      store.getState().undo();
      store.getState().addItems([
        {
          id: "t1",
          type: "text",
          x: 0,
          y: 0,
          width: 180,
          height: 32,
          content: "Branch edit",
          createdBy: "user"
        }
      ]);
    });

    // Both paid results arrive while orphaned.
    await act(async () => {
      resolvers[0]({ asset_ids: [assetA] });
      resolvers[1]({ asset_ids: [assetB] });
      await flushAsync(8);
    });

    // Recovery trigger appears in toolbar; canvas items were NOT modified automatically.
    const trigger = screen.getByRole("button", { name: /2 finished generations/i });
    expect(store.getState().items.filter((it) => it.type === "image")).toHaveLength(0);

    // Open popover and place the first completion onto the canvas.
    await act(async () => {
      await user.click(trigger);
    });

    const placeButtons = screen.getAllByRole("button", { name: "Place on canvas" });
    expect(placeButtons).toHaveLength(2);
    await act(async () => {
      await user.click(placeButtons[0]);
    });

    const placedImages = store
      .getState()
      .items.filter((item): item is ImageItem => item.type === "image");
    expect(placedImages).toHaveLength(1);
    expect(placedImages[0].assetId).toBe(assetA);
    expect(store.getState().recoverableCompletions).toHaveLength(1);
    expect(store.getState().recoverableCompletions[0].slotId).toBe(
      request.slotIds[1]
    );

    // Dismiss the remaining completion without adding it to the canvas.
    const dismissButton = screen.getByRole("button", { name: "Dismiss" });
    await act(async () => {
      await user.click(dismissButton);
    });

    expect(store.getState().recoverableCompletions).toHaveLength(0);
    expect(store.getState().items.filter((it) => it.type === "image")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /finished generation/i })).toBeNull();
  });

  it("restores a recoverable completion when placement is undone and redo history is cleared (F31)", async () => {
    const resolvers: Array<(value: { asset_ids: string[] }) => void> = [];
    rpcRequestMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve);
        })
    );

    const assetA = hex("e");
    const store = createCreativeCanvasStore(emptyDocument("board-f31"));

    const request = runImageGeneration(store, {
      prompt: "Golden rooftop",
      inputs: [],
      count: 1,
      model: defaultModel,
      aspectRatio: "16:9",
      resolution: "1K"
    });
    await flushAsync(2);

    // Undo and branch so the completion arrives orphaned.
    store.getState().undo();
    store.getState().addItems([
      {
        id: "n0",
        type: "text",
        x: 0,
        y: 0,
        width: 140,
        height: 32,
        content: "First branch",
        createdBy: "user"
      }
    ]);
    resolvers[0]({ asset_ids: [assetA] });
    await flushAsync(8);

    const slotId = request.slotIds[0];
    expect(store.getState().recoverableCompletions.map((e) => e.slotId)).toEqual([
      slotId
    ]);

    // Place the recovered completion onto the canvas.
    const placed = store.getState().placeRecoverableCompletion(slotId);
    expect(placed?.assetId).toBe(assetA);
    expect(store.getState().recoverableCompletions).toHaveLength(0);

    // Undo the placement -> recovery affordance is restored immediately.
    store.getState().undo();
    expect(store.getState().items.some((item) => item.id === slotId)).toBe(false);
    expect(store.getState().recoverableCompletions.map((e) => e.slotId)).toEqual([
      slotId
    ]);

    // Make an unrelated edit clearing redo history -> completion stays recoverable.
    store.getState().addItems([
      {
        id: "n1",
        type: "text",
        x: 20,
        y: 20,
        width: 140,
        height: 32,
        content: "Second branch",
        createdBy: "user"
      }
    ]);
    expect(store.getState().future).toHaveLength(0);
    expect(store.getState().recoverableCompletions.map((e) => e.slotId)).toEqual([
      slotId
    ]);

    // User can place it again after the second undo+branch.
    const placedAgain = store.getState().placeRecoverableCompletion(slotId);
    expect(placedAgain?.assetId).toBe(assetA);
    expect(store.getState().items.some((item) => item.id === placedAgain?.id)).toBe(
      true
    );
    expect(store.getState().recoverableCompletions).toHaveLength(0);
  });

  it("keeps reload-seeded recoverable completions reversible on undo and explicit on dismiss (F31)", () => {
    const seededAsset = hex("f");
    const doc = emptyDocument("board-f31-reload");
    doc.recoverableCompletions = [
      {
        slotId: "seeded-slot",
        assetId: seededAsset,
        mediaKey: "",
        kind: "image",
        prompt: "Reloaded render",
        width: 260,
        height: 160,
        completedAt: 1700000000000
      }
    ];
    const store = createCreativeCanvasStore(doc);

    const placed = store.getState().placeRecoverableCompletion("seeded-slot");
    expect(placed?.assetId).toBe(seededAsset);
    expect(store.getState().recoverableCompletions).toHaveLength(0);

    store.getState().undo();
    expect(store.getState().recoverableCompletions.map((e) => e.slotId)).toEqual([
      "seeded-slot"
    ]);

    // Redo puts the placed item back and hides the recovery notice again.
    store.getState().redo();
    expect(store.getState().items.some((item) => item.id === "seeded-slot")).toBe(
      true
    );
    expect(store.getState().recoverableCompletions).toHaveLength(0);

    // Undo then explicitly dismiss: stays dismissed even after branching.
    store.getState().undo();
    store.getState().dismissRecoverableCompletion("seeded-slot");
    store.getState().addItems([
      {
        id: "n2",
        type: "text",
        x: 0,
        y: 0,
        width: 100,
        height: 30,
        content: "After dismiss",
        createdBy: "user"
      }
    ]);
    expect(store.getState().recoverableCompletions).toHaveLength(0);
  });
});
