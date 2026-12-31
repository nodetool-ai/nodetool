/**
 * Pointer-down gesture dispatcher: animation interruption settlement, pinch entry,
 * drawing, explicit/read-only pan, custom tools, resize handles, and deferred-capture select.
 */

import { type Dispatch, type PointerEvent, type SetStateAction, useCallback } from "react";
import type { CanvasPoint, StrokePoint } from "@nodetool-ai/canvas-core/gestures";
import { hitTestStageItems, resolveItemResizeConfig } from "./geometry.js";
import {
  asElement,
  findScreenOverlay,
  hasInteractiveOptOut,
  isInsideViewport
} from "./interactive.js";
import type { ResizeHandle, StageItem, StageToolContext, StrokeStyle } from "./types.js";
import {
  contactPair,
  DEFAULT_STROKE_STYLE,
  readModifiers,
  sameStringList,
  type StageCameraRefs,
  type StageMutableRefs
} from "./stageGestureTypes.js";

export interface UseStagePointerDownOptions {
  readonly refs: StageMutableRefs;
  readonly cameraRefs: StageCameraRefs;
  readonly visibleBaseItems: readonly StageItem[];
  readonly panButtons: readonly number[];
  readonly spacePanActive: boolean;
  readonly screenToCanvas: (clientPoint: CanvasPoint) => CanvasPoint;
  readonly cancelCameraAnimation: () => boolean;
  readonly endWheelGesture: (emitEnd: boolean) => void;
  readonly capturePointer: (viewportEl: HTMLElement | null, pointerId: number) => void;
  readonly abortActiveGesture: (clearContacts: boolean) => void;
  readonly invalidateSettling: () => void;
  readonly buildToolContext: () => StageToolContext;
  readonly updateInkSvg: (points: readonly StrokePoint[], style: StrokeStyle) => void;
  readonly updateArrowSvg: (start: CanvasPoint, end: CanvasPoint, style: StrokeStyle) => void;
  readonly setIsPanning: Dispatch<SetStateAction<boolean>>;
  readonly setIsInteracting: Dispatch<SetStateAction<boolean>>;
}

export function useStagePointerDown(
  options: UseStagePointerDownOptions
): (event: PointerEvent<HTMLDivElement>) => void {
  const {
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
  } = options;

  return useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const viewportEl = refs.viewportRef.current;
      if (!viewportEl || !isInsideViewport(viewportEl, event.target)) {
        return;
      }
      const interruptedAnimation = cancelCameraAnimation();
      endWheelGesture(true);
      refs.lastPointerTypeRef.current = event.pointerType || "mouse";

      const client: CanvasPoint = { x: event.clientX, y: event.clientY };
      const canvasPoint = screenToCanvas(client);
      const modifiers = readModifiers(event);
      const activePort = refs.portRef.current;
      const effectiveTool = activePort.editable ? activePort.tool : "pan";

      const settleInterruptedAnimation = () => {
        if (!interruptedAnimation) {
          return;
        }
        activePort.onCameraChange?.(cameraRefs.cameraRef.current, {
          source: "user",
          phase: "start"
        });
        activePort.onCameraChange?.(cameraRefs.cameraRef.current, {
          source: "user",
          phase: "end"
        });
      };

      // Track contacts for multi-touch pinch / 2nd-finger cancellation.
      const isPanButton = panButtons.includes(event.button);
      if (event.button !== 0 && !isPanButton) {
        settleInterruptedAnimation();
        return;
      }

      refs.contactsRef.current.set(event.pointerId, client);
      if (refs.contactsRef.current.size >= 2) {
        capturePointer(viewportEl, event.pointerId);
        if (refs.gestureRef.current) {
          abortActiveGesture(false);
        }
        if (refs.contactsRef.current.size < 2) {
          return;
        }
        invalidateSettling();
        const wasPinching = refs.pinchRef.current !== null;
        refs.pinchRef.current = {
          ...contactPair(refs.contactsRef.current),
          camera: cameraRefs.cameraRef.current
        };
        setIsInteracting(true);
        if (!wasPinching || interruptedAnimation) {
          activePort.onCameraChange?.(cameraRefs.cameraRef.current, {
            source: "user",
            phase: "start"
          });
        }
        return;
      }

      // Drawing tools (ink / arrow) ignore item-level drag/select opt-outs;
      // only portaled dialogs (already guarded) and screenOverlay controls opt out.
      if (
        (effectiveTool === "ink" || effectiveTool === "arrow") &&
        event.button === 0 &&
        !spacePanActive &&
        !isPanButton
      ) {
        settleInterruptedAnimation();
        const screenOverlayEl = findScreenOverlay(event.target, viewportEl);
        if (screenOverlayEl && hasInteractiveOptOut(event.target, "select", screenOverlayEl)) {
          refs.contactsRef.current.delete(event.pointerId);
          return;
        }
        if (activePort.busy) {
          refs.contactsRef.current.delete(event.pointerId);
          return;
        }
        invalidateSettling();
        capturePointer(viewportEl, event.pointerId);
        const style = activePort.strokeStyle ?? DEFAULT_STROKE_STYLE;
        if (effectiveTool === "ink") {
          const points: StrokePoint[] = [[canvasPoint.x, canvasPoint.y]];
          refs.gestureRef.current = {
            kind: "drawing-ink",
            pointerId: event.pointerId,
            pointerType: event.pointerType || "mouse",
            style,
            points
          };
          updateInkSvg(points, style);
        } else {
          const sourceItem = activePort.pickTarget?.(
            { point: canvasPoint },
            "arrow",
            refs.resolvedItemsRef.current,
            refs.resolvedAbsRectsRef.current
          );
          refs.gestureRef.current = {
            kind: "drawing-arrow",
            pointerId: event.pointerId,
            pointerType: event.pointerType || "mouse",
            style,
            start: canvasPoint,
            end: canvasPoint,
            sourceItem
          };
          updateArrowSvg(canvasPoint, canvasPoint, style);
        }
        setIsInteracting(true);
        return;
      }

      // Explicit pan via pan tool, Space-pan hold, or panButtons (middle / right).
      if (isPanButton || spacePanActive || (activePort.editable && effectiveTool === "pan")) {
        if (!isPanButton && !spacePanActive && hasInteractiveOptOut(event.target, "drag", viewportEl)) {
          settleInterruptedAnimation();
          refs.contactsRef.current.delete(event.pointerId);
          return;
        }
        invalidateSettling();
        capturePointer(viewportEl, event.pointerId);
        refs.gestureRef.current = {
          kind: "panning",
          pointerId: event.pointerId,
          startClient: client,
          startCamera: cameraRefs.cameraRef.current
        };
        setIsPanning(true);
        setIsInteracting(true);
        activePort.onCameraChange?.(cameraRefs.cameraRef.current, {
          source: "user",
          phase: "start"
        });
        return;
      }

      // Read-only mode: tap on item or pan on drag.
      if (!activePort.editable) {
        if (hasInteractiveOptOut(event.target, "select", viewportEl)) {
          settleInterruptedAnimation();
          refs.contactsRef.current.delete(event.pointerId);
          return;
        }
        const hit = hitTestStageItems({
          target: event.target,
          viewportEl,
          canvasPoint,
          paintOrder: refs.paintOrderRef.current,
          absRects: refs.resolvedAbsRectsRef.current,
          specs: refs.specsRef.current,
          zoom: cameraRefs.cameraRef.current.zoom
        });
        if (interruptedAnimation) {
          activePort.onCameraChange?.(cameraRefs.cameraRef.current, {
            source: "user",
            phase: "start"
          });
        }
        refs.gestureRef.current = {
          kind: "readonly-pan",
          pointerId: event.pointerId,
          pointerType: event.pointerType || "mouse",
          startClient: client,
          startCanvas: canvasPoint,
          startCamera: cameraRefs.cameraRef.current,
          tapItemId: hit?.id ?? null,
          panned: false,
          modifiers,
          hadButtons: event.buttons !== 0,
          cameraStarted: interruptedAnimation
        };
        return;
      }

      // Custom tool handler.
      if (effectiveTool !== "select") {
        const custom = refs.toolsRef.current?.get(effectiveTool);
        if (custom) {
          settleInterruptedAnimation();
          if (hasInteractiveOptOut(event.target, "select", viewportEl)) {
            refs.contactsRef.current.delete(event.pointerId);
            return;
          }
          invalidateSettling();
          refs.gestureRef.current = {
            kind: "custom",
            pointerId: event.pointerId,
            handler: custom
          };
          setIsInteracting(true);
          custom.onPointerDown?.(event, buildToolContext());
          return;
        }
      }

      // Select tool: check resize handle first.
      const targetEl = asElement(event.target);
      const handleEl = targetEl?.closest<HTMLElement>("[data-stage-resize-handle]");
      if (handleEl && viewportEl.contains(handleEl)) {
        invalidateSettling();
        const handleName = handleEl.dataset.stageResizeHandle as ResizeHandle | undefined;
        const tileEl = handleEl.closest<HTMLElement>("[data-stage-item-id]");
        const itemId = tileEl?.dataset.stageItemId;
        const baseItem = itemId ? refs.visibleBaseItemsByIdRef.current.get(itemId) : undefined;
        const baseSpec = baseItem ? refs.specsRef.current.get(baseItem.type) : undefined;
        const resizeConfig = baseItem ? resolveItemResizeConfig(baseSpec, baseItem) : null;
        if (handleName && baseItem && !baseItem.locked && !activePort.busy && resizeConfig) {
          settleInterruptedAnimation();
          capturePointer(viewportEl, event.pointerId);
          refs.gestureRef.current = {
            kind: "resizing",
            pointerId: event.pointerId,
            handle: handleName,
            base: baseItem,
            config: resizeConfig,
            autoHeight: Boolean(baseSpec?.autoHeight),
            startCanvas: canvasPoint,
            lastRect: {
              x: baseItem.x,
              y: baseItem.y,
              width: baseItem.width,
              height: baseItem.height
            }
          };
          setIsInteracting(true);
          return;
        }
      }

      // Check select opt-out.
      if (hasInteractiveOptOut(event.target, "select", viewportEl)) {
        settleInterruptedAnimation();
        refs.contactsRef.current.delete(event.pointerId);
        return;
      }

      const dragOptOut = hasInteractiveOptOut(event.target, "drag", viewportEl);
      invalidateSettling();

      const hit = hitTestStageItems({
        target: event.target,
        viewportEl,
        canvasPoint,
        paintOrder: refs.paintOrderRef.current,
        absRects: refs.resolvedAbsRectsRef.current,
        specs: refs.specsRef.current,
        zoom: cameraRefs.cameraRef.current.zoom
      });

      if (hit) {
        settleInterruptedAnimation();
        const wasSelected = activePort.selectedIds.includes(hit.id);
        let nextSelectedIds: string[];
        if (event.shiftKey) {
          nextSelectedIds = wasSelected
            ? activePort.selectedIds.filter((id) => id !== hit.id)
            : [...activePort.selectedIds, hit.id];
        } else if (wasSelected) {
          nextSelectedIds = [...activePort.selectedIds];
        } else {
          nextSelectedIds = [hit.id];
        }
        if (!sameStringList(activePort.selectedIds, nextSelectedIds)) {
          activePort.onSelectionChange(nextSelectedIds);
        }
        const canDrag =
          !dragOptOut &&
          !activePort.busy &&
          !hit.locked &&
          nextSelectedIds.includes(hit.id);
        // Deferred pointer capture: do not call setPointerCapture yet.
        refs.gestureRef.current = {
          kind: "pointing",
          pointerId: event.pointerId,
          pointerType: event.pointerType || "mouse",
          startClient: client,
          startCanvas: canvasPoint,
          itemId: hit.id,
          dragOptOut,
          canDrag,
          narrowOnClick: !event.shiftKey && wasSelected && activePort.selectedIds.length > 1,
          nextSelectedIds,
          baseItems: visibleBaseItems,
          modifiers,
          hadButtons: event.buttons !== 0,
          cameraStarted: false
        };
      } else {
        const pointerType = event.pointerType || "mouse";
        const emptyMode =
          pointerType === "touch"
            ? (refs.interactionRef.current?.touchEmptyDrag ?? "pan")
            : (refs.interactionRef.current?.emptyDrag ?? "marquee");
        const canPromoteToPan = !dragOptOut && emptyMode === "pan";
        let cameraStarted = false;
        if (interruptedAnimation) {
          if (canPromoteToPan) {
            cameraStarted = true;
            activePort.onCameraChange?.(cameraRefs.cameraRef.current, {
              source: "user",
              phase: "start"
            });
          } else {
            settleInterruptedAnimation();
          }
        }
        refs.gestureRef.current = {
          kind: "pointing",
          pointerId: event.pointerId,
          pointerType,
          startClient: client,
          startCanvas: canvasPoint,
          itemId: null,
          dragOptOut,
          canDrag: false,
          narrowOnClick: false,
          nextSelectedIds: activePort.selectedIds,
          baseItems: visibleBaseItems,
          modifiers,
          hadButtons: event.buttons !== 0,
          cameraStarted
        };
      }
    },
    [
      abortActiveGesture,
      buildToolContext,
      cameraRefs,
      cancelCameraAnimation,
      capturePointer,
      endWheelGesture,
      invalidateSettling,
      panButtons,
      refs,
      screenToCanvas,
      setIsInteracting,
      setIsPanning,
      spacePanActive,
      updateArrowSvg,
      updateInkSvg,
      visibleBaseItems
    ]
  );
}
