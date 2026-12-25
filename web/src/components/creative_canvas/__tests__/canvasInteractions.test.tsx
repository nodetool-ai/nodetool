import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "@mui/material/styles";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { NodeProps } from "@xyflow/react";
import type { Shot } from "@nodetool-ai/protocol";
import { shortResourceId } from "@nodetool-ai/protocol";

import mockTheme from "../../../__mocks__/themeMock";
import { createCanvasAgentHandler } from "../canvasAgentBridge";
import { canvasNodeTypes, type CanvasNode } from "../CanvasNodes";
import { SelectionBar } from "../CanvasSelectionUi";
import { compareSelection, setDecision } from "../commands";
import { CreativeCanvas } from "../CreativeCanvas";
import {
  CreativeCanvasStoreContext,
  createCreativeCanvasStore,
  emptyDocument,
  isCanvasItemHidden
} from "../CreativeCanvasStore";
import {
  StoryboardStripNode,
  computeStripLayout,
  storyboardShotNodeId
} from "../StoryboardStripNode";
import { loadImage, putMediaWithUrl } from "../mediaStore";
import type {
  CanvasRelationship,
  ImageItem,
  InkItem,
  NoteItem,
  SlotItem,
  StoryboardShotItem,
  StoryboardStripItem,
  SvgItem,
  TextItem
} from "../types";
import { useAssetStore } from "../../../stores/AssetStore";
import { initKeyListeners, useKeyPressedStore } from "../../../stores/KeyPressedStore";
import {
  blankStoryboardFields,
  useStoryboardStore
} from "../../../stores/storyboard/StoryboardStore";
import { trpcClient } from "../../../trpc/client";
import { resolveMediaUri } from "../../../utils/resolveMediaUri";
import { asMock } from "../../../test-utils/doubles";

interface CapturedFlowProps {
  nodes: CanvasNode[];
  edges: Array<{ id: string; source: string; target: string }>;
  onDelete?: (args: {
    nodes: CanvasNode[];
    edges: Array<{ id: string; source: string; target: string }>;
  }) => void;
}

let capturedFlow: CapturedFlowProps | null = null;

jest.mock("@xyflow/react", () => ({
  ReactFlow: (props: CapturedFlowProps & { children?: React.ReactNode }) => {
    capturedFlow = props;
    return <div data-testid="mock-react-flow">{props.children}</div>;
  },
  Background: () => null,
  BackgroundVariant: { Dots: "dots" },
  Handle: () => null,
  MarkerType: { ArrowClosed: "arrowclosed" },
  NodeResizer: () => null,
  NodeToolbar: ({
    children,
    isVisible
  }: {
    children?: React.ReactNode;
    isVisible?: boolean;
  }) => (isVisible ? <div data-testid="mock-node-toolbar">{children}</div> : null),
  Position: { Top: "top", Bottom: "bottom", Left: "left", Right: "right" },
  ViewportPortal: ({ children }: { children?: React.ReactNode }) => (
    <>{children}</>
  ),
  useReactFlow: () => ({
    screenToFlowPosition: (point: { x: number; y: number }) => point,
    flowToScreenPosition: (point: { x: number; y: number }) => point,
    fitView: jest.fn(),
    getViewport: () => ({ x: 0, y: 0, zoom: 1 }),
    setViewport: jest.fn()
  }),
  useViewport: () => ({ x: 0, y: 0, zoom: 1 }),
  useStore: () => 800,
  useInternalNode: () => null
}));

jest.mock("../../../trpc/client", () => ({
  trpc: {
    useUtils: jest.fn(),
    scripts: {
      get: {
        useQuery: () => ({ data: undefined })
      }
    }
  },
  trpcClient: {
    storyboards: {
      get: { query: jest.fn() },
      create: { mutate: jest.fn() },
      update: { mutate: jest.fn() }
    },
    assets: {
      get: { query: jest.fn() }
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

jest.mock("../../../utils/resolveMediaUri", () => ({
  resolveMediaUri: jest.fn(),
  resolveStaticMediaUri: jest.fn(() => "https://assets.example/test.png"),
  asResolvedMediaUrl: (url: string | null | undefined) => url || null
}));

jest.mock("../AgentPresenceLayer", () => ({
  AgentPresenceLayer: () => null
}));

const storyboardGetQuery = asMock(trpcClient.storyboards.get.query);
const loadImageMock = asMock(loadImage);
const putMediaWithUrlMock = asMock(putMediaWithUrl);
const resolveMediaUriMock = asMock(resolveMediaUri);

const hex = (ch: string): string => ch.repeat(32);

const makeShot = (id: string, index: number, sceneId?: string): Shot => ({
  type: "shot",
  id,
  index,
  scene_id: sceneId,
  action: `Action ${index + 1}`,
  status: "planned"
});

const makeImage = (id: string, x = 0): ImageItem => ({
  id,
  type: "image",
  x,
  y: 0,
  width: 240,
  height: 160,
  mediaKey: `media-${id}`,
  assetId: hex("1"),
  createdBy: "user"
});

const makeSvg = (id: string): SvgItem => ({
  id,
  type: "svg",
  x: 0,
  y: 0,
  width: 300,
  height: 200,
  svg: '<svg viewBox="0 0 10 10"><rect width="10" height="10" /></svg>',
  title: "Diagram",
  createdBy: "agent"
});

const makeText = (id: string): TextItem => ({
  id,
  type: "text",
  x: 0,
  y: 0,
  width: 200,
  height: 32,
  content: "Heading",
  createdBy: "user"
});

const wrap = (
  store: ReturnType<typeof createCreativeCanvasStore>,
  ui: React.ReactElement
) => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } }
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider theme={mockTheme}>
        <CreativeCanvasStoreContext.Provider value={store}>
          {ui}
        </CreativeCanvasStoreContext.Provider>
      </ThemeProvider>
    </QueryClientProvider>
  );
};

describe("Creative canvas interactions and safeguards", () => {
  let releaseKeys: (() => void) | null = null;

  beforeEach(() => {
    jest.clearAllMocks();
    capturedFlow = null;
    useStoryboardStore.setState({ boards: {}, serverRevisions: {}, history: {} });
    useKeyPressedStore.setState({
      pressedKeys: new Set(),
      lastPressedKey: null,
      keyPressCount: {},
      isPaused: false
    });
    releaseKeys = initKeyListeners();
  });

  afterEach(() => {
    releaseKeys?.();
    releaseKeys = null;
  });

  it("O-FE-7: pressing Enter on a focused toolbar button activates it and does not open the prompt composer", async () => {
    const store = createCreativeCanvasStore(emptyDocument("board-keys"));
    const user = userEvent.setup();
    wrap(store, <CreativeCanvas active />);

    const penButton = screen.getByRole("button", { name: /^pen:/i });
    act(() => {
      penButton.focus();
    });
    expect(document.activeElement).toBe(penButton);

    await act(async () => {
      await user.keyboard("{Enter}");
    });

    expect(store.getState().tool).toBe("pen");
    expect(store.getState().composerOpen).toBe(false);

    // Single-key canvas shortcuts must not hijack focus while a toolbar button is focused.
    await act(async () => {
      await user.keyboard("h");
    });
    expect(store.getState().tool).toBe("pen");

    // Pressing Enter when focus returns to the canvas body opens the prompt composer.
    act(() => {
      penButton.blur();
    });
    expect(document.activeElement).toBe(document.body);
    await act(async () => {
      await user.keyboard("{Enter}");
    });
    expect(store.getState().composerOpen).toBe(true);
  });

  it("O-FE-8 & O-FE-17: storyboard shots are undeletable and deleting nodes + edges is one atomic undo step", () => {
    const strip: StoryboardStripItem = {
      id: "strip-1",
      type: "storyboard-strip",
      storyboardId: hex("2"),
      x: 0,
      y: 0,
      width: 500,
      height: 240,
      createdBy: "user"
    };
    const shot: StoryboardShotItem = {
      id: storyboardShotNodeId("strip-1", "shot-1"),
      type: "storyboard-shot",
      storyboardId: hex("2"),
      shotId: "shot-1",
      stripId: "strip-1",
      parentId: "strip-1",
      x: 24,
      y: 92,
      width: 196,
      height: 156,
      createdBy: "user"
    };
    const shotNote: NoteItem = {
      id: "note-on-shot",
      type: "note",
      parentId: shot.id,
      pin: { x: 0.5, y: 0.5 },
      x: 210,
      y: 12,
      width: 180,
      height: 72,
      content: "Keep lighting warm",
      createdBy: "user"
    };
    const img = makeImage("img-1", 600);
    const note = makeText("txt-1");
    const rel: CanvasRelationship = {
      id: "rel-1",
      source: note.id,
      target: img.id,
      type: "annotation"
    };

    const store = createCreativeCanvasStore({
      ...emptyDocument("board-del"),
      items: [strip, shot, shotNote, img, note],
      relationships: [rel]
    });

    wrap(store, <CreativeCanvas active />);
    expect(capturedFlow).not.toBeNull();

    const shotNode = capturedFlow!.nodes.find((n) => n.id === shot.id);
    const imgNode = capturedFlow!.nodes.find((n) => n.id === img.id);
    expect(shotNode?.deletable).toBe(false);
    expect(imgNode?.deletable).toBe(true);

    // Attempting to delete the storyboard shot leaves it and its child note untouched.
    act(() => {
      capturedFlow!.onDelete?.({ nodes: [shotNode!], edges: [] });
    });
    expect(store.getState().itemsById[shot.id]).toBeDefined();
    expect(store.getState().itemsById[shotNote.id]).toBeDefined();
    expect(store.getState().past).toHaveLength(0);

    // Deleting an image and an unrelated edge together produces ONE undo step.
    const relEdge = capturedFlow!.edges.find((e) => e.id === rel.id)!;
    act(() => {
      capturedFlow!.onDelete?.({ nodes: [imgNode!], edges: [relEdge] });
    });
    expect(store.getState().itemsById[img.id]).toBeUndefined();
    expect(store.getState().relationships).toHaveLength(0);
    expect(store.getState().past).toHaveLength(1);

    // A single undo restores both the image and the relationship.
    act(() => {
      store.getState().undo();
    });
    expect(store.getState().itemsById[img.id]).toBeDefined();
    expect(store.getState().relationships.map((r) => r.id)).toEqual([rel.id]);
  });

  it("O-FE-8 & O-FE-10: SelectionBar hides Delete on shot-only selection and never offers Compare on shots", () => {
    const shotA: StoryboardShotItem = {
      id: storyboardShotNodeId("strip-1", "shot-a"),
      type: "storyboard-shot",
      storyboardId: hex("2"),
      shotId: "shot-a",
      stripId: "strip-1",
      parentId: "strip-1",
      x: 24,
      y: 92,
      width: 196,
      height: 156,
      createdBy: "user"
    };
    const shotB: StoryboardShotItem = {
      ...shotA,
      id: storyboardShotNodeId("strip-1", "shot-b"),
      shotId: "shot-b",
      x: 244
    };
    const store = createCreativeCanvasStore({
      ...emptyDocument("board-sel-shots"),
      items: [shotA, shotB]
    });
    store.getState().setSelection([shotA.id, shotB.id]);

    wrap(store, <SelectionBar onOpenComposer={jest.fn()} />);

    expect(screen.queryByRole("button", { name: /^delete$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /compare side by side/i })).toBeNull();

    // Direct compareSelection command also ignores storyboard shots cleanly.
    const revBefore = store.getState().revision;
    compareSelection(store);
    expect(store.getState().revision).toBe(revBefore);
    expect(store.getState().items.filter((i) => i.type === "frame")).toHaveLength(0);
    expect(store.getState().itemsById[shotA.id]?.parentId).toBe("strip-1");
  });

  it("O-FE-9: collapsing a scene hides child notes and ink without rendering at origin, and expanding restores them in place", () => {
    const boardId = hex("3");
    const sceneId = "scene-1";
    const board = {
      ...blankStoryboardFields(),
      id: boardId,
      title: "Laundry",
      updatedAt: 1,
      screenplay: {
        type: "screenplay" as const,
        id: "sp-1",
        title: "Laundry",
        scenes: [{ type: "scene" as const, id: sceneId, slugline: "INT. LAUNDROMAT" }],
        shots: [makeShot("shot-1", 0, sceneId)]
      },
      shots: [makeShot("shot-1", 0, sceneId)]
    };

    const strip: StoryboardStripItem = {
      id: "strip-1",
      type: "storyboard-strip",
      storyboardId: boardId,
      x: 400,
      y: 300,
      width: 460,
      height: 240,
      createdBy: "user"
    };
    const expandedLayout = computeStripLayout(strip, board);
    const shotNode = expandedLayout.shots[0];
    const pinnedNote: NoteItem = {
      id: "note-1",
      type: "note",
      parentId: shotNode.id,
      pin: { x: 0.4, y: 0.6 },
      x: 12,
      y: 18,
      width: 180,
      height: 72,
      content: "Tighter crop",
      createdBy: "user"
    };
    const shotInk: InkItem = {
      id: "ink-1",
      type: "ink",
      parentId: shotNode.id,
      x: 10,
      y: 14,
      width: 40,
      height: 30,
      points: [
        [0, 0],
        [40, 30]
      ],
      createdBy: "user"
    };

    const store = createCreativeCanvasStore({
      ...emptyDocument("board-collapse"),
      items: [strip, shotNode, pinnedNote, shotInk]
    });

    wrap(store, <CreativeCanvas active />);
    expect(capturedFlow!.nodes.map((n) => n.id)).toEqual(
      expect.arrayContaining([strip.id, shotNode.id, pinnedNote.id, shotInk.id])
    );

    // Collapse the scene.
    const collapsedStrip: StoryboardStripItem = {
      ...strip,
      collapsedSceneIds: [sceneId]
    };
    const collapsedLayout = computeStripLayout(collapsedStrip, board);
    expect(collapsedLayout.shots).toHaveLength(0);
    expect(collapsedLayout.collapsedShotIds).toEqual([shotNode.id]);

    act(() => {
      store.getState().syncStoryboardShots(
        strip.id,
        collapsedLayout.shots,
        { width: collapsedLayout.width, height: collapsedLayout.height },
        collapsedLayout.collapsedShotIds
      );
    });

    // Shot children stay preserved in the document with their relative coords,
    // but are hidden from React Flow nodes (never rendered at origin!).
    expect(store.getState().itemsById[pinnedNote.id]).toMatchObject({
      parentId: shotNode.id,
      x: 12,
      y: 18
    });
    expect(store.getState().itemsById[shotInk.id]).toMatchObject({
      parentId: shotNode.id,
      x: 10,
      y: 14
    });
    expect(
      isCanvasItemHidden(
        store.getState().itemsById[pinnedNote.id],
        store.getState().itemsById,
        store.getState().hiddenParentIds
      )
    ).toBe(true);
    expect(capturedFlow!.nodes.map((n) => n.id)).toEqual([strip.id]);

    // Expand the scene again: shot and both children return at their original positions.
    act(() => {
      store.getState().syncStoryboardShots(
        strip.id,
        expandedLayout.shots,
        { width: expandedLayout.width, height: expandedLayout.height },
        expandedLayout.collapsedShotIds
      );
    });

    expect(capturedFlow!.nodes.map((n) => n.id)).toEqual(
      expect.arrayContaining([strip.id, shotNode.id, pinnedNote.id, shotInk.id])
    );
    const restoredNote = capturedFlow!.nodes.find((n) => n.id === pinnedNote.id);
    const restoredInk = capturedFlow!.nodes.find((n) => n.id === shotInk.id);
    expect(restoredNote?.parentId).toBe(shotNode.id);
    expect(restoredNote?.position).toEqual({ x: 12, y: 18 });
    expect(restoredInk?.parentId).toBe(shotNode.id);
    expect(restoredInk?.position).toEqual({ x: 10, y: 14 });

    // Truly deleting the shot from the board cleans up its orphaned children.
    act(() => {
      store.getState().syncStoryboardShots(strip.id, [], { width: 460, height: 220 }, []);
    });
    expect(store.getState().itemsById[pinnedNote.id]).toBeUndefined();
    expect(store.getState().itemsById[shotInk.id]).toBeUndefined();
  });

  it("O-FE-11: setDecision supports svg items and avoids empty undo steps on no-op", () => {
    const svg = makeSvg("svg-1");
    const txt = makeText("txt-1");
    const store = createCreativeCanvasStore({
      ...emptyDocument("board-svg-decision"),
      items: [svg, txt]
    });

    // Picking an SVG updates status and creates one undo step.
    setDecision(store, [svg.id], "picked");
    expect((store.getState().itemsById[svg.id] as SvgItem).status).toBe("picked");
    expect(store.getState().past).toHaveLength(1);

    // Undo creates a future entry.
    store.getState().undo();
    expect(store.getState().future).toHaveLength(1);
    const pastLenBefore = store.getState().past.length;
    const revBefore = store.getState().revision;

    // Calling setDecision on non-decidable items is a no-op: no undo step pushed and redo future preserved!
    setDecision(store, [txt.id], "picked");
    expect(store.getState().past).toHaveLength(pastLenBefore);
    expect(store.getState().future).toHaveLength(1);
    expect(store.getState().revision).toBe(revBefore);
  });

  it("O-FE-13: agent bridge resolves a 12-char short asset id to its full 32-char id before storing", async () => {
    const fullAssetId = "abcdef0123456789abcdef0123456789";
    const shortId = shortResourceId(fullAssetId);
    expect(shortId).toHaveLength(12);

    const getAssetSpy = jest
      .spyOn(useAssetStore.getState(), "get")
      .mockResolvedValue({
        id: fullAssetId,
        get_url: "https://assets.example/full.png"
      } as Awaited<ReturnType<ReturnType<typeof useAssetStore.getState>["get"]>>);

    resolveMediaUriMock.mockResolvedValue("https://assets.example/full.png");
    putMediaWithUrlMock.mockResolvedValue("blob:loaded-image");
    loadImageMock.mockResolvedValue({ width: 512, height: 512 } as HTMLImageElement);

    const originalFetch = global.fetch;
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      blob: async () => new Blob(["img"], { type: "image/png" })
    })) as unknown as typeof fetch;

    try {
      const store = createCreativeCanvasStore(emptyDocument("board-short-id"));
      const agent = createCanvasAgentHandler(store, {
        fitToItems: jest.fn(),
        viewportCenter: () => ({ x: 0, y: 0 })
      });

      const result = await agent.addImages({
        images: [{ image: shortId, caption: "Resolved" }]
      });
      expect(getAssetSpy).toHaveBeenCalledWith(shortId);
      const created = store.getState().itemsById[result.item_ids[0]] as ImageItem;
      expect(created.assetId).toBe(fullAssetId);
      expect(created.assetId).toHaveLength(32);

      // Unresolved/ambiguous short id must reject instead of storing a 12-char prefix.
      getAssetSpy.mockRejectedValueOnce(new Error("Ambiguous asset prefix"));
      await expect(
        agent.addImages({ images: [{ image: shortId }] })
      ).rejects.toThrow(/ambiguous/i);
    } finally {
      global.fetch = originalFetch;
      getAssetSpy.mockRestore();
    }
  });

  it("O-FE-14: SlotNodeView and StoryboardStripNode render ErrorBanner with working Retry", async () => {
    const failedSlot: SlotItem = {
      id: "slot-err",
      type: "slot",
      requestId: "req-1",
      index: 0,
      x: 0,
      y: 0,
      width: 260,
      height: 160,
      error: "Provider timed out",
      createdBy: "user"
    };
    const store = createCreativeCanvasStore({
      ...emptyDocument("board-errors"),
      items: [failedSlot]
    });
    const SlotNode = canvasNodeTypes.slot;
    const { unmount } = wrap(
      store,
      <SlotNode
        {...({
          id: failedSlot.id,
          type: "slot",
          data: { item: failedSlot },
          selected: false
        } as unknown as NodeProps<CanvasNode>)}
      />
    );

    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText("Provider timed out")).toBeTruthy();
    expect(screen.getByRole("button", { name: /retry/i })).toBeTruthy();
    unmount();

    // StoryboardStripNode load failure renders ErrorBanner and Retry reloads the board.
    const boardId = hex("9");
    storyboardGetQuery
      .mockRejectedValueOnce(new Error("Network offline"))
      .mockResolvedValueOnce({
        id: boardId,
        projectId: "proj-1",
        name: "Recovered Board",
        document: {
          shots: [makeShot("shot-1", 0)],
          screenplay: {
            type: "screenplay",
            id: "sp-rec",
            title: "Recovered Board",
            scenes: [],
            shots: [makeShot("shot-1", 0)]
          }
        },
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:01.000Z"
      } as unknown as Awaited<ReturnType<typeof trpcClient.storyboards.get.query>>);

    const strip: StoryboardStripItem = {
      id: "strip-err",
      type: "storyboard-strip",
      storyboardId: boardId,
      x: 0,
      y: 0,
      width: 460,
      height: 220,
      createdBy: "user"
    };
    const stripStore = createCreativeCanvasStore({
      ...emptyDocument("board-strip-err"),
      items: [strip]
    });

    wrap(
      stripStore,
      <StoryboardStripNode
        {...({
          id: strip.id,
          type: "storyboard-strip",
          data: { item: strip },
          selected: false
        } as unknown as NodeProps<CanvasNode>)}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole("alert")).toBeTruthy();
    });
    const retryBtn = screen.getByRole("button", { name: /try again|retry/i });
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(screen.getByText("Recovered Board")).toBeTruthy();
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
