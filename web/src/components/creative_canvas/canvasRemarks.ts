/**
 * The board in words: what an item is, which notes, strokes and arrows belong
 * to it, and what changed since the last request. The agent reads this beside
 * the picture, and the same numbers name the items in both.
 */

import type { Shot } from "@nodetool-ai/protocol";

import { absoluteRect, intersects, pictureRect, type Rect } from "./layout";
import type {
  CanvasDocument,
  CanvasItem,
  CanvasRelationship,
  InkItem,
  NoteItem,
  ReferenceRole,
  StoryboardShotItem,
  TextItem
} from "./types";
import { describeTake } from "./takes";
import { getCanvasStoryboardStore } from "./creativeCanvasHost";
import { assetLocator } from "../../utils/mediaRef";

export type BoardState = Pick<CanvasDocument, "items" | "relationships" | "tags">;

const MAX_LISTED = 24;
const MAX_QUOTE = 600;

const quote = (value: string): string =>
  JSON.stringify(value.length > MAX_QUOTE ? `${value.slice(0, MAX_QUOTE)}…` : value);

export const tagOf = (board: Pick<BoardState, "tags">, id: string): string =>
  String(board.tags[id] ?? "?");

/** An item number as a person or the agent writes it: `7` or `#7`. */
export const parseTag = (value: string): number | null => {
  const match = /^#?(\d{1,6})$/.exec(value.trim());
  return match ? Number(match[1]) : null;
};

/** The item or arrow id behind a written number, when there is one. */
export const idForTag = (board: Pick<BoardState, "tags">, value: string): string | null => {
  const tag = parseTag(value);
  if (tag === null) {
    return null;
  }
  return Object.keys(board.tags).find((id) => board.tags[id] === tag) ?? null;
};

export interface ResolvedShotInfo {
  label: string;
  locator: string | null;
  assetId?: string;
}

export const resolveShotInfo = (
  board: { shots: Shot[] } | undefined,
  item: Pick<StoryboardShotItem, "shotId">
): ResolvedShotInfo => {
  const shots = board?.shots ?? [];
  const index = shots.findIndex((candidate) => candidate.id === item.shotId);
  const shot = index >= 0 ? shots[index] : undefined;
  const numberLabel = index >= 0 ? `Shot ${String(index + 1).padStart(2, "0")}` : "Shot";
  const slug = shot?.slug?.trim() || shot?.action?.trim();
  const label = slug ? `${numberLabel} · ${slug}` : numberLabel;
  const assetId = shot?.keyframe?.asset_id ?? undefined;
  const locator = assetId ? assetLocator(assetId) : shot?.keyframe?.uri || null;
  return { label, locator, assetId };
};

const DECISION_WORDS: Record<string, string> = {
  picked: "picked by the user",
  set_aside: "set aside by the user",
  approved: "approved"
};

const describeItem = (item: CanvasItem): string => {
  const parts: string[] = [];
  switch (item.type) {
    case "image":
      parts.push(item.caption ? `image ${quote(item.caption)}` : "image");
      parts.push(
        item.assetId
          ? `asset_id ${item.assetId}`
          : "not in the library yet, so call ui_canvas_export_items before an edit"
      );
      break;
    case "svg":
      parts.push(item.title ? `diagram ${quote(item.title)}` : "diagram");
      break;
    case "text":
    case "note":
      parts.push(`${item.type} ${quote(item.content)}`);
      break;
    case "frame":
      parts.push(item.title ? `group ${quote(item.title)}` : "group");
      break;
    case "ink":
      parts.push(item.text ? `stroke ${quote(item.text)}` : "stroke");
      break;
    case "slot":
      parts.push(item.error ? "failed result" : "result still in progress");
      break;
    case "linked":
      parts.push(`linked ${item.kind}${item.title ? ` ${quote(item.title)}` : ""}`);
      parts.push(`ref_id ${item.refId}`);
      if (item.shotId) {
        parts.push(`shot_id ${item.shotId}`);
      }
      break;
    case "storyboard-strip": {
      const board = getCanvasStoryboardStore().getState().boards[item.storyboardId];
      parts.push(board?.title ? `storyboard ${quote(board.title)}` : "storyboard");
      parts.push(`storyboard_id ${item.storyboardId}`);
      break;
    }
    case "storyboard-shot": {
      const board = getCanvasStoryboardStore().getState().boards[item.storyboardId];
      const { label, assetId } = resolveShotInfo(board, item);
      parts.push(`storyboard shot ${quote(label)}`);
      parts.push(`storyboard_id ${item.storyboardId}`, `shot_id ${item.shotId}`);
      if (assetId) {
        parts.push(`asset_id ${assetId}`);
      }
      break;
    }
    case "take": {
      const board = getCanvasStoryboardStore().getState().boards[item.storyboardId];
      parts.push(describeTake(item, board));
      parts.push(`storyboard_id ${item.storyboardId}`, `shot_id ${item.shotId}`);
      break;
    }
  }
  if ("status" in item && item.status && DECISION_WORDS[item.status]) {
    parts.push(DECISION_WORDS[item.status]);
  }
  if (item.createdBy === "agent") {
    parts.push("made by you");
  }
  return parts.join(", ");
};

export interface Remarks {
  notes: (NoteItem | TextItem)[];
  strokes: InkItem[];
  arrows: CanvasRelationship[];
}

/** Everything said about the given items: ink on them, notes and arrows. */
export const collectRemarks = (board: BoardState, itemIds: string[]): Remarks => {
  const targets = new Set(itemIds);
  const arrows = board.relationships.filter(
    (rel) => rel.type === "annotation" && (targets.has(rel.source) || targets.has(rel.target))
  );
  const connected = new Set(arrows.flatMap((rel) => [rel.source, rel.target]));
  const attached = (item: CanvasItem): boolean =>
    item.parentId !== undefined && targets.has(item.parentId);
  return {
    arrows,
    strokes: board.items.filter(
      (item): item is InkItem => item.type === "ink" && !targets.has(item.id) && attached(item)
    ),
    notes: board.items.filter(
      (item): item is NoteItem | TextItem =>
        (item.type === "note" || item.type === "text") &&
        !targets.has(item.id) &&
        (attached(item) || connected.has(item.id))
    )
  };
};

const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** `1 note, 2 strokes`, or null when nothing is attached. */
export const remarksSummary = ({ notes, strokes, arrows }: Remarks): string | null => {
  const parts = [
    notes.length > 0 ? plural(notes.length, "note") : "",
    strokes.length > 0 ? plural(strokes.length, "stroke") : "",
    arrows.length > 0 ? plural(arrows.length, "arrow") : ""
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : null;
};

const percent = (value: number): number => Math.round(Math.min(1, Math.max(0, value)) * 100);

/** Where a stroke sits on the picture it marks. */
const strokePlace = (stroke: InkItem, parent: CanvasItem): string => {
  const picture = pictureRect(parent);
  const left = percent((stroke.x - picture.x) / picture.width);
  const right = percent((stroke.x + stroke.width - picture.x) / picture.width);
  const top = percent((stroke.y - picture.y) / picture.height);
  const bottom = percent((stroke.y + stroke.height - picture.y) / picture.height);
  return `${left}-${right}% across, ${top}-${bottom}% down`;
};

const pinPlace = (pin: NonNullable<NoteItem["pin"]>, parent: CanvasItem): string => {
  const picture = pictureRect(parent);
  const across = percent((pin.x * parent.width - picture.x) / picture.width);
  const down = percent((pin.y * parent.height - picture.y) / picture.height);
  return `${across}% across, ${down}% down`;
};

const by = (item: CanvasItem): string => (item.createdBy === "agent" ? "your " : "");

export const remarkLines = (board: BoardState, remarks: Remarks): string[] => {
  const byId = new Map(board.items.map((item) => [item.id, item]));
  const lines: string[] = [];
  for (const note of remarks.notes) {
    const parent = note.parentId ? byId.get(note.parentId) : undefined;
    const pinned =
      note.type === "note" && note.pin && parent
        ? `, pinned to ${tagOf(board, parent.id)} at ${pinPlace(note.pin, parent)}`
        : "";
    lines.push(`${by(note)}${note.type} ${tagOf(board, note.id)}${pinned}: ${quote(note.content)}`);
  }
  const silent = new Map<string, number>();
  for (const stroke of remarks.strokes) {
    const parent = stroke.parentId ? byId.get(stroke.parentId) : undefined;
    if (!parent) {
      continue;
    }
    if (!stroke.text) {
      const key = `${by(stroke)}strokes on ${tagOf(board, parent.id)}`;
      silent.set(key, (silent.get(key) ?? 0) + 1);
      continue;
    }
    lines.push(
      `${by(stroke)}stroke ${tagOf(board, stroke.id)} on ${tagOf(board, parent.id)} (${strokePlace(stroke, parent)}): ${quote(stroke.text)}`
    );
  }
  for (const [key, count] of silent) {
    lines.push(`${key} without words: ${count}`);
  }
  for (const arrow of remarks.arrows) {
    lines.push(
      `arrow ${tagOf(board, arrow.id)} from ${tagOf(board, arrow.source)} to ${tagOf(board, arrow.target)}${arrow.label ? `: ${quote(arrow.label)}` : ""}`
    );
  }
  return lines;
};

const contentOf = (item: CanvasItem): string =>
  JSON.stringify({
    content: "content" in item ? item.content : undefined,
    text: item.type === "ink" ? item.text : undefined,
    title: "title" in item ? item.title : undefined,
    caption: "caption" in item ? item.caption : undefined
  });

const listTags = (board: Pick<BoardState, "tags">, ids: string[]): string => {
  const shown = ids.slice(0, MAX_LISTED).map((id) => tagOf(board, id)).join(", ");
  return ids.length > MAX_LISTED ? `${shown} and ${ids.length - MAX_LISTED} more` : shown;
};

/** What the person did to the board between two looks. */
export const changeLines = (
  previous: Pick<BoardState, "items" | "relationships">,
  board: BoardState
): string[] => {
  const before = new Map(previous.items.map((item) => [item.id, item]));
  const after = new Set(board.items.map((item) => item.id));
  const groups: Record<string, string[]> = {
    added: [],
    edited: [],
    moved: [],
    resized: [],
    picked: [],
    "set aside": [],
    "decision cleared": []
  };
  for (const item of board.items) {
    const old = before.get(item.id);
    if (!old) {
      if (item.createdBy === "user" && item.type !== "storyboard-shot") {
        groups.added.push(item.id);
      }
      continue;
    }
    if (old === item) {
      continue;
    }
    if (contentOf(old) !== contentOf(item)) {
      groups.edited.push(item.id);
    }
    if (Math.abs(old.x - item.x) > 1 || Math.abs(old.y - item.y) > 1) {
      groups.moved.push(item.id);
    }
    // Text heights follow the content, so only a new width is a resize.
    if (Math.abs(old.width - item.width) > 1) {
      groups.resized.push(item.id);
    }
    const oldStatus = "status" in old ? old.status : undefined;
    const status = "status" in item ? item.status : undefined;
    if (oldStatus !== status) {
      const group =
        status === "picked" ? "picked" : status === "set_aside" ? "set aside" : "decision cleared";
      groups[group].push(item.id);
    }
  }
  const oldArrows = new Set(previous.relationships.map((rel) => rel.id));
  groups.added.push(
    ...board.relationships
      .filter((rel) => rel.type === "annotation" && !oldArrows.has(rel.id))
      .map((rel) => rel.id)
  );
  const removed = previous.items.filter((item) => !after.has(item.id)).map((item) => item.id);
  return Object.entries({ ...groups, removed })
    .filter(([, ids]) => ids.length > 0)
    .map(([verb, ids]) => `${verb}: ${listTags(board, ids)}`);
};

/** Items the person can see, without the marks attached to them. */
export const itemsInRegion = (board: BoardState, region: Rect): CanvasItem[] =>
  board.items.filter(
    (item) => item.type !== "ink" && intersects(absoluteRect(item, board.items), region)
  );

export interface FactsInput {
  selectedIds: string[];
  region: Rect | null;
  /** What each selected item contributes, by item id. */
  roles?: Record<string, ReferenceRole>;
  previous: Pick<BoardState, "items" | "relationships"> | null;
}

/** The written half of a request: items, remarks, changes. */
export const boardFacts = (
  board: BoardState,
  { selectedIds, region, roles, previous }: FactsInput
): string[] => {
  const line = (item: CanvasItem): string => {
    const role = roles?.[item.id];
    return `${tagOf(board, item.id)}: ${describeItem(item)}${role ? `, role ${role}` : ""}`;
  };
  const selected = board.items.filter((item) => selectedIds.includes(item.id));
  const visible = region ? itemsInRegion(board, region) : board.items;
  const visibleIds = new Set(visible.map((item) => item.id));
  // A pinned note is listed as a remark on its item, with the spot it names.
  const scope =
    selected.length > 0
      ? selected
      : visible.filter(
          (item) =>
            item.type !== "ink" &&
            !(item.type === "note" && item.parentId && visibleIds.has(item.parentId))
        );
  const listed = scope.slice(0, MAX_LISTED);
  const sections: string[] = [];
  const add = (heading: string, lines: string[]): void => {
    if (lines.length > 0) {
      sections.push([heading, ...lines.map((text) => `- ${text}`)].join("\n"));
    }
  };
  add(
    selected.length > 0 ? "Selected by the user:" : "In view, nothing is selected:",
    scope.length > listed.length
      ? [...listed.map(line), `and ${scope.length - listed.length} more, see ui_canvas_get_state`]
      : listed.map(line)
  );
  const remarks = collectRemarks(board, listed.map((item) => item.id));
  // Without a selection the notes in view are already listed above.
  const listedIds = new Set(listed.map((item) => item.id));
  add(
    "Remarks attached to these items:",
    remarkLines(board, {
      ...remarks,
      notes: remarks.notes.filter((note) => !listedIds.has(note.id))
    })
  );
  if (previous) {
    add("Changed on the canvas since the last message:", changeLines(previous, board));
  }
  return sections;
};
