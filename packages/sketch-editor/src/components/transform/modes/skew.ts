/**
 * Skew mode — edge drags shear the layer while keeping opposite edges parallel.
 *
 * Corner drags in skew mode fall back to standard scale (matches the pre-
 * registry behavior where `computeGestureTransform` only routed edge handles
 * into `computeSkewTransform`).
 */

import {
  isEdgeHandle,
  type TransformHandle
} from "../../tools/transform/handleGeometry.js";
import {
  computeScaleTransform,
  computeSkewTransform
} from "../../tools/transform/computeTransform.js";
import type { ModeDragInput, TransformModeHandler } from "./types.js";

const VISIBLE_HANDLES: readonly TransformHandle[] = [
  "top",
  "bottom",
  "left",
  "right"
];

export const SkewMode: TransformModeHandler = {
  id: "skew",
  label: "Skew",
  // Internal-only: produced by Ctrl/Cmd+edge promotion from scale mode.
  // Not exposed as its own toolbar mode (Affinity parity).
  visibleInToolbar: false,
  visibleHandles: VISIBLE_HANDLES,
  supportsRotate: false,
  supportsPivot: false,
  rendersAsQuad: true,
  applyDrag(input: ModeDragInput) {
    if (isEdgeHandle(input.handle)) {
      return computeSkewTransform(
        input.dragStartCorners,
        input.handle,
        input.dragStart,
        input.cursor,
        input.rasterBounds,
        input.dragStartTransform
      );
    }
    return computeScaleTransform(
      input.dragStartTransform,
      input.dragStart,
      input.cursor,
      input.center,
      input.rasterBounds,
      input.handle,
      input.modifiers.shift,
      input.modifiers.alt
    );
  }
};
