import { readFileSync } from "node:fs";
import { join } from "node:path";
import React, { useEffect, useRef } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "@mui/material/styles";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { Shot } from "@nodetool-ai/protocol";
import type { StageItem } from "@nodetool-ai/canvas-stage";

import mockTheme from "../../../__mocks__/themeMock";
import { createCreativeCanvasSpecs } from "../CanvasNodes";
import { registerWebCreativeCanvasHost } from "../../workspace/creativeCanvasHostBridge";
import { CreativeCanvas } from "../CreativeCanvas";
import {
  CreativeCanvasStoreContext,
  createCreativeCanvasStore,
  emptyDocument
} from "../CreativeCanvasStore";
import { evaluateQuadBezier } from "@nodetool-ai/canvas-core/inkCurve";
import { computeStripLayout, storyboardShotNodeId } from "../StoryboardStripNode";
import { TAKE_PICTURE_ATTRIBUTE, strokeOnTake } from "../takes";
import type {
  CanvasItem,
  FrameItem,
  ImageItem,
  InkItem,
  NoteItem,
  StoryboardShotItem,
  StoryboardStripItem,
  SvgItem,
  TakeItem
} from "../types";
import { blankStoryboardFields } from "@nodetool-ai/storyboard-editor/store";
import { useStoryboardStore } from "../../../editor_host/storyboard/StoryboardStore";
import { initKeyListeners, useKeyPressedStore } from "../../../stores/KeyPressedStore";

jest.mock("../../ui_primitives/VideoPlayer", () => ({
  __esModule: true,
  VideoPlayer: ({
    elementRef
  }: {
    elementRef?: (element: HTMLVideoElement | null) => void;
  }) => {
    const ref = useRef<HTMLVideoElement>(null);
    useEffect(() => {
      const element = ref.current;
      if (!element) {
        return;
      }
      Object.defineProperty(element, "duration", {
        configurable: true,
        value: 10
      });
      Object.defineProperty(element, "readyState", {
        configurable: true,
        value: 1
      });
      element.pause = jest.fn();
      elementRef?.(element);
      return () => elementRef?.(null);
    }, [elementRef]);
    return <video ref={ref} />;
  }
}));

jest.mock("../../../hooks/useResolvedMediaUri", () => ({
  useResolvedMediaUri: () => "data:image/gif;base64,R0lGODlhAQABAAAAACw="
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
      update: { mutate: jest.fn(async () => ({})) }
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

function installJsdomPointerEvent(): void {
  if (typeof window.PointerEvent !== "undefined") {
    return;
  }
  class JsdomPointerEvent extends window.MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;
    readonly isPrimary: boolean;

    constructor(type: string, params: PointerEventInit = {}) {
      super(type, params);
      this.pointerId = params.pointerId ?? 1;
      this.pointerType = params.pointerType ?? "mouse";
      this.isPrimary = params.isPrimary ?? true;
    }
  }
  (window as unknown as Record<string, unknown>).PointerEvent = JsdomPointerEvent;
  (globalThis as unknown as Record<string, unknown>).PointerEvent = JsdomPointerEvent;
}

function mockViewportMetrics(viewport: HTMLElement, width = 1000, height = 700): void {
  Object.defineProperty(viewport, "clientWidth", { configurable: true, value: width });
  Object.defineProperty(viewport, "clientHeight", { configurable: true, value: height });
  viewport.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      right: width,
      bottom: height,
      width,
      height,
      x: 0,
      y: 0,
      toJSON: () => ({})
    }) as DOMRect;
  if (!viewport.setPointerCapture) {
    viewport.setPointerCapture = () => undefined;
  }
  if (!viewport.releasePointerCapture) {
    viewport.releasePointerCapture = () => undefined;
  }
  if (!viewport.hasPointerCapture) {
    viewport.hasPointerCapture = () => false;
  }
}

function pointerEvent(
  type: string,
  init: {
    clientX: number;
    clientY: number;
    pointerId?: number;
    button?: number;
    buttons?: number;
    pointerType?: string;
    shiftKey?: boolean;
  }
): Event {
  return new window.PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: init.pointerId ?? 1,
    pointerType: init.pointerType ?? "mouse",
    isPrimary: true,
    button: init.button ?? 0,
    buttons: init.buttons ?? (type === "pointerup" ? 0 : 1),
    clientX: init.clientX,
    clientY: init.clientY,
    shiftKey: init.shiftKey ?? false
  });
}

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

const hex = (ch: string): string => ch.repeat(32);

describe("Creative canvas Astra regressions (real CanvasStage)", () => {
  let releaseKeys: (() => void) | null = null;

  beforeEach(() => {
    installJsdomPointerEvent();
    jest.clearAllMocks();
    registerWebCreativeCanvasHost();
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
    jest.useRealTimers();
    releaseKeys?.();
    releaseKeys = null;
  });

  it("ASTRA-1: expiring agent freshness does not remount EditableBody or discard an unsaved draft", () => {
    const note: NoteItem = {
      id: "fresh-note-1",
      type: "note",
      x: 120,
      y: 80,
      width: 220,
      height: 100,
      content: "Initial agent text",
      createdBy: "agent"
    };
    const store = createCreativeCanvasStore({
      ...emptyDocument("board-astra-1"),
      items: [note]
    });
    store.getState().markFresh([note.id]);

    const view = wrap(store, <CreativeCanvas active />);
    const tile = view.container.querySelector(
      `[data-stage-item-id="${note.id}"]`
    ) as HTMLElement;
    expect(tile).not.toBeNull();
    expect(tile.querySelector(".agent-fresh")).not.toBeNull();

    // Begin editing while fresh and type an unsaved draft.
    act(() => {
      store.getState().setEditing(note.id);
    });
    const textareaBefore = tile.querySelector("textarea") as HTMLTextAreaElement;
    expect(textareaBefore).not.toBeNull();
    fireEvent.change(textareaBefore, { target: { value: "Unsaved user draft" } });
    expect(textareaBefore.value).toBe("Unsaved user draft");

    // Expire freshness and also force a tile re-render via selection change.
    act(() => {
      store.getState().clearFresh([note.id]);
      store.getState().setSelection([note.id]);
    });

    expect(tile.querySelector(".agent-fresh")).toBeNull();
    const textareaAfter = tile.querySelector("textarea") as HTMLTextAreaElement;
    expect(textareaAfter).toBe(textareaBefore);
    expect(textareaAfter.value).toBe("Unsaved user draft");
  });

  it("ASTRA-4, ASTRA-17, ASTRA-32: resize commits atomically in one revision, preserves autoHeight undo snapshot, and keeps sub-0.5px west/north origin at zoom 4", () => {
    const image: ImageItem = {
      id: "img-resize",
      type: "image",
      x: 100,
      y: 100,
      width: 200,
      height: 100,
      mediaKey: "media-resize",
      assetId: hex("a"),
      createdBy: "user"
    };
    const note: NoteItem = {
      id: "note-autoheight",
      type: "note",
      x: 400,
      y: 100,
      width: 120,
      height: 60,
      content: "Wrapped text that reflows when widened",
      createdBy: "user"
    };
    const store = createCreativeCanvasStore({
      ...emptyDocument("board-astra-resize"),
      items: [image, note]
    });

    // ASTRA-17: west/north resize emits ONE revision bump and ZERO intermediate
    // shifted-origin/old-size snapshots to subscribers.
    const observed: Array<{
      revision: number;
      x: number;
      y: number;
      width: number;
      height: number;
    }> = [];
    const unsub = store.subscribe((state) => {
      const current = state.itemsById[image.id];
      if (current) {
        observed.push({
          revision: state.revision,
          x: current.x,
          y: current.y,
          width: current.width,
          height: current.height
        });
      }
    });

    const revBefore = store.getState().revision;
    const applied = store.getState().setItemGeometry(
      image.id,
      { x: 60, y: 80, width: 240, height: 120 },
      {
        checkpoint: true,
        baseRect: { x: 100, y: 100, width: 200, height: 100 }
      }
    );
    unsub();

    expect(applied).toBe(true);
    expect(store.getState().revision).toBe(revBefore + 1);
    expect(observed).toEqual([
      { revision: revBefore + 1, x: 60, y: 80, width: 240, height: 120 }
    ]);
    expect(store.getState().past).toHaveLength(1);
    store.getState().undo();
    expect(store.getState().itemsById[image.id]).toMatchObject({
      x: 100,
      y: 100,
      width: 200,
      height: 100
    });

    // ASTRA-32 + ASTRA-17 (via real CanvasStage): west/north pointer resize
    // emits ONE revision bump with zero intermediate states, and sub-0.5px
    // west resize at zoom 4 preserves exact origin and anchored right edge.
    const zoom4Store = createCreativeCanvasStore({
      ...emptyDocument("board-zoom-4"),
      viewport: { x: 0, y: 0, zoom: 4 },
      items: [image]
    });
    zoom4Store.getState().setSelection([image.id]);
    const view = wrap(zoom4Store, <CreativeCanvas active />);
    const viewport = view.container.querySelector(".nt-stage-viewport") as HTMLElement;
    mockViewportMetrics(viewport);

    const westHandle = view.container.querySelector(
      '[data-stage-resize-handle="w"]'
    ) as HTMLElement;
    expect(westHandle).not.toBeNull();

    const zoom4Snapshots: Array<{ revision: number; x: number; width: number }> = [];
    const unsubZoom4 = zoom4Store.subscribe((state) => {
      const current = state.itemsById[image.id];
      if (current) {
        zoom4Snapshots.push({
          revision: state.revision,
          x: current.x,
          width: current.width
        });
      }
    });

    const revZoomBefore = zoom4Store.getState().revision;
    act(() => {
      westHandle.dispatchEvent(
        pointerEvent("pointerdown", { clientX: 400, clientY: 600, pointerId: 21 })
      );
      // 1 screen px left at zoom 4 = -0.25 canvas px (below old 0.5px cutoff).
      viewport.dispatchEvent(
        pointerEvent("pointermove", { clientX: 399, clientY: 600, pointerId: 21 })
      );
      viewport.dispatchEvent(
        pointerEvent("pointerup", { clientX: 399, clientY: 600, pointerId: 21 })
      );
    });
    unsubZoom4();

    const resizedAtZoom4 = zoom4Store.getState().itemsById[image.id];
    expect(zoom4Store.getState().revision).toBe(revZoomBefore + 1);
    expect(zoom4Snapshots).toHaveLength(1);
    expect(resizedAtZoom4.x).toBeCloseTo(99.75, 5);
    expect(resizedAtZoom4.width).toBeCloseTo(200.25, 5);
    // Anchored east edge stays fixed at 300.
    expect(resizedAtZoom4.x + resizedAtZoom4.width).toBeCloseTo(300, 5);
    view.unmount();

    // No-op whole rectangle does not checkpoint or bump revision.
    const revNoOp = store.getState().revision;
    const pastNoOp = store.getState().past.length;
    const noOpApplied = store.getState().setItemGeometry(
      image.id,
      { x: 100, y: 100, width: 200, height: 100 },
      {
        checkpoint: true,
        baseRect: { x: 100, y: 100, width: 200, height: 100 }
      }
    );
    expect(noOpApplied).toBe(false);
    expect(store.getState().revision).toBe(revNoOp);
    expect(store.getState().past).toHaveLength(pastNoOp);

    // ASTRA-4 (real CanvasStage + ResizeObserver): horizontal width resize on
    // an autoHeight note keeps mid-preview height local, commits final measured
    // height + width in one revision, and restores pre-gesture {120, 60} on undo.
    const OriginalResizeObserver = globalThis.ResizeObserver;
    const roInstances: Array<{
      callback: ResizeObserverCallback;
      observed: Set<Element>;
    }> = [];
    class ControlledResizeObserver {
      readonly callback: ResizeObserverCallback;
      readonly observed = new Set<Element>();
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
        roInstances.push(this);
      }
      observe(el: Element): void {
        this.observed.add(el);
      }
      unobserve(el: Element): void {
        this.observed.delete(el);
      }
      disconnect(): void {
        this.observed.clear();
      }
    }
    globalThis.ResizeObserver =
      ControlledResizeObserver as unknown as typeof ResizeObserver;

    try {
      const autoStore = createCreativeCanvasStore({
        ...emptyDocument("board-astra-4-stage"),
        items: [note]
      });
      autoStore.getState().setSelection([note.id]);
      const noteView = wrap(autoStore, <CreativeCanvas active />);
      const noteViewport = noteView.container.querySelector(
        ".nt-stage-viewport"
      ) as HTMLElement;
      mockViewportMetrics(noteViewport);
      const noteTile = noteView.container.querySelector(
        `[data-stage-item-id="${note.id}"]`
      ) as HTMLElement;
      const eastHandle = noteView.container.querySelector(
        '[data-stage-resize-handle="e"]'
      ) as HTMLElement;
      expect(noteTile).not.toBeNull();
      expect(eastHandle).not.toBeNull();

      let simulatedHeight = 60;
      Object.defineProperty(noteTile, "offsetHeight", {
        configurable: true,
        get: () => simulatedHeight
      });
      noteTile.getBoundingClientRect = () =>
        ({
          left: 400,
          top: 100,
          right: 610,
          bottom: 100 + simulatedHeight,
          width: 210,
          height: simulatedHeight,
          x: 400,
          y: 100,
          toJSON: () => ({})
        }) as DOMRect;

      const autoRevBefore = autoStore.getState().revision;
      act(() => {
        eastHandle.dispatchEvent(
          pointerEvent("pointerdown", { clientX: 520, clientY: 130, pointerId: 25 })
        );
        noteViewport.dispatchEvent(
          pointerEvent("pointermove", { clientX: 610, clientY: 130, pointerId: 25 })
        );
        // Simulate DOM reflow during horizontal resize: text unwraps to 36px tall.
        simulatedHeight = 36;
        for (const inst of roInstances) {
          if (inst.observed.has(noteTile)) {
            inst.callback(
              [{ target: noteTile } as unknown as ResizeObserverEntry],
              inst as unknown as ResizeObserver
            );
          }
        }
      });

      // Mid-preview: document store still has pre-gesture height 60.
      expect(autoStore.getState().itemsById[note.id]).toMatchObject({
        width: 120,
        height: 60
      });

      act(() => {
        noteViewport.dispatchEvent(
          pointerEvent("pointerup", { clientX: 610, clientY: 130, pointerId: 25 })
        );
      });

      // Commit applies final width + reflowed height atomically in one revision.
      expect(autoStore.getState().revision).toBe(autoRevBefore + 1);
      expect(autoStore.getState().itemsById[note.id]).toMatchObject({
        width: 210,
        height: 36
      });
      expect(autoStore.getState().past).toHaveLength(1);

      // Undo restores exact pre-gesture { width: 120, height: 60 }.
      act(() => {
        autoStore.getState().undo();
      });
      expect(autoStore.getState().itemsById[note.id]).toMatchObject({
        width: 120,
        height: 60
      });
      noteView.unmount();
    } finally {
      globalThis.ResizeObserver = OriginalResizeObserver;
    }

    // ASTRA-4 (store defensive snapshot): even if height changed prior to commit,
    // baseRect preserves the exact pre-gesture { width: 120, height: 60 } undo snapshot.
    store.getState().setMeasuredHeight(note.id, 36);
    store.getState().setItemGeometry(
      note.id,
      { x: 400, y: 100, width: 210, height: 36 },
      {
        checkpoint: true,
        baseRect: { x: 400, y: 100, width: 120, height: 60 }
      }
    );
    expect(store.getState().itemsById[note.id]).toMatchObject({
      width: 210,
      height: 36
    });
    store.getState().undo();
    expect(store.getState().itemsById[note.id]).toMatchObject({
      width: 120,
      height: 60
    });
  });

  it("ASTRA-6: excludes storyboard shots from keyboard nudges and multi-item drags while keeping single-pointer reorder", () => {
    const boardId = hex("6");
    const sceneId = "scene-1";
    const shot1: Shot = {
      type: "shot",
      id: "shot-1",
      index: 0,
      scene_id: sceneId,
      action: "First shot",
      status: "planned"
    };
    const shot2: Shot = {
      type: "shot",
      id: "shot-2",
      index: 1,
      scene_id: sceneId,
      action: "Second shot",
      status: "planned"
    };
    useStoryboardStore.getState().loadBoard(boardId, {
      ...blankStoryboardFields(),
      title: "Shot Lane Guard",
      screenplay: {
        type: "screenplay",
        id: "sp-lane",
        title: "Shot Lane Guard",
        scenes: [{ type: "scene", id: sceneId, slugline: "INT. STUDIO" }],
        shots: [shot1, shot2]
      },
      shots: [shot1, shot2]
    });

    const strip: StoryboardStripItem = {
      id: "strip-lane",
      type: "storyboard-strip",
      storyboardId: boardId,
      x: 40,
      y: 40,
      width: 520,
      height: 260,
      createdBy: "user"
    };
    const board = useStoryboardStore.getState().boards[boardId];
    const layout = computeStripLayout(strip, board);
    const shotNode1: StoryboardShotItem = layout.shots[0];
    const shotNode2: StoryboardShotItem = layout.shots[1];
    const looseImage: ImageItem = {
      id: "img-loose",
      type: "image",
      x: 640,
      y: 80,
      width: 180,
      height: 120,
      mediaKey: "media-loose",
      assetId: hex("7"),
      createdBy: "user"
    };

    const store = createCreativeCanvasStore({
      ...emptyDocument("board-astra-6"),
      items: [strip, shotNode1, shotNode2, looseImage]
    });
    const view = wrap(store, <CreativeCanvas active />);
    const viewport = view.container.querySelector(".nt-stage-viewport") as HTMLElement;
    mockViewportMetrics(viewport);

    const revBefore = store.getState().revision;
    const shot1Origin = { x: shotNode1.x, y: shotNode1.y };
    const shot2Origin = { x: shotNode2.x, y: shotNode2.y };

    // 1. Keyboard nudge on a selected storyboard shot must not detach it.
    act(() => {
      store.getState().setSelection([shotNode1.id]);
    });
    act(() => {
      fireEvent.keyDown(viewport, { key: "ArrowDown", shiftKey: true });
    });
    expect(store.getState().itemsById[shotNode1.id]).toMatchObject(shot1Origin);
    expect(store.getState().revision).toBe(revBefore);
    expect(store.getState().past).toHaveLength(0);

    // 2. Multi-item pointer drag of two shots must not detach either shot.
    act(() => {
      store.getState().setSelection([shotNode1.id, shotNode2.id]);
    });
    const shot1Tile = view.container.querySelector(
      `[data-stage-item-id="${shotNode1.id}"]`
    ) as HTMLElement;
    expect(shot1Tile).not.toBeNull();
    act(() => {
      shot1Tile.dispatchEvent(
        pointerEvent("pointerdown", { clientX: 120, clientY: 160, pointerId: 31 })
      );
      viewport.dispatchEvent(
        pointerEvent("pointermove", { clientX: 180, clientY: 220, pointerId: 31 })
      );
      viewport.dispatchEvent(
        pointerEvent("pointerup", { clientX: 180, clientY: 220, pointerId: 31 })
      );
    });
    expect(store.getState().itemsById[shotNode1.id]).toMatchObject(shot1Origin);
    expect(store.getState().itemsById[shotNode2.id]).toMatchObject(shot2Origin);
    expect(store.getState().revision).toBe(revBefore);
    expect(store.getState().past).toHaveLength(0);

    // 3. Mixed multi-item drag moves the loose image while keeping the shot in its lane.
    act(() => {
      store.getState().setSelection([shotNode1.id, looseImage.id]);
    });
    const imgTile = view.container.querySelector(
      `[data-stage-item-id="${looseImage.id}"]`
    ) as HTMLElement;
    act(() => {
      imgTile.dispatchEvent(
        pointerEvent("pointerdown", { clientX: 700, clientY: 120, pointerId: 32 })
      );
      viewport.dispatchEvent(
        pointerEvent("pointermove", { clientX: 740, clientY: 150, pointerId: 32 })
      );
      viewport.dispatchEvent(
        pointerEvent("pointerup", { clientX: 740, clientY: 150, pointerId: 32 })
      );
    });
    expect(store.getState().itemsById[looseImage.id]).toMatchObject({
      x: looseImage.x + 40,
      y: looseImage.y + 30
    });
    expect(store.getState().itemsById[shotNode1.id]).toMatchObject(shot1Origin);

    // 4. Single-pointer drag reorder on a shot still reorders via StoryboardStore.
    const moveShotSpy = jest.spyOn(useStoryboardStore.getState(), "moveShot");
    act(() => {
      store.getState().setSelection([shotNode1.id]);
    });
    act(() => {
      shot1Tile.dispatchEvent(
        pointerEvent("pointerdown", { clientX: 120, clientY: 160, pointerId: 33 })
      );
      viewport.dispatchEvent(
        pointerEvent("pointermove", { clientX: 360, clientY: 160, pointerId: 33 })
      );
      viewport.dispatchEvent(
        pointerEvent("pointerup", { clientX: 360, clientY: 160, pointerId: 33 })
      );
    });
    expect(moveShotSpy).toHaveBeenCalledWith(boardId, "shot-1", sceneId, 1);
    expect(
      store.getState().itemsById[storyboardShotNodeId(strip.id, "shot-1")]
    ).toBeDefined();
    moveShotSpy.mockRestore();
  });

  it("ASTRA-7: drawing on a take scopes video lookup to the active canvas tab even when an inactive tab shares the copied take ID", () => {
    const boardId = hex("8");
    const clip = {
      type: "video" as const,
      uri: "asset://t1",
      asset_id: "t1"
    };
    const sbStore = useStoryboardStore.getState();
    sbStore.ensureBoard(boardId);
    sbStore.upsertShot(boardId, {
      type: "shot",
      id: "shot-take",
      index: 0,
      action: "Take scene",
      status: "rendered",
      clip,
      clip_versions: [clip]
    });

    const copiedTake: TakeItem = {
      id: "copied-take-id",
      type: "take",
      x: 40,
      y: 40,
      width: 480,
      height: 400,
      storyboardId: boardId,
      shotId: "shot-take",
      assetId: "t1",
      createdBy: "user"
    };

    const inactiveStore = createCreativeCanvasStore({
      ...emptyDocument("board-tab-inactive"),
      items: [copiedTake]
    });
    const activeStore = createCreativeCanvasStore({
      ...emptyDocument("board-tab-active"),
      items: [copiedTake]
    });
    activeStore.getState().setTool("pen");

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme={mockTheme}>
          <div data-testid="inactive-tab" inert>
            <CreativeCanvasStoreContext.Provider value={inactiveStore}>
              <CreativeCanvas active={false} />
            </CreativeCanvasStoreContext.Provider>
          </div>
          <div data-testid="active-tab">
            <CreativeCanvasStoreContext.Provider value={activeStore}>
              <CreativeCanvas active />
            </CreativeCanvasStoreContext.Provider>
          </div>
        </ThemeProvider>
      </QueryClientProvider>
    );

    const inactiveTab = view.getByTestId("inactive-tab");
    const activeTab = view.getByTestId("active-tab");

    const inactivePicture = inactiveTab.querySelector(
      `[${TAKE_PICTURE_ATTRIBUTE}="${copiedTake.id}"]`
    ) as HTMLElement;
    const activePicture = activeTab.querySelector(
      `[${TAKE_PICTURE_ATTRIBUTE}="${copiedTake.id}"]`
    ) as HTMLElement;
    expect(inactivePicture).not.toBeNull();
    expect(activePicture).not.toBeNull();

    const inactiveVideo = inactivePicture.querySelector("video") as HTMLVideoElement;
    const activeVideo = activePicture.querySelector("video") as HTMLVideoElement;
    const inactivePause = jest.fn();
    const activePause = jest.fn();
    inactiveVideo.pause = inactivePause;
    activeVideo.pause = activePause;
    Object.defineProperty(inactiveVideo, "currentTime", {
      configurable: true,
      writable: true,
      value: 1.25
    });
    Object.defineProperty(activeVideo, "currentTime", {
      configurable: true,
      writable: true,
      value: 6.5
    });

    const boxRect = {
      left: 40,
      top: 40,
      right: 520,
      bottom: 310,
      width: 480,
      height: 270,
      x: 40,
      y: 40,
      toJSON: () => ({})
    } as DOMRect;
    inactivePicture.getBoundingClientRect = () => boxRect;
    activePicture.getBoundingClientRect = () => boxRect;

    const activeViewport = activeTab.querySelector(".nt-stage-viewport") as HTMLElement;
    mockViewportMetrics(activeViewport);

    // Draw a real pen stroke over the active tab's take picture.
    act(() => {
      activeViewport.dispatchEvent(
        pointerEvent("pointerdown", { clientX: 100, clientY: 120, pointerId: 41 })
      );
      activeViewport.dispatchEvent(
        pointerEvent("pointermove", { clientX: 160, clientY: 160, pointerId: 41 })
      );
      activeViewport.dispatchEvent(
        pointerEvent("pointermove", { clientX: 220, clientY: 180, pointerId: 41 })
      );
      activeViewport.dispatchEvent(
        pointerEvent("pointerup", { clientX: 220, clientY: 180, pointerId: 41 })
      );
    });

    expect(inactivePause).not.toHaveBeenCalled();
    expect(activePause).toHaveBeenCalledTimes(1);
    const notes = useStoryboardStore.getState().getBoard(boardId)!.shots[0].take_notes ?? [];
    expect(notes).toHaveLength(1);
    expect(notes[0].seconds).toBe(6.5);

    // Explicit null root never falls back to global document.
    expect(strokeOnTake(copiedTake, [[100, 120], [180, 160]], null)).toBeNull();
  });

  it("ASTRA-20: ink hit-testing hits exact centerline points on a sparse highly curved stroke at zoom 2", () => {
    const ink: InkItem = {
      id: "ink-sparse-curve",
      type: "ink",
      x: 50,
      y: 50,
      width: 200,
      height: 200,
      points: [
        [0, 0],
        [0, 200],
        [200, 200]
      ],
      createdBy: "user"
    };
    const stageInk: StageItem<CanvasItem> = {
      id: ink.id,
      type: "ink",
      x: ink.x,
      y: ink.y,
      width: ink.width,
      height: ink.height,
      data: ink
    };
    const absRect = { x: ink.x, y: ink.y, width: ink.width, height: ink.height };
    const inkSpec = createCreativeCanvasSpecs().get("ink")!;

    // First quadratic segment: from=(0,0), control=(0,200), to=(100,200).
    for (const t of [0.15, 0.25, 0.5, 0.75, 0.9]) {
      const localPt = evaluateQuadBezier(
        { x: 0, y: 0 },
        { x: 0, y: 200 },
        { x: 100, y: 200 },
        t
      );
      expect(
        inkSpec.hitTest!(
          stageInk,
          { x: absRect.x + localPt.x, y: absRect.y + localPt.y },
          absRect,
          2
        )
      ).toBe(true);
    }

    // Point clearly inside the bounding box but far from the rendered curve misses.
    expect(inkSpec.hitTest!(stageInk, { x: absRect.x + 150, y: absRect.y + 40 }, absRect, 2)).toBe(
      false
    );
  });

  it("ASTRA-22: pinned note leader line tracks live parent resize preview before commit", () => {
    const svgParent: SvgItem = {
      id: "svg-parent",
      type: "svg",
      x: 100,
      y: 100,
      width: 200,
      height: 100,
      svg: '<svg viewBox="0 0 10 10"><rect width="10" height="10" /></svg>',
      title: "Diagram",
      createdBy: "user"
    };
    const pinnedNote: NoteItem = {
      id: "pinned-note",
      type: "note",
      parentId: svgParent.id,
      pin: { x: 0.5, y: 0.5 },
      x: 220,
      y: 20,
      width: 180,
      height: 80,
      content: "Check corner",
      createdBy: "user"
    };
    const store = createCreativeCanvasStore({
      ...emptyDocument("board-astra-22"),
      items: [svgParent, pinnedNote]
    });
    store.getState().setSelection([svgParent.id]);

    const view = wrap(store, <CreativeCanvas active />);
    const viewport = view.container.querySelector(".nt-stage-viewport") as HTMLElement;
    mockViewportMetrics(viewport);

    const pinBefore = screen.getByTestId("note-pin");
    // Initial: to.x = 200 * 0.5 - 220 = -120, to.y = 100 * 0.5 - 20 = 30.
    expect(Number(pinBefore.getAttribute("cx"))).toBeCloseTo(-120, 4);
    expect(Number(pinBefore.getAttribute("cy"))).toBeCloseTo(30, 4);

    const seHandle = view.container.querySelector(
      '[data-stage-resize-handle="se"]'
    ) as HTMLElement;
    expect(seHandle).not.toBeNull();

    // Start resizing parent by (+100, +80) WITHOUT releasing pointer.
    act(() => {
      seHandle.dispatchEvent(
        pointerEvent("pointerdown", { clientX: 300, clientY: 200, pointerId: 51 })
      );
      viewport.dispatchEvent(
        pointerEvent("pointermove", { clientX: 400, clientY: 280, pointerId: 51 })
      );
    });

    // Store still holds committed pre-resize dimensions mid-preview.
    expect(store.getState().itemsById[svgParent.id]).toMatchObject({
      width: 200,
      height: 100
    });

    // Pin endpoint reflects live preview parent size (300 x 180):
    // to.x = 300 * 0.5 - 220 = -70, to.y = 180 * 0.5 - 20 = 70.
    const pinMidResize = screen.getByTestId("note-pin");
    expect(Number(pinMidResize.getAttribute("cx"))).toBeCloseTo(-70, 4);
    expect(Number(pinMidResize.getAttribute("cy"))).toBeCloseTo(70, 4);
  });

  it("ASTRA-34: focused unselected ink renders a visible keyboard focus stroke", () => {
    const ink: InkItem = {
      id: "ink-focus-1",
      type: "ink",
      x: 80,
      y: 80,
      width: 120,
      height: 60,
      points: [
        [0, 0],
        [60, 40],
        [120, 20]
      ],
      createdBy: "user"
    };
    const store = createCreativeCanvasStore({
      ...emptyDocument("board-astra-34"),
      items: [ink]
    });

    const view = wrap(store, <CreativeCanvas active />);
    const inkTile = view.container.querySelector(
      `[data-stage-item-id="${ink.id}"]`
    ) as HTMLElement;
    expect(inkTile).not.toBeNull();

    // Unfocused & unselected: neither focus nor selection stroke.
    expect(inkTile.querySelector('[data-ink-focus-stroke="true"]')).toBeNull();
    expect(inkTile.querySelector('[data-ink-selection-stroke="true"]')).toBeNull();

    // Keyboard focus on unselected ink: visible focus stroke renders.
    act(() => {
      fireEvent.focus(inkTile);
    });
    expect(inkTile.querySelector('[data-ink-focus-stroke="true"]')).not.toBeNull();
    expect(inkTile.querySelector('[data-ink-selection-stroke="true"]')).toBeNull();

    // Selecting the ink switches to selection stroke.
    act(() => {
      store.getState().setSelection([ink.id]);
    });
    expect(inkTile.querySelector('[data-ink-selection-stroke="true"]')).not.toBeNull();
    expect(inkTile.querySelector('[data-ink-focus-stroke="true"]')).toBeNull();
  });

  it("ASTRA-2 (web half): wheel pan/zoom cancels agent follow and persists viewport once settled", () => {
    jest.useFakeTimers();
    const img: ImageItem = {
      id: "img-wheel",
      type: "image",
      x: 100,
      y: 100,
      width: 200,
      height: 120,
      mediaKey: "media-wheel",
      assetId: hex("b"),
      createdBy: "user"
    };
    const store = createCreativeCanvasStore({
      ...emptyDocument("board-astra-2"),
      items: [img]
    });
    store.getState().setFollowAgent(true);

    const view = wrap(store, <CreativeCanvas active />);
    const viewport = view.container.querySelector(".nt-stage-viewport") as HTMLElement;
    mockViewportMetrics(viewport);

    // Wheel pan
    act(() => {
      fireEvent.wheel(viewport, { deltaX: 40, deltaY: 60 });
    });
    expect(store.getState().followAgent).toBe(false);

    act(() => {
      jest.advanceTimersByTime(500);
    });
    const afterPan = store.getState().viewport;
    expect(afterPan.x).toBeLessThan(0);
    expect(afterPan.y).toBeLessThan(0);

    // Wheel zoom (pinch / ctrl+wheel)
    act(() => {
      fireEvent.wheel(viewport, {
        deltaY: -120,
        ctrlKey: true,
        clientX: 400,
        clientY: 300
      });
      jest.advanceTimersByTime(500);
    });
    expect(store.getState().viewport.zoom).toBeGreaterThan(afterPan.zoom);
  });

  it("ASTRA-14: dragging a web frame excludes contained top-level locked items from drag and commit", () => {
    const frame: FrameItem = {
      id: "frame-lock-test",
      type: "frame",
      x: 40,
      y: 40,
      width: 460,
      height: 300,
      title: "Locked container",
      createdBy: "user"
    };
    const lockedNote: NoteItem = {
      id: "note-locked-inside",
      type: "note",
      x: 80,
      y: 100,
      width: 160,
      height: 80,
      content: "Locked card",
      locked: true,
      createdBy: "user"
    };
    const unlockedNote: NoteItem = {
      id: "note-unlocked-inside",
      type: "note",
      x: 280,
      y: 100,
      width: 160,
      height: 80,
      content: "Unlocked card",
      locked: false,
      createdBy: "user"
    };
    const store = createCreativeCanvasStore({
      ...emptyDocument("board-astra-14"),
      items: [frame, lockedNote, unlockedNote]
    });

    const view = wrap(store, <CreativeCanvas active />);
    const viewport = view.container.querySelector(".nt-stage-viewport") as HTMLElement;
    mockViewportMetrics(viewport);

    const frameTile = view.container.querySelector(
      `[data-stage-item-id="${frame.id}"]`
    ) as HTMLElement;
    const lockedTile = view.container.querySelector(
      `[data-stage-item-id="${lockedNote.id}"]`
    ) as HTMLElement;
    expect(frameTile).not.toBeNull();
    expect(lockedTile.getAttribute("data-locked")).toBe("true");

    act(() => {
      frameTile.dispatchEvent(
        pointerEvent("pointerdown", { clientX: 60, clientY: 60, pointerId: 61 })
      );
      viewport.dispatchEvent(
        pointerEvent("pointermove", { clientX: 140, clientY: 100, pointerId: 61 })
      );
      viewport.dispatchEvent(
        pointerEvent("pointerup", { clientX: 140, clientY: 100, pointerId: 61 })
      );
    });

    // Frame and unlocked note move by (+80, +40); locked note stays put.
    expect(store.getState().itemsById[frame.id]).toMatchObject({ x: 120, y: 80 });
    expect(store.getState().itemsById[unlockedNote.id]).toMatchObject({ x: 360, y: 140 });
    expect(store.getState().itemsById[lockedNote.id]).toMatchObject({ x: 80, y: 100 });
  });

  it("ASTRA2-1: intervening committed move during resize is preserved in document and undo history", () => {
    const note: NoteItem = {
      id: "note-intervening-move",
      type: "note",
      x: 100,
      y: 100,
      width: 160,
      height: 60,
      content: "Resize me while nudging",
      createdBy: "user"
    };
    const store = createCreativeCanvasStore({
      ...emptyDocument("board-astra2-1"),
      items: [note]
    });
    store.getState().setSelection([note.id]);

    const view = wrap(store, <CreativeCanvas active />);
    const viewport = view.container.querySelector(".nt-stage-viewport") as HTMLElement;
    mockViewportMetrics(viewport);

    const eastHandle = view.container.querySelector(
      '[data-stage-resize-handle="e"]'
    ) as HTMLElement;
    expect(eastHandle).not.toBeNull();

    // Start east resize from w=160 to w=190 (+30).
    act(() => {
      eastHandle.dispatchEvent(
        pointerEvent("pointerdown", { clientX: 260, clientY: 130, pointerId: 71 })
      );
      viewport.dispatchEvent(
        pointerEvent("pointermove", { clientX: 290, clientY: 130, pointerId: 71 })
      );
    });

    // Simulate an intervening committed move (x: 100 -> 101) while resize is in flight.
    act(() => {
      store.getState().checkpoint();
      store.getState().setPositions({ [note.id]: { x: 101, y: 100 } });
    });
    expect(store.getState().itemsById[note.id]).toMatchObject({ x: 101, width: 160 });
    expect(store.getState().past).toHaveLength(1);

    // Finish the east resize gesture.
    act(() => {
      viewport.dispatchEvent(
        pointerEvent("pointerup", { clientX: 290, clientY: 130, pointerId: 71 })
      );
    });

    // Both the intervening move (x=101) and the resize (+30 -> w=190) are preserved.
    expect(store.getState().itemsById[note.id]).toMatchObject({
      x: 101,
      y: 100,
      width: 190
    });
    expect(store.getState().past).toHaveLength(2);

    // First undo restores the intervening committed move (x=101, w=160) rather than losing it.
    act(() => {
      store.getState().undo();
    });
    expect(store.getState().itemsById[note.id]).toMatchObject({
      x: 101,
      y: 100,
      width: 160
    });

    // Second undo restores the original pre-move document (x=100, w=160).
    act(() => {
      store.getState().undo();
    });
    expect(store.getState().itemsById[note.id]).toMatchObject({
      x: 100,
      y: 100,
      width: 160
    });
  });

  it("B2 & OPUS-17: imports canvas-stage styles into @layer nt.stage and mounts .nt-canvas-theme bridge on CreativeCanvas", () => {
    const stageCss = readFileSync(
      join(__dirname, "..", "creativeCanvasStage.css"),
      "utf8"
    );
    expect(stageCss).toContain(
      '@import "@nodetool-ai/canvas-stage/styles.css" layer(nt.stage);'
    );
    expect(stageCss).toContain("@layer nt.editors {");

    const store = createCreativeCanvasStore(emptyDocument("board-stage-theme"));
    const view = wrap(store, <CreativeCanvas active />);
    const stageHost = view.container.querySelector('[data-workflow-editor="true"]');
    expect(stageHost).not.toBeNull();
    expect(stageHost!.classList.contains("nt-canvas-theme")).toBe(true);
    expect(stageHost!.classList.contains("nt-creative-canvas-stage")).toBe(true);
  });
});
