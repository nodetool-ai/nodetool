/**
 * Process-level `AssetBackend` resolver (D1, D3).
 *
 * Defaults cleanly to a `WorkspaceAssetBackend` when no host resolver is
 * installed. Local daemon-enabled hosts install a resolver returning
 * `DaemonAssetBackend` for the local single-user owner and
 * `WorkspaceAssetBackend` for all other callers.
 */
import type { AssetBackend } from "./types.js";
import {
  getInstalledAssetBackendResolver,
  hasAssetBackendResolver,
  setAssetBackendResolver,
  type AssetBackendResolver
} from "./resolver-state.js";
import { WorkspaceAssetBackend } from "./workspace-backend.js";

export {
  hasAssetBackendResolver,
  setAssetBackendResolver,
  type AssetBackendResolver
};

let defaultBackend: WorkspaceAssetBackend | null = null;

function getDefaultBackend(): WorkspaceAssetBackend {
  defaultBackend ??= new WorkspaceAssetBackend();
  return defaultBackend;
}

/** Return the active `AssetBackend` for `userId`. Defaults to `WorkspaceAssetBackend`. */
export function resolveAssetBackend(userId: string): AssetBackend {
  const installed = getInstalledAssetBackendResolver();
  return installed ? installed(userId) : getDefaultBackend();
}

/** Clear the installed resolver and cached default backend (for tests and shutdown). */
export function clearAssetBackendResolver(): void {
  setAssetBackendResolver(null);
  defaultBackend = null;
}
