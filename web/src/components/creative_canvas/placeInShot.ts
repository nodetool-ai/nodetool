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
import { newId } from "./layout";
import { getMedia } from "./mediaStore";
import type { CanvasItem, CanvasRelationship, ImageItem } from "./types";
import { trpcClient } from "../../trpc/client";
import { queryClient } from "../../queryClient";
import {
  sameMediaRef,
  useStoryboardStore,
  type StoryboardBoard
} from "../../stores/storyboard/StoryboardStore";
import {
  boardToDocument,
  responseToBoard
} from "../../hooks/storyboard/useStoryboardServerSync";
import {
  flushStoryboardSave,
  hasStoryboardSaver
} from "../../hooks/storyboard/storyboardSaveRegistry";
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

/**
 * Ensure a canvas `ImageItem` is backed by a library asset, uploading its
 * IndexedDB blob once if needed.
 */
export const ensureImageAssetId = async (
  image: ImageItem,
  projectId?: string
): Promise<string> => {
  if (image.assetId) {
    return image.assetId;
  }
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
  return asset.id;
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
  const sbStore = useStoryboardStore.getState();
  sbStore.loadBoard(storyboardId, responseToBoard(res));
  sbStore.setServerRevision(storyboardId, res.updatedAt);
  const loaded = useStoryboardStore.getState().getBoard(storyboardId);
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
  const sbStore = useStoryboardStore.getState();
  const current = sbStore.getBoard(storyboardId);
  if (!current) {
    return;
  }
  const rolled = rollbackBoardPlacement(current, shotId, keyframeRef, snapshot);
  if (rolled !== current) {
    sbStore.applyMerged(storyboardId, rolled);
  }
};

const mergeMediaVersions = <T extends ImageRef | ClipVersion>(
  serverVersions: readonly T[] | undefined,
  localVersions: readonly T[] | undefined
): T[] | undefined => {
  if (!localVersions) {
    return serverVersions ? [...serverVersions] : undefined;
  }
  const merged: T[] = serverVersions ? [...serverVersions] : [];
  for (const version of localVersions) {
    if (!merged.some((existing) => sameMediaRef(existing, version))) {
      merged.push(version);
    }
  }
  return merged;
};

const mergeById = <T extends { id: string }>(
  serverItems: readonly T[] | undefined,
  localItems: readonly T[] | undefined
): T[] | undefined => {
  if (!localItems) {
    return serverItems ? [...serverItems] : undefined;
  }
  const merged: T[] = serverItems ? [...serverItems] : [];
  const seen = new Set(merged.map((entry) => entry.id));
  for (const entry of localItems) {
    if (!seen.has(entry.id)) {
      merged.push(entry);
      seen.add(entry.id);
    }
  }
  return merged;
};

const mergeShotWithConcurrentLocal = (
  serverShot: Shot,
  baseShot: Shot | undefined,
  liveShot: Shot | undefined
): Shot => {
  if (!liveShot || isEqual(baseShot, liveShot)) {
    return serverShot;
  }
  const merged = { ...serverShot } as Record<string, unknown>;
  const liveRecord = liveShot as unknown as Record<string, unknown>;
  const baseRecord = (baseShot ?? {}) as Record<string, unknown>;
  const keys = new Set([...Object.keys(liveRecord), ...Object.keys(baseRecord)]);
  for (const key of keys) {
    if (key === "index") {
      continue;
    }
    if (isEqual(liveRecord[key], baseRecord[key])) {
      continue;
    }
    if (key === "clip_versions") {
      merged[key] = mergeMediaVersions(
        serverShot.clip_versions,
        liveShot.clip_versions
      );
    } else if (key === "keyframe_versions") {
      merged[key] = mergeMediaVersions(
        serverShot.keyframe_versions,
        liveShot.keyframe_versions
      );
    } else if (key === "take_notes") {
      merged[key] = mergeById<TakeNote>(serverShot.take_notes, liveShot.take_notes);
    } else if (key === "clip_edits") {
      merged[key] = mergeById<ClipEdit>(serverShot.clip_edits, liveShot.clip_edits);
    } else if (liveRecord[key] === undefined) {
      delete merged[key];
    } else {
      merged[key] = liveRecord[key];
    }
  }
  return merged as unknown as Shot;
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
): StoryboardBoard => {
  const liveClean = rollbackBoardPlacement(liveBoard, shotId, keyframeRef, snapshot);
  const baseShotsById = new Map(baseBoard.shots.map((shot) => [shot.id, shot]));
  const liveShotsById = new Map(liveClean.shots.map((shot) => [shot.id, shot]));
  const serverShotIds = new Set(serverBoard.shots.map((shot) => shot.id));

  const mergedShots: Shot[] = serverBoard.shots.map((serverShot) =>
    mergeShotWithConcurrentLocal(
      serverShot,
      baseShotsById.get(serverShot.id),
      liveShotsById.get(serverShot.id)
    )
  );
  for (const liveShot of liveClean.shots) {
    if (!serverShotIds.has(liveShot.id) && !baseShotsById.has(liveShot.id)) {
      mergedShots.push(liveShot);
    }
  }

  const reconciled: StoryboardBoard = {
    ...serverBoard,
    id: storyboardId,
    activeShotId: liveBoard.activeShotId,
    shots: mergedShots,
    updatedAt: Date.now()
  };

  const reconciledRecord = reconciled as unknown as Record<string, unknown>;
  const liveRecord = liveClean as unknown as Record<string, unknown>;
  const baseRecord = baseBoard as unknown as Record<string, unknown>;
  for (const key of BOARD_SCALAR_KEYS) {
    if (!isEqual(liveRecord[key], baseRecord[key])) {
      reconciledRecord[key] = liveRecord[key];
    }
  }

  return reconciled;
};

const applyKeyframeToShot = (
  storyboardId: string,
  shotId: string,
  keyframeRef: ImageRef
): void => {
  const sbStore = useStoryboardStore.getState();
  if (!sbStore.getBoard(storyboardId)?.shots.some((shot) => shot.id === shotId)) {
    throw new Error("Target shot was not found in the storyboard.");
  }

  sbStore.appendShotKeyframeVersion(storyboardId, shotId, keyframeRef);

  const shotAfterAppend = useStoryboardStore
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
    useStoryboardStore
      .getState()
      .acceptKeyframeVersion(storyboardId, shotId, versionIndex);
  }
};

const shotHasActiveKeyframe = (
  storyboardId: string,
  shotId: string,
  keyframeRef: ImageRef
): boolean => {
  const shot = useStoryboardStore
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
    const sbStore = useStoryboardStore.getState();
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
      let serverBaseline = useStoryboardStore.getState().getBoard(storyboardId);
      if (!serverBaseline) {
        throw new Error("Storyboard is unavailable.");
      }

      for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
        const currentBoard = useStoryboardStore.getState().getBoard(storyboardId);
        if (!currentBoard) {
          throw new Error("Storyboard is unavailable.");
        }
        const snapshot = capturePlacementSnapshot(currentBoard, shotId, keyframeRef);
        applyKeyframeToShot(storyboardId, shotId, keyframeRef);

        const updatedBoard = useStoryboardStore.getState().getBoard(storyboardId);
        if (!updatedBoard) {
          throw new Error("Storyboard is unavailable.");
        }
        const appliedShot = updatedBoard.shots.find((candidate) => candidate.id === shotId);
        if (appliedShot) {
          snapshot.appliedStatus = appliedShot.status;
        }
        const baseUpdatedAt =
          useStoryboardStore.getState().serverRevisions[storyboardId];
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
          useStoryboardStore
            .getState()
            .setServerRevision(storyboardId, saved.updatedAt);
          break;
        } catch (err: unknown) {
          if (isCasConflictError(err)) {
            const res = await trpcClient.storyboards.get.query({ id: storyboardId });
            const serverBoard = responseToBoard(res);
            const sb = useStoryboardStore.getState();
            const liveBoard = sb.getBoard(storyboardId);
            if (liveBoard) {
              const reconciled = reconcileServerBoardOnConflict(
                storyboardId,
                serverBaseline,
                liveBoard,
                serverBoard,
                shotId,
                keyframeRef,
                snapshot
              );
              sb.applyMerged(storyboardId, reconciled);
            } else {
              sb.loadBoard(storyboardId, serverBoard);
            }
            serverBaseline = {
              ...serverBoard,
              id: storyboardId,
              updatedAt: 0
            };
            sb.setServerRevision(storyboardId, res.updatedAt);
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

    const shot = useStoryboardStore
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
