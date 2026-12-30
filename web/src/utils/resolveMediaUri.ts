/**
 * Media locator resolution, outside React.
 *
 * `asset://<id>` is an identifier, not a path: the bytes live under
 * `<user_id>/<asset_id>.<ext>` and, on the cloud backends (S3/Supabase), behind
 * a signed URL only the server can mint. The one correct resolution is the
 * asset's own `get_url`, which needs a lookup — hence the async form.
 *
 * React components should use `useResolvedMediaUri`, which is built on these.
 */

import { packageAssetHttpPath } from "@nodetool-ai/protocol";

import { cloudAssetUrl, cloudMediaUrl } from "../lib/cloud/cloudMedia";
import { CLOUD_WINDOW } from "../lib/cloud/cloudWindow";
import { useAssetStore } from "../stores/AssetStore";
import { BASE_URL } from "../stores/BASE_URL";
import { fileUriToHttpUrl } from "./localFile";
import { assetIdFromLocator } from "./mediaRef";

import { asResolvedMediaUrl, type ResolvedMediaUrl } from "@nodetool-ai/ui/mediaUrl";
export { asResolvedMediaUrl, type ResolvedMediaUrl };

/**
 * Resolve everything that needs no server round trip. Returns `null` for an
 * `asset://` locator, which only `get_url` can resolve.
 */
export const resolveStaticMediaUri = (
  uri: string | null | undefined
): ResolvedMediaUrl | "" | null => {
  if (!uri) {
    return "";
  }
  if (uri.startsWith("asset://")) {
    return null;
  }
  const fileHttpUrl = fileUriToHttpUrl(uri);
  if (fileHttpUrl !== null) {
    return asResolvedMediaUrl(fileHttpUrl) ?? "";
  }
  const pkgPath = packageAssetHttpPath(uri);
  if (pkgPath) {
    return asResolvedMediaUrl(`${BASE_URL}${pkgPath}`) ?? "";
  }
  if (uri.startsWith("/api/")) {
    if (CLOUD_WINDOW) {
      // The cloud window's page holds no token: the server's files load
      // through the main process, and no other route loads at all.
      return cloudMediaUrl(CLOUD_WINDOW.server, uri) ?? "";
    }
    return asResolvedMediaUrl(`${BASE_URL}${uri}`) ?? "";
  }
  return asResolvedMediaUrl(uri) ?? "";
};

/**
 * Resolve any media locator to a fetchable URL, looking the asset up when the
 * locator is an `asset://` reference. Returns "" when it cannot be resolved.
 */
export const resolveMediaUri = async (
  uri: string | null | undefined
): Promise<ResolvedMediaUrl | ""> => {
  const staticUrl = resolveStaticMediaUri(uri);
  if (staticUrl !== null) {
    return staticUrl;
  }
  const assetId = assetIdFromLocator(uri);
  if (!assetId) {
    return "";
  }
  try {
    const asset = await useAssetStore.getState().get(assetId);
    if (CLOUD_WINDOW) {
      return cloudAssetUrl(asset?.get_url, CLOUD_WINDOW.server) ?? "";
    }
    return asResolvedMediaUrl(asset?.get_url) ?? "";
  } catch (error) {
    // Callers render or download whatever comes back; an unresolvable asset is
    // an empty URL, reported here rather than as an unhandled rejection.
    console.error(`[resolveMediaUri] could not resolve ${uri}`, error);
    return "";
  }
};

/**
 * Resolve an inline media source — the shape the streaming and preview paths
 * hand a renderer: either bytes, which are already local, or a locator string.
 *
 * Bytes pass through untouched. A string goes through static resolution, so a
 * `data:`, `blob:`, `file://`, `package://` or `/api/` source comes back
 * branded. An `asset://` locator comes back `undefined`: it needs the asset
 * lookup (`useResolvedMediaUri` / `resolveMediaUri`), and handing the raw
 * locator to an element is the defect this boundary exists to stop — better a
 * missing image than a broken one nobody traces back.
 */
export const resolveInlineMediaSource = (
  source: string | Uint8Array | null | undefined
): ResolvedMediaUrl | "" | Uint8Array | undefined => {
  if (source == null || source instanceof Uint8Array) {
    return source ?? undefined;
  }
  return resolveStaticMediaUri(source) ?? undefined;
};
