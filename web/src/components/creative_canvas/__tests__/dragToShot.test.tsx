import React from "react";
import { act, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "@mui/material/styles";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { Node, NodeChange, OnNodeDrag } from "@xyflow/react";
import type { Shot } from "@nodetool-ai/protocol";

import mockTheme from "../../../__mocks__/themeMock";
import { CreativeCanvas } from "../CreativeCanvas";
import {
  CreativeCanvasStoreContext,
  createCreativeCanvasStore,
  emptyDocument
} from "../CreativeCanvasStore";
import type { CanvasNode } from "../CanvasNodes";
import type {
  ImageItem,
  StoryboardShotItem,
  StoryboardStripItem
} from "../types";
import { trpc, trpcClient } from "../../../trpc/client";
import {
  blankStoryboardFields,
  useStoryboardStore
} from "../../../stores/storyboard/StoryboardStore";
import {
  clearDocumentSyncSubscribers,
  handleDocumentResourceChange
} from "../../../stores/documentSync";
import {
  hasStoryboardSaver,
  registerStoryboardSaver
} from "../../../hooks/storyboard/storyboardSaveRegistry";
import { useNotificationStore } from "../../../stores/NotificationStore";
import { asMock } from "../../../test-utils/doubles";

interface CapturedFlowProps {
  nodes: CanvasNode[];
  nodeTypes: Record<
    string,
    React.ComponentType<{ id: string; data: CanvasNode["data"]; selected: boolean }>
  >;
  onNodesChange?: (changes: NodeChange<CanvasNode>[]) => void;
  onNodeDragStart?: OnNodeDrag<CanvasNode>;
  onNodeDrag?: OnNodeDrag<CanvasNode>;
  onNodeDragStop?: OnNodeDrag<CanvasNode>;
}

let capturedFlow: CapturedFlowProps | null = null;

jest.mock("@xyflow/react", () => ({
  ReactFlow: (props: CapturedFlowProps & { children?: React.ReactNode }) => {
    capturedFlow = props;
    const ShotComponent = props.nodeTypes["storyboard-shot"];
    return (
      <div data-testid="mock-react-flow">
        {props.nodes
          .filter((node) => node.type === "storyboard-shot")
          .map((node) =>
            ShotComponent ? (
              <ShotComponent
                key={node.id}
                id={node.id}
                data={node.data}
                selected={Boolean(node.selected)}
              />
            ) : null
          )}
        {props.children}
      </div>
    );
  },
  Background: () => null,
  BackgroundVariant: { Dots: "dots" },
  Handle: () => null,
  MarkerType: { ArrowClosed: "arrowclosed" },
  NodeResizer: () => null,
  NodeToolbar: () => null,
  Position: { Top: "top", Bottom: "bottom", Left: "left", Right: "right" },
  ViewportPortal: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  useReactFlow: () => ({
    screenToFlowPosition: (point: { x: number; y: number }) => point,
    fitView: jest.fn(),
    getViewport: () => ({ x: 0, y: 0, zoom: 1 }),
    setViewport: jest.fn()
  }),
  useViewport: () => ({ x: 0, y: 0, zoom: 1 }),
  useInternalNode: () => null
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
  putMediaWithUrl: jest.fn()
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
  AgentPresenceLayer: () => null
}));

const getQuery = asMock(trpcClient.storyboards.get.query);
const updateMutate = asMock(trpcClient.storyboards.update.mutate);

const hex = (ch: string): string => ch.repeat(32);

const mouseAt = (clientX: number, clientY: number): MouseEvent =>
  new MouseEvent("mousemove", { clientX, clientY });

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
    capturedFlow = null;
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

    const getImgNode = (): Node<{ item: ImageItem }> => {
      const found = capturedFlow?.nodes.find((n) => n.id === "img-1");
      if (!found) {
        throw new Error("img-1 node missing");
      }
      return found as Node<{ item: ImageItem }>;
    };

    // 1. Grab picture on the wall.
    act(() => {
      const node = getImgNode();
      capturedFlow?.onNodeDragStart?.(mouseAt(80, 80), node, [node]);
    });
    expect(store.getState().dropTargetShotId).toBeNull();

    // 2. Drag picture over shot-2 (pointer at 700, 360 inside 628..824, 296..452).
    act(() => {
      capturedFlow?.onNodesChange?.([
        { id: "img-1", type: "position", position: { x: 560, y: 280 }, dragging: true }
      ]);
      const node = getImgNode();
      capturedFlow?.onNodeDrag?.(mouseAt(700, 360), node, [node]);
    });

    expect(store.getState().dropTargetShotId).toBe("sbshot:strip-1:shot-2");
    expect(view.getByTestId("storyboard-shot-node-shot-2")).toHaveAttribute(
      "data-drop-target",
      "true"
    );
    expect(view.getByText("Replace still")).toBeInTheDocument();
    expect(getImgNode().style?.opacity).toBe(0.55);

    // 3. Drag away from shot -> highlight and dimming clear.
    act(() => {
      const node = getImgNode();
      capturedFlow?.onNodeDrag?.(mouseAt(120, 120), node, [node]);
    });
    expect(store.getState().dropTargetShotId).toBeNull();
    expect(view.getByTestId("storyboard-shot-node-shot-2")).not.toHaveAttribute(
      "data-drop-target"
    );
    expect(getImgNode().style?.opacity).toBeUndefined();

    // 4. Drag back onto shot-2 and release.
    act(() => {
      const node = getImgNode();
      capturedFlow?.onNodeDrag?.(mouseAt(700, 360), node, [node]);
      capturedFlow?.onNodeDragStop?.(mouseAt(700, 360), node, [node]);
    });

    // Original immediately snaps back to its spot on the wall.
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

    const node = capturedFlow!.nodes.find((n) => n.id === "img-1")!;
    act(() => {
      capturedFlow?.onNodeDragStart?.(mouseAt(80, 80), node, [node]);
      capturedFlow?.onNodesChange?.([
        { id: "img-1", type: "position", position: { x: 180, y: 120 }, dragging: true }
      ]);
      capturedFlow?.onNodeDrag?.(mouseAt(200, 140), node, [node]);
      capturedFlow?.onNodeDragStop?.(mouseAt(200, 140), node, [node]);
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
    const node = capturedFlow!.nodes.find((n) => n.id === "img-1")!;
    act(() => {
      capturedFlow?.onNodeDragStart?.(mouseAt(80, 80), node, [node]);
      capturedFlow?.onNodesChange?.([
        { id: "img-1", type: "position", position: { x: 560, y: 280 }, dragging: true }
      ]);
      capturedFlow?.onNodeDrag?.(mouseAt(700, 360), node, [node]);
      capturedFlow?.onNodeDragStop?.(mouseAt(700, 360), node, [node]);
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
