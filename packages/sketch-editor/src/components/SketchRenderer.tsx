import React, { memo, useEffect, useMemo, useRef, useState } from "react";
import { useSketchTranslation as useTranslation } from "../i18n.js";

import {
  Caption,
  FlexColumn,
  PADDING
} from "@nodetool-ai/ui";
import "../styles.css";
import { useCompositing } from "./sketchCanvasHooks/index.js";
import type { ActiveStrokeInfo } from "./rendering/index.js";
import {
  normalizeSketchDocument,
  type LayerTransform,
  type SketchDocument
} from "./types/index.js";

export interface SketchRendererProps {
  document: SketchDocument;
  className?: string;
  ariaLabel?: string;
  isolatedLayerId?: string | null;
  showDimensions?: boolean;
  /**
   * Pin compositing to Canvas2D instead of upgrading to WebGPU. A WebGPU
   * canvas does not survive an out-of-frame screenshot, so the demo harness —
   * which renders one document state per video frame and captures it — reads
   * back empty without this. Interactive editors leave it off.
   */
  preferCanvas2d?: boolean;
}

const getViewportScale = (
  viewportWidth: number,
  viewportHeight: number,
  canvasWidth: number,
  canvasHeight: number
): number => {
  if (viewportWidth <= 0 || viewportHeight <= 0) {
    return 1;
  }
  return Math.min(viewportWidth / canvasWidth, viewportHeight / canvasHeight);
};

const SketchRenderer: React.FC<SketchRendererProps> = ({
  document,
  className,
  ariaLabel,
  isolatedLayerId = null,
  showDimensions = false,
  preferCanvas2d = false
}) => {
  const { t } = useTranslation();
  const resolvedAriaLabel = ariaLabel ?? t("i18n-next52.sketch.renderer.preview");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const activeStrokeRef = useRef<ActiveStrokeInfo | null>(null);
  const transformPreviewByLayerIdRef = useRef<Record<string, LayerTransform>>({});
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });

  const normalizedDocument = useMemo(
    () => normalizeSketchDocument(document),
    [document]
  );
  const canvasWidth = Math.max(1, Math.round(normalizedDocument.canvas.width));
  const canvasHeight = Math.max(1, Math.round(normalizedDocument.canvas.height));
  const viewportScale = useMemo(
    () =>
      getViewportScale(
        viewportSize.width,
        viewportSize.height,
        canvasWidth,
        canvasHeight
      ),
    [viewportSize.width, viewportSize.height, canvasWidth, canvasHeight]
  );

  const {
    bootstrapDisplayRef,
    displayCanvasRef,
    bootstrapPhaseActive,
    requestRedraw
  } = useCompositing({
    doc: normalizedDocument,
    zoom: viewportScale,
    isolatedLayerId,
    activeStrokeRef,
    transformPreviewByLayerIdRef,
    preferCanvas2d
  });

  useEffect(() => {
    const element = rootRef.current;
    if (!element || typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) {
        return;
      }
      const nextSize = {
        width: entry.contentRect.width,
        height: entry.contentRect.height
      };
      setViewportSize((currentSize) =>
        currentSize.width === nextSize.width && currentSize.height === nextSize.height
          ? currentSize
          : nextSize
      );
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    requestRedraw();
  }, [requestRedraw, canvasWidth, canvasHeight]);

  const rootClassName = className
    ? `sketch-renderer nt-sketch-renderer ${className}`
    : "sketch-renderer nt-sketch-renderer";
  const bootstrapClassName = bootstrapPhaseActive
    ? "sketch-renderer__canvas"
    : "sketch-renderer__canvas sketch-renderer__canvas--hidden";
  const displayClassName = bootstrapPhaseActive
    ? "sketch-renderer__canvas sketch-renderer__canvas--transparent"
    : "sketch-renderer__canvas";

  return (
    <div
      ref={rootRef}
      className={rootClassName}
      role="img"
      aria-label={resolvedAriaLabel}
      data-testid="sketch-renderer"
    >
      <canvas
        ref={bootstrapDisplayRef}
        className={bootstrapClassName}
        width={canvasWidth}
        height={canvasHeight}
        aria-hidden="true"
      />
      <canvas
        ref={displayCanvasRef}
        className={displayClassName}
        width={canvasWidth}
        height={canvasHeight}
        aria-hidden="true"
      />
      {showDimensions && (
        <FlexColumn
          className="sketch-renderer__meta"
          padding={PADDING.micro}
        >
          <Caption>
            {canvasWidth} × {canvasHeight}
          </Caption>
        </FlexColumn>
      )}
    </div>
  );
};

export default memo(SketchRenderer);
