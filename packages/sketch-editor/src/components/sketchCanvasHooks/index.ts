/**
 * Canvas module barrel export
 *
 * Focused hooks extracted from the monolithic SketchCanvas component.
 */

export { useCompositing } from "./useCompositing.js";
export type { UseCompositingResult } from "./useCompositing.js";

export { useRuntimeBootstrap } from "./useRuntimeBootstrap.js";

export { useTransformPreviewComposite } from "./useTransformPreviewComposite.js";

export { useRedrawScheduler } from "./useRedrawScheduler.js";

export { useLayerHydration } from "./useLayerHydration.js";

export { useCanvasImperativeHandle } from "./useCanvasImperativeHandle.js";

export {
  useOverlayRenderer,
  selectionAntCanvasMarginCssPx
} from "./useOverlayRenderer.js";
export type { UseOverlayRendererResult } from "./useOverlayRenderer.js";

export { usePointerHandlers } from "./usePointerHandlers.js";
export type { UsePointerHandlersParams, UsePointerHandlersResult } from "./usePointerHandlers.js";

export {
  useCanvasTouchGestures,
  computePinchStep
} from "./useCanvasTouchGestures.js";

export { useTransformPreviewBridge } from "./useTransformPreviewBridge.js";

export { useCanvasOrchestration } from "./useCanvasOrchestration.js";

export { DisplayFrameCoordinator } from "./DisplayFrameCoordinator.js";
export type { RedrawReason } from "./DisplayFrameCoordinator.js";

// Re-export ActiveStrokeInfo from its canonical home in the rendering module.
export type { ActiveStrokeInfo } from "../rendering/index.js";
