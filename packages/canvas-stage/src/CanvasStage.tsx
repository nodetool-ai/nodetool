/**
 * Headless React infinite canvas stage shell.
 * Composes camera control, autoHeight measurement, pointer gestures,
 * focus/keyboard/drop handling, and renders the 8-layer slot stack.
 */

import {
  type CSSProperties,
  type ReactElement,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState
} from "react";
import { inViewport } from "@nodetool-ai/canvas-core/camera";
import type { CanvasPoint } from "@nodetool-ai/canvas-core/gestures";
import { absoluteRects, sortPaintOrder } from "@nodetool-ai/canvas-core/layout";
import {
  StageCameraContext,
  type StageCameraContextValue,
  StageItemsContext,
  type StageItemsContextValue
} from "./context.js";
import { resolveVisibleItems } from "./geometry.js";
import {
  type ActiveGesture,
  applyPreviewToItems,
  buildViewportStyle,
  collectPreviewingIds,
  DEFAULT_PAN_BUTTONS,
  getZoomLimits,
  IDLE_PREVIEW,
  type PinchState,
  type PreviewState,
  type StageCameraRefs,
  type StageMutableRefs
} from "./stageGestureTypes.js";
import { StageItemsLayer, StagePreviewLayer } from "./StageOverlays.js";
import type {
  CanvasStageProps,
  StageHandle,
  StageItem,
  StageSlotContext
} from "./types.js";
import { useAutoHeight } from "./useAutoHeight.js";
import { useStageCameraController } from "./useStageCameraController.js";
import { useStageGestures } from "./useStageGestures.js";
import { useStageKeyboardAndDrop } from "./useStageKeyboardAndDrop.js";

export function CanvasStage(props: CanvasStageProps): ReactElement {
  const {
    ref: handleRef,
    port,
    specs,
    tools,
    interaction,
    background = "dots",
    tabStop,
    onKeyDown: hostOnKeyDown,
    onFocus: hostOnFocus,
    underlay,
    edges,
    overlay,
    screenOverlay,
    emptyState
  } = props;

  const viewportRef = useRef<HTMLDivElement>(null);
  const inkPathRef = useRef<SVGPathElement>(null);
  const arrowLineRef = useRef<SVGLineElement>(null);
  const previewSvgRef = useRef<SVGSVGElement>(null);
  const marqueeRef = useRef<HTMLDivElement>(null);
  const arrowMarkerId = useId();

  const [preview, setPreview] = useState<PreviewState>(IDLE_PREVIEW);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const portRef = useRef(port);
  portRef.current = port;
  const specsRef = useRef(specs);
  specsRef.current = specs;
  const toolsRef = useRef(tools);
  toolsRef.current = tools;
  const interactionRef = useRef(interaction);
  interactionRef.current = interaction;

  const zoomLimits = useMemo(() => getZoomLimits(port.limits), [port.limits]);
  const zoomLimitsRef = useRef(zoomLimits);
  zoomLimitsRef.current = zoomLimits;
  const panButtons = interaction?.panButtons ?? DEFAULT_PAN_BUTTONS;

  // Resolve visible items + preview overlays so slots, tiles, and hooks share live geometry.
  const visibleBaseItems = useMemo(() => resolveVisibleItems(port.items), [port.items]);
  const visibleBaseItemsById = useMemo(
    () => new Map<string, StageItem>(visibleBaseItems.map((item) => [item.id, item])),
    [visibleBaseItems]
  );
  const visibleBaseItemsByIdRef = useRef(visibleBaseItemsById);
  visibleBaseItemsByIdRef.current = visibleBaseItemsById;
  const previewRef = useRef(preview);
  previewRef.current = preview;

  const resolvedItems = useMemo(
    () => applyPreviewToItems(visibleBaseItems, preview),
    [visibleBaseItems, preview]
  );

  const paintOrder = useMemo(() => sortPaintOrder(resolvedItems), [resolvedItems]);
  const resolvedAbsRects = useMemo(() => absoluteRects(resolvedItems), [resolvedItems]);
  const resolvedItemsById = useMemo(
    () => new Map<string, StageItem>(resolvedItems.map((item) => [item.id, item])),
    [resolvedItems]
  );

  const paintOrderRef = useRef(paintOrder);
  paintOrderRef.current = paintOrder;
  const resolvedItemsRef = useRef(resolvedItems);
  resolvedItemsRef.current = resolvedItems;
  const resolvedAbsRectsRef = useRef(resolvedAbsRects);
  resolvedAbsRectsRef.current = resolvedAbsRects;
  const resolvedItemsByIdRef = useRef(resolvedItemsById);
  resolvedItemsByIdRef.current = resolvedItemsById;

  const gestureTokenRef = useRef(0);
  const gestureRef = useRef<ActiveGesture | null>(null);
  const contactsRef = useRef(new Map<number, CanvasPoint>());
  const capturedPointersRef = useRef(new Set<number>());
  const pinchRef = useRef<PinchState | null>(null);
  const hoveredIdRef = useRef<string | null>(null);
  const lastPointerTypeRef = useRef<string>("mouse");

  const refs: StageMutableRefs = useMemo(
    () => ({
      viewportRef,
      mountedRef,
      portRef,
      specsRef,
      toolsRef,
      interactionRef,
      zoomLimitsRef,
      visibleBaseItemsByIdRef,
      previewRef,
      paintOrderRef,
      resolvedItemsRef,
      resolvedAbsRectsRef,
      resolvedItemsByIdRef,
      gestureTokenRef,
      gestureRef,
      contactsRef,
      capturedPointersRef,
      pinchRef,
      hoveredIdRef,
      lastPointerTypeRef
    }),
    []
  );

  const {
    size,
    sizeRef,
    camera,
    cameraRef,
    applyCamera,
    cancelCameraAnimation,
    endWheelGesture,
    setCameraWithOptions,
    screenToCanvas,
    canvasToScreen,
    fitView
  } = useStageCameraController({ port, refs, resolvedAbsRects, zoomLimits });

  const cameraRefs: StageCameraRefs = useMemo(
    () => ({ sizeRef, cameraRef }),
    [cameraRef, sizeRef]
  );

  const { autoHeightByIdRef, registerAutoHeight } = useAutoHeight({
    refs,
    preview,
    setPreview
  });

  // Break keyboard <-> gestures wiring cleanly via stable ref to cancelGesture.
  const cancelGestureRef = useRef<() => boolean>(() => false);
  const cancelActiveGesture = useCallback(() => cancelGestureRef.current(), []);
  const {
    focusedId,
    forcedVisibleId,
    spacePanActive,
    dropping,
    focusItem,
    handleKeyDown,
    handleKeyUp,
    handleFocus,
    handleBlur,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    handlePaste
  } = useStageKeyboardAndDrop({
    refs,
    cameraRefs,
    cancelGesture: cancelActiveGesture,
    setCameraWithOptions,
    screenToCanvas,
    hostOnKeyDown,
    hostOnFocus
  });

  const gestures = useStageGestures({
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
  });
  cancelGestureRef.current = gestures.cancelGesture;

  useImperativeHandle(
    handleRef,
    (): StageHandle => ({
      getCamera: () => cameraRef.current,
      getSize: () => sizeRef.current,
      setCamera: setCameraWithOptions,
      fitView,
      screenToCanvas,
      canvasToScreen,
      focusItem,
      cancelGesture: gestures.cancelGesture,
      isGestureActive: gestures.isGestureActive,
      getSpecs: () => specsRef.current
    }),
    [
      cameraRef,
      canvasToScreen,
      fitView,
      focusItem,
      gestures.cancelGesture,
      gestures.isGestureActive,
      screenToCanvas,
      setCameraWithOptions,
      sizeRef
    ]
  );

  // Derived rendering values.
  const effectiveTool = port.editable ? port.tool : "pan";
  const customTool =
    effectiveTool !== "select" &&
    effectiveTool !== "pan" &&
    effectiveTool !== "ink" &&
    effectiveTool !== "arrow"
      ? tools?.get(effectiveTool)
      : undefined;

  const viewportStyle = buildViewportStyle(
    camera,
    background,
    customTool?.cursor,
    spacePanActive,
    gestures.isPanning
  );

  const layerTransform: CSSProperties = {
    transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`
  };

  const selectedSet = useMemo(() => new Set(port.selectedIds), [port.selectedIds]);
  const previewingIds = useMemo(() => collectPreviewingIds(preview), [preview]);

  const isInViewport = useMemo(() => inViewport(camera, size), [camera, size]);

  const slotContext: StageSlotContext = useMemo(
    () => ({
      items: resolvedItems,
      itemsById: resolvedItemsById,
      absoluteRects: resolvedAbsRects,
      camera,
      size,
      selectedIds: port.selectedIds,
      isInteracting: gestures.isInteracting
    }),
    [
      camera,
      gestures.isInteracting,
      port.selectedIds,
      resolvedAbsRects,
      resolvedItems,
      resolvedItemsById,
      size
    ]
  );

  const itemsContextValue: StageItemsContextValue = useMemo(
    () => ({
      items: resolvedItems,
      itemsById: resolvedItemsById,
      absoluteRects: resolvedAbsRects
    }),
    [resolvedAbsRects, resolvedItems, resolvedItemsById]
  );

  const cameraContextValue: StageCameraContextValue = useMemo(
    () => ({ camera, size, canvasToScreen, screenToCanvas }),
    [camera, canvasToScreen, screenToCanvas, size]
  );

  const hasTabStopTile = useMemo(
    () => tabStop !== undefined && paintOrder.some((item) => item.id === tabStop),
    [paintOrder, tabStop]
  );

  return (
    <div className="nt-stage-root">
      <StageItemsContext.Provider value={itemsContextValue}>
        <StageCameraContext.Provider value={cameraContextValue}>
          <div
            ref={viewportRef}
            className="nt-stage-viewport"
            role="application"
            aria-label={port.labels.viewport}
            aria-description={port.labels.viewportDescription}
            tabIndex={hasTabStopTile ? -1 : 0}
            data-canvas-viewport=""
            data-tool={effectiveTool}
            data-read-only={!port.editable || undefined}
            data-background={background}
            data-space-pan={spacePanActive || undefined}
            data-panning={gestures.isPanning || undefined}
            data-dropping={dropping || undefined}
            style={viewportStyle}
            onPointerDown={gestures.handlePointerDown}
            onPointerMove={gestures.handlePointerMove}
            onPointerUp={gestures.handlePointerUp}
            onPointerCancel={gestures.handlePointerCancel}
            onLostPointerCapture={gestures.handleLostPointerCapture}
            onPointerLeave={gestures.handlePointerLeave}
            onDoubleClick={gestures.handleDoubleClick}
            onContextMenu={gestures.handleContextMenu}
            onKeyDown={handleKeyDown}
            onKeyUp={handleKeyUp}
            onFocus={handleFocus}
            onBlur={handleBlur}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            onPaste={handlePaste}
          >
            {underlay && (
              <div className="nt-stage-underlay" data-stage-layer="underlay" style={layerTransform}>
                {underlay(slotContext)}
              </div>
            )}

            <StageItemsLayer
              paintOrder={paintOrder}
              resolvedAbsRects={resolvedAbsRects}
              specs={specs}
              selectedSet={selectedSet}
              previewingIds={previewingIds}
              focusedId={focusedId}
              editingId={port.editingId}
              tabStop={tabStop}
              forcedVisibleId={forcedVisibleId}
              editable={port.editable}
              effectiveTool={effectiveTool}
              zoom={camera.zoom}
              labels={port.labels}
              layerTransform={layerTransform}
              isInViewport={isInViewport}
              registerAutoHeight={registerAutoHeight}
            />

            {edges && (
              <div className="nt-stage-edges" data-stage-layer="edges" style={layerTransform}>
                {edges(slotContext)}
              </div>
            )}

            <StagePreviewLayer
              camera={camera}
              arrowMarkerId={arrowMarkerId}
              previewSvgRef={previewSvgRef}
              inkPathRef={inkPathRef}
              arrowLineRef={arrowLineRef}
              marqueeRef={marqueeRef}
            />

            {overlay && (
              <div className="nt-stage-overlay" data-stage-layer="overlay" style={layerTransform}>
                {overlay(slotContext)}
              </div>
            )}

            {screenOverlay && (
              <div className="nt-stage-screen-overlay" data-stage-layer="screen-overlay">
                {screenOverlay(slotContext)}
              </div>
            )}

            {emptyState && (
              <div className="nt-stage-empty" data-stage-layer="empty-state">
                {emptyState}
              </div>
            )}
          </div>
        </StageCameraContext.Provider>
      </StageItemsContext.Provider>
    </div>
  );
}
