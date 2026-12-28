/**
 * Cloud-safe asset storage-key lookup into project folders (`Workspace`) (D5).
 *
 * Contains zero local-disk / `node:fs` imports so cloud deployments using
 * `ProjectAssetStorageAdapter` (S3, R2, Supabase Storage) never pull in local
 * external-path verification (`external-asset-lookup.ts`).
 */
import { Asset } from "@nodetool-ai/models/documents";
import { WORKSPACE_MOVE_TARGET_KEY } from "@nodetool-ai/protocol";
import {
  assetKeyOwner,
  normalizeStorageKey
} from "@nodetool-ai/storage/storage-keys";
import { getAssetFileName } from "./asset-paths.js";
import {
  projectAssetFile,
  type ProjectAssetFile
} from "./project-asset-file.js";
import { isRuntimeScratchKey } from "./scratch-keys.js";

/** An asset row found for a storage key, and how the key named it. */
export interface KeyedAsset {
  asset: Asset;
  /** The key carried the full asset id, not its 12-character short form. */
  fullId: boolean;
}

/**
 * The asset row behind `<owner>/<assetId>.<ext>` (or `<owner>/<assetId>`), or
 * null. It resolves only for the owner the key names, and only when the
 * extension matches the one the row's content type maps to. The id is the
 * full asset id or the exact 12-character short form an agent holds, which
 * `Asset.find` resolves when it has one match among the owner's assets.
 * Legacy flat keys and runtime scratch keys never resolve: rows that keep
 * their bytes outside the storage root are always created under the
 * owner-prefixed layout.
 */
export async function assetForStorageKey(
  key: string
): Promise<KeyedAsset | null> {
  if (isRuntimeScratchKey(key)) return null;
  const owner = assetKeyOwner(key);
  if (!owner) return null;
  const fileName = normalizeStorageKey(key).slice(owner.length + 1);
  if (!fileName || fileName.includes("/")) return null;
  const dot = fileName.lastIndexOf(".");
  const assetId = dot > 0 ? fileName.slice(0, dot) : fileName;
  let asset: Asset | null;
  try {
    asset = await Asset.find(owner, assetId);
  } catch {
    // A short id with more than one match names no asset.
    return null;
  }
  if (!asset) return null;
  if (dot > 0 && fileName !== getAssetFileName(assetId, asset.content_type)) {
    return null;
  }
  return { asset, fullId: asset.id === assetId };
}

/** A project folder file found for a storage key. */
export interface KeyedProjectAssetFile extends ProjectAssetFile {
  /**
   * The row records a move from the legacy key that has not finished, so an
   * object under the key can still hold the asset's current bytes (see
   * `legacy-asset-move.ts`).
   */
  moving: boolean;
}

/**
 * The project folder file behind an asset storage key, or null when the key's
 * asset keeps no file in a project folder or the folder cannot be reached.
 * The file is read through its `Workspace`, so this serves a storage-backed
 * folder as well as a local one.
 *
 * The short id an agent tool returns resolves here. An asset under the legacy
 * key is found for a short id by listing the store, and a project file has no
 * object there to list.
 */
export async function lookupProjectAssetFile(
  key: string
): Promise<KeyedProjectAssetFile | null> {
  const found = await assetForStorageKey(key);
  if (!found) return null;
  const file = await projectAssetFile(found.asset);
  if (!file) return null;
  const moving = found.asset.metadata?.[WORKSPACE_MOVE_TARGET_KEY] !== undefined;
  return { ...file, moving };
}
