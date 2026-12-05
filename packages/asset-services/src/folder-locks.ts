/**
 * Guest-safe per-folder serialization and in-flux path tracking
 * (`@nodetool-ai/asset-services/folder-locks`).
 *
 * Extracted from `project-asset.ts` so callers that only synchronize project
 * folder writes (such as the `documents` service module) do not pull in media
 * duration probes, thumbnail generation, or storage adapters.
 */

import {
  acquireFolderLockFile,
  projectFolderLockDirectory,
  projectFolderLockPath
} from "./folder-lock-file.js";

// ── One writer per folder ───────────────────────────────────────────────────

const folderQueues = new Map<string, Promise<unknown>>();

/**
 * Proof that a task holds one folder's lock, handed to the task by
 * {@link withProjectFolderLock}. It is valid only while that task runs. A
 * call that passes it as `under` runs inside the lock at once. Work the task
 * leaves running, such as a timer it set, gets no pass unless the task gave
 * it the hold, and once the task ends the hold lets nothing in (review F35).
 */
export interface FolderLockHold {
  readonly key: string;
  readonly held: boolean;
}

/**
 * Run `task` after every earlier task for the same project folder.
 *
 * Within the process the tasks queue per folder. Between processes that
 * share one SQLite database, such as the desktop server and the CLI, the task
 * at the head of the queue also holds the folder's lock file
 * (`folder-lock-file.ts`). A wait for another process gives up with a
 * `FolderLockTimeoutError`.
 */
export function withProjectFolderLock<T>(
  userId: string,
  projectId: string,
  task: (hold: FolderLockHold) => Promise<T>,
  options: { under?: FolderLockHold } = {}
): Promise<T> {
  const key = `${userId}\u0000${projectId}`;
  if (options.under) {
    if (options.under.key !== key || !options.under.held) {
      return Promise.reject(
        new Error("The folder lock this call runs under is not held")
      );
    }
    return task(options.under);
  }
  const previous = folderQueues.get(key) ?? Promise.resolve();
  const locked = async () => {
    const hold = { key, held: true };
    try {
      return await withFolderLockFile(userId, projectId, () => task(hold));
    } finally {
      hold.held = false;
    }
  };
  const next = previous.then(locked, locked);
  const settled = next.catch(() => undefined);
  folderQueues.set(key, settled);
  void settled.then(() => {
    if (folderQueues.get(key) === settled) folderQueues.delete(key);
  });
  return next;
}

/** Run `task` while this process holds the folder's lock file, when there is one. */
async function withFolderLockFile<T>(
  userId: string,
  projectId: string,
  task: () => Promise<T>
): Promise<T> {
  const directory = await projectFolderLockDirectory();
  if (directory === null) return task();
  const held = await acquireFolderLockFile(
    projectFolderLockPath(directory, userId, projectId)
  );
  try {
    return await task();
  } finally {
    await held.release();
  }
}

// ── Paths in flux ───────────────────────────────────────────────────────────

const pathsInFlux = new Map<string, number>();

function fluxKey(userId: string, projectId: string, path: string): string {
  return `${userId}\u0000${projectId}\u0000${path}`;
}

/**
 * Mark `paths` as in flux until the returned function is called. A rename or
 * a change of file type writes the new file under the folder lock, but its
 * row is saved and the old file removed after the lock is released. Until
 * then the folder holds a file with no row. The reconciler leaves a path in
 * flux alone, so it never indexes that file as a second asset.
 */
export function holdPaths(
  userId: string,
  projectId: string,
  paths: readonly string[]
): () => void {
  const keys = paths.map((path) => fluxKey(userId, projectId, path));
  for (const key of keys) pathsInFlux.set(key, (pathsInFlux.get(key) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const key of keys) {
      const held = (pathsInFlux.get(key) ?? 1) - 1;
      if (held > 0) pathsInFlux.set(key, held);
      else pathsInFlux.delete(key);
    }
  };
}

/** Whether a NodeTool change to the file at `path` is waiting for its row. */
export function isProjectAssetPathInFlux(
  userId: string,
  projectId: string,
  path: string
): boolean {
  return pathsInFlux.has(fluxKey(userId, projectId, path));
}
