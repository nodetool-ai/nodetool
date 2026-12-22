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
import type { ImageRef, Shot } from "@nodetool-ai/protocol";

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
      let lastCleanBoard = useStoryboardStore.getState().getBoard(storyboardId);
      let lastCleanRevision =
        useStoryboardStore.getState().serverRevisions[storyboardId];

      for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
        applyKeyframeToShot(storyboardId, shotId, keyframeRef);

        const updatedBoard = useStoryboardStore.getState().getBoard(storyboardId);
        if (!updatedBoard) {
          throw new Error("Storyboard is unavailable.");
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
            const fresh = await hydrateBoardFromServer(storyboardId);
            lastCleanBoard = fresh.board;
            lastCleanRevision = fresh.revision;
            if (attempt + 1 < MAX_CAS_ATTEMPTS) {
              continue;
            }
            throw err;
          }
          if (lastCleanBoard) {
            const sb = useStoryboardStore.getState();
            sb.loadBoard(storyboardId, lastCleanBoard);
            sb.setServerRevision(storyboardId, lastCleanRevision ?? null);
          }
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
