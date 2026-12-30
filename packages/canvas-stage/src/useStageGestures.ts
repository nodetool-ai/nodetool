/**
 * Composite pointer gesture coordinator combining commit settlement,
 * lifecycle/window cleanup, and pointer down/move/finish handlers.
 */

import {
  type Dispatch,
  type MouseEvent,
  type MutableRefObject,
  type PointerEvent,
  type RefObject,
  type SetStateAction,
  useCallback
} from "react";
import type { Camera } from "@nodetool-ai/canvas-core/camera";
import type { CanvasDrag, CanvasPoint, CanvasPositions } from "@nodetool-ai/canvas-core/gestures";
import { computeStageDragPositions } from "./geometry.js";
import type { CameraChangeMeta, StageItem } from "./types.js";
import type {
  PreviewState,
  StageCameraRefs,
  StageMutableRefs
} from "./stageGestureTypes.js";
import { useStageCommitSettlement } from "./useStageCommitSettlement.js";
import { useStageGestureLifecycle } from "./useStageGestureLifecycle.js";
import { useStagePointerDown } from "./useStagePointerDown.js";
import { useStagePointerFinish } from "./useStagePointerFinish.js";
import { useStagePointerMove } from "./useStagePointerMove.js";

export interface UseStageGesturesOptions {
  readonly refs: StageMutableRefs;
  readonly cameraRefs: StageCameraRefs;
  readonly autoHeightByIdRef: MutableRefObject<Map<string, HTMLElement>>;
  readonly previewSvgRef: RefObject<SVGSVGElement | null>;
  readonly inkPathRef: RefObject<SVGPathElement | null>;
  readonly arrowLineRef: RefObject<SVGLineElement | null>;
  readonly marqueeRef: RefObject<HTMLDivElement | null>;
  readonly visibleBaseItems: readonly StageItem[];
  readonly panButtons: readonly number[];
  readonly spacePanActive: boolean;
  readonly screenToCanvas: (clientPoint: CanvasPoint) => CanvasPoint;
  readonly canvasToScreen: (canvasPoint: CanvasPoint) => CanvasPoint;
  readonly applyCamera: (next: Camera, meta: CameraChangeMeta) => void;
  readonly cancelCameraAnimation: () => boolean;
  readonly endWheelGesture: (emitEnd: boolean) => void;
  readonly setPreview: Dispatch<SetStateAction<PreviewState>>;
}

export interface UseStageGesturesResult {
  readonly isPanning: boolean;
  readonly isInteracting: boolean;
  readonly cancelGesture: () => boolean;
  readonly isGestureActive: () => boolean;
  readonly handlePointerDown: (event: PointerEvent<HTMLDivElement>) => void;
  readonly handlePointerMove: (event: PointerEvent<HTMLDivElement>) => void;
  readonly handlePointerUp: (event: PointerEvent<HTMLDivElement>) => void;
  readonly handlePointerCancel: (event: PointerEvent<HTMLDivElement>) => void;
  readonly handleLostPointerCapture: (event: PointerEvent<HTMLDivElement>) => void;
  readonly handlePointerLeave: (event: PointerEvent<HTMLDivElement>) => void;
  readonly handleDoubleClick: (event: MouseEvent<HTMLDivElement>) => void;
  readonly handleContextMenu: (event: MouseEvent<HTMLDivElement>) => void;
}

export function useStageGestures(options: UseStageGesturesOptions): UseStageGesturesResult {
  const {
    refs,
    cameraRefs,
    autoHeightByIdRef,
    previewSvgRef,
    inkPathRef,
    arrowLineRef,
    marqueeRef,
    visibleBaseItems,
    panButtons,
    spacePanActive,
    screenToCanvas,
    canvasToScreen,
    applyCamera,
    cancelCameraAnimation,
    endWheelGesture,
    setPreview
  } = options;

  const {
    clearRefPreviews,
    invalidateSettling,
    settleCommit,
    updateInkSvg,
    updateArrowSvg,
    updateMarqueeElement
  } = useStageCommitSettlement({
    refs,
    previewSvgRef,
    inkPathRef,
    arrowLineRef,
    marqueeRef,
    setPreview
  });

  const {
    isPanning,
    setIsPanning,
    isInteracting,
    setIsInteracting,
    capturePointer,
    buildToolContext,
    invokeCustomCancel,
    releaseContact,
    abortActiveGesture,
    cancelGesture,
    isGestureActive
  } = useStageGestureLifecycle({
    refs,
    cameraRefs,
    screenToCanvas,
    canvasToScreen,
    endWheelGesture,
    clearRefPreviews,
    setPreview
  });

  const computeDragPositions = useCallback(
    (drag: CanvasDrag, movingIds: readonly string[], delta: CanvasPoint): CanvasPositions =>
      computeStageDragPositions(drag, movingIds, delta, refs.portRef.current.limits),
    [refs]
  );

  const resolveItemsWithPositions = useCallback(
    (positions: Readonly<CanvasPositions>): StageItem[] =>
      visibleBaseItems.map((item) => {
        if (Object.hasOwn(positions, item.id)) {
          const pos = positions[item.id];
          return { ...item, x: pos.x, y: pos.y };
        }
        return item;
      }),
    [visibleBaseItems]
  );

  const handlePointerDown = useStagePointerDown({
    refs,
    cameraRefs,
    visibleBaseItems,
    panButtons,
    spacePanActive,
    screenToCanvas,
    cancelCameraAnimation,
    endWheelGesture,
    capturePointer,
    abortActiveGesture,
    invalidateSettling,
    buildToolContext,
    updateInkSvg,
    updateArrowSvg,
    setIsPanning,
    setIsInteracting
  });

  const handlePointerMove = useStagePointerMove({
    refs,
    cameraRefs,
    visibleBaseItems,
    screenToCanvas,
    applyCamera,
    capturePointer,
    buildToolContext,
    computeDragPositions,
    resolveItemsWithPositions,
    updateInkSvg,
    updateArrowSvg,
    updateMarqueeElement,
    setPreview,
    setIsPanning,
    setIsInteracting
  });

  const {
    handlePointerUp,
    handlePointerCancel,
    handleLostPointerCapture,
    handlePointerLeave,
    handleDoubleClick,
    handleContextMenu
  } = useStagePointerFinish({
    refs,
    cameraRefs,
    autoHeightByIdRef,
    panButtons,
    screenToCanvas,
    canvasToScreen,
    buildToolContext,
    invokeCustomCancel,
    releaseContact,
    computeDragPositions,
    resolveItemsWithPositions,
    clearRefPreviews,
    settleCommit,
    updateInkSvg,
    updateArrowSvg,
    setPreview,
    setIsPanning,
    setIsInteracting
  });

  return {
    isPanning,
    isInteracting,
    cancelGesture,
    isGestureActive,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    handlePointerCancel,
    handleLostPointerCapture,
    handlePointerLeave,
    handleDoubleClick,
    handleContextMenu
  };
}
