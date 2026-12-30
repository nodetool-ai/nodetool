/**
 * Pointer capture, tool context construction, contact/pinch release,
 * active-gesture cancellation, and window-level uncaptured pointer cleanup.
 */

import { type Dispatch, type SetStateAction, useCallback, useEffect, useState } from "react";
import type { CanvasPoint } from "@nodetool-ai/canvas-core/gestures";
import { hitTestStageItems } from "./geometry.js";
import { isInsideViewport } from "./interactive.js";
import type { StageToolContext } from "./types.js";
import {
  type ActiveGesture,
  contactPair,
  IDLE_PREVIEW,
  type PreviewState,
  sameStringList,
  type StageCameraRefs,
  type StageMutableRefs
} from "./stageGestureTypes.js";

export type ReleaseContactOutcome =
  | "ignored"
  | "pinch-rebased"
  | "pinch-ended"
  | "contact-removed";

export interface UseStageGestureLifecycleOptions {
  readonly refs: StageMutableRefs;
  readonly cameraRefs: StageCameraRefs;
  readonly screenToCanvas: (clientPoint: CanvasPoint) => CanvasPoint;
  readonly canvasToScreen: (canvasPoint: CanvasPoint) => CanvasPoint;
  readonly endWheelGesture: (emitEnd: boolean) => void;
  readonly clearRefPreviews: () => void;
  readonly setPreview: Dispatch<SetStateAction<PreviewState>>;
}

export interface UseStageGestureLifecycleResult {
  readonly isPanning: boolean;
  readonly setIsPanning: Dispatch<SetStateAction<boolean>>;
  readonly isInteracting: boolean;
  readonly setIsInteracting: Dispatch<SetStateAction<boolean>>;
  readonly capturePointer: (viewportEl: HTMLElement | null, pointerId: number) => void;
  readonly buildToolContext: () => StageToolContext;
  readonly invokeCustomCancel: (active: Extract<ActiveGesture, { kind: "custom" }>) => void;
  readonly releaseContact: (pointerId: number) => ReleaseContactOutcome;
  readonly abortActiveGesture: (clearContacts: boolean) => void;
  readonly cancelGesture: () => boolean;
  readonly isGestureActive: () => boolean;
}

export function useStageGestureLifecycle(
  options: UseStageGestureLifecycleOptions
): UseStageGestureLifecycleResult {
  const {
    refs,
    cameraRefs,
    screenToCanvas,
    canvasToScreen,
    endWheelGesture,
    clearRefPreviews,
    setPreview
  } = options;

  const [isPanning, setIsPanning] = useState(false);
  const [isInteracting, setIsInteracting] = useState(false);

  const capturePointer = useCallback(
    (viewportEl: HTMLElement | null, pointerId: number) => {
      if (!viewportEl) {
        return;
      }
      try {
        viewportEl.setPointerCapture?.(pointerId);
        refs.capturedPointersRef.current.add(pointerId);
      } catch {
        // Synthetic or already-ended pointers cannot acquire native capture.
      }
    },
    [refs]
  );

  const buildToolContext = useCallback((): StageToolContext => {
    return {
      camera: cameraRefs.cameraRef.current,
      size: cameraRefs.sizeRef.current,
      items: refs.resolvedItemsRef.current,
      absoluteRects: refs.resolvedAbsRectsRef.current,
      selectedIds: refs.portRef.current.selectedIds,
      editable: refs.portRef.current.editable,
      screenToCanvas,
      canvasToScreen,
      hitTestItem: (target, canvasPoint) =>
        hitTestStageItems({
          target,
          viewportEl: refs.viewportRef.current,
          canvasPoint,
          paintOrder: refs.paintOrderRef.current,
          absRects: refs.resolvedAbsRectsRef.current,
          specs: refs.specsRef.current,
          zoom: cameraRefs.cameraRef.current.zoom
        })
    };
  }, [cameraRefs, canvasToScreen, refs, screenToCanvas]);

  const invokeCustomCancel = useCallback(
    (active: Extract<ActiveGesture, { kind: "custom" }>) => {
      if (active.cancelling) {
        return;
      }
      active.cancelling = true;
      try {
        active.handler.onCancel?.(buildToolContext());
      } finally {
        if (refs.gestureRef.current === active) {
          refs.gestureRef.current = null;
        }
      }
    },
    [buildToolContext, refs]
  );

  const releaseContact = useCallback(
    (pointerId: number): ReleaseContactOutcome => {
      refs.capturedPointersRef.current.delete(pointerId);
      if (!refs.contactsRef.current.delete(pointerId)) {
        return "ignored";
      }
      if (refs.contactsRef.current.size >= 2) {
        if (refs.pinchRef.current) {
          refs.pinchRef.current = {
            ...contactPair(refs.contactsRef.current),
            camera: cameraRefs.cameraRef.current
          };
          return "pinch-rebased";
        }
        return "contact-removed";
      }
      if (refs.pinchRef.current) {
        refs.pinchRef.current = null;
        setIsInteracting(false);
        refs.portRef.current.onCameraChange?.(cameraRefs.cameraRef.current, {
          source: "user",
          phase: "end"
        });
        return "pinch-ended";
      }
      return "contact-removed";
    },
    [cameraRefs, refs]
  );

  const abortActiveGesture = useCallback(
    (clearContacts: boolean) => {
      const active = refs.gestureRef.current;
      const finalizeAbort = () => {
        endWheelGesture(true);
        if (clearContacts) {
          refs.contactsRef.current.clear();
          refs.capturedPointersRef.current.clear();
          if (refs.pinchRef.current) {
            refs.pinchRef.current = null;
            refs.portRef.current.onCameraChange?.(cameraRefs.cameraRef.current, {
              source: "user",
              phase: "end"
            });
          }
        }
        setPreview(IDLE_PREVIEW);
        clearRefPreviews();
        setIsPanning(false);
        setIsInteracting(false);
      };

      if (active?.kind === "custom") {
        try {
          invokeCustomCancel(active);
        } finally {
          if (refs.gestureRef.current === active) {
            refs.gestureRef.current = null;
          }
          finalizeAbort();
        }
        return;
      }

      refs.gestureRef.current = null;
      if (active?.kind === "dragging") {
        refs.portRef.current.onDragUpdate?.({
          phase: "cancel",
          ids: active.movingIds,
          pointer: active.startCanvas,
          positions: active.lastPositions,
          items: refs.resolvedItemsRef.current
        });
      } else if (active?.kind === "marquee") {
        if (
          !sameStringList(active.lastEmittedSelection, active.preMarqueeSelection) ||
          !sameStringList(refs.portRef.current.selectedIds, active.preMarqueeSelection)
        ) {
          refs.portRef.current.onSelectionChange([...active.preMarqueeSelection]);
        }
      } else if (
        active?.kind === "panning" ||
        (active?.kind === "readonly-pan" && (active.panned || active.cameraStarted)) ||
        (active?.kind === "pointing" && active.cameraStarted)
      ) {
        refs.portRef.current.onCameraChange?.(cameraRefs.cameraRef.current, {
          source: "user",
          phase: "end"
        });
      }
      finalizeAbort();
    },
    [cameraRefs, clearRefPreviews, endWheelGesture, invokeCustomCancel, refs, setPreview]
  );

  const cancelGesture = useCallback((): boolean => {
    if (
      refs.gestureRef.current !== null ||
      refs.pinchRef.current !== null ||
      refs.contactsRef.current.size > 0
    ) {
      abortActiveGesture(true);
      return true;
    }
    return false;
  }, [abortActiveGesture, refs]);

  const isGestureActive = useCallback(
    (): boolean => refs.gestureRef.current !== null || refs.pinchRef.current !== null,
    [refs]
  );

  // Clean up uncaptured deferred pointer gestures if the pointer is released
  // outside the viewport (for example on a portaled dialog or sibling chrome)
  // without emitting any click, tap, or commit intent.
  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const onWindowPointerEnd = (event: globalThis.PointerEvent) => {
      const viewportEl = refs.viewportRef.current;
      if (viewportEl && isInsideViewport(viewportEl, event.target)) {
        return;
      }
      if (refs.capturedPointersRef.current.has(event.pointerId)) {
        return;
      }
      const outcome = releaseContact(event.pointerId);
      if (outcome !== "contact-removed") {
        return;
      }
      const active = refs.gestureRef.current;
      if (active && active.pointerId === event.pointerId) {
        if (active.kind === "custom") {
          try {
            invokeCustomCancel(active);
          } finally {
            if (refs.gestureRef.current === active) {
              refs.gestureRef.current = null;
            }
            setIsPanning(false);
            setIsInteracting(false);
          }
          return;
        }
        refs.gestureRef.current = null;
        if (
          (active.kind === "readonly-pan" && (active.panned || active.cameraStarted)) ||
          (active.kind === "pointing" && active.cameraStarted)
        ) {
          refs.portRef.current.onCameraChange?.(cameraRefs.cameraRef.current, {
            source: "user",
            phase: "end"
          });
        }
        setIsPanning(false);
        setIsInteracting(false);
      }
    };
    window.addEventListener("pointerup", onWindowPointerEnd);
    window.addEventListener("pointercancel", onWindowPointerEnd);
    return () => {
      window.removeEventListener("pointerup", onWindowPointerEnd);
      window.removeEventListener("pointercancel", onWindowPointerEnd);
    };
  }, [cameraRefs, invokeCustomCancel, refs, releaseContact]);

  return {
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
  };
}
