/**
 * Deterministic placement for the canvas. Callers ask for a group beside a
 * selection and get positions that avoid existing content; nobody computes
 * pixel coordinates by hand, and areas laid out by hand are never moved.
 */

import type { CanvasItem } from "./types";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const GRID_GAP = 24;
export const FRAME_PADDING = 24;
export const FRAME_HEADER = 56;
export const GROUP_OFFSET = 96;
/** Room under each image for its caption, which renders outside its bounds. */
export const CAPTION_SPACE = 40;

export const absoluteRect = (item: CanvasItem, items: CanvasItem[]): Rect => {
  let x = item.x;
  let y = item.y;
  let parentId = item.parentId;
  while (parentId) {
    const parent = items.find((candidate) => candidate.id === parentId);
    if (!parent) {
      break;
    }
    x += parent.x;
    y += parent.y;
    parentId = parent.parentId;
  }
  return { x, y, width: item.width, height: item.height };
};

export const boundsOf = (rects: Rect[]): Rect | null => {
  if (rects.length === 0) {
    return null;
  }
  const minX = Math.min(...rects.map((r) => r.x));
  const minY = Math.min(...rects.map((r) => r.y));
  const maxX = Math.max(...rects.map((r) => r.x + r.width));
  const maxY = Math.max(...rects.map((r) => r.y + r.height));
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
};

export const intersects = (a: Rect, b: Rect, margin = 0): boolean =>
  a.x < b.x + b.width + margin &&
  a.x + a.width + margin > b.x &&
  a.y < b.y + b.height + margin &&
  a.y + a.height + margin > b.y;

export const contains = (outer: Rect, inner: Rect): boolean => {
  const cx = inner.x + inner.width / 2;
  const cy = inner.y + inner.height / 2;
  return (
    cx >= outer.x &&
    cx <= outer.x + outer.width &&
    cy >= outer.y &&
    cy <= outer.y + outer.height
  );
};

export interface GroupLayout {
  frame: Rect;
  cells: Rect[];
}

const MAX_COLUMN_HEIGHT = 2400;

const topLevelObstacles = (items: CanvasItem[]): Rect[] =>
  items
    .filter((item) => !item.parentId && item.type !== "ink")
    .map((item) => {
      const rect = absoluteRect(item, items);
      return item.type === "image" ? { ...rect, height: rect.height + CAPTION_SPACE } : rect;
    });

/**
 * Conservatively estimate the rendered height of a text or sticky-note card
 * so newly placed cards do not overlap before React Flow measures the DOM.
 */
export const estimateTextHeight = (
  content: string,
  width: number,
  kind: "text" | "note"
): number => {
  const isNote = kind === "note";
  const horizontalPadding = isNote ? 28 : 24;
  const charWidth = isNote ? 7.5 : 7.8;
  const lineHeight = isNote ? 22 : 24;
  const verticalPadding = isNote ? 56 : 32;
  const minHeight = isNote ? 120 : 48;
  const safetyBuffer = 16;

  const usableWidth = Math.max(40, width - horizontalPadding);
  const charsPerLine = Math.max(1, Math.floor(usableWidth / charWidth));
  const paragraphs = content.split("\n");
  let lines = 0;
  for (const paragraph of paragraphs) {
    lines += Math.max(1, Math.ceil(paragraph.length / charsPerLine));
  }
  const estimated = Math.ceil(lines * lineHeight + verticalPadding + safetyBuffer);
  return Math.max(minHeight, estimated);
};

/**
 * Place a single item next to `anchor` (or directly at `anchor` when it is a
 * zero-size point), stepping downward and wrapping to a new column if needed
 * until it clears every top-level non-ink obstacle with `GRID_GAP` margin.
 */
export const placeItemBeside = (
  anchor: Rect,
  size: { width: number; height: number },
  items: CanvasItem[],
  direction: "right" | "below" = "right"
): Rect => {
  const obstacles = topLevelObstacles(items);
  const isPointAnchor = anchor.width === 0 && anchor.height === 0;
  const startX = isPointAnchor
    ? anchor.x
    : direction === "right"
      ? anchor.x + anchor.width + GROUP_OFFSET
      : anchor.x;
  const startY = isPointAnchor
    ? anchor.y
    : direction === "right"
      ? anchor.y
      : anchor.y + anchor.height + GROUP_OFFSET;

  const rect: Rect = { x: startX, y: startY, width: size.width, height: size.height };
  let columnRight = rect.x + rect.width;

  for (let attempt = 0; attempt < 120; attempt++) {
    const hit = obstacles.find((obstacle) => intersects(rect, obstacle, GRID_GAP));
    if (!hit) {
      break;
    }
    columnRight = Math.max(columnRight, hit.x + hit.width);
    const nextY = hit.y + hit.height + GRID_GAP;
    if (nextY - startY > MAX_COLUMN_HEIGHT) {
      rect.x = columnRight + GRID_GAP;
      rect.y = startY;
      columnRight = rect.x + rect.width;
    } else {
      rect.y = nextY;
    }
  }
  return rect;
};

/**
 * Lay out `count` cells of `cell` size in a frame next to `anchor`, to the
 * right or below, moving away from the anchor until the frame clears every
 * existing top-level item.
 */
export const placeGroupBeside = (
  anchor: Rect,
  count: number,
  cell: { width: number; height: number },
  items: CanvasItem[],
  direction: "right" | "below" = "right"
): GroupLayout => {
  const columns = Math.min(count, 4);
  const rows = Math.ceil(count / columns);
  const frameWidth = FRAME_PADDING * 2 + columns * cell.width + (columns - 1) * GRID_GAP;
  const rowStep = cell.height + CAPTION_SPACE + GRID_GAP;
  const frameHeight = FRAME_HEADER + FRAME_PADDING + rows * rowStep - GRID_GAP;

  const obstacles = topLevelObstacles(items);

  const frame: Rect =
    direction === "right"
      ? { x: anchor.x + anchor.width + GROUP_OFFSET, y: anchor.y, width: frameWidth, height: frameHeight }
      : { x: anchor.x, y: anchor.y + anchor.height + GROUP_OFFSET, width: frameWidth, height: frameHeight };
  for (let attempt = 0; attempt < 60; attempt++) {
    const hit = obstacles.find((rect) => intersects(frame, rect, GRID_GAP));
    if (!hit) {
      break;
    }
    if (direction === "right") {
      frame.y = hit.y + hit.height + GRID_GAP * 2;
    } else {
      frame.x = hit.x + hit.width + GRID_GAP * 2;
    }
  }

  const cells: Rect[] = [];
  for (let i = 0; i < count; i++) {
    const col = i % columns;
    const row = Math.floor(i / columns);
    cells.push({
      x: frame.x + FRAME_PADDING + col * (cell.width + GRID_GAP),
      y: frame.y + FRAME_HEADER + row * rowStep,
      width: cell.width,
      height: cell.height
    });
  }
  return { frame, cells };
};

/** Fit media into a box that keeps its aspect ratio. */
export const fitSize = (
  width: number,
  height: number,
  maxEdge: number
): { width: number; height: number } => {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
};

export const newId = (): string =>
  crypto.randomUUID().replace(/-/g, "");
