import { assetIdFromRef, packageAssetHttpPath } from "@nodetool-ai/protocol";
import {
  DocumentConflictError,
  DocumentValidationError
} from "@nodetool-ai/document-client";
import {
  assetResponse,
  searchOutput,
  type AssetResponse
} from "@nodetool-ai/protocol/api-schemas/assets.js";
import {
  asResolvedMediaUrl,
  type MediaPort,
  type ResolvedMediaUrl,
  type UploadMeta
} from "@nodetool-ai/document-client/ports";
import type { Transport } from "./transport.js";

export function createMediaPort(transport: Transport): MediaPort {
  const get = (id: string, signal?: AbortSignal): Promise<AssetResponse> =>
    transport.query("assets.get", { id }, assetResponse, signal);

  const resolveUrl = (url: string | null): ResolvedMediaUrl | null => {
    if (url?.startsWith("/api/")) {
      return asResolvedMediaUrl(transport.baseUrl + url);
    }
    return asResolvedMediaUrl(url);
  };

  async function upload(
    file: Blob,
    meta: UploadMeta,
    signal?: AbortSignal,
    replacement?: { id: string; expectedUpdatedAt: string }
  ): Promise<AssetResponse> {
    const name = meta.name ?? (file instanceof File ? file.name : "upload");
    const data = new FormData();
    // The streaming upload handler needs the destination before it receives bytes.
    data.append(
      "json",
      JSON.stringify({
        name,
        content_type: file.type || "application/octet-stream",
        project_id: meta.projectId,
        parent_id: meta.parentId,
        replace_id: replacement?.id,
        expected_updated_at: replacement?.expectedUpdatedAt
      })
    );
    data.append("file", file, name);
    const response = await transport.upload(
      replacement ? "/api/assets/replace" : "/api/assets",
      data,
      signal
    );
    if (replacement && response.status === 409) {
      throw new DocumentConflictError(
        "revision_conflict",
        "This asset changed after it was loaded."
      );
    }
    if (!response.ok) {
      throw new Error(
        `Asset upload failed (${response.status}): ${response.statusText}`
      );
    }
    return assetResponse.parse(await response.json());
  }

  const resolve: MediaPort["resolve"] = async (locator, options) => {
    options?.signal?.throwIfAborted();
    const uri = (typeof locator === "string" ? locator : locator.uri)?.trim();
    const assetId = typeof locator === "string" ? undefined : locator.asset_id;
    const id = assetId || (uri?.startsWith("asset://") && assetIdFromRef(uri));
    if (!id) {
      return resolveUrl(packageAssetHttpPath(uri) ?? uri ?? null);
    }
    const asset = await get(id, options?.signal);
    return resolveUrl(
      options?.thumbnail ? (asset.thumb_url ?? asset.get_url) : asset.get_url
    );
  };
  return {
    get,
    resolve,
    async readBytes(locator, signal) {
      const url = await resolve(locator, { signal });
      if (!url) {
        throw new Error("Media URL is unavailable");
      }
      return transport.download(url, signal);
    },
    async search(query, signal) {
      const result = await transport.query(
        "assets.search",
        { query },
        searchOutput,
        signal
      );
      return result.assets;
    },
    upload: (file, meta, signal) => upload(file, meta ?? {}, signal),
    async replace(id, file, options) {
      if (!options?.expectedUpdatedAt?.trim()) {
        throw new DocumentValidationError(
          "Replacing media requires the loaded asset revision."
        );
      }
      return upload(file, {}, options.signal, {
        id,
        expectedUpdatedAt: options.expectedUpdatedAt
      });
    }
  };
}
