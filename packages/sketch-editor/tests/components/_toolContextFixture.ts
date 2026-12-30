// @vitest-environment jsdom
import { testSketch } from "../instance.js";
/**
 * Shared `ToolContext` fixture for the sketch tool suites.
 *
 * The fixture wires up every capability a suite might exercise rather than the
 * minimum each one needs, so a suite that starts driving the gizmo or reading
 * layer pixels does not have to fork the factory again.
 */

import { stub } from "../doubles.js";
import type { ToolContext } from "../../src/components/tools/types.js";
import { createDefaultDocument } from "../../src/components/types/index.js";

const CANVAS_SIZE = 64;
const CONTAINER_WIDTH = 800;
const CONTAINER_HEIGHT = 600;

function makeContainer(): HTMLDivElement {
  const container = window.document.createElement("div");
  container.getBoundingClientRect = (): DOMRect =>
    new DOMRect(0, 0, CONTAINER_WIDTH, CONTAINER_HEIGHT);
  return container;
}

/** Invokes the callback, so the gizmo drawing code under test actually runs. */
function makeGizmoDrawer(): ToolContext["drawGizmo"] {
  return vi.fn((cb) => {
    const gc = stub<CanvasRenderingContext2D>({
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      scale: vi.fn(),
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      strokeRect: vi.fn(),
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      arc: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      setLineDash: vi.fn(),
      set strokeStyle(_: string) {
        /* noop */
      },
      set fillStyle(_: string) {
        /* noop */
      },
      set lineWidth(_: number) {
        /* noop */
      },
      set lineDashOffset(_: number) {
        /* noop */
      }
    });
    cb(gc, 1, CONTAINER_WIDTH, CONTAINER_HEIGHT);
  });
}

/**
 * `getOrCreateLayerCanvas` is memoized through `layerCanvasesRef`, matching
 * production: pixels and raster-bounds tags written during a stroke are still
 * there when the stroke commits.
 */
export function makeToolContext(overrides?: Partial<ToolContext>): ToolContext {
  const doc = createDefaultDocument(CANVAS_SIZE, CANVAS_SIZE);
  const layerCanvases = new Map<string, HTMLCanvasElement>();
  const getOrCreateLayerCanvas = (layerId: string): HTMLCanvasElement => {
    const existing = layerCanvases.get(layerId);
    if (existing) {
      return existing;
    }
    const canvas = window.document.createElement("canvas");
    canvas.width = CANVAS_SIZE;
    canvas.height = CANVAS_SIZE;
    layerCanvases.set(layerId, canvas);
    return canvas;
  };
  getOrCreateLayerCanvas(doc.layers[0].id);

  return {
    leash: testSketch.leash,
    doc,
    activeTool: "brush",
    zoom: 1,
    pan: { x: 0, y: 0 },
    mirrorX: false,
    mirrorY: false,
    symmetryMode: "off",
    symmetryRays: 6,
    selection: null,
    displayCanvasRef: { current: null },
    overlayCanvasRef: { current: null },
    gizmoCanvasRef: { current: null },
    cursorCanvasRef: { current: null },
    containerRef: { current: makeContainer() },
    layerCanvasesRef: { current: layerCanvases },
    mousePositionRef: { current: { x: 0, y: 0 } },
    activeStrokeRef: { current: null },
    getOrCreateLayerCanvas: vi.fn(getOrCreateLayerCanvas),
    redraw: vi.fn(),
    redrawDirty: vi.fn(),
    requestRedraw: vi.fn(),
    requestDirtyRedraw: vi.fn(),
    clearOverlay: vi.fn(),
    drawSelectionOverlay: vi.fn(),
    drawOverlayShape: vi.fn(),
    drawOverlayGradient: vi.fn(),
    drawOverlayCrop: vi.fn(),
    drawOverlayLassoPreview: vi.fn(),
    drawOverlaySelection: vi.fn(),
    drawCursor: vi.fn(),
    clearGizmo: vi.fn(),
    drawGizmo: makeGizmoDrawer(),
    onZoomChange: vi.fn(),
    onPanChange: vi.fn(),
    onStrokeStart: vi.fn(),
    onStrokeEnd: vi.fn(),
    onLayerTransformChange: vi.fn(),
    setLayerTransformPreview: vi.fn(),
    clearLayerTransformPreview: vi.fn(),
    onLayerContentBoundsChange: vi.fn(),
    onBrushSizeChange: vi.fn(),
    onContextMenu: vi.fn(),
    onCropComplete: vi.fn(),
    onEyedropperPick: vi.fn(),
    onSelectionChange: vi.fn(),
    onAutoPickLayer: vi.fn(),
    screenToCanvas: vi.fn((x: number, y: number) => ({ x, y })),
    shiftHeldRef: { current: false },
    altHeldRef: { current: false },
    withMirror: vi.fn((ctx, drawFn, from, to) => {
      drawFn(from, to, ctx, 0);
    }),
    ...overrides
  };
}

// Every file under __tests__/ is a suite (see vi.config.ts `testRegex`).
describe("tool context fixture sanity", () => {
  it("returns a stable canvas per layer id", () => {
    const ctx = makeToolContext();
    const layerId = ctx.doc.layers[0].id;
    expect(ctx.getOrCreateLayerCanvas(layerId)).toBe(
      ctx.getOrCreateLayerCanvas(layerId)
    );
    expect(ctx.layerCanvasesRef.current.get(layerId)).toBeDefined();
  });

  it("reports an 800x600 container", () => {
    const rect = makeToolContext().containerRef.current?.getBoundingClientRect();
    expect(rect?.width).toBe(CONTAINER_WIDTH);
    expect(rect?.height).toBe(CONTAINER_HEIGHT);
  });
});
