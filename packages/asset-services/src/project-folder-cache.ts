/**
 * A request scope in which each project folder resolves once.
 *
 * Node only: it uses `AsyncLocalStorage`, so it stays out of the guest-safe
 * `./project-asset-file` export and registers its lookup there instead.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import {
  setProjectFolderCacheSource,
  type ProjectFolderCache
} from "./project-asset-file.js";

const folderScope = new AsyncLocalStorage<ProjectFolderCache>();
setProjectFolderCacheSource(() => folderScope.getStore());

/**
 * Run `body` with project folders resolved at most once per user and
 * project.
 *
 * A listing that builds a response for every asset of a page reaches the
 * folder once per asset. Each resolution reads the project and workspace rows
 * and builds a new workspace, whose memo of nested folders then starts empty,
 * so on object storage every asset cost a storage LIST per directory level.
 * Inside the scope the asset responses share one workspace and its memo.
 * Use it for reads. A write that moves or creates a folder resolves it
 * fresh outside a scope.
 */
export function withProjectFolderCache<T>(body: () => Promise<T>): Promise<T> {
  if (folderScope.getStore()) return body();
  return folderScope.run(new Map(), body);
}
