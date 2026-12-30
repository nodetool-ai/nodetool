import fs from "node:fs";
import path from "node:path";
import React from "react";
import { act, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "@mui/material/styles";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { CanvasStageProps, ItemSpec, StageItem } from "@nodetool-ai/canvas-stage";
import type { Shot } from "@nodetool-ai/protocol";

import mockTheme from "../../../__mocks__/themeMock";
import { registerWebCreativeCanvasHost } from "../../workspace/creativeCanvasHostBridge";
import { CreativeCanvas } from "../CreativeCanvas";
import {
  CreativeCanvasStoreContext,
  createCreativeCanvasStore,
  emptyDocument
} from "../CreativeCanvasStore";
import type {
  CanvasItem,
  ImageItem,
  StoryboardShotItem,
  StoryboardStripItem
} from "../types";
import { trpc, trpcClient } from "../../../trpc/client";
import { blankStoryboardFields } from "@nodetool-ai/storyboard-editor/store";
import { useStoryboardStore } from "../../../editor_host/storyboard/StoryboardStore";
import {
  clearDocumentSyncSubscribers,
  handleDocumentResourceChange
} from "../../../stores/documentSync";
import {
  hasStoryboardSaver,
  registerStoryboardSaver
} from "../../../editor_host/storyboard/storyboardSaveRegistry";
import { useNotificationStore } from "../../../stores/NotificationStore";
import { asMock } from "../../../test-utils/doubles";

let capturedStage: CanvasStageProps | null = null;

jest.mock("@nodetool-ai/canvas-stage", () => ({
  CanvasStage: (props: CanvasStageProps) => {
    capturedStage = props;
    const shotSpec = props.specs.get("storyboard-shot");
    const imgSpec = props.specs.get("image");
    return (
      <div data-testid="mock-canvas-stage">
        {props.port.items
          .filter((item) => item.type === "storyboard-shot" || item.type === "image")
          .map((item) => {
            const spec = (item.type === "storyboard-shot" ? shotSpec : imgSpec) as
              | ItemSpec<unknown>
              | undefined;
            if (!spec) {
              return null;
            }
            return (
              <div key={item.id} className="nt-stage-tile" data-stage-item-id={item.id}>
                {spec.render({
                  item,
                  absoluteRect: { x: item.x, y: item.y, width: item.width, height: item.height },
                  selected: props.port.selectedIds.includes(item.id),
                  focused: false,
                  editable: props.port.editable,
                  isPreviewing: false,
                  zoom: props.port.camera?.zoom ?? 1
                })}
              </div>
            );
          })}
      </div>
    );
  },
  useStageKeyboard: () => ({
    tabStop: undefined,
    onKeyDown: jest.fn(),
    onFocus: jest.fn(),
    focusItem: jest.fn()
  })
}));

jest.mock("../../../trpc/client", () => ({
  trpc: { useUtils: jest.fn() },
  trpcClient: {
    storyboards: {
      get: { query: jest.fn() },
      create: { mutate: jest.fn() },
      update: { mutate: jest.fn() }
    }
  }
}));

jest.mock("../mediaStore", () => ({
  getMedia: jest.fn(),
  getMediaUrl: jest.fn<() => Promise<string | null>>().mockResolvedValue(null),
  useMediaUrl: () => null,
  loadImage: jest.fn(),
  putMediaWithUrl: jest.fn(),
  isImageUnsynced: () => false
}));

jest.mock("../CanvasSelectionUi", () => ({
  SelectionBar: () => null,
  PromptComposer: () => null,
  CanvasBottomComposer: () => null
}));

jest.mock("../CanvasToolbar", () => ({
  CanvasToolbar: () => null
}));

jest.mock("../AgentPresenceLayer", () => ({
  AgentPresenceOverlay: () => null,
  AgentPresenceScreenChip: () => null,
  AgentPresenceLayer: () => null
}));

const getQuery = asMock(trpcClient.storyboards.get.query);
const updateMutate = asMock(trpcClient.storyboards.update.mutate);

const hex = (ch: string): string => ch.repeat(32);

const makeShot = (id: string, index: number, patch: Partial<Shot> = {}): Shot => ({
  type: "shot",
  id,
  index,
  action: `Action ${index + 1}`,
  status: "planned",
  ...patch
});

const renderCanvas = (store: ReturnType<typeof createCreativeCanvasStore>) => {
  const testQueryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } }
  });
  return render(
    <QueryClientProvider client={testQueryClient}>
      <ThemeProvider theme={mockTheme}>
        <CreativeCanvasStoreContext.Provider value={store}>
          <CreativeCanvas active />
        </CreativeCanvasStoreContext.Provider>
      </ThemeProvider>
    </QueryClientProvider>
  );
};

describe("CreativeCanvas drag picture to storyboard shot (F4 & F2)", () => {
  const boardId = hex("b");
  const oldAssetId = hex("1");
  const newAssetId = hex("2");

  beforeEach(() => {
    jest.clearAllMocks();
    registerWebCreativeCanvasHost();
    capturedStage = null;
    clearDocumentSyncSubscribers();
    registerStoryboardSaver(boardId, null);
    useStoryboardStore.setState({ boards: {}, serverRevisions: {}, history: {} });
    useNotificationStore.setState({ notifications: [] });
    asMock(trpc.useUtils).mockReturnValue({
      storyboards: { list: { invalidate: jest.fn() } }
    });
    if (typeof globalThis.ResizeObserver === "undefined") {
      globalThis.ResizeObserver = class {
        observe(): void {}
        disconnect(): void {}
        unobserve(): void {}
      };
    }
  });

  const setupBoardAndCanvas = () => {
    const oldStill = {
      type: "image" as const,
      uri: `asset://${oldAssetId}`,
      asset_id: oldAssetId
    };
    const initialShots: Shot[] = [
      makeShot("shot-1", 0, { action: "Opening" }),
      makeShot("shot-2", 1, {
        slug: "The door",
        action: "The door swings open",
        keyframe: oldStill,
        keyframe_versions: [oldStill],
        status: "keyframe_ready"
      })
    ];

    let serverRevision = 1;
    let serverShots = initialShots.map((shot) => ({ ...shot }));
    const serverResponse = () => ({
      id: boardId,
      name: "Midnight Laundry",
      document: {
        screenplay: null,
        shots: serverShots.map((shot) => ({ ...shot })),
        brief: "",
        style: "",
        entityIds: [],
        aspectRatio: "16:9",
        setupStage: "done",
        genre: "",
        directorModel: null,
        imageModel: null,
        videoModel: null
      },
      timelineId: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: `rev-${serverRevision}`
    });

    getQuery.mockImplementation(async () => serverResponse());
    updateMutate.mockImplementation(
      async (input: { baseUpdatedAt?: string; document?: { shots?: Shot[] } }) => {
        if (input.baseUpdatedAt && input.baseUpdatedAt !== `rev-${serverRevision}`) {
          throw new Error("Storyboard was modified since last read");
        }
        serverRevision += 1;
        if (input.document?.shots) {
          serverShots = input.document.shots.map((shot) => ({ ...shot }));
        }
        return serverResponse();
      }
    );

    useStoryboardStore.getState().loadBoard(boardId, {
      ...blankStoryboardFields(),
      title: "Midnight Laundry",
      shots: initialShots
    });
    useStoryboardStore.getState().setServerRevision(boardId, "rev-1");

    const img: ImageItem = {
      id: "img-1",
      type: "image",
      x: 40,
      y: 40,
      width: 320,
      height: 180,
      mediaKey: "media-1",
      assetId: newAssetId,
      caption: "Chosen take",
      createdBy: "user"
    };
    const strip: StoryboardStripItem = {
      id: "strip-1",
      type: "storyboard-strip",
      storyboardId: boardId,
      x: 400,
      y: 200,
      width: 600,
      height: 300,
      createdBy: "user"
    };
    // Absolute shot rect is (400 + 228 = 628 .. 824, 200 + 96 = 296 .. 452).
    const shotNode: StoryboardShotItem = {
      id: "sbshot:strip-1:shot-2",
      type: "storyboard-shot",
      storyboardId: boardId,
      shotId: "shot-2",
      stripId: "strip-1",
      parentId: "strip-1",
      x: 228,
      y: 96,
      width: 196,
      height: 156,
      createdBy: "user"
    };

    const store = createCreativeCanvasStore({
      ...emptyDocument("canvas-1", "proj-1"),
      items: [img, strip, shotNode]
    });

    return {
      store,
      getServerState: () => ({ revision: serverRevision, shots: serverShots }),
      setServerState: (revision: number, shots: Shot[]) => {
        serverRevision = revision;
        serverShots = shots;
      }
    };
  };

  it("highlights the target shot during drag, places the still on drop, and snaps the picture back", async () => {
    const { store, getServerState } = setupBoardAndCanvas();
    const view = renderCanvas(store);

    // Wait for CanvasLinkedStoryboards sync to finish initial load.
    await waitFor(() => expect(hasStoryboardSaver(boardId)).toBe(true));
    await waitFor(() => expect(getQuery).toHaveBeenCalledTimes(1));

    const getImgStageItem = (): StageItem<CanvasItem> => {
      const found = capturedStage?.port.items.find((n) => n.id === "img-1");
      if (!found) {
        throw new Error("img-1 stage item missing");
      }
      return found as StageItem<CanvasItem>;
    };

    // 1. Grab picture on the wall.
    act(() => {
      const item = getImgStageItem();
      capturedStage?.port.onDragUpdate?.({
        phase: "start",
        ids: [item.id],
        pointer: { x: 80, y: 80 },
        positions: { [item.id]: { x: item.x, y: item.y } },
        items: capturedStage.port.items
      });
    });
    expect(store.getState().dropTargetShotId).toBeNull();

    // 2. Drag picture over shot-2 (pointer at 700, 360 inside 640..836, 304..460).
    act(() => {
      const item = getImgStageItem();
      capturedStage?.port.onDragUpdate?.({
        phase: "move",
        ids: [item.id],
        pointer: { x: 700, y: 360 },
        positions: { [item.id]: { x: 560, y: 280 } },
        items: capturedStage.port.items
      });
    });

    expect(store.getState().dropTargetShotId).toBe("sbshot:strip-1:shot-2");
    expect(view.getByTestId("storyboard-shot-node-shot-2")).toHaveAttribute(
      "data-drop-target",
      "true"
    );
    expect(view.getByText("Replace still")).toBeInTheDocument();
    const imgTile = view.container.querySelector('[data-stage-item-id="img-1"]');
    expect(imgTile).toHaveAttribute("data-dimmed", "true");
    const canvasCss = fs.readFileSync(
      path.resolve(__dirname, "../CreativeCanvas.css"),
      "utf8"
    );
    expect(canvasCss).toMatch(
      /\.nt-creative-canvas-stage \.nt-stage-tile\[data-dimmed="true"\]\s*\{[^}]*opacity:\s*0\.55;/
    );

    // 3. Drag away from shot -> highlight and dimming clear.
    act(() => {
      const item = getImgStageItem();
      capturedStage?.port.onDragUpdate?.({
        phase: "move",
        ids: [item.id],
        pointer: { x: 120, y: 120 },
        positions: { [item.id]: { x: 100, y: 100 } },
        items: capturedStage.port.items
      });
    });
    expect(store.getState().dropTargetShotId).toBeNull();
    expect(view.getByTestId("storyboard-shot-node-shot-2")).not.toHaveAttribute(
      "data-drop-target"
    );
    expect(imgTile).not.toHaveAttribute("data-dimmed");

    // 4. Drag back onto shot-2 and release -> returns "consumed" so stage rolls back preview.
    let commitResult: string | undefined;
    act(() => {
      const item = getImgStageItem();
      capturedStage?.port.onDragUpdate?.({
        phase: "move",
        ids: [item.id],
        pointer: { x: 700, y: 360 },
        positions: { [item.id]: { x: 560, y: 280 } },
        items: capturedStage.port.items
      });
      commitResult = capturedStage?.port.onCommitMove?.({
        moves: [{ base: item, x: 560, y: 280 }],
        pointer: { x: 700, y: 360 },
        source: "pointer"
      }) as string | undefined;
    });

    // Original immediately snaps back ("consumed") to its spot on the wall.
    expect(commitResult).toBe("consumed");
    expect(store.getState().dropTargetShotId).toBeNull();
    const returned = store.getState().items.find((it) => it.id === "img-1");
    expect(returned).toMatchObject({ x: 40, y: 40 });

    // Placement persists to the server, keeps old still as a version, and links provenance.
    await waitFor(() => {
      expect(getServerState().revision).toBe(2);
    });
    const serverShot = getServerState().shots.find((s) => s.id === "shot-2");
    expect(serverShot?.keyframe?.asset_id).toBe(newAssetId);
    expect(serverShot?.keyframe_versions?.map((v) => v.asset_id)).toEqual([
      oldAssetId,
      newAssetId
    ]);
    await waitFor(() => {
      const updatedImg = store.getState().items.find((it) => it.id === "img-1") as ImageItem;
      expect(updatedImg.status).toBe("approved");
      expect(updatedImg.usedInShot).toEqual({ storyboardId: boardId, shotId: "shot-2" });
    });
    expect(
      store
        .getState()
        .relationships.some(
          (rel) =>
            rel.type === "derived_from" &&
            rel.source === "img-1" &&
            rel.target === "sbshot:strip-1:shot-2" &&
            rel.label === "still"
        )
    ).toBe(true);
    // One clean canvas undo entry (the drag checkpoint was reverted before recording provenance).
    expect(store.getState().past).toHaveLength(1);
    view.unmount();
  });

  it("keeps the picture where it was dropped when released on empty canvas", async () => {
    const { store } = setupBoardAndCanvas();
    const view = renderCanvas(store);
    await waitFor(() => expect(hasStoryboardSaver(boardId)).toBe(true));

    const item = capturedStage!.port.items.find((n) => n.id === "img-1")!;
    act(() => {
      capturedStage?.port.onDragUpdate?.({
        phase: "move",
        ids: [item.id],
        pointer: { x: 200, y: 140 },
        positions: { [item.id]: { x: 180, y: 120 } },
        items: capturedStage.port.items
      });
      capturedStage?.port.onCommitMove?.({
        moves: [{ base: item, x: 180, y: 120 }],
        pointer: { x: 200, y: 140 },
        source: "pointer"
      });
    });

    expect(store.getState().items.find((it) => it.id === "img-1")).toMatchObject({
      x: 180,
      y: 120
    });
    expect(updateMutate).not.toHaveBeenCalled();
    view.unmount();
  });

  it("keeps a canvas strip synced with external agent edits before a drop (F2)", async () => {
    const { store, getServerState, setServerState } = setupBoardAndCanvas();
    const view = renderCanvas(store);

    await waitFor(() => expect(hasStoryboardSaver(boardId)).toBe(true));
    await waitFor(() => expect(getQuery).toHaveBeenCalledTimes(1));

    // Agent updates the storyboard on the server while no storyboard tab is open.
    const oldStill = {
      type: "image" as const,
      uri: `asset://${oldAssetId}`,
      asset_id: oldAssetId
    };
    setServerState(2, [
      makeShot("shot-1", 0, { action: "Agent rewrote shot 1" }),
      makeShot("shot-2", 1, {
        slug: "The door",
        action: "The door swings open",
        keyframe: oldStill,
        keyframe_versions: [oldStill],
        status: "keyframe_ready"
      })
    ]);

    act(() => {
      handleDocumentResourceChange("storyboard", {
        event: "updated",
        id: boardId,
        updatedAt: "rev-2"
      });
    });

    await waitFor(() => {
      expect(useStoryboardStore.getState().serverRevisions[boardId]).toBe("rev-2");
    });
    expect(
      useStoryboardStore.getState().getBoard(boardId)?.shots[0].action
    ).toBe("Agent rewrote shot 1");

    // Drag and drop a still onto shot-2 — saves cleanly on rev-2 -> rev-3 without conflict.
    const item = capturedStage!.port.items.find((n) => n.id === "img-1")!;
    act(() => {
      capturedStage?.port.onDragUpdate?.({
        phase: "move",
        ids: [item.id],
        pointer: { x: 700, y: 360 },
        positions: { [item.id]: { x: 560, y: 280 } },
        items: capturedStage.port.items
      });
      capturedStage?.port.onCommitMove?.({
        moves: [{ base: item, x: 560, y: 280 }],
        pointer: { x: 700, y: 360 },
        source: "pointer"
      });
    });

    await waitFor(() => {
      expect(getServerState().revision).toBe(3);
    });
    expect(getServerState().shots[0].action).toBe("Agent rewrote shot 1");
    expect(getServerState().shots[1].keyframe?.asset_id).toBe(newAssetId);
    expect(updateMutate).toHaveBeenCalledTimes(1);
    view.unmount();
  });
});
