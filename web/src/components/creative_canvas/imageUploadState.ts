/**
 * Session-scoped tracker for local canvas image uploads.
 *
 * Distinguishes genuinely in-flight uploads from orphaned `"pending"` states
 * left behind by page reloads or undo/redo snapshots, and remembers completed
 * or failed outcomes by `mediaKey` so history restoration reconciles cleanly.
 */

import type { CanvasItem, ImageItem } from "./types";
import { assetLocator } from "../../utils/mediaRef";

export interface CompletedImageUpload {
  assetId: string;
  src: string;
}

export const INTERRUPTED_UPLOAD_ERROR =
  "Upload was interrupted before finishing. Retry to sync this image.";

const MAX_REMEMBERED_UPLOADS = 500;

const activeUploadItemIds = new Set<string>();
const activeUploadMediaKeyCounts = new Map<string, number>();
const completedUploadsByMediaKey = new Map<string, CompletedImageUpload>();
const failedUploadsByMediaKey = new Map<string, string>();

const trimMap = <K, V>(map: Map<K, V>, maxSize: number): void => {
  while (map.size > maxSize) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    map.delete(oldest);
  }
};

/** Mark an image upload as actively running in this session. */
export const beginImageUpload = (itemId: string, mediaKey?: string): void => {
  activeUploadItemIds.add(itemId);
  if (mediaKey) {
    activeUploadMediaKeyCounts.set(
      mediaKey,
      (activeUploadMediaKeyCounts.get(mediaKey) ?? 0) + 1
    );
    failedUploadsByMediaKey.delete(mediaKey);
  }
};

/** Clear active tracking for an image upload once its promise settles. */
export const endImageUpload = (itemId: string, mediaKey?: string): void => {
  if (!activeUploadItemIds.delete(itemId)) {
    return;
  }
  if (mediaKey) {
    const remaining = (activeUploadMediaKeyCounts.get(mediaKey) ?? 0) - 1;
    if (remaining > 0) {
      activeUploadMediaKeyCounts.set(mediaKey, remaining);
    } else {
      activeUploadMediaKeyCounts.delete(mediaKey);
    }
  }
};

/** Record a finished upload so reloads and undo snapshots resolve to the server asset. */
export const completeImageUploadRecord = (
  itemId: string,
  mediaKey: string | undefined,
  assetId: string
): void => {
  endImageUpload(itemId, mediaKey);
  if (!mediaKey) {
    return;
  }
  failedUploadsByMediaKey.delete(mediaKey);
  completedUploadsByMediaKey.set(mediaKey, {
    assetId,
    src: assetLocator(assetId)
  });
  trimMap(completedUploadsByMediaKey, MAX_REMEMBERED_UPLOADS);
};

/** Record a failed upload so pending snapshots restore as retryable failures with the reason. */
export const failImageUploadRecord = (
  itemId: string,
  mediaKey: string | undefined,
  error: string
): void => {
  endImageUpload(itemId, mediaKey);
  if (!mediaKey) {
    return;
  }
  failedUploadsByMediaKey.set(mediaKey, error);
  trimMap(failedUploadsByMediaKey, MAX_REMEMBERED_UPLOADS);
};

/** Whether an upload promise is currently running for this item or media key. */
export const isImageUploadActive = (
  itemId: string,
  mediaKey?: string
): boolean =>
  activeUploadItemIds.has(itemId) ||
  Boolean(mediaKey && (activeUploadMediaKeyCounts.get(mediaKey) ?? 0) > 0);

/** Return the synced asset metadata if `mediaKey` already uploaded in this session. */
export const getCompletedImageUpload = (
  mediaKey: string
): CompletedImageUpload | undefined =>
  mediaKey ? completedUploadsByMediaKey.get(mediaKey) : undefined;

/** Return the most recent upload error recorded for `mediaKey`, if any. */
export const getFailedImageUploadError = (
  mediaKey: string
): string | undefined =>
  mediaKey ? failedUploadsByMediaKey.get(mediaKey) : undefined;

/**
 * Reconcile one image item against active and completed upload tracking:
 * - Already synced (`assetId` set): strip stale `uploadStatus`/`uploadError`.
 * - Completed in memory for `mediaKey`: attach `assetId` and mark synced.
 * - Marked `"pending"` with no active upload promise: transition to retryable `"failed"`.
 */
export const reconcileImageUploadItem = (item: CanvasItem): CanvasItem => {
  if (item.type !== "image") {
    return item;
  }
  if (item.assetId) {
    if (item.uploadStatus === undefined && item.uploadError === undefined) {
      return item;
    }
    const synced: ImageItem = { ...item };
    delete synced.uploadStatus;
    delete synced.uploadError;
    return synced;
  }
  if (item.mediaKey) {
    const completed = completedUploadsByMediaKey.get(item.mediaKey);
    if (completed) {
      const synced: ImageItem = {
        ...item,
        assetId: completed.assetId
      };
      delete synced.uploadStatus;
      delete synced.uploadError;
      return synced;
    }
  }
  if (
    item.uploadStatus === "pending" &&
    !isImageUploadActive(item.id, item.mediaKey)
  ) {
    const failedError =
      (item.mediaKey ? failedUploadsByMediaKey.get(item.mediaKey) : undefined) ??
      item.uploadError ??
      INTERRUPTED_UPLOAD_ERROR;
    return {
      ...item,
      uploadStatus: "failed",
      uploadError: failedError
    };
  }
  return item;
};

/** Reconcile every image item in a document or history snapshot. */
export const reconcileImageUploadItems = (items: CanvasItem[]): CanvasItem[] => {
  let changed = false;
  const next = items.map((item) => {
    const reconciled = reconcileImageUploadItem(item);
    if (reconciled !== item) {
      changed = true;
    }
    return reconciled;
  });
  return changed ? next : items;
};

/** Reset in-memory upload tracking (used in tests). */
export const resetImageUploadState = (): void => {
  activeUploadItemIds.clear();
  activeUploadMediaKeyCounts.clear();
  completedUploadsByMediaKey.clear();
  failedUploadsByMediaKey.clear();
};
