/**
 * A clip's `currentAssetId` is usually an asset id, but a shipped example
 * timeline names its stills as `package://<pkg>/<path>` so the reference
 * resolves for every user without a per-user asset row. Those have no row to
 * look up: asking the AssetStore for one answers "Asset not found" and the
 * preview gives up on the clip. The host can resolve them synchronously or
 * through its media port.
 */

import { isPackageAssetUri } from "@nodetool-ai/protocol";

import type { MediaPort, ResolvedMediaUrl } from "@nodetool-ai/editor-kit/ports";

/** The media URL of a `package://` clip reference, or null for anything else. */
export function packageClipMediaUrl(
  assetId: string | null | undefined,
  resolveStaticMediaUri?: (uri: string) => ResolvedMediaUrl | null | undefined
): ResolvedMediaUrl | null {
  if (!assetId || !isPackageAssetUri(assetId)) {
    return null;
  }
  return resolveStaticMediaUri?.(assetId) || null;
}

/** Package references have no asset row. Keep any host URL lease for the caller's lifetime. */
export async function readClipMedia<T>(
  assetId: string,
  getAsset: (id: string) => Promise<T>,
  media: MediaPort,
  signal: AbortSignal
) {
  if (!isPackageAssetUri(assetId)) {
    return getAsset(assetId);
  }
  const url = await media.resolve(assetId, { signal });
  if (url && media.release) {
    const release = () => media.release?.(url);
    if (signal.aborted) {
      release();
    } else {
      signal.addEventListener("abort", release, { once: true });
    }
  }
  signal.throwIfAborted();
  return { get_url: url, size: null, duration: null };
}
