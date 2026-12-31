/**
 * Stage layer components: Layer 3 culled/pinned item tile layer and
 * Layer 5 ref-driven 120Hz SVG ink/arrow preview and screen-space marquee overlay.
 */

import type { CSSProperties, ReactElement, RefObject } from "react";
import type { Camera } from "@nodetool-ai/canvas-core/camera";
import type { Rect } from "@nodetool-ai/canvas-core/layout";
import { resolveItemResizeConfig } from "./geometry.js";
import { StageTile } from "./StageTile.js";
import type { ItemSpec, StageItem, StageLabels, StageToolId } from "./types.js";

export interface StageItemsLayerProps {
  readonly paintOrder: readonly StageItem[];
  readonly resolvedAbsRects: ReadonlyMap<string, Rect>;
  readonly specs: ReadonlyMap<string, ItemSpec<never>>;
  readonly selectedSet: ReadonlySet<string>;
  readonly previewingIds: ReadonlySet<string>;
  readonly focusedId: string | null;
  readonly editingId: string | null | undefined;
  readonly tabStop: string | undefined;
  readonly forcedVisibleId: string | null;
  readonly editable: boolean;
  readonly effectiveTool: StageToolId;
  readonly zoom: number;
  readonly labels: StageLabels;
  readonly layerTransform: CSSProperties;
  readonly isInViewport: (rect: Rect) => boolean;
  readonly registerAutoHeight: (id: string, el: HTMLElement | null) => void;
}

export function StageItemsLayer(props: StageItemsLayerProps): ReactElement {
  const {
    paintOrder,
    resolvedAbsRects,
    specs,
    selectedSet,
    previewingIds,
    focusedId,
    editingId,
    tabStop,
    forcedVisibleId,
    editable,
    effectiveTool,
    zoom,
    labels,
    layerTransform,
    isInViewport,
    registerAutoHeight
  } = props;

  return (
    <div className="nt-stage-layer" data-stage-layer="items" style={layerTransform}>
      {paintOrder.map((item) => {
        const absRect = resolvedAbsRects.get(item.id);
        if (!absRect) {
          return null;
        }
        const spec = specs.get(item.type);
        const isSelected = selectedSet.has(item.id);
        const isFocused = focusedId === item.id;
        const isEditing = editingId === item.id;
        const isPreviewing = previewingIds.has(item.id);
        const isTabStop = tabStop === item.id;
        const pinned =
          isSelected ||
          isFocused ||
          isEditing ||
          isPreviewing ||
          isTabStop ||
          forcedVisibleId === item.id;

        if (
          !pinned &&
          !isInViewport(absRect) &&
          spec?.canCull?.(item as StageItem<never>, {
            selected: isSelected,
            focused: isFocused,
            editing: isEditing,
            isPreviewing,
            isTabStop
          }) === true
        ) {
          return null;
        }

        const resizeConfig = resolveItemResizeConfig(spec, item);
        const showResizeHandles =
          isSelected &&
          editable &&
          !item.locked &&
          effectiveTool === "select" &&
          resizeConfig !== null &&
          resizeConfig.handles.length > 0;

        return (
          <StageTile
            key={item.id}
            item={item}
            absoluteRect={absRect}
            spec={spec}
            selected={isSelected}
            focused={isFocused}
            editable={editable}
            showResizeHandles={showResizeHandles}
            resizeConfig={resizeConfig}
            isPreviewing={isPreviewing}
            isTabStop={isTabStop}
            zoom={zoom}
            labels={labels}
            registerAutoHeight={registerAutoHeight}
          />
        );
      })}
    </div>
  );
}

export interface StagePreviewLayerProps {
  readonly camera: Camera;
  readonly arrowMarkerId: string;
  readonly previewSvgRef: RefObject<SVGSVGElement | null>;
  readonly inkPathRef: RefObject<SVGPathElement | null>;
  readonly arrowLineRef: RefObject<SVGLineElement | null>;
  readonly marqueeRef: RefObject<HTMLDivElement | null>;
}

export function StagePreviewLayer(props: StagePreviewLayerProps): ReactElement {
  const { camera, arrowMarkerId, previewSvgRef, inkPathRef, arrowLineRef, marqueeRef } = props;

  return (
    <div className="nt-stage-preview-layer" data-stage-layer="preview">
      <svg
        ref={previewSvgRef}
        className="nt-stage-preview-svg"
        aria-hidden="true"
        width="100%"
        height="100%"
      >
        <defs>
          <marker
            id={arrowMarkerId}
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="5"
            markerHeight="5"
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" />
          </marker>
        </defs>
        <g transform={`translate(${camera.x} ${camera.y}) scale(${camera.zoom})`}>
          <path
            ref={inkPathRef}
            d=""
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ display: "none" }}
          />
          <line
            ref={arrowLineRef}
            stroke="currentColor"
            strokeLinecap="round"
            markerEnd={`url(#${arrowMarkerId})`}
            style={{ display: "none" }}
          />
        </g>
      </svg>
      <div
        ref={marqueeRef}
        className="nt-stage-marquee"
        data-stage-marquee=""
        style={{ display: "none" }}
      />
    </div>
  );
}
