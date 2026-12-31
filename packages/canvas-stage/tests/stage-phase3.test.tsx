// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createRef, useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installPointerEventPolyfill } from "./pointerPolyfill.js";
import {
  CanvasStage,
  createCoreItemSpecs,
  StageLimitError,
  useStageKeyboard,
  type ArrowCommit,
  type Camera,
  type CameraChangeMeta,
  type DragUpdate,
  type ItemResize,
  type ItemSpec,
  type MoveCommit,
  type PointerIntent,
  type StageHandle,
  type StageItem,
  type StageLabels,
  type StagePort,
  type StageToolHandler,
  type StrokeCommit
} from "../src/index.js";

const LABELS: StageLabels = {
  viewport: "Stage",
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

function mockViewportRect(viewport: HTMLElement, width = 800, height = 600, left = 100, top = 50) {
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

describe("CanvasStage Phase 3 capabilities & useStageKeyboard", () => {
  it("supports marquee selection on emptyDrag: 'marquee' and pan on touchEmptyDrag: 'pan'", () => {
    const selections: string[][] = [];
    const cameraChanges: Camera[] = [];
    const items: StageItem[] = [
      { id: "a", type: "note", x: 10, y: 10, width: 50, height: 50, data: { text: "A" } },
      { id: "b", type: "note", x: 120, y: 10, width: 50, height: 50, data: { text: "B" } },
      { id: "c", type: "note", x: 400, y: 400, width: 50, height: 50, data: { text: "C" } }
    ];
    const port: StagePort = {
      items,
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: [],
      tool: "select",
      editable: true,
      labels: LABELS,
      onSelectionChange: (ids) => selections.push(ids),
      onCameraChange: (cam) => cameraChanges.push(cam)
    };

    const { container } = render(
      <CanvasStage
        port={port}
        specs={makeCoreSpecs()}
        interaction={{ emptyDrag: "marquee", touchEmptyDrag: "pan" }}
      />
    );
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport, 800, 600, 0, 0);
    const marquee = container.querySelector<HTMLElement>("[data-stage-marquee]")!;

    // Mouse drag across a and b selects both and shows marquee box.
    fireEvent.pointerDown(viewport, {
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      buttons: 1,
      clientX: 0,
      clientY: 0
    });
    fireEvent.pointerMove(viewport, {
      pointerId: 1,
      pointerType: "mouse",
      buttons: 1,
      clientX: 150,
      clientY: 80
    });
    expect(marquee.style.display).not.toBe("none");
    expect(selections.at(-1)).toEqual(["a", "b"]);
    fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 150, clientY: 80 });
    expect(marquee.style.display).toBe("none");

    // Touch drag on empty space pans camera instead of marquee.
    fireEvent.pointerDown(viewport, {
      pointerId: 2,
      pointerType: "touch",
      button: 0,
      buttons: 1,
      clientX: 300,
      clientY: 300
    });
    fireEvent.pointerMove(viewport, {
      pointerId: 2,
      pointerType: "touch",
      buttons: 1,
      clientX: 340,
      clientY: 320
    });
    fireEvent.pointerUp(viewport, { pointerId: 2, pointerType: "touch", clientX: 340, clientY: 320 });
    expect(cameraChanges.some((c) => c.x === 40 && c.y === 20)).toBe(true);
  });

  it("updates 120Hz ink/arrow preview via DOM refs with zero mid-stroke React re-renders, respects maxStrokePoints and pickTarget", () => {
    let tileRenders = 0;
    const strokeCommits: StrokeCommit[] = [];
    const arrowCommits: ArrowCommit[] = [];
    const pickCalls: Array<{ tool: "ink" | "arrow"; hasBounds: boolean }> = [];

    const specs = new Map<string, ItemSpec<unknown>>([
      [
        "card",
        {
          type: "card",
          render: ({ item }) => {
            tileRenders += 1;
            return (
              <button type="button" data-testid="inner-card-btn">
                {String(item.data)}
              </button>
            );
          }
        }
      ]
    ]);

    const items: StageItem[] = [
      { id: "c1", type: "card", x: 0, y: 0, width: 200, height: 200, data: "Card 1" }
    ];

    const basePort: StagePort = {
      items,
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: [],
      tool: "ink",
      editable: true,
      limits: { maxStrokePoints: 3 },
      strokeStyle: { color: "var(--nt-canvas-accent)", colorToken: "red", width: 4 },
      labels: LABELS,
      onSelectionChange: vi.fn(),
      pickTarget: (target, tool, resolved) => {
        pickCalls.push({ tool, hasBounds: Boolean(target.bounds) });
        return resolved[0];
      },
      onCommitStroke: (s) => {
        strokeCommits.push(s);
        return "applied";
      },
      onCommitArrow: (a) => {
        arrowCommits.push(a);
        return "applied";
      }
    };

    const { container, getByTestId, rerender } = render(
      <CanvasStage
        port={basePort}
        specs={specs}
        screenOverlay={() => (
          <button type="button" data-testid="toolbar-btn" data-stage-interactive="select">
            Tool
          </button>
        )}
      />
    );
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport, 800, 600, 100, 50);

    // Drawing over a button inside a card MUST still draw (ignores item-level select/drag opt-out).
    const cardBtn = getByTestId("inner-card-btn");
    fireEvent.pointerDown(cardBtn, {
      pointerId: 1,
      pointerType: "pen",
      button: 0,
      buttons: 1,
      clientX: 110,
      clientY: 60
    });
    const rendersAfterDown = tileRenders;

    fireEvent.pointerMove(viewport, { pointerId: 1, pointerType: "pen", buttons: 1, clientX: 130, clientY: 80 });
    fireEvent.pointerMove(viewport, { pointerId: 1, pointerType: "pen", buttons: 1, clientX: 150, clientY: 90 });
    fireEvent.pointerMove(viewport, { pointerId: 1, pointerType: "pen", buttons: 1, clientX: 170, clientY: 100 });

    // Zero React re-renders of tiles during pointermove!
    expect(tileRenders).toBe(rendersAfterDown);
    const pathEl = container.querySelector<SVGPathElement>("svg.nt-stage-preview-svg > g > path")!;
    expect(pathEl.getAttribute("d")).toContain("M 10 10");

    fireEvent.pointerUp(viewport, { pointerId: 1, pointerType: "pen", clientX: 190, clientY: 110 });
    expect(strokeCommits).toHaveLength(1);
    expect(strokeCommits[0].points).toHaveLength(3); // Capped at maxStrokePoints = 3
    expect(strokeCommits[0].pointerType).toBe("pen");
    expect(strokeCommits[0].targetItem?.id).toBe("c1");
    expect(strokeCommits[0].canvasToScreen({ x: 10, y: 10 })).toEqual({ x: 110, y: 60 });
    expect(pickCalls[0]).toEqual({ tool: "ink", hasBounds: true });

    // Clicking screenOverlay control with data-stage-interactive="select" does NOT start drawing.
    const toolbarBtn = getByTestId("toolbar-btn");
    fireEvent.pointerDown(toolbarBtn, { pointerId: 2, button: 0, buttons: 1, clientX: 110, clientY: 60 });
    fireEvent.pointerMove(viewport, { pointerId: 2, buttons: 1, clientX: 160, clientY: 90 });
    fireEvent.pointerUp(viewport, { pointerId: 2, clientX: 160, clientY: 90 });
    expect(strokeCommits).toHaveLength(1);

    // Arrow tool calls pickTarget at start and end.
    rerender(<CanvasStage port={{ ...basePort, tool: "arrow" }} specs={specs} />);
    fireEvent.pointerDown(viewport, { pointerId: 3, pointerType: "mouse", button: 0, buttons: 1, clientX: 120, clientY: 70 });
    fireEvent.pointerMove(viewport, { pointerId: 3, buttons: 1, clientX: 220, clientY: 170 });
    const lineEl = container.querySelector<SVGLineElement>("svg.nt-stage-preview-svg line")!;
    expect(lineEl.getAttribute("x1")).toBe("20");
    expect(lineEl.getAttribute("x2")).toBe("120");
    fireEvent.pointerUp(viewport, { pointerId: 3, clientX: 220, clientY: 170 });
    expect(arrowCommits).toHaveLength(1);
    expect(arrowCommits[0].sourceItem?.id).toBe("c1");
    expect(arrowCommits[0].targetItem?.id).toBe("c1");
  });

  it("supports right-button pan over items, unconditional viewport contextmenu suppression, and preserves text input contextmenu", () => {
    const cameraChanges: Camera[] = [];
    const specs = new Map<string, ItemSpec<unknown>>([
      [
        "editor",
        {
          type: "editor",
          render: () => <textarea data-testid="note-input" defaultValue="hello" />
        }
      ]
    ]);
    const port: StagePort = {
      items: [{ id: "e1", type: "editor", x: 0, y: 0, width: 200, height: 100, data: {} }],
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: [],
      tool: "select",
      editable: true,
      labels: LABELS,
      onSelectionChange: vi.fn(),
      onCameraChange: (cam) => cameraChanges.push(cam)
    };

    const { container, getByTestId } = render(
      <CanvasStage port={port} specs={specs} interaction={{ panButtons: [1, 2] }} />
    );
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport, 800, 600, 0, 0);
    const tile = container.querySelector<HTMLElement>('[data-stage-item-id="e1"]')!;
    const textarea = getByTestId("note-input");

    // Right-button pan works over an item.
    fireEvent.pointerDown(tile, { pointerId: 1, button: 2, buttons: 2, clientX: 50, clientY: 50 });
    fireEvent.pointerMove(viewport, { pointerId: 1, buttons: 2, clientX: 90, clientY: 80 });
    fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 90, clientY: 80 });
    expect(cameraChanges.some((c) => c.x === 40 && c.y === 30)).toBe(true);

    // contextmenu suppressed over viewport AND over items.
    const cmViewport = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    viewport.dispatchEvent(cmViewport);
    expect(cmViewport.defaultPrevented).toBe(true);

    const cmTile = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    tile.dispatchEvent(cmTile);
    expect(cmTile.defaultPrevented).toBe(true);

    // Native contextmenu preserved inside textarea.
    const cmTextarea = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    textarea.dispatchEvent(cmTextarea);
    expect(cmTextarea.defaultPrevented).toBe(false);
  });

  it("cancels active drag on 2nd finger, transitions to pinch-zoom with 3+-contact rebase, and handles read-only tap", () => {
    const dragUpdates: DragUpdate[] = [];
    const onCommitMove = vi.fn(() => "applied" as const);
    const cameraChanges: Camera[] = [];
    const intents: PointerIntent[] = [];
    const items: StageItem[] = [
      { id: "n1", type: "note", x: 10, y: 10, width: 120, height: 80, data: { text: "Note" } }
    ];

    const port: StagePort = {
      items,
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: ["n1"],
      tool: "select",
      editable: true,
      labels: LABELS,
      onSelectionChange: vi.fn(),
      onDragUpdate: (u) => dragUpdates.push(u),
      onCommitMove,
      onCameraChange: (c) => cameraChanges.push(c),
      onPointerIntent: (i) => intents.push(i)
    };

    const { container, rerender } = render(<CanvasStage port={port} specs={makeCoreSpecs()} />);
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport, 800, 600, 0, 0);
    const tile = container.querySelector<HTMLElement>('[data-stage-item-id="n1"]')!;

    // Start dragging n1 with finger 1, then add finger 2 -> cancels drag without committing & starts pinch!
    fireEvent.pointerDown(tile, { pointerId: 1, pointerType: "touch", button: 0, clientX: 50, clientY: 50 });
    fireEvent.pointerMove(viewport, { pointerId: 1, pointerType: "touch", clientX: 80, clientY: 50 });
    expect(dragUpdates.some((u) => u.phase === "start")).toBe(true);

    fireEvent.pointerDown(viewport, { pointerId: 2, pointerType: "touch", button: 0, clientX: 180, clientY: 50 });
    expect(dragUpdates.at(-1)?.phase).toBe("cancel");
    expect(onCommitMove).not.toHaveBeenCalled();

    // Pinch spread doubles distance from 100 to 200 -> zoom doubles to 2.
    fireEvent.pointerMove(viewport, { pointerId: 2, pointerType: "touch", clientX: 280, clientY: 50 });
    expect(cameraChanges.at(-1)?.zoom).toBeCloseTo(2, 4);

    // 3rd contact rebases pinch cleanly; lifting 3rd contact rebases again without crashing.
    fireEvent.pointerDown(viewport, { pointerId: 3, pointerType: "touch", button: 0, clientX: 180, clientY: 150 });
    fireEvent.pointerUp(viewport, { pointerId: 3, pointerType: "touch", clientX: 180, clientY: 150 });
    fireEvent.pointerUp(viewport, { pointerId: 2, pointerType: "touch", clientX: 280, clientY: 50 });
    fireEvent.pointerUp(viewport, { pointerId: 1, pointerType: "touch", clientX: 80, clientY: 50 });
    expect(onCommitMove).not.toHaveBeenCalled();

    // Read-only tap vs pan.
    rerender(<CanvasStage port={{ ...port, editable: false }} specs={makeCoreSpecs()} />);
    // Move away >5px then return within 5px -> pan, NOT tap.
    fireEvent.pointerDown(tile, { pointerId: 10, pointerType: "touch", button: 0, clientX: 50, clientY: 50 });
    fireEvent.pointerMove(viewport, { pointerId: 10, pointerType: "touch", clientX: 90, clientY: 50 });
    fireEvent.pointerMove(viewport, { pointerId: 10, pointerType: "touch", clientX: 50, clientY: 50 });
    fireEvent.pointerUp(viewport, { pointerId: 10, pointerType: "touch", clientX: 50, clientY: 50 });
    expect(intents.filter((i) => i.kind === "tap")).toHaveLength(0);

    // Release within 5px -> emits tap intent.
    fireEvent.pointerDown(tile, { pointerId: 11, pointerType: "touch", button: 0, clientX: 50, clientY: 50 });
    fireEvent.pointerUp(viewport, { pointerId: 11, pointerType: "touch", clientX: 52, clientY: 51 });
    expect(intents.at(-1)).toMatchObject({ kind: "tap", itemId: "n1" });
  });

  it("animates setCamera/fitView, skips under prefers-reduced-motion, and cancels on user input", () => {
    const stageRef = createRef<StageHandle>();
    const events: Array<{ camera: Camera; meta: CameraChangeMeta }> = [];
    let rafId = 0;
    const rafQueue = new Map<number, FrameRequestCallback>();
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafId += 1;
      rafQueue.set(rafId, cb);
      return rafId;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      rafQueue.delete(id);
    });
    let reduced = false;
    vi.stubGlobal("matchMedia", () => ({ matches: reduced }));

    const port: StagePort = {
      items: [
        { id: "a", type: "note", x: 0, y: 0, width: 100, height: 100, data: { text: "A" } },
        { id: "b", type: "note", x: 200, y: 0, width: 100, height: 100, data: { text: "B" } }
      ],
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: [],
      tool: "select",
      editable: true,
      labels: LABELS,
      onSelectionChange: vi.fn(),
      onCameraChange: (camera, meta) => events.push({ camera, meta })
    };

    const { container, rerender } = render(<CanvasStage ref={stageRef} port={port} specs={makeCoreSpecs()} />);
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport, 800, 600, 20, 30);
    const vpObs = MockResizeObserver.instances.find((inst) => inst.observed.has(viewport))!;
    act(() => {
      vpObs.trigger(viewport);
    });

    // screenToCanvas / canvasToScreen round-trip with (20, 30) rect offset.
    expect(stageRef.current?.canvasToScreen({ x: 50, y: 60 })).toEqual({ x: 70, y: 90 });
    expect(stageRef.current?.screenToCanvas({ x: 70, y: 90 })).toEqual({ x: 50, y: 60 });

    // Start animated setCamera and interrupt with user wheel -> cancels rAF and emits user start.
    act(() => {
      stageRef.current?.setCamera({ x: 200, y: 100, zoom: 2 }, { duration: 300 });
    });
    expect(events.at(-1)?.meta).toEqual({ source: "api", phase: "start" });
    expect(rafQueue.size).toBe(1);

    const wheel = new WheelEvent("wheel", { deltaY: 10, bubbles: true, cancelable: true });
    act(() => {
      viewport.dispatchEvent(wheel);
    });
    expect(rafQueue.size).toBe(0);
    expect(events.some((e) => e.meta.source === "user" && e.meta.phase === "start")).toBe(true);

    // External port.camera change cancels any active camera animation so rAF cannot clobber it.
    act(() => {
      stageRef.current?.setCamera({ x: 400, y: 300, zoom: 3 }, { duration: 300 });
    });
    expect(rafQueue.size).toBe(1);
    rerender(
      <CanvasStage
        ref={stageRef}
        port={{ ...port, camera: { x: 55, y: 65, zoom: 1.5 } }}
        specs={makeCoreSpecs()}
      />
    );
    expect(rafQueue.size).toBe(0);
    expect(stageRef.current?.getCamera()).toEqual({ x: 55, y: 65, zoom: 1.5 });

    // Reduced motion skips animation immediately.
    reduced = true;
    events.length = 0;
    act(() => {
      stageRef.current?.fitView({ ids: ["a"], padding: 0.1, maxZoom: 2, duration: 400 });
    });
    expect(rafQueue.size).toBe(0);
    expect(events.at(-1)?.meta).toEqual({ source: "api", phase: "end" });
    expect(stageRef.current?.getCamera().zoom).toBe(2);
  });

  it("supports all 7 useStageKeyboard bindings, Space-pan vs focused card, Escape gesture cancel, and custom tools", () => {
    const historyCalls: string[] = [];
    const deleted: number[] = [];
    const activated: string[] = [];
    const escapedIdle: number[] = [];
    const moves: MoveCommit[] = [];
    const resizes: number[] = [];
    const customEvents: string[] = [];

    const customTool: StageToolHandler = {
      id: "stamp",
      cursor: "cell",
      onPointerDown: () => customEvents.push("down"),
      onPointerMove: () => customEvents.push("move"),
      onPointerUp: () => customEvents.push("up"),
      onCancel: () => customEvents.push("cancel")
    };
    const tools = new Map<string, StageToolHandler>([["stamp", customTool]]);

    function KeyboardHarness({
      fullBindings = true,
      tool = "select"
    }: {
      fullBindings?: boolean;
      tool?: string;
    }) {
      const stageRef = useRef<StageHandle>(null);
      const [selectedIds, setSelectedIds] = useState<string[]>([]);
      const items: StageItem[] = [
        { id: "n1", type: "note", x: 10, y: 10, width: 100, height: 80, data: { text: "First" } },
        { id: "n2", type: "note", x: 200, y: 10, width: 100, height: 80, data: { text: "Second" } }
      ];
      const port: StagePort = {
        items,
        camera: { x: 0, y: 0, zoom: 1 },
        selectedIds,
        tool,
        editable: true,
        labels: LABELS,
        onSelectionChange: setSelectedIds,
        onCommitMove: (c) => {
          moves.push(c);
          return "applied";
        },
        onCommitResize: () => {
          resizes.push(1);
          return "applied";
        }
      };

      const keyboard = useStageKeyboard({
        port,
        stage: stageRef,
        bindings: fullBindings
          ? {
              focusNavigation: true,
              toggleSelection: true,
              nudgeAndResize: true,
              activate: true,
              deleteSelection: true,
              history: true,
              escape: true
            }
          : {
              focusNavigation: true,
              toggleSelection: true,
              nudgeAndResize: true
            },
        onDeleteSelection: () => deleted.push(1),
        onHistory: (dir) => historyCalls.push(dir),
        onEscapeIdle: () => escapedIdle.push(1),
        onActivateItem: (id) => activated.push(id)
      });

      return (
        <CanvasStage
          ref={stageRef}
          port={port}
          specs={makeCoreSpecs()}
          tools={tools}
          tabStop={keyboard.tabStop}
          onKeyDown={keyboard.onKeyDown}
          onFocus={keyboard.onFocus}
        />
      );
    }

    const { container, rerender } = render(<KeyboardHarness />);
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport, 800, 600, 0, 0);
    const n1 = container.querySelector<HTMLElement>('[data-stage-item-id="n1"]')!;
    const n2 = container.querySelector<HTMLElement>('[data-stage-item-id="n2"]')!;

    // Space on viewport enters Space-pan (not toggleSelection).
    viewport.focus();
    fireEvent.keyDown(viewport, { key: " ", code: "Space" });
    expect(viewport.hasAttribute("data-space-pan")).toBe(true);
    fireEvent.keyUp(viewport, { key: " ", code: "Space" });
    expect(viewport.hasAttribute("data-space-pan")).toBe(false);

    // focusNavigation: End -> n2, Home -> n1, PageDown -> n2.
    fireEvent.keyDown(viewport, { key: "End" });
    expect(document.activeElement).toBe(n2);
    fireEvent.keyDown(n2, { key: "Home" });
    expect(document.activeElement).toBe(n1);

    // Space on focused item toggles selection instead of Space-pan.
    fireEvent.keyDown(n1, { key: " ", code: "Space" });
    expect(viewport.hasAttribute("data-space-pan")).toBe(false);
    expect(n1.hasAttribute("data-selected")).toBe(true);

    // Arrow nudge moves selected item; Alt+Arrow resizes.
    fireEvent.keyDown(n1, { key: "ArrowRight", shiftKey: true });
    expect(moves).toHaveLength(1);
    expect(moves[0].moves[0].x).toBe(20);
    expect(moves[0].source).toBe("keyboard");

    fireEvent.keyDown(n1, { key: "ArrowDown", altKey: true });
    expect(resizes).toHaveLength(1);

    // Enter activates focused item, Cmd+Z / Cmd+Shift+Z history, Delete removes, Escape when idle fires onEscapeIdle.
    fireEvent.keyDown(n1, { key: "Enter" });
    expect(activated).toEqual(["n1"]);

    fireEvent.keyDown(n1, { key: "z", metaKey: true });
    fireEvent.keyDown(n1, { key: "z", metaKey: true, shiftKey: true });
    expect(historyCalls).toEqual(["undo", "redo"]);

    fireEvent.keyDown(n1, { key: "Delete" });
    expect(deleted).toHaveLength(1);

    fireEvent.keyDown(n1, { key: "Escape" });
    expect(escapedIdle).toHaveLength(1);

    // Escape during an active drag cancels the drag and does NOT fire onEscapeIdle!
    fireEvent.pointerDown(n1, { pointerId: 1, button: 0, buttons: 1, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(viewport, { pointerId: 1, buttons: 1, clientX: 60, clientY: 20 });
    fireEvent.keyDown(viewport, { key: "Escape" });
    expect(escapedIdle).toHaveLength(1);

    // With web-style minimal bindings (activate/delete/history/escape disabled), none of those fire.
    rerender(<KeyboardHarness fullBindings={false} />);
    fireEvent.keyDown(n1, { key: "Enter" });
    fireEvent.keyDown(n1, { key: "Delete" });
    fireEvent.keyDown(n1, { key: "z", metaKey: true });
    fireEvent.keyDown(n1, { key: "Escape" });
    expect(activated).toEqual(["n1"]);
    expect(deleted).toHaveLength(1);
    expect(historyCalls).toEqual(["undo", "redo"]);
    expect(escapedIdle).toHaveLength(1);

    // Custom tool handler receives down/move/cancel/up.
    rerender(<KeyboardHarness tool="stamp" />);
    const stampViewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    expect(stampViewport.style.cursor).toBe("cell");
    fireEvent.pointerDown(stampViewport, { pointerId: 9, button: 0, buttons: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(stampViewport, { pointerId: 9, buttons: 1, clientX: 20, clientY: 20 });
    fireEvent.pointerUp(stampViewport, { pointerId: 9, clientX: 20, clientY: 20 });
    expect(customEvents).toEqual(["down", "move", "up"]);
  });

  it("routes keyboard resize, containment nudge, locked filter, maxCommitItems, and cancelGesture through the registry (ASTRA-5, ASTRA-9, ASTRA-14, ASTRA-15, ASTRA-18)", () => {
    const moves: MoveCommit[] = [];
    const resizes: ItemResize[] = [];
    const errors: unknown[] = [];
    const stageRef = createRef<StageHandle>();

    const specs = new Map<string, ItemSpec<unknown>>([
      [
        "aspect-img",
        {
          type: "aspect-img",
          resize: { handles: ["se", "nw", "e", "s"], keepAspect: true, min: { width: 40, height: 20 } },
          render: () => <div>Image</div>
        }
      ],
      [
        "shift-aspect-img",
        {
          type: "shift-aspect-img",
          resize: { handles: ["se"], keepAspect: "shift", min: { width: 40, height: 20 } },
          render: () => <div>Shift Aspect Image</div>
        }
      ],
      [
        "x-note",
        {
          type: "x-note",
          autoHeight: true,
          resize: { handles: ["e", "w"], axis: "x", min: { width: 80 } },
          render: () => <div>Note</div>
        }
      ],
      [
        "static-slot",
        {
          type: "static-slot",
          render: () => <div>Slot</div>
        }
      ],
      [
        "group",
        {
          type: "group",
          carriesContained: true,
          render: () => <div>Group</div>
        }
      ],
      [
        "frame",
        {
          type: "frame",
          carriesContained: false,
          render: () => <div>Non-carrier Frame</div>
        }
      ]
    ]);

    const items: StageItem[] = [
      { id: "img", type: "aspect-img", x: 10, y: 10, width: 100, height: 50, data: {} },
      { id: "shift-img", type: "shift-aspect-img", x: 500, y: 10, width: 120, height: 60, data: {} },
      { id: "note", type: "x-note", x: 150, y: 10, width: 100, height: 60, data: {} },
      { id: "slot", type: "static-slot", x: 300, y: 10, width: 100, height: 60, data: {} },
      { id: "grp", type: "group", x: 0, y: 100, width: 300, height: 200, z: 0, data: {} },
      { id: "inside-unlocked", type: "static-slot", x: 20, y: 120, width: 60, height: 40, z: 1, data: {} },
      { id: "inside-locked", type: "static-slot", x: 100, y: 120, width: 60, height: 40, z: 1, locked: true, data: {} },
      { id: "frm", type: "frame", x: 400, y: 100, width: 200, height: 200, z: 0, data: {} },
      { id: "frm-child", type: "static-slot", x: 420, y: 120, width: 60, height: 40, z: 1, data: {} }
    ];

    function RegistryKeyboardHarness({
      selectedIds,
      maxCommitItems
    }: {
      selectedIds: string[];
      maxCommitItems?: number;
    }) {
      const port: StagePort = {
        items,
        camera: { x: 0, y: 0, zoom: 1 },
        selectedIds,
        tool: "select",
        editable: true,
        limits: maxCommitItems !== undefined ? { maxCommitItems } : undefined,
        labels: LABELS,
        onSelectionChange: vi.fn(),
        onCommitMove: (c) => {
          moves.push(c);
          return "applied";
        },
        onCommitResize: (r) => {
          resizes.push(r);
          return "applied";
        },
        onCommitError: (err) => errors.push(err)
      };
      const keyboard = useStageKeyboard({
        port,
        stage: stageRef,
        bindings: { nudgeAndResize: true }
      });
      return (
        <CanvasStage
          ref={stageRef}
          port={port}
          specs={specs}
          tabStop={keyboard.tabStop}
          onKeyDown={keyboard.onKeyDown}
          onFocus={keyboard.onFocus}
        />
      );
    }

    const { container, rerender } = render(<RegistryKeyboardHarness selectedIds={["slot"]} />);
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport);

    // 1. Non-resizable item rejects Alt+Arrow.
    fireEvent.keyDown(viewport, { key: "ArrowRight", altKey: true, shiftKey: true });
    expect(resizes).toHaveLength(0);

    // 2. Width-only item ignores Alt+ArrowDown and respects Alt+ArrowRight + min width.
    rerender(<RegistryKeyboardHarness selectedIds={["note"]} />);
    fireEvent.keyDown(viewport, { key: "ArrowDown", altKey: true, shiftKey: true });
    expect(resizes).toHaveLength(0);
    fireEvent.keyDown(viewport, { key: "ArrowRight", altKey: true, shiftKey: true });
    expect(resizes).toHaveLength(1);
    expect(resizes[0]).toMatchObject({ width: 110, height: 60 });

    // 3. Aspect-locked item scales both width and height proportionally on Alt+ArrowRight.
    rerender(<RegistryKeyboardHarness selectedIds={["img"]} />);
    fireEvent.keyDown(viewport, { key: "ArrowRight", altKey: true, shiftKey: true });
    expect(resizes).toHaveLength(2);
    expect(resizes[1].width).toBeCloseTo(110, 6);
    expect(resizes[1].height).toBeCloseTo(55, 6);

    // 4. Keyboard nudge uses registry carriesContained (group carries unlocked, skips locked; frame does not carry).
    rerender(<RegistryKeyboardHarness selectedIds={["grp"]} />);
    fireEvent.keyDown(viewport, { key: "ArrowRight", shiftKey: true });
    expect(moves).toHaveLength(1);
    expect(moves[0].moves.map((m) => m.base.id).sort()).toEqual(["grp", "inside-unlocked"]);

    rerender(<RegistryKeyboardHarness selectedIds={["frm"]} />);
    fireEvent.keyDown(viewport, { key: "ArrowRight", shiftKey: true });
    expect(moves).toHaveLength(2);
    expect(moves[1].moves.map((m) => m.base.id)).toEqual(["frm"]);

    // 5. Keyboard nudge exceeding maxCommitItems rejects whole move via onCommitError.
    rerender(<RegistryKeyboardHarness selectedIds={["grp"]} maxCommitItems={1} />);
    fireEvent.keyDown(viewport, { key: "ArrowRight", shiftKey: true });
    expect(moves).toHaveLength(2);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(StageLimitError);

    // 6. StageHandle.cancelGesture returns false when idle and true when cancelling an active drag.
    expect(stageRef.current?.cancelGesture()).toBe(false);
    const imgTile = container.querySelector<HTMLElement>('[data-stage-item-id="img"]')!;
    rerender(<RegistryKeyboardHarness selectedIds={["img"]} />);
    fireEvent.pointerDown(imgTile, { pointerId: 1, button: 0, buttons: 1, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(viewport, { pointerId: 1, buttons: 1, clientX: 60, clientY: 20 });
    expect(imgTile.style.transform).toBe("translate(50px, 10px)");
    let didCancel = false;
    act(() => {
      didCancel = stageRef.current?.cancelGesture() ?? false;
    });
    expect(didCancel).toBe(true);
    expect(imgTile.style.transform).toBe("translate(10px, 10px)");
    expect(stageRef.current?.cancelGesture()).toBe(false);

    // 7. Alt+Shift+Arrow honors keepAspect: "shift" (ASTRA-5: 120x60 -> 130x65 with Shift, 121x60 without).
    rerender(<RegistryKeyboardHarness selectedIds={["shift-img"]} />);
    const resizesBeforeShift = resizes.length;
    fireEvent.keyDown(viewport, { key: "ArrowRight", altKey: true, shiftKey: false });
    expect(resizes).toHaveLength(resizesBeforeShift + 1);
    expect(resizes.at(-1)?.width).toBeCloseTo(121, 6);
    expect(resizes.at(-1)?.height).toBeCloseTo(60, 6);
    fireEvent.keyDown(viewport, { key: "ArrowRight", altKey: true, shiftKey: true });
    expect(resizes).toHaveLength(resizesBeforeShift + 2);
    expect(resizes.at(-1)?.width).toBeCloseTo(130, 6);
    expect(resizes.at(-1)?.height).toBeCloseTo(65, 6);

    // 8. Keyboard resize enforces maxCommitItems: 0 (ASTRA-18).
    rerender(<RegistryKeyboardHarness selectedIds={["shift-img"]} maxCommitItems={0} />);
    const resizesBeforeLimit = resizes.length;
    const errorsBeforeLimit = errors.length;
    fireEvent.keyDown(viewport, { key: "ArrowRight", altKey: true, shiftKey: true });
    expect(resizes).toHaveLength(resizesBeforeLimit);
    expect(errors).toHaveLength(errorsBeforeLimit + 1);
    expect(errors.at(-1)).toBeInstanceOf(StageLimitError);

    // 9. Keyboard nudge/resize is suppressed while an active pointer resize is in flight (ASTRA2-1).
    rerender(<RegistryKeyboardHarness selectedIds={["note"]} />);
    const noteTile = container.querySelector<HTMLElement>('[data-stage-item-id="note"]')!;
    const eHandle = noteTile.querySelector<HTMLElement>('[data-stage-resize-handle="e"]')!;
    const movesBeforeResize = moves.length;
    const resizesBeforePointerResize = resizes.length;
    fireEvent.pointerDown(eHandle, { pointerId: 7, button: 0, buttons: 1, clientX: 250, clientY: 40 });
    fireEvent.pointerMove(viewport, { pointerId: 7, buttons: 1, clientX: 280, clientY: 40 });
    fireEvent.keyDown(viewport, { key: "ArrowRight" });
    fireEvent.keyDown(viewport, { key: "ArrowRight", altKey: true, shiftKey: true });
    expect(moves).toHaveLength(movesBeforeResize);
    expect(resizes).toHaveLength(resizesBeforePointerResize);
    fireEvent.pointerUp(viewport, { pointerId: 7, clientX: 280, clientY: 40 });
    expect(moves).toHaveLength(movesBeforeResize);
    expect(resizes).toHaveLength(resizesBeforePointerResize + 1);
    expect(resizes.at(-1)).toMatchObject({ x: 150, width: 130, source: "pointer" });
  });

  it("calls custom tool onCancel while gesture is active without reentrant double-invoke on outside pointercancel and pointerup (ASTRA2-5)", () => {
    const customEvents: Array<{ event: string; active: boolean }> = [];
    const stageRef = createRef<StageHandle>();
    let callReentrantCancel = false;
    const customTool: StageToolHandler = {
      id: "stamp",
      onPointerDown: () => customEvents.push({ event: "down", active: Boolean(stageRef.current?.isGestureActive()) }),
      onPointerMove: () => customEvents.push({ event: "move", active: Boolean(stageRef.current?.isGestureActive()) }),
      onPointerUp: () => customEvents.push({ event: "up", active: Boolean(stageRef.current?.isGestureActive()) }),
      onCancel: () => {
        customEvents.push({ event: "cancel", active: Boolean(stageRef.current?.isGestureActive()) });
        if (callReentrantCancel) {
          stageRef.current?.cancelGesture();
        }
      }
    };
    const tools = new Map<string, StageToolHandler>([["stamp", customTool]]);
    const port: StagePort = {
      items: [],
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: [],
      tool: "stamp",
      editable: true,
      labels: LABELS,
      onSelectionChange: vi.fn()
    };

    const { container, getByTestId } = render(
      <div>
        <button data-testid="outside-sibling" type="button">
          Outside
        </button>
        <CanvasStage ref={stageRef} port={port} specs={makeCoreSpecs()} tools={tools} />
      </div>
    );
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportRect(viewport);
    const outsideBtn = getByTestId("outside-sibling");

    // 1. Outside pointercancel: isGestureActive() is true inside onCancel, reentrant cancelGesture() does not double-invoke.
    callReentrantCancel = true;
    fireEvent.pointerDown(viewport, { pointerId: 4, button: 0, buttons: 1, clientX: 30, clientY: 30 });
    expect(customEvents).toEqual([{ event: "down", active: true }]);
    expect(stageRef.current?.isGestureActive()).toBe(true);

    fireEvent.pointerCancel(outsideBtn, { pointerId: 4 });
    expect(customEvents).toEqual([
      { event: "down", active: true },
      { event: "cancel", active: true }
    ]);
    expect(stageRef.current?.isGestureActive()).toBe(false);
    expect(stageRef.current?.cancelGesture()).toBe(false);

    // 2. Outside pointerup: isGestureActive() is true inside onCancel, cleared afterward, and onPointerUp is not invoked.
    customEvents.length = 0;
    callReentrantCancel = false;
    fireEvent.pointerDown(viewport, { pointerId: 5, button: 0, buttons: 1, clientX: 40, clientY: 40 });
    expect(stageRef.current?.isGestureActive()).toBe(true);

    fireEvent.pointerUp(outsideBtn, { pointerId: 5 });
    expect(customEvents).toEqual([
      { event: "down", active: true },
      { event: "cancel", active: true }
    ]);
    expect(stageRef.current?.isGestureActive()).toBe(false);
    expect(stageRef.current?.cancelGesture()).toBe(false);
  });
});
