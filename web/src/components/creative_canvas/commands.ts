/**
 * Board commands shared by toolbars, keyboard shortcuts and (later) the agent.
 */

import type { StoreApi } from "zustand";
import type { ImageRef, Scene, Screenplay, Shot, StoryboardBeat } from "@nodetool-ai/protocol";

import type { CreativeCanvasState } from "./CreativeCanvasStore";
import { beatsToShots } from "./beatsToShots";
import {
  beginImageUpload,
  completeImageUploadRecord,
  endImageUpload,
  failImageUploadRecord,
  getCompletedImageUpload,
  isImageUploadActive
} from "./imageUploadState";
import {
  FRAME_HEADER,
  FRAME_PADDING,
  GRID_GAP,
  absoluteRect,
  boundsOf,
  contains,
  fitSize,
  newId,
  placeItemBeside,
  placePinnedNote
} from "./layout";
import { getMediaFile, loadImage, putMediaWithUrl } from "./mediaStore";
import { createStoryboardStripItem } from "./openStoryboardCanvas";
import {
  ensureImageAssetId,
  invalidateStoryboardQueries,
  trackInFlightImageUpload
} from "./placeInShot";
import { computeStripLayout, storyboardShotNodeId } from "./StoryboardStripNode";
import { boardToDocument } from "../../hooks/storyboard/useStoryboardServerSync";
import { newDocumentId } from "../../lib/newDocumentId";
import { useAssetStore } from "../../stores/AssetStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import {
  blankStoryboardFields,
  useStoryboardStore,
  type StoryboardBoard
} from "../../stores/storyboard/StoryboardStore";
import { creationProjectId } from "../../stores/WorkspaceTabsStore";
import { trpcClient } from "../../trpc/client";
import { getErrorMessage } from "../../utils/errorHandling";
import { assetLocator } from "../../utils/mediaRef";
import type {
  CanvasItem,
  CanvasRelationship,
  CreatedBy,
  DecisionStatus,
  FrameItem,
  ImageItem,
  LinkedItem,
  NoteItem,
  StoryboardStripItem,
  SvgItem,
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

const PINNED_NOTE_SIZE = { width: 220, height: 72 };

/** Pin an empty note to a spot on an item, given in board units, and edit it. */
export const pinNoteAt = (
  store: Store,
  itemId: string,
  at: { x: number; y: number }
): string | null => {
  const state = store.getState();
  const parent = state.items.find((item) => item.id === itemId);
  if (!parent) {
    return null;
  }
  const rect = absoluteRect(parent, state.items);
  const place = placePinnedNote(
    parent,
    { x: at.x - rect.x, y: at.y - rect.y },
    PINNED_NOTE_SIZE,
    state.items,
    state.relationships
  );
  const note: NoteItem = {
    id: newId(),
    type: "note",
    parentId: parent.id,
    pin: { x: (at.x - rect.x) / rect.width, y: (at.y - rect.y) / rect.height },
    x: place.x - rect.x,
    y: place.y - rect.y,
    ...PINNED_NOTE_SIZE,
    content: "",
    createdBy: "user"
  };
  state.addItems([note]);
  state.setSelection([note.id]);
  state.setEditing(note.id);
  state.setTool("select");
  return note.id;
};

export const groupSelection = (store: Store): void => {
  const frameId = groupItems(store, store.getState().selectedIds, "", "user");
  if (frameId) {
    store.getState().setSelection([frameId]);
  }
};

/** Lay the selected images out in one row at equal height, in a new frame. */
export const compareSelection = (store: Store): void => {
  const state = store.getState();
  const visualItems = topLevel(state, state.selectedIds).filter(
    (item): item is ImageItem => item.type === "image"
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

const isDecidableItem = (
  item: CanvasItem
): item is ImageItem | LinkedItem | SvgItem =>
  item.type === "image" || item.type === "linked" || item.type === "svg";

export const setDecision = (store: Store, ids: string[], status: DecisionStatus): void => {
  const state = store.getState();
  const idSet = new Set(ids);
  const hasChange = state.items.some((item) => {
    if (!idSet.has(item.id) || !isDecidableItem(item)) {
      return false;
    }
    const nextStatus: DecisionStatus = item.status === status ? "candidate" : status;
    const nextReason = item.status === status ? undefined : item.reason;
    return item.status !== nextStatus || item.reason !== nextReason;
  });
  if (!hasChange) {
    return;
  }
  state.checkpoint();
  store.setState((s) => ({
    revision: s.revision + 1,
    items: s.items.map((item) => {
      if (!idSet.has(item.id) || !isDecidableItem(item)) {
        return item;
      }
      const nextStatus: DecisionStatus = item.status === status ? "candidate" : status;
      return {
        ...item,
        status: nextStatus,
        reason: item.status === status ? undefined : item.reason
      };
    })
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

type ImageUploadResult =
  | { ok: true; assetId: string }
  | { ok: false; error: string };

/** Upload a canvas image to the project asset store so it syncs across browsers. */
const uploadCanvasImage = async (
  file: File,
  projectId: string | undefined,
  mediaKey?: string
): Promise<ImageUploadResult> => {
  const assetPromise = useAssetStore
    .getState()
    .createAsset(file, undefined, undefined, undefined, "file", projectId)
    .then((asset) => asset.id);
  if (mediaKey && typeof trackInFlightImageUpload === "function") {
    trackInFlightImageUpload(mediaKey, assetPromise);
  }
  try {
    const assetId = await assetPromise;
    return { ok: true, assetId };
  } catch (error) {
    const message = getErrorMessage(error, "Image upload failed");
    console.warn("Canvas image upload failed; keeping local copy only", error);
    return { ok: false, error: message };
  }
};

const notifyImageUploadFailure = (count: number, reason: string): void => {
  useNotificationStore.getState().addNotification({
    type: "warning",
    alert: true,
    dismissable: true,
    content:
      count === 1
        ? `Image kept locally only (${reason}). Click retry on the image to sync it.`
        : `${count} images kept locally only (${reason}). Click retry on each image to sync.`
  });
};

/** Retry uploading a local-only canvas image from IndexedDB to the project asset store. */
export const retryImageUpload = async (
  store: Store,
  itemId: string
): Promise<boolean> => {
  const state = store.getState();
  const item = state.itemsById[itemId];
  if (
    !item ||
    item.type !== "image" ||
    item.assetId ||
    (item.uploadStatus === "pending" && isImageUploadActive(item.id, item.mediaKey))
  ) {
    return false;
  }

  const alreadyUploaded = item.mediaKey
    ? getCompletedImageUpload(item.mediaKey)
    : undefined;
  if (alreadyUploaded) {
    state.updateItem(
      itemId,
      {
        assetId: alreadyUploaded.assetId,
        uploadStatus: undefined,
        uploadError: undefined
      } as Partial<ImageItem>,
      false
    );
    return true;
  }

  beginImageUpload(itemId, item.mediaKey);
  state.updateItem(
    itemId,
    { uploadStatus: "pending", uploadError: undefined } as Partial<ImageItem>,
    false
  );

  try {
    const file = await getMediaFile(
      item.mediaKey,
      item.caption || `canvas-image-${item.id}`
    );
    if (!file) {
      const missingMessage = "Local image data is unavailable on this device.";
      failImageUploadRecord(itemId, item.mediaKey, missingMessage);
      store.getState().updateItem(
        itemId,
        { uploadStatus: "failed", uploadError: missingMessage } as Partial<ImageItem>,
        false
      );
      useNotificationStore.getState().addNotification({
        type: "error",
        alert: true,
        dismissable: true,
        content: missingMessage
      });
      return false;
    }

    const result = await uploadCanvasImage(
      file,
      store.getState().projectId,
      item.mediaKey
    );
    if (result.ok) {
      completeImageUploadRecord(itemId, item.mediaKey, result.assetId);
      store.getState().updateItem(
        itemId,
        {
          assetId: result.assetId,
          uploadStatus: undefined,
          uploadError: undefined
        } as Partial<ImageItem>,
        false
      );
      useNotificationStore.getState().addNotification({
        type: "success",
        alert: true,
        dismissable: true,
        content: "Image uploaded and synced."
      });
      return true;
    }

    failImageUploadRecord(itemId, item.mediaKey, result.error);
    store.getState().updateItem(
      itemId,
      { uploadStatus: "failed", uploadError: result.error } as Partial<ImageItem>,
      false
    );
    notifyImageUploadFailure(1, result.error);
    return false;
  } finally {
    endImageUpload(itemId, item.mediaKey);
  }
};

/** A small Midnight Laundry board with cached stills for trying the loop. */
export const loadSampleBoard = async (store: Store): Promise<void> => {
  const projectId = store.getState().projectId;
  const images: ImageItem[] = [];
  let failedCount = 0;
  let lastUploadError = "";
  let x = 0;
  for (const still of SAMPLE_STILLS) {
    const response = await fetch(`/examples/canvas/midnight-laundry/${still.file}.jpg`);
    const blob = await response.blob();
    const mediaKey = newId();
    const url = await putMediaWithUrl(mediaKey, blob);
    const img = await loadImage(url);
    const size = fitSize(img.width, img.height, 320);
    const file = new File([blob], `${still.file}.jpg`, { type: blob.type || "image/jpeg" });
    const upload = await uploadCanvasImage(file, projectId);
    if (!upload.ok) {
      failedCount += 1;
      lastUploadError = upload.error;
    }
    images.push({
      id: newId(),
      type: "image",
      x,
      y: 120,
      width: size.width,
      height: size.height,
      mediaKey,
      ...(upload.ok
        ? { assetId: upload.assetId }
        : { uploadStatus: "failed" as const, uploadError: upload.error }),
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
  if (failedCount > 0) {
    notifyImageUploadFailure(failedCount, lastUploadError);
  }
};

export const addImageFiles = async (
  store: Store,
  files: File[],
  at: { x: number; y: number }
): Promise<string[]> => {
  const projectId = store.getState().projectId;
  const pendingEntries: Array<{ item: ImageItem; file: File }> = [];
  let skippedNonImageCount = 0;
  let unreadableCount = 0;
  let offsetX = 0;
  for (const file of files) {
    if (!file.type.startsWith("image/")) {
      skippedNonImageCount += 1;
      continue;
    }
    try {
      const mediaKey = newId();
      const url = await putMediaWithUrl(mediaKey, file);
      const img = await loadImage(url);
      const size = fitSize(img.width, img.height, 360);
      const item: ImageItem = {
        id: newId(),
        type: "image",
        x: at.x + offsetX,
        y: at.y,
        width: size.width,
        height: size.height,
        mediaKey,
        uploadStatus: "pending",
        caption: file.name.replace(/\.[^.]+$/, ""),
        createdBy: "user"
      };
      pendingEntries.push({ item, file });
      offsetX += size.width + GRID_GAP;
    } catch (error) {
      unreadableCount += 1;
      console.warn(`Skipped unreadable image file "${file.name}"`, error);
    }
  }
  if (skippedNonImageCount > 0 || unreadableCount > 0) {
    const parts: string[] = [];
    if (skippedNonImageCount > 0) {
      parts.push(
        `${skippedNonImageCount} non-image file${skippedNonImageCount === 1 ? "" : "s"}`
      );
    }
    if (unreadableCount > 0) {
      parts.push(
        `${unreadableCount} unreadable image${unreadableCount === 1 ? "" : "s"}`
      );
    }
    useNotificationStore.getState().addNotification({
      type: pendingEntries.length === 0 ? "error" : "warning",
      alert: true,
      dismissable: true,
      content: `Skipped ${parts.join(" and ")}.`
    });
  }
  if (pendingEntries.length === 0) {
    return [];
  }

  const created = pendingEntries.map((entry) => entry.item);
  for (const item of created) {
    beginImageUpload(item.id, item.mediaKey);
  }
  store.getState().addItems(created);
  store.getState().setSelection(created.map((item) => item.id));

  let failedCount = 0;
  let lastError = "";
  await Promise.all(
    pendingEntries.map(async ({ item, file }) => {
      try {
        const upload = await uploadCanvasImage(file, projectId, item.mediaKey);
        if (upload.ok) {
          completeImageUploadRecord(item.id, item.mediaKey, upload.assetId);
          store.getState().updateItem(
            item.id,
            {
              assetId: upload.assetId,
              uploadStatus: undefined,
              uploadError: undefined
            } as Partial<ImageItem>,
            false
          );
        } else {
          failedCount += 1;
          lastError = upload.error;
          failImageUploadRecord(item.id, item.mediaKey, upload.error);
          store.getState().updateItem(
            item.id,
            {
              uploadStatus: "failed",
              uploadError: upload.error
            } as Partial<ImageItem>,
            false
          );
        }
      } finally {
        endImageUpload(item.id, item.mediaKey);
      }
    })
  );

  if (failedCount > 0) {
    notifyImageUploadFailure(failedCount, lastError);
  }
  return created.map((item) => item.id);
};

export interface MakeStoryboardResult {
  storyboardId: string;
  stripId: string;
  shotCount: number;
}

/**
 * Turn the selected row of beats (cards, frames, stills, and attached notes)
 * into a live storyboard placed below the selection. Loose beat cards stay on
 * the wall untouched as the record of the idea.
 */
export const makeStoryboardFromSelection = async (
  store: Store
): Promise<MakeStoryboardResult | null> => {
  const initial = store.getState();
  const selectedIds = [...initial.selectedIds];
  const draft = beatsToShots(
    {
      items: initial.items,
      relationships: initial.relationships,
      title: initial.title
    },
    selectedIds
  );
  if (draft.shots.length === 0) {
    return null;
  }

  const resolvedProjectId = initial.projectId ?? creationProjectId();

  const resolvedAssetByItemId = new Map<string, string>();
  const newlyUploadedAssetByItemId = new Map<string, string>();
  for (const beat of draft.shots) {
    const still = beat.still;
    if (!still || resolvedAssetByItemId.has(still.id)) {
      continue;
    }
    if (still.type === "image") {
      const hadAsset = Boolean(still.assetId);
      const assetId = await ensureImageAssetId(still, resolvedProjectId);
      resolvedAssetByItemId.set(still.id, assetId);
      if (!hadAsset) {
        newlyUploadedAssetByItemId.set(still.id, assetId);
        completeImageUploadRecord(still.id, still.mediaKey, assetId);
      }
    } else {
      resolvedAssetByItemId.set(still.id, still.refId);
    }
  }

  const boardId = newDocumentId();
  const sceneId = newDocumentId();
  const boardTitle = draft.title === "Untitled storyboard" ? "" : draft.title;
  const scene: Scene = {
    type: "scene",
    id: sceneId,
    slugline: boardTitle
  };

  const shots: Shot[] = draft.shots.map((beat) => {
    const assetId = beat.still ? resolvedAssetByItemId.get(beat.still.id) : undefined;
    const keyframe: ImageRef | undefined = assetId
      ? {
          type: "image",
          uri: assetLocator(assetId),
          asset_id: assetId
        }
      : undefined;
    const shot: Shot = {
      type: "shot",
      id: newDocumentId(),
      index: beat.index,
      action: beat.action,
      status: keyframe ? "keyframe_ready" : "planned",
      scene_id: sceneId
    };
    if (beat.slug) {
      shot.slug = beat.slug;
    }
    if (beat.notes) {
      shot.notes = beat.notes;
    }
    if (keyframe) {
      shot.keyframe = keyframe;
      shot.keyframe_versions = [keyframe];
    }
    return shot;
  });

  const beats: StoryboardBeat[] = shots.map((shot, idx) => ({
    id: `beat_${newDocumentId()}`,
    label: shot.slug?.trim() || `Beat ${idx + 1}`,
    line: shot.action,
    shot_id: shot.id
  }));

  const screenplay: Screenplay = {
    type: "screenplay",
    id: newDocumentId(),
    title: draft.title,
    shots,
    scenes: [scene]
  };

  const board: StoryboardBoard = {
    ...blankStoryboardFields(),
    id: boardId,
    screenplay,
    shots,
    beats,
    title: boardTitle,
    updatedAt: Date.now()
  };

  const created = await trpcClient.storyboards.create.mutate({
    id: boardId,
    name: draft.title || "Untitled storyboard",
    projectId: resolvedProjectId,
    document: boardToDocument(board)
  });

  const sbStore = useStoryboardStore.getState();
  sbStore.loadBoard(boardId, board);
  sbStore.setServerRevision(boardId, created.updatedAt, board);
  invalidateStoryboardQueries(boardId);

  const latest = store.getState();
  const selectionRects = latest.items
    .filter((item) => selectedIds.includes(item.id) && item.type !== "ink")
    .map((item) => absoluteRect(item, latest.items));
  const anchor = boundsOf(selectionRects) ?? { x: 80, y: 80, width: 0, height: 0 };

  const draftStrip = createStoryboardStripItem({
    storyboardId: boardId,
    x: anchor.x,
    y: anchor.y
  });
  const initialLayout = computeStripLayout(draftStrip, board);
  const placed = placeItemBeside(
    anchor,
    { width: initialLayout.width, height: initialLayout.height },
    latest.items,
    "below"
  );
  const stripItem: StoryboardStripItem = {
    ...draftStrip,
    x: placed.x,
    y: placed.y,
    width: initialLayout.width,
    height: initialLayout.height
  };
  const stripLayout = computeStripLayout(stripItem, board);

  const relationships: CanvasRelationship[] = [];
  for (let i = 0; i < draft.shots.length; i++) {
    const shotNodeId = storyboardShotNodeId(stripItem.id, shots[i].id);
    const seen = new Set<string>();
    for (const sourceId of draft.shots[i].sourceIds) {
      if (seen.has(sourceId)) {
        continue;
      }
      seen.add(sourceId);
      relationships.push({
        id: newId(),
        source: sourceId,
        target: shotNodeId,
        type: "derived_from",
        label: draft.shots[i].still?.id === sourceId ? "still" : "beat"
      });
    }
  }

  latest.checkpoint();
  store.setState((current) => ({
    revision: current.revision + 1,
    items: [
      ...current.items.map((item) => {
        if (item.type === "image") {
          const uploadedAssetId = newlyUploadedAssetByItemId.get(item.id);
          if (uploadedAssetId && !item.assetId) {
            return {
              ...item,
              assetId: uploadedAssetId,
              uploadStatus: undefined,
              uploadError: undefined
            };
          }
        }
        return item;
      }),
      stripItem,
      ...stripLayout.shots
    ],
    relationships: [...current.relationships, ...relationships],
    selectedIds: [stripItem.id],
    composerOpen: false
  }));

  useNotificationStore.getState().addNotification({
    type: "success",
    alert: true,
    dismissable: true,
    content: `Created storyboard with ${shots.length} shot${shots.length === 1 ? "" : "s"}.`
  });

  return {
    storyboardId: boardId,
    stripId: stripItem.id,
    shotCount: shots.length
  };
};
