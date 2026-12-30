/**
 * painting/ — barrel export for the transform-aware paint session model.
 */

// ── Core session ────────────────────────────────────────────────────────────
export { PaintSession } from "./PaintSession.js";

// ── Engine interface & types ────────────────────────────────────────────────
export type {
  PaintEngine,
  EngineCompositeOp,
  StrokeBufferMode
} from "./PaintEngine.js";

// ── Concrete engines ────────────────────────────────────────────────────────
export { BrushEngine } from "./BrushEngine.js";
export { PencilEngine } from "./PencilEngine.js";
export { EraserEngine } from "./EraserEngine.js";

// ── Shared stabiliser ───────────────────────────────────────────────────────
export { StabilizerBuffer } from "./StabilizerBuffer.js";
export { StrokeAssist } from "./StrokeAssist.js";

// ── Coordinate mapping ─────────────────────────────────────────────────────
export { CoordinateMapper } from "./CoordinateMapper.js";

// ── Document sampling / hit-testing ────────────────────────────────────────
export {
  sampleCompositeColor,
  hitTestLayerAtDocPoint
} from "./sampleDocument.js";

// ── Alpha-lock save/restore ────────────────────────────────────────────────
export {
  captureAlphaSnapshot,
  restoreAlphaFromSnapshot
} from "./alphaLock.js";

// ── Helper-tool session (clone stamp, blur, etc.) ──────────────────────────
export { HelperToolSession } from "./HelperToolSession.js";
export type {
  HelperSetupInfo,
  HelperDrawInfo
} from "./HelperToolSession.js";

// ── Transform preview contract ─────────────────────────────────────────────
export {
  mergeTransformPreview,
  applyTransformPreviews,
  createMovePreview,
  isCompleteTransform
} from "./transformPreview.js";
