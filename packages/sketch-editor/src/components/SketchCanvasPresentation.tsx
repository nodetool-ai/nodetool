/**
 * SketchCanvasPresentation
 *
 * Purely presentational layer extracted from SketchCanvas.
 * Renders the stacked canvas elements (bootstrap, display, overlay,
 * selection, cursor, gizmo), resize handles, and the info bar.
 *
 * No new state ownership — receives all layout/chrome data as props.
 */

import React, { memo } from "react";
import { FlexRow } from "@nodetool-ai/ui";
import "../styles.css";
import { useSketchStore } from "./state/index.js";
import type { Point, SketchTool } from "./types/index.js";
import SketchCanvasResizeHandles from "./SketchCanvasResizeHandles.js";
import { selectionAntCanvasMarginCssPx } from "./sketchCanvasHooks/index.js";
import { TransformGizmo } from "./transform/gizmo/TransformGizmo.js";
import { useSketchSlots } from "../slots.js";
import type { TransformTool } from "./tools/TransformTool.js";
import { canvasTransformStyle } from "./sketchCanvasPresentation.helpers.js";

// ─── Props ───────────────────────────────────────────────────────────────────

export interface SketchCanvasPresentationProps {
  // ── Refs (assigned by orchestration) ──────────────────────────────
  containerRef: React.RefObject<HTMLDivElement | null>;
  bootstrapDisplayRef: React.RefObject<HTMLCanvasElement | null>;
  displayCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  overlayCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  selectionGpuCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  selectionCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  cursorCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  gizmoCanvasRef: React.RefObject<HTMLCanvasElement | null>;

  /** TransformTool singleton — drives the React SVG gizmo. */
  transformTool: TransformTool;

  // ── Layout data ────────────────────────────────────────────────────
  canvasWidth: number;
  canvasHeight: number;
  zoom: number;
  pan: Point;
  interactionTool: SketchTool;
  /** Resolved CSS cursor for the root container (tool + pan modifiers). */
  containerCursor: string;
  bootstrapPhaseActive: boolean;
  backend: "webgpu" | "canvas2d";

  // ── Info bar data ──────────────────────────────────────────────────
  /**
   * Floating bottom-center info pill (dimensions / zoom / cursor). Defaults to
   * true; the standalone editor hides it because its full-width status bar
   * already shows this information.
   */
  showInfoBar?: boolean;

  // ── Event handlers (from orchestration / SketchCanvas) ─────────────
  onPointerDown: (e: React.PointerEvent) => void;
  onPointerMove: (e: React.PointerEvent) => void;
  onPointerUp: (e: React.PointerEvent) => void;
  onPointerCancel?: (e: React.PointerEvent) => void;
  onDoubleClick: (e: React.MouseEvent) => void;
  onPointerLeave: () => void;
  onMouseLeave: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onDragOver: (e: React.DragEvent) => void;
  onDrop: (e: React.DragEvent) => void;

  // ── Optional chrome ────────────────────────────────────────────────
  onCanvasResizeStart?: () => void;
  onCanvasResize?: (
    width: number,
    height: number,
    options?: { translateLayers?: Point; resizeFromCenter?: boolean }
  ) => void;
  className?: string;
  /**
   * Document-space chrome rendered above the layer pixels and below the
   * selection/cursor/gizmo canvases. Positioned children use raw document
   * coordinates — the shared pan/zoom transform maps them onto the artboard.
   */
  docOverlay?: React.ReactNode;
}

// ─── Cursor readout ──────────────────────────────────────────────────────────

/**
 * Subscribes to the store cursor position itself so pointer moves re-render
 * only this span — not the canvas component tree.
 */
const CursorPosReadout = memo(function CursorPosReadout() {
  const cursorDocPos = useSketchStore((s) => s.cursorDocPos);
  if (cursorDocPos === null) {
    return null;
  }
  return (
    <span className="nt-sketch-canvas__cursor-pos">
      {cursorDocPos.x}, {cursorDocPos.y}
    </span>
  );
});

// ─── Component ───────────────────────────────────────────────────────────────

const SketchCanvasPresentation = memo<SketchCanvasPresentationProps>(
  function SketchCanvasPresentation(props) {
    const { SelectionActionBar } = useSketchSlots();
    const {
      containerRef,
      bootstrapDisplayRef,
      displayCanvasRef,
      overlayCanvasRef,
      selectionGpuCanvasRef,
      selectionCanvasRef,
      cursorCanvasRef,
      gizmoCanvasRef,
      transformTool,
      canvasWidth,
      canvasHeight,
      zoom,
      pan,
      containerCursor,
      bootstrapPhaseActive,
      backend,
      showInfoBar = true,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onDoubleClick,
      onPointerLeave,
      onMouseLeave,
      onContextMenu,
      onDragOver,
      onDrop,
      onCanvasResizeStart,
      onCanvasResize,
      className: rootClassName,
      docOverlay
    } = props;

    const canvasStyle = canvasTransformStyle(pan, zoom);
    const selectionAntMarginPx = selectionAntCanvasMarginCssPx(zoom);
    const selectionAntStyle: React.CSSProperties = {
      top: -selectionAntMarginPx,
      left: -selectionAntMarginPx,
      width: `calc(100% + ${2 * selectionAntMarginPx}px)`,
      height: `calc(100% + ${2 * selectionAntMarginPx}px)`
    };
    const selectionGpuHidden = backend !== "webgpu" || bootstrapPhaseActive;

    return (
      <div
        ref={containerRef}
        className={
          rootClassName
            ? `sketch-canvas nt-sketch-canvas ${rootClassName}`
            : "sketch-canvas nt-sketch-canvas"
        }
        style={{ cursor: containerCursor }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onDoubleClick={onDoubleClick}
        onPointerLeave={onPointerLeave}
        onMouseLeave={onMouseLeave}
        onContextMenu={onContextMenu}
        onDragOver={onDragOver}
        onDrop={onDrop}
      >
        <div className="sketch-canvas__doc-stack">
          <canvas
            ref={bootstrapDisplayRef}
            className={
              bootstrapPhaseActive
                ? "sketch-canvas__bootstrap"
                : "sketch-canvas__bootstrap nt-sketch-canvas__hidden"
            }
            width={canvasWidth}
            height={canvasHeight}
            style={canvasStyle}
          />
          <canvas
            ref={displayCanvasRef}
            className={
              bootstrapPhaseActive
                ? "sketch-canvas__display nt-sketch-canvas__transparent"
                : "sketch-canvas__display"
            }
            width={canvasWidth}
            height={canvasHeight}
            style={canvasStyle}
          />
          {/* Overlay canvas for shape/gradient/crop preview (document space). */}
          <canvas
            ref={overlayCanvasRef}
            className="sketch-canvas__overlay"
            width={canvasWidth}
            height={canvasHeight}
            style={canvasStyle}
          />
          {/* Document-space DOM overlay (e.g. generation effects). Shares the
              canvas transform so its children position in document pixels. */}
          {docOverlay && (
            <div
              className="sketch-canvas__doc-overlay"
              style={{
                width: canvasWidth,
                height: canvasHeight,
                transform: canvasStyle.transform
              }}
            >
              {docOverlay}
            </div>
          )}
        </div>
        {/* Screen-resolution canvas for selection marching ants. */}
        <canvas
          ref={selectionGpuCanvasRef}
          className={
            selectionGpuHidden
              ? "sketch-canvas__selection-gpu cursor-overlay nt-sketch-canvas__hidden"
              : "sketch-canvas__selection-gpu cursor-overlay"
          }
          style={selectionAntStyle}
        />
        <canvas
          ref={selectionCanvasRef}
          className="sketch-canvas__selection cursor-overlay"
          style={selectionAntStyle}
        />
        {/* Cursor canvas for brush size preview */}
        <canvas
          ref={cursorCanvasRef}
          className="sketch-canvas__cursor cursor-overlay"
        />
        {/* Gizmo canvas — MoveTool / CropTool still paint here imperatively. */}
        <canvas
          ref={gizmoCanvasRef}
          className="sketch-canvas__gizmo cursor-overlay"
        />
        {/* React/SVG gizmo for the TransformTool (declarative, viewport-aware). */}
        <TransformGizmo containerRef={containerRef} tool={transformTool} />
        {/* Floating contextual toolbar anchored to the active selection. */}
        {SelectionActionBar && <SelectionActionBar containerRef={containerRef} />}
        {/* Canvas resize handles */}
        {onCanvasResize && (
          <SketchCanvasResizeHandles
            canvasWidth={canvasWidth}
            canvasHeight={canvasHeight}
            zoom={zoom}
            pan={pan}
            onResizeStart={onCanvasResizeStart}
            onResize={onCanvasResize}
          />
        )}
        {/* Canvas info bar — hidden in the standalone editor, which uses the
            full-width status bar instead. */}
        {showInfoBar && (
          <FlexRow className="sketch-canvas__info-bar">
            <span>
              {canvasWidth} × {canvasHeight}
            </span>
            <span>{Math.round(zoom * 100)}%</span>
            <CursorPosReadout />
          </FlexRow>
        )}
      </div>
    );
  }
);

export default SketchCanvasPresentation;
