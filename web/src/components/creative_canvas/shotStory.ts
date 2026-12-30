/**
 * The story of one shot on the canvas, from left to right: its words, a still,
 * the stills made from it, a clip, and the takes of that clip.
 *
 * A step is never replaced. A card keeps the picture it was made with, a change
 * makes a new card beside it, and a choice for the film is a mark on a card. The
 * storyboard holds which card is in the film now.
 */

import type { Shot } from "@nodetool-ai/protocol";
import type { StoreApi } from "zustand";

import { containingFrame } from "./commands";
import type { CreativeCanvasState } from "./CreativeCanvasStore";
import {
  absoluteRect,
  estimateTextHeight,
  fitSize,
  GROUP_OFFSET,
  newId
} from "./layout";
import {
  clipOwnerOf,
  lineBetween,
  placeRight,
  shownTake,
  TAKE_HEIGHT,
  TAKE_WIDTH
} from "./takes";
import type {
  CanvasItem,
  CanvasRelationship,
  ImageItem,
  TakeItem,
  TextItem
} from "./types";
import type { StoryboardBoard } from "@nodetool-ai/storyboard-editor/store";
import { useStoryboardStore } from "../../editor_host/storyboard/StoryboardStore";
import { assetIdFromLocator } from "../../utils/mediaRef";

const WORDS_WIDTH = 240;
const STILL_EDGE = 360;
const START = 80;

export interface StoryShot {
  storyboardId: string;
  shotId: string;
}

const ratioOf = (aspectRatio: string): { width: number; height: number } => {
  const [width, height] = aspectRatio.split(":").map(Number);
  return width > 0 && height > 0
    ? fitSize(width * 1000, height * 1000, STILL_EDGE)
    : fitSize(16, 9, STILL_EDGE);
};

/**
 * The first steps of a shot's story: copies of what the shot is now. Null when
 * the shot has no still to start from.
 */
export const startShotStory = (
  storyboardId: string,
  board: Pick<StoryboardBoard, "shots" | "aspectRatio">,
  shotId: string
): { items: CanvasItem[]; relationships: CanvasRelationship[] } | null => {
  const shot = board.shots.find((candidate) => candidate.id === shotId);
  const stillId =
    shot?.keyframe?.asset_id ?? assetIdFromLocator(shot?.keyframe?.uri);
  if (!shot || !stillId) {
    return null;
  }
  const items: CanvasItem[] = [];
  const relationships: CanvasRelationship[] = [];
  const title = `Shot ${shot.index + 1}${shot.slug?.trim() ? ` · ${shot.slug.trim()}` : ""}`;

  const size = ratioOf(board.aspectRatio);
  const still: ImageItem = {
    ...size,
    id: newId(),
    type: "image",
    x: START + WORDS_WIDTH + GROUP_OFFSET,
    y: START,
    mediaKey: "",
    assetId: stillId,
    caption: title,
    createdBy: "user",
    usedInShot: {
      storyboardId,
      shotId,
      ...(shot.scene_id && { sceneId: shot.scene_id })
    }
  };
  if (shot.action?.trim()) {
    const content = shot.action.trim();
    const words: TextItem = {
      id: newId(),
      type: "text",
      x: START,
      y: START,
      width: WORDS_WIDTH,
      height: estimateTextHeight(content, WORDS_WIDTH, "text"),
      content,
      createdBy: "user"
    };
    items.push(words);
    relationships.push(lineBetween(words.id, still.id));
  }
  items.push(still);

  const owner = clipOwnerOf(board.shots, shotId);
  if (owner?.clip?.asset_id) {
    const take: TakeItem = {
      id: newId(),
      type: "take",
      x: still.x + still.width + GROUP_OFFSET,
      y: START,
      width: TAKE_WIDTH,
      height: TAKE_HEIGHT,
      storyboardId,
      shotId: owner.id,
      assetId: owner.clip.asset_id,
      createdBy: "user"
    };
    items.push(take);
    relationships.push(lineBetween(still.id, take.id));
  }
  return { items, relationships };
};

/** The shot a card belongs to, found by the lines back to where it came from. */
export const storyShotOf = (
  { items, relationships }: Pick<CreativeCanvasState, "items" | "relationships">,
  itemId: string
): StoryShot | null => {
  const byId = new Map(items.map((item) => [item.id, item]));
  const seen = new Set<string>([itemId]);
  // The list grows while it is walked: nearest cards come first.
  const queue = [itemId];
  for (const id of queue) {
    const item = byId.get(id);
    if (item?.type === "image" && item.usedInShot) {
      const { storyboardId, shotId } = item.usedInShot;
      return { storyboardId, shotId };
    }
    if (item?.type === "take") {
      return { storyboardId: item.storyboardId, shotId: item.shotId };
    }
    for (const line of relationships) {
      if (
        line.type === "derived_from" &&
        line.target === id &&
        !seen.has(line.source)
      ) {
        seen.add(line.source);
        queue.push(line.source);
      }
    }
  }
  return null;
};

/** An empty clip card beside a still. It asks for the words and the price. */
export const addClipDraft = (
  store: StoreApi<CreativeCanvasState>,
  still: ImageItem,
  stillAssetId: string,
  { storyboardId, shotId }: StoryShot
): string => {
  const state = store.getState();
  // A generated still sits in a frame. The next step starts after the frame.
  const from = containingFrame(state, still.id) ?? still;
  const card: TakeItem = {
    ...placeRight(absoluteRect(from, state.items), state.items),
    id: newId(),
    type: "take",
    storyboardId,
    shotId,
    stillAssetId,
    createdBy: "user"
  };
  state.addItems([card], [lineBetween(still.id, card.id)]);
  return card.id;
};

/** Before another take goes into the film, mark the cards that leave it. */
export const rememberFilmTake = (
  store: StoreApi<CreativeCanvasState>,
  { storyboardId, shotId }: StoryShot
): void => {
  const shot: Shot | undefined = useStoryboardStore
    .getState()
    .getBoard(storyboardId)
    ?.shots.find((candidate) => candidate.id === shotId);
  for (const item of store.getState().items) {
    if (
      item.type === "take" &&
      item.storyboardId === storyboardId &&
      item.shotId === shotId &&
      shownTake(item, shot)?.inFilm
    ) {
      store.getState().updateItem(item.id, { wasInFilm: true }, false);
    }
  }
};
