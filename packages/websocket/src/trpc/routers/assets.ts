/**
 * Assets router — JSON operations over `AssetBackend` (`@nodetool-ai/asset-services/backend`).
 *
 * Multipart uploads and binary responses (thumbnails, package asset file
 * downloads) stay on REST in `routes/assets.ts`.
 *
 * All asset CRUD, directory browsing, relink, collect, copy, and delete
 * operations route through the single resolved `AssetBackend` for `ctx.userId`
 * (`DaemonAssetBackend` in local single-user daemon mode, `WorkspaceAssetBackend`
 * everywhere else), wrapped with D2 host media hooks.
 */

import { Buffer } from "node:buffer";
import { z } from "zod";
import {
  AmbiguousResourceIdError,
  Asset,
  Project,
  createTimeOrderedUuid,
  getDatabase
} from "@nodetool-ai/models";
import type { Asset as AssetModel } from "@nodetool-ai/models";
import { createLogger } from "@nodetool-ai/config";
import { searchAssets, type AssetSearchOptions } from "@nodetool-ai/search-services";
import {
  FileStorageAdapter,
  getMaxLocalUploadBytes,
  getMaxUploadBytes
} from "@nodetool-ai/storage";
import {
  getAssetStorageKey,
  normalizeAssetContentType
} from "@nodetool-ai/asset-services/asset-paths";
import {
  findSavedAssetReferences,
  formatAssetInUseMessage
} from "@nodetool-ai/asset-services/asset-references";
import { getAssetAdapter } from "@nodetool-ai/asset-services/storage";
import {
  directoryOfParentId,
  parseProjectDirectoryId
} from "@nodetool-ai/protocol";
import {
  uploadDirectory,
  withProjectFolderLock
} from "@nodetool-ai/asset-services/project-asset";
import { PENDING_UPLOAD_METADATA_KEY } from "@nodetool-ai/asset-services/project-asset-file";
import {
  assetHasRasterThumbnail,
  assetThumbnailIsClientDrawn,
  generateThumbnailForStoredAsset,
  storeDrawnThumbnail
} from "@nodetool-ai/asset-services/thumbnail";
import { withProjectFolderCache } from "@nodetool-ai/asset-services/project-folder-cache";
import {
  isModel3dAssetPayload,
  mergeModel3dSceneMetadata
} from "../../lib/model3d-live-sync.js";
import {
  listInput,
  getInput,
  updateInput,
  createUploadInput,
  createUploadOutput,
  createExternalInput,
  createExternalOutput,
  relinkExternalInput,
  relinkExternalOutput,
  collectInput,
  collectOutput,
  externalImportConfigOutput,
  ensureProxyInput,
  ensureProxyOutput,
  ensureThumbnailInput,
  ensureThumbnailOutput,
  storeThumbnailInput,
  storeThumbnailOutput,
  finalizeUploadInput,
  finalizeUploadOutput,
  deleteInput,
  deleteOutput,
  recursiveInput,
  recursiveOutput,
  searchInput,
  searchOutput,
  copyToProjectInput,
  copyToProjectOutput,
  resolveInput,
  resolveOutput,
  type ResolvedAsset,
  type ResolvedAssetFile,
  type UpdateInput
} from "@nodetool-ai/protocol/api-schemas/assets.js";
import {
  getAsset,
  getAssets
} from "@nodetool-ai/document-services/reads/assets";
import {
  listOutput,
  assetResponse
} from "@nodetool-ai/protocol/schema-checks/assets.js";
import { ApiErrorCode } from "../../error-codes.js";
import { router } from "../index.js";
import { protectedProcedure } from "../middleware.js";
import { throwApiError } from "../error-formatter.js";
import {
  formatUploadTooLargeMessage,
  getServerAssetBackend,
  rethrowAssetBackendTrpcError
} from "../../lib/asset-backend.js";
import {
  toAssetResponse,
  type AssetResponseOptions
} from "../../lib/asset-response.js";
import {
  externalAssetsAvailable,
  getExternalAssetThresholdBytes
} from "../../lib/external-assets.js";
import {
  ensureAssetThumbnail,
  recordRepairedThumbnailVersion
} from "../../lib/thumbnail-repair.js";
import {
  videoProxiesAvailable,
  videoProxyQueue,
  videoProxyState
} from "../../lib/video-proxy.js";
import { localFileEntry, localPathOfReference } from "../../lib/local-paths.js";

const log = createLogger("nodetool.assets");

export { formatUploadTooLargeMessage as uploadTooLargeMessage };

/** Require an owned project for asset writes, lazily creating Personal on first use. */
async function requireOwnedProject(
  userId: string,
  projectId: string
): Promise<void> {
  try {
    await Project.requireOwned(userId, projectId);
  } catch (error) {
    if (error instanceof Error && error.message === "Project not found") {
      throwApiError(ApiErrorCode.INVALID_INPUT, "Project not found");
    }
    throw error;
  }
}

/**
 * The response options for a read: `local_path` only when the client asked
 * for it and this server keeps asset files on local disk, the same rule as
 * `storage.localPaths`.
 */
function isPendingDirectUpload(asset: {
  metadata?: Record<string, unknown> | null;
}): boolean {
  const token = asset.metadata?.[PENDING_UPLOAD_METADATA_KEY];
  return typeof token === "string" && token.length > 0;
}

function readResponseOptions(ctx: {
  userId?: string;
  localPaths?: boolean;
}): AssetResponseOptions {
  return { localPath: ctx.localPaths === true && externalAssetsAvailable(ctx.userId) };
}

function isDatabaseInitialized(): boolean {
  try {
    getDatabase();
    return true;
  } catch {
    return false;
  }
}

/**
 * Delete the row of a client-direct upload that is still pending, then run
 * `afterDelete`. Runs under the project folder lock so a row whose bytes the
 * asset move took is kept.
 */
function removePendingUpload(
  asset: AssetModel,
  afterDelete?: () => Promise<void>
): Promise<AssetModel | null> {
  return withProjectFolderLock(asset.user_id, asset.project_id, async () => {
    if (isDatabaseInitialized()) {
      const refs = await findSavedAssetReferences(asset.user_id, [asset.id]);
      if (refs.length > 0) {
        throwApiError(
          ApiErrorCode.ALREADY_EXISTS,
          formatAssetInUseMessage(refs),
          "CONFLICT"
        );
      }
    }
    if (await asset.deleteIfPendingUpload()) {
      await afterDelete?.();
      return null;
    }
    return Asset.find(asset.user_id, asset.id);
  });
}

/** The bytes an update sends, or null when it sends none. */
function updateBytes(input: UpdateInput): Uint8Array | null {
  if (input.data == null) return null;
  return new Uint8Array(
    input.data_encoding === "base64"
      ? Buffer.from(input.data, "base64")
      : Buffer.from(input.data, "utf-8")
  );
}

/**
 * The compare-and-swap of a document editor's autosave: refuse the write when
 * the row changed after the caller read it.
 */
function assertUnchangedSince(
  asset: AssetModel,
  expectedUpdatedAt: string | undefined
): void {
  if (expectedUpdatedAt !== undefined && asset.updated_at !== expectedUpdatedAt) {
    throwApiError(
      ApiErrorCode.ALREADY_EXISTS,
      "Asset was modified since last read (optimistic concurrency conflict)",
      undefined,
      { currentUpdatedAt: asset.updated_at }
    );
  }
}

/** The thumbnail is stored as `<id>_thumb.jpg` (asset-services thumbnail.ts). */
const THUMBNAIL_CONTENT_TYPE = "image/jpeg";
/** The preview proxy is `<id>_proxy.mp4` or, for VP9, `.webm` (lib/video-proxy.ts). */
function proxyContentType(url: string | null): string {
  return url && /\.webm(?:[?#]|$)/.test(url) ? "video/webm" : "video/mp4";
}

/**
 * One file of a resolved asset. With `withPaths` its local file comes from
 * the code behind `storage.localPaths`, which applies the `/api/storage` read
 * rules to the URL.
 */
async function resolvedFile(
  userId: string,
  url: string | null,
  fields: { content_type: string; size: number | null; updated_at: string },
  withPaths: boolean
): Promise<ResolvedAssetFile> {
  const entry =
    withPaths && url
      ? await localFileEntry(await localPathOfReference(userId, url).catch(() => null))
      : { path: null, size: null, modified_at: null };
  return {
    url,
    content_type: fields.content_type,
    size: entry.size ?? fields.size,
    updated_at: fields.updated_at,
    path: entry.path,
    modified_at: entry.modified_at
  };
}

/** The original, proxy and thumbnail of one asset the caller may read. */
async function resolveAsset(
  userId: string,
  assetId: string,
  asset: AssetModel,
  withPaths: boolean
): Promise<ResolvedAsset> {
  if (asset.content_type === "folder") {
    return {
      asset_id: assetId,
      original: null,
      proxy: null,
      thumbnail: null,
      error: { code: "INVALID_INPUT", message: "Asset is a folder" }
    };
  }
  const response = await toAssetResponse(asset);
  if (response.offline === true) {
    return {
      asset_id: assetId,
      original: null,
      proxy: null,
      thumbnail: null,
      error: { code: "OFFLINE", message: "The asset's original file is offline" }
    };
  }
  const version = asset.updated_at;
  const proxyStatus = response.proxy_status;
  const [original, thumbnail, proxy] = await Promise.all([
    resolvedFile(
      userId,
      response.get_url,
      { content_type: asset.content_type, size: asset.size ?? null, updated_at: version },
      withPaths
    ),
    response.thumb_url
      ? resolvedFile(
          userId,
          response.thumb_url,
          { content_type: THUMBNAIL_CONTENT_TYPE, size: null, updated_at: version },
          withPaths
        )
      : null,
    proxyStatus
      ? resolvedFile(
          userId,
          response.proxy_url ?? null,
          {
            content_type: proxyContentType(response.proxy_url ?? null),
            size: null,
            updated_at: version
          },
          withPaths
        ).then((file) => ({ ...file, status: proxyStatus }))
      : null
  ]);
  return { asset_id: assetId, original, proxy, thumbnail, error: null };
}

/**
 * A read that builds asset responses. Each project file in a response
 * reaches its project folder, so the folder is resolved once per request.
 */
const assetReadProcedure = protectedProcedure.use(({ next }) =>
  withProjectFolderCache(() => next())
);

export const assetsRouter = router({
  list: assetReadProcedure
    .input(listInput.extend({ search: z.string().optional() }))
    .output(listOutput)
    .query(async ({ ctx, input }) => {
      const backend = getServerAssetBackend(ctx.userId);
      const responseOptions = readResponseOptions(ctx);
      try {
        const page = await backend.list({
          userId: ctx.userId,
          parentId: input.parent_id,
          projectId: input.project_id,
          contentType: input.content_type,
          workflowId: input.workflow_id,
          nodeId: input.node_id,
          jobId: input.job_id,
          timelineId: input.timeline_id,
          favorite: input.favorite,
          search: input.search,
          cursor: input.cursor,
          pageSize: input.page_size
        });
        return {
          assets: await Promise.all(
            page.assets.map((asset) => toAssetResponse(asset, responseOptions))
          ),
          next: page.next
        };
      } catch (error) {
        rethrowAssetBackendTrpcError(error);
      }
    }),

  get: assetReadProcedure
    .input(getInput)
    .output(assetResponse)
    .query(async ({ ctx, input }) => {
      // Special case: synthetic "Home" folder for the user.
      if (input.id === ctx.userId) {
        return {
          id: ctx.userId,
          user_id: ctx.userId,
          workflow_id: null,
          parent_id: "",
          name: "Home",
          content_type: "folder",
          size: null,
          metadata: null,
          sketch_document_id: null,
          created_at: "",
          get_url: null,
          thumb_url: null,
          duration: null,
          node_id: null,
          job_id: null,
          timeline_id: null
        };
      }

      const backend = getServerAssetBackend(ctx.userId);
      let asset: AssetModel | null = null;
      try {
        asset = await backend.get({
          userId: ctx.userId,
          id: input.id,
          ...(input.project_id !== undefined && { projectId: input.project_id })
        });
      } catch (error) {
        rethrowAssetBackendTrpcError(error);
      }

      // Shared-document assets from another owner are resolved on multi-tenant
      // workspace servers (single-user daemon serves only its local owner).
      if (
        !asset &&
        backend.kind === "workspace" &&
        !parseProjectDirectoryId(input.id)
      ) {
        const options: { projectId?: string } = {};
        if (input.project_id !== undefined) options.projectId = input.project_id;
        asset = await getAsset(ctx.userId, input.id, options);
      }

      if (!asset) {
        throwApiError(
          ApiErrorCode.NOT_FOUND,
          parseProjectDirectoryId(input.id) ? "Folder not found" : "Asset not found"
        );
      }
      return toAssetResponse(asset, readResponseOptions(ctx));
    }),

  /**
   * Step 1 of a client-direct upload (cloud/object-storage `WorkspaceAssetBackend`).
   * `upload` comes back null on backends with no direct-upload concept (the
   * local file store); the client then falls back to `POST /api/assets`.
   */
  createUpload: protectedProcedure
    .input(createUploadInput)
    .output(createUploadOutput)
    .mutation(async ({ ctx, input }) => {
      if (input.project_id && input.project_id !== "default") {
        await requireOwnedProject(ctx.userId, input.project_id);
      }
      const adapter = getAssetAdapter();
      const max =
        adapter instanceof FileStorageAdapter
          ? getMaxLocalUploadBytes()
          : getMaxUploadBytes();
      if (input.size > max) {
        throwApiError(
          ApiErrorCode.INVALID_INPUT,
          `Upload exceeds maximum size: ${input.size} > ${max} bytes`
        );
      }

      const backend = getServerAssetBackend(ctx.userId);
      if (backend.kind !== "workspace" || !adapter.createUploadUrl) {
        return { asset_id: "", key: "", upload: null };
      }

      const contentType = normalizeAssetContentType(
        input.content_type,
        input.name
      );

      const asset = await Asset.create({
        user_id: ctx.userId,
        name: input.name,
        content_type: contentType,
        parent_id: input.parent_id || ctx.userId,
        workflow_id: input.workflow_id ?? null,
        node_id: input.node_id ?? null,
        job_id: input.job_id ?? null,
        timeline_id: input.timeline_id ?? null,
        metadata: {
          ...(input.metadata ?? {}),
          [PENDING_UPLOAD_METADATA_KEY]: createTimeOrderedUuid()
        },
        project_id: input.project_id ?? "default",
        size: null
      });

      const key = getAssetStorageKey(ctx.userId, asset.id, asset.content_type);
      const target = await adapter.createUploadUrl(key, {
        contentType
      });

      return {
        asset_id: asset.id,
        key,
        upload: target
          ? {
              url: target.url,
              method: target.method,
              headers: target.headers,
              expires_at: target.expiresAt
            }
          : null
      };
    }),

  /**
   * Step 2 of a client-direct upload (cloud/object-storage `WorkspaceAssetBackend`):
   * confirm what landed, move bytes into the project workspace, and drop the temp object.
   */
  finalizeUpload: protectedProcedure
    .input(finalizeUploadInput)
    .output(finalizeUploadOutput)
    .mutation(async ({ ctx, input }) => {
      const backend = getServerAssetBackend(ctx.userId);
      const adapter = getAssetAdapter();
      if (backend.kind !== "workspace" || !adapter.createUploadUrl) {
        throwApiError(
          ApiErrorCode.FORBIDDEN,
          "Direct upload finalization is not supported on this backend"
        );
      }

      const asset = await Asset.find(ctx.userId, input.asset_id);
      if (!asset) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Asset not found");
      }

      // Only rows explicitly created by `createUpload` may be finalized or
      // cleaned up as pending uploads (never ordinary metadata assets, `TS-12`).
      if (!isPendingDirectUpload(asset)) {
        throwApiError(
          ApiErrorCode.INVALID_INPUT,
          "Asset is not a pending direct upload"
        );
      }

      const key = getAssetStorageKey(
        asset.user_id,
        asset.id,
        asset.content_type
      );
      if (asset.workspace_path) return toAssetResponse(asset);
      const stat = await adapter.stat(adapter.uriForKey(key));
      if (!stat || stat.size === 0) {
        const kept = await removePendingUpload(asset);
        if (kept) return toAssetResponse(kept);
        throwApiError(ApiErrorCode.INVALID_INPUT, "No uploaded object found");
      }

      const max = getMaxUploadBytes();
      if (stat.size > max) {
        const kept = await removePendingUpload(asset, async () => {
          await adapter.delete(adapter.uriForKey(key));
        });
        if (kept) return toAssetResponse(kept);
        throwApiError(
          ApiErrorCode.INVALID_INPUT,
          `Upload exceeds maximum size: ${stat.size} > ${max} bytes`
        );
      }

      if (!(await asset.saveUploadSizeIf(stat.size))) {
        const current = await Asset.find(ctx.userId, asset.id);
        if (!current) throwApiError(ApiErrorCode.NOT_FOUND, "Asset not found");
        return toAssetResponse(current);
      }

      const uri = adapter.uriForKey(key);
      const cleanedMetadata: Record<string, unknown> = {
        ...(asset.metadata ?? {})
      };
      delete cleanedMetadata[PENDING_UPLOAD_METADATA_KEY];
      let finalized: AssetModel;
      try {
        const bytes = await adapter.retrieve(uri);
        if (!bytes) throw new Error("The uploaded object is not readable");
        finalized = await backend.save({
          existingAssetId: asset.id,
          projectId: asset.project_id,
          userId: asset.user_id,
          name: asset.name,
          contentType: asset.content_type,
          source: { kind: "bytes", bytes },
          directory: uploadDirectory(
            input.directory ??
              directoryOfParentId(asset.parent_id, asset.project_id)
          ),
          parentId: asset.parent_id,
          metadata:
            Object.keys(cleanedMetadata).length > 0 ? cleanedMetadata : null
        });
      } catch (error) {
        log.warn("upload kept under its storage key", {
          assetId: asset.id,
          error: error instanceof Error ? error.message : String(error)
        });
        await generateThumbnailForStoredAsset(
          asset.user_id,
          asset.id,
          asset.content_type
        );
        return toAssetResponse(asset);
      }
      try {
        await adapter.delete(uri);
      } catch (error) {
        log.warn("could not remove an upload moved into its project folder", {
          assetId: asset.id,
          error: error instanceof Error ? error.message : String(error)
        });
      }

      return toAssetResponse(finalized);
    }),

  /**
   * Whether the desktop app should reference large files in place, and from
   * what size. Plain browsers have no disk path and always upload.
   */
  externalImportConfig: protectedProcedure
    .output(externalImportConfigOutput)
    .query(async ({ ctx }) => ({
      enabled: externalAssetsAvailable(ctx.userId),
      threshold_bytes: await getExternalAssetThresholdBytes()
    })),

  /**
   * Create an asset that references a local file in place.
   */
  createExternal: protectedProcedure
    .input(createExternalInput)
    .output(createExternalOutput)
    .mutation(async ({ ctx, input }) => {
      const projectId = input.project_id ?? "default";
      if (projectId !== "default") {
        await requireOwnedProject(ctx.userId, projectId);
      }
      const backend = getServerAssetBackend(ctx.userId);
      try {
        const asset = await backend.createExternal({
          userId: ctx.userId,
          path: input.path,
          name: input.name,
          contentType: input.content_type,
          parentId: input.parent_id,
          projectId,
          workflowId: input.workflow_id ?? null
        });
        return toAssetResponse(asset);
      } catch (error) {
        rethrowAssetBackendTrpcError(error);
      }
    }),

  /**
   * Copy every linked file of a project into its `Imported/` directory and
   * point each row at its copy.
   */
  collect: protectedProcedure
    .input(collectInput)
    .output(collectOutput)
    .mutation(async ({ ctx, input, signal }) => {
      if (!(await Project.findOwned(ctx.userId, input.project_id))) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Project not found");
      }
      const backend = getServerAssetBackend(ctx.userId);
      try {
        const collectArgs: {
          userId: string;
          projectId: string;
          signal?: AbortSignal;
        } = {
          userId: ctx.userId,
          projectId: input.project_id
        };
        if (signal) {
          collectArgs.signal = signal;
        }
        return await backend.collectLinked(collectArgs);
      } catch (error) {
        rethrowAssetBackendTrpcError(error);
      }
    }),

  /**
   * Point an in-place or project-folder asset at another file while preserving its id.
   */
  relinkExternal: protectedProcedure
    .input(relinkExternalInput)
    .output(relinkExternalOutput)
    .mutation(async ({ ctx, input }) => {
      const backend = getServerAssetBackend(ctx.userId);
      try {
        const asset = await backend.relink({
          userId: ctx.userId,
          id: input.id,
          path: input.path
        });
        return toAssetResponse(asset, readResponseOptions(ctx));
      } catch (error) {
        rethrowAssetBackendTrpcError(error);
      }
    }),

  /**
   * Queue an all-intra preview proxy for a video asset and answer its state.
   */
  ensureProxy: protectedProcedure
    .input(ensureProxyInput)
    .output(ensureProxyOutput)
    .mutation(async ({ ctx, input }) => {
      const asset = await getServerAssetBackend(ctx.userId).get({
        userId: ctx.userId,
        id: input.id
      });
      if (!asset) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Asset not found");
      }
      if (!asset.content_type.startsWith("video/")) {
        throwApiError(ApiErrorCode.INVALID_INPUT, "Asset is not a video");
      }
      if (!videoProxiesAvailable()) {
        throwApiError(
          ApiErrorCode.FORBIDDEN,
          "Video proxies need the local file store and are disabled in production"
        );
      }
      const before = await videoProxyState(asset);
      if (before?.status !== "ready") {
        videoProxyQueue.clearFailure(asset.id);
        videoProxyQueue.enqueue({
          assetId: asset.id,
          userId: asset.user_id,
          force: true
        });
      }
      const response = await toAssetResponse(asset);
      return {
        status: response.proxy_status ?? "none",
        proxy_url: response.proxy_url ?? null
      };
    }),

  /**
   * Check whether a media asset has its stored thumbnail, enqueueing a
   * deduplicated background repair when missing.
   */
  ensureThumbnail: protectedProcedure
    .input(ensureThumbnailInput)
    .output(ensureThumbnailOutput)
    .mutation(async ({ ctx, input }) => {
      const asset = await getServerAssetBackend(ctx.userId).get({
        userId: ctx.userId,
        id: input.id
      });
      if (!asset) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Asset not found");
      }
      if (!assetHasRasterThumbnail(asset.content_type)) {
        throwApiError(
          ApiErrorCode.INVALID_INPUT,
          "Asset does not support thumbnails"
        );
      }
      const status = await ensureAssetThumbnail(asset);
      const response = await toAssetResponse(asset);
      return {
        status,
        thumb_url: status === "ready" ? response.thumb_url : null
      };
    }),

  /**
   * Store the thumbnail a client drew for a 3D model, which this process
   * cannot render. The asset row does not change and no update is published:
   * the client that drew the picture already shows it, and every other one
   * gets it with its next listing.
   */
  storeThumbnail: protectedProcedure
    .input(storeThumbnailInput)
    .output(storeThumbnailOutput)
    .mutation(async ({ ctx, input }) => {
      const asset = await getServerAssetBackend(ctx.userId).get({
        userId: ctx.userId,
        id: input.id
      });
      if (!asset) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Asset not found");
      }
      if (!assetThumbnailIsClientDrawn(asset.content_type)) {
        throwApiError(
          ApiErrorCode.INVALID_INPUT,
          "The server makes the thumbnail of this asset"
        );
      }
      assertUnchangedSince(asset, input.updated_at);
      const stored = await storeDrawnThumbnail(
        asset.user_id,
        asset.id,
        Buffer.from(input.image, "base64")
      );
      if (!stored) {
        throwApiError(ApiErrorCode.INVALID_INPUT, "The thumbnail is not a picture");
      }
      recordRepairedThumbnailVersion(asset.id);
      return { thumb_url: (await toAssetResponse(asset)).thumb_url };
    }),

  update: protectedProcedure
    .input(updateInput)
    .output(assetResponse)
    .mutation(async ({ ctx, input }) => {
      if (input.expected_metadata !== undefined && input.data != null) {
        throwApiError(
          ApiErrorCode.INVALID_INPUT,
          "Conditional metadata updates cannot replace asset data"
        );
      }
      const bytes = updateBytes(input);
      const backend = getServerAssetBackend(ctx.userId);
      let nextMetadata = input.metadata;
      if (
        bytes !== null &&
        nextMetadata === undefined &&
        isModel3dAssetPayload(input.content_type, bytes)
      ) {
        const current = await backend.get({
          userId: ctx.userId,
          id: input.id
        });
        nextMetadata = mergeModel3dSceneMetadata(current?.metadata, bytes);
      }
      try {
        const updated = await backend.update({
          userId: ctx.userId,
          id: input.id,
          ...(input.name !== undefined && { name: input.name }),
          ...(input.parent_id !== undefined && { parentId: input.parent_id }),
          ...(input.favorite !== undefined && { favorite: input.favorite }),
          ...(input.tags !== undefined && { tags: input.tags }),
          ...(nextMetadata !== undefined && { metadata: nextMetadata }),
          ...(input.expected_metadata !== undefined && {
            expectedMetadata: input.expected_metadata
          }),
          ...(input.expected_updated_at !== undefined && {
            expectedUpdatedAt: input.expected_updated_at
          }),
          ...(input.content_type !== undefined && {
            contentType: input.content_type
          }),
          ...(input.sketch_document_id !== undefined && {
            sketchDocumentId: input.sketch_document_id
          }),
          ...(input.timeline_id !== undefined && {
            timelineId: input.timeline_id
          }),
          ...(input.size !== undefined && { size: input.size }),
          ...(bytes !== null && { source: { kind: "bytes", bytes } })
        });
        return toAssetResponse(updated, readResponseOptions(ctx));
      } catch (error) {
        rethrowAssetBackendTrpcError(error);
      }
    }),

  /**
   * Copy an asset of another project (such as Personal) into a project's `Imported/` directory.
   */
  copyToProject: protectedProcedure
    .input(copyToProjectInput)
    .output(copyToProjectOutput)
    .mutation(async ({ ctx, input }) => {
      if (input.project_id !== "default") {
        await requireOwnedProject(ctx.userId, input.project_id);
      }
      const backend = getServerAssetBackend(ctx.userId);
      try {
        const { asset, copied } = await backend.copyToProject({
          userId: ctx.userId,
          assetId: input.asset_id,
          projectId: input.project_id
        });
        return { asset: await toAssetResponse(asset), copied };
      } catch (error) {
        rethrowAssetBackendTrpcError(error);
      }
    }),

  delete: protectedProcedure
    .input(deleteInput)
    .output(deleteOutput)
    .mutation(async ({ ctx, input }) => {
      const backend = getServerAssetBackend(ctx.userId);
      try {
        return await backend.delete({
          userId: ctx.userId,
          id: input.id,
          ...(input.clearUndoReferences !== undefined && {
            clearUndoReferences: input.clearUndoReferences
          })
        });
      } catch (error) {
        rethrowAssetBackendTrpcError(error);
      }
    }),

  recursive: assetReadProcedure
    .input(recursiveInput)
    .output(recursiveOutput)
    .query(async ({ ctx, input }) => {
      const backend = getServerAssetBackend(ctx.userId);
      const options = readResponseOptions(ctx);
      try {
        const tree = await backend.listRecursive({
          userId: ctx.userId,
          id: input.id,
          projectId: input.project_id,
          cursor: input.cursor,
          pageSize: input.page_size
        });
        const response: {
          assets: Awaited<ReturnType<typeof toAssetResponse>>[];
          next?: string | null;
        } = {
          assets: await Promise.all(
            tree.assets.map((asset) => toAssetResponse(asset, options))
          )
        };
        if (input.page_size !== undefined) {
          response.next = tree.next ?? null;
        }
        return response;
      } catch (error) {
        rethrowAssetBackendTrpcError(error);
      }
    }),

  search: assetReadProcedure
    .input(searchInput)
    .output(searchOutput)
    .query(async ({ ctx, input }) => {
      const options: AssetSearchOptions = { limit: input.page_size };
      if (input.content_type) options.contentType = input.content_type;
      if (input.project_id !== undefined) {
        if (input.project_id === `personal:${ctx.userId}`) {
          await Project.preparePersonal(ctx.userId);
        }
        options.projectId = input.project_id;
      }
      if (input.workflow_id) options.workflowId = input.workflow_id;
      if (input.kind) options.kinds = [input.kind];
      if (input.cursor) options.cursor = input.cursor;
      const filter: NonNullable<AssetSearchOptions["filter"]> = {};
      if (input.favorite !== undefined) filter.favorite = input.favorite;
      if (input.tags?.length) filter.tags = input.tags;
      if (input.model) filter.model = input.model;
      if (input.created_after) filter.createdAfter = input.created_after;
      if (input.created_before) filter.createdBefore = input.created_before;
      if (Object.keys(filter).length > 0) options.filter = filter;
      const result = await searchAssets(ctx.userId, input.query, options);
      return {
        assets: await Promise.all(
          result.assets.map(async (asset) => ({
            ...(await toAssetResponse(asset)),
            folder_path: result.folderPaths.get(asset.id) ?? null,
            match: result.hits.get(asset.id)?.matches[0] ?? null
          }))
        ),
        next_cursor: result.nextCursor,
        total_count: result.total,
        is_global_search: input.workflow_id === undefined
      };
    }),

  /**
   * The original, proxy and thumbnail of each asset, with size, content type,
   * `updated_at` and URL, for a native client that resolves a document's media
   * before it plays.
   */
  resolve: assetReadProcedure
    .input(resolveInput)
    .output(resolveOutput)
    .query(async ({ ctx, input }) => {
      const withPaths = externalAssetsAvailable(ctx.userId);
      const backend = getServerAssetBackend(ctx.userId);
      const batch =
        backend.kind === "workspace"
          ? await getAssets(ctx.userId, input.asset_ids)
          : await backend.getMany({ userId: ctx.userId, ids: input.asset_ids });
      const byId = new Map(batch.map((asset) => [asset.id, asset]));
      const assets = await Promise.all(
        input.asset_ids.map(async (assetId): Promise<ResolvedAsset> => {
          let asset: AssetModel | null | undefined = byId.get(assetId);
          if (!asset) {
            try {
              asset = await backend.get({ userId: ctx.userId, id: assetId });
              if (!asset && backend.kind === "workspace") {
                asset = await getAsset(ctx.userId, assetId);
              }
            } catch (error) {
              if (!(error instanceof AmbiguousResourceIdError)) throw error;
              return {
                asset_id: assetId,
                original: null,
                proxy: null,
                thumbnail: null,
                error: { code: "INVALID_INPUT", message: "Asset id is ambiguous" }
              };
            }
          }
          if (!asset) {
            return {
              asset_id: assetId,
              original: null,
              proxy: null,
              thumbnail: null,
              error: { code: "NOT_FOUND", message: "Asset not found" }
            };
          }
          return resolveAsset(ctx.userId, assetId, asset, withPaths);
        })
      );
      return { assets };
    })
});
