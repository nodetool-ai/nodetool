import { createRef, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  CanvasStage,
  useStageKeyboard,
  type Camera,
  type DragUpdate,
  type ItemResize,
  type ItemSpec,
  type MoveCommit,
  type StageHandle,
  type StageItem,
  type StageLabels,
  type StagePort,
  type StageToolId,
  type StrokeCommit
} from "@nodetool-ai/canvas-stage";
import { createCoreItemSpecs } from "@nodetool-ai/canvas-stage/items";
import "@nodetool-ai/canvas-stage/styles.css";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`canvas-stage Phase 3 Chromium check failed: ${message}`);
  }
}

function getTransform(el: HTMLElement): string {
  return el.style.transform;
}

const labels: StageLabels = {
  viewport: "Canvas stage",
  viewportDescription: "Phase 3 browser verification",
  selected: "Selected",
  resize: "Resize",
  loadImageError: "Image failed to load",
  retry: "Retry",
  itemKinds: {
    note: "Note",
    text: "Text",
    frame: "Frame",
    image: "Image",
    ink: "Ink",
    arrow: "Arrow",
    editor: "Editor"
  }
};

function makeInitialItems(): StageItem[] {
  return [
    {
      id: "frame-1",
      type: "frame",
      x: 20,
      y: 20,
      width: 300,
      height: 240,
      z: 0,
      data: { title: "Outer frame" }
    },
    {
      id: "note-1",
      type: "note",
      x: 40,
      y: 60,
      width: 140,
      height: 70,
      z: 1,
      data: { text: "Contained note" }
    },
    {
      id: "pinned-1",
      type: "note",
      x: 10,
      y: 80,
      width: 100,
      height: 50,
      parentId: "note-1",
      z: 2,
      data: { text: "Pinned child" }
    },
    {
      id: "img-1",
      type: "image",
      x: 360,
      y: 40,
      width: 160,
      height: 80,
      z: 1,
      data: { mediaId: "data:image/gif;base64,R0lGODlhAQABAAAAACw=", alt: "Sample still" }
    },
    {
      id: "ink-1",
      type: "ink",
      x: 360,
      y: 40,
      width: 160,
      height: 160,
      z: 3,
      data: {
        coordinateSpace: "local",
        strokeWidth: 16,
        points: [
          { x: 0, y: 0 },
          { x: 160, y: 160 }
        ]
      }
    },
    {
      id: "arrow-1",
      type: "arrow",
      x: 560,
      y: 40,
      width: 120,
      height: 120,
      z: 3,
      data: {
        coordinateSpace: "local",
        strokeWidth: 4,
        from: { x: 0, y: 0 },
        to: { x: 120, y: 120 }
      }
    },
    {
      id: "editor-1",
      type: "editor",
      x: 40,
      y: 300,
      width: 180,
      height: 80,
      z: 1,
      data: { text: "Editable" }
    },
    {
      id: "far-stop",
      type: "note",
      x: 5000,
      y: 5000,
      width: 100,
      height: 60,
      z: 1,
      data: { text: "Far tab stop" }
    },
    {
      id: "far-culled",
      type: "note",
      x: 8000,
      y: 8000,
      width: 100,
      height: 60,
      z: 1,
      data: { text: "Far culled" }
    }
  ];
}

interface Telemetry {
  tileRenders: number;
  moves: MoveCommit[];
  resizes: ItemResize[];
  strokes: StrokeCommit[];
  dragUpdates: DragUpdate[];
  escapedIdle: number;
  activated: string[];
  deleted: number;
  history: string[];
}

interface Controller {
  setTool(tool: StageToolId): void;
  setCamera(camera: Camera): void;
  setSelected(ids: string[]): void;
  setFullBindings(full: boolean): void;
  setTabStop(id: string | undefined): void;
  getSelected(): string[];
  getCamera(): Camera;
  getItems(): readonly StageItem[];
}

function Phase3App({
  stageRef,
  telemetry,
  controllerRef
}: {
  stageRef: React.RefObject<StageHandle | null>;
  telemetry: Telemetry;
  controllerRef: React.MutableRefObject<Controller | null>;
}) {
  const [items, setItems] = useState<StageItem[]>(makeInitialItems);
  const [camera, setCamera] = useState<Camera>({ x: 0, y: 0, zoom: 1 });
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [tool, setTool] = useState<StageToolId>("select");
  const [fullBindings, setFullBindings] = useState(true);
  const [overrideTabStop, setOverrideTabStop] = useState<string | undefined>("far-stop");

  const selectedRef = useRef(selectedIds);
  selectedRef.current = selectedIds;
  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  const itemsRef = useRef(items);
  itemsRef.current = items;

  controllerRef.current = {
    setTool: (next) => flushSync(() => setTool(next)),
    setCamera: (next) => flushSync(() => setCamera(next)),
    setSelected: (next) => flushSync(() => setSelectedIds(next)),
    setFullBindings: (next) => flushSync(() => setFullBindings(next)),
    setTabStop: (next) => flushSync(() => setOverrideTabStop(next)),
    getSelected: () => selectedRef.current,
    getCamera: () => cameraRef.current,
    getItems: () => itemsRef.current
  };

  const specs = useMemo(() => {
    const core = createCoreItemSpecs({
      labels,
      renderImage: ({ item }) => {
        telemetry.tileRenders += 1;
        return <img alt={item.data.alt} src={item.data.mediaId} />;
      }
    });
    const map = new Map<string, ItemSpec<never>>(core);
    map.set("editor", {
      type: "editor",
      render: ({ item }) => <textarea data-testid="editor-input" defaultValue={String((item.data as { text: string }).text)} />
    });
    return map;
  }, [telemetry]);

  const port: StagePort = {
    items,
    camera,
    selectedIds,
    tool,
    editable: true,
    limits: { maxStrokePoints: 4 },
    strokeStyle: { color: "var(--nt-canvas-accent, currentColor)", width: 4 },
    labels,
    onCameraChange: (next) => setCamera(next),
    onSelectionChange: (ids) => setSelectedIds(ids),
    onDragUpdate: (u) => telemetry.dragUpdates.push(u),
    onCommitMove: (commit) => {
      telemetry.moves.push(commit);
      setItems((prev) =>
        prev.map((it) => {
          const mv = commit.moves.find((m) => m.base.id === it.id);
          return mv ? { ...it, x: mv.x, y: mv.y } : it;
        })
      );
      return "applied";
    },
    onCommitResize: (resize) => {
      telemetry.resizes.push(resize);
      setItems((prev) =>
        prev.map((it) =>
          it.id === resize.base.id
            ? { ...it, x: resize.x, y: resize.y, width: resize.width, height: resize.height }
            : it
        )
      );
      return "applied";
    },
    onCommitStroke: (stroke) => {
      telemetry.strokes.push(stroke);
      return "applied";
    },
    pickTarget: (_target, _tool, resolved) => resolved.find((it) => it.id === "img-1")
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
    onEscapeIdle: () => {
      telemetry.escapedIdle += 1;
    },
    onActivateItem: (id) => {
      telemetry.activated.push(id);
    },
    onDeleteSelection: () => {
      telemetry.deleted += 1;
    },
    onHistory: (dir) => {
      telemetry.history.push(dir);
    }
  });

  return (
    <CanvasStage
      ref={stageRef}
      port={port}
      specs={specs}
      interaction={{ emptyDrag: "marquee", touchEmptyDrag: "pan", panButtons: [1, 2] }}
      background="dots"
      tabStop={overrideTabStop ?? keyboard.tabStop}
      onKeyDown={keyboard.onKeyDown}
      onFocus={keyboard.onFocus}
    />
  );
}

const container = document.createElement("main");
container.style.position = "fixed";
container.style.left = "0";
container.style.top = "0";
container.style.width = "800px";
container.style.height = "600px";
document.body.appendChild(container);

const stageRef = createRef<StageHandle>();
const controllerRef: React.MutableRefObject<Controller | null> = { current: null };
const telemetry: Telemetry = {
  tileRenders: 0,
  moves: [],
  resizes: [],
  strokes: [],
  dragUpdates: [],
  escapedIdle: 0,
  activated: [],
  deleted: 0,
  history: []
};

const root = createRoot(container);
flushSync(() =>
  root.render(<Phase3App stageRef={stageRef} telemetry={telemetry} controllerRef={controllerRef} />)
);

const ctrl = controllerRef.current;
assert(ctrl, "Controller did not attach");
const stageRoot = container.querySelector<HTMLElement>(".nt-stage-root");
assert(stageRoot, "CanvasStage root did not mount");
const viewport = container.querySelector<HTMLElement>("[data-canvas-viewport]");
assert(viewport, "CanvasStage viewport did not mount");
// Emulate spec-faithful implicit touch capture on descendants and capture transfer
// to the viewport for synthetic PointerEvents (never stubbing capture to a no-op).
const implicitTouchOwners = new Map<number, EventTarget>();
const viewportCapturedPointers = new Set<number>();
viewport.addEventListener(
  "pointerdown",
  (event) => {
    if (event.pointerType === "touch" && event.target) {
      implicitTouchOwners.set(event.pointerId, event.target);
    }
  },
  { capture: true }
);
viewport.addEventListener(
  "pointerup",
  (event) => {
    implicitTouchOwners.delete(event.pointerId);
    viewportCapturedPointers.delete(event.pointerId);
  },
  { capture: true }
);
viewport.addEventListener(
  "pointercancel",
  (event) => {
    implicitTouchOwners.delete(event.pointerId);
    viewportCapturedPointers.delete(event.pointerId);
  },
  { capture: true }
);
viewport.setPointerCapture = (pointerId: number) => {
  const prevOwner = implicitTouchOwners.get(pointerId);
  if (prevOwner && prevOwner !== viewport) {
    implicitTouchOwners.delete(pointerId);
    prevOwner.dispatchEvent(
      new PointerEvent("lostpointercapture", {
        bubbles: true,
        pointerId,
        pointerType: "touch"
      })
    );
  }
  viewportCapturedPointers.add(pointerId);
  viewport.dispatchEvent(new PointerEvent("gotpointercapture", { bubbles: true, pointerId }));
};
viewport.releasePointerCapture = (pointerId: number) => {
  if (viewportCapturedPointers.delete(pointerId)) {
    viewport.dispatchEvent(new PointerEvent("lostpointercapture", { bubbles: true, pointerId }));
  }
};

async function tick(): Promise<void> {
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => {
      setTimeout(resolve, 0);
    })
  );
}

async function dispatchPointer(
  target: EventTarget,
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
  init: PointerEventInit
): Promise<void> {
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, ...init }));
  await tick();
}

async function dispatchKey(
  target: EventTarget,
  type: "keydown" | "keyup",
  init: KeyboardEventInit
): Promise<void> {
  target.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }));
  await tick();
}

async function runChecks(
  ctrl: Controller,
  stageRoot: HTMLElement,
  viewport: HTMLElement
): Promise<void> {
// 1. Computed styles from bundled stage.css.
assert(getComputedStyle(stageRoot).isolation === "isolate", "stage.css did not apply isolation: isolate");
assert(getComputedStyle(viewport).touchAction === "none", "stage.css did not apply touch-action: none");
const inkTile = container.querySelector<HTMLElement>('[data-stage-item-id="ink-1"]');
assert(inkTile, "ink-1 did not mount");
assert(getComputedStyle(inkTile).pointerEvents === "none", "ink tile should have pointer-events: none");
const inkPath = inkTile.querySelector<SVGPathElement>("path.nt-stage-stroke-path");
assert(inkPath, "ink path did not render");
assert(
  getComputedStyle(inkPath).pointerEvents.toLowerCase() === "visiblestroke",
  "ink path should have pointer-events: visibleStroke"
);

// 2. Nested frames, parent-local coordinates, and carriesContained.
const pinnedTile = container.querySelector<HTMLElement>('[data-stage-item-id="pinned-1"]');
assert(pinnedTile && getTransform(pinnedTile) === "translate(50px, 140px)", "pinned-1 should render at board-absolute (50, 140)");
const frameTile = container.querySelector<HTMLElement>('[data-stage-item-id="frame-1"]');
assert(frameTile, "frame-1 did not mount");
await dispatchPointer(frameTile, "pointerdown", { pointerId: 1, button: 0, buttons: 1, clientX: 25, clientY: 25 });
await dispatchPointer(viewport, "pointermove", { pointerId: 1, buttons: 1, clientX: 45, clientY: 40 });
assert(
  getTransform(pinnedTile) === "translate(70px, 155px)",
  `pinned-1 should follow live frame drag (got pinned=${getTransform(pinnedTile)}, frame=${getTransform(frameTile)}, selected=${ctrl.getSelected().join(",")}, drags=${JSON.stringify(telemetry.dragUpdates.map((d) => ({ p: d.phase, pos: d.positions, ptr: d.pointer })))})`
);
await dispatchPointer(viewport, "pointerup", { pointerId: 1, clientX: 45, clientY: 40 });
assert(telemetry.moves.length === 1, "frame drag should commit once");
const movedIds = telemetry.moves[0].moves.map((m) => m.base.id).sort();
assert(movedIds.join(",") === "frame-1,note-1", `frame drag should carry note-1 only, got ${movedIds.join(",")}`);

// 3. Marquee box selection.
ctrl.setSelected([]);
const marqueeEl = container.querySelector<HTMLElement>("[data-stage-marquee]");
assert(marqueeEl, "marquee element missing");
await dispatchPointer(viewport, "pointerdown", { pointerId: 2, button: 0, buttons: 1, clientX: 10, clientY: 10 });
await dispatchPointer(viewport, "pointermove", { pointerId: 2, buttons: 1, clientX: 220, clientY: 240 });
assert(marqueeEl.style.display !== "none", "marquee box should be visible while dragging");
assert(ctrl.getSelected().includes("note-1") && ctrl.getSelected().includes("frame-1"), "marquee should select intersecting items");
await dispatchPointer(viewport, "pointerup", { pointerId: 2, clientX: 220, clientY: 240 });
assert(marqueeEl.style.display === "none", "marquee box should hide after pointerup");

// 4. Ref-driven 120Hz SVG stroke preview (zero tile re-renders mid-stroke + maxStrokePoints).
ctrl.setTool("ink");
const rendersBeforeStroke = telemetry.tileRenders;
await dispatchPointer(viewport, "pointerdown", { pointerId: 3, pointerType: "pen", button: 0, buttons: 1, clientX: 370, clientY: 50 });
for (let i = 1; i <= 6; i++) {
  await dispatchPointer(viewport, "pointermove", {
    pointerId: 3,
    pointerType: "pen",
    buttons: 1,
    clientX: 370 + i * 10,
    clientY: 50 + i * 8
  });
}
assert(telemetry.tileRenders === rendersBeforeStroke, "ink pointermove must not re-render item tiles");
const previewPath = container.querySelector<SVGPathElement>("svg.nt-stage-preview-svg > g > path");
assert(previewPath && previewPath.getAttribute("d")?.startsWith("M 370 50"), "ref SVG preview path did not update");
await dispatchPointer(viewport, "pointerup", { pointerId: 3, pointerType: "pen", clientX: 440, clientY: 105 });
assert(telemetry.strokes.length === 1, "ink stroke should commit");
assert(telemetry.strokes[0].points.length === 4, "ink stroke should honor limits.maxStrokePoints");
assert(telemetry.strokes[0].targetItem?.id === "img-1", "ink stroke should pass pickTarget result");
assert(telemetry.strokes[0].pointerType === "pen", "ink stroke should preserve pointerType");
ctrl.setTool("select");

// 5. Multi-handle resize (8 handles, Shift aspect lock on image, nw origin shift).
ctrl.setSelected(["img-1"]);
const imgTile = container.querySelector<HTMLElement>('[data-stage-item-id="img-1"]');
assert(imgTile, "img-1 did not mount");
assert(imgTile.querySelectorAll("[data-stage-resize-handle]").length === 8, "image should render 8 resize handles");
const nwHandle = imgTile.querySelector<HTMLElement>('[data-stage-resize-handle="nw"]');
assert(nwHandle, "nw handle missing");
await dispatchPointer(nwHandle, "pointerdown", { pointerId: 4, button: 0, buttons: 1, clientX: 360, clientY: 40 });
await dispatchPointer(viewport, "pointermove", { pointerId: 4, buttons: 1, shiftKey: true, clientX: 320, clientY: 38 });
await dispatchPointer(viewport, "pointerup", { pointerId: 4, shiftKey: true, clientX: 320, clientY: 38 });
assert(telemetry.resizes.length === 1, "nw resize should commit");
assert(Math.abs(telemetry.resizes[0].width - 200) < 0.1 && Math.abs(telemetry.resizes[0].height - 100) < 0.1, "Shift aspect-locked nw resize failed");
assert(Math.abs(telemetry.resizes[0].x - 320) < 0.1 && Math.abs(telemetry.resizes[0].y - 20) < 0.1, "nw resize should shift origin");

// 6. Stroke-only ink & arrow hit-testing at zoom: 2 (thick stroke + empty interior + 6px near-miss slop).
ctrl.setCamera({ x: 0, y: 0, zoom: 2 });
ctrl.setSelected([]);
// Note: img-1 now spans x:[320..520], y:[20..120]; ink-1 spans x:[360..520], y:[40..200] diagonal (360,40)->(520,200).
// Empty diagonal interior of ink-1 at canvas (370, 110) -> client (740, 220): falls through to img-1.
await dispatchPointer(imgTile, "pointerdown", { pointerId: 5, button: 0, buttons: 1, clientX: 740, clientY: 220 });
await dispatchPointer(viewport, "pointerup", { pointerId: 5, clientX: 740, clientY: 220 });
assert(ctrl.getSelected().join(",") === "img-1", `empty interior should hit img-1, got ${ctrl.getSelected().join(",")}`);

// Thick ink stroke hit at zoom: 2: canvas (400, 87) is ~4.95 canvas units from diagonal (400, 80) -> inside strokeWidth/2 = 8.
await dispatchPointer(imgTile, "pointerdown", { pointerId: 6, button: 0, buttons: 1, clientX: 800, clientY: 174 });
await dispatchPointer(viewport, "pointerup", { pointerId: 6, clientX: 800, clientY: 174 });
assert(ctrl.getSelected().join(",") === "ink-1", `thick ink hit at zoom 2 failed, got ${ctrl.getSelected().join(",")}`);

// Near-miss slop over empty canvas for arrow-1: diagonal (560,40)->(680,160), shift camera so it's in view.
ctrl.setCamera({ x: -1000, y: 0, zoom: 2 });
ctrl.setSelected([]);
// Canvas (560, 42.5) -> client (120, 85), distance ~1.77 <= 6/2=3 -> hits arrow-1 even over empty viewport.
await dispatchPointer(viewport, "pointerdown", { pointerId: 7, button: 0, buttons: 1, clientX: 120, clientY: 85 });
await dispatchPointer(viewport, "pointerup", { pointerId: 7, clientX: 120, clientY: 85 });
assert(ctrl.getSelected().join(",") === "arrow-1", `arrow near-miss slop failed, got ${ctrl.getSelected().join(",")}`);

// 7. Right-button pan over items + unconditional viewport contextmenu suppression (exempting textarea).
ctrl.setCamera({ x: 0, y: 0, zoom: 1 });
const liveFrameTile = container.querySelector<HTMLElement>('[data-stage-item-id="frame-1"]');
assert(liveFrameTile, "frame-1 should remount when back in viewport");
await dispatchPointer(liveFrameTile, "pointerdown", { pointerId: 8, button: 2, buttons: 2, clientX: 60, clientY: 60 });
await dispatchPointer(viewport, "pointermove", { pointerId: 8, buttons: 2, clientX: 100, clientY: 90 });
await dispatchPointer(viewport, "pointerup", { pointerId: 8, clientX: 100, clientY: 90 });
assert(ctrl.getCamera().x === 40 && ctrl.getCamera().y === 30, "right-button pan over item failed");

const cmViewport = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
viewport.dispatchEvent(cmViewport);
assert(cmViewport.defaultPrevented, "contextmenu on viewport must be prevented when panButtons includes 2");

const cmItem = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
liveFrameTile.dispatchEvent(cmItem);
assert(cmItem.defaultPrevented, "contextmenu on item must be prevented when panButtons includes 2");

const editorTextarea = container.querySelector<HTMLTextAreaElement>('[data-testid="editor-input"]');
assert(editorTextarea, "editor textarea missing");
const cmTextarea = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
editorTextarea.dispatchEvent(cmTextarea);
assert(!cmTextarea.defaultPrevented, "contextmenu inside textarea must stay enabled");

// 8. Off-screen tabStop stays mounted & focusable, while idle far item is culled until focusItem().
ctrl.setCamera({ x: 0, y: 0, zoom: 1 });
const farStopEl = container.querySelector<HTMLElement>('[data-stage-item-id="far-stop"]');
assert(farStopEl && farStopEl.tabIndex === 0, "off-screen tabStop must remain mounted and focusable");
assert(container.querySelector('[data-stage-item-id="far-culled"]') === null, "off-screen idle core item should be culled");
flushSync(() => stageRef.current?.focusItem("far-culled"));
const unculledEl = container.querySelector<HTMLElement>('[data-stage-item-id="far-culled"]');
assert(unculledEl && document.activeElement === unculledEl, "focusItem should un-cull, reveal, and focus far-culled");

// 9. Touch capture transfer from item to viewport (ASTRA-3) + pinch-zoom 2nd-finger cancellation.
ctrl.setCamera({ x: 0, y: 0, zoom: 1 });
ctrl.setSelected(["note-1"]);
const noteTile = container.querySelector<HTMLElement>('[data-stage-item-id="note-1"]');
assert(noteTile, "note-1 did not mount");
const movesBeforeTouchDrag = telemetry.moves.length;
await dispatchPointer(noteTile, "pointerdown", { pointerId: 19, pointerType: "touch", button: 0, clientX: 80, clientY: 90 });
await dispatchPointer(viewport, "pointermove", { pointerId: 19, pointerType: "touch", clientX: 110, clientY: 105 });
assert(
  viewportCapturedPointers.has(19),
  "viewport should own pointer capture after touch drag crosses threshold"
);
await dispatchPointer(viewport, "pointerup", { pointerId: 19, pointerType: "touch", clientX: 110, clientY: 105 });
assert(
  telemetry.moves.length === movesBeforeTouchDrag + 1,
  "touch capture transfer from item to viewport must not cancel drag"
);

// Genuine viewport capture loss cancels the active touch drag without committing.
const movesBeforeLostCapture = telemetry.moves.length;
await dispatchPointer(noteTile, "pointerdown", { pointerId: 18, pointerType: "touch", button: 0, clientX: 110, clientY: 105 });
await dispatchPointer(viewport, "pointermove", { pointerId: 18, pointerType: "touch", clientX: 150, clientY: 105 });
viewport.releasePointerCapture(18);
await tick();
await dispatchPointer(viewport, "pointerup", { pointerId: 18, pointerType: "touch", clientX: 150, clientY: 105 });
assert(
  telemetry.moves.length === movesBeforeLostCapture,
  "genuine viewport lostpointercapture must cancel drag without committing"
);

const movesBeforePinch = telemetry.moves.length;
await dispatchPointer(noteTile, "pointerdown", { pointerId: 20, pointerType: "touch", button: 0, clientX: 80, clientY: 90 });
await dispatchPointer(viewport, "pointermove", { pointerId: 20, pointerType: "touch", clientX: 110, clientY: 90 });
await dispatchPointer(viewport, "pointerdown", { pointerId: 21, pointerType: "touch", button: 0, clientX: 210, clientY: 90 });
assert(telemetry.dragUpdates.at(-1)?.phase === "cancel", "2nd finger must cancel active drag");
await dispatchPointer(viewport, "pointermove", { pointerId: 21, pointerType: "touch", clientX: 310, clientY: 90 });
assert(Math.abs(ctrl.getCamera().zoom - 2) < 0.05, `pinch spread should double zoom, got ${ctrl.getCamera().zoom}`);
await dispatchPointer(viewport, "pointerup", { pointerId: 21, pointerType: "touch", clientX: 310, clientY: 90 });
await dispatchPointer(viewport, "pointerup", { pointerId: 20, pointerType: "touch", clientX: 110, clientY: 90 });
assert(telemetry.moves.length === movesBeforePinch, "2nd-finger cancelled drag must not commit");

// 10. Keyboard focus + zero duplicate shortcut firing.
ctrl.setCamera({ x: 0, y: 0, zoom: 1 });
ctrl.setTabStop(undefined);
ctrl.setSelected([]);
viewport.focus();
await dispatchKey(viewport, "keydown", { key: " ", code: "Space" });
assert(viewport.hasAttribute("data-space-pan"), "Space on viewport should enable Space-pan");
await dispatchKey(viewport, "keyup", { key: " ", code: "Space" });
assert(!viewport.hasAttribute("data-space-pan"), "Space keyup should end Space-pan");

noteTile.focus();
await dispatchKey(noteTile, "keydown", { key: " ", code: "Space" });
assert(!viewport.hasAttribute("data-space-pan") && ctrl.getSelected().includes("note-1"), "Space on focused item should toggle selection without Space-pan");

// Escape during drag cancels without firing onEscapeIdle.
const escapedBefore = telemetry.escapedIdle;
await dispatchPointer(noteTile, "pointerdown", { pointerId: 30, button: 0, buttons: 1, clientX: 80, clientY: 90 });
await dispatchPointer(viewport, "pointermove", { pointerId: 30, buttons: 1, clientX: 130, clientY: 90 });
await dispatchKey(viewport, "keydown", { key: "Escape" });
assert(telemetry.escapedIdle === escapedBefore, "Escape during active drag must not fire onEscapeIdle");

// Disabling host-owned bindings prevents duplicate firing.
ctrl.setFullBindings(false);
const actBefore = telemetry.activated.length;
const delBefore = telemetry.deleted;
const histBefore = telemetry.history.length;
await dispatchKey(noteTile, "keydown", { key: "Enter" });
await dispatchKey(noteTile, "keydown", { key: "Delete" });
await dispatchKey(noteTile, "keydown", { key: "z", metaKey: true });
await dispatchKey(noteTile, "keydown", { key: "Escape" });
assert(
  telemetry.activated.length === actBefore &&
    telemetry.deleted === delBefore &&
    telemetry.history.length === histBefore &&
    telemetry.escapedIdle === escapedBefore,
  "disabled keyboard bindings must not fire"
);

root.unmount();
document.body.dataset.ready = "true";
}

void runChecks(ctrl, stageRoot, viewport).catch((error) => {
  // Surface async assertion errors as uncaught exceptions so browserSmoke fails immediately.
  setTimeout(() => {
    throw error;
  }, 0);
});
