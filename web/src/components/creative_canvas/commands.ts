/**
 * Board commands shared by toolbars, keyboard shortcuts and (later) the agent.
 */

import type { StoreApi } from "zustand";

import type { CreativeCanvasState } from "./CreativeCanvasStore";
import {
  FRAME_HEADER,
  FRAME_PADDING,
  GRID_GAP,
  absoluteRect,
  boundsOf,
  contains,
  fitSize,
  newId
} from "./layout";
import { loadImage, putMediaWithUrl } from "./mediaStore";
import { useAssetStore } from "../../stores/AssetStore";
import type {
  CanvasItem,
  CanvasRelationship,
  CreatedBy,
  DecisionStatus,
  FrameItem,
  ImageItem,
  NoteItem,
  StoryboardShotItem,
  TextItem
} from "./types";

type Store = StoreApi<CreativeCanvasState>;

const topLevel = (state: CreativeCanvasState, ids: string[]): CanvasItem[] =>
  state.items.filter((item) => ids.includes(item.id) && item.type !== "ink");

/** Wrap items in a frame. Returns its id, or null when there is nothing to wrap. */
export const groupItems = (
  store: Store,
  ids: string[],
  title: string,
  createdBy: CreatedBy
): string | null => {
  const state = store.getState();
  const items = topLevel(state, ids).filter((item) => item.type !== "frame");
  const bounds = boundsOf(items.map((item) => absoluteRect(item, state.items)));
  if (!bounds) {
    return null;
  }
  const frame: FrameItem = {
    id: newId(),
    type: "frame",
    x: bounds.x - FRAME_PADDING,
    y: bounds.y - FRAME_HEADER,
    width: bounds.width + FRAME_PADDING * 2,
    height: bounds.height + FRAME_HEADER + FRAME_PADDING + 32,
    title,
    createdBy
  };
  state.addItems([frame]);
  return frame.id;
};

export const groupSelection = (store: Store): void => {
  const frameId = groupItems(store, store.getState().selectedIds, "", "user");
  if (frameId) {
    store.getState().setSelection([frameId]);
  }
};

type ComparableItem = ImageItem | StoryboardShotItem;

/** Lay the selected visual items out in one row at equal height, in a new frame. */
export const compareSelection = (store: Store): void => {
  const state = store.getState();
  const visualItems = topLevel(state, state.selectedIds).filter(
    (item): item is ComparableItem =>
      item.type === "image" || item.type === "storyboard-shot"
  );
  if (visualItems.length < 2) {
    return;
  }
  const rectById = new Map(
    visualItems.map((item) => [item.id, absoluteRect(item, state.items)])
  );
  const bounds = boundsOf([...rectById.values()]);
  if (!bounds) {
    return;
  }
  const height = Math.max(...visualItems.map((item) => item.height));
  const ordered = [...visualItems].sort(
    (a, b) => (rectById.get(a.id)?.x ?? a.x) - (rectById.get(b.id)?.x ?? b.x)
  );
  state.checkpoint();
  let x = bounds.x + FRAME_PADDING;
  const y = bounds.y + bounds.height + FRAME_HEADER + GRID_GAP * 3;
  const targetById = new Map<
    string,
    { x: number; y: number; width: number; height: number }
  >();
  for (const item of ordered) {
    const safeHeight = item.height > 0 ? item.height : height;
    const width = Math.round((item.width / safeHeight) * height);
    targetById.set(item.id, { x, y, width, height });
    x += width + GRID_GAP;
  }
  const frame: FrameItem = {
    id: newId(),
    type: "frame",
    x: bounds.x,
    y: y - FRAME_HEADER,
    width: x - bounds.x - GRID_GAP + FRAME_PADDING,
    height: height + FRAME_HEADER + FRAME_PADDING + 40,
    title: "Compare",
    createdBy: "user"
  };
  store.setState((s) => ({
    items: [
      frame,
      ...s.items.map((item) => {
        const target = targetById.get(item.id);
        if (!target) {
          return item;
        }
        return {
          ...item,
          parentId: undefined,
          x: target.x,
          y: target.y,
          width: target.width,
          height: target.height
        };
      })
    ],
    revision: s.revision + 1
  }));
};

export const setDecision = (store: Store, ids: string[], status: DecisionStatus): void => {
  const state = store.getState();
  state.checkpoint();
  store.setState((s) => ({
    revision: s.revision + 1,
    items: s.items.map((item) =>
      ids.includes(item.id) && (item.type === "image" || item.type === "linked")
        ? {
            ...item,
            status: item.status === status ? "candidate" : status,
            reason: item.status === status ? undefined : item.reason
          }
        : item
    )
  }));
};

/** Frames whose bounds contain the given item's centre. */
export const containingFrame = (
  state: CreativeCanvasState,
  itemId: string
): FrameItem | undefined => {
  const item = state.items.find((candidate) => candidate.id === itemId);
  if (!item || item.type === "frame") {
    return undefined;
  }
  const rect = absoluteRect(item, state.items);
  return state.items.find(
    (candidate): candidate is FrameItem =>
      candidate.type === "frame" && contains(candidate, rect)
  );
};

const SAMPLE_STILLS = [
  { file: "01-wave", caption: "Shot 01 · the wave" },
  { file: "02-dry", caption: "Shot 02 · waiting for the dryer" },
  { file: "03-door", caption: "Shot 03 · the door (needs a new look)" },
  { file: "04-spill", caption: "Shot 04 · the spill" }
];

/** Best-effort upload to the project asset store so canvas images sync across browsers. */
const uploadCanvasImage = async (
  file: File,
  projectId: string | undefined
): Promise<string | undefined> => {
  try {
    const asset = await useAssetStore
      .getState()
      .createAsset(file, undefined, undefined, undefined, "file", projectId);
    return asset.id;
  } catch (error) {
    console.warn("Canvas image upload failed; keeping local copy only", error);
    return undefined;
  }
};

/** A small Midnight Laundry board with cached stills for trying the loop. */
export const loadSampleBoard = async (store: Store): Promise<void> => {
  const projectId = store.getState().projectId;
  const images: ImageItem[] = [];
  let x = 0;
  for (const still of SAMPLE_STILLS) {
    const response = await fetch(`/examples/canvas/midnight-laundry/${still.file}.jpg`);
    const blob = await response.blob();
    const mediaKey = newId();
    const url = await putMediaWithUrl(mediaKey, blob);
    const img = await loadImage(url);
    const size = fitSize(img.width, img.height, 320);
    const file = new File([blob], `${still.file}.jpg`, { type: blob.type || "image/jpeg" });
    const assetId = await uploadCanvasImage(file, projectId);
    images.push({
      id: newId(),
      type: "image",
      x,
      y: 120,
      width: size.width,
      height: size.height,
      mediaKey,
      assetId,
      caption: still.caption,
      createdBy: "user"
    });
    x += size.width + GRID_GAP * 2;
  }
  const heading: TextItem = {
    id: newId(),
    type: "text",
    x: 0,
    y: 0,
    width: 640,
    height: 40,
    content: "Midnight Laundry · rework shot 03",
    createdBy: "user"
  };
  const door = images[2];
  const note: NoteItem = {
    id: newId(),
    type: "note",
    x: door.x,
    y: door.y + door.height + 160,
    width: 240,
    height: 120,
    content: "Light should come from the laundromat, not the street. Keep her coat.",
    createdBy: "user"
  };
  const arrow: CanvasRelationship = {
    id: newId(),
    source: note.id,
    target: door.id,
    type: "annotation",
    label: "fix this"
  };
  store.getState().addItems([heading, ...images, note], [arrow]);
};

export const addImageFiles = async (
  store: Store,
  files: File[],
  at: { x: number; y: number }
): Promise<string[]> => {
  const projectId = store.getState().projectId;
  const created: ImageItem[] = [];
  let offsetX = 0;
  for (const file of files) {
    if (!file.type.startsWith("image/")) {
      continue;
    }
    const mediaKey = newId();
    const url = await putMediaWithUrl(mediaKey, file);
    const img = await loadImage(url);
    const size = fitSize(img.width, img.height, 360);
    const assetId = await uploadCanvasImage(file, projectId);
    created.push({
      id: newId(),
      type: "image",
      x: at.x + offsetX,
      y: at.y,
      width: size.width,
      height: size.height,
      mediaKey,
      assetId,
      caption: file.name.replace(/\.[^.]+$/, ""),
      createdBy: "user"
    });
    offsetX += size.width + GRID_GAP;
  }
  if (created.length > 0) {
    store.getState().addItems(created);
    store.getState().setSelection(created.map((item) => item.id));
  }
  return created.map((item) => item.id);
};
