/**
 * The storage target of a public review link's clip, so the link can send the
 * viewer there and never load the clip itself.
 *
 * A browser plays a clip with many small range requests. On an object store
 * the route used to read the whole object into memory for each one, so one
 * viewer of a 300 MB clip cost 300 MB per request, on a route anyone with
 * the link can call. A short-lived signed URL moves the range requests to
 * the store, and the route reads only the first bytes to learn the type.
 */
import path from "node:path";
import { Asset } from "@nodetool-ai/models";
import { getAssetAdapter } from "@nodetool-ai/asset-services/storage";
import { getAssetStorageKey } from "@nodetool-ai/asset-services/asset-paths";
import { retrieveByteRange } from "@nodetool-ai/storage";

/** How long the viewer's browser may use the signed URL. */
const SIGNED_CLIP_SECONDS = 300;

export interface SignedShotMedia {
  /** Where the viewer's browser reads the object. */
  url: string;
  /** The first bytes of the object, to sniff its media type. */
  head: Uint8Array;
}

/** The asset id an `asset://<id>[.ext]` ref names, or null for another form. */
function assetIdOfRef(ref: string): string | null {
  if (!ref.startsWith("asset://")) return null;
  const rest = ref.slice("asset://".length).split("?")[0].split("#")[0];
  if (rest === "" || rest.includes("/")) return null;
  const ext = path.extname(rest);
  return ext ? rest.slice(0, -ext.length) : rest;
}

/**
 * A signed URL for the object behind an `asset://` ref the owner holds, with
 * its first `headBytes`. Null when the bytes are not an object of the store a
 * URL can be signed for: a local file, an asset kept in a project folder, a
 * ref of another form, or a backend that cannot sign. The caller then serves
 * the clip itself.
 */
export async function signedShotMedia(
  ref: string,
  userId: string,
  headBytes: number
): Promise<SignedShotMedia | null> {
  const assetId = assetIdOfRef(ref);
  if (!assetId) return null;
  try {
    const asset = await Asset.find(userId, assetId);
    if (!asset || asset.content_type === "folder") return null;
    if (asset.workspace_path || asset.external_path) return null;
    const adapter = getAssetAdapter();
    if (!adapter.createDownloadUrl) return null;
    const uri = adapter.uriForKey(
      getAssetStorageKey(asset.user_id, asset.id, asset.content_type)
    );
    if (await adapter.localPath(uri)) return null;
    const head = await retrieveByteRange(adapter, uri, {
      start: 0,
      end: headBytes - 1
    });
    if (!head) return null;
    const url = await adapter.createDownloadUrl(uri, {
      expiresIn: SIGNED_CLIP_SECONDS
    });
    return url ? { url, head } : null;
  } catch {
    // Unsignable: the route serves the clip itself.
    return null;
  }
}
