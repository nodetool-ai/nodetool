import {
  absoluteRect, boundsOf, contains, FRAME_HEADER, FRAME_PADDING, GRID_GAP,
  placeItemBeside, placePinnedNote
} from "./layout.js";
import {
  beginCanvasDrag, hitTestCanvas, planCanvasStroke, positionCanvasItems,
  resizeCanvasItem, resolveCanvasDrag,
  type CanvasPoint, type CanvasPositions, type StrokePoint
} from "./gestures.js";
import type {
  CanvasDocument, CanvasItem, CanvasRelationship, CreatedBy, DecisionStatus,
  FrameItem, ImageItem, InkColor, NoteItem
} from "./types.js";

type Board = Pick<CanvasDocument, "items" | "relationships">;
type Edit = Partial<Board>;

/** Callers allocate IDs once, so a replay uses the same identities and geometry. */
export type CanvasCommand =
  | { type: "move"; ids: readonly string[]; dx: number; dy: number }
  | { type: "resize"; id: string; width: number; height: number }
  | { type: "place"; item: CanvasItem; besideId?: string }
  | { type: "group"; id: string; ids: readonly string[]; title?: string; createdBy?: CreatedBy }
  | { type: "compare"; id: string; ids: readonly string[] }
  | { type: "pin"; id: string; parentId: string; at: CanvasPoint; content?: string }
  | { type: "decision"; ids: readonly string[]; status: DecisionStatus }
  | { type: "ink"; id: string; points: readonly StrokePoint[]; color?: InkColor }
  | { type: "arrow"; id: string; noteId: string; start: CanvasPoint; end: CanvasPoint; sourceId?: string };

/** Number new items and annotation arrows in document order, retaining prior tags. */
export function assignCanvasTags(
  board: Board & Pick<CanvasDocument, "tags" | "nextTag">
): Pick<CanvasDocument, "tags" | "nextTag"> | null {
  let nextTag = board.nextTag;
  const additions: Record<string, number> = Object.create(null);
  const assign = (id: string): void => {
    if (!Object.hasOwn(board.tags, id) && !Object.hasOwn(additions, id)) {
      additions[id] = nextTag++;
    }
  };
  for (const item of board.items) {
    assign(item.id);
  }
  for (const relationship of board.relationships) {
    if (relationship.type === "annotation") {
      assign(relationship.id);
    }
  }
  return nextTag === board.nextTag ? null : { tags: { ...board.tags, ...additions }, nextTag };
}

export function containingFrame(
  board: Pick<Board, "items">,
  itemId: string
): FrameItem | undefined {
  const item = board.items.find(candidate => candidate.id === itemId);
  if (!item || item.type === "frame") {
    return undefined;
  }
  const rect = absoluteRect(item, board.items);
  return board.items.find((candidate): candidate is FrameItem =>
    candidate.type === "frame" && contains(candidate, rect)
  );
}

function compareImages(board: Board, selected: Set<string>, id: string): Edit | null {
  const images = board.items
    .filter((item): item is ImageItem => item.type === "image" && selected.has(item.id))
    .map(item => ({ item, rect: absoluteRect(item, board.items) }));
  if (images.length < 2) {
    return null;
  }
  const bounds = boundsOf(images.map(entry => entry.rect));
  if (!bounds) {
    return null;
  }
  const height = images.reduce((max, entry) => Math.max(max, entry.item.height), 1);
  images.sort((a, b) => a.rect.x - b.rect.x);
  let x = bounds.x + FRAME_PADDING;
  const y = bounds.y + bounds.height + FRAME_HEADER + GRID_GAP * 3;
  const placed = new Map<string, ImageItem>();
  for (const { item } of images) {
    const width = Math.max(1, Math.round(item.width * height / (item.height > 0 ? item.height : height)));
    placed.set(item.id, { ...item, parentId: undefined, x, y, width, height });
    x += width + GRID_GAP;
  }
  const frame: FrameItem = {
    id, type: "frame", x: bounds.x, y: y - FRAME_HEADER,
    width: x - bounds.x - GRID_GAP + FRAME_PADDING,
    height: height + FRAME_HEADER + FRAME_PADDING + 40,
    title: "Compare", createdBy: "user"
  };
  return { items: [frame, ...board.items.map(item => placed.get(item.id) ?? item)] };
}

function available(board: Board, id: string): boolean {
  return Boolean(id) && !board.items.some(item => item.id === id) &&
    !board.relationships.some(relationship => relationship.id === id);
}

/** An arrow ending over blank space creates a note in the same undo step. */
export function planCanvasArrow(
  items: readonly CanvasItem[],
  command: Extract<CanvasCommand, { type: "arrow" }>
): { relationship: CanvasRelationship; note?: NoteItem } | null {
  const { id, start, end, noteId, sourceId } = command;
  const length = Math.hypot(end.x - start.x, end.y - start.y);
  if (!Number.isFinite(length) || length < 12) {
    return null;
  }
  const from = sourceId
    ? items.find(item => item.id === sourceId)
    : hitTestCanvas(items, start, "arrow");
  const target = hitTestCanvas(items, end, "arrow");
  if (!from || target?.id === from.id) {
    return null;
  }
  const relationship: CanvasRelationship = {
    id, source: from.id, target: target?.id ?? noteId, type: "annotation"
  };
  if (target) {
    return { relationship };
  }
  return {
    relationship,
    note: {
      id: noteId, type: "note", x: end.x - 110, y: end.y - 20,
      width: 220, height: 100, content: "", createdBy: "user"
    }
  };
}

/** Hosts with their own history can commit just the changed collections. */
export function planCanvasCommand(board: Board, command: CanvasCommand): Edit | null {
  const { items, relationships } = board;
  switch (command.type) {
    case "move": {
      if (!Number.isFinite(command.dx) || !Number.isFinite(command.dy)) {
        return null;
      }
      const drag = beginCanvasDrag(items, command.ids);
      const positions: CanvasPositions = Object.create(null);
      for (const id of drag.ids) {
        const origin = drag.origins[id];
        positions[id] = { x: origin.x + command.dx, y: origin.y + command.dy };
      }
      const moved = positionCanvasItems(items, resolveCanvasDrag(drag, positions));
      return moved ? { items: moved.items } : null;
    }
    case "resize": {
      const current = items.find(item => item.id === command.id);
      if (!current) {
        return null;
      }
      const resized = resizeCanvasItem(current, command.width, command.height);
      return resized === current ? null : { items: items.map(item => item === current ? resized : item) };
    }
    case "place": {
      const { item, besideId } = command;
      if (!available(board, item.id) || ![item.x, item.y, item.width, item.height].every(Number.isFinite) ||
          item.width <= 0 || item.height <= 0) {
        return null;
      }
      if (!besideId) {
        return { items: [...items, item] };
      }
      const anchor = items.find(candidate => candidate.id === besideId);
      if (!anchor) {
        return null;
      }
      const rect = placeItemBeside(absoluteRect(anchor, items), item, items);
      return { items: [...items, { ...item, ...rect, parentId: undefined }] };
    }
    case "group": {
      const ids = new Set(command.ids);
      const bounds = boundsOf(items
        .filter(item => ids.has(item.id) && item.type !== "ink" && item.type !== "frame")
        .map(item => absoluteRect(item, items)));
      if (!available(board, command.id) || !bounds) {
        return null;
      }
      const frame: FrameItem = {
        id: command.id, type: "frame", title: command.title ?? "", createdBy: command.createdBy ?? "user",
        x: bounds.x - FRAME_PADDING, y: bounds.y - FRAME_HEADER,
        width: bounds.width + FRAME_PADDING * 2,
        height: bounds.height + FRAME_HEADER + FRAME_PADDING + 32
      };
      return { items: [...items, frame] };
    }
    case "compare":
      return available(board, command.id) ? compareImages(board, new Set(command.ids), command.id) : null;
    case "pin": {
      const parent = items.find(item => item.id === command.parentId);
      const { at, id } = command;
      if (!parent || !available(board, id) || parent.width <= 0 || parent.height <= 0 ||
          !Number.isFinite(at.x) || !Number.isFinite(at.y)) {
        return null;
      }
      const rect = absoluteRect(parent, items);
      const pin = { x: at.x - rect.x, y: at.y - rect.y };
      const size = { width: 220, height: 72 };
      const place = placePinnedNote(parent, pin, size, items, relationships);
      const note: NoteItem = {
        id, type: "note", parentId: parent.id, pin: { x: pin.x / rect.width, y: pin.y / rect.height },
        x: place.x - rect.x, y: place.y - rect.y, ...size, content: command.content ?? "", createdBy: "user"
      };
      return { items: [...items, note] };
    }
    case "decision": {
      const ids = new Set(command.ids);
      let changed = false;
      const next = items.map(item => {
        if (!ids.has(item.id) || (item.type !== "image" && item.type !== "linked" && item.type !== "svg")) {
          return item;
        }
        const toggle = item.status === command.status;
        const status: DecisionStatus = toggle ? "candidate" : command.status;
        const reason = toggle ? undefined : item.reason;
        if (item.status === status && item.reason === reason) {
          return item;
        }
        changed = true;
        return { ...item, status, reason };
      });
      return changed ? { items: next } : null;
    }
    case "ink": {
      const stroke = planCanvasStroke(items, command.id, command.points, command.color);
      return stroke && "ink" in stroke && available(board, command.id)
        ? { items: [...items, stroke.ink] } : null;
    }
    case "arrow": {
      const arrow = planCanvasArrow(items, command);
      if (!arrow || !available(board, command.id) ||
          (arrow.note && (command.noteId === command.id || !available(board, command.noteId)))) {
        return null;
      }
      return {
        ...(arrow.note && { items: [...items, arrow.note] }),
        relationships: [...relationships, arrow.relationship]
      };
    }
  }
}

/** Applying an edit never reads the clock. Persistence owns updatedAt. */
export function applyCanvasCommand(board: CanvasDocument, command: CanvasCommand): CanvasDocument {
  const patch = planCanvasCommand(board, command);
  if (!patch) {
    return board;
  }
  const next = { ...board, ...patch, revision: board.revision + 1 };
  return { ...next, ...assignCanvasTags(next) };
}
