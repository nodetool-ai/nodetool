/**
 * Deterministic placement for the canvas. Callers ask for a group beside a
 * selection and get positions that avoid existing content; nobody computes
 * pixel coordinates by hand, and areas laid out by hand are never moved.
 */

import type { CanvasItem, InkItem, NoteItem, StoryboardShotItem } from "./types";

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

export const absoluteRect = (item: CanvasItem, items: readonly CanvasItem[]): Rect => {
  let x = item.x;
  let y = item.y;
  const visited = new Set<string>([item.id]);
  let parentId = item.parentId;
  while (parentId) {
    if (visited.has(parentId)) {
      break;
    }
    visited.add(parentId);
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

export const pointInRect = (rect: Rect, point: { x: number; y: number }): boolean =>
  point.x >= rect.x &&
  point.x <= rect.x + rect.width &&
  point.y >= rect.y &&
  point.y <= rect.y + rect.height;

/**
 * Return the topmost `storyboard-shot` node containing `point` in flow
 * coordinates. Resolves parent chains so shots inside strips (and strips or
 * pictures inside frames) use board-absolute bounds.
 */
export const shotAtPoint = (
  items: readonly CanvasItem[],
  point: { x: number; y: number }
): StoryboardShotItem | null => {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.type !== "storyboard-shot") {
      continue;
    }
    if (pointInRect(absoluteRect(item, items), point)) {
      return item;
    }
  }
  return null;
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
    .filter((item) => (!item.parentId || item.type === "note") && item.type !== "ink")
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

/** Height of the still inside a storyboard shot card; the caption sits below. */
export const SHOT_STILL_HEIGHT = 108;

/** The part of an item that shows its picture, relative to the item. */
export const pictureRect = (item: CanvasItem): Rect =>
  item.type === "storyboard-shot"
    ? { x: 1, y: 1, width: item.width - 2, height: SHOT_STILL_HEIGHT }
    : { x: 0, y: 0, width: item.width, height: item.height };

/** Source rectangle that `object-fit: cover` shows of an image in a box. */
export const coverCrop = (
  image: { width: number; height: number },
  box: { width: number; height: number }
): Rect => {
  const scale = Math.max(box.width / image.width, box.height / image.height);
  const width = box.width / scale;
  const height = box.height / scale;
  return { x: (image.width - width) / 2, y: (image.height - height) / 2, width, height };
};

/** Point where the line from the box centre towards (tx, ty) leaves the box. */
const borderPoint = (box: Rect, tx: number, ty: number, gap: number): { x: number; y: number } => {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const dx = tx - cx;
  const dy = ty - cy;
  if (dx === 0 && dy === 0) {
    return { x: cx, y: cy };
  }
  const sx = box.width / 2 / Math.abs(dx || 1e-9);
  const sy = box.height / 2 / Math.abs(dy || 1e-9);
  const s = Math.min(sx, sy);
  const len = Math.hypot(dx, dy);
  return { x: cx + dx * s + (dx / len) * gap, y: cy + dy * s + (dy / len) * gap };
};

export interface ArrowGeometry {
  start: { x: number; y: number };
  control: { x: number; y: number };
  end: { x: number; y: number };
  label: { x: number; y: number };
}

/**
 * The curve of an arrow between two items, for the screen and for the picture
 * the agent gets. A gentle bend keeps parallel arrows apart.
 */
export const arrowGeometry = (source: Rect, target: Rect, bend = 0.12): ArrowGeometry => {
  const start = borderPoint(source, target.x + target.width / 2, target.y + target.height / 2, 8);
  const end = borderPoint(target, source.x + source.width / 2, source.y + source.height / 2, 8);
  const control = {
    x: (start.x + end.x) / 2 - (end.y - start.y) * bend,
    y: (start.y + end.y) / 2 + (end.x - start.x) * bend
  };
  return {
    start,
    control,
    end,
    label: {
      x: (start.x + 2 * control.x + end.x) / 4,
      y: (start.y + 2 * control.y + end.y) / 4
    }
  };
};

/**
 * Where a note's leader line leaves the note and which spot it reaches, both
 * relative to the note. Null for a note that is not pinned.
 */
export const pinLine = (
  note: NoteItem,
  parent: CanvasItem | undefined
): { from: { x: number; y: number }; to: { x: number; y: number } } | null => {
  if (!note.pin || !parent) {
    return null;
  }
  const to = {
    x: parent.width * note.pin.x - note.x,
    y: parent.height * note.pin.y - note.y
  };
  return {
    from: {
      x: Math.min(Math.max(to.x, 0), note.width),
      y: Math.min(Math.max(to.y, 0), note.height)
    },
    to
  };
};

/** How far from its picture a pinned note may land, and in which steps. */
const PIN_REACH = 480;
const PIN_STEP = 24;
/** Above a picture sit its number and its actions, so that side comes last. */
const ABOVE_PENALTY = 200;

const distanceTo = (rect: Rect, point: { x: number; y: number }): number =>
  Math.hypot(
    Math.max(rect.x - point.x, 0, point.x - rect.x - rect.width),
    Math.max(rect.y - point.y, 0, point.y - rect.y - rect.height)
  );

/** Small boxes along an arrow and around its label, to keep notes off it. */
const arrowObstacles = (arrow: ArrowGeometry): Rect[] => {
  const { start, control, end, label } = arrow;
  const boxes: Rect[] = [{ x: label.x - 48, y: label.y - 12, width: 96, height: 24 }];
  for (let i = 0; i <= 12; i++) {
    const t = i / 12;
    const at = (from: number, mid: number, to: number): number =>
      (1 - t) ** 2 * from + 2 * t * (1 - t) * mid + t ** 2 * to;
    boxes.push({
      x: at(start.x, control.x, end.x),
      y: at(start.y, control.y, end.y),
      width: 1,
      height: 1
    });
  }
  return boxes;
};

/**
 * Place a pinned note as close to its spot as possible, without covering its
 * picture, other items or an arrow. `pin` is relative to the item.
 */
export const placePinnedNote = (
  parent: CanvasItem,
  pin: { x: number; y: number },
  size: { width: number; height: number },
  items: CanvasItem[],
  arrows: { source: string; target: string }[] = []
): Rect => {
  const rect = absoluteRect(parent, items);
  const captioned = (item: CanvasItem, box: Rect): Rect =>
    item.type === "image" ? { ...box, height: box.height + CAPTION_SPACE } : box;
  const own = captioned(parent, rect);
  const byId = new Map(items.map((item) => [item.id, item]));
  const obstacles = items
    .filter(
      (item) =>
        item.id !== parent.id &&
        item.type !== "ink" &&
        item.type !== "frame" &&
        item.type !== "storyboard-strip"
    )
    .map((item) => captioned(item, absoluteRect(item, items)));
  for (const { source, target } of arrows) {
    const from = byId.get(source);
    const to = byId.get(target);
    if (from && to) {
      obstacles.push(
        ...arrowObstacles(arrowGeometry(absoluteRect(from, items), absoluteRect(to, items)))
      );
    }
  }
  const spot = { x: rect.x + pin.x, y: rect.y + pin.y };
  const candidates: { box: Rect; cost: number }[] = [];
  const firstX = own.x - size.width - GRID_GAP;
  const firstY = own.y - size.height - GRID_GAP;
  for (let dx = -PIN_REACH; firstX + dx <= own.x + own.width + GRID_GAP + PIN_REACH; dx += PIN_STEP) {
    for (let dy = -PIN_REACH; firstY + dy <= own.y + own.height + GRID_GAP + PIN_REACH; dy += PIN_STEP) {
      const box = { ...size, x: firstX + dx, y: firstY + dy };
      if (!intersects(box, own, GRID_GAP / 2)) {
        const above = box.y + box.height <= own.y;
        candidates.push({ box, cost: distanceTo(box, spot) + (above ? ABOVE_PENALTY : 0) });
      }
    }
  }
  candidates.sort((a, b) => a.cost - b.cost);
  const clear = candidates.find(
    ({ box }) => !obstacles.some((obstacle) => intersects(box, obstacle, 12))
  );
  return clear?.box ?? { ...size, x: own.x, y: own.y + own.height + GRID_GAP };
};

/** Height of the label with the words of a stroke, and its gap to the stroke. */
export const WORDS_HEIGHT = 24;
export const WORDS_GAP = 8;
/** Room for the empty field, so it does not change sides while someone types. */
const WORDS_MIN_FIT = 140;

export type WordsSide = "right" | "left" | "below" | "above";
export type WordsBox = Rect & { side: WordsSide };

const WORDS_SIDES: WordsSide[] = ["right", "left", "below", "above"];

const wordsAt = (ink: InkItem, side: WordsSide, width: number): Rect => ({
  x:
    side === "right"
      ? ink.width + WORDS_GAP
      : side === "left"
        ? -WORDS_GAP - width
        : (ink.width - width) / 2,
  y:
    side === "below"
      ? ink.height + WORDS_GAP
      : side === "above"
        ? -WORDS_GAP - WORDS_HEIGHT
        : (ink.height - WORDS_HEIGHT) / 2,
  width,
  height: WORDS_HEIGHT
});

/**
 * Where the words of a stroke go, relative to the stroke. They stay on the
 * marked picture, and off the strokes and words drawn before them, when there
 * is room. Later strokes do not count, so words never move under the reader.
 */
export const strokeWordsBox = (ink: InkItem, items: CanvasItem[]): WordsBox => {
  const widthOf = (stroke: InkItem): number => (stroke.text ?? "").length * 7.5 + 16;
  const parent = items.find((item) => item.id === ink.parentId);
  if (!parent) {
    return { ...wordsAt(ink, "right", widthOf(ink)), side: "right" };
  }
  const taken: Rect[] = [];
  const onParent = (stroke: InkItem, box: Rect): Rect => ({
    ...box,
    x: box.x + stroke.x,
    y: box.y + stroke.y
  });
  const place = (stroke: InkItem): WordsBox => {
    const fit = Math.max(widthOf(stroke), WORDS_MIN_FIT);
    const boxOf = (side: WordsSide): Rect => onParent(stroke, wordsAt(stroke, side, fit));
    const inside = WORDS_SIDES.filter((side) => {
      const box = boxOf(side);
      return (
        box.x >= 0 &&
        box.y >= 0 &&
        box.x + box.width <= parent.width &&
        box.y + box.height <= parent.height
      );
    });
    const side =
      inside.find((candidate) => !taken.some((other) => intersects(boxOf(candidate), other))) ??
      inside[0] ??
      "right";
    return { ...wordsAt(stroke, side, widthOf(stroke)), side };
  };
  // One pass in drawing order up to this stroke.
  for (const stroke of items) {
    if (stroke.id === ink.id) {
      break;
    }
    if (stroke.type === "ink" && stroke.parentId === parent.id) {
      const words = stroke.text ? place(stroke) : null;
      taken.push(stroke);
      if (words) {
        taken.push(onParent(stroke, words));
      }
    }
  }
  return place(ink);
};

export interface ComposerSpace {
  /** What the request is about, in screen pixels. */
  target: Rect;
  /** Notes that go with the request. The person reads them while writing. */
  remarks: Rect[];
  others: Rect[];
  size: { width: number; height: number };
  frame: { width: number; height: number };
}

/** Keeps the composer off the tool strip, the title and the window edge. */
const COMPOSER_INSET = { left: 72, top: 64, right: 16, bottom: 16 };
const COMPOSER_GAP = 16;

/** Every place the composer can take beside its target, clamped to the view. */
export const composerPlaces = ({
  target,
  remarks,
  size,
  frame
}: Omit<ComposerSpace, "others">): Rect[] => {
  const all = boundsOf([target, ...remarks]) ?? target;
  const centred = target.x + (target.width - size.width) / 2;
  const places = [
    { x: centred, y: target.y + target.height + COMPOSER_GAP },
    { x: centred, y: all.y + all.height + COMPOSER_GAP },
    { x: target.x + target.width + COMPOSER_GAP, y: target.y },
    { x: all.x + all.width + COMPOSER_GAP, y: target.y },
    { x: target.x - size.width - COMPOSER_GAP, y: target.y },
    { x: all.x - size.width - COMPOSER_GAP, y: target.y }
  ];
  const clamp = (value: number, low: number, high: number): number =>
    Math.max(low, Math.min(value, high));
  return places.map(({ x, y }) => ({
    ...size,
    x: clamp(x, COMPOSER_INSET.left, frame.width - size.width - COMPOSER_INSET.right),
    y: clamp(y, COMPOSER_INSET.top, frame.height - size.height - COMPOSER_INSET.bottom)
  }));
};

/** The place that hides least: first the target, then its remarks, then the rest. */
export const bestComposerPlace = (space: ComposerSpace): number => {
  const covered = (a: Rect, b: Rect): number =>
    Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const costs = composerPlaces(space).map(
    (place) =>
      20 * covered(place, space.target) +
      10 * space.remarks.reduce((sum, rect) => sum + covered(place, rect), 0) +
      space.others.reduce((sum, rect) => sum + covered(place, rect), 0)
  );
  return costs.indexOf(Math.min(...costs));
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
