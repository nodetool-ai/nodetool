/**
 * Stage geometry, resize, hit-test, and SVG path utilities.
 */

import {
  beginCanvasDrag,
  type CanvasDrag,
  type CanvasPoint,
  type CanvasPositions,
  resolveCanvasDrag,
  type StrokePoint
} from "@nodetool-ai/canvas-core/gestures";
import {
  clampCoordinate,
  clampExtent,
  clampGroupDelta,
  pointInRect,
  type Rect
} from "@nodetool-ai/canvas-core/layout";
import { asElement, isNonSvgHtmlChild } from "./interactive.js";
import type {
  ItemMove,
  ItemResizeConfig,
  ItemSpec,
  ResizeHandle,
  StageItem,
  StageLimits
} from "./types.js";

export class StageLimitError extends RangeError {
  readonly code = "MAX_COMMIT_ITEMS" as const;
  readonly count: number;
  readonly limit: number;

  constructor(count: number, limit: number) {
    super(`Commit exceeds maxCommitItems limit (${count} > ${limit})`);
    this.name = "StageLimitError";
    this.count = count;
    this.limit = limit;
  }
}

export function exceedsMaxCommitItems(count: number, limits?: StageLimits): boolean {
  const limit = limits?.maxCommitItems;
  return limit !== undefined && Number.isFinite(limit) && limit >= 0 && count > limit;
}

export interface PlannedStageDrag {
  readonly drag: CanvasDrag;
  readonly movingIds: readonly string[];
  readonly bases: ReadonlyMap<string, StageItem>;
}

/**
 * Plan a pointer or keyboard drag using the item registry's carriesContained
 * predicate and excluding locked items from both selected roots and carried sets.
 */
export function planStageDrag(
  items: readonly StageItem[],
  selectedIds: readonly string[],
  specs?: ReadonlyMap<string, ItemSpec<never>>
): PlannedStageDrag {
  const itemsById = new Map<string, StageItem>();
  for (const item of items) {
    if (!itemsById.has(item.id)) {
      itemsById.set(item.id, item);
    }
  }
  const unlockedIds = selectedIds.filter((id) => {
    const item = itemsById.get(id);
    return item !== undefined && !item.locked;
  });
  const drag = beginCanvasDrag(
    items,
    unlockedIds,
    specs
      ? { carriesContained: (box) => Boolean(specs.get(box.type ?? "")?.carriesContained) }
      : undefined
  );
  const movingSet = new Set<string>(drag.ids);
  for (const carriedList of Object.values(drag.carried)) {
    for (const cid of carriedList) {
      movingSet.add(cid);
    }
  }
  const movingIds: string[] = [];
  const bases = new Map<string, StageItem>();
  for (const id of movingSet) {
    const base = itemsById.get(id);
    if (base && !base.locked) {
      movingIds.push(id);
      bases.set(id, base);
    }
  }
  return { drag, movingIds, bases };
}

export function computeStageDragPositions(
  drag: CanvasDrag,
  movingIds: readonly string[],
  delta: CanvasPoint,
  limits?: StageLimits
): CanvasPositions {
  const origins = movingIds.map((id) => drag.origins[id]);
  const clamped = clampGroupDelta(origins, delta, limits);
  const targets: CanvasPositions = Object.create(null);
  for (const id of drag.ids) {
    const origin = drag.origins[id];
    targets[id] = {
      x: clampCoordinate(origin.x + clamped.x, limits),
      y: clampCoordinate(origin.y + clamped.y, limits)
    };
  }
  return resolveCanvasDrag(drag, targets);
}

export function buildStageMoveItems(
  movingIds: readonly string[],
  bases: ReadonlyMap<string, StageItem>,
  positions: Readonly<CanvasPositions>
): ItemMove[] {
  const moves: ItemMove[] = [];
  for (const id of movingIds) {
    const base = bases.get(id);
    const nextPos = positions[id];
    if (!base || !nextPos) {
      continue;
    }
    if (nextPos.x === base.x && nextPos.y === base.y) {
      continue;
    }
    const move: ItemMove =
      base.parentId !== undefined
        ? { base, x: nextPos.x, y: nextPos.y, parentId: base.parentId }
        : { base, x: nextPos.x, y: nextPos.y };
    moves.push(move);
  }
  return moves;
}

export function pointToSegmentDistance(
  point: Readonly<CanvasPoint>,
  a: Readonly<CanvasPoint>,
  b: Readonly<CanvasPoint>
): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    return Math.hypot(point.x - a.x, point.y - a.y);
  }
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lenSq));
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  return Math.hypot(point.x - projX, point.y - projY);
}

export function pointToPolylineDistance(
  point: Readonly<CanvasPoint>,
  points: readonly Readonly<CanvasPoint>[]
): number {
  if (points.length === 0) {
    return Infinity;
  }
  if (points.length === 1) {
    return Math.hypot(point.x - points[0].x, point.y - points[0].y);
  }
  let best = Infinity;
  for (let i = 0; i < points.length - 1; i++) {
    const dist = pointToSegmentDistance(point, points[i], points[i + 1]);
    if (dist < best) {
      best = dist;
    }
  }
  return best;
}

export function buildSvgPath(points: readonly StrokePoint[]): string {
  if (points.length === 0) {
    return "";
  }
  if (points.length === 1) {
    const [x, y] = points[0];
    return `M ${x} ${y} L ${x} ${y}`;
  }
  let d = `M ${points[0][0]} ${points[0][1]}`;
  for (let i = 1; i < points.length; i++) {
    d += ` L ${points[i][0]} ${points[i][1]}`;
  }
  return d;
}

/**
 * Filter out hidden items and any descendants of hidden items (cycle-guarded).
 */
export function resolveVisibleItems(items: readonly StageItem[]): StageItem[] {
  const byId = new Map<string, StageItem>();
  for (const item of items) {
    if (!byId.has(item.id)) {
      byId.set(item.id, item);
    }
  }
  const hiddenCache = new Map<string, boolean>();
  const isHidden = (item: StageItem): boolean => {
    const cached = hiddenCache.get(item.id);
    if (cached !== undefined) {
      return cached;
    }
    const seen = new Set<string>([item.id]);
    let cur: StageItem | undefined = item;
    let result = false;
    while (cur) {
      if (cur.hidden) {
        result = true;
        break;
      }
      if (!cur.parentId || seen.has(cur.parentId)) {
        break;
      }
      seen.add(cur.parentId);
      const next = byId.get(cur.parentId);
      if (!next) {
        break;
      }
      const nextCached = hiddenCache.get(next.id);
      if (nextCached !== undefined) {
        result = nextCached;
        break;
      }
      cur = next;
    }
    hiddenCache.set(item.id, result);
    return result;
  };
  return items.filter((item) => !isHidden(item));
}

export function resolveItemResizeConfig(
  spec: ItemSpec<never> | undefined,
  item: StageItem
): ItemResizeConfig | null {
  if (!spec?.resize) {
    return null;
  }
  if (typeof spec.resize === "function") {
    return spec.resize(item as StageItem<never>);
  }
  return spec.resize;
}

export function computeResizeRect(
  base: Pick<StageItem, "x" | "y" | "width" | "height">,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  config: ItemResizeConfig,
  shiftKey: boolean,
  limits?: StageLimits
): Rect {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
    return { x: base.x, y: base.y, width: base.width, height: base.height };
  }

  const axis = config.axis ?? "both";
  const allowX = axis === "both" || axis === "x";
  const allowY = axis === "both" || axis === "y";

  const hasW = allowX && handle.includes("w");
  const hasE = allowX && handle.includes("e");
  const hasN = allowY && handle.includes("n");
  const hasS = allowY && handle.includes("s");

  const globalMin = limits?.minExtent !== undefined && Number.isFinite(limits.minExtent)
    ? Math.max(1, limits.minExtent)
    : 1;
  const globalMax = limits?.maxExtent !== undefined && Number.isFinite(limits.maxExtent)
    ? limits.maxExtent
    : Infinity;

  const minW = Math.max(globalMin, config.min?.width ?? 1);
  const maxW = Math.max(minW, Math.min(globalMax, config.max?.width ?? Infinity));
  const minH = Math.max(globalMin, config.min?.height ?? 1);
  const maxH = Math.max(minH, Math.min(globalMax, config.max?.height ?? Infinity));

  const lockAspect =
    (config.keepAspect === true || (config.keepAspect === "shift" && shiftKey)) &&
    axis === "both" &&
    base.width > 0 &&
    base.height > 0;

  let x = base.x;
  let y = base.y;
  let width = base.width;
  let height = base.height;

  const hasMinCoord = limits?.minCoordinate !== undefined && Number.isFinite(limits.minCoordinate);
  const hasMaxCoord = limits?.maxCoordinate !== undefined && Number.isFinite(limits.maxCoordinate);
  const minCoord = hasMinCoord ? limits.minCoordinate! : -Infinity;
  const maxCoord = hasMaxCoord ? limits.maxCoordinate! : Infinity;

  if (lockAspect) {
    let minScale = Math.max(minW / base.width, minH / base.height);
    let maxScale = Math.min(maxW / base.width, maxH / base.height);

    // Fold coordinate limits into shared aspect scale bounds so clamping never
    // mutates width and height independently.
    if (hasMinCoord || hasMaxCoord) {
      if (hasW) {
        const right = base.x + base.width;
        if (hasMinCoord) {
          maxScale = Math.min(maxScale, (right - minCoord) / base.width);
        }
        if (hasMaxCoord) {
          minScale = Math.max(minScale, (right - maxCoord) / base.width);
        }
      } else if (!hasE) {
        const centerX = base.x + base.width / 2;
        if (hasMinCoord) {
          maxScale = Math.min(maxScale, (2 * (centerX - minCoord)) / base.width);
        }
        if (hasMaxCoord) {
          minScale = Math.max(minScale, (2 * (centerX - maxCoord)) / base.width);
        }
      }

      if (hasN) {
        const bottom = base.y + base.height;
        if (hasMinCoord) {
          maxScale = Math.min(maxScale, (bottom - minCoord) / base.height);
        }
        if (hasMaxCoord) {
          minScale = Math.max(minScale, (bottom - maxCoord) / base.height);
        }
      } else if (!hasS) {
        const centerY = base.y + base.height / 2;
        if (hasMinCoord) {
          maxScale = Math.min(maxScale, (2 * (centerY - minCoord)) / base.height);
        }
        if (hasMaxCoord) {
          minScale = Math.max(minScale, (2 * (centerY - maxCoord)) / base.height);
        }
      }
    }

    let rawScale = 1;
    if ((hasW || hasE) && (hasN || hasS)) {
      const rawW = hasW ? base.width - dx : base.width + dx;
      const rawH = hasN ? base.height - dy : base.height + dy;
      const scaleX = rawW / base.width;
      const scaleY = rawH / base.height;
      rawScale = Math.abs(scaleX - 1) >= Math.abs(scaleY - 1) ? scaleX : scaleY;
    } else if (hasW || hasE) {
      rawScale = (hasW ? base.width - dx : base.width + dx) / base.width;
    } else if (hasN || hasS) {
      rawScale = (hasN ? base.height - dy : base.height + dy) / base.height;
    }
    const scale = minScale <= maxScale
      ? Math.max(minScale, Math.min(maxScale, rawScale))
      : minScale;
    width = base.width * scale;
    height = base.height * scale;
    x = hasW
      ? base.x + base.width - width
      : hasE
        ? base.x
        : base.x + (base.width - width) / 2;
    y = hasN
      ? base.y + base.height - height
      : hasS
        ? base.y
        : base.y + (base.height - height) / 2;
    if (hasMinCoord || hasMaxCoord) {
      x = clampCoordinate(x, limits);
      y = clampCoordinate(y, limits);
    }
  } else {
    const rawW = hasW ? base.width - dx : hasE ? base.width + dx : base.width;
    const rawH = hasN ? base.height - dy : hasS ? base.height + dy : base.height;
    width = hasW || hasE ? clampExtent(rawW, { minExtent: minW, maxExtent: maxW }) : base.width;
    height = hasN || hasS ? clampExtent(rawH, { minExtent: minH, maxExtent: maxH }) : base.height;
    x = hasW ? base.x + base.width - width : base.x;
    y = hasN ? base.y + base.height - height : base.y;

    if (hasMinCoord || hasMaxCoord) {
      const clampedX = clampCoordinate(x, limits);
      const clampedY = clampCoordinate(y, limits);
      if (hasW && clampedX !== x) {
        const right = base.x + base.width;
        width = clampExtent(right - clampedX, { minExtent: minW, maxExtent: maxW });
        x = right - width;
      } else {
        x = clampedX;
      }
      if (hasN && clampedY !== y) {
        const bottom = base.y + base.height;
        height = clampExtent(bottom - clampedY, { minExtent: minH, maxExtent: maxH });
        y = bottom - height;
      } else {
        y = clampedY;
      }
    }
  }

  return { x, y, width, height };
}

/**
 * DOM-first select hit-testing with above-tile slop scan, own-tile geometric
 * refinement, HTML-child bypass, and reverse paint-order miss fallback.
 */
export function hitTestStageItems(params: {
  readonly target: EventTarget | null;
  readonly viewportEl: HTMLElement | null;
  readonly canvasPoint: CanvasPoint;
  readonly paintOrder: readonly StageItem[];
  readonly absRects: ReadonlyMap<string, Rect>;
  readonly specs: ReadonlyMap<string, ItemSpec<never>>;
  readonly zoom: number;
}): StageItem | undefined {
  const { target, viewportEl, canvasPoint, paintOrder, absRects, specs, zoom } = params;
  const el = asElement(target);
  const rawTile = el?.closest<HTMLElement>("[data-stage-item-id]") ?? null;
  const tileEl = rawTile && (!viewportEl || viewportEl.contains(rawTile)) ? rawTile : null;
  const tileId = tileEl?.dataset.stageItemId;
  const tileIndex = tileId ? paintOrder.findIndex((item) => item.id === tileId) : -1;

  // Step 3: Above-tile slop scan for hitTest-bearing items painted above tileEl.
  if (tileIndex >= 0) {
    for (let i = paintOrder.length - 1; i > tileIndex; i--) {
      const candidate = paintOrder[i];
      const spec = specs.get(candidate.type);
      if (!spec?.hitTest) {
        continue;
      }
      const rect = absRects.get(candidate.id);
      if (rect && spec.hitTest(candidate as StageItem<never>, canvasPoint, rect, zoom)) {
        return candidate;
      }
    }
  }

  // Step 4: Own-tile refinement, HTML-child bypass, and miss fallback.
  if (tileIndex >= 0 && tileEl) {
    const item = paintOrder[tileIndex];
    const spec = specs.get(item.type);
    if (!spec?.hitTest) {
      return item;
    }
    if (isNonSvgHtmlChild(target, tileEl)) {
      return item;
    }
    const rect = absRects.get(item.id);
    if (rect && spec.hitTest(item as StageItem<never>, canvasPoint, rect, zoom)) {
      return item;
    }
    // Own-tile hitTest returned false: fall through to items painted below tileEl.
    for (let i = tileIndex - 1; i >= 0; i--) {
      const candidate = paintOrder[i];
      const candidateRect = absRects.get(candidate.id);
      if (!candidateRect) {
        continue;
      }
      const candidateSpec = specs.get(candidate.type);
      const hit = candidateSpec?.hitTest
        ? candidateSpec.hitTest(candidate as StageItem<never>, canvasPoint, candidateRect, zoom)
        : pointInRect(candidateRect, canvasPoint);
      if (hit) {
        return candidate;
      }
    }
    return undefined;
  }

  // tileEl is null (near-miss over empty canvas): scan all items in reverse paint order.
  for (let i = paintOrder.length - 1; i >= 0; i--) {
    const candidate = paintOrder[i];
    const candidateRect = absRects.get(candidate.id);
    if (!candidateRect) {
      continue;
    }
    const candidateSpec = specs.get(candidate.type);
    const hit = candidateSpec?.hitTest
      ? candidateSpec.hitTest(candidate as StageItem<never>, canvasPoint, candidateRect, zoom)
      : pointInRect(candidateRect, canvasPoint);
    if (hit) {
      return candidate;
    }
  }
  return undefined;
}
