/**
 * Pointer-move gesture handler: idle hover tracking, pinch-zoom math,
 * threshold promotions (drag / pan / marquee), live drag/resize/ink/arrow previews.
 */

import { type Dispatch, type PointerEvent, type SetStateAction, useCallback } from "react";
import { type Camera, zoomAt } from "@nodetool-ai/canvas-core/camera";
import type {
  CanvasDrag,
  CanvasPoint,
  CanvasPositions,
  StrokePoint
} from "@nodetool-ai/canvas-core/gestures";
import { intersects, type Rect } from "@nodetool-ai/canvas-core/layout";
import { computeResizeRect, hitTestStageItems, planStageDrag } from "./geometry.js";
import { hasInteractiveOptOut, isInsideViewport } from "./interactive.js";
import type {
  CameraChangeMeta,
  StageItem,
  StageToolContext,
  StrokeStyle
} from "./types.js";
import {
  contactPair,
  type PreviewState,
  READ_ONLY_TAP_THRESHOLD,
  readModifiers,
  type StageCameraRefs,
  type StageMutableRefs,
  WIDTH_MATCH_EPSILON
} from "./stageGestureTypes.js";

export interface UseStagePointerMoveOptions {
  readonly refs: StageMutableRefs;
  readonly cameraRefs: StageCameraRefs;
  readonly visibleBaseItems: readonly StageItem[];
  readonly screenToCanvas: (clientPoint: CanvasPoint) => CanvasPoint;
  readonly applyCamera: (next: Camera, meta: CameraChangeMeta) => void;
  readonly capturePointer: (viewportEl: HTMLElement | null, pointerId: number) => void;
  readonly buildToolContext: () => StageToolContext;
  readonly computeDragPositions: (
    drag: CanvasDrag,
    movingIds: readonly string[],
    delta: CanvasPoint
  ) => CanvasPositions;
  readonly resolveItemsWithPositions: (positions: Readonly<CanvasPositions>) => StageItem[];
  readonly updateInkSvg: (points: readonly StrokePoint[], style: StrokeStyle) => void;
  readonly updateArrowSvg: (start: CanvasPoint, end: CanvasPoint, style: StrokeStyle) => void;
  readonly updateMarqueeElement: (startClient: CanvasPoint, currentClient: CanvasPoint) => void;
  readonly setPreview: Dispatch<SetStateAction<PreviewState>>;
  readonly setIsPanning: Dispatch<SetStateAction<boolean>>;
  readonly setIsInteracting: Dispatch<SetStateAction<boolean>>;
}

export function useStagePointerMove(
  options: UseStagePointerMoveOptions
): (event: PointerEvent<HTMLDivElement>) => void {
  const {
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
  } = options;

  return useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const viewportEl = refs.viewportRef.current;
      if (!viewportEl || !isInsideViewport(viewportEl, event.target)) {
        return;
      }

      const client: CanvasPoint = { x: event.clientX, y: event.clientY };
      const canvasPoint = screenToCanvas(client);
      const activePort = refs.portRef.current;

      // Hover tracking when idle.
      if (
        !refs.gestureRef.current &&
        !refs.pinchRef.current &&
        refs.contactsRef.current.size === 0
      ) {
        if (activePort.onPointerIntent && isInsideViewport(viewportEl, event.target)) {
          const optedOut = hasInteractiveOptOut(event.target, "select", viewportEl);
          const hit = optedOut
            ? undefined
            : hitTestStageItems({
                target: event.target,
                viewportEl,
                canvasPoint,
                paintOrder: refs.paintOrderRef.current,
                absRects: refs.resolvedAbsRectsRef.current,
                specs: refs.specsRef.current,
                zoom: cameraRefs.cameraRef.current.zoom
              });
          const nextId = hit?.id ?? null;
          if (nextId !== refs.hoveredIdRef.current) {
            const modifiers = readModifiers(event);
            if (refs.hoveredIdRef.current !== null) {
              activePort.onPointerIntent({
                kind: "hoverLeave",
                itemId: refs.hoveredIdRef.current,
                at: canvasPoint,
                client,
                pointerType: event.pointerType || "mouse",
                modifiers
              });
            }
            refs.hoveredIdRef.current = nextId;
            if (nextId !== null) {
              activePort.onPointerIntent({
                kind: "hoverEnter",
                itemId: nextId,
                at: canvasPoint,
                client,
                pointerType: event.pointerType || "mouse",
                modifiers
              });
            }
          }
        }
        return;
      }

      if (!refs.contactsRef.current.has(event.pointerId)) {
        return;
      }
      refs.contactsRef.current.set(event.pointerId, client);

      // Pinch-zoom handling.
      const pinch = refs.pinchRef.current;
      if (pinch && refs.contactsRef.current.size >= 2 && viewportEl) {
        const now = contactPair(refs.contactsRef.current);
        const rect = viewportEl.getBoundingClientRect();
        const zoomed = zoomAt(
          pinch.camera,
          now.distance / pinch.distance,
          {
            x: pinch.center.x - rect.left,
            y: pinch.center.y - rect.top
          },
          refs.zoomLimitsRef.current
        );
        const next: Camera = {
          ...zoomed,
          x: zoomed.x + (now.center.x - pinch.center.x),
          y: zoomed.y + (now.center.y - pinch.center.y)
        };
        applyCamera(next, { source: "user", phase: "move" });
        return;
      }

      const active = refs.gestureRef.current;
      if (!active || active.pointerId !== event.pointerId) {
        return;
      }

      if (active.kind === "custom") {
        active.handler.onPointerMove?.(event, buildToolContext());
        return;
      }

      if (active.kind === "readonly-pan") {
        // Lost pointer-up guard: pointer released outside viewport before capture.
        if (!active.panned && active.hadButtons && event.buttons === 0) {
          refs.contactsRef.current.delete(event.pointerId);
          refs.capturedPointersRef.current.delete(event.pointerId);
          refs.gestureRef.current = null;
          if (active.cameraStarted) {
            activePort.onCameraChange?.(cameraRefs.cameraRef.current, {
              source: "user",
              phase: "end"
            });
          }
          return;
        }
        const dx = client.x - active.startClient.x;
        const dy = client.y - active.startClient.y;
        const dist = Math.hypot(dx, dy);
        if (!active.panned) {
          if (active.tapItemId && dist < READ_ONLY_TAP_THRESHOLD) {
            return;
          }
          if (!active.tapItemId && dist < 1) {
            return;
          }
          active.tapItemId = null;
          active.panned = true;
          capturePointer(viewportEl, event.pointerId);
          setIsPanning(true);
          setIsInteracting(true);
          if (!active.cameraStarted) {
            activePort.onCameraChange?.(cameraRefs.cameraRef.current, {
              source: "user",
              phase: "start"
            });
          }
        }
        applyCamera(
          {
            ...active.startCamera,
            x: active.startCamera.x + dx,
            y: active.startCamera.y + dy
          },
          { source: "user", phase: "move" }
        );
        return;
      }

      if (active.kind === "panning") {
        const dx = client.x - active.startClient.x;
        const dy = client.y - active.startClient.y;
        applyCamera(
          {
            ...active.startCamera,
            x: active.startCamera.x + dx,
            y: active.startCamera.y + dy
          },
          { source: "user", phase: "move" }
        );
        return;
      }

      if (active.kind === "pointing") {
        // Lost pointer-up guard: pointer released outside window before capture.
        if (active.hadButtons && event.buttons === 0) {
          refs.contactsRef.current.delete(event.pointerId);
          refs.capturedPointersRef.current.delete(event.pointerId);
          refs.gestureRef.current = null;
          if (active.cameraStarted) {
            activePort.onCameraChange?.(cameraRefs.cameraRef.current, {
              source: "user",
              phase: "end"
            });
          }
          return;
        }
        const threshold =
          active.pointerType === "touch"
            ? (refs.interactionRef.current?.dragThreshold?.touch ?? 5)
            : (refs.interactionRef.current?.dragThreshold?.pointer ?? 3);
        const screenDist = Math.hypot(
          client.x - active.startClient.x,
          client.y - active.startClient.y
        );
        if (screenDist < threshold) {
          return;
        }

        if (active.itemId !== null) {
          if (!active.canDrag) {
            return;
          }
          const { drag, movingIds, bases } = planStageDrag(
            active.baseItems,
            active.nextSelectedIds,
            refs.specsRef.current
          );
          if (movingIds.length === 0) {
            return;
          }
          capturePointer(viewportEl, event.pointerId);
          const positions = computeDragPositions(drag, movingIds, {
            x: canvasPoint.x - active.startCanvas.x,
            y: canvasPoint.y - active.startCanvas.y
          });
          const token = ++refs.gestureTokenRef.current;
          refs.gestureRef.current = {
            kind: "dragging",
            pointerId: active.pointerId,
            startClient: active.startClient,
            startCanvas: active.startCanvas,
            drag,
            bases,
            movingIds,
            lastPositions: positions
          };
          setIsInteracting(true);
          setPreview({ phase: "active", token, moves: positions });
          activePort.onDragUpdate?.({
            phase: "start",
            ids: movingIds,
            pointer: canvasPoint,
            positions: drag.origins,
            items: visibleBaseItems
          });
          activePort.onDragUpdate?.({
            phase: "move",
            ids: movingIds,
            pointer: canvasPoint,
            positions,
            items: resolveItemsWithPositions(positions)
          });
          return;
        }

        // Empty canvas drag past threshold.
        if (active.dragOptOut) {
          return;
        }
        const emptyMode =
          active.pointerType === "touch"
            ? (refs.interactionRef.current?.touchEmptyDrag ?? "pan")
            : (refs.interactionRef.current?.emptyDrag ?? "marquee");
        capturePointer(viewportEl, event.pointerId);
        if (emptyMode === "pan") {
          if (!active.modifiers.shift && activePort.selectedIds.length > 0) {
            activePort.onSelectionChange([]);
          }
          const cam = cameraRefs.cameraRef.current;
          refs.gestureRef.current = {
            kind: "panning",
            pointerId: active.pointerId,
            startClient: active.startClient,
            startCamera: cam
          };
          setIsPanning(true);
          setIsInteracting(true);
          if (!active.cameraStarted) {
            activePort.onCameraChange?.(cam, {
              source: "user",
              phase: "start"
            });
          }
          const dx = client.x - active.startClient.x;
          const dy = client.y - active.startClient.y;
          applyCamera(
            {
              ...cam,
              x: cam.x + dx,
              y: cam.y + dy
            },
            { source: "user", phase: "move" }
          );
          return;
        }

        // Marquee selection.
        if (active.cameraStarted) {
          activePort.onCameraChange?.(cameraRefs.cameraRef.current, {
            source: "user",
            phase: "end"
          });
        }
        const preMarqueeSelection = [...activePort.selectedIds];
        const baseSelectedIds = active.modifiers.shift ? preMarqueeSelection : [];
        const marqueeGesture = {
          kind: "marquee" as const,
          pointerId: active.pointerId,
          startClient: active.startClient,
          startCanvas: active.startCanvas,
          preMarqueeSelection,
          baseSelectedIds,
          lastEmittedSelection: preMarqueeSelection,
          lastSelectedKey: activePort.selectedIds.join("\0")
        };
        refs.gestureRef.current = marqueeGesture;
        setIsInteracting(true);
        updateMarqueeElement(active.startClient, client);
        const marqueeRect: Rect = {
          x: Math.min(active.startCanvas.x, canvasPoint.x),
          y: Math.min(active.startCanvas.y, canvasPoint.y),
          width: Math.abs(canvasPoint.x - active.startCanvas.x),
          height: Math.abs(canvasPoint.y - active.startCanvas.y)
        };
        const hitIds = new Set<string>(baseSelectedIds);
        for (const item of refs.paintOrderRef.current) {
          const rect = refs.resolvedAbsRectsRef.current.get(item.id);
          if (rect && intersects(marqueeRect, rect)) {
            hitIds.add(item.id);
          }
        }
        const nextIds = Array.from(hitIds);
        const key = nextIds.join("\0");
        if (key !== marqueeGesture.lastSelectedKey) {
          marqueeGesture.lastSelectedKey = key;
          marqueeGesture.lastEmittedSelection = nextIds;
          activePort.onSelectionChange(nextIds);
        }
        return;
      }

      if (active.kind === "dragging") {
        const delta: CanvasPoint = {
          x: canvasPoint.x - active.startCanvas.x,
          y: canvasPoint.y - active.startCanvas.y
        };
        const positions = computeDragPositions(active.drag, active.movingIds, delta);
        active.lastPositions = positions;
        setPreview((prev) => ({
          phase: "active",
          token: prev.token || ++refs.gestureTokenRef.current,
          moves: positions
        }));
        activePort.onDragUpdate?.({
          phase: "move",
          ids: active.movingIds,
          pointer: canvasPoint,
          positions,
          items: resolveItemsWithPositions(positions)
        });
        return;
      }

      if (active.kind === "resizing") {
        const dx = canvasPoint.x - active.startCanvas.x;
        const dy = canvasPoint.y - active.startCanvas.y;
        const computedRect = computeResizeRect(
          active.base,
          active.handle,
          dx,
          dy,
          active.config,
          event.shiftKey,
          activePort.limits
        );
        const hasMatchingMeasured =
          active.autoHeight &&
          active.renderedMeasuredHeight !== undefined &&
          active.renderedMeasuredWidth !== undefined &&
          Math.abs(active.renderedMeasuredWidth - computedRect.width) <= WIDTH_MATCH_EPSILON;
        const nextRect: Rect = hasMatchingMeasured
          ? { ...computedRect, height: active.renderedMeasuredHeight! }
          : computedRect;
        active.lastRect = nextRect;
        setPreview((prev) => ({
          phase: "active",
          token: prev.token || ++refs.gestureTokenRef.current,
          resize: { id: active.base.id, rect: nextRect }
        }));
        return;
      }

      if (active.kind === "marquee") {
        updateMarqueeElement(active.startClient, client);
        const marqueeRect: Rect = {
          x: Math.min(active.startCanvas.x, canvasPoint.x),
          y: Math.min(active.startCanvas.y, canvasPoint.y),
          width: Math.abs(canvasPoint.x - active.startCanvas.x),
          height: Math.abs(canvasPoint.y - active.startCanvas.y)
        };
        const hitIds = new Set<string>(active.baseSelectedIds);
        for (const item of refs.paintOrderRef.current) {
          const rect = refs.resolvedAbsRectsRef.current.get(item.id);
          if (rect && intersects(marqueeRect, rect)) {
            hitIds.add(item.id);
          }
        }
        const nextIds = Array.from(hitIds);
        const key = nextIds.join("\0");
        if (key !== active.lastSelectedKey) {
          active.lastSelectedKey = key;
          active.lastEmittedSelection = nextIds;
          activePort.onSelectionChange(nextIds);
        }
        return;
      }

      if (active.kind === "drawing-ink") {
        const maxPoints = activePort.limits?.maxStrokePoints;
        const nextPoint: StrokePoint = [canvasPoint.x, canvasPoint.y];
        if (maxPoints !== undefined && maxPoints > 0 && active.points.length >= maxPoints) {
          active.points[active.points.length - 1] = nextPoint;
        } else {
          active.points.push(nextPoint);
        }
        updateInkSvg(active.points, active.style);
        return;
      }

      if (active.kind === "drawing-arrow") {
        active.end = canvasPoint;
        updateArrowSvg(active.start, active.end, active.style);
      }
    },
    [
      applyCamera,
      buildToolContext,
      cameraRefs,
      capturePointer,
      computeDragPositions,
      refs,
      resolveItemsWithPositions,
      screenToCanvas,
      setIsInteracting,
      setIsPanning,
      setPreview,
      updateArrowSvg,
      updateInkSvg,
      updateMarqueeElement,
      visibleBaseItems
    ]
  );
}
