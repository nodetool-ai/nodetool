/**
 * Core item spec factory for note, text, frame, image, ink, and arrow.
 * Zero hardcoded UI or accessibility strings; all labels come from StageLabels.
 */

import { useId } from "react";
import type { CanvasPoint, StrokePoint } from "@nodetool-ai/canvas-core/gestures";
import type { Rect } from "@nodetool-ai/canvas-core/layout";
import {
  buildSvgPath,
  pointToPolylineDistance,
  pointToSegmentDistance
} from "./geometry.js";
import type {
  CoreArrowData,
  CoreFrameData,
  CoreImageData,
  CoreInkData,
  CoreItemSpecsOptions,
  CoreNoteData,
  CoreTextData,
  ItemCullState,
  ItemResizeConfig,
  ItemSpec,
  ResizeHandle,
  StageItem,
  StageLabels
} from "./types.js";

export type {
  CoreNoteData,
  CoreTextData,
  CoreFrameData,
  CoreImageData,
  CoreInkData,
  CoreArrowData,
  CoreItemSpecsOptions
};

type CoreKind = "note" | "text" | "frame" | "image" | "ink" | "arrow";

const ALL_HANDLES: readonly ResizeHandle[] = ["n", "ne", "e", "se", "s", "sw", "w", "nw"];

const DEFAULT_RESIZE: Record<CoreKind, ItemResizeConfig> = {
  note: { handles: ALL_HANDLES, min: { width: 80, height: 48 } },
  text: { handles: ALL_HANDLES, min: { width: 64, height: 32 } },
  frame: { handles: ALL_HANDLES, min: { width: 120, height: 80 } },
  image: { handles: ALL_HANDLES, keepAspect: "shift", min: { width: 32, height: 32 } },
  ink: { handles: ALL_HANDLES, min: { width: 16, height: 16 } },
  arrow: { handles: ALL_HANDLES, min: { width: 16, height: 16 } }
};

function idleCanCull(_item: StageItem<unknown>, state: ItemCullState): boolean {
  return !state.selected && !state.focused && !state.editing && !state.isPreviewing && !state.isTabStop;
}

function isCssColorValue(color: string | undefined): boolean {
  if (!color) {
    return false;
  }
  return /^(?:var\(|rgb\(|rgba\(|hsl\(|hsla\(|oklch\(|oklab\(|color-mix\(|#)/i.test(color.trim());
}

function toLocalPoint(
  point: Readonly<CanvasPoint>,
  width: number,
  height: number,
  space: "normalized" | "local" | undefined
): CanvasPoint {
  if (space === "local") {
    return { x: point.x, y: point.y };
  }
  return { x: point.x * width, y: point.y * height };
}

function strokeHitTolerance(strokeWidth: number, zoom: number): number {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const safeWidth = Number.isFinite(strokeWidth) && strokeWidth > 0 ? strokeWidth : 0;
  return Math.max(6 / safeZoom, safeWidth / 2);
}

function InkSvg({
  data,
  width,
  height
}: {
  readonly data: CoreInkData;
  readonly width: number;
  readonly height: number;
}) {
  const points: StrokePoint[] = data.points.map((p) => {
    const local = toLocalPoint(p, width, height, data.coordinateSpace);
    return [local.x, local.y];
  });
  const strokeColor = isCssColorValue(data.color) ? data.color : "currentColor";
  return (
    <svg
      aria-hidden="true"
      className="nt-stage-stroke"
      viewBox={`0 0 ${Math.max(1, width)} ${Math.max(1, height)}`}
      width={width}
      height={height}
    >
      <path
        className="nt-stage-stroke-path"
        d={buildSvgPath(points)}
        fill="none"
        stroke={strokeColor}
        strokeWidth={data.strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ArrowSvg({
  data,
  width,
  height
}: {
  readonly data: CoreArrowData;
  readonly width: number;
  readonly height: number;
}) {
  const markerId = useId();
  const from = toLocalPoint(data.from, width, height, data.coordinateSpace);
  const to = toLocalPoint(data.to, width, height, data.coordinateSpace);
  const strokeColor = isCssColorValue(data.color) ? data.color : "currentColor";
  return (
    <svg
      aria-hidden="true"
      className="nt-stage-stroke"
      viewBox={`0 0 ${Math.max(1, width)} ${Math.max(1, height)}`}
      width={width}
      height={height}
    >
      <defs>
        <marker
          id={markerId}
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="5"
          markerHeight="5"
          orient="auto-start-reverse"
        >
          <path d="M 0 0 L 10 5 L 0 10 z" fill={strokeColor} />
        </marker>
      </defs>
      <line
        className="nt-stage-stroke-path"
        x1={from.x}
        y1={from.y}
        x2={to.x}
        y2={to.y}
        fill="none"
        stroke={strokeColor}
        strokeWidth={data.strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        markerEnd={`url(#${markerId})`}
      />
    </svg>
  );
}

function resolveResizeOption(
  options: CoreItemSpecsOptions,
  kind: CoreKind
): ItemResizeConfig | undefined {
  if (options.resize && Object.hasOwn(options.resize, kind)) {
    return options.resize[kind] ?? undefined;
  }
  return DEFAULT_RESIZE[kind];
}

function labelForKind(labels: StageLabels, kind: CoreKind): string {
  return labels.itemKinds[kind] ?? "";
}

/**
 * Create the six built-in core ItemSpecs (`note`, `text`, `frame`, `image`, `ink`, `arrow`).
 */
export function createCoreItemSpecs(options: CoreItemSpecsOptions): Map<string, ItemSpec<never>> {
  const noteSpec: ItemSpec<CoreNoteData> = {
    type: "note",
    resize: resolveResizeOption(options, "note"),
    canCull: idleCanCull,
    getAccessibleLabel: (item, labels) => item.data.text || labelForKind(labels, "note"),
    render: ({ item }) => <span className="nt-stage-card-text">{item.data.text}</span>
  };

  const textSpec: ItemSpec<CoreTextData> = {
    type: "text",
    resize: resolveResizeOption(options, "text"),
    canCull: idleCanCull,
    getAccessibleLabel: (item, labels) => item.data.text || labelForKind(labels, "text"),
    render: ({ item }) => <span className="nt-stage-card-text">{item.data.text}</span>
  };

  const frameSpec: ItemSpec<CoreFrameData> = {
    type: "frame",
    resize: resolveResizeOption(options, "frame"),
    carriesContained: true,
    canCull: idleCanCull,
    getAccessibleLabel: (item, labels) => item.data.title || labelForKind(labels, "frame"),
    render: ({ item }) => <span className="nt-stage-frame-title">{item.data.title}</span>
  };

  const imageSpec: ItemSpec<CoreImageData> = {
    type: "image",
    resize: resolveResizeOption(options, "image"),
    canCull: idleCanCull,
    getAccessibleLabel: (item, labels) => item.data.alt || labelForKind(labels, "image"),
    render: (ctx) => options.renderImage(ctx, options.labels)
  };

  const inkSpec: ItemSpec<CoreInkData> = {
    type: "ink",
    resize: resolveResizeOption(options, "ink"),
    canCull: idleCanCull,
    getAccessibleLabel: (_item, labels) => labelForKind(labels, "ink"),
    hitTest: (item: StageItem<CoreInkData>, point: CanvasPoint, absoluteRect: Rect, zoom: number) => {
      const localPoint: CanvasPoint = {
        x: point.x - absoluteRect.x,
        y: point.y - absoluteRect.y
      };
      const localPoints = item.data.points.map((p) =>
        toLocalPoint(p, absoluteRect.width, absoluteRect.height, item.data.coordinateSpace)
      );
      return (
        pointToPolylineDistance(localPoint, localPoints) <=
        strokeHitTolerance(item.data.strokeWidth, zoom)
      );
    },
    render: ({ item }) => <InkSvg data={item.data} width={item.width} height={item.height} />
  };

  const arrowSpec: ItemSpec<CoreArrowData> = {
    type: "arrow",
    resize: resolveResizeOption(options, "arrow"),
    canCull: idleCanCull,
    getAccessibleLabel: (_item, labels) => labelForKind(labels, "arrow"),
    hitTest: (
      item: StageItem<CoreArrowData>,
      point: CanvasPoint,
      absoluteRect: Rect,
      zoom: number
    ) => {
      const localPoint: CanvasPoint = {
        x: point.x - absoluteRect.x,
        y: point.y - absoluteRect.y
      };
      const from = toLocalPoint(
        item.data.from,
        absoluteRect.width,
        absoluteRect.height,
        item.data.coordinateSpace
      );
      const to = toLocalPoint(
        item.data.to,
        absoluteRect.width,
        absoluteRect.height,
        item.data.coordinateSpace
      );
      return (
        pointToSegmentDistance(localPoint, from, to) <=
        strokeHitTolerance(item.data.strokeWidth, zoom)
      );
    },
    render: ({ item }) => <ArrowSvg data={item.data} width={item.width} height={item.height} />
  };

  return new Map<string, ItemSpec<never>>([
    ["note", noteSpec],
    ["text", textSpec],
    ["frame", frameSpec],
    ["image", imageSpec],
    ["ink", inkSpec],
    ["arrow", arrowSpec]
  ]);
}
