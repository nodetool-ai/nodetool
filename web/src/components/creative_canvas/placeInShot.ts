/**
 * Shared action for placing an image (from the canvas, asset library, or chat)
 * into a storyboard shot as a new keyframe version, preserving prior stills in
 * the shot's version history and persisting the storyboard.
 *
 * Writes to the same storyboard are serialized so rapid consecutive drops never
 * race on the same CAS revision, and a stale-revision rejection reloads the
 * server copy before re-applying and retrying.
 */

import type { StoreApi } from "zustand";
import type { ClipEdit, ClipVersion, ImageRef, Shot, TakeNote } from "@nodetool-ai/protocol";

import type { CreativeCanvasState } from "./CreativeCanvasStore";
import {
  beginImageUpload,
  completeImageUploadRecord,
  endImageUpload,
  getCompletedImageUpload
} from "./imageUploadState";
import { newId } from "./layout";
import { getMedia } from "./mediaStore";
import type { CanvasItem, CanvasRelationship, ImageItem } from "./types";
import { getAcknowledgedStoryboardSnapshot } from "../../serverState/storyboardAcknowledgedSnapshot";
import { trpcClient } from "../../trpc/client";
import { queryClient } from "../../queryClient";
import {
  sameMediaRef,
  type StoryboardBoard
} from "@nodetool-ai/storyboard-editor/store";
import {
  boardToDocument,
  responseToBoard
} from "@nodetool-ai/storyboard-editor/sync";
import {
  flushStoryboardSave,
  hasStoryboardSaver
} from "@nodetool-ai/storyboard-editor/storyboardSaveRegistry";
import { getCanvasStoryboardStore } from "./creativeCanvasHost";
import { useAssetStore } from "../../stores/AssetStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import { getErrorMessage } from "../../utils/errorHandling";
import isEqual from "../../utils/isEqual";
import { assetLocator } from "../../utils/mediaRef";

export type ShotStillSource =
  | { kind: "image-item"; item: ImageItem }
  | { kind: "asset"; assetId: string; linkedItemId?: string };

export interface PlaceInShotOptions {
  storyboardId: string;
  shotId: string;
  source: ShotStillSource;
  projectId?: string;
  canvasStore?: StoreApi<CreativeCanvasState>;
  /** Explicit storyboard-shot canvas node id to link with a `derived_from` arrow. */
  shotNodeId?: string;
  /** Emit a success toast notification (default true). */
  notify?: boolean;
}

export interface PlaceInShotResult {
  assetId: string;
  shot: Shot;
}

export interface StoryboardMergeConflict {
  kind: "shot" | "shot_order" | "take_note" | "clip_edit" | "board_field";
  id: string;
  field?: string;
  message: string;
}

/** Raised when 3-way reconciliation detects incompatible local and server edits. */
export class StoryboardReconcileConflictError extends Error {
  readonly conflicts: readonly StoryboardMergeConflict[];

  constructor(conflicts: readonly StoryboardMergeConflict[]) {
    const summary = conflicts.map((conflict) => conflict.message).join("; ");
    super(`Storyboard merge conflict: ${summary}`);
    this.name = "StoryboardReconcileConflictError";
    this.conflicts = conflicts;
  }
}

const MAX_CAS_ATTEMPTS = 3;

const boardQueues = new Map<string, Promise<unknown>>();

/** Run storyboard mutations/saves for the same board strictly one after another. */
const serializeForBoard = <T>(
  storyboardId: string,
  task: () => Promise<T>
): Promise<T> => {
  const previous = boardQueues.get(storyboardId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  const tail = next.then(
    () => undefined,
    () => undefined
  );
  boardQueues.set(storyboardId, tail);
  void tail.finally(() => {
    if (boardQueues.get(storyboardId) === tail) {
      boardQueues.delete(storyboardId);
    }
  });
  return next;
};

const isCasConflictError = (error: unknown): boolean => {
  if (/modified since last read|modified concurrently/i.test(getErrorMessage(error))) {
    return true;
  }
  if (typeof error === "object" && error !== null && "data" in error) {
    const data = (error as { data?: { code?: unknown } }).data;
    if (data?.code === "CONFLICT") {
      return true;
    }
  }
  return false;
};

const formatShotLabel = (shot: Shot): string => {
  const num = shot.index + 1;
  const slug = shot.slug?.trim();
  return slug ? `Shot ${num} · ${slug}` : `Shot ${num}`;
};

const extensionForMime = (mimeType: string): string => {
  if (mimeType === "image/jpeg") {
    return "jpg";
  }
  if (mimeType === "image/webp") {
    return "webp";
  }
  return "png";
};

const inFlightUploadsByMediaKey = new Map<string, Promise<string>>();

/**
 * Register an active upload promise for `mediaKey` so concurrent callers
 * (such as placing an image into a shot while drop/retry upload is still
 * running) await and reuse the same asset instead of uploading a duplicate.
 */
export const trackInFlightImageUpload = (
  mediaKey: string,
  upload: Promise<string>
): Promise<string> => {
  if (!mediaKey) {
    return upload;
  }
  inFlightUploadsByMediaKey.set(mediaKey, upload);
  const cleanup = (): void => {
    if (inFlightUploadsByMediaKey.get(mediaKey) === upload) {
      inFlightUploadsByMediaKey.delete(mediaKey);
    }
  };
  void upload.then(cleanup, cleanup);
  return upload;
};

/** Return the active upload promise for `mediaKey`, if one is currently in flight. */
export const getInFlightImageUpload = (
  mediaKey: string
): Promise<string> | undefined =>
  mediaKey ? inFlightUploadsByMediaKey.get(mediaKey) : undefined;

/**
 * Ensure a canvas `ImageItem` is backed by a library asset, reusing any
 * completed or in-flight upload for `mediaKey` before uploading its IndexedDB
 * blob once if needed.
 */
export const ensureImageAssetId = async (
  image: ImageItem,
  projectId?: string
): Promise<string> => {
  if (image.assetId) {
    return image.assetId;
  }
  if (image.mediaKey) {
    const completed = getCompletedImageUpload(image.mediaKey);
    if (completed) {
      return completed.assetId;
    }
    const existing = inFlightUploadsByMediaKey.get(image.mediaKey);
    if (existing) {
      return existing;
    }
  }
  const uploadPromise = (async (): Promise<string> => {
    beginImageUpload(image.id, image.mediaKey);
    try {
      const blob = await getMedia(image.mediaKey);
      if (!blob) {
        throw new Error("Selected canvas image data is unavailable.");
      }
      const type = blob.type || "image/png";
      const ext = extensionForMime(type);
      const file = new File([blob], `canvas-image-${image.id}.${ext}`, { type });
      const asset = await useAssetStore
        .getState()
        .createAsset(file, undefined, undefined, undefined, "file", projectId);
      completeImageUploadRecord(image.id, image.mediaKey, asset.id);
      return asset.id;
    } finally {
      endImageUpload(image.id, image.mediaKey);
    }
  })();
  return trackInFlightImageUpload(image.mediaKey, uploadPromise);
};

/**
 * Invalidate tRPC storyboard list and detail queries after a direct client
 * write so other tabs and pickers see the updated document.
 */
export const invalidateStoryboardQueries = (storyboardId: string): void => {
  void queryClient.invalidateQueries({
    predicate: (query) => {
      const [path, opts] = query.queryKey as [
        string[] | undefined,
        { input?: unknown } | undefined
      ];
      if (!Array.isArray(path) || path[0] !== "storyboards") {
        return false;
      }
      if (path[1] === "list") {
        return true;
      }
      if (path[1] === "get") {
        const input = opts?.input as { id?: string } | undefined;
        return !input?.id || input.id === storyboardId;
      }
      return false;
    }
  });
};

interface PlacementSnapshot {
  hadVersion: boolean;
  previousKeyframe: ImageRef | null | undefined;
  previousHadVersionsArray: boolean;
  previousStatus: Shot["status"];
  appliedStatus: Shot["status"];
}

const BOARD_SCALAR_KEYS = [
  "title",
  "screenplay",
  "brief",
  "style",
  "creativeContext",
  "entityIds",
  "look_preset_ids",
  "aspectRatio",
  "setupStage",
  "genre",
  "directorModel",
  "imageModel",
  "videoModel",
  "timelineId",
  "importSource",
  "setupShotCount",
  "setupDirectedFrom",
  "beats",
  "oneTake",
  "sceneClips"
] as const;

const hydrateBoardFromServer = async (
  storyboardId: string
): Promise<{ board: StoryboardBoard; revision: string }> => {
  const res = await trpcClient.storyboards.get.query({ id: storyboardId });
  const sbStore = getCanvasStoryboardStore().getState();
  const serverBoard = responseToBoard(res);
  sbStore.loadBoard(storyboardId, serverBoard);
  sbStore.setServerRevision(storyboardId, res.updatedAt, {
    ...serverBoard,
    id: storyboardId,
    updatedAt: 0
  });
  const loaded = getCanvasStoryboardStore().getState().getBoard(storyboardId);
  if (!loaded) {
    throw new Error("Could not load storyboard.");
  }
  return { board: loaded, revision: res.updatedAt };
};

const capturePlacementSnapshot = (
  board: StoryboardBoard,
  shotId: string,
  keyframeRef: ImageRef
): PlacementSnapshot => {
  const shot = board.shots.find((candidate) => candidate.id === shotId);
  if (!shot) {
    throw new Error("Target shot was not found in the storyboard.");
  }
  const versions =
    shot.keyframe_versions ?? (shot.keyframe ? [shot.keyframe] : []);
  return {
    hadVersion: versions.some((version) => sameMediaRef(version, keyframeRef)),
    previousKeyframe: shot.keyframe,
    previousHadVersionsArray: Array.isArray(shot.keyframe_versions),
    previousStatus: shot.status,
    appliedStatus: shot.status
  };
};

const rollbackShotPlacementFields = (
  shot: Shot,
  keyframeRef: ImageRef,
  snapshot: PlacementSnapshot
): Shot => {
  const next: Shot = { ...shot };
  if (!snapshot.hadVersion && Array.isArray(shot.keyframe_versions)) {
    const filtered = shot.keyframe_versions.filter(
      (version) => !sameMediaRef(version, keyframeRef)
    );
    if (filtered.length === 0 && !snapshot.previousHadVersionsArray) {
      delete next.keyframe_versions;
    } else {
      next.keyframe_versions = filtered;
    }
  }
  const stillSelected = Boolean(
    shot.keyframe && sameMediaRef(shot.keyframe, keyframeRef)
  );
  if (stillSelected) {
    if (snapshot.previousKeyframe === undefined) {
      delete next.keyframe;
    } else {
      next.keyframe = snapshot.previousKeyframe;
    }
    if (shot.status === snapshot.appliedStatus && !shot.clip) {
      next.status = snapshot.previousStatus;
    }
  }
  return next;
};

const rollbackBoardPlacement = (
  board: StoryboardBoard,
  shotId: string,
  keyframeRef: ImageRef,
  snapshot: PlacementSnapshot
): StoryboardBoard => {
  let changed = false;
  const shots = board.shots.map((shot) => {
    if (shot.id !== shotId) {
      return shot;
    }
    const rolled = rollbackShotPlacementFields(shot, keyframeRef, snapshot);
    if (!isEqual(rolled, shot)) {
      changed = true;
    }
    return rolled;
  });
  return changed ? { ...board, shots } : board;
};

const rollbackShotPlacementInStore = (
  storyboardId: string,
  shotId: string,
  keyframeRef: ImageRef,
  snapshot: PlacementSnapshot
): void => {
  const sbStore = getCanvasStoryboardStore().getState();
  const current = sbStore.getBoard(storyboardId);
  if (!current) {
    return;
  }
  const rolled = rollbackBoardPlacement(current, shotId, keyframeRef, snapshot);
  if (rolled !== current) {
    sbStore.applyMerged(storyboardId, rolled);
  }
};

const withoutShotIndex = (shot: Shot): Omit<Shot, "index"> => {
  const { index: _ignored, ...rest } = shot;
  return rest;
};

const shotContentEqual = (a: Shot, b: Shot): boolean =>
  isEqual(withoutShotIndex(a), withoutShotIndex(b));

const reconcileMediaVersions = <T extends ImageRef | ClipVersion>(
  baseVersions: readonly T[] | undefined,
  localVersions: readonly T[] | undefined,
  serverVersions: readonly T[] | undefined,
  shotId: string,
  field: "clip_versions" | "keyframe_versions",
  conflicts: StoryboardMergeConflict[]
): T[] | undefined => {
  if (isEqual(localVersions, serverVersions)) {
    return localVersions ? [...localVersions] : undefined;
  }
  if (isEqual(localVersions, baseVersions)) {
    return serverVersions ? [...serverVersions] : undefined;
  }
  if (isEqual(serverVersions, baseVersions)) {
    return localVersions ? [...localVersions] : undefined;
  }

  const baseList = baseVersions ?? [];
  const localList = localVersions ?? [];
  const serverList = serverVersions ?? [];
  const findSame = (list: readonly T[], ref: T): T | undefined =>
    list.find((candidate) => sameMediaRef(candidate, ref));

  const merged: T[] = [];
  for (const serverItem of serverList) {
    const baseItem = findSame(baseList, serverItem);
    const localItem = findSame(localList, serverItem);
    if (localItem) {
      if (isEqual(localItem, serverItem)) {
        merged.push(localItem);
      } else if (baseItem && isEqual(localItem, baseItem)) {
        merged.push(serverItem);
      } else if (baseItem && isEqual(serverItem, baseItem)) {
        merged.push(localItem);
      } else {
        conflicts.push({
          kind: "shot",
          id: shotId,
          field,
          message: `Conflicting edits to ${field} on shot "${shotId}"`
        });
        merged.push(localItem);
      }
    } else if (!baseItem) {
      merged.push(serverItem);
    } else if (!isEqual(serverItem, baseItem)) {
      conflicts.push({
        kind: "shot",
        id: shotId,
        field,
        message: `Local deletion of ${field} entry on shot "${shotId}" conflicts with server edit`
      });
    }
  }
  for (const localItem of localList) {
    if (merged.some((existing) => sameMediaRef(existing, localItem))) {
      continue;
    }
    const baseItem = findSame(baseList, localItem);
    if (!baseItem) {
      merged.push(localItem);
    } else if (!isEqual(localItem, baseItem)) {
      conflicts.push({
        kind: "shot",
        id: shotId,
        field,
        message: `Server deletion of ${field} entry on shot "${shotId}" conflicts with local edit`
      });
      merged.push(localItem);
    }
  }
  return merged;
};

const reconcileById = <T extends { id: string }>(
  baseItems: readonly T[] | undefined,
  localItems: readonly T[] | undefined,
  serverItems: readonly T[] | undefined,
  kind: "take_note" | "clip_edit",
  shotId: string,
  conflicts: StoryboardMergeConflict[]
): T[] | undefined => {
  if (isEqual(localItems, serverItems)) {
    return localItems ? [...localItems] : undefined;
  }
  if (isEqual(localItems, baseItems)) {
    return serverItems ? [...serverItems] : undefined;
  }
  if (isEqual(serverItems, baseItems)) {
    return localItems ? [...localItems] : undefined;
  }

  const baseList = baseItems ?? [];
  const localList = localItems ?? [];
  const serverList = serverItems ?? [];
  const baseById = new Map(baseList.map((entry) => [entry.id, entry]));
  const localById = new Map(localList.map((entry) => [entry.id, entry]));
  const serverById = new Map(serverList.map((entry) => [entry.id, entry]));

  const resolvedById = new Map<string, T>();
  const serverAddedIds = new Set<string>();

  for (const serverEntry of serverList) {
    const id = serverEntry.id;
    const baseEntry = baseById.get(id);
    const localEntry = localById.get(id);
    if (localEntry) {
      if (isEqual(localEntry, serverEntry)) {
        resolvedById.set(id, localEntry);
      } else if (baseEntry && isEqual(localEntry, baseEntry)) {
        resolvedById.set(id, serverEntry);
      } else if (baseEntry && isEqual(serverEntry, baseEntry)) {
        resolvedById.set(id, localEntry);
      } else {
        conflicts.push({
          kind,
          id,
          message: `Conflicting edits to ${kind} "${id}" on shot "${shotId}"`
        });
        resolvedById.set(id, localEntry);
      }
    } else if (!baseEntry) {
      resolvedById.set(id, serverEntry);
      serverAddedIds.add(id);
    } else if (!isEqual(serverEntry, baseEntry)) {
      conflicts.push({
        kind,
        id,
        message: `Local deletion of ${kind} "${id}" on shot "${shotId}" conflicts with server edit`
      });
    }
  }

  for (const localEntry of localList) {
    const id = localEntry.id;
    if (serverById.has(id)) {
      continue;
    }
    const baseEntry = baseById.get(id);
    if (!baseEntry) {
      resolvedById.set(id, localEntry);
    } else if (!isEqual(localEntry, baseEntry)) {
      conflicts.push({
        kind,
        id,
        message: `Server deletion of ${kind} "${id}" on shot "${shotId}" conflicts with local edit`
      });
      resolvedById.set(id, localEntry);
    }
  }

  const ordered: T[] = [];
  for (const localEntry of localList) {
    const resolved = resolvedById.get(localEntry.id);
    if (resolved) {
      ordered.push(resolved);
    }
  }
  for (const serverEntry of serverList) {
    if (serverAddedIds.has(serverEntry.id)) {
      const resolved = resolvedById.get(serverEntry.id);
      if (resolved) {
        ordered.push(resolved);
      }
    }
  }
  return ordered;
};

const reconcileShot = (
  baseShot: Shot | undefined,
  localShot: Shot,
  serverShot: Shot,
  conflicts: StoryboardMergeConflict[]
): Shot => {
  if (shotContentEqual(localShot, serverShot)) {
    return localShot;
  }
  if (baseShot && shotContentEqual(localShot, baseShot)) {
    return serverShot;
  }
  if (baseShot && shotContentEqual(serverShot, baseShot)) {
    return localShot;
  }

  const baseRecord: Record<string, unknown> = baseShot ? { ...baseShot } : {};
  const localRecord: Record<string, unknown> = { ...localShot };
  const serverRecord: Record<string, unknown> = { ...serverShot };
  const merged: Record<string, unknown> = { ...serverShot };

  const keys = new Set([
    ...Object.keys(baseRecord),
    ...Object.keys(localRecord),
    ...Object.keys(serverRecord)
  ]);

  for (const key of keys) {
    if (key === "index") {
      continue;
    }
    if (key === "take_notes") {
      const next = reconcileById<TakeNote>(
        baseShot?.take_notes,
        localShot.take_notes,
        serverShot.take_notes,
        "take_note",
        serverShot.id,
        conflicts
      );
      if (next === undefined) {
        delete merged[key];
      } else {
        merged[key] = next;
      }
      continue;
    }
    if (key === "clip_edits") {
      const next = reconcileById<ClipEdit>(
        baseShot?.clip_edits,
        localShot.clip_edits,
        serverShot.clip_edits,
        "clip_edit",
        serverShot.id,
        conflicts
      );
      if (next === undefined) {
        delete merged[key];
      } else {
        merged[key] = next;
      }
      continue;
    }
    if (key === "clip_versions") {
      const next = reconcileMediaVersions(
        baseShot?.clip_versions,
        localShot.clip_versions,
        serverShot.clip_versions,
        serverShot.id,
        "clip_versions",
        conflicts
      );
      if (next === undefined) {
        delete merged[key];
      } else {
        merged[key] = next;
      }
      continue;
    }
    if (key === "keyframe_versions") {
      const next = reconcileMediaVersions(
        baseShot?.keyframe_versions,
        localShot.keyframe_versions,
        serverShot.keyframe_versions,
        serverShot.id,
        "keyframe_versions",
        conflicts
      );
      if (next === undefined) {
        delete merged[key];
      } else {
        merged[key] = next;
      }
      continue;
    }

    const baseVal = baseRecord[key];
    const localVal = localRecord[key];
    const serverVal = serverRecord[key];
    if (isEqual(localVal, serverVal)) {
      continue;
    }
    if (baseShot !== undefined && isEqual(localVal, baseVal)) {
      continue;
    }
    if (baseShot !== undefined && isEqual(serverVal, baseVal)) {
      if (localVal === undefined) {
        delete merged[key];
      } else {
        merged[key] = localVal;
      }
      continue;
    }
    conflicts.push({
      kind: "shot",
      id: serverShot.id,
      field: key,
      message: `Conflicting edits to shot "${serverShot.id}" field "${key}"`
    });
  }

  return merged as unknown as Shot;
};

const orderShotsWithAdditions = (
  spineIds: readonly string[],
  otherShots: readonly Shot[],
  otherAddedIds: ReadonlySet<string>
): string[] => {
  const spineSet = new Set(spineIds);
  const nextAnchor: Array<string | null> = Array(otherShots.length).fill(null);
  let anchor: string | null = null;
  for (let i = otherShots.length - 1; i >= 0; i -= 1) {
    const id = otherShots[i].id;
    if (spineSet.has(id)) {
      anchor = id;
    }
    nextAnchor[i] = anchor;
  }

  const beforeAnchor = new Map<string, string[]>();
  const atEnd: string[] = [];
  for (let i = 0; i < otherShots.length; i += 1) {
    const id = otherShots[i].id;
    if (!otherAddedIds.has(id)) {
      continue;
    }
    const target = nextAnchor[i];
    if (target) {
      const list = beforeAnchor.get(target) ?? [];
      list.push(id);
      beforeAnchor.set(target, list);
    } else {
      atEnd.push(id);
    }
  }

  const result: string[] = [];
  for (const id of spineIds) {
    const pending = beforeAnchor.get(id);
    if (pending) {
      result.push(...pending);
    }
    result.push(id);
  }
  result.push(...atEnd);
  return result;
};

const reconcileBoardScalar = <K extends (typeof BOARD_SCALAR_KEYS)[number]>(
  key: K,
  baseBoard: StoryboardBoard,
  localBoard: StoryboardBoard,
  target: StoryboardBoard,
  conflicts: StoryboardMergeConflict[]
): void => {
  const baseVal = baseBoard[key];
  const localVal = localBoard[key];
  const serverVal = target[key];
  if (isEqual(localVal, serverVal) || isEqual(localVal, baseVal)) {
    return;
  }
  if (isEqual(serverVal, baseVal)) {
    target[key] = localVal;
    return;
  }
  conflicts.push({
    kind: "board_field",
    id: key,
    field: key,
    message: `Conflicting edits to storyboard field "${key}"`
  });
};

export interface BoardReconcileResult {
  board: StoryboardBoard;
  conflicts: StoryboardMergeConflict[];
}

/**
 * Three-way reconciliation of `(baseBoard, localBoard, serverBoard)`:
 * preserves local additions, deletions, reorders, and edits to existing
 * `take_notes`/`clip_edits` when server didn't incompatibly modify them, and
 * reports explicit conflicts instead of silently overwriting local edits.
 */
export const reconcileStoryboardBoards = (
  storyboardId: string,
  baseBoard: StoryboardBoard,
  localBoard: StoryboardBoard,
  serverBoard: Omit<StoryboardBoard, "id" | "updatedAt">
): BoardReconcileResult => {
  const conflicts: StoryboardMergeConflict[] = [];
  const baseShotsById = new Map(baseBoard.shots.map((shot) => [shot.id, shot]));
  const localShotsById = new Map(localBoard.shots.map((shot) => [shot.id, shot]));
  const serverShotsById = new Map(serverBoard.shots.map((shot) => [shot.id, shot]));

  const mergedById = new Map<string, Shot>();
  const serverAddedIds = new Set<string>();
  const localAddedIds = new Set<string>();

  for (const serverShot of serverBoard.shots) {
    const id = serverShot.id;
    const baseShot = baseShotsById.get(id);
    const localShot = localShotsById.get(id);
    if (localShot) {
      mergedById.set(id, reconcileShot(baseShot, localShot, serverShot, conflicts));
    } else if (!baseShot) {
      mergedById.set(id, serverShot);
      serverAddedIds.add(id);
    } else if (!shotContentEqual(serverShot, baseShot)) {
      conflicts.push({
        kind: "shot",
        id,
        message: `Local deletion of shot "${id}" conflicts with server edits`
      });
    }
  }

  for (const localShot of localBoard.shots) {
    const id = localShot.id;
    if (serverShotsById.has(id)) {
      continue;
    }
    const baseShot = baseShotsById.get(id);
    if (!baseShot) {
      mergedById.set(id, localShot);
      localAddedIds.add(id);
    } else if (!shotContentEqual(localShot, baseShot)) {
      conflicts.push({
        kind: "shot",
        id,
        message: `Server deletion of shot "${id}" conflicts with local edits`
      });
      mergedById.set(id, localShot);
    }
  }

  const commonBaseIds = new Set<string>();
  for (const baseShot of baseBoard.shots) {
    if (localShotsById.has(baseShot.id) && serverShotsById.has(baseShot.id)) {
      commonBaseIds.add(baseShot.id);
    }
  }

  const baseCommonOrder = baseBoard.shots
    .map((shot) => shot.id)
    .filter((id) => commonBaseIds.has(id));
  const localCommonOrder = localBoard.shots
    .map((shot) => shot.id)
    .filter((id) => commonBaseIds.has(id));
  const serverCommonOrder = serverBoard.shots
    .map((shot) => shot.id)
    .filter((id) => commonBaseIds.has(id));

  const localReordered = !isEqual(localCommonOrder, baseCommonOrder);
  const serverReordered = !isEqual(serverCommonOrder, baseCommonOrder);
  if (
    localReordered &&
    serverReordered &&
    !isEqual(localCommonOrder, serverCommonOrder)
  ) {
    conflicts.push({
      kind: "shot_order",
      id: "shots",
      message: "Both local and server reordered shots differently"
    });
  }

  const orderedIds =
    serverReordered && !localReordered
      ? orderShotsWithAdditions(
          serverBoard.shots
            .map((shot) => shot.id)
            .filter((id) => mergedById.has(id)),
          localBoard.shots,
          localAddedIds
        )
      : orderShotsWithAdditions(
          localBoard.shots
            .map((shot) => shot.id)
            .filter((id) => mergedById.has(id)),
          serverBoard.shots,
          serverAddedIds
        );

  const mergedShots: Shot[] = [];
  for (const id of orderedIds) {
    const shot = mergedById.get(id);
    if (!shot) {
      continue;
    }
    const nextIndex = mergedShots.length;
    mergedShots.push(shot.index === nextIndex ? shot : { ...shot, index: nextIndex });
  }

  const reconciled: StoryboardBoard = {
    ...serverBoard,
    id: storyboardId,
    activeShotId: localBoard.activeShotId,
    shots: mergedShots,
    updatedAt: Date.now()
  };

  for (const key of BOARD_SCALAR_KEYS) {
    reconcileBoardScalar(
      key,
      baseBoard,
      localBoard,
      reconciled,
      conflicts
    );
  }

  return { board: reconciled, conflicts };
};

/**
 * Reconcile a fresh server board with concurrent local edits that landed while
 * `placeInShot` was waiting on the network, after rolling back only this
 * placement's failed fields on `shotId`.
 */
const reconcileServerBoardOnConflict = (
  storyboardId: string,
  baseBoard: StoryboardBoard,
  liveBoard: StoryboardBoard,
  serverBoard: Omit<StoryboardBoard, "id" | "updatedAt">,
  shotId: string,
  keyframeRef: ImageRef,
  snapshot: PlacementSnapshot
): BoardReconcileResult => {
  const liveClean = rollbackBoardPlacement(liveBoard, shotId, keyframeRef, snapshot);
  return reconcileStoryboardBoards(storyboardId, baseBoard, liveClean, serverBoard);
};

const applyKeyframeToShot = (
  storyboardId: string,
  shotId: string,
  keyframeRef: ImageRef
): void => {
  const sbStore = getCanvasStoryboardStore().getState();
  if (!sbStore.getBoard(storyboardId)?.shots.some((shot) => shot.id === shotId)) {
    throw new Error("Target shot was not found in the storyboard.");
  }

  sbStore.appendShotKeyframeVersion(storyboardId, shotId, keyframeRef);

  const shotAfterAppend = getCanvasStoryboardStore()
    .getState()
    .getBoard(storyboardId)
    ?.shots.find((shot) => shot.id === shotId);
  const versions =
    shotAfterAppend?.keyframe_versions ??
    (shotAfterAppend?.keyframe ? [shotAfterAppend.keyframe] : []);
  const versionIndex = versions.findIndex((version) =>
    sameMediaRef(version, keyframeRef)
  );
  if (versionIndex >= 0) {
    getCanvasStoryboardStore()
      .getState()
      .acceptKeyframeVersion(storyboardId, shotId, versionIndex);
  }
};

const shotHasActiveKeyframe = (
  storyboardId: string,
  shotId: string,
  keyframeRef: ImageRef
): boolean => {
  const shot = getCanvasStoryboardStore()
    .getState()
    .getBoard(storyboardId)
    ?.shots.find((candidate) => candidate.id === shotId);
  return Boolean(shot?.keyframe && sameMediaRef(shot.keyframe, keyframeRef));
};

const updateCanvasProvenance = (
  canvasStore: StoreApi<CreativeCanvasState>,
  source: ShotStillSource,
  resolvedAssetId: string,
  storyboardId: string,
  shot: Shot,
  explicitShotNodeId?: string
): void => {
  const state = canvasStore.getState();
  const sourceItemId =
    source.kind === "image-item" ? source.item.id : source.linkedItemId;
  if (!sourceItemId) {
    return;
  }
  const targetShotNodeId =
    explicitShotNodeId ??
    state.items.find(
      (item) =>
        item.type === "storyboard-shot" &&
        item.storyboardId === storyboardId &&
        item.shotId === shot.id
    )?.id;

  state.checkpoint();
  canvasStore.setState((current) => {
    const items: CanvasItem[] = current.items.map((item) => {
      if (item.id !== sourceItemId) {
        return item;
      }
      if (item.type === "image") {
        const usedInShot: NonNullable<ImageItem["usedInShot"]> = {
          storyboardId,
          shotId: shot.id
        };
        if (shot.scene_id) {
          usedInShot.sceneId = shot.scene_id;
        }
        return {
          ...item,
          assetId: resolvedAssetId,
          uploadStatus: undefined,
          uploadError: undefined,
          status: "approved",
          usedInShot
        };
      }
      if (item.type === "linked") {
        return {
          ...item,
          status: "approved"
        };
      }
      return item;
    });

    let relationships: CanvasRelationship[] = current.relationships;
    if (targetShotNodeId) {
      const existing = current.relationships.find(
        (rel) =>
          rel.type === "derived_from" &&
          rel.source === sourceItemId &&
          rel.target === targetShotNodeId &&
          rel.label === "still"
      );
      const filtered = current.relationships.filter(
        (rel) =>
          !(
            rel.type === "derived_from" &&
            rel.target === targetShotNodeId &&
            rel.label === "still" &&
            rel.source !== sourceItemId
          )
      );
      relationships = existing
        ? filtered
        : [
            ...filtered,
            {
              id: newId(),
              source: sourceItemId,
              target: targetShotNodeId,
              type: "derived_from",
              label: "still"
            }
          ];
    }

    return {
      items,
      relationships,
      revision: current.revision + 1
    };
  });
};

/**
 * Place a picture into a storyboard shot: upload if needed, append as a new
 * keyframe version, accept it, save the storyboard, and record provenance on
 * the canvas when applicable.
 */
export const placeInShot = async (
  options: PlaceInShotOptions
): Promise<PlaceInShotResult> => {
  const {
    storyboardId,
    shotId,
    source,
    projectId,
    canvasStore,
    shotNodeId,
    notify = true
  } = options;

  const resolvedAssetId =
    source.kind === "image-item"
      ? await ensureImageAssetId(source.item, projectId)
      : source.assetId;

  const keyframeRef: ImageRef = {
    type: "image",
    uri: assetLocator(resolvedAssetId),
    asset_id: resolvedAssetId
  };

  const finalShot = await serializeForBoard(storyboardId, async () => {
    const storyboardStore = getCanvasStoryboardStore();
    const sbStore = storyboardStore.getState();
    if (!sbStore.getBoard(storyboardId)) {
      await hydrateBoardFromServer(storyboardId);
    }

    if (hasStoryboardSaver(storyboardId)) {
      applyKeyframeToShot(storyboardId, shotId, keyframeRef);
      let saveResult = await flushStoryboardSave(storyboardId);
      if (!saveResult.ok) {
        throw new Error(saveResult.error);
      }
      // If a newly mounted sync hook was finishing its initial load when we
      // wrote, re-apply onto the freshly loaded board and flush once more.
      if (!shotHasActiveKeyframe(storyboardId, shotId, keyframeRef)) {
        applyKeyframeToShot(storyboardId, shotId, keyframeRef);
        saveResult = await flushStoryboardSave(storyboardId);
        if (!saveResult.ok) {
          throw new Error(saveResult.error);
        }
      }
    } else {
      const initialStoreState = storyboardStore.getState();
      if (!initialStoreState.getBoard(storyboardId)) {
        throw new Error("Storyboard is unavailable.");
      }
      const initialRevision = initialStoreState.serverRevisions[storyboardId];
      let serverBaseline: StoryboardBoard | null =
        getAcknowledgedStoryboardSnapshot(storyboardId, initialRevision);

      for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
        const currentBoard = storyboardStore.getState().getBoard(storyboardId);
        if (!currentBoard) {
          throw new Error("Storyboard is unavailable.");
        }
        const snapshot = capturePlacementSnapshot(currentBoard, shotId, keyframeRef);
        applyKeyframeToShot(storyboardId, shotId, keyframeRef);

        const updatedBoard = storyboardStore.getState().getBoard(storyboardId);
        if (!updatedBoard) {
          throw new Error("Storyboard is unavailable.");
        }
        const appliedShot = updatedBoard.shots.find((candidate) => candidate.id === shotId);
        if (appliedShot) {
          snapshot.appliedStatus = appliedShot.status;
        }
        const baseUpdatedAt =
          storyboardStore.getState().serverRevisions[storyboardId];
        const updatePayload: Parameters<
          typeof trpcClient.storyboards.update.mutate
        >[0] = {
          id: storyboardId,
          name: updatedBoard.title || "Untitled storyboard",
          document: boardToDocument(updatedBoard),
          timelineId: updatedBoard.timelineId
        };
        if (baseUpdatedAt) {
          updatePayload.baseUpdatedAt = baseUpdatedAt;
        }

        try {
          const saved = await trpcClient.storyboards.update.mutate(updatePayload);
          storyboardStore
            .getState()
            .setServerRevision(storyboardId, saved.updatedAt, updatedBoard);
          break;
        } catch (err: unknown) {
          if (isCasConflictError(err)) {
            const res = await trpcClient.storyboards.get.query({ id: storyboardId });
            const serverBoard = responseToBoard(res);
            const sb = storyboardStore.getState();
            const liveBoard = sb.getBoard(storyboardId);
            if (liveBoard) {
              if (!serverBaseline) {
                rollbackShotPlacementInStore(
                  storyboardId,
                  shotId,
                  keyframeRef,
                  snapshot
                );
                throw new StoryboardReconcileConflictError([
                  {
                    kind: "board_field",
                    id: storyboardId,
                    field: "baseline",
                    message:
                      "Cannot reconcile storyboard conflict without an acknowledged server baseline"
                  }
                ]);
              }
              const reconciled = reconcileServerBoardOnConflict(
                storyboardId,
                serverBaseline,
                liveBoard,
                serverBoard,
                shotId,
                keyframeRef,
                snapshot
              );
              if (reconciled.conflicts.length > 0) {
                rollbackShotPlacementInStore(storyboardId, shotId, keyframeRef, snapshot);
                throw new StoryboardReconcileConflictError(reconciled.conflicts);
              }
              sb.applyMerged(storyboardId, reconciled.board);
            } else {
              sb.loadBoard(storyboardId, serverBoard);
            }
            serverBaseline = {
              ...serverBoard,
              id: storyboardId,
              updatedAt: 0
            };
            sb.setServerRevision(storyboardId, res.updatedAt, serverBaseline);
            if (attempt + 1 < MAX_CAS_ATTEMPTS) {
              continue;
            }
            throw err;
          }
          rollbackShotPlacementInStore(storyboardId, shotId, keyframeRef, snapshot);
          throw err;
        }
      }
    }

    invalidateStoryboardQueries(storyboardId);

    const shot = storyboardStore
      .getState()
      .getBoard(storyboardId)
      ?.shots.find((candidate) => candidate.id === shotId);
    if (!shot) {
      throw new Error("Target shot was not found in the storyboard.");
    }
    return shot;
  });

  if (canvasStore) {
    updateCanvasProvenance(
      canvasStore,
      source,
      resolvedAssetId,
      storyboardId,
      finalShot,
      shotNodeId
    );
  }

  if (notify) {
    useNotificationStore.getState().addNotification({
      type: "success",
      alert: true,
      dismissable: true,
      content: `Updated ${formatShotLabel(finalShot)} with still.`
    });
  }

  return { assetId: resolvedAssetId, shot: finalShot };
};
