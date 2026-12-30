// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createRef, useState } from "react";
import { createPortal } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installPointerEventPolyfill } from "./pointerPolyfill.js";
import {
  CanvasStage,
  createCoreItemSpecs,
  StageLimitError,
  useStageCamera,
  useStageItems,
  type Camera,
  type CameraChangeMeta,
  type CommitResult,
  type DragUpdate,
  type ItemResize,
  type ItemSpec,
  type MoveCommit,
  type PointerIntent,
  type StageHandle,
  type StageItem,
  type StageLabels,
  type StagePort
} from "../src/index.js";

const LABELS: StageLabels = {
  viewport: "Stage",
  viewportDescription: "Infinite canvas",
  selected: "Selected",
  resize: "Resize",
  loadImageError: "Error",
  retry: "Retry",
  itemKinds: {
    note: "Note",
    text: "Text",
    frame: "Frame",
    image: "Image",
    ink: "Ink",
    arrow: "Arrow"
  }
};

function makeCoreSpecs() {
  return createCoreItemSpecs({
    labels: LABELS,
    renderImage: ({ item }) => <img alt={item.data.alt} src={item.data.mediaId} />
  });
}

function mockViewportRect(viewport: HTMLElement, width = 800, height = 600, left = 0, top = 0) {
  Object.defineProperty(viewport, "clientWidth", { configurable: true, value: width });
  Object.defineProperty(viewport, "clientHeight", { configurable: true, value: height });
  viewport.getBoundingClientRect = () =>
    ({
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
      x: left,
      y: top,
      toJSON: () => ({})
    }) as DOMRect;
}

class MockResizeObserver {
  static instances: MockResizeObserver[] = [];
  readonly callback: ResizeObserverCallback;
  readonly observed = new Set<Element>();
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    MockResizeObserver.instances.push(this);
  }
  observe(el: Element) {
    this.observed.add(el);
  }
  unobserve(el: Element) {
    this.observed.delete(el);
  }
  disconnect() {
    this.observed.clear();
  }
  trigger(el: Element) {
    this.callback([{ target: el } as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
}

beforeEach(() => {
  installPointerEventPolyfill();
  MockResizeObserver.instances = [];
  vi.stubGlobal("ResizeObserver", MockResizeObserver);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("CanvasStage interactions & lifecycle", () => {
  it("renders the 8-layer slot stack in paint order and exposes useStageItems & useStageCamera", () => {
    const items: StageItem[] = [
      { id: "n1", type: "note", x: 50, y: 60, width: 140, height: 80, z: 1, data: { text: "Note 1" } }
    ];
    let hookItemsCount = -1;
    let hookZoom = -1;

    function HookProbe() {
      const { items: ctxItems } = useStageItems();
      const { camera } = useStageCamera();
      hookItemsCount = ctxItems.length;
      hookZoom = camera.zoom;
      return <div data-testid="probe" />;
    }

    const port: StagePort = {
      items,
      camera: { x: 10, y: 20, zoom: 1.5 },
      selectedIds: [],
      tool: "select",
      editable: true,
      labels: LABELS,
      onSelectionChange: vi.fn()
    };

    const { container } = render(
      <CanvasStage
        port={port}
        specs={makeCoreSpecs()}
        underlay={() => <div data-testid="underlay" />}
        edges={() => <div data-testid="edges" />}
        overlay={() => <HookProbe />}
        screenOverlay={() => <div data-testid="screen-overlay" />}
        emptyState={<div data-testid="empty" />}
      />
    );

    const layers = Array.from(
      container.querySelectorAll<HTMLElement>("[data-stage-layer]")
    ).map((el) => el.dataset.stageLayer);
    expect(layers).toEqual([
      "underlay",
      "items",
      "edges",
      "preview",
      "overlay",
      "screen-overlay",
      "empty-state"
    ]);
    expect(hookItemsCount).toBe(1);
    expect(hookZoom).toBe(1.5);
  });

  it("handles preview settlement: async applied, rejected, consumed, error, interrupted, and unmount", async () => {
    const baseItem: StageItem = {
      id: "n1",
      type: "note",
      x: 40,
      y: 50,
      width: 120,
      height: 80,
      version: 7,
      data: { text: "Card" }
    };

    let resolveCommit!: (r: CommitResult) => void;
    let rejectCommit!: (e: Error) => void;
    const commits: MoveCommit[] = [];
    const errors: unknown[] = [];
    let mode: "async-applied" | "async-rejected" | "async-consumed" | "async-throw" | "sync-throw" =
      "async-applied";

    function Harness() {
      const [items, setItems] = useState<StageItem[]>([baseItem]);
      const [selectedIds, setSelectedIds] = useState<string[]>(["n1"]);
      const port: StagePort = {
        items,
        camera: { x: 0, y: 0, zoom: 1 },
        selectedIds,
        tool: "select",
        editable: true,
        labels: LABELS,
        onSelectionChange: setSelectedIds,
        onCommitError: (err) => errors.push(err),
        onCommitMove: (commit) => {
          commits.push(commit);
          if (mode === "sync-throw") {
            throw new Error("sync boom");
          }
          return new Promise<CommitResult>((res, rej) => {
            resolveCommit = (result) => {
              if (result === "applied") {
                setItems((prev) =>
                  prev.map((it) => {
                    const m = commit.moves.find((mv) => mv.base.id === it.id);
                    return m ? { ...it, x: m.x, y: m.y } : it;
                  })
                );
              }
              res(result);
            };
            rejectCommit = rej;
          });
        }
      };
      return <CanvasStage port={port} specs={makeCoreSpecs()} />;
    }

    const { container, unmount } = render(<Harness />);
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport);
    const tile = () => container.querySelector<HTMLElement>('[data-stage-item-id="n1"]')!;

    const dragBy = (dx: number, dy: number) => {
      fireEvent.pointerDown(tile(), { pointerId: 1, button: 0, buttons: 1, clientX: 60, clientY: 60 });
      fireEvent.pointerMove(viewport, {
        pointerId: 1,
        buttons: 1,
        clientX: 60 + dx,
        clientY: 60 + dy
      });
      fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 60 + dx, clientY: 60 + dy });
    };

    // 1. Async applied: stays at preview position while settling, keeps new position after resolve.
    mode = "async-applied";
    dragBy(30, 20);
    expect(tile().style.transform).toBe("translate(70px, 70px)");
    expect(commits[0].moves[0].base.version).toBe(7);
    await act(async () => {
      resolveCommit("applied");
    });
    expect(tile().style.transform).toBe("translate(70px, 70px)");

    // 2. Async rejected: snaps back to base once settled.
    mode = "async-rejected";
    dragBy(40, 0);
    expect(tile().style.transform).toBe("translate(110px, 70px)");
    await act(async () => {
      resolveCommit("rejected");
    });
    expect(tile().style.transform).toBe("translate(70px, 70px)");

    // 3. Async consumed: snaps back to base once settled.
    mode = "async-consumed";
    dragBy(50, 0);
    expect(tile().style.transform).toBe("translate(120px, 70px)");
    await act(async () => {
      resolveCommit("consumed");
    });
    expect(tile().style.transform).toBe("translate(70px, 70px)");

    // 4. Async rejection: forwards error to onCommitError and clears preview.
    mode = "async-throw";
    dragBy(25, 0);
    expect(tile().style.transform).toBe("translate(95px, 70px)");
    await act(async () => {
      rejectCommit(new Error("async boom"));
    });
    expect(errors).toHaveLength(1);
    expect(tile().style.transform).toBe("translate(70px, 70px)");

    // 5. Synchronous throw: forwards error and clears preview synchronously.
    mode = "sync-throw";
    dragBy(25, 0);
    expect(errors).toHaveLength(2);
    expect(tile().style.transform).toBe("translate(70px, 70px)");

    // 6. Interrupted settling: starting a new gesture invalidates old settling token.
    mode = "async-rejected";
    dragBy(60, 0);
    const staleResolve = resolveCommit;
    expect(tile().style.transform).toBe("translate(130px, 70px)");
    // New pointerdown interrupts settling and clears old preview immediately.
    fireEvent.pointerDown(tile(), { pointerId: 2, button: 0, buttons: 1, clientX: 80, clientY: 80 });
    expect(tile().style.transform).toBe("translate(70px, 70px)");
    fireEvent.pointerMove(viewport, { pointerId: 2, buttons: 1, clientX: 100, clientY: 80 });
    expect(tile().style.transform).toBe("translate(90px, 70px)");
    // Resolving the stale commit must NOT clear the active new gesture's preview!
    await act(async () => {
      staleResolve("rejected");
    });
    expect(tile().style.transform).toBe("translate(90px, 70px)");
    fireEvent.pointerUp(viewport, { pointerId: 2, clientX: 100, clientY: 80 });

    // 7. Unmount while settling does not throw.
    const unmountResolve = resolveCommit;
    unmount();
    await act(async () => {
      unmountResolve("applied");
    });
  });

  it("defers pointer capture until drag threshold and resets on buttons === 0", () => {
    const onCommitMove = vi.fn(() => "applied" as const);
    const onPointerIntent = vi.fn();
    const port: StagePort = {
      items: [{ id: "n1", type: "note", x: 10, y: 10, width: 100, height: 80, data: { text: "A" } }],
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: ["n1"],
      tool: "select",
      editable: true,
      labels: LABELS,
      onSelectionChange: vi.fn(),
      onCommitMove,
      onPointerIntent
    };

    const { container } = render(<CanvasStage port={port} specs={makeCoreSpecs()} />);
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport);
    const captured: number[] = [];
    viewport.setPointerCapture = (id) => captured.push(id);
    const tile = container.querySelector<HTMLElement>('[data-stage-item-id="n1"]')!;

    // Pointerdown does NOT capture yet.
    fireEvent.pointerDown(tile, { pointerId: 1, button: 0, buttons: 1, clientX: 20, clientY: 20 });
    expect(captured).toEqual([]);

    // Small move (< 3px) does NOT capture.
    fireEvent.pointerMove(viewport, { pointerId: 1, buttons: 1, clientX: 21, clientY: 21 });
    expect(captured).toEqual([]);

    // buttons === 0 while in pointing resets cleanly to idle (no click, no commit).
    fireEvent.pointerMove(viewport, { pointerId: 1, buttons: 0, clientX: 80, clientY: 80 });
    fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 80, clientY: 80 });
    expect(captured).toEqual([]);
    expect(onCommitMove).not.toHaveBeenCalled();
    expect(onPointerIntent).not.toHaveBeenCalled();

    // Moving >= 3px with buttons: 1 captures and drags.
    fireEvent.pointerDown(tile, { pointerId: 2, button: 0, buttons: 1, clientX: 20, clientY: 20 });
    expect(captured).toEqual([]);
    fireEvent.pointerMove(viewport, { pointerId: 2, buttons: 1, clientX: 30, clientY: 20 });
    expect(captured).toEqual([2]);
    fireEvent.pointerUp(viewport, { pointerId: 2, clientX: 30, clientY: 20 });
    expect(onCommitMove).toHaveBeenCalledTimes(1);
  });

  it("enforces data-stage-interactive tokens (drag, select, wheel) and portaled event guard", () => {
    const onSelectionChange = vi.fn();
    const onCommitMove = vi.fn(() => "applied" as const);
    const onPointerIntent = vi.fn();
    const onCameraChange = vi.fn();

    const portalTarget = document.createElement("div");
    document.body.appendChild(portalTarget);

    const customSpecs = new Map<string, ItemSpec<unknown>>([
      [
        "rich",
        {
          type: "rich",
          render: () => (
            <div>
              <div data-testid="drag-only" data-stage-interactive="drag">
                Video
              </div>
              <div data-testid="select-opt" data-stage-interactive="drag select">
                Action
              </div>
              <div data-testid="scroll-area" data-stage-interactive="wheel">
                Scrollable
              </div>
              {createPortal(
                <button type="button" data-testid="portaled-btn">
                  Portaled
                </button>,
                portalTarget
              )}
            </div>
          )
        }
      ]
    ]);

    const port: StagePort = {
      items: [{ id: "r1", type: "rich", x: 0, y: 0, width: 200, height: 150, data: {} }],
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: [],
      tool: "select",
      editable: true,
      labels: LABELS,
      onSelectionChange,
      onCommitMove,
      onPointerIntent,
      onCameraChange
    };

    const { container, getByTestId } = render(
      <CanvasStage
        port={port}
        specs={customSpecs}
        edges={() => (
          <button type="button" data-testid="edge-hit" data-stage-interactive="drag select">
            Edge
          </button>
        )}
      />
    );
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport);

    // 1. drag-only opt-out: clicking selects enclosing item, dragging does NOT move it.
    const dragOnly = getByTestId("drag-only");
    fireEvent.pointerDown(dragOnly, { pointerId: 1, button: 0, buttons: 1, clientX: 20, clientY: 20 });
    expect(onSelectionChange).toHaveBeenCalledWith(["r1"]);
    fireEvent.pointerMove(viewport, { pointerId: 1, buttons: 1, clientX: 80, clientY: 80 });
    fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 80, clientY: 80 });
    expect(onCommitMove).not.toHaveBeenCalled();

    // 2. select opt-out (edge hit path): neither selects nor fires empty-canvas click intent.
    onSelectionChange.mockClear();
    onPointerIntent.mockClear();
    const edgeHit = getByTestId("edge-hit");
    fireEvent.pointerDown(edgeHit, { pointerId: 2, button: 0, buttons: 1, clientX: 50, clientY: 50 });
    fireEvent.pointerUp(edgeHit, { pointerId: 2, clientX: 50, clientY: 50 });
    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(onPointerIntent).not.toHaveBeenCalled();

    // 3. wheel opt-out: plain wheel does not preventDefault or pan; Ctrl+wheel zooms.
    const scrollArea = getByTestId("scroll-area");
    const plainWheel = new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true });
    scrollArea.dispatchEvent(plainWheel);
    expect(plainWheel.defaultPrevented).toBe(false);
    expect(onCameraChange).not.toHaveBeenCalled();

    const ctrlWheel = new WheelEvent("wheel", {
      deltaY: -100,
      ctrlKey: true,
      bubbles: true,
      cancelable: true
    });
    scrollArea.dispatchEvent(ctrlWheel);
    expect(ctrlWheel.defaultPrevented).toBe(true);
    expect(onCameraChange).toHaveBeenCalled();

    // 4. Portaled event guard: pointerDown inside React portal is ignored.
    onSelectionChange.mockClear();
    onPointerIntent.mockClear();
    const portaledBtn = portalTarget.querySelector("[data-testid='portaled-btn']")!;
    fireEvent.pointerDown(portaledBtn, { pointerId: 3, button: 0, buttons: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(portaledBtn, { pointerId: 3, clientX: 10, clientY: 10 });
    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(onPointerIntent).not.toHaveBeenCalled();

    document.body.removeChild(portalTarget);
  });

  it("moves parentId children in parent-local coords and carries contained items on frame drag", () => {
    const commits: MoveCommit[] = [];
    const updates: DragUpdate[] = [];
    const items: StageItem[] = [
      { id: "frame-1", type: "frame", x: 0, y: 0, width: 300, height: 300, z: 0, data: { title: "F" } },
      { id: "inside", type: "note", x: 40, y: 40, width: 100, height: 80, z: 1, data: { text: "In" } },
      {
        id: "pinned",
        type: "note",
        x: 10,
        y: 20,
        width: 60,
        height: 40,
        parentId: "inside",
        z: 2,
        data: { text: "Pin" }
      }
    ];

    const port: StagePort = {
      items,
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: ["frame-1"],
      tool: "select",
      editable: true,
      labels: LABELS,
      onSelectionChange: vi.fn(),
      onDragUpdate: (u) => updates.push(u),
      onCommitMove: (c) => {
        commits.push(c);
        return "applied";
      }
    };

    const { container, rerender } = render(<CanvasStage port={port} specs={makeCoreSpecs()} />);
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport);

    // Pinned child renders at board-absolute (40+10, 40+20) = (50, 60).
    const pinnedTile = container.querySelector<HTMLElement>('[data-stage-item-id="pinned"]')!;
    expect(pinnedTile.style.transform).toBe("translate(50px, 60px)");

    // Drag frame-1 by (+20, +30): carries "inside" (top-level centered in frame), and pinned follows geometrically.
    const frameTile = container.querySelector<HTMLElement>('[data-stage-item-id="frame-1"]')!;
    fireEvent.pointerDown(frameTile, { pointerId: 1, button: 0, buttons: 1, clientX: 5, clientY: 5 });
    fireEvent.pointerMove(viewport, { pointerId: 1, buttons: 1, clientX: 25, clientY: 35 });
    expect(pinnedTile.style.transform).toBe("translate(70px, 90px)");
    fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 25, clientY: 35 });

    expect(updates.map((u) => u.phase)).toEqual(["start", "move", "end"]);
    expect(commits).toHaveLength(1);
    const movedById = new Map(commits[0].moves.map((m) => [m.base.id, m]));
    expect(movedById.get("frame-1")).toMatchObject({ x: 20, y: 30 });
    expect(movedById.get("inside")).toMatchObject({ x: 60, y: 70 });
    expect(movedById.has("pinned")).toBe(false);

    // Drag pinned child alone by (+15, +10): commits parent-local (25, 30) with parentId: "inside".
    rerender(
      <CanvasStage port={{ ...port, selectedIds: ["pinned"] }} specs={makeCoreSpecs()} />
    );
    fireEvent.pointerDown(pinnedTile, { pointerId: 2, button: 0, buttons: 1, clientX: 55, clientY: 65 });
    fireEvent.pointerMove(viewport, { pointerId: 2, buttons: 1, clientX: 70, clientY: 75 });
    fireEvent.pointerUp(viewport, { pointerId: 2, clientX: 70, clientY: 75 });

    expect(commits).toHaveLength(2);
    expect(commits[1].moves).toEqual([
      expect.objectContaining({ base: items[2], x: 25, y: 30, parentId: "inside" })
    ]);
  });

  it("resizes via 8 handles with nw origin shift and keepAspect", () => {
    const resizes: ItemResize[] = [];
    const items: StageItem[] = [
      { id: "img-1", type: "image", x: 100, y: 100, width: 200, height: 100, data: { mediaId: "a", alt: "A" } }
    ];
    const port: StagePort = {
      items,
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: ["img-1"],
      tool: "select",
      editable: true,
      labels: LABELS,
      onSelectionChange: vi.fn(),
      onCommitResize: (r) => {
        resizes.push(r);
        return "applied";
      }
    };

    const { container } = render(<CanvasStage port={port} specs={makeCoreSpecs()} />);
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport);

    const handles = container.querySelectorAll("[data-stage-resize-handle]");
    expect(handles.length).toBe(8);

    const nw = container.querySelector<HTMLElement>('[data-stage-resize-handle="nw"]')!;
    fireEvent.pointerDown(nw, { pointerId: 1, button: 0, buttons: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(viewport, {
      pointerId: 1,
      buttons: 1,
      shiftKey: true,
      clientX: 50,
      clientY: 95
    });
    fireEvent.pointerUp(viewport, { pointerId: 1, shiftKey: true, clientX: 50, clientY: 95 });

    expect(resizes).toHaveLength(1);
    expect(resizes[0].width).toBeCloseTo(250, 5);
    expect(resizes[0].height).toBeCloseTo(125, 5);
    expect(resizes[0].x).toBeCloseTo(50, 5);
    expect(resizes[0].y).toBeCloseTo(75, 5);
    expect(resizes[0].source).toBe("pointer");
  });

  it("performs stroke-only hit-testing at zoom 2, above-tile slop scan, near-miss fallback, and HTML child bypass", () => {
    const selectedHistory: string[][] = [];
    const baseSpecs = makeCoreSpecs();
    const inkSpec = baseSpecs.get("ink")!;
    const inkWithWords: ItemSpec<never> = {
      ...inkSpec,
      render: (ctx) => (
        <>
          {inkSpec.render(ctx)}
          <div data-testid="ink-words" style={{ pointerEvents: "auto" }}>
            Caption
          </div>
        </>
      )
    };
    const specs = new Map(baseSpecs);
    specs.set("ink", inkWithWords);

    const items: StageItem[] = [
      { id: "img-1", type: "image", x: 0, y: 0, width: 200, height: 200, z: 1, data: { mediaId: "m", alt: "M" } },
      {
        id: "ink-1",
        type: "ink",
        x: 0,
        y: 0,
        width: 200,
        height: 200,
        z: 2,
        data: {
          coordinateSpace: "local",
          strokeWidth: 16,
          points: [
            { x: 0, y: 0 },
            { x: 200, y: 200 }
          ]
        }
      }
    ];

    const port: StagePort = {
      items,
      camera: { x: 0, y: 0, zoom: 2 },
      selectedIds: [],
      tool: "select",
      editable: true,
      labels: LABELS,
      onSelectionChange: (ids) => selectedHistory.push(ids)
    };

    const { container, getByTestId } = render(<CanvasStage port={port} specs={specs} />);
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport);

    const imgTile = container.querySelector<HTMLElement>('[data-stage-item-id="img-1"]')!;
    const inkTile = container.querySelector<HTMLElement>('[data-stage-item-id="ink-1"]')!;

    // 1. Clicking empty diagonal interior of ink-1 (canvas 10, 190 -> client 20, 380) falls through to img-1.
    fireEvent.pointerDown(inkTile, { pointerId: 1, button: 0, buttons: 1, clientX: 20, clientY: 380 });
    fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 20, clientY: 380 });
    expect(selectedHistory.at(-1)).toEqual(["img-1"]);

    // 2. Clicking near ink stroke while event.target is underlying imgTile (canvas 100, 106 -> 6/sqrt(2) ~= 4.24 <= 8):
    // above-tile slop scan selects ink-1!
    fireEvent.pointerDown(imgTile, { pointerId: 2, button: 0, buttons: 1, clientX: 200, clientY: 212 });
    fireEvent.pointerUp(viewport, { pointerId: 2, clientX: 200, clientY: 212 });
    expect(selectedHistory.at(-1)).toEqual(["ink-1"]);

    // 3. Near-miss over empty viewport just off stroke end (canvas 202, 202 -> client 404, 404): selects ink-1.
    fireEvent.pointerDown(viewport, { pointerId: 3, button: 0, buttons: 1, clientX: 404, clientY: 404 });
    fireEvent.pointerUp(viewport, { pointerId: 3, clientX: 404, clientY: 404 });
    expect(selectedHistory.at(-1)).toEqual(["ink-1"]);

    // 4. Clicking HTML child (ink words) even far from stroke geometry bypasses spec.hitTest and selects ink-1.
    const words = getByTestId("ink-words");
    fireEvent.pointerDown(words, { pointerId: 4, button: 0, buttons: 1, clientX: 20, clientY: 380 });
    fireEvent.pointerUp(viewport, { pointerId: 4, clientX: 20, clientY: 380 });
    expect(selectedHistory.at(-1)).toEqual(["ink-1"]);

    // 5. Above-tile geometric hitTest runs before matched tile's HTML-child bypass (ASTRA-19):
    // an upper ink stroke painted above lower ink-1 wins when the pointer hits upper ink-top,
    // while clicking ink-1's HTML words away from ink-top still bypasses ink-1's own spec.hitTest.
    const stackedItems: StageItem[] = [
      ...items,
      {
        id: "ink-top",
        type: "ink",
        x: 0,
        y: 0,
        width: 200,
        height: 200,
        z: 3,
        data: {
          coordinateSpace: "local",
          strokeWidth: 4,
          points: [
            { x: 0, y: 190 },
            { x: 50, y: 190 }
          ]
        }
      }
    ];
    const stackedSelected: string[][] = [];
    const { container: c2 } = render(
      <CanvasStage
        port={{ ...port, items: stackedItems, onSelectionChange: (ids) => stackedSelected.push(ids) }}
        specs={specs}
      />
    );
    const vp2 = c2.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(vp2);
    const lowerWords = c2.querySelector<HTMLElement>('[data-stage-item-id="ink-1"] [data-testid="ink-words"]')!;
    // Canvas (10, 190) -> client (20, 380) hits higher-painted ink-top's stroke first.
    fireEvent.pointerDown(lowerWords, { pointerId: 5, button: 0, buttons: 1, clientX: 20, clientY: 380 });
    fireEvent.pointerUp(vp2, { pointerId: 5, clientX: 20, clientY: 380 });
    expect(stackedSelected.at(-1)).toEqual(["ink-top"]);

    // Canvas (10, 140) -> client (20, 280) misses ink-top and falls to ink-1's HTML-child bypass.
    fireEvent.pointerDown(lowerWords, { pointerId: 6, button: 0, buttons: 1, clientX: 20, clientY: 280 });
    fireEvent.pointerUp(vp2, { pointerId: 6, clientX: 20, clientY: 280 });
    expect(stackedSelected.at(-1)).toEqual(["ink-1"]);
  });

  it("measures autoHeight growth and shrink without item.height floor", () => {
    const measured: Array<[string, number]> = [];
    const specs = new Map<string, ItemSpec<unknown>>([
      [
        "auto",
        {
          type: "auto",
          autoHeight: true,
          minHeight: 40,
          render: ({ item }) => <div>{String(item.data)}</div>
        }
      ]
    ]);
    const port: StagePort = {
      items: [{ id: "a1", type: "auto", x: 0, y: 0, width: 200, height: 120, data: "text" }],
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: [],
      tool: "select",
      editable: true,
      labels: LABELS,
      onSelectionChange: vi.fn(),
      onMeasure: (id, h) => measured.push([id, h])
    };

    const { container } = render(<CanvasStage port={port} specs={specs} />);
    const tile = container.querySelector<HTMLElement>('[data-stage-item-id="a1"]')!;
    expect(tile.style.height).toBe("auto");
    expect(tile.style.minHeight).toBe("40px");

    const observer = MockResizeObserver.instances.find((inst) => inst.observed.has(tile))!;
    expect(observer).toBeDefined();

    // Small <= 0.5px difference ignored.
    Object.defineProperty(tile, "offsetHeight", { configurable: true, value: 120.4 });
    observer.trigger(tile);
    expect(measured).toEqual([]);

    // Grow to 180.
    Object.defineProperty(tile, "offsetHeight", { configurable: true, value: 180 });
    observer.trigger(tile);
    expect(measured).toEqual([["a1", 180]]);

    // Shrink to 64 (smaller than item.height = 120).
    Object.defineProperty(tile, "offsetHeight", { configurable: true, value: 64 });
    observer.trigger(tile);
    expect(measured).toEqual([
      ["a1", 180],
      ["a1", 64]
    ]);
  });

  it("keeps off-screen roving tabStop mounted and supports StageHandle.focusItem un-cull + reveal", () => {
    const stageRef = createRef<StageHandle>();
    const onCameraChange = vi.fn();
    const items: StageItem[] = [
      { id: "near", type: "note", x: 50, y: 50, width: 100, height: 80, data: { text: "Near" } },
      { id: "far-stop", type: "note", x: 5000, y: 5000, width: 100, height: 80, data: { text: "TabStop" } },
      { id: "far-culled", type: "note", x: 8000, y: 8000, width: 100, height: 80, data: { text: "Culled" } }
    ];

    const port: StagePort = {
      items,
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: [],
      tool: "select",
      editable: true,
      labels: LABELS,
      onSelectionChange: vi.fn(),
      onCameraChange
    };

    const { container } = render(
      <CanvasStage ref={stageRef} port={port} specs={makeCoreSpecs()} tabStop="far-stop" />
    );
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport, 800, 600);
    // Trigger viewport resize observer so size becomes 800x600.
    const vpObs = MockResizeObserver.instances.find((inst) => inst.observed.has(viewport))!;
    act(() => {
      vpObs.trigger(viewport);
    });

    // Near item and off-screen tabStop are mounted; far idle item is culled.
    expect(container.querySelector('[data-stage-item-id="near"]')).not.toBeNull();
    const tabStopEl = container.querySelector<HTMLElement>('[data-stage-item-id="far-stop"]');
    expect(tabStopEl).not.toBeNull();
    expect(tabStopEl?.tabIndex).toBe(0);
    expect(container.querySelector('[data-stage-item-id="far-culled"]')).toBeNull();

    // focusItem on culled item un-culls, reveals camera, and focuses the tile.
    act(() => {
      stageRef.current?.focusItem("far-culled");
    });
    const unculled = container.querySelector<HTMLElement>('[data-stage-item-id="far-culled"]');
    expect(unculled).not.toBeNull();
    expect(document.activeElement).toBe(unculled);
    expect(onCameraChange).toHaveBeenCalled();

    // focusItem(null) focuses viewport.
    act(() => {
      stageRef.current?.focusItem(null);
    });
    expect(document.activeElement).toBe(viewport);
  });

  it("emits doubleClick, hoverEnter/hoverLeave, drop, paste, and enforces data-stage-interactive='keys'", () => {
    const intents: PointerIntent[] = [];
    const drops: Array<{ x: number; y: number }> = [];
    const pastes: Array<{ x: number; y: number }> = [];
    const onKeyDown = vi.fn();

    const specs = new Map<string, ItemSpec<unknown>>([
      [
        "card",
        {
          type: "card",
          render: () => (
            <div>
              <span>Card body</span>
              <div data-testid="keys-opt" tabIndex={0} data-stage-interactive="keys">
                Custom keys
              </div>
              <input data-testid="card-input" />
            </div>
          )
        }
      ]
    ]);

    const port: StagePort = {
      items: [{ id: "c1", type: "card", x: 50, y: 50, width: 150, height: 100, data: {} }],
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: [],
      tool: "select",
      editable: true,
      labels: LABELS,
      onSelectionChange: vi.fn(),
      onPointerIntent: (i) => intents.push(i),
      onDrop: (_dt, at) => drops.push(at),
      onPaste: (_cd, at) => pastes.push(at)
    };

    const { container, getByTestId } = render(
      <CanvasStage port={port} specs={specs} onKeyDown={onKeyDown} />
    );
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport, 800, 600, 0, 0);
    const vpObs = MockResizeObserver.instances.find((inst) => inst.observed.has(viewport))!;
    act(() => {
      vpObs.trigger(viewport);
    });
    const tile = container.querySelector<HTMLElement>('[data-stage-item-id="c1"]')!;

    // Hover enter -> leave.
    fireEvent.pointerMove(tile, { pointerId: 1, clientX: 80, clientY: 80 });
    fireEvent.pointerMove(viewport, { pointerId: 1, clientX: 400, clientY: 400 });
    expect(intents.map((i) => [i.kind, i.itemId])).toEqual([
      ["hoverEnter", "c1"],
      ["hoverLeave", "c1"]
    ]);

    // Double click on tile vs empty canvas.
    fireEvent.doubleClick(tile, { clientX: 80, clientY: 80 });
    fireEvent.doubleClick(viewport, { clientX: 400, clientY: 400 });
    expect(intents.slice(-2).map((i) => [i.kind, i.itemId])).toEqual([
      ["doubleClick", "c1"],
      ["doubleClick", null]
    ]);

    // Drop on viewport maps client coords to canvas coords.
    fireEvent.dragOver(viewport, { dataTransfer: { types: ["Files"] } });
    expect(viewport.hasAttribute("data-dropping")).toBe(true);
    fireEvent.drop(viewport, { clientX: 250, clientY: 180, dataTransfer: { files: [] } });
    expect(viewport.hasAttribute("data-dropping")).toBe(false);
    expect(drops).toEqual([{ x: 250, y: 180 }]);

    // Paste on viewport uses center; paste inside input is skipped.
    fireEvent.paste(getByTestId("card-input"), { clipboardData: { files: [] } });
    expect(pastes).toHaveLength(0);
    fireEvent.paste(viewport, { clipboardData: { files: [] } });
    expect(pastes).toEqual([{ x: 400, y: 300 }]);

    // Space inside data-stage-interactive="keys" does NOT enter Space-pan.
    const keysOpt = getByTestId("keys-opt");
    keysOpt.focus();
    fireEvent.keyDown(keysOpt, { key: " ", code: "Space" });
    expect(viewport.hasAttribute("data-space-pan")).toBe(false);
  });

  it("keeps viewport tabbable when tabStop is omitted and preserves pointer-down base snapshot across remote edits", () => {
    const commits: MoveCommit[] = [];
    const initialItem: StageItem = {
      id: "n1",
      type: "note",
      x: 20,
      y: 30,
      width: 100,
      height: 80,
      version: 3,
      data: { text: "Original" }
    };

    const basePort: StagePort = {
      items: [initialItem],
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: ["n1"],
      tool: "select",
      editable: true,
      labels: LABELS,
      onSelectionChange: vi.fn(),
      onCommitMove: (c) => {
        commits.push(c);
        return "applied";
      }
    };

    const { container, rerender } = render(
      <CanvasStage port={basePort} specs={makeCoreSpecs()} />
    );
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport);

    // Omitted tabStop keeps viewport reachable via Tab even when items exist.
    expect(viewport.tabIndex).toBe(0);

    // Providing a matching tabStop hands tabIndex=0 to the tile and -1 to the viewport.
    rerender(<CanvasStage port={basePort} specs={makeCoreSpecs()} tabStop="n1" />);
    expect(viewport.tabIndex).toBe(-1);
    const tile = container.querySelector<HTMLElement>('[data-stage-item-id="n1"]')!;
    expect(tile.tabIndex).toBe(0);

    // Pointer-down captures version 3; remote edit bumps version to 4 before threshold crossing.
    fireEvent.pointerDown(tile, { pointerId: 1, button: 0, buttons: 1, clientX: 40, clientY: 40 });
    rerender(
      <CanvasStage
        port={{
          ...basePort,
          items: [{ ...initialItem, version: 4, data: { text: "Remote edit" } }]
        }}
        specs={makeCoreSpecs()}
        tabStop="n1"
      />
    );
    fireEvent.pointerMove(viewport, { pointerId: 1, buttons: 1, clientX: 60, clientY: 55 });
    fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 60, clientY: 55 });

    expect(commits).toHaveLength(1);
    expect(commits[0].moves[0].base.version).toBe(3);
    expect(commits[0].moves[0].x).toBe(40);
    expect(commits[0].moves[0].y).toBe(45);
  });

  it("emits full wheel gesture lifecycle (start, move, debounced end) and cancels timer on interruption/unmount (ASTRA-2)", () => {
    vi.useFakeTimers();
    try {
      const stageRef = createRef<StageHandle>();
      const events: Array<{ camera: Camera; meta: CameraChangeMeta }> = [];
      const port: StagePort = {
        items: [],
        camera: { x: 0, y: 0, zoom: 1 },
        selectedIds: [],
        tool: "select",
        editable: true,
        labels: LABELS,
        onSelectionChange: vi.fn(),
        onCameraChange: (camera, meta) => events.push({ camera, meta })
      };

      const { container, unmount } = render(
        <CanvasStage ref={stageRef} port={port} specs={makeCoreSpecs()} />
      );
      const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
      mockViewportRect(viewport);

      // Two consecutive wheel pans emit one start, two moves, and one debounced end.
      fireEvent.wheel(viewport, { deltaX: 20, deltaY: 10 });
      fireEvent.wheel(viewport, { deltaX: 15, deltaY: 5 });
      expect(events.map((e) => e.meta)).toEqual([
        { source: "user", phase: "start" },
        { source: "user", phase: "move" },
        { source: "user", phase: "move" }
      ]);

      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(events.map((e) => e.meta)).toEqual([
        { source: "user", phase: "start" },
        { source: "user", phase: "move" },
        { source: "user", phase: "move" },
        { source: "user", phase: "end" }
      ]);
      expect(events.at(-1)?.camera).toEqual({ x: -35, y: -15, zoom: 1 });

      // API setCamera interrupts a pending wheel debounce without letting stale wheel end fire.
      events.length = 0;
      fireEvent.wheel(viewport, { deltaX: 10, deltaY: 0 });
      expect(events.map((e) => e.meta)).toEqual([
        { source: "user", phase: "start" },
        { source: "user", phase: "move" }
      ]);
      act(() => {
        stageRef.current?.setCamera({ x: 500, y: 500, zoom: 1 });
      });
      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(events.map((e) => e.meta)).toEqual([
        { source: "user", phase: "start" },
        { source: "user", phase: "move" },
        { source: "api", phase: "end" }
      ]);

      // Unmount cancels pending wheel end timer cleanly.
      events.length = 0;
      fireEvent.wheel(viewport, { deltaX: 5, deltaY: 0 });
      unmount();
      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(events.map((e) => e.meta)).toEqual([
        { source: "user", phase: "start" },
        { source: "user", phase: "move" }
      ]);

      // Host that re-renders with a fresh equal port.camera object on phase: "start"
      // (e.g. disabling agent follow) and only persists port.camera on phase: "end"
      // must NOT cancel the pending wheel debounce timer.
      const persisted: Camera[] = [];
      const hostPhases: CameraChangeMeta["phase"][] = [];
      function EndOnlyCameraHost() {
        const [storedCamera, setStoredCamera] = useState<Camera>({ x: 0, y: 0, zoom: 1 });
        const [followAgent, setFollowAgent] = useState(true);
        const hostPort: StagePort = {
          items: [],
          // Fresh object literal with unchanged values on every render.
          camera: { x: storedCamera.x, y: storedCamera.y, zoom: storedCamera.zoom },
          selectedIds: [],
          tool: "select",
          editable: true,
          labels: LABELS,
          onSelectionChange: vi.fn(),
          onCameraChange: (cam, meta) => {
            hostPhases.push(meta.phase);
            if (meta.source === "user" && meta.phase === "start") {
              setFollowAgent(false);
            }
            if (meta.phase === "end") {
              persisted.push(cam);
              setStoredCamera(cam);
            }
          }
        };
        return (
          <div data-follow={String(followAgent)}>
            <CanvasStage port={hostPort} specs={makeCoreSpecs()} />
          </div>
        );
      }

      const { container: c2 } = render(<EndOnlyCameraHost />);
      const vp2 = c2.querySelector<HTMLElement>("[data-canvas-viewport]")!;
      mockViewportRect(vp2);
      fireEvent.wheel(vp2, { deltaX: 25, deltaY: 15 });
      expect(hostPhases).toEqual(["start", "move"]);
      expect(persisted).toEqual([]);
      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(hostPhases).toEqual(["start", "move", "end"]);
      expect(persisted).toEqual([{ x: -25, y: -15, zoom: 1 }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores descendant lostpointercapture during touch capture transfer and cancels on viewport capture loss (ASTRA-3)", () => {
    const commits: MoveCommit[] = [];
    const items: StageItem[] = [
      { id: "n1", type: "note", x: 20, y: 20, width: 120, height: 80, data: { text: "Touch card" } }
    ];
    const port: StagePort = {
      items,
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: ["n1"],
      tool: "select",
      editable: true,
      labels: LABELS,
      onSelectionChange: vi.fn(),
      onCommitMove: (c) => {
        commits.push(c);
        return "applied";
      }
    };
    const { container } = render(<CanvasStage port={port} specs={makeCoreSpecs()} />);
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport);
    const tile = container.querySelector<HTMLElement>('[data-stage-item-id="n1"]')!;

    // Simulate real browser touch implicit capture transfer: when viewport calls setPointerCapture,
    // the tile emits a bubbling lostpointercapture event.
    viewport.setPointerCapture = (pointerId: number) => {
      fireEvent(
        tile,
        new window.PointerEvent("lostpointercapture", {
          bubbles: true,
          pointerId,
          pointerType: "touch"
        })
      );
    };

    fireEvent.pointerDown(tile, { pointerId: 10, pointerType: "touch", button: 0, clientX: 40, clientY: 40 });
    fireEvent.pointerMove(viewport, { pointerId: 10, pointerType: "touch", clientX: 80, clientY: 70 });
    expect(tile.style.transform).toBe("translate(60px, 50px)");
    fireEvent.pointerUp(viewport, { pointerId: 10, pointerType: "touch", clientX: 80, clientY: 70 });
    expect(commits).toHaveLength(1);
    expect(commits[0].moves[0]).toMatchObject({ x: 60, y: 50 });

    // Genuine viewport-owned lostpointercapture DOES cancel the drag without committing.
    fireEvent.pointerDown(tile, { pointerId: 11, pointerType: "touch", button: 0, clientX: 40, clientY: 40 });
    fireEvent.pointerMove(viewport, { pointerId: 11, pointerType: "touch", clientX: 90, clientY: 70 });
    expect(tile.style.transform).toBe("translate(70px, 50px)");
    fireEvent(
      viewport,
      new window.PointerEvent("lostpointercapture", {
        bubbles: true,
        pointerId: 11,
        pointerType: "touch"
      })
    );
    fireEvent.pointerUp(viewport, { pointerId: 11, pointerType: "touch", clientX: 90, clientY: 70 });
    expect(commits).toHaveLength(1);
    expect(tile.style.transform).toBe("translate(20px, 20px)");
  });

  it("keeps autoHeight ResizeObserver measurements local during width resize, commits final height, and discards on cancel (ASTRA-4)", () => {
    const measured: Array<[string, number]> = [];
    const resizes: ItemResize[] = [];
    const observedOverlayHeights: number[] = [];

    const specs = new Map<string, ItemSpec<unknown>>([
      [
        "auto",
        {
          type: "auto",
          autoHeight: true,
          minHeight: 32,
          resize: { handles: ["e", "w"], axis: "x", min: { width: 80 } },
          render: ({ item }) => <div>{String(item.data)}</div>
        }
      ]
    ]);

    const baseItem: StageItem = { id: "a1", type: "auto", x: 100, y: 100, width: 120, height: 60, data: "Wrap text" };
    const port: StagePort = {
      items: [baseItem],
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: ["a1"],
      tool: "select",
      editable: true,
      labels: LABELS,
      onSelectionChange: vi.fn(),
      onMeasure: (id, h) => measured.push([id, h]),
      onCommitResize: (r) => {
        resizes.push(r);
        return "applied";
      }
    };

    const { container } = render(
      <CanvasStage
        port={port}
        specs={specs}
        overlay={({ absoluteRects }) => {
          const r = absoluteRects.get("a1");
          if (r) {
            observedOverlayHeights.push(r.height);
          }
          return null;
        }}
      />
    );
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport);
    const tile = container.querySelector<HTMLElement>('[data-stage-item-id="a1"]')!;
    const eHandle = tile.querySelector<HTMLElement>('[data-stage-resize-handle="e"]')!;
    const observer = MockResizeObserver.instances.find((inst) => inst.observed.has(tile))!;

    // Start horizontal resize: widen 120 -> 210, DOM reflows height 60 -> 36 mid-preview.
    fireEvent.pointerDown(eHandle, { pointerId: 1, button: 0, buttons: 1, clientX: 220, clientY: 130 });
    fireEvent.pointerMove(viewport, { pointerId: 1, buttons: 1, clientX: 310, clientY: 130 });
    Object.defineProperty(tile, "offsetHeight", { configurable: true, value: 36 });
    act(() => {
      observer.trigger(tile);
    });

    // Mid-preview: onMeasure MUST NOT flush into host store; preview overlay sees local height 36.
    expect(measured).toEqual([]);
    expect(observedOverlayHeights.at(-1)).toBe(36);

    // Commit on pointerUp: base preserves pre-gesture (w:120, h:60), commit carries final (w:210, h:36).
    fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 310, clientY: 130 });
    expect(measured).toEqual([]);
    expect(resizes).toHaveLength(1);
    expect(resizes[0]).toMatchObject({
      base: baseItem,
      x: 100,
      y: 100,
      width: 210,
      height: 36,
      source: "pointer"
    });

    // Cancel path: Escape discards provisional measurement without calling onMeasure or onCommitResize.
    fireEvent.pointerDown(eHandle, { pointerId: 2, button: 0, buttons: 1, clientX: 220, clientY: 130 });
    fireEvent.pointerMove(viewport, { pointerId: 2, buttons: 1, clientX: 310, clientY: 130 });
    Object.defineProperty(tile, "offsetHeight", { configurable: true, value: 28 });
    act(() => {
      observer.trigger(tile);
    });
    fireEvent.keyDown(viewport, { key: "Escape" });
    expect(measured).toEqual([]);
    expect(resizes).toHaveLength(1);
    expect(observedOverlayHeights.at(-1)).toBe(60);
  });

  it("invalidates settling drag before reading resize baseItem from host items (ASTRA-8)", async () => {
    const resizes: ItemResize[] = [];
    let resolveMove!: (value: CommitResult) => void;
    const item: StageItem = { id: "n1", type: "note", x: 100, y: 100, width: 120, height: 80, data: { text: "Card" } };
    const port: StagePort = {
      items: [item],
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: ["n1"],
      tool: "select",
      editable: true,
      labels: LABELS,
      onSelectionChange: vi.fn(),
      onCommitMove: () =>
        new Promise<CommitResult>((resolve) => {
          resolveMove = resolve;
        }),
      onCommitResize: (r) => {
        resizes.push(r);
        return "applied";
      }
    };
    const { container } = render(<CanvasStage port={port} specs={makeCoreSpecs()} />);
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport);
    const tile = container.querySelector<HTMLElement>('[data-stage-item-id="n1"]')!;

    // Drag card by +60,+40 and release into async settling state (host has NOT updated item x/y).
    fireEvent.pointerDown(tile, { pointerId: 1, button: 0, buttons: 1, clientX: 120, clientY: 120 });
    fireEvent.pointerMove(viewport, { pointerId: 1, buttons: 1, clientX: 180, clientY: 160 });
    fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 180, clientY: 160 });
    expect(tile.style.transform).toBe("translate(160px, 140px)");

    // While move is still settling, start a resize on SE handle: must invalidate settling first
    // and capture host baseItem (x:100, y:100), NOT the rejected settling position (160, 140).
    const seHandle = tile.querySelector<HTMLElement>('[data-stage-resize-handle="se"]')!;
    fireEvent.pointerDown(seHandle, { pointerId: 2, button: 0, buttons: 1, clientX: 280, clientY: 220 });
    fireEvent.pointerMove(viewport, { pointerId: 2, buttons: 1, clientX: 300, clientY: 240 });
    fireEvent.pointerUp(viewport, { pointerId: 2, clientX: 300, clientY: 240 });

    await act(async () => {
      resolveMove("rejected");
    });

    expect(resizes).toHaveLength(1);
    expect(resizes[0].base.x).toBe(100);
    expect(resizes[0].base.y).toBe(100);
    expect(resizes[0].x).toBe(100);
    expect(resizes[0].y).toBe(100);
    expect(resizes[0].width).toBe(140);
    expect(resizes[0].height).toBe(100);
  });

  it("recovers lost mouse-up (buttons === 0) in readonly-pan without panning on hover or emitting tap (ASTRA-10)", () => {
    const intents: PointerIntent[] = [];
    const cameraChanges: Camera[] = [];
    const port: StagePort = {
      items: [{ id: "n1", type: "note", x: 40, y: 40, width: 120, height: 80, data: { text: "Read only" } }],
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: [],
      tool: "select",
      editable: false,
      labels: LABELS,
      onSelectionChange: vi.fn(),
      onCameraChange: (cam) => cameraChanges.push(cam),
      onPointerIntent: (intent) => intents.push(intent)
    };
    const { container } = render(<CanvasStage port={port} specs={makeCoreSpecs()} />);
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport);
    const tile = container.querySelector<HTMLElement>('[data-stage-item-id="n1"]')!;

    fireEvent.pointerDown(tile, { pointerId: 1, pointerType: "mouse", button: 0, buttons: 1, clientX: 60, clientY: 60 });
    // Mouse button released outside viewport -> returns with buttons === 0.
    fireEvent.pointerMove(viewport, { pointerId: 1, pointerType: "mouse", buttons: 0, clientX: 160, clientY: 140 });
    fireEvent.pointerUp(viewport, { pointerId: 1, pointerType: "mouse", buttons: 0, clientX: 160, clientY: 140 });

    expect(cameraChanges).toEqual([]);
    expect(intents.filter((i) => i.kind === "tap")).toEqual([]);
  });

  it("ignores portaled pointermove, pointerup, pointercancel, and lostpointercapture outside viewport (ASTRA-11)", () => {
    const intents: PointerIntent[] = [];
    const moves: MoveCommit[] = [];
    const portalHost = document.createElement("div");
    document.body.appendChild(portalHost);
    try {
      const specs = new Map<string, ItemSpec<unknown>>([
        [
          "card",
          {
            type: "card",
            render: () => (
              <div>
                <span>Card</span>
                {createPortal(
                  <button data-testid="portal-action" type="button">
                    Portal action
                  </button>,
                  portalHost
                )}
              </div>
            )
          }
        ]
      ]);
      const port: StagePort = {
        items: [{ id: "c1", type: "card", x: 20, y: 20, width: 120, height: 80, data: {} }],
        camera: { x: 0, y: 0, zoom: 1 },
        selectedIds: ["c1"],
        tool: "select",
        editable: true,
        labels: LABELS,
        onSelectionChange: vi.fn(),
        onPointerIntent: (i) => intents.push(i),
        onCommitMove: (m) => {
          moves.push(m);
          return "applied";
        }
      };

      const { container, getByTestId } = render(<CanvasStage port={port} specs={specs} />);
      const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
      mockViewportRect(viewport);
      const tile = container.querySelector<HTMLElement>('[data-stage-item-id="c1"]')!;
      const portalBtn = getByTestId("portal-action");

      // Pointer down on card, then portaled move & pointerup must NOT drag or emit a card click intent.
      fireEvent.pointerDown(tile, { pointerId: 1, button: 0, buttons: 1, clientX: 40, clientY: 40 });
      fireEvent.pointerMove(portalBtn, { pointerId: 1, buttons: 1, clientX: 120, clientY: 120 });
      fireEvent.pointerUp(portalBtn, { pointerId: 1, clientX: 120, clientY: 120 });
      expect(intents.filter((i) => i.kind === "click")).toEqual([]);
      expect(moves).toEqual([]);

      // Portaled pointercancel and lostpointercapture must NOT cancel an active captured drag.
      fireEvent.pointerDown(tile, { pointerId: 2, button: 0, buttons: 1, clientX: 40, clientY: 40 });
      fireEvent.pointerMove(viewport, { pointerId: 2, buttons: 1, clientX: 90, clientY: 70 });
      fireEvent.pointerCancel(portalBtn, { pointerId: 2 });
      fireEvent(
        portalBtn,
        new window.PointerEvent("lostpointercapture", { bubbles: true, pointerId: 2 })
      );
      fireEvent.pointerUp(viewport, { pointerId: 2, clientX: 90, clientY: 70 });
      expect(moves).toHaveLength(1);
    } finally {
      portalHost.remove();
    }
  });

  it("restores pre-marquee selection when marquee is cancelled by Escape, pointercancel, or 2nd finger (ASTRA-12)", () => {
    function MarqueeHarness() {
      const [selectedIds, setSelectedIds] = useState<string[]>(["a"]);
      const port: StagePort = {
        items: [
          { id: "a", type: "note", x: 10, y: 10, width: 60, height: 40, data: { text: "A" } },
          { id: "b", type: "note", x: 200, y: 200, width: 60, height: 40, data: { text: "B" } }
        ],
        camera: { x: 0, y: 0, zoom: 1 },
        selectedIds,
        tool: "select",
        editable: true,
        labels: LABELS,
        onSelectionChange: setSelectedIds
      };
      return (
        <div>
          <span data-testid="sel">{selectedIds.join(",")}</span>
          <CanvasStage port={port} specs={makeCoreSpecs()} interaction={{ emptyDrag: "marquee" }} />
        </div>
      );
    }

    const { container, getByTestId } = render(<MarqueeHarness />);
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport);

    // 1. Non-Shift marquee over B cancelled via Escape restores ["a"].
    fireEvent.pointerDown(viewport, { pointerId: 1, button: 0, buttons: 1, clientX: 180, clientY: 180 });
    fireEvent.pointerMove(viewport, { pointerId: 1, buttons: 1, clientX: 280, clientY: 260 });
    expect(getByTestId("sel").textContent).toBe("b");
    fireEvent.keyDown(viewport, { key: "Escape" });
    expect(getByTestId("sel").textContent).toBe("a");

    // 2. Shift-additive marquee over B cancelled via pointercancel restores ["a"].
    fireEvent.pointerDown(viewport, { pointerId: 2, button: 0, buttons: 1, shiftKey: true, clientX: 180, clientY: 180 });
    fireEvent.pointerMove(viewport, { pointerId: 2, buttons: 1, shiftKey: true, clientX: 280, clientY: 260 });
    expect(getByTestId("sel").textContent).toBe("a,b");
    fireEvent.pointerCancel(viewport, { pointerId: 2 });
    expect(getByTestId("sel").textContent).toBe("a");

    // 3. Marquee cancelled via 2nd finger restores ["a"].
    fireEvent.pointerDown(viewport, { pointerId: 3, button: 0, buttons: 1, clientX: 180, clientY: 180 });
    fireEvent.pointerMove(viewport, { pointerId: 3, buttons: 1, clientX: 280, clientY: 260 });
    expect(getByTestId("sel").textContent).toBe("b");
    fireEvent.pointerDown(viewport, { pointerId: 4, button: 0, buttons: 1, clientX: 300, clientY: 300 });
    expect(getByTestId("sel").textContent).toBe("a");
    fireEvent.pointerUp(viewport, { pointerId: 4, clientX: 300, clientY: 300 });
    fireEvent.pointerUp(viewport, { pointerId: 3, clientX: 280, clientY: 260 });
  });

  it("excludes locked contained items from frame drag and rejects moves exceeding maxCommitItems (ASTRA-14, ASTRA-18)", () => {
    const commits: MoveCommit[] = [];
    const errors: unknown[] = [];
    const dragUpdates: DragUpdate[] = [];
    const items: StageItem[] = [
      { id: "frame", type: "frame", x: 0, y: 0, width: 300, height: 220, z: 0, data: { title: "F" } },
      { id: "u1", type: "note", x: 20, y: 20, width: 80, height: 50, z: 1, data: { text: "Unlocked 1" } },
      { id: "u2", type: "note", x: 120, y: 20, width: 80, height: 50, z: 1, data: { text: "Unlocked 2" } },
      { id: "locked", type: "note", x: 20, y: 100, width: 80, height: 50, z: 1, locked: true, data: { text: "Locked" } }
    ];

    const basePort: StagePort = {
      items,
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: ["frame"],
      tool: "select",
      editable: true,
      labels: LABELS,
      onSelectionChange: vi.fn(),
      onDragUpdate: (u) => dragUpdates.push(u),
      onCommitMove: (c) => {
        commits.push(c);
        return "applied";
      },
      onCommitError: (err) => errors.push(err)
    };

    const { container, rerender } = render(<CanvasStage port={basePort} specs={makeCoreSpecs()} />);
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport);
    const frameTile = container.querySelector<HTMLElement>('[data-stage-item-id="frame"]')!;
    const lockedTile = container.querySelector<HTMLElement>('[data-stage-item-id="locked"]')!;

    // Drag frame: locked card stays put in preview and commit.
    fireEvent.pointerDown(frameTile, { pointerId: 1, button: 0, buttons: 1, clientX: 5, clientY: 5 });
    fireEvent.pointerMove(viewport, { pointerId: 1, buttons: 1, clientX: 35, clientY: 25 });
    expect(lockedTile.style.transform).toBe("translate(20px, 100px)");
    fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 35, clientY: 25 });
    expect(commits).toHaveLength(1);
    expect(commits[0].moves.map((m) => m.base.id).sort()).toEqual(["frame", "u1", "u2"]);

    // With maxCommitItems: 2, dragging frame (3 moving items: frame + u1 + u2) rejects the whole gesture.
    rerender(
      <CanvasStage
        port={{ ...basePort, limits: { maxCommitItems: 2 } }}
        specs={makeCoreSpecs()}
      />
    );
    fireEvent.pointerDown(frameTile, { pointerId: 2, button: 0, buttons: 1, clientX: 5, clientY: 5 });
    fireEvent.pointerMove(viewport, { pointerId: 2, buttons: 1, clientX: 45, clientY: 35 });
    fireEvent.pointerUp(viewport, { pointerId: 2, clientX: 45, clientY: 35 });

    expect(commits).toHaveLength(1);
    expect(dragUpdates.at(-1)?.phase).toBe("cancel");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(StageLimitError);
    expect((errors[0] as StageLimitError).count).toBe(3);
    expect((errors[0] as StageLimitError).limit).toBe(2);
    expect(frameTile.style.transform).toBe("translate(0px, 0px)");
  });

  it("renders settling ink/arrow previews in board coordinates inside a camera-transformed group (ASTRA-21)", async () => {
    let resolveStroke!: (v: CommitResult) => void;
    const basePort: StagePort = {
      items: [],
      camera: { x: 10, y: 20, zoom: 2 },
      selectedIds: [],
      tool: "ink",
      editable: true,
      labels: LABELS,
      onSelectionChange: vi.fn(),
      onCommitStroke: () =>
        new Promise<CommitResult>((resolve) => {
          resolveStroke = resolve;
        })
    };
    const { container, rerender } = render(<CanvasStage port={basePort} specs={makeCoreSpecs()} />);
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport);

    // Client (50, 80) -> canvas ((50-10)/2, (80-20)/2) = (20, 30).
    fireEvent.pointerDown(viewport, { pointerId: 1, button: 0, buttons: 1, clientX: 50, clientY: 80 });
    fireEvent.pointerMove(viewport, { pointerId: 1, buttons: 1, clientX: 90, clientY: 120 });
    fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 90, clientY: 120 });

    const previewGroup = container.querySelector<SVGGElement>("svg.nt-stage-preview-svg > g")!;
    const previewPath = container.querySelector<SVGPathElement>("svg.nt-stage-preview-svg > g > path")!;
    expect(previewGroup.getAttribute("transform")).toBe("translate(10 20) scale(2)");
    expect(previewPath.getAttribute("d")).toBe("M 20 30 L 40 50 L 40 50");
    expect(previewPath.style.display).toBe("");

    // Pan and zoom camera while ink preview is still settling: group transform updates to move preview with board.
    rerender(
      <CanvasStage
        port={{ ...basePort, camera: { x: 150, y: -40, zoom: 3 } }}
        specs={makeCoreSpecs()}
      />
    );
    expect(previewGroup.getAttribute("transform")).toBe("translate(150 -40) scale(3)");
    expect(previewPath.getAttribute("d")).toBe("M 20 30 L 40 50 L 40 50");

    await act(async () => {
      resolveStroke("applied");
    });
    expect(previewPath.style.display).toBe("none");
  });

  it("cleans up settling preview even when onCommitError throws in sync or async paths (ASTRA-33)", async () => {
    const item: StageItem = { id: "n1", type: "note", x: 10, y: 10, width: 100, height: 60, data: { text: "Throw" } };
    const syncPort: StagePort = {
      items: [item],
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: ["n1"],
      tool: "select",
      editable: true,
      labels: LABELS,
      onSelectionChange: vi.fn(),
      onCommitMove: () => {
        throw new Error("sync commit failed");
      },
      onCommitError: () => {
        throw new Error("onCommitError blew up");
      }
    };

    const { container, rerender } = render(<CanvasStage port={syncPort} specs={makeCoreSpecs()} />);
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport);
    const tile = container.querySelector<HTMLElement>('[data-stage-item-id="n1"]')!;

    fireEvent.pointerDown(tile, { pointerId: 1, button: 0, buttons: 1, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(viewport, { pointerId: 1, buttons: 1, clientX: 70, clientY: 50 });
    expect(tile.style.transform).toBe("translate(60px, 40px)");

    // Sync commit error with throwing onCommitError must still clean up preview transform.
    const onWindowError = (e: ErrorEvent) => e.preventDefault();
    window.addEventListener("error", onWindowError);
    try {
      fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 70, clientY: 50 });
    } catch {
      // Expected propagation from throwing onCommitError.
    } finally {
      window.removeEventListener("error", onWindowError);
    }
    expect(tile.style.transform).toBe("translate(10px, 10px)");

    // Async rejection with throwing onCommitError must also clean up preview transform.
    let rejectMove!: (reason?: unknown) => void;
    rerender(
      <CanvasStage
        port={{
          ...syncPort,
          onCommitMove: () =>
            new Promise<CommitResult>((_resolve, reject) => {
              rejectMove = reject;
            })
        }}
        specs={makeCoreSpecs()}
      />
    );
    fireEvent.pointerDown(tile, { pointerId: 2, button: 0, buttons: 1, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(viewport, { pointerId: 2, buttons: 1, clientX: 80, clientY: 60 });
    fireEvent.pointerUp(viewport, { pointerId: 2, clientX: 80, clientY: 60 });
    expect(tile.style.transform).toBe("translate(70px, 50px)");

    const swallowedRejections: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      swallowedRejections.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      await act(async () => {
        rejectMove(new Error("async commit failed"));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
    expect(tile.style.transform).toBe("translate(10px, 10px)");
    expect(swallowedRejections).toHaveLength(1);
  });

  it("keeps autoHeight committed width matched to measured DOM height when pointerup coordinates differ from last pointermove (ASTRA-4)", () => {
    const resizes: ItemResize[] = [];
    const specs = new Map<string, ItemSpec<unknown>>([
      [
        "auto",
        {
          type: "auto",
          autoHeight: true,
          minHeight: 32,
          resize: { handles: ["e", "w"], axis: "x", min: { width: 80 } },
          render: ({ item }) => <div>{String(item.data)}</div>
        }
      ]
    ]);
    const baseItem: StageItem = { id: "a1", type: "auto", x: 100, y: 100, width: 120, height: 60, data: "Wrap text" };
    const port: StagePort = {
      items: [baseItem],
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: ["a1"],
      tool: "select",
      editable: true,
      labels: LABELS,
      onSelectionChange: vi.fn(),
      onCommitResize: (r) => {
        resizes.push(r);
        return "applied";
      }
    };

    const { container } = render(<CanvasStage port={port} specs={specs} />);
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport);
    const tile = container.querySelector<HTMLElement>('[data-stage-item-id="a1"]')!;
    const eHandle = tile.querySelector<HTMLElement>('[data-stage-resize-handle="e"]')!;
    const observer = MockResizeObserver.instances.find((inst) => inst.observed.has(tile))!;

    // Preview widens to 210px, DOM renders width=210px and reflows offsetHeight to 36px.
    fireEvent.pointerDown(eHandle, { pointerId: 1, button: 0, buttons: 1, clientX: 220, clientY: 130 });
    fireEvent.pointerMove(viewport, { pointerId: 1, buttons: 1, clientX: 310, clientY: 130 });
    expect(tile.style.width).toBe("210px");
    Object.defineProperty(tile, "offsetHeight", { configurable: true, value: 36 });
    act(() => {
      observer.trigger(tile);
    });

    // pointerUp arrives at clientX=280 (which would compute width=180, never rendered/measured in DOM).
    // Must commit the strictly matched preview width (210) with its measured height (36), NOT 180x36.
    fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 280, clientY: 130 });
    expect(resizes).toHaveLength(1);
    expect(resizes[0]).toMatchObject({
      base: baseItem,
      x: 100,
      y: 100,
      width: 210,
      height: 36,
      source: "pointer"
    });
  });

  it("restores pre-marquee selection even when marquee move and Escape/pointercancel are React-batched before host rerender (ASTRA-12)", () => {
    function BatchedMarqueeHarness() {
      const [selectedIds, setSelectedIds] = useState<string[]>(["a"]);
      const port: StagePort = {
        items: [
          { id: "a", type: "note", x: 10, y: 10, width: 60, height: 40, data: { text: "A" } },
          { id: "b", type: "note", x: 200, y: 200, width: 60, height: 40, data: { text: "B" } }
        ],
        camera: { x: 0, y: 0, zoom: 1 },
        selectedIds,
        tool: "select",
        editable: true,
        labels: LABELS,
        onSelectionChange: setSelectedIds
      };
      return (
        <div>
          <span data-testid="batched-sel">{selectedIds.join(",")}</span>
          <CanvasStage port={port} specs={makeCoreSpecs()} interaction={{ emptyDrag: "marquee" }} />
        </div>
      );
    }

    const { container, getByTestId } = render(<BatchedMarqueeHarness />);
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport);

    // 1. Batched move selecting "b" + Escape in one act() before host rerenders port.selectedIds.
    fireEvent.pointerDown(viewport, { pointerId: 1, button: 0, buttons: 1, clientX: 180, clientY: 180 });
    act(() => {
      viewport.dispatchEvent(
        new window.PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 1,
          buttons: 1,
          clientX: 280,
          clientY: 260
        })
      );
      viewport.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Escape" })
      );
    });
    expect(getByTestId("batched-sel").textContent).toBe("a");

    // 2. Batched move selecting "b" + pointercancel in one act().
    fireEvent.pointerDown(viewport, { pointerId: 2, button: 0, buttons: 1, clientX: 180, clientY: 180 });
    act(() => {
      viewport.dispatchEvent(
        new window.PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 2,
          buttons: 1,
          clientX: 280,
          clientY: 260
        })
      );
      viewport.dispatchEvent(
        new window.PointerEvent("pointercancel", { bubbles: true, pointerId: 2 })
      );
    });
    expect(getByTestId("batched-sel").textContent).toBe("a");
  });

  it("enforces limits.maxCommitItems: 0 across pointer resize, ink stroke, and arrow commits (ASTRA-18)", () => {
    const resizes: ItemResize[] = [];
    const strokes: unknown[] = [];
    const arrows: unknown[] = [];
    const errors: unknown[] = [];
    const item: StageItem = { id: "n1", type: "note", x: 20, y: 20, width: 120, height: 80, data: { text: "Note" } };

    const makePort = (tool: StagePort["tool"]): StagePort => ({
      items: [item],
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: ["n1"],
      tool,
      editable: true,
      limits: { maxCommitItems: 0 },
      labels: LABELS,
      onSelectionChange: vi.fn(),
      onCommitResize: (r) => {
        resizes.push(r);
        return "applied";
      },
      onCommitStroke: (s) => {
        strokes.push(s);
        return "applied";
      },
      onCommitArrow: (a) => {
        arrows.push(a);
        return "applied";
      },
      onCommitError: (err) => errors.push(err)
    });

    const { container, rerender } = render(<CanvasStage port={makePort("select")} specs={makeCoreSpecs()} />);
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport);

    // 1. Pointer resize rejected when maxCommitItems === 0.
    const tile = container.querySelector<HTMLElement>('[data-stage-item-id="n1"]')!;
    const seHandle = tile.querySelector<HTMLElement>('[data-stage-resize-handle="se"]')!;
    fireEvent.pointerDown(seHandle, { pointerId: 1, button: 0, buttons: 1, clientX: 140, clientY: 100 });
    fireEvent.pointerMove(viewport, { pointerId: 1, buttons: 1, clientX: 180, clientY: 120 });
    fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 180, clientY: 120 });
    expect(resizes).toHaveLength(0);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(StageLimitError);
    expect(tile.style.width).toBe("120px");

    // 2. Ink commit rejected when maxCommitItems === 0.
    rerender(<CanvasStage port={makePort("ink")} specs={makeCoreSpecs()} />);
    fireEvent.pointerDown(viewport, { pointerId: 2, button: 0, buttons: 1, clientX: 30, clientY: 30 });
    fireEvent.pointerMove(viewport, { pointerId: 2, buttons: 1, clientX: 90, clientY: 80 });
    fireEvent.pointerUp(viewport, { pointerId: 2, clientX: 90, clientY: 80 });
    expect(strokes).toHaveLength(0);
    expect(errors).toHaveLength(2);
    expect(errors[1]).toBeInstanceOf(StageLimitError);
    const previewPath = container.querySelector<SVGPathElement>("svg.nt-stage-preview-svg > g > path")!;
    expect(previewPath.style.display).toBe("none");

    // 3. Arrow commit rejected when maxCommitItems === 0.
    rerender(<CanvasStage port={makePort("arrow")} specs={makeCoreSpecs()} />);
    fireEvent.pointerDown(viewport, { pointerId: 3, button: 0, buttons: 1, clientX: 30, clientY: 30 });
    fireEvent.pointerMove(viewport, { pointerId: 3, buttons: 1, clientX: 120, clientY: 110 });
    fireEvent.pointerUp(viewport, { pointerId: 3, clientX: 120, clientY: 110 });
    expect(arrows).toHaveLength(0);
    expect(errors).toHaveLength(3);
    expect(errors[2]).toBeInstanceOf(StageLimitError);
    const previewLine = container.querySelector<SVGLineElement>("svg.nt-stage-preview-svg > g > line")!;
    expect(previewLine.style.display).toBe("none");
  });

  it("emits user start and debounced end when a clamped wheel event interrupts an active camera animation while staying idle no-op otherwise (ASTRA2-3)", () => {
    vi.useFakeTimers();
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;
    let fakeNow = 0;
    const origRaf = globalThis.requestAnimationFrame;
    const origCaf = globalThis.cancelAnimationFrame;
    const perfNowSpy = vi.spyOn(performance, "now").mockImplementation(() => fakeNow);
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafCallbacks.set(id, cb);
      return id;
    };
    globalThis.cancelAnimationFrame = (id: number) => {
      rafCallbacks.delete(id);
    };

    try {
      const stageRef = createRef<StageHandle>();
      const events: Array<{ camera: Camera; meta: CameraChangeMeta }> = [];
      const port: StagePort = {
        items: [],
        camera: { x: 0, y: 0, zoom: 4 },
        selectedIds: [],
        tool: "select",
        editable: true,
        limits: { maxZoom: 4 },
        labels: LABELS,
        onSelectionChange: vi.fn(),
        onCameraChange: (camera, meta) => events.push({ camera, meta })
      };

      const { container } = render(
        <CanvasStage ref={stageRef} port={port} specs={makeCoreSpecs()} />
      );
      const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
      mockViewportRect(viewport);

      // Idle at maxZoom=4: clamped Ctrl+wheel zoom-in is a no-op (zero events).
      fireEvent.wheel(viewport, { deltaY: -120, ctrlKey: true, clientX: 100, clientY: 100 });
      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(events).toEqual([]);

      // Start animated API camera move x: 0 -> 100 at maxZoom=4 and advance mid-flight.
      act(() => {
        stageRef.current?.setCamera({ x: 100, y: 0, zoom: 4 }, { duration: 200 });
      });
      fakeNow = 50;
      const firstCb = Array.from(rafCallbacks.values())[0];
      rafCallbacks.clear();
      act(() => {
        firstCb(fakeNow);
      });
      const midCamera = stageRef.current!.getCamera();
      expect(midCamera.x).toBeGreaterThan(0);
      expect(midCamera.x).toBeLessThan(100);
      expect(rafCallbacks.size).toBe(1);

      events.length = 0;
      // Clamped Ctrl+wheel zoom-in interrupts the animation, emits user/start, cancels RAF,
      // and emits debounced user/end with the interrupted camera.
      fireEvent.wheel(viewport, { deltaY: -120, ctrlKey: true, clientX: 100, clientY: 100 });
      expect(rafCallbacks.size).toBe(0);
      expect(events).toEqual([{ camera: midCamera, meta: { source: "user", phase: "start" } }]);

      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(events).toEqual([
        { camera: midCamera, meta: { source: "user", phase: "start" } },
        { camera: midCamera, meta: { source: "user", phase: "end" } }
      ]);
    } finally {
      perfNowSpy.mockRestore();
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
      vi.useRealTimers();
    }
  });

  it("preserves capture ownership across drag-to-pinch so genuine lostpointercapture terminates pinch cleanly (ASTRA2-4)", () => {
    const cameraEvents: Array<{ camera: Camera; meta: CameraChangeMeta }> = [];
    const items: StageItem[] = [
      { id: "n1", type: "note", x: 20, y: 20, width: 120, height: 80, data: { text: "Touch" } }
    ];
    const port: StagePort = {
      items,
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: ["n1"],
      tool: "select",
      editable: true,
      labels: LABELS,
      onSelectionChange: vi.fn(),
      onCameraChange: (camera, meta) => cameraEvents.push({ camera, meta })
    };
    const { container } = render(<CanvasStage port={port} specs={makeCoreSpecs()} />);
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport);
    const tile = container.querySelector<HTMLElement>('[data-stage-item-id="n1"]')!;

    // Touch A starts drag and crosses threshold -> viewport captures A.
    fireEvent.pointerDown(tile, { pointerId: 1, pointerType: "touch", button: 0, clientX: 40, clientY: 40 });
    fireEvent.pointerMove(viewport, { pointerId: 1, pointerType: "touch", clientX: 60, clientY: 40 });

    // Touch B lands -> cancels drag via abortActiveGesture(false) and enters pinch.
    fireEvent.pointerDown(viewport, { pointerId: 2, pointerType: "touch", button: 0, clientX: 140, clientY: 40 });
    expect(cameraEvents.at(-1)?.meta).toEqual({ source: "user", phase: "start" });

    // Genuine viewport lostpointercapture for Touch A must terminate pinch (emitting phase: "end").
    fireEvent(
      viewport,
      new window.PointerEvent("lostpointercapture", {
        bubbles: true,
        pointerId: 1,
        pointerType: "touch"
      })
    );
    expect(cameraEvents.at(-1)?.meta).toEqual({ source: "user", phase: "end" });
    const countAfterLoss = cameraEvents.length;

    // Moving Touch B alone must NOT continue pinch math against stale contact A.
    fireEvent.pointerMove(viewport, { pointerId: 2, pointerType: "touch", clientX: 260, clientY: 40 });
    expect(cameraEvents.length).toBe(countAfterLoss);
  });

  it("commits exact last-rendered autoHeight width/height pair when small (210->210.25 at zoom 4) or large (210->235) moves are batched before render (ASTRA-4)", () => {
    const resizes: ItemResize[] = [];
    const specs = new Map<string, ItemSpec<unknown>>([
      [
        "auto",
        {
          type: "auto",
          autoHeight: true,
          minHeight: 16,
          resize: { handles: ["e", "w"], axis: "x", min: { width: 80 } },
          render: ({ item }) => <div>{String(item.data)}</div>
        }
      ]
    ]);
    const baseItem: StageItem = { id: "a1", type: "auto", x: 100, y: 100, width: 120, height: 60, data: "Wrap text" };
    const port: StagePort = {
      items: [baseItem],
      camera: { x: 0, y: 0, zoom: 4 },
      selectedIds: ["a1"],
      tool: "select",
      editable: true,
      labels: LABELS,
      onSelectionChange: vi.fn(),
      onCommitResize: (r) => {
        resizes.push(r);
        return "applied";
      }
    };

    const { container } = render(<CanvasStage port={port} specs={specs} />);
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport, 1600, 1200);
    const tile = container.querySelector<HTMLElement>('[data-stage-item-id="a1"]')!;
    const eHandle = tile.querySelector<HTMLElement>('[data-stage-resize-handle="e"]')!;
    const observer = MockResizeObserver.instances.find((inst) => inst.observed.has(tile))!;

    // Dynamic height model: <= 120px -> 60, 210px -> 36, >= 210.25px -> 20.
    Object.defineProperty(tile, "offsetHeight", {
      configurable: true,
      get() {
        const w = Number.parseFloat(this.style.width);
        if (w >= 210.25) return 20;
        if (w >= 210) return 36;
        return 60;
      }
    });

    // 1. Small pending move at zoom 4: render width 210 (height 36), then batch move to 210.25 (+1px screen) + release at 180.
    // Right edge of base (x=100, w=120) is canvas 220 -> screen X=880 at zoom 4.
    // Width 210 => dx_canvas=90 => screen X=1240; width 210.25 => X=1241; width 180 => X=1120.
    fireEvent.pointerDown(eHandle, { pointerId: 1, button: 0, buttons: 1, clientX: 880, clientY: 520 });
    fireEvent.pointerMove(viewport, { pointerId: 1, buttons: 1, clientX: 1240, clientY: 520 });
    expect(tile.style.width).toBe("210px");
    act(() => {
      observer.trigger(tile);
    });

    act(() => {
      viewport.dispatchEvent(
        new window.PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 1,
          buttons: 1,
          clientX: 1241,
          clientY: 520
        })
      );
      viewport.dispatchEvent(
        new window.PointerEvent("pointerup", {
          bubbles: true,
          pointerId: 1,
          clientX: 1120,
          clientY: 520
        })
      );
    });

    expect(resizes).toHaveLength(1);
    expect(resizes[0]).toMatchObject({
      base: baseItem,
      x: 100,
      y: 100,
      width: 210,
      height: 36,
      source: "pointer"
    });

    // 2. Large pending move before render: render width 210 (height 36), then batch move to 235 (X=1340) + release.
    fireEvent.pointerDown(eHandle, { pointerId: 2, button: 0, buttons: 1, clientX: 880, clientY: 520 });
    fireEvent.pointerMove(viewport, { pointerId: 2, buttons: 1, clientX: 1240, clientY: 520 });
    expect(tile.style.width).toBe("210px");
    act(() => {
      observer.trigger(tile);
    });

    act(() => {
      viewport.dispatchEvent(
        new window.PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 2,
          buttons: 1,
          clientX: 1340,
          clientY: 520
        })
      );
      viewport.dispatchEvent(
        new window.PointerEvent("pointerup", {
          bubbles: true,
          pointerId: 2,
          clientX: 1340,
          clientY: 520
        })
      );
    });

    expect(resizes).toHaveLength(2);
    expect(resizes[1]).toMatchObject({
      base: baseItem,
      x: 100,
      y: 100,
      width: 210,
      height: 36,
      source: "pointer"
    });
  });

  it("unifies API camera animation interruption for selection clicks and pans without dangling or duplicate user/start (F1)", () => {
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;
    let fakeNow = 0;
    const origRaf = globalThis.requestAnimationFrame;
    const origCaf = globalThis.cancelAnimationFrame;
    const perfNowSpy = vi.spyOn(performance, "now").mockImplementation(() => fakeNow);
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafCallbacks.set(id, cb);
      return id;
    };
    globalThis.cancelAnimationFrame = (id: number) => {
      rafCallbacks.delete(id);
    };

    try {
      const stageRef = createRef<StageHandle>();
      const events: Array<{ camera: Camera; meta: CameraChangeMeta }> = [];
      const onSelectionChange = vi.fn();
      const items: StageItem[] = [
        { id: "n1", type: "note", x: 10, y: 10, width: 100, height: 60, data: { text: "Note" } }
      ];
      const makePort = (tool: StagePort["tool"], editable = true): StagePort => ({
        items,
        camera: { x: 0, y: 0, zoom: 1 },
        selectedIds: [],
        tool,
        editable,
        labels: LABELS,
        onSelectionChange,
        onCameraChange: (camera, meta) => events.push({ camera, meta })
      });

      const { container, rerender } = render(
        <CanvasStage ref={stageRef} port={makePort("select")} specs={makeCoreSpecs()} />
      );
      const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
      mockViewportRect(viewport);

      const startAndAdvanceAnimation = () => {
        events.length = 0;
        fakeNow = 0;
        const start = stageRef.current!.getCamera();
        const targetX = start.x + 100;
        act(() => {
          stageRef.current?.setCamera({ x: targetX, y: start.y, zoom: start.zoom }, { duration: 200 });
        });
        fakeNow = 50;
        const cb = Array.from(rafCallbacks.values())[0];
        rafCallbacks.clear();
        act(() => {
          cb(fakeNow);
        });
        const mid = stageRef.current!.getCamera();
        expect(mid.x).toBeGreaterThan(start.x);
        expect(mid.x).toBeLessThan(targetX);
        expect(rafCallbacks.size).toBe(1);
        events.length = 0;
        return mid;
      };

      // 1. Selection click interrupts animation -> immediately settles with user/start -> user/end.
      const midClick = startAndAdvanceAnimation();
      const tile = container.querySelector<HTMLElement>('[data-stage-item-id="n1"]')!;
      fireEvent.pointerDown(tile, { pointerId: 1, button: 0, buttons: 1, clientX: 60, clientY: 40 });
      fireEvent.pointerUp(tile, { pointerId: 1, clientX: 60, clientY: 40 });
      expect(rafCallbacks.size).toBe(0);
      expect(onSelectionChange).toHaveBeenCalledWith(["n1"]);
      expect(events).toEqual([
        { camera: midClick, meta: { source: "user", phase: "start" } },
        { camera: midClick, meta: { source: "user", phase: "end" } }
      ]);

      // 2. Explicit pan interrupts animation -> single user/start -> user/move -> user/end (no duplicate start).
      rerender(<CanvasStage ref={stageRef} port={makePort("pan")} specs={makeCoreSpecs()} />);
      const midPan = startAndAdvanceAnimation();
      fireEvent.pointerDown(viewport, { pointerId: 2, button: 0, buttons: 1, clientX: 100, clientY: 100 });
      fireEvent.pointerMove(viewport, { pointerId: 2, buttons: 1, clientX: 140, clientY: 120 });
      fireEvent.pointerUp(viewport, { pointerId: 2, clientX: 140, clientY: 120 });
      expect(rafCallbacks.size).toBe(0);
      expect(events.map((e) => `${e.meta.source}/${e.meta.phase}`)).toEqual([
        "user/start",
        "user/move",
        "user/end"
      ]);
      expect(events[0].camera).toEqual(midPan);
      expect(events[2].camera).toEqual({ x: midPan.x + 40, y: midPan.y + 20, zoom: 1 });

      // 3. Read-only drag pan interrupts animation -> single user/start -> user/move -> user/end; read-only tap settles user/start -> user/end.
      rerender(<CanvasStage ref={stageRef} port={makePort("select", false)} specs={makeCoreSpecs()} />);
      const midRoPan = startAndAdvanceAnimation();
      fireEvent.pointerDown(viewport, { pointerId: 3, button: 0, buttons: 1, clientX: 200, clientY: 200 });
      fireEvent.pointerMove(viewport, { pointerId: 3, buttons: 1, clientX: 230, clientY: 210 });
      fireEvent.pointerUp(viewport, { pointerId: 3, clientX: 230, clientY: 210 });
      expect(events.map((e) => `${e.meta.source}/${e.meta.phase}`)).toEqual([
        "user/start",
        "user/move",
        "user/end"
      ]);
      expect(events[0].camera).toEqual(midRoPan);

      const midRoTap = startAndAdvanceAnimation();
      fireEvent.pointerDown(viewport, { pointerId: 4, button: 0, buttons: 1, clientX: 200, clientY: 200 });
      fireEvent.pointerUp(viewport, { pointerId: 4, clientX: 200, clientY: 200 });
      expect(events).toEqual([
        { camera: midRoTap, meta: { source: "user", phase: "start" } },
        { camera: midRoTap, meta: { source: "user", phase: "end" } }
      ]);
    } finally {
      perfNowSpy.mockRestore();
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
    }
  });

  it("terminates and rebases pinch cleanly when an uncaptured mouse contact is released outside the viewport (F2)", () => {
    const stageRef = createRef<StageHandle>();
    const cameraEvents: Array<{ camera: Camera; meta: CameraChangeMeta }> = [];
    const intents: PointerIntent[] = [];
    const items: StageItem[] = [
      { id: "n1", type: "note", x: 20, y: 20, width: 120, height: 80, data: { text: "Note" } }
    ];
    const port: StagePort = {
      items,
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: ["n1"],
      tool: "select",
      editable: true,
      labels: LABELS,
      onSelectionChange: vi.fn(),
      onCameraChange: (camera, meta) => cameraEvents.push({ camera, meta }),
      onPointerIntent: (intent) => intents.push(intent)
    };

    const { container, getByTestId } = render(
      <div>
        <button data-testid="outside-chrome" type="button">
          Outside
        </button>
        <CanvasStage ref={stageRef} port={port} specs={makeCoreSpecs()} />
      </div>
    );
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport);
    const tile = container.querySelector<HTMLElement>('[data-stage-item-id="n1"]')!;
    const outsideBtn = getByTestId("outside-chrome");

    // 1. 2-contact mouse (uncaptured) + touch (captured) pinch; mouse released outside viewport.
    fireEvent.pointerDown(tile, { pointerId: 1, pointerType: "mouse", button: 0, buttons: 1, clientX: 50, clientY: 50 });
    fireEvent.pointerDown(viewport, { pointerId: 2, pointerType: "touch", button: 0, buttons: 1, clientX: 150, clientY: 50 });
    expect(stageRef.current?.isGestureActive()).toBe(true);
    expect(cameraEvents.at(-1)?.meta).toEqual({ source: "user", phase: "start" });

    // Release uncaptured mouse outside viewport -> terminates pinch, emits user/end, resets isGestureActive, suppresses click intent.
    fireEvent.pointerUp(outsideBtn, { pointerId: 1, pointerType: "mouse" });
    expect(stageRef.current?.isGestureActive()).toBe(false);
    expect(cameraEvents.at(-1)?.meta).toEqual({ source: "user", phase: "end" });
    expect(intents.filter((i) => i.kind === "click")).toHaveLength(0);

    const countAfterOutsideRelease = cameraEvents.length;
    // Touch 2 moving and lifting alone must not continue pinch or emit duplicate end.
    fireEvent.pointerMove(viewport, { pointerId: 2, pointerType: "touch", clientX: 250, clientY: 50 });
    fireEvent.pointerUp(viewport, { pointerId: 2, pointerType: "touch", clientX: 250, clientY: 50 });
    expect(cameraEvents.length).toBe(countAfterOutsideRelease);
    expect(stageRef.current?.isGestureActive()).toBe(false);

    // 2. 3-contact mouse (uncaptured) + 2 touches; releasing mouse outside rebases pinch onto the 2 remaining touches.
    cameraEvents.length = 0;
    fireEvent.pointerDown(tile, { pointerId: 10, pointerType: "mouse", button: 0, buttons: 1, clientX: 50, clientY: 50 });
    fireEvent.pointerDown(viewport, { pointerId: 11, pointerType: "touch", button: 0, buttons: 1, clientX: 150, clientY: 50 });
    fireEvent.pointerDown(viewport, { pointerId: 12, pointerType: "touch", button: 0, buttons: 1, clientX: 250, clientY: 50 });
    expect(stageRef.current?.isGestureActive()).toBe(true);
    expect(cameraEvents.map((e) => e.meta.phase)).toEqual(["start"]);

    fireEvent.pointerUp(outsideBtn, { pointerId: 10, pointerType: "mouse" });
    expect(stageRef.current?.isGestureActive()).toBe(true);
    expect(cameraEvents.map((e) => e.meta.phase)).toEqual(["start"]);

    // Remaining two touches still pinch smoothly.
    fireEvent.pointerMove(viewport, { pointerId: 12, pointerType: "touch", clientX: 350, clientY: 50 });
    expect(cameraEvents.at(-1)?.meta).toEqual({ source: "user", phase: "move" });
    expect(cameraEvents.at(-1)!.camera.zoom).toBeGreaterThan(1);

    // Lifting one remaining touch ends the rebased pinch.
    fireEvent.pointerUp(viewport, { pointerId: 11, pointerType: "touch", clientX: 150, clientY: 50 });
    expect(stageRef.current?.isGestureActive()).toBe(false);
    expect(cameraEvents.at(-1)?.meta).toEqual({ source: "user", phase: "end" });
    fireEvent.pointerUp(viewport, { pointerId: 12, pointerType: "touch", clientX: 350, clientY: 50 });
  });
});
