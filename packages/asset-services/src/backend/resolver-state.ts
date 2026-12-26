/**
 * Leaf state holder for the process-level `AssetBackend` resolver.
 *
 * Kept free of runtime imports so low-level helpers (such as
 * `local-sqlite-lock.ts`) can inspect whether daemon mode is active for a user
 * without creating an import cycle with `WorkspaceAssetBackend`.
 */
import type { AssetBackend } from "./types.js";

/** Resolves the active `AssetBackend` for a given owner `userId`. */
export type AssetBackendResolver = (userId: string) => AssetBackend;

let installedResolver: AssetBackendResolver | null = null;

/** Install a process-level `AssetBackend` resolver, or `null` to restore the default. */
export function setAssetBackendResolver(
  resolver: AssetBackendResolver | null
): void {
  installedResolver = resolver;
}

/** Return the explicitly installed `AssetBackend` resolver, or `null` if none is set. */
export function getInstalledAssetBackendResolver(): AssetBackendResolver | null {
  return installedResolver;
}

/** Return whether a host or test has explicitly installed an `AssetBackend` resolver. */
export function hasAssetBackendResolver(): boolean {
  return installedResolver !== null;
}
