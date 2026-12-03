/**
 * Node.js host adapters for `documents` and `settings` service modules.
 *
 * Kept in its own subpath (`@nodetool-ai/document-services/node-host`) so
 * guest-bundled modules (`save.ts`, `module.ts`, `settings-module.ts`) never
 * statically import `node:fs/promises` folder-lock primitives or `Secret`.
 */

import { link, open, readlink, rmdir } from "node:fs/promises";
import { Secret, clearSecretCache } from "@nodetool-ai/models";
import type { FolderLockOps, SaveHost } from "./save.js";
import type { SettingsHost } from "./settings-module.js";

/**
 * Node `node:fs/promises` implementation of {@link FolderLockOps}.
 */
export function createNodeFolderLockOps(): FolderLockOps {
  return {
    openExclusive: (path) => open(path, "wx"),
    link: (existingPath, newPath) => link(existingPath, newPath),
    readlink: (path) => readlink(path),
    rmdir: (path) => rmdir(path)
  };
}

/**
 * Build a Node {@link SaveHost} wired with `node:fs/promises` folder lock ops.
 */
export function createNodeSaveHost(overrides: SaveHost = {}): SaveHost {
  return {
    folderLockOps: createNodeFolderLockOps(),
    ...overrides
  };
}

/**
 * Node {@link SettingsHost} secret/cache hooks backed by `@nodetool-ai/models`.
 */
export function createNodeSettingsHooks(): Required<
  Pick<SettingsHost, "secretKeys" | "clearSecretCache">
> {
  return {
    secretKeys: async (userId) =>
      (await Secret.listForUser(userId, 1000))[0].map((s) => s.key),
    clearSecretCache: (userId, key) => clearSecretCache(userId, key)
  };
}

/**
 * Build a Node {@link SettingsHost} wired with `Secret.listForUser` and
 * `clearSecretCache` defaults.
 */
export function createNodeSettingsHost(
  host: Omit<SettingsHost, "secretKeys" | "clearSecretCache"> &
    Partial<Pick<SettingsHost, "secretKeys" | "clearSecretCache">>
): SettingsHost {
  return Object.defineProperties(
    { ...createNodeSettingsHooks() } as SettingsHost,
    Object.getOwnPropertyDescriptors(host)
  );
}
