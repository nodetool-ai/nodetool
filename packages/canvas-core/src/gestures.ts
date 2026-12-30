import { absoluteRect, absoluteRects, contains, pointInRect, type Rect } from "./layout.js";
import type { CanvasBox, CanvasItem, InkColor, InkItem, TakeItem } from "./types.js";

export type CanvasPoint = { x: number; y: number };
export type CanvasPositions = Record<string, CanvasPoint>;

/** A serializable snapshot of the moving items at pointer down. */
export interface CanvasDrag {
  ids: string[];
  origins: CanvasPositions;
  carried: Record<string, string[]>;
}

export interface BeginCanvasDragOptions {
  /** Predicate for containers whose drag geometrically carries top-level items centered inside them. */
  readonly carriesContained?: (box: CanvasBox) => boolean;
}

const defaultCarriesContained = (box: CanvasBox): boolean => box.type === "frame";

export function beginCanvasDrag(
  items: readonly CanvasBox[],
  ids: readonly string[],
  options?: BeginCanvasDragOptions
): CanvasDrag {
  const carriesContained = options?.carriesContained ?? defaultCarriesContained;
  const byId = new Map<string, CanvasBox>();
  for (const item of items) {
    if (!byId.has(item.id)) {
      byId.set(item.id, item);
    }
  }
  const selected = new Set<string>();
  for (const id of ids) {
    const item = byId.get(id);
    if (item && !item.locked) {
      selected.add(id);
    }
  }
  const rects = absoluteRects(items);
  const moving = new Set(selected);
  const rawCarried = new Map<string, string[]>();
  const carriedBy = new Map<string, string>();
  for (const id of selected) {
    const container = byId.get(id);
    if (!container || !carriesContained(container)) {
      continue;
    }
    const containerRect = rects.get(container.id);
    if (!containerRect) {
      continue;
    }
    let ancestors: Set<string> | undefined;
    if (container.parentId) {
      ancestors = new Set<string>();
      let cur: string | undefined = container.parentId;
      while (cur && !ancestors.has(cur)) {
        ancestors.add(cur);
        cur = byId.get(cur)?.parentId;
      }
    }
    const containerArea = containerRect.width * containerRect.height;
    const inside: string[] = [];
    for (const item of items) {
      if (item.parentId || item.locked || selected.has(item.id) || ancestors?.has(item.id)) {
        continue;
      }
      const itemRect = rects.get(item.id);
      if (!itemRect || !contains(containerRect, itemRect)) {
        continue;
      }
      if (carriesContained(item) && itemRect.width * itemRect.height >= containerArea) {
        continue;
      }
      inside.push(item.id);
      moving.add(item.id);
      if (!carriedBy.has(item.id)) {
        carriedBy.set(item.id, id);
      }
    }
    rawCarried.set(id, inside);
  }
  const origins: CanvasPositions = Object.create(null);
  const roots: string[] = [];
  const rootSet = new Set<string>();
  for (const id of moving) {
    const item = byId.get(id);
    if (!item) {
      continue;
    }
    origins[id] = { x: item.x, y: item.y };
    if (selected.has(id)) {
      // Children already travel with a selected or carried ancestor.
      const seen = new Set<string>();
      let parent = item.parentId;
      while (parent && !moving.has(parent) && !seen.has(parent)) {
        seen.add(parent);
        parent = byId.get(parent)?.parentId;
      }
      if (!parent || !moving.has(parent)) {
        roots.push(id);
        rootSet.add(id);
      }
    }
  }

  // Attach carried cards of nested moving containers to their effective moving
  // root so resolveCanvasDrag applies the inherited board-space displacement.
  const resolveEffectiveRoot = (startId: string): string => {
    let cur = startId;
    const visited = new Set<string>();
    while (!rootSet.has(cur) && !visited.has(cur)) {
      visited.add(cur);
      const carrier = carriedBy.get(cur);
      if (carrier !== undefined) {
        cur = carrier;
        continue;
      }
      const seenParents = new Set<string>();
      let parent = byId.get(cur)?.parentId;
      while (parent && !moving.has(parent) && !seenParents.has(parent)) {
        seenParents.add(parent);
        parent = byId.get(parent)?.parentId;
      }
      if (!parent || !moving.has(parent)) {
        break;
      }
      cur = parent;
    }
    return cur;
  };

  const carried: Record<string, string[]> = Object.create(null);
  const carriedSets = new Map<string, Set<string>>();
  for (const [id, inside] of rawCarried) {
    const effectiveRoot = resolveEffectiveRoot(id);
    if (effectiveRoot !== id && inside.length === 0) {
      continue;
    }
    let set = carriedSets.get(effectiveRoot);
    if (!set) {
      set = new Set<string>();
      carriedSets.set(effectiveRoot, set);
      carried[effectiveRoot] = [];
    }
    for (const childId of inside) {
      if (childId !== effectiveRoot && !set.has(childId)) {
        set.add(childId);
        carried[effectiveRoot].push(childId);
      }
    }
  }

  return { ids: roots, origins, carried };
}

/** Use the original positions on every pointer event so rounding cannot accumulate. */
export function resolveCanvasDrag(
  drag: CanvasDrag,
  positions: Readonly<CanvasPositions>
): CanvasPositions {
  const result: CanvasPositions = Object.assign(Object.create(null), positions);
  for (const [id, children] of Object.entries(drag.carried)) {
    if (!Object.hasOwn(positions, id)) {
      continue;
    }
    const dx = positions[id].x - drag.origins[id].x;
    const dy = positions[id].y - drag.origins[id].y;
    for (const child of children) {
      if (!Object.hasOwn(result, child)) {
        const origin = drag.origins[child];
        result[child] = { x: origin.x + dx, y: origin.y + dy };
      }
    }
  }
  return result;
}

/** Board coordinates are converted to parent-local values before reaching here. */
export function positionCanvasItems(
  items: readonly CanvasItem[],
  positions: Readonly<CanvasPositions>
): { items: CanvasItem[]; changed: CanvasItem[] } | null {
  const changed: CanvasItem[] = [];
  const next = items.map(item => {
    if (!Object.hasOwn(positions, item.id)) {
      return item;
    }
    const { x, y } = positions[item.id];
    if (!Number.isFinite(x) || !Number.isFinite(y) || (x === item.x && y === item.y)) {
      return item;
    }
    const moved = { ...item, x, y };
    changed.push(moved);
    return moved;
  });
  return changed.length ? { items: next, changed } : null;
}

export function resizeCanvasItem(item: CanvasItem, width: number, height: number): CanvasItem {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 ||
      (item.width === width && item.height === height)) {
    return item;
  }
  return { ...item, width, height };
}

export type StrokePoint = readonly [number, number];
export type StrokeGeometry = Rect & { points: [number, number][] };

/** Normalize a freehand path without spreading a long pen recording onto the call stack. */
export function strokeGeometry(points: readonly StrokePoint[]): StrokeGeometry | null {
  if (points.length < 2) {
    return null;
  }
  let x = Infinity;
  let y = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const [px, py] of points) {
    if (!Number.isFinite(px) || !Number.isFinite(py)) {
      return null;
    }
    x = Math.min(x, px);
    y = Math.min(y, py);
    right = Math.max(right, px);
    bottom = Math.max(bottom, py);
  }
  return {
    x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y),
    points: points.map(([px, py]) => [px - x, py - y])
  };
}

/** The smallest eligible hit wins, with a frame used only as a last resort. */
export function hitTestCanvas<T extends CanvasBox>(
  items: readonly T[],
  point: Readonly<CanvasPoint>,
  tool: "ink" | "arrow",
  rects?: ReadonlyMap<string, Rect>
): T | undefined {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    return undefined;
  }
  const resolvedRects = rects ?? absoluteRects(items);
  let hit: T | undefined;
  let hitArea = Infinity;
  for (const item of items) {
    if (item.type === "ink" || item.type === "storyboard-strip" ||
        (tool === "arrow" && item.type === "take") ||
        (tool === "ink" && (item.type === "frame" || item.type === "text"))) {
      continue;
    }
    const rect = resolvedRects.get(item.id) ?? absoluteRect(item, items);
    if (!pointInRect(rect, point)) {
      continue;
    }
    const area = rect.width * rect.height;
    if (!hit || (hit.type === "frame" && item.type !== "frame") ||
        ((hit.type === "frame") === (item.type === "frame") && area < hitArea)) {
      hit = item;
      hitArea = area;
    }
  }
  return hit;
}

/** A take's annotations belong to the owning storyboard. Return it to the host. */
export function planCanvasStroke(
  items: readonly CanvasItem[],
  id: string,
  points: readonly StrokePoint[],
  color?: InkColor
): { ink: InkItem } | { take: TakeItem } | null {
  const stroke = strokeGeometry(points);
  if (!stroke) {
    return null;
  }
  const rects = absoluteRects(items);
  const parent = hitTestCanvas(items, {
    x: stroke.x + stroke.width / 2,
    y: stroke.y + stroke.height / 2
  }, "ink", rects);
  if (parent?.type === "take") {
    return { take: parent };
  }
  const rect = parent ? rects.get(parent.id) ?? absoluteRect(parent, items) : undefined;
  return {
    ink: {
      ...stroke, id, type: "ink", createdBy: "user",
      x: stroke.x - (rect?.x ?? 0),
      y: stroke.y - (rect?.y ?? 0),
      ...(parent && { parentId: parent.id }),
      ...(color && { color })
    }
  };
}
