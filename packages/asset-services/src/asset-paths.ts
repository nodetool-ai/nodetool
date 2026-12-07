/**
 * Asset filename + storage path helpers — shared between the REST handler
 * in `http-api.ts` and the tRPC `assets` router. Kept in a standalone module
 * so the tRPC router doesn't need to pull in the whole `http-api.ts` (which
 * imports graph authoring and document conversion services).
 */

import { getDefaultAssetsPath } from "@nodetool-ai/config/paths";
import {
  assetFileNameCandidates,
  getAssetFileName,
  hasAssetFileExtension
} from "@nodetool-ai/protocol";
import {
  assetKeyCandidates,
  assetObjectKey
} from "@nodetool-ai/storage/storage-keys";
import type { StorageAdapter } from "@nodetool-ai/storage";

/**
 * `getAssetFileName` is the legacy key shape (no owner prefix). It stays
 * exported because stored `asset://` refs and already-written objects use it.
 * New writes go through `getAssetStorageKey`.
 */
export { assetFileNameCandidates, getAssetFileName };

/** The video proxy's manifest file in the owner's folder. */
export function videoProxyManifestFileName(assetId: string): string {
  return `${assetId}_proxy.json`;
}

/** Every file a video proxy can leave in the owner's folder. Asset delete removes them. */
export function videoProxyFileNames(assetId: string): string[] {
  return [
    `${assetId}_proxy.mp4`,
    `${assetId}_proxy.webm`,
    videoProxyManifestFileName(assetId)
  ];
}

const EXTENSION_TO_INFERRED_TYPE: Record<string, string> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  aif: "audio/aiff",
  aiff: "audio/aiff",
  ogg: "audio/ogg",
  opus: "audio/opus",
  flac: "audio/x-flac",
  m4a: "audio/x-m4a",
  aac: "audio/aac",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  avi: "video/x-msvideo",
  mpeg: "video/mpeg",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  glb: "model/gltf-binary",
  gltf: "model/gltf+json",
  svg: "image/svg+xml"
};

const GENERIC_CONTENT_TYPES = new Set(["", "application/octet-stream"]);

function fileExtensionOf(fileName: string | undefined): string | undefined {
  if (!fileName) {
    return undefined;
  }
  const base = fileName.split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) {
    return undefined;
  }
  return base.slice(dot + 1).toLowerCase();
}

/**
 * Fill in a missing or generic content type from the file name. Browsers
 * often send `application/octet-stream` (or nothing) for `.glb` / `.gltf`
 * / `.svg`.
 */
export function normalizeAssetContentType(
  contentType: string,
  fileName?: string
): string {
  if (hasAssetFileExtension(contentType)) {
    return contentType;
  }
  const ext = fileExtensionOf(fileName);
  const inferred = ext ? EXTENSION_TO_INFERRED_TYPE[ext] : undefined;
  if (inferred && GENERIC_CONTENT_TYPES.has(contentType)) {
    return inferred;
  }
  return contentType || "application/octet-stream";
}

/**
 * Where an asset's bytes live: `<userId>/<assetId>.<ext>`. The owner is the
 * leading path segment so the tenant boundary is expressible outside this
 * process — a Supabase RLS policy or bucket policy can match on it, and a
 * signed upload URL scoped to such a key can only write into its own owner's
 * prefix.
 */
export function getAssetStorageKey(
  userId: string,
  assetId: string,
  contentType: string
): string {
  return assetObjectKey(userId, getAssetFileName(assetId, contentType));
}

/** Owner-prefixed thumbnail key for an asset. */
export function getAssetThumbnailKey(
  userId: string,
  assetId: string
): string {
  return assetObjectKey(userId, `${assetId}_thumb.jpg`);
}

/**
 * Resolve the key an asset's bytes actually live under, preferring the
 * owner-prefixed layout and falling back to the flat legacy key. Lets a
 * deployment roll forward before `nodetool storage migrate-keys` has moved
 * its existing objects. Returns null when neither exists.
 */
export async function resolveExistingAssetKey(
  adapter: StorageAdapter,
  userId: string,
  fileName: string
): Promise<string | null> {
  for (const candidate of assetKeyCandidates(userId, fileName)) {
    if (await adapter.exists(adapter.uriForKey(candidate))) {
      return candidate;
    }
  }
  return null;
}

/**
 * Read an asset's bytes, trying the owner-prefixed key first and the legacy
 * flat key second. Callers have already established that `userId` owns
 * `assetId` (they loaded the row to get `contentType`).
 */
export async function retrieveAssetBytes(
  adapter: StorageAdapter,
  userId: string,
  assetId: string,
  contentType: string
): Promise<Uint8Array | null> {
  for (const fileName of assetFileNameCandidates(assetId, contentType)) {
    for (const candidate of assetKeyCandidates(userId, fileName)) {
      const bytes = await adapter.retrieve(adapter.uriForKey(candidate));
      if (bytes) return bytes;
    }
  }
  return null;
}

/**
 * The URI an asset's bytes are stored under, trying the same keys as
 * {@link retrieveAssetBytes}, without reading them. Null when none exists.
 */
export async function existingAssetUri(
  adapter: StorageAdapter,
  userId: string,
  assetId: string,
  contentType: string
): Promise<string | null> {
  for (const fileName of assetFileNameCandidates(assetId, contentType)) {
    for (const candidate of assetKeyCandidates(userId, fileName)) {
      const uri = adapter.uriForKey(candidate);
      if (await adapter.exists(uri)) return uri;
    }
  }
  return null;
}

/**
 * The local file holding an asset's bytes, under the same keys
 * {@link retrieveAssetBytes} reads: a managed file under the local asset root,
 * or an external asset's in-place file. Null on backends that keep no local
 * file, where the caller reads the bytes instead.
 */
export async function localAssetPath(
  adapter: StorageAdapter,
  userId: string,
  assetId: string,
  contentType: string
): Promise<string | null> {
  for (const fileName of assetFileNameCandidates(assetId, contentType)) {
    for (const candidate of assetKeyCandidates(userId, fileName)) {
      const found = await adapter.localPath(adapter.uriForKey(candidate));
      if (found) return found;
    }
  }
  return null;
}

export function getAssetStoragePath(opts?: { storagePath?: string }): string {
  return opts?.storagePath ?? getDefaultAssetsPath();
}
