import type { SketchStoreApi } from "../state/useSketchStore.js";
/**
 * Snapping shared by the tools: collects the lines a drag can snap to from
 * the live editor state, converts the screen-space threshold to document
 * pixels, and publishes the lines a drag snapped to so the guides overlay
 * draws them as smart guides.
 */

import type { ToolContext } from "../tools/types.js";
import { isLayerCompositeVisible } from "../types/index.js";
import {
  getVisualBounds,
  computeTransformedExtents
} from "../transform/geometry/layerGeometry.js";
import type { Point } from "../types/index.js";
import {
  SNAP_THRESHOLD_SCREEN_PX,
  buildSnapTargets,
  snapMoveDelta,
  snapPoint,
  type SnapLines,
  type SnapRect,
  type SnapTargets
} from "./moveSnap.js";

/** Whether snapping is switched on (View menu, Ctrl+Shift+;). */
export function isSnapEnabled(editor: SketchStoreApi): boolean {
  return editor.getState().snapEnabled;
}

/** The snap distance in document pixels at the current zoom. */
export function snapThreshold(zoom: number): number {
  return SNAP_THRESHOLD_SCREEN_PX / Math.max(zoom, 1e-6);
}

/** A layer's visible extents in document space, or null for groups. */
export function layerExtents(ctx: ToolContext, layerId: string): SnapRect | null {
  const { doc } = ctx;
  const layer = doc.layers.find((l) => l.id === layerId);
  if (!layer || layer.type === "group") {
    return null;
  }
  const canvas = ctx.layerCanvasesRef.current.get(layerId);
  return computeTransformedExtents(
    layer.transform,
    getVisualBounds(layer, canvas, doc.canvas)
  );
}

/**
 * Target lines: canvas edges and center, visible guides, and the edges and
 * centers of visible layers other than `excludeLayerIds`. Read once when a
 * drag starts, not on every pointer move.
 */
export function collectSnapTargets(
  editor: SketchStoreApi,
  ctx: ToolContext,
  excludeLayerIds: ReadonlySet<string>
): SnapTargets {
  const { doc } = ctx;
  const { isolatedLayerId, guidesVisible } = editor.getState();
  const others: SnapRect[] = [];
  for (const layer of doc.layers) {
    if (
      excludeLayerIds.has(layer.id) ||
      layer.type === "group" ||
      layer.type === "mask" ||
      !isLayerCompositeVisible(doc.layers, layer, isolatedLayerId)
    ) {
      continue;
    }
    const r = layerExtents(ctx, layer.id);
    if (r) {
      others.push(r);
    }
  }
  return buildSnapTargets(
    doc.canvas,
    guidesVisible ? (doc.guides ?? []) : [],
    others
  );
}

/** Show the lines a drag snapped to, or clear them with `null`. */
export function showSnapLines(editor: SketchStoreApi, lines: SnapLines | null): void {
  editor.getState().setActiveSnapLines(lines);
}

/**
 * Snapping for one drag: a drawn rectangle's corners, a dragged handle's
 * edges, or a moved rectangle. Shows the lines the drag lands on. Targets
 * are read on `begin`, and every method is a no-op while snapping is off.
 */
export class DragSnapSession {
  constructor(private readonly editor: SketchStoreApi) {}

  private targets: SnapTargets | null = null;
  private lastLines: SnapLines | null = null;

  begin(ctx: ToolContext, excludeLayerIds: ReadonlySet<string> = new Set()): void {
    this.targets = isSnapEnabled(this.editor) ? collectSnapTargets(this.editor, ctx, excludeLayerIds) : null;
  }

  /** Snap a point on both axes. */
  snap(ctx: ToolContext, point: Point): Point {
    if (!this.targets) {
      return point;
    }
    const snapped = snapPoint(point, this.targets, snapThreshold(ctx.zoom));
    this.lastLines = snapped.lines;
    showSnapLines(this.editor, snapped.lines);
    return { x: snapped.x, y: snapped.y };
  }

  /**
   * Keep only the lines from the last `snap` that one of `points` still lies
   * on. A constraint applied after snapping (Shift square, Shift angle) can
   * move the drawn corner off the line it snapped to, and the guide must not
   * show a line the shape does not end on.
   */
  keepLinesThrough(points: readonly Point[]): void {
    const lines = this.lastLines;
    if (!this.targets || !lines) {
      return;
    }
    const onLine = (line: number | null, axis: "x" | "y"): number | null =>
      line !== null && points.some((p) => Math.abs(p[axis] - line) < 1e-6) ? line : null;
    showSnapLines(this.editor, { x: onLine(lines.x, "x"), y: onLine(lines.y, "y") });
  }

  /** Snap the edges a handle moves. A `null` axis is left alone. */
  snapEdges(
    ctx: ToolContext,
    x: number | null,
    y: number | null
  ): { x: number | null; y: number | null } {
    if (!this.targets) {
      return { x, y };
    }
    const snapped = snapPoint({ x: x ?? 0, y: y ?? 0 }, this.targets, snapThreshold(ctx.zoom));
    const lines = {
      x: x === null ? null : snapped.lines.x,
      y: y === null ? null : snapped.lines.y
    };
    showSnapLines(this.editor, lines);
    return { x: x === null ? null : snapped.x, y: y === null ? null : snapped.y };
  }

  /** Snap a moved rectangle's edges and center, adjusting the drag delta. */
  snapRectDelta(
    ctx: ToolContext,
    rect: SnapRect,
    dx: number,
    dy: number
  ): { dx: number; dy: number } {
    if (!this.targets) {
      return { dx, dy };
    }
    const snapped = snapMoveDelta(rect, dx, dy, this.targets, snapThreshold(ctx.zoom));
    showSnapLines(this.editor, { x: snapped.snappedX, y: snapped.snappedY });
    return { dx: snapped.dx, dy: snapped.dy };
  }

  end(): void {
    if (this.targets) {
      showSnapLines(this.editor, null);
    }
    this.targets = null;
    this.lastLines = null;
  }
}
