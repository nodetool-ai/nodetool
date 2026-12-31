/**
 * drawingUtils.ts
 *
 * Barrel re-export for the drawing algorithms consumers reach through this
 * path. Implementations live in focused modules under `painting/`,
 * `rendering/`, and `tools/`. Everything not listed here is imported from
 * its own module.
 */

// ─── Re-exports from painting modules ────────────────────────────────────────

export {
  strokePressureMultiplier,
  paintPressureForEngine,
  drawBrushStroke,
  drawEraserStroke,
  drawPencilStroke
} from "./painting/strokeRendering.js";
export type { StrokeStampState } from "./painting/strokeRendering.js";

export { drawBlurStroke } from "./painting/blurRendering.js";

export { drawCloneStampStroke } from "./painting/cloneRendering.js";

// ─── Re-exports from rendering modules ───────────────────────────────────────

export {
  checkerboardDocumentCellPx,
  drawCheckerboard,
  PIXEL_GRID_MIN_ZOOM,
  PIXEL_GRID_FULL_OPACITY_ZOOM,
  PENCIL_PIXEL_CURSOR_MIN_ZOOM,
  drawPixelGrid
} from "./rendering/canvasUtils.js";
export type {
  DirtyRectTracker,
  BlurTempCanvases
} from "./rendering/canvasUtils.js";
