import { queryClient } from "../queryClient";
import type { StoryboardBoard } from "../editor_host/storyboard/StoryboardStore";

export interface AcknowledgedStoryboardSnapshot {
  revision: string;
  board: StoryboardBoard;
}

const SNAPSHOT_ROOT_KEY = "storyboardAcknowledgedSnapshot" as const;

const ensureSnapshotQueryDefaults = (): void => {
  queryClient.setQueryDefaults([SNAPSHOT_ROOT_KEY], { gcTime: Infinity });
};

ensureSnapshotQueryDefaults();

export const storyboardAcknowledgedSnapshotKey = (
  boardId: string
): readonly [typeof SNAPSHOT_ROOT_KEY, string] => [SNAPSHOT_ROOT_KEY, boardId];

/** Record the exact server-acknowledged storyboard document for `revision` in TanStack Query. */
export const setAcknowledgedStoryboardSnapshot = (
  boardId: string,
  revision: string,
  board: StoryboardBoard
): void => {
  ensureSnapshotQueryDefaults();
  queryClient.setQueryData<AcknowledgedStoryboardSnapshot>(
    storyboardAcknowledgedSnapshotKey(boardId),
    { revision, board }
  );
};

/**
 * Return the server-acknowledged storyboard snapshot only when it matches
 * `expectedRevision`. Returns `null` when missing or mismatched so callers
 * never reconcile against an unverified draft.
 */
export const getAcknowledgedStoryboardSnapshot = (
  boardId: string,
  expectedRevision: string | undefined
): StoryboardBoard | null => {
  if (!expectedRevision) {
    return null;
  }
  const entry = queryClient.getQueryData<AcknowledgedStoryboardSnapshot>(
    storyboardAcknowledgedSnapshotKey(boardId)
  );
  if (!entry || entry.revision !== expectedRevision) {
    return null;
  }
  return entry.board;
};

/** Invalidate the cached acknowledged storyboard snapshot for `boardId`. */
export const clearAcknowledgedStoryboardSnapshot = (boardId: string): void => {
  queryClient.removeQueries({
    queryKey: storyboardAcknowledgedSnapshotKey(boardId),
    exact: true
  });
};

/** Clear all cached acknowledged storyboard snapshots (primarily for tests). */
export const clearAllAcknowledgedStoryboardSnapshots = (): void => {
  queryClient.removeQueries({
    queryKey: [SNAPSHOT_ROOT_KEY]
  });
};
