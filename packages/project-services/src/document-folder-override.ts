/**
 * Scoped folder override for document-file sync, kept in a leaf module with no
 * runtime side effects so callers like `project-delete` do not pull in
 * asset-file-mover registration at import time.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { Workspace } from "@nodetool-ai/runtime/workspace";

export interface DocumentFolderOverride {
  projectId: string;
  workspace: Workspace;
}

const folderOverride = new AsyncLocalStorage<DocumentFolderOverride>();

/**
 * Runs `task` using `workspace` as the document folder of `projectId`. For a
 * caller that already resolved the folder of a tombstoned project, where
 * `Project.findOwned` no longer finds the project row.
 */
export function withDocumentFolder<T>(
  projectId: string,
  workspace: Workspace,
  task: () => Promise<T>
): Promise<T> {
  return folderOverride.run({ projectId, workspace }, task);
}

/** Returns the active folder override for the current async context, if any. */
export function getDocumentFolderOverride(): DocumentFolderOverride | undefined {
  return folderOverride.getStore();
}
