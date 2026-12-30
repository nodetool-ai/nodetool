import React, { useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { arrowGeometry, pointInRect } from "@nodetool-ai/canvas-core/layout";
import {
  CanvasStage,
  useStageKeyboard,
  type Camera,
  type CommitResult,
  type DragUpdate,
  type ItemResize,
  type ItemSpec,
  type MoveCommit,
  type PointerIntent,
  type StageHandle,
  type StageItem,
  type StageLabels,
  type StagePort,
  type StageSlotContext
} from "@nodetool-ai/canvas-stage";
import "@nodetool-ai/canvas-stage/styles.css";

import mockTheme from "../../../__mocks__/themeMock";
import { ResponsiveImage } from "../../ui_primitives";
import { asResolvedMediaUrl } from "../../../utils/resolveMediaUri";

const SPIKE_LABELS: StageLabels = {
  viewport: "Creative canvas spike",
  viewportDescription: "5-item web stage spike",
  selected: "Selected",
  resize: "Resize",
  loadImageError: "Image failed to load",
  retry: "Retry",
  itemKinds: {
    image: "Image",
    note: "Note",
    frame: "Frame",
    "storyboard-strip": "Storyboard strip",
    "storyboard-shot": "Storyboard shot"
  }
};

interface SpikeImageData {
  readonly src: string;
  readonly alt: string;
}

interface SpikeNoteData {
  readonly text: string;
}

interface SpikeFrameData {
  readonly title: string;
}

interface SpikeStripData {
  readonly title: string;
}

interface SpikeShotData {
  readonly index: number;
  readonly assignedImageId?: string;
}

interface SpikeEdge {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly label: string;
}

class MockResizeObserver {
  static instances: MockResizeObserver[] = [];
  readonly callback: ResizeObserverCallback;
  readonly observed = new Set<Element>();

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    MockResizeObserver.instances.push(this);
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

  trigger(el: Element): void {
    this.callback([{ target: el } as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
}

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
      this.pointerId = params.pointerId ?? 0;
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
}

function createInitialItems(): StageItem[] {
  return [
    {
      id: "frame-1",
      type: "frame",
      x: 20,
      y: 20,
      width: 360,
      height: 300,
      z: 0,
      data: { title: "Hero frame" } satisfies SpikeFrameData
    },
    {
      id: "img-1",
      type: "image",
      x: 60,
      y: 60,
      width: 200,
      height: 100,
      z: 1,
      version: 1,
      data: {
        src: "data:image/png;base64,AAAA",
        alt: "Hero still"
      } satisfies SpikeImageData
    },
    {
      id: "note-1",
      type: "note",
      x: 10,
      y: 110,
      width: 180,
      height: 100,
      parentId: "img-1",
      z: 2,
      data: { text: "Initial pinned note" } satisfies SpikeNoteData
    },
    {
      id: "strip-1",
      type: "storyboard-strip",
      x: 460,
      y: 40,
      width: 420,
      height: 180,
      z: 1,
      data: { title: "Scene 1" } satisfies SpikeStripData
    },
    {
      id: "shot-1",
      type: "storyboard-shot",
      x: 20,
      y: 40,
      width: 180,
      height: 120,
      parentId: "strip-1",
      z: 2,
      data: { index: 1 } satisfies SpikeShotData
    },
    {
      id: "shot-2",
      type: "storyboard-shot",
      x: 220,
      y: 40,
      width: 180,
      height: 120,
      parentId: "strip-1",
      z: 2,
      data: { index: 2 } satisfies SpikeShotData
    }
  ];
}

interface SpikeTelemetry {
  undoSteps: number;
  commits: MoveCommit[];
  resizes: ItemResize[];
  dragUpdates: DragUpdate[];
  intents: PointerIntent[];
  stripActionClicks: number;
  overlayActionClicks: number;
  portaledClicks: number;
}

function WebCanvasStageSpike({
  telemetry,
  initialCamera = { x: 0, y: 0, zoom: 1 }
}: {
  telemetry: SpikeTelemetry;
  initialCamera?: Camera;
}): React.ReactElement {
  const stageRef = useRef<StageHandle | null>(null);
  const [items, setItems] = useState<StageItem[]>(createInitialItems);
  const [camera, setCamera] = useState<Camera>(initialCamera);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [hoveredShotId, setHoveredShotId] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [edges, setEdges] = useState<SpikeEdge[]>([
    { id: "edge-1", source: "img-1", target: "shot-1", label: "Match framing" }
  ]);
  const [selectedEdgeIds, setSelectedEdgeIds] = useState<string[]>([]);
  const [editingEdgeId, setEditingEdgeId] = useState<string | null>(null);
  const [edgeDraft, setEdgeDraft] = useState("");

  const findShotAt = (point: { x: number; y: number }, currentItems: readonly StageItem[]): StageItem | null => {
    const byId = new Map(currentItems.map((it) => [it.id, it]));
    for (const item of currentItems) {
      if (item.type !== "storyboard-shot") {
        continue;
      }
      const parent = item.parentId ? byId.get(item.parentId) : undefined;
      const absRect = {
        x: item.x + (parent?.x ?? 0),
        y: item.y + (parent?.y ?? 0),
        width: item.width,
        height: item.height
      };
      if (pointInRect(absRect, point)) {
        return item;
      }
    }
    return null;
  };

  const specs = useMemo(() => {
    const imageSpec: ItemSpec<SpikeImageData> = {
      type: "image",
      resize: {
        handles: ["n", "ne", "e", "se", "s", "sw", "w", "nw"],
        keepAspect: true,
        min: { width: 40, height: 20 }
      },
      render: ({ item }) => (
        <ResponsiveImage
          src={asResolvedMediaUrl(item.data.src) ?? undefined}
          alt={item.data.alt}
          data-testid={`image-${item.id}`}
          sx={{ width: "100%", height: "100%", objectFit: "cover" }}
        />
      )
    };

    const noteSpec: ItemSpec<SpikeNoteData> = {
      type: "note",
      autoHeight: true,
      minHeight: 48,
      resize: { handles: ["e", "w"], axis: "x", min: { width: 120 } },
      render: ({ item }) => (
        <textarea
          aria-label="Pinned note editor"
          data-testid={`note-textarea-${item.id}`}
          data-stage-interactive="drag select wheel keys"
          value={item.data.text}
          onChange={(e) => {
            const nextText = e.target.value;
            setItems((prev) =>
              prev.map((it) =>
                it.id === item.id ? { ...it, data: { text: nextText } satisfies SpikeNoteData } : it
              )
            );
          }}
        />
      )
    };

    const frameSpec: ItemSpec<SpikeFrameData> = {
      type: "frame",
      carriesContained: true,
      resize: { handles: ["n", "ne", "e", "se", "s", "sw", "w", "nw"], min: { width: 120, height: 80 } },
      render: ({ item }) => <span data-testid={`frame-title-${item.id}`}>{item.data.title}</span>
    };

    const stripSpec: ItemSpec<SpikeStripData> = {
      type: "storyboard-strip",
      canCull: () => false,
      render: ({ item }) => (
        <div data-testid={`strip-${item.id}`}>
          <span>{item.data.title}</span>
          <button
            type="button"
            data-testid="strip-open-dialog"
            data-stage-interactive="drag select"
            onClick={() => {
              telemetry.stripActionClicks += 1;
              setDialogOpen(true);
            }}
          >
            Clip settings
          </button>
          {dialogOpen &&
            createPortal(
              <div role="dialog" aria-label="Scene clip dialog" data-testid="portaled-scene-dialog">
                <button
                  type="button"
                  data-testid="portaled-dialog-action"
                  onClick={() => {
                    telemetry.portaledClicks += 1;
                  }}
                >
                  Apply clip
                </button>
              </div>,
              document.body
            )}
        </div>
      )
    };

    const shotSpec: ItemSpec<SpikeShotData> = {
      type: "storyboard-shot",
      canCull: () => false,
      render: ({ item }) => (
        <div
          data-testid={`shot-${item.id}`}
          data-drop-highlight={hoveredShotId === item.id ? "true" : undefined}
          data-assigned-image={item.data.assignedImageId ?? ""}
        >
          <span>Shot {item.data.index}</span>
          <button
            type="button"
            data-testid={`shot-btn-${item.id}`}
            data-stage-interactive="drag select"
            onClick={() => {
              telemetry.stripActionClicks += 1;
            }}
          >
            Play shot
          </button>
        </div>
      )
    };

    return new Map<string, ItemSpec<never>>([
      ["image", imageSpec],
      ["note", noteSpec],
      ["frame", frameSpec],
      ["storyboard-strip", stripSpec],
      ["storyboard-shot", shotSpec]
    ]);
  }, [dialogOpen, hoveredShotId, telemetry]);

  const port: StagePort = {
    items,
    camera,
    selectedIds,
    tool: "select",
    editable: true,
    labels: SPIKE_LABELS,
    onCameraChange: (next) => setCamera(next),
    onSelectionChange: (ids) => {
      setSelectedIds(ids);
      if (ids.length > 0) {
        setSelectedEdgeIds([]);
      }
    },
    onDragUpdate: (update) => {
      telemetry.dragUpdates.push(update);
      if (update.phase === "end" || update.phase === "cancel") {
        setHoveredShotId(null);
        return;
      }
      const draggingImage = update.ids.some(
        (id) => items.find((it) => it.id === id)?.type === "image"
      );
      if (!draggingImage) {
        setHoveredShotId(null);
        return;
      }
      const shot = findShotAt(update.pointer, update.items);
      setHoveredShotId(shot?.id ?? null);
    },
    onCommitMove: (commit): CommitResult => {
      telemetry.commits.push(commit);
      // Drag-to-shot consumption when dropping an image onto a storyboard-shot.
      const singleImage =
        commit.moves.length === 1 && commit.moves[0].base.type === "image"
          ? commit.moves[0].base
          : null;
      if (singleImage && commit.pointer) {
        const targetShot = findShotAt(commit.pointer, items);
        if (targetShot) {
          telemetry.undoSteps += 1;
          setItems((prev) =>
            prev.map((it) =>
              it.id === targetShot.id
                ? {
                    ...it,
                    data: {
                      ...(it.data as SpikeShotData),
                      assignedImageId: singleImage.id
                    } satisfies SpikeShotData
                  }
                : it
            )
          );
          return "consumed";
        }
      }

      telemetry.undoSteps += 1;
      setItems((prev) =>
        prev.map((it) => {
          const moved = commit.moves.find((m) => m.base.id === it.id);
          return moved ? { ...it, x: moved.x, y: moved.y } : it;
        })
      );
      return "applied";
    },
    onCommitResize: (resize): CommitResult => {
      telemetry.resizes.push(resize);
      telemetry.undoSteps += 1;
      setItems((prev) =>
        prev.map((it) =>
          it.id === resize.base.id
            ? { ...it, x: resize.x, y: resize.y, width: resize.width, height: resize.height }
            : it
        )
      );
      return "applied";
    },
    onMeasure: (id, height) => {
      // Measurement syncs height without recording an undo step.
      setItems((prev) => prev.map((it) => (it.id === id ? { ...it, height } : it)));
    },
    onPointerIntent: (intent) => {
      telemetry.intents.push(intent);
      if (intent.kind === "click" && intent.itemId === null) {
        setSelectedEdgeIds([]);
      }
    }
  };

  const keyboard = useStageKeyboard({
    port,
    stage: stageRef,
    bindings: {
      focusNavigation: true,
      toggleSelection: true,
      nudgeAndResize: true
    }
  });

  const renderEdges = (ctx: StageSlotContext) => (
    <svg data-testid="spike-edges-svg" width="100%" height="100%" style={{ overflow: "visible" }}>
      {edges.map((edge) => {
        const sourceRect = ctx.absoluteRects.get(edge.source);
        const targetRect = ctx.absoluteRects.get(edge.target);
        if (!sourceRect || !targetRect) {
          return null;
        }
        const geom = arrowGeometry(sourceRect, targetRect);
        const d = `M ${geom.start.x} ${geom.start.y} Q ${geom.control.x} ${geom.control.y} ${geom.end.x} ${geom.end.y}`;
        const isSelected = selectedEdgeIds.includes(edge.id);
        return (
          <g key={edge.id} data-edge-id={edge.id} data-edge-selected={isSelected || undefined}>
            <path
              data-testid={`edge-path-${edge.id}`}
              d={d}
              fill="none"
              stroke="currentColor"
              strokeWidth={3}
              pointerEvents="none"
            />
            <path
              data-testid={`edge-hit-${edge.id}`}
              d={d}
              fill="none"
              stroke="transparent"
              strokeWidth={16}
              pointerEvents="stroke"
              data-stage-interactive="drag select"
              onClick={() => {
                setSelectedEdgeIds([edge.id]);
                setSelectedIds([]);
              }}
            />
            <foreignObject x={geom.label.x - 60} y={geom.label.y - 16} width={120} height={32}>
              <div
                data-testid={`edge-label-${edge.id}`}
                data-stage-interactive="drag select keys"
                style={{ pointerEvents: "auto" }}
                onDoubleClick={() => {
                  setEditingEdgeId(edge.id);
                  setEdgeDraft(edge.label);
                }}
              >
                {editingEdgeId === edge.id ? (
                  <input
                    aria-label="Edge label input"
                    data-testid={`edge-input-${edge.id}`}
                    value={edgeDraft}
                    onChange={(e) => setEdgeDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        setEdges((prev) =>
                          prev.map((ed) =>
                            ed.id === edge.id ? { ...ed, label: edgeDraft } : ed
                          )
                        );
                        setEditingEdgeId(null);
                      }
                    }}
                  />
                ) : (
                  <span>{edge.label}</span>
                )}
              </div>
            </foreignObject>
          </g>
        );
      })}
    </svg>
  );

  const renderScreenOverlay = (ctx: StageSlotContext) => (
    <div
      data-testid="screen-action-bar"
      data-stage-interactive="drag select wheel keys"
      style={{ pointerEvents: "auto" }}
    >
      <span data-testid="screen-bar-count">{ctx.selectedIds.length}</span>
      <button
        type="button"
        data-testid="screen-bar-btn"
        onClick={() => {
          telemetry.overlayActionClicks += 1;
        }}
      >
        Enhance
      </button>
    </div>
  );

  return (
    <ThemeProvider theme={mockTheme}>
      <CanvasStage
        ref={stageRef}
        port={port}
        specs={specs}
        interaction={{ emptyDrag: "marquee", touchEmptyDrag: "pan", panButtons: [1, 2] }}
        tabStop={keyboard.tabStop}
        onKeyDown={keyboard.onKeyDown}
        onFocus={keyboard.onFocus}
        edges={renderEdges}
        screenOverlay={renderScreenOverlay}
      />
    </ThemeProvider>
  );
}

describe("Phase 2 5-item Web CanvasStage spike", () => {
  beforeEach(() => {
    installJsdomPointerEvent();
    MockResizeObserver.instances = [];
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
  });

  afterEach(() => {
    MockResizeObserver.instances = [];
  });

  function createTelemetry(): SpikeTelemetry {
    return {
      undoSteps: 0,
      commits: [],
      resizes: [],
      dragUpdates: [],
      intents: [],
      stripActionClicks: 0,
      overlayActionClicks: 0,
      portaledClicks: 0
    };
  }

  it("1. image: aspect-locked 8-handle resize, ResponsiveImage, and drag-to-shot onDragUpdate + consumed rollback", () => {
    const telemetry = createTelemetry();
    const { container } = render(<WebCanvasStageSpike telemetry={telemetry} />);
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportMetrics(viewport);

    // ResponsiveImage rendered inside the stage tile.
    expect(screen.getByAltText("Hero still")).toBeInTheDocument();

    const imgTile = container.querySelector<HTMLElement>('[data-stage-item-id="img-1"]')!;
    fireEvent.pointerDown(imgTile, { pointerId: 1, button: 0, buttons: 1, clientX: 80, clientY: 80 });
    fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 80, clientY: 80 });

    // All 8 resize handles render for selected image.
    expect(imgTile.querySelectorAll("[data-stage-resize-handle]")).toHaveLength(8);

    // Drag nw handle: keepAspect: true maintains 2:1 ratio and shifts x/y.
    const nw = imgTile.querySelector<HTMLElement>('[data-stage-resize-handle="nw"]')!;
    fireEvent.pointerDown(nw, { pointerId: 2, button: 0, buttons: 1, clientX: 60, clientY: 60 });
    fireEvent.pointerMove(viewport, { pointerId: 2, buttons: 1, clientX: 10, clientY: 55 });
    fireEvent.pointerUp(viewport, { pointerId: 2, clientX: 10, clientY: 55 });

    expect(telemetry.resizes).toHaveLength(1);
    expect(telemetry.resizes[0].width).toBeCloseTo(250, 5);
    expect(telemetry.resizes[0].height).toBeCloseTo(125, 5);
    expect(telemetry.resizes[0].x).toBeCloseTo(10, 5);
    expect(telemetry.resizes[0].y).toBeCloseTo(35, 5);

    const beforeDragTransform = imgTile.style.transform;

    // Drag image over shot-1 (board-absolute x: 480..660, y: 80..200).
    fireEvent.pointerDown(imgTile, { pointerId: 3, button: 0, buttons: 1, clientX: 100, clientY: 90 });
    fireEvent.pointerMove(viewport, { pointerId: 3, buttons: 1, clientX: 540, clientY: 120 });

    // Live drag-to-shot highlight via onDragUpdate.
    const shot1 = screen.getByTestId("shot-shot-1");
    expect(shot1.getAttribute("data-drop-highlight")).toBe("true");
    expect(telemetry.dragUpdates.some((u) => u.phase === "move")).toBe(true);

    // Release over shot-1 -> commit returns "consumed", image snaps back to original position, shot records assignment.
    fireEvent.pointerUp(viewport, { pointerId: 3, clientX: 540, clientY: 120 });
    expect(shot1.getAttribute("data-drop-highlight")).toBeNull();
    expect(shot1.getAttribute("data-assigned-image")).toBe("img-1");
    expect(imgTile.style.transform).toBe(beforeDragTransform);
  });

  it("2. note: autoHeight grow & shrink without undo step, pinned parentId, and inline textarea interactive opt-outs", () => {
    const telemetry = createTelemetry();
    const { container } = render(<WebCanvasStageSpike telemetry={telemetry} />);
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportMetrics(viewport);

    const noteTile = container.querySelector<HTMLElement>('[data-stage-item-id="note-1"]')!;
    // Pinned parentId="img-1" (60, 60) + local (10, 110) = board-absolute (70, 170).
    expect(noteTile.style.transform).toBe("translate(70px, 170px)");
    expect(noteTile.style.height).toBe("auto");
    expect(noteTile.style.minHeight).toBe("48px");

    const observer = MockResizeObserver.instances.find((inst) => inst.observed.has(noteTile))!;
    expect(observer).toBeDefined();

    // Grow note height from 100 -> 196 without recording an undo step.
    Object.defineProperty(noteTile, "offsetHeight", { configurable: true, value: 196 });
    act(() => observer.trigger(noteTile));
    expect(telemetry.undoSteps).toBe(0);

    // Shrink note height from 196 -> 72 (below initial item.height=100) without recording an undo step.
    Object.defineProperty(noteTile, "offsetHeight", { configurable: true, value: 72 });
    act(() => observer.trigger(noteTile));
    expect(telemetry.undoSteps).toBe(0);

    // Inline textarea carries data-stage-interactive="drag select wheel keys".
    const textarea = screen.getByTestId("note-textarea-note-1");
    fireEvent.pointerDown(textarea, { pointerId: 1, button: 0, buttons: 1, clientX: 80, clientY: 180 });
    fireEvent.pointerMove(viewport, { pointerId: 1, buttons: 1, clientX: 160, clientY: 220 });
    fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 160, clientY: 220 });
    expect(telemetry.commits).toHaveLength(0);
    expect(noteTile.hasAttribute("data-selected")).toBe(false);

    // Typing and Space/Arrow keys inside textarea do not trigger stage Space-pan or nudge.
    act(() => {
      textarea.focus();
    });
    fireEvent.keyDown(textarea, { key: " ", code: "Space" });
    fireEvent.keyDown(textarea, { key: "ArrowRight" });
    expect(viewport.hasAttribute("data-space-pan")).toBe(false);
    expect(telemetry.commits).toHaveLength(0);

    // Plain wheel inside textarea does not preventDefault (native scroll preserved).
    const wheel = new WheelEvent("wheel", { deltaY: 60, bubbles: true, cancelable: true });
    textarea.dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(false);
  });

  it("3. frame: carriesContained moves frame, contained image, and its pinned note together", () => {
    const telemetry = createTelemetry();
    const { container } = render(<WebCanvasStageSpike telemetry={telemetry} />);
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportMetrics(viewport);

    const frameTile = container.querySelector<HTMLElement>('[data-stage-item-id="frame-1"]')!;
    const imgTile = container.querySelector<HTMLElement>('[data-stage-item-id="img-1"]')!;
    const noteTile = container.querySelector<HTMLElement>('[data-stage-item-id="note-1"]')!;

    fireEvent.pointerDown(frameTile, { pointerId: 1, button: 0, buttons: 1, clientX: 25, clientY: 25 });
    fireEvent.pointerMove(viewport, { pointerId: 1, buttons: 1, clientX: 55, clientY: 65 });

    // Live preview moves frame (+30,+40), carried image (+30,+40), and pinned note (+30,+40).
    expect(frameTile.style.transform).toBe("translate(50px, 60px)");
    expect(imgTile.style.transform).toBe("translate(90px, 100px)");
    expect(noteTile.style.transform).toBe("translate(100px, 210px)");

    fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 55, clientY: 65 });

    expect(telemetry.commits).toHaveLength(1);
    const movedIds = telemetry.commits[0].moves.map((m) => m.base.id).sort();
    expect(movedIds).toEqual(["frame-1", "img-1"]);
    // Pinned note stays parent-local to img-1 and renders at updated board-absolute position.
    expect(noteTile.style.transform).toBe("translate(100px, 210px)");
  });

  it("4. storyboard-strip & shots: parent-local layout, canCull false off-screen, interactive buttons, and portaled dialog guard", () => {
    const telemetry = createTelemetry();
    const { container } = render(
      <WebCanvasStageSpike telemetry={telemetry} initialCamera={{ x: -5000, y: -5000, zoom: 1 }} />
    );
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportMetrics(viewport, 800, 600);
    const vpObs = MockResizeObserver.instances.find((inst) => inst.observed.has(viewport))!;
    act(() => vpObs.trigger(viewport));

    // Even when panned far off-screen, storyboard-strip and child shots stay mounted (canCull: () => false).
    const stripTile = container.querySelector<HTMLElement>('[data-stage-item-id="strip-1"]')!;
    const shot1Tile = container.querySelector<HTMLElement>('[data-stage-item-id="shot-1"]')!;
    const shot2Tile = container.querySelector<HTMLElement>('[data-stage-item-id="shot-2"]')!;
    expect(stripTile).not.toBeNull();
    expect(shot1Tile.style.transform).toBe("translate(480px, 80px)");
    expect(shot2Tile.style.transform).toBe("translate(680px, 80px)");

    // Clicking interactive button inside strip opens portaled dialog without selecting strip or firing empty intent.
    const openDialogBtn = screen.getByTestId("strip-open-dialog");
    fireEvent.pointerDown(openDialogBtn, { pointerId: 1, button: 0, buttons: 1, clientX: 500, clientY: 50 });
    fireEvent.pointerUp(openDialogBtn, { pointerId: 1, clientX: 500, clientY: 50 });
    fireEvent.click(openDialogBtn);

    expect(telemetry.stripActionClicks).toBe(1);
    expect(stripTile.hasAttribute("data-selected")).toBe(false);
    expect(telemetry.intents).toHaveLength(0);

    // Portaled dialog lives outside viewport; pointer & key events inside it are blocked by portaled guard.
    const dialogBtn = screen.getByTestId("portaled-dialog-action");
    expect(viewport.contains(dialogBtn)).toBe(false);

    fireEvent.pointerDown(dialogBtn, { pointerId: 2, button: 0, buttons: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(dialogBtn, { pointerId: 2, clientX: 10, clientY: 10 });
    fireEvent.click(dialogBtn);
    fireEvent.keyDown(dialogBtn, { key: " ", code: "Space" });

    expect(telemetry.portaledClicks).toBe(1);
    expect(telemetry.intents).toHaveLength(0);
    expect(viewport.hasAttribute("data-space-pan")).toBe(false);
  });

  it("5. raised edges slot follows live preview, selects/edits without empty-canvas click, and unscaled screenOverlay works cleanly", () => {
    const telemetry = createTelemetry();
    const { container } = render(
      <WebCanvasStageSpike telemetry={telemetry} initialCamera={{ x: 0, y: 0, zoom: 2 }} />
    );
    const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
    mockViewportMetrics(viewport);

    // Raised edges layer paints strictly AFTER items layer in DOM order.
    const layers = Array.from(
      container.querySelectorAll<HTMLElement>("[data-stage-layer]")
    ).map((el) => el.dataset.stageLayer);
    expect(layers.indexOf("edges")).toBeGreaterThan(layers.indexOf("items"));

    const edgePath = screen.getByTestId("edge-path-edge-1");
    const initialD = edgePath.getAttribute("d");

    // Dragging img-1 updates the raised arrow path LIVE during preview via StageSlotContext.absoluteRects.
    const imgTile = container.querySelector<HTMLElement>('[data-stage-item-id="img-1"]')!;
    fireEvent.pointerDown(imgTile, { pointerId: 1, button: 0, buttons: 1, clientX: 150, clientY: 150 });
    fireEvent.pointerMove(viewport, { pointerId: 1, buttons: 1, clientX: 190, clientY: 210 });
    expect(edgePath.getAttribute("d")).not.toBe(initialD);
    fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 190, clientY: 210 });

    // Clicking edge hit path selects edge without firing empty-canvas click intent.
    telemetry.intents.length = 0;
    const edgeHit = screen.getByTestId("edge-hit-edge-1");
    fireEvent.pointerDown(edgeHit, { pointerId: 2, button: 0, buttons: 1, clientX: 300, clientY: 120 });
    fireEvent.pointerUp(edgeHit, { pointerId: 2, clientX: 300, clientY: 120 });
    fireEvent.click(edgeHit);

    const edgeGroup = container.querySelector<SVGGElement>('[data-edge-id="edge-1"]')!;
    expect(edgeGroup.hasAttribute("data-edge-selected")).toBe(true);
    expect(telemetry.intents).toHaveLength(0);

    // Double-clicking edge label opens inline input and commits updated label.
    const edgeLabel = screen.getByTestId("edge-label-edge-1");
    fireEvent.doubleClick(edgeLabel);
    const labelInput = screen.getByTestId("edge-input-edge-1");
    fireEvent.change(labelInput, { target: { value: "Tighter crop" } });
    fireEvent.keyDown(labelInput, { key: "Enter" });
    expect(screen.getByText("Tighter crop")).toBeInTheDocument();

    // Clicking empty canvas fires empty-canvas click intent and clears edge selection.
    fireEvent.pointerDown(viewport, { pointerId: 3, button: 0, buttons: 1, clientX: 950, clientY: 650 });
    fireEvent.pointerUp(viewport, { pointerId: 3, clientX: 950, clientY: 650 });
    expect(telemetry.intents.at(-1)).toMatchObject({ kind: "click", itemId: null });
    expect(edgeGroup.hasAttribute("data-edge-selected")).toBe(false);

    // Unscaled screenOverlay renders outside CSS scale(2) and stays interactive without altering selection.
    const screenLayer = container.querySelector<HTMLElement>('[data-stage-layer="screen-overlay"]')!;
    expect(screenLayer.style.transform).toBe("");
    fireEvent.pointerDown(imgTile, { pointerId: 4, button: 0, buttons: 1, clientX: 190, clientY: 210 });
    fireEvent.pointerUp(viewport, { pointerId: 4, clientX: 190, clientY: 210 });
    expect(screen.getByTestId("screen-bar-count").textContent).toBe("1");

    const screenBtn = screen.getByTestId("screen-bar-btn");
    fireEvent.pointerDown(screenBtn, { pointerId: 5, button: 0, buttons: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(screenBtn, { pointerId: 5, clientX: 10, clientY: 10 });
    fireEvent.click(screenBtn);
    expect(telemetry.overlayActionClicks).toBe(1);
    expect(screen.getByTestId("screen-bar-count").textContent).toBe("1");
  });
});
