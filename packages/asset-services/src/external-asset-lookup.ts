/**
 * Local-only external-path verification and `FileStorageAdapter` key-miss
 * lookup (D5).
 *
 * Cloud-safe project folder lookup (`lookupProjectAssetFile`) lives in
 * `project-asset-lookup.ts` (zero `node:fs` imports) and is used directly by
 * `ProjectAssetStorageAdapter`. This module serves local hosts with
 * `FileStorageAdapter` and local external-file verification.
 *
 * An external file that is missing, no longer a regular file, or whose size
 * or mtime differs from what import or relink recorded is offline. The lookup
 * answers null for an offline file, so every reader (adapter reads,
 * `localPath`, the `/api/storage` stream) reports it as missing instead of
 * serving bytes the asset never pointed at. Relink records the new file and
 * brings it back. A project file carries no such gate: editing it in another
 * app is how its asset changes.
 */
import { stat } from "node:fs/promises";
import { isFiniteNumber } from "@nodetool-ai/protocol";
import { setAssetFolderPathLookup } from "@nodetool-ai/storage";
import {
  localProjectAssetPath,
  projectAssetFile
} from "./project-asset-file.js";
import {
  assetForStorageKey,
  lookupProjectAssetFile,
  type KeyedProjectAssetFile
} from "./project-asset-lookup.js";

export { lookupProjectAssetFile, type KeyedProjectAssetFile };

/** The row fields that describe an in-place file. */
export interface ExternalAssetFields {
  external_path: string | null;
  metadata: Record<string, unknown> | null;
}

/** The metadata keys that fingerprint an external file. Server-owned. */
export const EXTERNAL_FINGERPRINT_KEYS = [
  "external_size",
  "external_mtime"
] as const;

function recordedNumber(
  metadata: Record<string, unknown> | null,
  key: (typeof EXTERNAL_FINGERPRINT_KEYS)[number]
): number | null {
  const value = metadata?.[key];
  return isFiniteNumber(value) ? value : null;
}

/** The recorded mtime of an external asset, or null for a managed one. */
export function externalAssetMtime(asset: ExternalAssetFields): number | null {
  if (!asset.external_path) return null;
  return recordedNumber(asset.metadata, "external_mtime");
}

/**
 * The external file behind `asset` when it is present and unchanged, else
 * null. mtimes compare at millisecond granularity. A row with no recorded
 * size or mtime is checked for presence only.
 */
export async function verifiedExternalPath(
  asset: ExternalAssetFields
): Promise<string | null> {
  const path = asset.external_path;
  if (!path) return null;
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(path);
  } catch {
    return null;
  }
  if (!info.isFile()) return null;
  const size = recordedNumber(asset.metadata, "external_size");
  if (size !== null && size !== info.size) return null;
  const mtime = recordedNumber(asset.metadata, "external_mtime");
  if (mtime !== null && Math.trunc(mtime) !== Math.trunc(info.mtimeMs)) {
    return null;
  }
  return path;
}

/**
 * Whether an external asset's file is missing or changed. Always false for a
 * managed asset. One `stat`, so it is cheap enough for every asset response.
 */
export async function isExternalAssetOffline(
  asset: ExternalAssetFields
): Promise<boolean> {
  if (!asset.external_path) return false;
  return (await verifiedExternalPath(asset)) === null;
}

/**
 * The file on this host behind an asset storage key that has no object under
 * the storage root: the asset's file in a local project folder, else the file
 * it references in place. Null when the row has neither, the project file is
 * not on this host, or the external file is offline. An external file
 * resolves for the full asset id only.
 */
export async function lookupExternalAssetPath(
  key: string
): Promise<string | null> {
  const found = await assetForStorageKey(key);
  if (!found) return null;
  const { asset } = found;
  const file = await projectAssetFile(asset);
  if (file) {
    const local = await localProjectAssetPath(file);
    if (local) return local;
  }
  return found.fullId && asset.external_path
    ? verifiedExternalPath(asset)
    : null;
}

/**
 * Let every `FileStorageAdapter` over the asset folder resolve a missed key
 * through {@link lookupExternalAssetPath}.
 *
 * The server's asset store is built with the lookup. The CLI commands and the
 * app and script runners build their own adapter over the same folder, and
 * without this they could not read back an asset a run saved as a file in
 * its project folder. Call it wherever asset persistence is installed.
 */
export function installAssetFolderLookup(): void {
  setAssetFolderPathLookup(lookupExternalAssetPath);
}
