/**
 * Pointer-up, pointer-cancel, lost-pointer-capture, pointer-leave,
 * double-click, and context-menu handlers with commit settlement.
 */

import {
  type Dispatch,
  type MouseEvent,
  type MutableRefObject,
  type PointerEvent,
  type SetStateAction,
  useCallback
} from "react";
import {
  type CanvasDrag,
  type CanvasPoint,
  type CanvasPositions,
  strokeGeometry,
  type StrokePoint
} from "@nodetool-ai/canvas-core/gestures";
import type { Rect } from "@nodetool-ai/canvas-core/layout";
import {
  buildStageMoveItems,
  computeResizeRect,
  exceedsMaxCommitItems,
  hitTestStageItems,
  StageLimitError
} from "./geometry.js";
import {
  hasInteractiveOptOut,
  isInsideViewport,
  isTextEditableTarget
} from "./interactive.js";
import type {
  CommitResult,
  StageItem,
  StageToolContext,
  StrokeStyle
} from "./types.js";
import {
  type ActiveGesture,
  IDLE_PREVIEW,
  type PreviewState,
  READ_ONLY_TAP_THRESHOLD,
  readModifiers,
  sameStringList,
  type StageCameraRefs,
  type StageMutableRefs,
  WIDTH_MATCH_EPSILON
} from "./stageGestureTypes.js";
import type { ReleaseContactOutcome } from "./useStageGestureLifecycle.js";

export interface UseStagePointerFinishOptions {
  readonly refs: StageMutableRefs;
  readonly cameraRefs: StageCameraRefs;
  readonly autoHeightByIdRef: MutableRefObject<Map<string, HTMLElement>>;
  readonly panButtons: readonly number[];
  readonly screenToCanvas: (clientPoint: CanvasPoint) => CanvasPoint;
  readonly canvasToScreen: (canvasPoint: CanvasPoint) => CanvasPoint;
  readonly buildToolContext: () => StageToolContext;
  readonly invokeCustomCancel: (active: Extract<ActiveGesture, { kind: "custom" }>) => void;
  readonly releaseContact: (pointerId: number) => ReleaseContactOutcome;
  readonly computeDragPositions: (
    drag: CanvasDrag,
    movingIds: readonly string[],
    delta: CanvasPoint
  ) => CanvasPositions;
  readonly resolveItemsWithPositions: (positions: Readonly<CanvasPositions>) => StageItem[];
  readonly clearRefPreviews: () => void;
  readonly settleCommit: (
    token: number,
    invoke: () => CommitResult | Promise<CommitResult> | undefined
  ) => void;
  readonly updateInkSvg: (points: readonly StrokePoint[], style: StrokeStyle) => void;
  readonly updateArrowSvg: (start: CanvasPoint, end: CanvasPoint, style: StrokeStyle) => void;
  readonly setPreview: Dispatch<SetStateAction<PreviewState>>;
  readonly setIsPanning: Dispatch<SetStateAction<boolean>>;
  readonly setIsInteracting: Dispatch<SetStateAction<boolean>>;
}

export interface UseStagePointerFinishResult {
  readonly handlePointerUp: (event: PointerEvent<HTMLDivElement>) => void;
  readonly handlePointerCancel: (event: PointerEvent<HTMLDivElement>) => void;
  readonly handleLostPointerCapture: (event: PointerEvent<HTMLDivElement>) => void;
  readonly handlePointerLeave: (event: PointerEvent<HTMLDivElement>) => void;
  readonly handleDoubleClick: (event: MouseEvent<HTMLDivElement>) => void;
  readonly handleContextMenu: (event: MouseEvent<HTMLDivElement>) => void;
}

export function useStagePointerFinish(
  options: UseStagePointerFinishOptions
): UseStagePointerFinishResult {
  const {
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
  } = options;

  const finishPointer = useCallback(
    (event: PointerEvent<HTMLDivElement>, cancelled: boolean) => {
      const outcome = releaseContact(event.pointerId);
      if (outcome !== "contact-removed") {
        return;
      }
      const activePort = refs.portRef.current;

      const active = refs.gestureRef.current;
      if (!active || active.pointerId !== event.pointerId) {
        return;
      }

      if (active.kind === "custom") {
        if (cancelled) {
          try {
            invokeCustomCancel(active);
          } finally {
            if (refs.gestureRef.current === active) {
              refs.gestureRef.current = null;
            }
            setIsPanning(false);
            setIsInteracting(false);
          }
        } else {
          refs.gestureRef.current = null;
          setIsPanning(false);
          setIsInteracting(false);
          active.handler.onPointerUp?.(event, buildToolContext());
        }
        return;
      }

      refs.gestureRef.current = null;
      setIsPanning(false);
      setIsInteracting(false);

      const client: CanvasPoint = { x: event.clientX, y: event.clientY };
      const canvasPoint = screenToCanvas(client);
      const modifiers = readModifiers(event);

      if (active.kind === "panning") {
        activePort.onCameraChange?.(cameraRefs.cameraRef.current, {
          source: "user",
          phase: "end"
        });
        return;
      }

      if (active.kind === "readonly-pan") {
        if (active.panned) {
          activePort.onCameraChange?.(cameraRefs.cameraRef.current, {
            source: "user",
            phase: "end"
          });
          return;
        }
        if (active.cameraStarted) {
          activePort.onCameraChange?.(cameraRefs.cameraRef.current, {
            source: "user",
            phase: "end"
          });
        }
        if (!cancelled && active.tapItemId !== null) {
          const dist = Math.hypot(
            client.x - active.startClient.x,
            client.y - active.startClient.y
          );
          if (dist < READ_ONLY_TAP_THRESHOLD) {
            activePort.onPointerIntent?.({
              kind: "tap",
              itemId: active.tapItemId,
              at: canvasPoint,
              client,
              pointerType: active.pointerType,
              modifiers: active.modifiers
            });
          }
        }
        return;
      }

      if (active.kind === "pointing") {
        if (active.cameraStarted) {
          activePort.onCameraChange?.(cameraRefs.cameraRef.current, {
            source: "user",
            phase: "end"
          });
        }
        if (cancelled) {
          return;
        }
        if (active.itemId !== null) {
          if (active.narrowOnClick) {
            activePort.onSelectionChange([active.itemId]);
          }
          activePort.onPointerIntent?.({
            kind: "click",
            itemId: active.itemId,
            at: canvasPoint,
            client,
            pointerType: active.pointerType,
            modifiers
          });
        } else {
          if (!active.modifiers.shift && activePort.selectedIds.length > 0) {
            activePort.onSelectionChange([]);
          }
          activePort.onPointerIntent?.({
            kind: "click",
            itemId: null,
            at: canvasPoint,
            client,
            pointerType: active.pointerType,
            modifiers
          });
        }
        return;
      }

      if (active.kind === "marquee") {
        if (
          cancelled &&
          (!sameStringList(active.lastEmittedSelection, active.preMarqueeSelection) ||
            !sameStringList(activePort.selectedIds, active.preMarqueeSelection))
        ) {
          activePort.onSelectionChange([...active.preMarqueeSelection]);
        }
        clearRefPreviews();
        return;
      }

      if (cancelled || !activePort.editable || activePort.busy) {
        if (active.kind === "dragging") {
          activePort.onDragUpdate?.({
            phase: "cancel",
            ids: active.movingIds,
            pointer: canvasPoint,
            positions: active.lastPositions,
            items: resolveItemsWithPositions(active.lastPositions)
          });
        }
        setPreview(IDLE_PREVIEW);
        clearRefPreviews();
        return;
      }

      if (active.kind === "dragging") {
        const delta: CanvasPoint = {
          x: canvasPoint.x - active.startCanvas.x,
          y: canvasPoint.y - active.startCanvas.y
        };
        const positions = computeDragPositions(active.drag, active.movingIds, delta);
        const resolvedDragItems = resolveItemsWithPositions(positions);
        const moves = buildStageMoveItems(active.movingIds, active.bases, positions);
        if (exceedsMaxCommitItems(moves.length, activePort.limits)) {
          activePort.onDragUpdate?.({
            phase: "cancel",
            ids: active.movingIds,
            pointer: canvasPoint,
            positions,
            items: resolvedDragItems
          });
          setPreview(IDLE_PREVIEW);
          activePort.onCommitError?.(
            new StageLimitError(moves.length, activePort.limits!.maxCommitItems!)
          );
          return;
        }
        activePort.onDragUpdate?.({
          phase: "end",
          ids: active.movingIds,
          pointer: canvasPoint,
          positions,
          items: resolvedDragItems
        });

        if (moves.length === 0 || !activePort.onCommitMove) {
          setPreview(IDLE_PREVIEW);
          return;
        }
        const token = ++refs.gestureTokenRef.current;
        setPreview({ phase: "settling", token, moves: positions });
        settleCommit(token, () =>
          activePort.onCommitMove?.({
            moves,
            pointer: canvasPoint,
            source: "pointer"
          })
        );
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
        let nextRect = computedRect;
        if (active.autoHeight) {
          // Commit only a width actually rendered in the DOM paired with its exact
          // measured height so batched pending moves never mix unrendered widths
          // with stale or unmeasured heights.
          const committedBase = active.renderedRect ?? {
            x: active.base.x,
            y: active.base.y,
            width: active.base.width,
            height: active.base.height
          };
          const tileEl = autoHeightByIdRef.current.get(active.base.id);
          const domWidth = tileEl ? Number.parseFloat(tileEl.style.width) : Number.NaN;
          const domMatchesWidth =
            Number.isFinite(domWidth) &&
            Math.abs(domWidth - committedBase.width) <= WIDTH_MATCH_EPSILON;
          const liveHeight =
            domMatchesWidth && tileEl && tileEl.offsetHeight > 0 ? tileEl.offsetHeight : undefined;
          const cachedHeight =
            active.renderedMeasuredHeight !== undefined &&
            active.renderedMeasuredWidth !== undefined &&
            Math.abs(active.renderedMeasuredWidth - committedBase.width) <= WIDTH_MATCH_EPSILON
              ? active.renderedMeasuredHeight
              : undefined;
          const finalHeight = liveHeight ?? cachedHeight ?? committedBase.height;
          nextRect = { ...committedBase, height: finalHeight };
        }
        const unchanged =
          nextRect.x === active.base.x &&
          nextRect.y === active.base.y &&
          nextRect.width === active.base.width &&
          nextRect.height === active.base.height;
        if (unchanged || !activePort.onCommitResize) {
          setPreview(IDLE_PREVIEW);
          return;
        }
        if (exceedsMaxCommitItems(1, activePort.limits)) {
          setPreview(IDLE_PREVIEW);
          activePort.onCommitError?.(new StageLimitError(1, activePort.limits!.maxCommitItems!));
          return;
        }
        const token = ++refs.gestureTokenRef.current;
        setPreview({ phase: "settling", token, resize: { id: active.base.id, rect: nextRect } });
        settleCommit(token, () =>
          activePort.onCommitResize?.({
            base: active.base,
            x: nextRect.x,
            y: nextRect.y,
            width: nextRect.width,
            height: nextRect.height,
            source: "pointer"
          })
        );
        return;
      }

      if (active.kind === "drawing-ink") {
        const maxPoints = activePort.limits?.maxStrokePoints;
        const endPoint: StrokePoint = [canvasPoint.x, canvasPoint.y];
        const points = active.points.slice();
        if (maxPoints !== undefined && maxPoints > 0 && points.length >= maxPoints) {
          points[points.length - 1] = endPoint;
        } else {
          points.push(endPoint);
        }
        const geom = strokeGeometry(points);
        if (!geom) {
          clearRefPreviews();
          return;
        }
        const first = points[0];
        const movedEnough = points.some(
          ([px, py]) => Math.hypot(px - first[0], py - first[1]) > 0.5
        );
        if (!movedEnough) {
          clearRefPreviews();
          return;
        }
        if (!activePort.onCommitStroke) {
          clearRefPreviews();
          return;
        }
        if (exceedsMaxCommitItems(1, activePort.limits)) {
          clearRefPreviews();
          activePort.onCommitError?.(new StageLimitError(1, activePort.limits!.maxCommitItems!));
          return;
        }
        updateInkSvg(points, active.style);
        const bounds: Rect = {
          x: geom.x,
          y: geom.y,
          width: geom.width,
          height: geom.height
        };
        const center: CanvasPoint = {
          x: bounds.x + bounds.width / 2,
          y: bounds.y + bounds.height / 2
        };
        const targetItem = activePort.pickTarget?.(
          { point: center, bounds },
          "ink",
          refs.resolvedItemsRef.current,
          refs.resolvedAbsRectsRef.current
        );
        const token = ++refs.gestureTokenRef.current;
        settleCommit(token, () =>
          activePort.onCommitStroke?.({
            points,
            pointerType: active.pointerType,
            style: active.style,
            targetItem,
            canvasToScreen
          })
        );
        return;
      }

      if (active.kind === "drawing-arrow") {
        const end = canvasPoint;
        const dist = Math.hypot(end.x - active.start.x, end.y - active.start.y);
        if (dist <= 0.5) {
          clearRefPreviews();
          return;
        }
        if (!activePort.onCommitArrow) {
          clearRefPreviews();
          return;
        }
        if (exceedsMaxCommitItems(1, activePort.limits)) {
          clearRefPreviews();
          activePort.onCommitError?.(new StageLimitError(1, activePort.limits!.maxCommitItems!));
          return;
        }
        updateArrowSvg(active.start, end, active.style);
        const targetItem = activePort.pickTarget?.(
          { point: end },
          "arrow",
          refs.resolvedItemsRef.current,
          refs.resolvedAbsRectsRef.current
        );
        const token = ++refs.gestureTokenRef.current;
        settleCommit(token, () =>
          activePort.onCommitArrow?.({
            start: active.start,
            end,
            pointerType: active.pointerType,
            style: active.style,
            sourceItem: active.sourceItem,
            targetItem
          })
        );
      }
    },
    [
      autoHeightByIdRef,
      buildToolContext,
      cameraRefs,
      canvasToScreen,
      clearRefPreviews,
      computeDragPositions,
      invokeCustomCancel,
      refs,
      releaseContact,
      resolveItemsWithPositions,
      screenToCanvas,
      setIsInteracting,
      setIsPanning,
      setPreview,
      settleCommit,
      updateArrowSvg,
      updateInkSvg
    ]
  );

  const handlePointerUp = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (!isInsideViewport(refs.viewportRef.current, event.target)) {
        return;
      }
      finishPointer(event, false);
    },
    [finishPointer, refs]
  );

  const handlePointerCancel = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (!isInsideViewport(refs.viewportRef.current, event.target)) {
        return;
      }
      finishPointer(event, true);
    },
    [finishPointer, refs]
  );

  const handleLostPointerCapture = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const viewportEl = refs.viewportRef.current;
      if (!viewportEl || event.target !== viewportEl) {
        return;
      }
      if (!refs.capturedPointersRef.current.delete(event.pointerId)) {
        return;
      }
      finishPointer(event, true);
    },
    [finishPointer, refs]
  );

  const handlePointerLeave = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (!isInsideViewport(refs.viewportRef.current, event.target)) {
        return;
      }
      if (refs.hoveredIdRef.current !== null) {
        const prev = refs.hoveredIdRef.current;
        refs.hoveredIdRef.current = null;
        const client: CanvasPoint = { x: event.clientX, y: event.clientY };
        refs.portRef.current.onPointerIntent?.({
          kind: "hoverLeave",
          itemId: prev,
          at: screenToCanvas(client),
          client,
          pointerType: event.pointerType || "mouse",
          modifiers: readModifiers(event)
        });
      }
    },
    [refs, screenToCanvas]
  );

  const handleDoubleClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const viewportEl = refs.viewportRef.current;
      if (!isInsideViewport(viewportEl, event.target)) {
        return;
      }
      if (hasInteractiveOptOut(event.target, "select", viewportEl)) {
        return;
      }
      const client: CanvasPoint = { x: event.clientX, y: event.clientY };
      const canvasPoint = screenToCanvas(client);
      const hit = hitTestStageItems({
        target: event.target,
        viewportEl,
        canvasPoint,
        paintOrder: refs.paintOrderRef.current,
        absRects: refs.resolvedAbsRectsRef.current,
        specs: refs.specsRef.current,
        zoom: cameraRefs.cameraRef.current.zoom
      });
      refs.portRef.current.onPointerIntent?.({
        kind: "doubleClick",
        itemId: hit?.id ?? null,
        at: canvasPoint,
        client,
        pointerType: refs.lastPointerTypeRef.current,
        modifiers: readModifiers(event)
      });
    },
    [cameraRefs, refs, screenToCanvas]
  );

  const handleContextMenu = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const viewportEl = refs.viewportRef.current;
      if (!isInsideViewport(viewportEl, event.target)) {
        return;
      }
      if (!panButtons.includes(2)) {
        return;
      }
      if (isTextEditableTarget(event.target, viewportEl)) {
        return;
      }
      event.preventDefault();
    },
    [panButtons, refs]
  );

  return {
    handlePointerUp,
    handlePointerCancel,
    handleLostPointerCapture,
    handlePointerLeave,
    handleDoubleClick,
    handleContextMenu
  };
}
