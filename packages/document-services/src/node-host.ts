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
 * Wrap `target` with fallback properties from `defaults` while preserving
 * `target`'s prototype chain, live getters, private fields, and `this` binding.
 */
function withDefaultProps<T extends object, D extends Record<string, unknown>>(
  target: T,
  defaults: D
): T & D {
  return new Proxy(target as T & D, {
    get(obj, prop) {
      const value = Reflect.get(obj, prop, obj);
      if (value !== undefined) {
        return typeof value === "function" ? value.bind(obj) : value;
      }
      if (Object.prototype.hasOwnProperty.call(defaults, prop)) {
        return defaults[prop as keyof D];
      }
      return undefined;
    },
    has(obj, prop) {
      return Reflect.has(obj, prop) || Object.prototype.hasOwnProperty.call(defaults, prop);
    },
    ownKeys(obj) {
      return Array.from(new Set([...Reflect.ownKeys(obj), ...Reflect.ownKeys(defaults)]));
    },
    getOwnPropertyDescriptor(obj, prop) {
      const own = Reflect.getOwnPropertyDescriptor(obj, prop);
      if (own) return own;
      if (Object.prototype.hasOwnProperty.call(defaults, prop)) {
        return {
          value: defaults[prop as keyof D],
          writable: true,
          enumerable: true,
          configurable: true
        };
      }
      return undefined;
    }
  });
}

/**
 * Build a Node {@link SaveHost} wired with `node:fs/promises` folder lock ops.
 */
export function createNodeSaveHost(overrides: SaveHost = {}): SaveHost {
  return withDefaultProps(overrides, {
    folderLockOps: createNodeFolderLockOps()
  });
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
  return withDefaultProps(host, createNodeSettingsHooks());
}
