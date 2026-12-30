import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "@mui/material/styles";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { CanvasStageProps, StageSlotContext } from "@nodetool-ai/canvas-stage";
import { absoluteRects } from "@nodetool-ai/canvas-core/layout";
import type { Shot } from "@nodetool-ai/protocol";
import { shortResourceId } from "@nodetool-ai/protocol";

import mockTheme from "../../../__mocks__/themeMock";
import { createCanvasAgentHandler } from "../canvasAgentBridge";
import { boardRegion, captureBoard, tagAnchors } from "../canvasCapture";
import { canvasNodeTypes, type CanvasNodeProps } from "../CanvasNodes";
import { SelectionBar } from "../CanvasSelectionUi";
import { CanvasTagLayer } from "../CanvasTagLayer";
import { compareSelection, setDecision } from "../commands";
import { registerWebCreativeCanvasHost } from "../../workspace/creativeCanvasHostBridge";
import { CanvasLinkedStoryboards, CreativeCanvas } from "../CreativeCanvas";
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
import { Z_INDEX } from "../../ui_primitives";
import { useAssetStore } from "../../../stores/AssetStore";
import { initKeyListeners, useKeyPressedStore } from "../../../stores/KeyPressedStore";
import { blankStoryboardFields } from "@nodetool-ai/storyboard-editor/store";
import { useStoryboardStore } from "../../../editor_host/storyboard/StoryboardStore";
import { trpcClient } from "../../../trpc/client";
import { resolveMediaUri } from "../../../utils/resolveMediaUri";
import { asMock } from "../../../test-utils/doubles";

let capturedStage: CanvasStageProps | null = null;

jest.mock("@nodetool-ai/canvas-stage", () => ({
  CanvasStage: (props: CanvasStageProps) => {
    capturedStage = props;
    const camera = props.port.camera ?? { x: 0, y: 0, zoom: 1 };
    const slot: StageSlotContext = {
      items: props.port.items,
      itemsById: new Map(props.port.items.map((item) => [item.id, item])),
      absoluteRects: absoluteRects(props.port.items),
      camera,
      size: { width: 1000, height: 800 },
      selectedIds: props.port.selectedIds,
      isInteracting: false
    };
    return (
      <div data-testid="mock-canvas-stage">
        {props.edges?.(slot)}
        {props.overlay?.(slot)}
        {props.screenOverlay?.(slot)}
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
  AgentPresenceOverlay: () => null,
  AgentPresenceScreenChip: () => null,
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
    registerWebCreativeCanvasHost();
    capturedStage = null;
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

  it.each(["text", "note"] as const)("keeps the %s tool active after a rejected placement", (tool) => {
    const store = createCreativeCanvasStore(emptyDocument("board-placement"));
    store.getState().setTool(tool);
    wrap(store, <CreativeCanvas active />);

    const toolHandler = capturedStage!.tools!.get(tool)!;
    const makeCtx = () => ({
      camera: { x: 0, y: 0, zoom: 1 },
      size: { width: 1000, height: 800 },
      items: capturedStage!.port.items,
      absoluteRects: absoluteRects(capturedStage!.port.items),
      selectedIds: capturedStage!.port.selectedIds,
      editable: true,
      screenToCanvas: (pt: { x: number; y: number }) => pt,
      canvasToScreen: (pt: { x: number; y: number }) => pt,
      hitTestItem: () => undefined
    });

    act(() =>
      toolHandler.onPointerDown?.(
        { button: 0, clientX: Number.NaN, clientY: 100, target: null } as unknown as React.PointerEvent,
        makeCtx()
      )
    );
    expect(store.getState()).toMatchObject({
      items: [],
      selectedIds: [],
      editingId: null,
      tool
    });

    act(() =>
      toolHandler.onPointerDown?.(
        { button: 0, clientX: 100, clientY: 100, target: null } as unknown as React.PointerEvent,
        makeCtx()
      )
    );
    const { items, editingId, selectedIds } = store.getState();
    expect(items).toHaveLength(1);
    expect(items[0].type).toBe(tool);
    expect(editingId).toBe(items[0].id);
    expect(selectedIds).toEqual([items[0].id]);
    expect(store.getState().tool).toBe("select");
  });

  it("O-FE-7, O-FE-36 & O-FE-41: toolbar buttons keep activation keys, allow single-key canvas shortcuts, block dialogs/inputs, and support Shift+/", async () => {
    const store = createCreativeCanvasStore(emptyDocument("board-keys"));
    const user = userEvent.setup();
    wrap(
      store,
      <>
        <button type="button" data-testid="outside-button">
          Outside canvas
        </button>
        <div role="dialog" aria-label="Test dialog">
          <button type="button" data-testid="dialog-button">
            Dialog action
          </button>
        </div>
        <CreativeCanvas active />
      </>
    );

    const penButton = screen.getByRole("button", { name: /^pen:/i });
    act(() => {
      penButton.focus();
    });
    expect(document.activeElement).toBe(penButton);

    // Pressing Enter on a focused toolbar button activates it and does not open the composer.
    await act(async () => {
      await user.keyboard("{Enter}");
    });
    expect(store.getState().tool).toBe("pen");
    expect(store.getState().composerOpen).toBe(false);

    // O-FE-36: clicking a toolbar button keeps single-key canvas shortcuts working (V and Escape).
    await act(async () => {
      await user.click(penButton);
    });
    expect(document.activeElement).toBe(penButton);
    expect(store.getState().tool).toBe("pen");

    await act(async () => {
      await user.keyboard("v");
    });
    expect(store.getState().tool).toBe("select");

    await act(async () => {
      await user.click(penButton);
    });
    expect(store.getState().tool).toBe("pen");

    await act(async () => {
      await user.keyboard("{Escape}");
    });
    expect(store.getState().tool).toBe("select");

    // Focused text input inside the canvas blocks single-key canvas shortcuts.
    const titleLabel = screen.getByText("Untitled canvas");
    await act(async () => {
      await user.dblClick(titleLabel);
    });
    const titleInput = screen.getByRole("textbox", { name: "Canvas title" });
    expect(document.activeElement).toBe(titleInput);
    await act(async () => {
      fireEvent.keyDown(titleInput, { key: "p" });
      fireEvent.keyUp(titleInput, { key: "p" });
    });
    expect(store.getState().tool).toBe("select");
    act(() => {
      titleInput.blur();
    });

    // Focused buttons inside dialogs or outside the canvas still block single-key canvas shortcuts.
    const dialogButton = screen.getByTestId("dialog-button");
    act(() => {
      dialogButton.focus();
    });
    await act(async () => {
      await user.keyboard("p");
    });
    expect(store.getState().tool).toBe("select");

    const outsideButton = screen.getByTestId("outside-button");
    act(() => {
      outsideButton.focus();
    });
    await act(async () => {
      await user.keyboard("p");
    });
    expect(store.getState().tool).toBe("select");

    // Pressing Enter when focus returns to the canvas body opens the prompt composer.
    act(() => {
      outsideButton.blur();
    });
    expect(document.activeElement).toBe(document.body);
    await act(async () => {
      await user.keyboard("{Enter}");
    });
    expect(store.getState().composerOpen).toBe(true);

    act(() => {
      store.getState().setComposerOpen(false);
    });

    // O-FE-41: Shift+/ (German/European keyboard layout) opens the composer.
    act(() => {
      fireEvent.keyDown(window, { key: "Shift", shiftKey: true });
      fireEvent.keyDown(window, { key: "/", shiftKey: true });
      fireEvent.keyUp(window, { key: "/", shiftKey: true });
      fireEvent.keyUp(window, { key: "Shift", shiftKey: false });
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

    const view = wrap(store, <CreativeCanvas active />);
    expect(capturedStage).not.toBeNull();

    // Attempting to delete a selected storyboard shot leaves it and its child note untouched.
    act(() => {
      store.getState().setSelection([shot.id]);
    });
    act(() => {
      fireEvent.keyDown(document.body, { key: "Delete" });
    });
    expect(store.getState().itemsById[shot.id]).toBeDefined();
    expect(store.getState().itemsById[shotNote.id]).toBeDefined();
    expect(store.getState().past).toHaveLength(0);

    // Selecting the raised edge and an image and pressing Delete produces ONE undo step.
    const edgeHit = view.container.querySelector('[data-edge-id="rel-1"] [data-stage-interactive="drag select"]');
    expect(edgeHit).not.toBeNull();
    act(() => {
      fireEvent.click(edgeHit!);
    });
    act(() => {
      store.getState().setSelection([img.id]);
    });
    act(() => {
      fireEvent.keyDown(document.body, { key: "Delete" });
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
      text: "Warm rim light",
      points: [
        [0, 0],
        [40, 30]
      ],
      createdBy: "user"
    };
    const shotArrow: CanvasRelationship = {
      id: "arrow-on-shot",
      source: pinnedNote.id,
      target: shotNode.id,
      type: "annotation",
      label: "frame tighter"
    };

    const store = createCreativeCanvasStore({
      ...emptyDocument("board-collapse"),
      items: [strip, shotNode, pinnedNote, shotInk],
      relationships: [shotArrow]
    });
    const agent = createCanvasAgentHandler(store, {
      fitToItems: jest.fn(),
      viewportCenter: () => ({ x: 0, y: 0 })
    });

    wrap(store, <CreativeCanvas active />);
    expect(capturedStage!.port.items.map((n) => n.id)).toEqual(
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
    expect(collapsedLayout.hiddenShotIds).toEqual([shotNode.id]);

    act(() => {
      store.getState().syncStoryboardShots(
        strip.id,
        collapsedLayout.shots,
        { width: collapsedLayout.width, height: collapsedLayout.height },
        collapsedLayout.hiddenShotIds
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
    expect(capturedStage!.port.items.map((n) => n.id)).toEqual([strip.id]);

    // O-FE-9: collapsed-shot children and arrows are excluded from getState, boardRegion, tagAnchors, and captureBoard.
    const collapsedSnapshot = agent.getState("all");
    expect(collapsedSnapshot.items.map((item) => item.id)).toEqual([strip.id]);
    expect(collapsedSnapshot.arrows).toEqual([]);

    store.getState().setSelection([strip.id]);
    const collapsedSelectionSnapshot = agent.getState("selection");
    expect(collapsedSelectionSnapshot.items.map((item) => item.id)).toEqual([strip.id]);
    expect(collapsedSelectionSnapshot.arrows).toEqual([]);
    store.getState().setSelection([]);

    const collapsedBounds = boardRegion(store.getState());
    expect(collapsedBounds).toEqual({
      x: strip.x - 48,
      y: strip.y - 48,
      width: collapsedLayout.width + 96,
      height: collapsedLayout.height + 96
    });
    expect(
      tagAnchors(
        store.getState(),
        { x: 0, y: 0, width: 1200, height: 1200 },
        1
      ).map((anchor) => anchor.id)
    ).toEqual([strip.id]);

    // Expand the scene again: shot and both children return at their original positions.
    act(() => {
      store.getState().syncStoryboardShots(
        strip.id,
        expandedLayout.shots,
        { width: expandedLayout.width, height: expandedLayout.height },
        expandedLayout.hiddenShotIds
      );
    });

    expect(capturedStage!.port.items.map((n) => n.id)).toEqual(
      expect.arrayContaining([strip.id, shotNode.id, pinnedNote.id, shotInk.id])
    );
    const restoredNote = capturedStage!.port.items.find((n) => n.id === pinnedNote.id);
    const restoredInk = capturedStage!.port.items.find((n) => n.id === shotInk.id);
    expect(restoredNote?.parentId).toBe(shotNode.id);
    expect({ x: restoredNote?.x, y: restoredNote?.y }).toEqual({ x: 12, y: 18 });
    expect(restoredInk?.parentId).toBe(shotNode.id);
    expect({ x: restoredInk?.x, y: restoredInk?.y }).toEqual({ x: 10, y: 14 });
    expect(agent.getState("all").items.map((item) => item.id)).toEqual(
      expect.arrayContaining([strip.id, shotNode.id, pinnedNote.id, shotInk.id])
    );

    // Truly deleting the shot from the board cleans up its orphaned children.
    act(() => {
      store.getState().syncStoryboardShots(strip.id, [], { width: 460, height: 220 }, []);
    });
    expect(store.getState().itemsById[pinnedNote.id]).toBeUndefined();
    expect(store.getState().itemsById[shotInk.id]).toBeUndefined();
    expect(store.getState().relationships).toHaveLength(0);
  });

  it("O-FE-9: captureBoard never draws collapsed-shot notes or ink near the origin", async () => {
    const boardId = hex("4");
    const sceneId = "scene-cap";
    const board = {
      ...blankStoryboardFields(),
      id: boardId,
      title: "Capture Board",
      updatedAt: 1,
      screenplay: {
        type: "screenplay" as const,
        id: "sp-cap",
        title: "Capture Board",
        scenes: [{ type: "scene" as const, id: sceneId, slugline: "EXT. ROOF" }],
        shots: [makeShot("shot-cap", 0, sceneId)]
      },
      shots: [makeShot("shot-cap", 0, sceneId)]
    };
    const strip: StoryboardStripItem = {
      id: "strip-cap",
      type: "storyboard-strip",
      storyboardId: boardId,
      x: 500,
      y: 400,
      width: 460,
      height: 240,
      createdBy: "user"
    };
    const expandedLayout = computeStripLayout(strip, board);
    const shotNode = expandedLayout.shots[0];
    const hiddenNote: NoteItem = {
      id: "note-cap",
      type: "note",
      parentId: shotNode.id,
      pin: { x: 0.5, y: 0.5 },
      x: 15,
      y: 20,
      width: 180,
      height: 72,
      content: "Collapsed shot note",
      createdBy: "user"
    };
    const hiddenInk: InkItem = {
      id: "ink-cap",
      type: "ink",
      parentId: shotNode.id,
      x: 12,
      y: 16,
      width: 40,
      height: 24,
      text: "Hidden stroke note",
      points: [
        [0, 0],
        [40, 24]
      ],
      createdBy: "user"
    };
    const store = createCreativeCanvasStore({
      ...emptyDocument("board-cap"),
      items: [strip, shotNode, hiddenNote, hiddenInk]
    });

    const collapsedLayout = computeStripLayout(
      { ...strip, collapsedSceneIds: [sceneId] },
      board
    );
    store.getState().syncStoryboardShots(
      strip.id,
      collapsedLayout.shots,
      { width: collapsedLayout.width, height: collapsedLayout.height },
      collapsedLayout.hiddenShotIds
    );

    const drawnTexts: string[] = [];
    const mockCtx = {
      imageSmoothingQuality: "high",
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineCap: "round",
      lineJoin: "round",
      globalAlpha: 1,
      font: "",
      textBaseline: "top",
      textAlign: "left",
      fillRect: jest.fn(),
      strokeRect: jest.fn(),
      setTransform: jest.fn(),
      beginPath: jest.fn(),
      roundRect: jest.fn(),
      rect: jest.fn(),
      clip: jest.fn(),
      save: jest.fn(),
      restore: jest.fn(),
      fill: jest.fn(),
      stroke: jest.fn(),
      moveTo: jest.fn(),
      lineTo: jest.fn(),
      arc: jest.fn(),
      quadraticCurveTo: jest.fn(),
      closePath: jest.fn(),
      drawImage: jest.fn(),
      measureText: (text: string) => ({ width: text.length * 8 }),
      fillText: jest.fn((text: string) => {
        drawnTexts.push(text);
      })
    };
    const getContextSpy = jest
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(
        mockCtx as unknown as ReturnType<HTMLCanvasElement["getContext"]>
      );

    try {
      await captureBoard(store.getState(), {
        region: { x: 0, y: 0, width: 1200, height: 1000 },
        maxEdge: 1200
      });
      expect(drawnTexts).not.toContain("Collapsed shot note");
      expect(drawnTexts).not.toContain("Hidden stroke note");
      expect(mockCtx.moveTo).not.toHaveBeenCalled();

      // Expanding the scene brings the note and stroke back into captures.
      drawnTexts.length = 0;
      store.getState().syncStoryboardShots(
        strip.id,
        expandedLayout.shots,
        { width: expandedLayout.width, height: expandedLayout.height },
        expandedLayout.hiddenShotIds
      );
      await captureBoard(store.getState(), {
        region: { x: 0, y: 0, width: 1200, height: 1000 },
        maxEdge: 1200
      });
      expect(drawnTexts.some((t) => t.includes("Collapsed"))).toBe(true);
      expect(drawnTexts).toContain("Hidden stroke note");
    } finally {
      getContextSpy.mockRestore();
    }
  });

  it("O-FE-37: scene-scoped strip hides (not deletes) annotations when a shot moves to another scene and restores them when moved back", async () => {
    const boardId = hex("5");
    const scene1 = "scene-1";
    const scene2 = "scene-2";
    const shot1 = makeShot("shot-1", 0, scene1);
    const shot2 = makeShot("shot-2", 1, scene2);
    useStoryboardStore.getState().loadBoard(boardId, {
      ...blankStoryboardFields(),
      title: "Two Scenes",
      screenplay: {
        type: "screenplay",
        id: "sp-two",
        title: "Two Scenes",
        scenes: [
          { type: "scene", id: scene1, slugline: "INT. KITCHEN" },
          { type: "scene", id: scene2, slugline: "EXT. STREET" }
        ],
        shots: [shot1, shot2]
      },
      shots: [shot1, shot2]
    });

    const strip: StoryboardStripItem = {
      id: "strip-scoped",
      type: "storyboard-strip",
      storyboardId: boardId,
      sceneId: scene1,
      x: 200,
      y: 160,
      width: 460,
      height: 240,
      createdBy: "user"
    };
    const shot1NodeId = storyboardShotNodeId(strip.id, shot1.id);
    const shotNote: NoteItem = {
      id: "note-scoped",
      type: "note",
      parentId: shot1NodeId,
      pin: { x: 0.3, y: 0.4 },
      x: 20,
      y: 25,
      width: 180,
      height: 72,
      content: "Keep kettle steaming",
      createdBy: "user"
    };
    const shotInk: InkItem = {
      id: "ink-scoped",
      type: "ink",
      parentId: shot1NodeId,
      x: 8,
      y: 10,
      width: 30,
      height: 20,
      points: [
        [0, 0],
        [30, 20]
      ],
      createdBy: "user"
    };
    const looseNote: NoteItem = {
      id: "loose-note",
      type: "note",
      x: 800,
      y: 160,
      width: 180,
      height: 72,
      content: "Matches scene 1 palette",
      createdBy: "user"
    };
    const arrowToShot: CanvasRelationship = {
      id: "arrow-to-shot1",
      source: looseNote.id,
      target: shot1NodeId,
      type: "annotation"
    };

    const store = createCreativeCanvasStore({
      ...emptyDocument("board-scene-scoped"),
      items: [strip, shotNote, shotInk, looseNote],
      relationships: [arrowToShot]
    });

    wrap(
      store,
      <CanvasLinkedStoryboards boardIds={[boardId]} stripIds={[strip.id]} />
    );

    // Initial sync shows shot-1 and its annotations visibly.
    await waitFor(() => {
      expect(store.getState().itemsById[shot1NodeId]).toBeDefined();
    });
    expect(
      isCanvasItemHidden(
        store.getState().itemsById[shotNote.id],
        store.getState().itemsById,
        store.getState().hiddenParentIds
      )
    ).toBe(false);

    // Move shot-1 from scene-1 to scene-2: annotations must be hidden, NOT deleted.
    act(() => {
      useStoryboardStore.getState().moveShot(boardId, shot1.id, scene2, 0);
    });
    await waitFor(() => {
      expect(store.getState().itemsById[shot1NodeId]).toBeUndefined();
    });
    expect(store.getState().hiddenParentIds[shot1NodeId]).toBe(true);
    expect(store.getState().itemsById[shotNote.id]).toMatchObject({
      parentId: shot1NodeId,
      x: 20,
      y: 25
    });
    expect(store.getState().itemsById[shotInk.id]).toMatchObject({
      parentId: shot1NodeId,
      x: 8,
      y: 10
    });
    expect(store.getState().relationships.map((r) => r.id)).toEqual([arrowToShot.id]);
    expect(
      isCanvasItemHidden(
        store.getState().itemsById[shotNote.id],
        store.getState().itemsById,
        store.getState().hiddenParentIds
      )
    ).toBe(true);

    // Move shot-1 back to scene-1: shot and all annotations return intact.
    act(() => {
      useStoryboardStore.getState().moveShot(boardId, shot1.id, scene1, 0);
    });
    await waitFor(() => {
      expect(store.getState().itemsById[shot1NodeId]).toBeDefined();
    });
    expect(store.getState().hiddenParentIds[shot1NodeId]).toBeUndefined();
    expect(
      isCanvasItemHidden(
        store.getState().itemsById[shotNote.id],
        store.getState().itemsById,
        store.getState().hiddenParentIds
      )
    ).toBe(false);
    expect(store.getState().itemsById[shotNote.id]).toMatchObject({
      parentId: shot1NodeId,
      x: 20,
      y: 25
    });
    expect(store.getState().itemsById[shotInk.id]).toMatchObject({
      parentId: shot1NodeId,
      x: 8,
      y: 10
    });
    expect(store.getState().relationships.map((r) => r.id)).toEqual([arrowToShot.id]);

    // Truly deleting shot-1 from the board cleans up its orphaned annotations and arrows.
    act(() => {
      useStoryboardStore.getState().removeShot(boardId, shot1.id);
    });
    await waitFor(() => {
      expect(store.getState().itemsById[shotNote.id]).toBeUndefined();
    });
    expect(store.getState().itemsById[shotInk.id]).toBeUndefined();
    expect(store.getState().relationships).toHaveLength(0);
  });

  it("hoists syncStoryboardShots into CanvasLinkedStoryboards outside the item layer", async () => {
    const boardId = hex("9");
    const scene1 = "scene-hoist";
    const shot1 = makeShot("shot-hoist-1", 0, scene1);
    const shot2 = makeShot("shot-hoist-2", 1, scene1);
    useStoryboardStore.getState().loadBoard(boardId, {
      ...blankStoryboardFields(),
      title: "Hoisted Sync Board",
      screenplay: {
        type: "screenplay",
        id: "sp-hoist",
        title: "Hoisted Sync Board",
        scenes: [{ type: "scene", id: scene1, slugline: "INT. STUDIO" }],
        shots: [shot1]
      },
      shots: [shot1]
    });

    const strip: StoryboardStripItem = {
      id: "strip-hoist",
      type: "storyboard-strip",
      storyboardId: boardId,
      x: 120,
      y: 80,
      width: 460,
      height: 220,
      createdBy: "user"
    };
    const shot1NodeId = storyboardShotNodeId(strip.id, shot1.id);
    const shot2NodeId = storyboardShotNodeId(strip.id, shot2.id);

    // Mounting StoryboardStripNode alone does not reconcile shots.
    const isolatedStore = createCreativeCanvasStore({
      ...emptyDocument("board-hoist-isolated"),
      items: [strip]
    });
    const isolatedView = wrap(
      isolatedStore,
      <StoryboardStripNode
        {...({
          id: strip.id,
          type: "storyboard-strip",
          data: { item: strip },
          selected: false
        } as CanvasNodeProps)}
      />
    );
    expect(isolatedStore.getState().itemsById[shot1NodeId]).toBeUndefined();
    isolatedView.unmount();

    // Mounting CreativeCanvas (mock ReactFlow does not mount StoryboardStripNode)
    // reconciles shots and strip bounds via CanvasLinkedStoryboards.
    const store = createCreativeCanvasStore({
      ...emptyDocument("board-hoist-canvas"),
      items: [strip]
    });
    const syncSpy = jest.spyOn(store.getState(), "syncStoryboardShots");

    wrap(store, <CreativeCanvas active />);
    await waitFor(() => {
      expect(store.getState().itemsById[shot1NodeId]).toBeDefined();
    });
    const callsAfterInitialSync = syncSpy.mock.calls.length;

    // Dragging the strip updates x/y without re-running syncStoryboardShots.
    act(() => {
      store.getState().setPositions({ [strip.id]: { x: 300, y: 240 } });
    });
    expect(syncSpy.mock.calls.length).toBe(callsAfterInitialSync);

    // Board updates reconcile new child shots even with no strip tile mounted.
    act(() => {
      useStoryboardStore.getState().upsertShot(boardId, shot2);
    });
    await waitFor(() => {
      expect(store.getState().itemsById[shot2NodeId]).toBeDefined();
    });

    // Collapsing a scene hides its shots via CanvasLinkedStoryboards.
    act(() => {
      store.getState().updateItem(
        strip.id,
        { collapsedSceneIds: [scene1] } as Partial<StoryboardStripItem>,
        false
      );
    });
    await waitFor(() => {
      expect(store.getState().itemsById[shot1NodeId]).toBeUndefined();
      expect(store.getState().itemsById[shot2NodeId]).toBeUndefined();
    });
    expect(store.getState().hiddenParentIds[shot1NodeId]).toBe(true);
    expect(store.getState().hiddenParentIds[shot2NodeId]).toBe(true);
  });

  it("O-FE-38: CanvasTagLayer renders item tags above React Flow's 1000 selected-node z-index boost", () => {
    expect(Z_INDEX.canvasTagOverlay).toBeGreaterThan(1000);
    const img = makeImage("img-tag", 40);
    const store = createCreativeCanvasStore({
      ...emptyDocument("board-tags"),
      items: [img]
    });
    store.getState().setFrame({ width: 1000, height: 800, dark: true });
    store.getState().setComposerOpen(true);

    wrap(store, <CanvasTagLayer />);
    const tagEl = screen.getByTestId(`canvas-tag-${store.getState().tags[img.id]}`);
    expect(tagEl.classList.contains("nt-web-canvas-tag-layer-cf838c-sx-1")).toBe(true);
    const tagLayerCss = readFileSync(resolve(__dirname, "../CanvasTagLayer.css"), "utf8");
    const rule = tagLayerCss.match(/\.nt-web-canvas-tag-layer-cf838c-sx-1\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toContain("z-index: var(--nt-z-canvas-tag-overlay);");
  });

  it("O-FE-39: agent removeItems rejects storyboard-shot removals and never claims them in removed", () => {
    const strip: StoryboardStripItem = {
      id: "strip-prot",
      type: "storyboard-strip",
      storyboardId: hex("6"),
      x: 0,
      y: 0,
      width: 460,
      height: 240,
      createdBy: "user"
    };
    const shot: StoryboardShotItem = {
      id: storyboardShotNodeId("strip-prot", "shot-prot"),
      type: "storyboard-shot",
      storyboardId: hex("6"),
      shotId: "shot-prot",
      stripId: "strip-prot",
      parentId: "strip-prot",
      x: 24,
      y: 92,
      width: 196,
      height: 156,
      createdBy: "user"
    };
    const img = makeImage("img-removable", 600);
    const store = createCreativeCanvasStore({
      ...emptyDocument("board-remove-guard"),
      items: [strip, shot, img]
    });
    const agent = createCanvasAgentHandler(store, {
      fitToItems: jest.fn(),
      viewportCenter: () => ({ x: 0, y: 0 })
    });

    // Direct shot id and tag number both reject and keep the shot intact.
    expect(() => agent.removeItems([shot.id])).toThrow(/storyboard shot/i);
    expect(() => agent.removeItems([String(store.getState().tags[shot.id])])).toThrow(
      /storyboard shot/i
    );
    expect(store.getState().itemsById[shot.id]).toBeDefined();

    // Mixed shot + removable image rejects atomically without removing the image.
    expect(() => agent.removeItems([shot.id, img.id])).toThrow(/storyboard shot/i);
    expect(store.getState().itemsById[shot.id]).toBeDefined();
    expect(store.getState().itemsById[img.id]).toBeDefined();

    // Removing a regular item succeeds and reports only the actually removed id.
    expect(agent.removeItems([img.id])).toEqual([img.id]);
    expect(store.getState().itemsById[img.id]).toBeUndefined();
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
        } as CanvasNodeProps)}
      />
    );

    const alertEl = screen.getByRole("alert");
    expect(alertEl).toBeTruthy();
    expect(screen.getByText("Provider timed out")).toBeTruthy();
    const retrySlotBtn = screen.getByRole("button", { name: /retry/i });
    expect(retrySlotBtn).toBeTruthy();
    // O-FE-40: outer failed-slot wrapper remains draggable; interactive opt-out wraps ErrorBanner only.
    const bannerWrap = alertEl.closest("[data-stage-interactive]");
    expect(bannerWrap?.getAttribute("data-stage-interactive")).toBe("drag select");
    expect(bannerWrap?.parentElement?.hasAttribute("data-stage-interactive")).toBe(false);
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
        } as CanvasNodeProps)}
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
