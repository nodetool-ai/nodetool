/**
 * Shared viewport-CSS-pixel tag anchor computation, edge clamping, and
 * collision resolution used by both `<CanvasTagLayer>` (DOM) and
 * `canvasCapture.ts` (raster capture).
 */

import { isCanvasItemHidden, type CreativeCanvasState } from "./CreativeCanvasStore";
import {
  absoluteRect,
  absoluteRects,
  arrowGeometry,
  intersects,
  strokeWordsBox,
  type Rect
} from "./layout";
import type { CanvasItem } from "./types";

export const TAG_HEIGHT = 20;
export const TAG_GAP = 2;
export const TAG_FONT_SIZE = 14;
const TAG_CHAR_WIDTH = 9;
const TAG_HORIZONTAL_PADDING = 10;
/** Below this size in viewport CSS pixels an item is too small to need a name. */
const MIN_TAGGED_EDGE = 24;
const MAX_COLLISION_SHIFTS = 6;

export interface TagAnchor {
  id: string;
  tag: number;
  /** Anchor point in viewport CSS pixels (item top-left before tag offset). */
  x: number;
  y: number;
}

export interface PlacedTag {
  readonly id: string;
  readonly tag: number;
  /** Top-left x in viewport CSS pixels. */
  readonly x: number;
  /** Top-left y in viewport CSS pixels. */
  readonly y: number;
  /** Badge width in viewport CSS pixels. */
  readonly width: number;
  /** Badge height in viewport CSS pixels. */
  readonly height: number;
}

export interface TagViewportSize {
  readonly width: number;
  readonly height: number;
}

export type TagAnchorState = Pick<
  CreativeCanvasState,
  "items" | "relationships" | "tags" | "selectedIds"
> &
  Partial<Pick<CreativeCanvasState, "itemsById" | "hiddenParentIds">>;

/** Deterministic badge width in viewport CSS pixels shared by DOM and capture. */
export const estimateTagWidth = (tag: number): number =>
  Math.max(
    TAG_HEIGHT,
    String(tag).length * TAG_CHAR_WIDTH + TAG_HORIZONTAL_PADDING
  );

const visibleItemsForTags = (state: TagAnchorState): CanvasItem[] => {
  const byId =
    state.itemsById ??
    Object.fromEntries(state.items.map((item) => [item.id, item]));
  const hiddenParentIds = state.hiddenParentIds ?? {};
  return state.items.filter(
    (item) => !isCanvasItemHidden(item, byId, hiddenParentIds)
  );
};

/**
 * Which items carry a number at this viewport zoom, and their anchor point in
 * viewport CSS pixels. Groups and selected items always carry a tag; the rest
 * only when large enough to point at.
 */
export const tagAnchors = (
  state: TagAnchorState,
  region: Rect,
  scale: number
): TagAnchor[] => {
  const visibleItems = visibleItemsForTags(state);
  const selected = new Set(state.selectedIds);
  const byId = new Map(visibleItems.map((item) => [item.id, item]));
  const rects = absoluteRects(visibleItems);
  const anchors: TagAnchor[] = [];
  const push = (id: string, x: number, y: number): void => {
    const tag = state.tags[id];
    if (tag !== undefined) {
      anchors.push({
        id,
        tag,
        x: (x - region.x) * scale,
        y: (y - region.y) * scale
      });
    }
  };
  for (const item of visibleItems) {
    const rect = rects.get(item.id) ?? absoluteRect(item, visibleItems);
    if (!intersects(rect, region)) {
      continue;
    }
    if (item.type === "ink") {
      // Only strokes with words get a name; handwriting would bury the board.
      if (item.text) {
        // Level with the words, on the side away from the stroke: above them
        // it could cover the words of the next stroke.
        const words = strokeWordsBox(item, visibleItems);
        const tag = state.tags[item.id];
        if (tag !== undefined) {
          const left = (rect.x + words.x - region.x) * scale;
          const middle =
            (rect.y + words.y + words.height / 2 - region.y) * scale;
          const badgeWidth = estimateTagWidth(tag);
          anchors.push({
            id: item.id,
            tag,
            x:
              words.side === "left"
                ? left - badgeWidth - TAG_GAP
                : left + words.width * scale + TAG_GAP,
            y: middle + TAG_HEIGHT / 2 + TAG_GAP
          });
        }
      }
      continue;
    }
    const large = Math.min(rect.width, rect.height) * scale >= MIN_TAGGED_EDGE;
    if (
      large ||
      selected.has(item.id) ||
      item.type === "frame" ||
      item.type === "storyboard-strip"
    ) {
      push(item.id, rect.x, rect.y);
    }
  }
  for (const rel of state.relationships) {
    const source = byId.get(rel.source);
    const target = byId.get(rel.target);
    if (rel.type !== "annotation" || !source || !target) {
      continue;
    }
    const { label } = arrowGeometry(
      rects.get(source.id) ?? absoluteRect(source, visibleItems),
      rects.get(target.id) ?? absoluteRect(target, visibleItems)
    );
    if (intersects({ ...label, width: 0, height: 0 }, region)) {
      push(rel.id, label.x, label.y - 10);
    }
  }
  return anchors;
};

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), max);

/**
 * Places tag rectangles in viewport CSS pixels with unified four-edge clamping
 * and horizontal collision shifting so DOM badges and raster captures stay
 * pixel-aligned at every zoom and output scale.
 */
export const layoutTags = (
  anchors: readonly TagAnchor[],
  viewportSize: TagViewportSize
): PlacedTag[] => {
  const placed: PlacedTag[] = [];
  const hasWidth = Number.isFinite(viewportSize.width) && viewportSize.width > 0;
  const hasHeight =
    Number.isFinite(viewportSize.height) && viewportSize.height > 0;

  for (const anchor of anchors) {
    const width = estimateTagWidth(anchor.tag);
    const height = TAG_HEIGHT;
    const maxX = hasWidth
      ? Math.max(0, viewportSize.width - width)
      : Number.POSITIVE_INFINITY;
    const maxY = hasHeight
      ? Math.max(0, viewportSize.height - height)
      : Number.POSITIVE_INFINITY;

    const baseX = clamp(anchor.x, 0, maxX);
    const baseY = clamp(anchor.y - height - TAG_GAP, 0, maxY);
    const box: Rect = { x: baseX, y: baseY, width, height };

    const collides = (candidate: Rect): boolean =>
      placed.some((other) => intersects(candidate, other));

    if (collides(box)) {
      const step = width + TAG_GAP;
      let resolved = false;
      for (let i = 1; i <= MAX_COLLISION_SHIFTS; i++) {
        const rightX = baseX + step * i;
        if (rightX > maxX) {
          break;
        }
        const candidate: Rect = { x: rightX, y: baseY, width, height };
        if (!collides(candidate)) {
          box.x = rightX;
          resolved = true;
          break;
        }
      }
      if (!resolved) {
        for (let i = 1; i <= MAX_COLLISION_SHIFTS; i++) {
          const leftX = baseX - step * i;
          if (leftX < 0) {
            break;
          }
          const candidate: Rect = { x: leftX, y: baseY, width, height };
          if (!collides(candidate)) {
            box.x = leftX;
            break;
          }
        }
      }
    }

    placed.push({
      id: anchor.id,
      tag: anchor.tag,
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height
    });
  }

  return placed;
};

/**
 * Determines the viewport CSS zoom to use for tag layout during raster
 * capture. When the capture region matches the live viewport (or an explicit
 * `viewportZoom` is provided), tags are laid out at viewport zoom and scaled
 * by `captureScale / layoutZoom` during rasterization so offsets stay aligned
 * with `<CanvasTagLayer>` across output resolutions.
 */
export const resolveTagLayoutZoom = ({
  region,
  captureScale,
  explicitViewportZoom,
  stateViewportZoom,
  frame
}: {
  readonly region: Rect;
  readonly captureScale: number;
  readonly explicitViewportZoom?: number;
  readonly stateViewportZoom?: number;
  readonly frame?: { readonly width: number; readonly height: number };
}): number => {
  const safeScale =
    Number.isFinite(captureScale) && captureScale > 0 ? captureScale : 1;
  if (
    explicitViewportZoom !== undefined &&
    Number.isFinite(explicitViewportZoom) &&
    explicitViewportZoom > 0
  ) {
    return explicitViewportZoom;
  }
  if (
    stateViewportZoom !== undefined &&
    Number.isFinite(stateViewportZoom) &&
    stateViewportZoom > 0 &&
    frame &&
    frame.width > 0 &&
    frame.height > 0 &&
    Math.abs(region.width * stateViewportZoom - frame.width) <= 1 &&
    Math.abs(region.height * stateViewportZoom - frame.height) <= 1
  ) {
    return stateViewportZoom;
  }
  return safeScale;
};
