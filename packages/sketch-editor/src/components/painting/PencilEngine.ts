/**
 * PencilEngine — PaintEngine adapter for the existing pencil stroke utility.
 *
 * Wraps `drawPencilStroke` from drawingUtils. The pencil has no stabilizer,
 * uses per-branch distance-based stamping (like the brush) so stroke density
 * depends on path length, not pointer event rate.  Uses a stroke buffer so
 * feathered selection masks are properly applied at commit time.
 */

import type { Point, PencilSettings } from "../types/index.js";
import { resolveStrokeAssistSettings } from "../types/index.js";
import type {
  PaintEngine,
  EngineCompositeOp,
  StrokeBufferMode,
  EngineAssistMode
} from "./PaintEngine.js";
import {
  drawPencilStroke as drawPencilStrokeUtil,
  type StrokeStampState
} from "../drawingUtils.js";
import type { DirtyRectBox } from "../rendering/canvasUtils.js";
import { StrokeDirtyRegion } from "./StrokeDirtyRegion.js";
import { StrokeAssist } from "./StrokeAssist.js";

export class PencilEngine implements PaintEngine {
  readonly engineId = "pencil";
  readonly compositeOp: EngineCompositeOp = "source-over";
  readonly bufferMode: StrokeBufferMode = "buffered";
  // Always true: stabilize() at minimum snaps to pixel centres, and may also
  // smooth when settings.stabilizer > 0.  PaintSession uses lastSmoothedPoint
  // as "from", which keeps segments connected at the snapped coordinates.
  readonly hasStabilizer = true;
  readonly dabOnDown = true;

  private settings: PencilSettings;
  private dirty = new StrokeDirtyRegion();
  private stampStates: Map<number, StrokeStampState> = new Map();
  private assist = new StrokeAssist();

  constructor(settings: PencilSettings) {
    this.settings = settings;
  }

  updateSettings(settings: PencilSettings): void {
    this.settings = settings;
  }

  beginStroke(): void {
    this.dirty.reset();
    this.stampStates.clear();
    this.assist.reset();
  }

  stabilize(raw: Point): Point {
    // Apply stroke assist, then snap to the pixel that CONTAINS the pointer
    // (floor), not the nearest grid intersection (round). round biases ink by
    // up to half a pixel right/down vs the cursor; floor matches `dabAt`'s
    // own `round(x - 0.5)` formula and the visual "pixel under cursor".
    const smoothed = this.assist.apply(
      raw,
      resolveStrokeAssistSettings(
        this.settings.stabilizer,
        this.settings.strokeAssist
      )
    );
    return { x: Math.floor(smoothed.x), y: Math.floor(smoothed.y) };
  }

  evaluate(
    from: Point,
    to: Point,
    ctx: CanvasRenderingContext2D,
    pressure: number | undefined,
    branchIdx: number
  ): void {
    // `from`/`to` already come from `stabilize` (floor-snapped) when called
    // by PaintSession; floor again to be safe for any direct callers.
    const snappedFrom = { x: Math.floor(from.x), y: Math.floor(from.y) };
    const snappedTo = { x: Math.floor(to.x), y: Math.floor(to.y) };
    let stampState = this.stampStates.get(branchIdx);
    if (!stampState) {
      stampState = { hasStamped: false, distanceToNextDab: 0 };
      this.stampStates.set(branchIdx, stampState);
    }
    this.dirty.track((tracker) =>
      drawPencilStrokeUtil(
        snappedFrom,
        snappedTo,
        this.settings,
        ctx,
        pressure,
        tracker,
        stampState
      )
    );
  }

  getDirtyRect(): DirtyRectBox | null {
    return this.dirty.strokeRect;
  }

  takeFrameDirtyRect(): DirtyRectBox | null {
    return this.dirty.takeFrameRect();
  }

  getAssistMode(): EngineAssistMode {
    return resolveStrokeAssistSettings(
      this.settings.stabilizer,
      this.settings.strokeAssist
    ).mode;
  }
}
