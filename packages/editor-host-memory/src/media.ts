import { DocumentConflictError, DocumentNotFoundError, DocumentValidationError } from "@nodetool-ai/document-client";
import { asResolvedMediaUrl, type MediaLocator, type MediaPort, type UploadMeta } from "@nodetool-ai/document-client/ports";
import { assetIdFromRef, isFullResourceId, isShortResourceId } from "@nodetool-ai/protocol";
import type { AssetResponse } from "@nodetool-ai/protocol/api-schemas/assets.js";
import { findResource, newId, updatedAt, type HostContext } from "./resources.js";

export interface MemoryMediaSeed extends UploadMeta {
  readonly id: string;
  readonly name: string;
  readonly file: Blob;
  readonly thumbnail?: Blob;
}

function revoke(asset: AssetResponse): void {
  if (asset.get_url) {
    URL.revokeObjectURL(asset.get_url);
  }
  if (asset.thumb_url) {
    URL.revokeObjectURL(asset.thumb_url);
  }
}

export function createMedia(
  context: HostContext,
  seeds: readonly MemoryMediaSeed[],
  readModelBytes: (id: string) => ArrayBuffer | undefined
) {
  const assets = new Map<string, AssetResponse>();
  const files = new Map<string, Blob>();
  const leases = new Map<string, number>();
  const retired = new Set<string>();

  function retire(url: string | null | undefined): void {
    if (url && leases.has(url)) {
      retired.add(url);
    } else if (url) {
      URL.revokeObjectURL(url);
    }
  }

  function lookup(locator: MediaLocator): AssetResponse | undefined {
    if (typeof locator !== "string" && locator.asset_id) {
      const byId = findResource(assets, assetIdFromRef(locator.asset_id));
      if (byId) {
        return byId;
      }
    }
    const uri = typeof locator === "string" ? locator : locator.uri;
    return uri ? findResource(assets, assetIdFromRef(uri)) : undefined;
  }

  function dispose(): void {
    for (const asset of assets.values()) {
      revoke(asset);
    }
    for (const url of retired) {
      URL.revokeObjectURL(url);
    }
    retired.clear();
    leases.clear();
    assets.clear();
    files.clear();
  }

  function store(seed: MemoryMediaSeed): AssetResponse {
    if (!seed.id || assets.has(seed.id)) {
      throw new DocumentValidationError(`Invalid or duplicate asset ID ${seed.id}`);
    }
    const now = updatedAt(context.now());
    const asset: AssetResponse = {
      id: seed.id, user_id: context.userId, project_id: seed.projectId ?? context.projectId,
      name: seed.name, content_type: seed.file.type || "application/octet-stream", size: seed.file.size,
      created_at: now, updated_at: now, parent_id: seed.parentId ?? null,
      workflow_id: null, metadata: null, sketch_document_id: null, duration: null, node_id: null, job_id: null,
      get_url: URL.createObjectURL(seed.file), thumb_url: null
    };
    assets.set(seed.id, asset);
    files.set(seed.id, seed.file);
    if (seed.thumbnail) {
      asset.thumb_url = URL.createObjectURL(seed.thumbnail);
    }
    return { ...asset };
  }

  try {
    for (const seed of seeds) {
      store(seed);
    }
  } catch (error) {
    dispose();
    throw error;
  }

  function get(id: string): AssetResponse {
    const asset = findResource(assets, assetIdFromRef(id));
    if (!asset) {
      throw new DocumentNotFoundError(`Media asset ${id} not found`);
    }
    return { ...asset };
  }

  const media: MediaPort = {
    async readBytes(locator, signal) {
      context.checkOpen();
      signal?.throwIfAborted();
      // A model's current file follows the document history, including undo.
      const ref = typeof locator === "string" ? locator : locator.asset_id || locator.uri;
      const model = ref && readModelBytes(assetIdFromRef(ref));
      if (model) {
        return model;
      }
      const asset = lookup(locator);
      const file = asset && files.get(asset.id);
      if (!file) {
        throw new DocumentNotFoundError("The media file is unavailable in this host");
      }
      const bytes = await file.arrayBuffer();
      signal?.throwIfAborted();
      context.checkOpen();
      return bytes;
    },
    async resolve(locator, options) {
      context.checkOpen();
      options?.signal?.throwIfAborted();
      const asset = lookup(locator);
      if (!asset) {
        const uri = typeof locator === "string" ? locator : locator.uri;
        return uri && !isFullResourceId(uri) && !isShortResourceId(uri) ? asResolvedMediaUrl(uri) : null;
      }
      const url = asResolvedMediaUrl(options?.thumbnail ? asset.thumb_url ?? asset.get_url : asset.get_url);
      if (url) {
        leases.set(url, (leases.get(url) ?? 0) + 1);
      }
      return url;
    },
    release(url) {
      const remaining = (leases.get(url) ?? 0) - 1;
      if (remaining > 0) {
        leases.set(url, remaining);
      } else {
        leases.delete(url);
        if (retired.delete(url)) {
          URL.revokeObjectURL(url);
        }
      }
    },
    async get(id, signal) {
      context.checkOpen();
      signal?.throwIfAborted();
      return get(id);
    },
    async search(query, signal) {
      context.checkOpen();
      signal?.throwIfAborted();
      const needle = query.trim().toLowerCase();
      return Array.from(assets.values()).filter((asset) =>
        asset.name.toLowerCase().includes(needle)
      ).map((asset) => ({ ...asset }));
    },
    async upload(file, meta, signal) {
      context.checkWritable();
      signal?.throwIfAborted();
      return store({ ...meta, file, name: meta?.name ?? file.name, id: newId() });
    },
    async replace(id, file, options) {
      context.checkWritable();
      options?.signal?.throwIfAborted();
      if (!options?.expectedUpdatedAt?.trim()) {
        throw new DocumentValidationError("Replacing media requires the loaded asset revision.");
      }
      const previous = get(id);
      if (previous.updated_at !== options.expectedUpdatedAt) {
        throw new DocumentConflictError("revision_conflict", "This asset changed after it was loaded.");
      }
      const next = {
        ...previous, size: file.size, content_type: file.type || previous.content_type,
        updated_at: updatedAt(context.now(), previous.updated_at),
        get_url: URL.createObjectURL(file), thumb_url: null
      };
      assets.set(previous.id, next);
      files.set(previous.id, file);
      retire(previous.get_url);
      retire(previous.thumb_url);
      return { ...next };
    }
  };
  return { media, dispose };
}
