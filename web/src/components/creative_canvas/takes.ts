/**
 * Takes on the canvas: which cards a clip has, where a new one goes, and the
 * canvas pen on a card's picture.
 *
 * A card holds ids only. The take itself, its notes and which take is in the
 * film live in the storyboard document, so the card is never out of date.
 */

import {
  clipTakesOf,
  describeTakeNote,
  takeNotesOf,
  type ClipVersion,
  type Shot
} from "@nodetool-ai/protocol";
import type { StoreApi } from "zustand";

import type { CreativeCanvasState } from "./CreativeCanvasStore";
import {
  absoluteRect,
  boundsOf,
  GRID_GAP,
  intersects,
  newId,
  placeItemBeside,
  type Rect
} from "./layout";
import type { CanvasItem, CanvasRelationship, TakeItem } from "./types";
import { useStoryboardStore } from "../../editor_host/storyboard/StoryboardStore";
import { markTake } from "../../editor_host/storyboard/takeActions";

type Store = StoreApi<CreativeCanvasState>;

export const TAKE_WIDTH = 480;
/** The card measures itself. This is its height until then. */
export const TAKE_HEIGHT = 400;
/** Room between two takes, for the line that joins them. */
const TAKE_GAP = GRID_GAP * 3;

/** The shot that owns the clip this shot plays from. */
export const clipOwnerOf = (
  shots: readonly Shot[],
  shotId: string
): Shot | undefined => {
  const shot = shots.find((candidate) => candidate.id === shotId);
  const ownerId = shot?.covered_by?.shot_id;
  return ownerId && !shot?.clip
    ? shots.find((candidate) => candidate.id === ownerId)
    : shot;
};

export interface ShownTake {
  version: ClipVersion;
  /** 1 for the oldest take. */
  number: number;
  /** This take is the shot's clip. */
  inFilm: boolean;
}

const showsVersion = (
  item: Pick<TakeItem, "assetId" | "takeId">,
  version: ClipVersion
): boolean =>
  item.assetId
    ? version.asset_id === item.assetId
    : Boolean(item.takeId) && version.take?.id === item.takeId;

/** The take a card shows, or null while it renders or after it was deleted. */
export const shownTake = (
  item: Pick<TakeItem, "assetId" | "takeId">,
  shot: Shot | undefined
): ShownTake | null => {
  const versions = shot ? clipTakesOf(shot) : [];
  const index = versions.findIndex((version) => showsVersion(item, version));
  const version = versions[index];
  return version
    ? {
        version,
        number: index + 1,
        inFilm: Boolean(version.asset_id) && shot?.clip?.asset_id === version.asset_id
      }
    : null;
};

/** A take in words, for the agent: its number, its notes and its direction. */
export const describeTake = (
  item: TakeItem,
  board: { shots: Shot[] } | undefined
): string => {
  const shot = board?.shots.find((candidate) => candidate.id === item.shotId);
  const shown = shownTake(item, shot);
  if (!shot || !shown) {
    return "video take, not rendered";
  }
  const { version, number, inFilm } = shown;
  const assetId = version.asset_id ?? "";
  return [
    `video take ${number}${inFilm ? " (in the film)" : ""}, asset_id ${assetId}`,
    ...takeNotesOf(shot, assetId).map(
      (note) => `note: ${describeTakeNote(note)}`
    ),
    ...(version.take?.direction ? [`direction: ${version.take.direction}`] : [])
  ].join("\n");
};

const takeCards = (
  items: readonly CanvasItem[],
  boardId: string,
  shotId: string
): TakeItem[] =>
  items.filter(
    (item): item is TakeItem =>
      item.type === "take" &&
      item.storyboardId === boardId &&
      item.shotId === shotId
  );

/** A free place in the row of `beside`, to its right. */
export const placeRight = (beside: Rect, items: readonly CanvasItem[]): Rect => {
  const rect: Rect = {
    x: beside.x + beside.width + TAKE_GAP,
    y: beside.y,
    width: TAKE_WIDTH,
    height: TAKE_HEIGHT
  };
  const obstacles = items
    .filter((item) => !item.parentId && item.type !== "ink")
    .map((item) => absoluteRect(item, items))
    .sort((a, b) => a.x - b.x);
  for (const obstacle of obstacles) {
    if (intersects(rect, obstacle, GRID_GAP)) {
      rect.x = obstacle.x + obstacle.width + TAKE_GAP;
    }
  }
  return rect;
};

export const lineBetween = (from: string, to: string): CanvasRelationship => ({
  id: newId(),
  source: from,
  target: to,
  type: "derived_from"
});

/**
 * Put every take of a shot's clip on the canvas that is not there yet, in one
 * row under the storyboard. Returns the ids of all its cards.
 */
export const showTakes = (
  store: Store,
  boardId: string,
  shotId: string
): string[] => {
  const shot = clipOwnerOf(
    useStoryboardStore.getState().getBoard(boardId)?.shots ?? [],
    shotId
  );
  if (!shot) {
    return [];
  }
  const state = store.getState();
  const cards = takeCards(state.items, boardId, shot.id);
  const added: TakeItem[] = [];
  const lines: CanvasRelationship[] = [];
  const cardOf = (matches: (card: TakeItem) => boolean): TakeItem | undefined =>
    [...cards, ...added].find(matches);

  for (const version of clipTakesOf(shot)) {
    if (!version.asset_id || cardOf((card) => showsVersion(card, version))) {
      continue;
    }
    const items = [...state.items, ...added];
    const row = boundsOf(
      [...cards, ...added].map((card) => absoluteRect(card, items))
    );
    const strip = items.find(
      (item) =>
        item.type === "storyboard-strip" && item.storyboardId === boardId
    );
    const rect = row
      ? placeRight(row, items)
      : placeItemBeside(
          strip
            ? absoluteRect(strip, items)
            : { x: 0, y: 0, width: 0, height: 0 },
          { width: TAKE_WIDTH, height: TAKE_HEIGHT },
          items,
          "below"
        );
    const card: TakeItem = {
      ...rect,
      id: newId(),
      type: "take",
      storyboardId: boardId,
      shotId: shot.id,
      assetId: version.asset_id,
      createdBy: "user"
    };
    const from = version.take?.from_asset_id;
    const source =
      from &&
      cardOf((other) => shownTake(other, shot)?.version.asset_id === from);
    if (source) {
      lines.push(lineBetween(source.id, card.id));
    }
    added.push(card);
  }
  if (added.length > 0) {
    state.addItems(added, lines);
  }
  const ids = [...cards, ...added].map((card) => card.id);
  store.getState().setSelection([]);
  return ids;
};

/** A card for a take that starts to render, beside the take it comes from. */
export const addRenderingTake = (
  store: Store,
  source: TakeItem,
  takeId: string
): string => {
  const state = store.getState();
  const card: TakeItem = {
    ...placeRight(absoluteRect(source, state.items), state.items),
    id: newId(),
    type: "take",
    storyboardId: source.storyboardId,
    shotId: source.shotId,
    takeId,
    createdBy: "user"
  };
  state.addItems([card], [lineBetween(source.id, card.id)]);
  return card.id;
};

/** Marks the picture of a take card in the DOM, for the canvas pen. */
export const TAKE_PICTURE_ATTRIBUTE = "data-take-picture";

/**
 * A stroke of the canvas pen over a take card is a note on the moment that is
 * showing. Points are screen coordinates. `root` scopes the DOM lookup to the
 * active canvas stage so an inactive mounted workspace tab with a copied take
 * id is never paused or sampled. Returns the note's id, or null when the
 * stroke missed the picture.
 */
export const strokeOnTake = (
  item: TakeItem,
  points: readonly [number, number][],
  root: ParentNode | null = document
): string | null => {
  if (!root) {
    return null;
  }
  const shot = useStoryboardStore
    .getState()
    .getBoard(item.storyboardId)
    ?.shots.find((candidate) => candidate.id === item.shotId);
  const assetId = shownTake(item, shot)?.version.asset_id;
  const escapedId =
    typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(item.id)
      : item.id.replace(/["\\]/g, "\\$&");
  const picture = root.querySelector(
    `[${TAKE_PICTURE_ATTRIBUTE}="${escapedId}"]`
  );
  const video = picture?.querySelector("video");
  if (!assetId || !picture || !video) {
    return null;
  }
  const box = picture.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) {
    return null;
  }
  const inPicture = points
    .map(([x, y]): [number, number] => [
      (x - box.left) / box.width,
      (y - box.top) / box.height
    ])
    .filter(([x, y]) => x >= 0 && x <= 1 && y >= 0 && y <= 1);
  if (inPicture.length < 2) {
    return null;
  }
  video.pause();
  return markTake(
    { boardId: item.storyboardId, shotId: item.shotId },
    assetId,
    video.currentTime,
    { kind: "stroke", points: inPicture }
  );
};
