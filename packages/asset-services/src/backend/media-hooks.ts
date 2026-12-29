/**
 * Shared derived-media decorator over `AssetBackend` (D2).
 *
 * Keeps duration probing (`probeAssetDurationSeconds`), thumbnail generation
 * and invalidation (`thumbnail.ts`), and host proxy / thumbnail-repair hooks
 * in one wrapper above both `WorkspaceAssetBackend` and `DaemonAssetBackend`.
 */
import { createLogger } from "@nodetool-ai/config";
import type { Asset } from "@nodetool-ai/models";
import { isString, parseProjectDirectoryId } from "@nodetool-ai/protocol";
import { isTimedMedia, probeAssetDurationSeconds } from "../asset-duration.js";
import { normalizeAssetContentType } from "../asset-paths.js";
import {
  THUMBNAIL_SOURCE_MAX_BYTES,
  assetHasRasterThumbnail,
  generateThumbnailForStoredAsset,
  refreshAssetThumbnail,
  storeAssetThumbnail,
  type ThumbnailSource
} from "../thumbnail.js";
import { writeStreamToSafeStagingFile } from "./safe-staging.js";
import {
  AssetConflictError,
  AssetUnavailableError,
  type AssetBackend,
  type AssetBytesSource,
  type AssetMediaHooks,
  type CommitStagedAssetInput,
  type CreateExternalAssetInput,
  type SaveAssetInput,
  type UpdateAssetInput
} from "./types.js";

const log = createLogger("nodetool.asset-services.media-hooks");

async function nextChunkWithAbort(
  iterator: AsyncIterator<Uint8Array>,
  signal?: AbortSignal
): Promise<IteratorResult<Uint8Array>> {
  if (!signal) {
    return iterator.next();
  }
  signal.throwIfAborted();
  let onAbort: (() => void) | null = null;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([iterator.next(), abortPromise]);
  } catch (error) {
    await iterator.return?.().catch(() => undefined);
    throw error;
  } finally {
    if (onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

async function collectStream(
  stream: AsyncIterable<Uint8Array>,
  signal?: AbortSignal
): Promise<Uint8Array> {
  signal?.throwIfAborted();
  const iterator = stream[Symbol.asyncIterator]();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const step = await nextChunkWithAbort(iterator, signal);
    if (step.done) {
      break;
    }
    if (step.value.byteLength > 0) {
      chunks.push(step.value);
      total += step.value.byteLength;
    }
  }
  signal?.throwIfAborted();
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function isUnknownOutcomeError(cause: unknown): boolean {
  return (
    cause instanceof AssetUnavailableError &&
    cause.details?.["outcomeUnknown"] === true
  );
}

async function resolveThumbnailSource(
  backend: AssetBackend,
  userId: string,
  asset: Asset,
  source?: AssetBytesSource | null
): Promise<ThumbnailSource | null> {
  if (source?.kind === "bytes") {
    return { bytes: source.bytes };
  }
  if (source?.kind === "file") {
    return { path: source.localPath };
  }
  const local = await backend
    .localPath({ userId, id: asset.id, includeExternal: true })
    .catch(() => null);
  if (local) {
    return { path: local };
  }
  const read = await backend
    .readBytes({ userId, id: asset.id })
    .catch(() => null);
  if (read && read.bytes.byteLength <= THUMBNAIL_SOURCE_MAX_BYTES) {
    return { bytes: read.bytes };
  }
  return null;
}

async function probeAuthorizedAssetDuration(
  backend: AssetBackend,
  probe: NonNullable<AssetMediaHooks["probeDuration"]>,
  userId: string,
  asset: Asset
): Promise<number | null> {
  const local = await backend
    .localPath({ userId, id: asset.id, includeExternal: true })
    .catch(() => null);
  if (local) {
    return probe(asset.content_type, { path: local }).catch(() => null);
  }
  const read = await backend
    .readBytes({ userId, id: asset.id })
    .catch(() => null);
  if (read) {
    return probe(asset.content_type, { bytes: read.bytes }).catch(() => null);
  }
  return null;
}

async function collectDeleteIds(
  backend: AssetBackend,
  userId: string,
  id: string
): Promise<string[]> {
  if (parseProjectDirectoryId(id)) {
    try {
      const tree = await backend.listRecursive({ userId, id });
      return tree.assets
        .filter((asset) => asset.content_type !== "folder")
        .map((asset) => asset.id);
    } catch {
      return [];
    }
  }
  const target = await backend.get({ userId, id }).catch(() => null);
  if (!target) {
    return [id];
  }
  if (target.content_type === "folder") {
    try {
      const tree = await backend.listRecursive({
        userId,
        id: target.id,
        projectId: target.project_id
      });
      const ids = tree.assets
        .filter((asset) => asset.content_type !== "folder")
        .map((asset) => asset.id);
      return [...ids, target.id];
    } catch {
      return [target.id];
    }
  }
  return [target.id];
}

/**
 * Wrap `backend` with shared duration probing, thumbnail generation /
 * invalidation, video proxy notification, and pre-delete job cancellation (D2).
 */
export function withAssetMediaHooks(
  backend: AssetBackend,
  hooks: AssetMediaHooks = {}
): AssetBackend {
  const probe = hooks.probeDuration ?? probeAssetDurationSeconds;

  async function runPostWrite(args: {
    userId: string;
    asset: Asset;
    source?: AssetBytesSource | null;
    invalidateExistingThumbnail: boolean;
  }): Promise<void> {
    const { userId, asset, source, invalidateExistingThumbnail } = args;
    try {
      await hooks.cancelThumbnailRepair?.(asset.id);
    } catch (error) {
      log.warn("Post-commit cancelThumbnailRepair hook failed", {
        assetId: asset.id,
        error: error instanceof Error ? error.message : String(error)
      });
    }

    const contentType = isString(asset.content_type) ? asset.content_type : "";
    const hasRaster = contentType ? assetHasRasterThumbnail(contentType) : false;
    try {
      if (invalidateExistingThumbnail) {
        const thumbSource = hasRaster
          ? await resolveThumbnailSource(backend, userId, asset, source)
          : null;
        if (hooks.refreshThumbnail) {
          await hooks.refreshThumbnail(
            userId,
            asset.id,
            asset.content_type,
            thumbSource
          );
        } else if (hooks.storeThumbnail) {
          await refreshAssetThumbnail(
            userId,
            asset.id,
            asset.content_type,
            null
          );
          if (thumbSource) {
            await hooks.storeThumbnail(
              userId,
              asset.id,
              asset.content_type,
              thumbSource
            );
          }
        } else {
          await refreshAssetThumbnail(
            userId,
            asset.id,
            asset.content_type,
            thumbSource
          );
        }
      } else if (hasRaster) {
        const thumbSource = await resolveThumbnailSource(
          backend,
          userId,
          asset,
          source
        );
        if (hooks.storeThumbnail && thumbSource) {
          await hooks.storeThumbnail(
            userId,
            asset.id,
            asset.content_type,
            thumbSource
          );
        } else if (thumbSource) {
          await storeAssetThumbnail(
            userId,
            asset.id,
            asset.content_type,
            thumbSource
          );
        } else if (hooks.generateThumbnailForStored) {
          await hooks.generateThumbnailForStored(
            userId,
            asset.id,
            asset.content_type
          );
        } else {
          await generateThumbnailForStoredAsset(
            userId,
            asset.id,
            asset.content_type
          );
        }
      }
    } catch (error) {
      log.warn("Post-commit thumbnail hook failed", {
        assetId: asset.id,
        error: error instanceof Error ? error.message : String(error)
      });
    }

    if (contentType.startsWith("video/")) {
      try {
        await hooks.onVideoWritten?.(asset);
      } catch (error) {
        log.warn("Post-commit onVideoWritten hook failed", {
          assetId: asset.id,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }
  }

  async function saveDetailedInternal(
    input: SaveAssetInput
  ): Promise<{ asset: Asset; replayed: boolean }> {
    if (input.id !== undefined) {
      const existing = await backend.get({
        userId: input.userId,
        id: input.id
      });
      if (existing) {
        if (input.source?.kind === "stream") {
          await input.source.stream[Symbol.asyncIterator]().return?.();
        }
        return { asset: existing, replayed: true };
      }
    }
    const normalizedType = normalizeAssetContentType(
      input.contentType,
      input.name
    );
    const needsProbe =
      input.source != null &&
      input.duration === undefined &&
      isTimedMedia(normalizedType);

    // Stream timed media through stage -> probe -> commit so duration is
    // persisted atomically on the row without buffering large local files.
    if (needsProbe && input.source?.kind === "stream" && !input.existingAssetId) {
      const staged = await backend.stage({
        userId: input.userId,
        projectId: input.projectId,
        name: input.name,
        contentType: normalizedType,
        directory: input.directory,
        path: input.path,
        assetId: input.id
      });
      if (staged.replayed) {
        await input.source.stream[Symbol.asyncIterator]().return?.();
        const { asset } = await backend.commitStaged({
          userId: input.userId,
          handle: staged.handle
        });
        return { asset, replayed: true };
      }

      let commitSource: AssetBytesSource | undefined;
      let committedResult: { asset: Asset; replayed: boolean };
      // Single lifetime guard covering staging write, probe, onStaged, AND commitStaged (TS-25).
      try {
        let duration: number | null;
        if (staged.stagingPath) {
          await writeStreamToSafeStagingFile(
            staged.stagingPath,
            input.source.stream,
            input.source.signal
          );
          duration = await probe(normalizedType, {
            path: staged.stagingPath
          });
        } else {
          const bytes = await collectStream(
            input.source.stream,
            input.source.signal
          );
          duration = await probe(normalizedType, { bytes });
          commitSource = { kind: "bytes", bytes };
        }
        await input.onStaged?.(staged);
        committedResult = await backend.commitStaged({
          userId: input.userId,
          handle: staged.handle,
          source: commitSource,
          parentId: input.parentId,
          provenance: input.provenance,
          metadata: input.metadata,
          duration
        });
      } catch (error) {
        if (!isUnknownOutcomeError(error)) {
          await backend
            .discardStaged({ userId: input.userId, handle: staged.handle })
            .catch(() => undefined);
        }
        throw error;
      }

      if (!committedResult.replayed) {
        await runPostWrite({
          userId: input.userId,
          asset: committedResult.asset,
          source: commitSource,
          invalidateExistingThumbnail: input.path !== undefined
        });
      }
      return committedResult;
    }

    let effectiveInput = input;
    if (needsProbe && input.source) {
      if (input.source.kind === "bytes") {
        const duration = await probe(normalizedType, {
          bytes: input.source.bytes
        });
        effectiveInput = { ...input, duration };
      } else if (input.source.kind === "file") {
        const duration = await probe(normalizedType, {
          path: input.source.localPath
        });
        effectiveInput = { ...input, duration };
      } else {
        const bytes = await collectStream(
          input.source.stream,
          input.source.signal
        );
        const duration = await probe(normalizedType, { bytes });
        effectiveInput = {
          ...input,
          source: { kind: "bytes", bytes },
          duration
        };
      }
    }

    const result = backend.saveDetailed
      ? await backend.saveDetailed(effectiveInput)
      : { asset: await backend.save(effectiveInput), replayed: false };
    if (effectiveInput.source && !result.replayed) {
      await runPostWrite({
        userId: input.userId,
        asset: result.asset,
        source: effectiveInput.source,
        invalidateExistingThumbnail:
          input.path !== undefined || input.existingAssetId !== undefined
      });
    }
    return result;
  }

  const decorated: AssetBackend = {
    kind: backend.kind,
    textDocuments: backend.textDocuments,

    get: (args) => backend.get(args),
    getMany: (args) => backend.getMany(args),
    list: (args) => backend.list(args),
    listRecursive: (args) => backend.listRecursive(args),
    findByWorkspacePath: (args) => backend.findByWorkspacePath(args),
    localPath: (args) => backend.localPath(args),
    readBytes: (args) => backend.readBytes(args),
    stage: (input) => backend.stage(input),
    discardStaged: (args) => backend.discardStaged(args),
    createFolder: (args) => backend.createFolder(args),
    collectLinked: (args) => backend.collectLinked(args),
    async copyToProject(args) {
      const result = await backend.copyToProject(args);
      if (result.copied) {
        await runPostWrite({
          userId: args.userId,
          asset: result.asset,
          source: null,
          invalidateExistingThumbnail: false
        });
      }
      return result;
    },
    moveToProject: (args) => backend.moveToProject(args),
    async rescan(args) {
      const result = await backend.rescan(args);
      const createdIds = result.createdAssetIds ?? [];
      const updatedIds = result.updatedAssetIds ?? [];
      if (createdIds.length === 0 && updatedIds.length === 0) {
        return result;
      }
      const updatedSet = new Set(updatedIds);
      const allIds = [...new Set([...createdIds, ...updatedIds])];
      const POST_RECONCILE_BATCH_SIZE = 200;
      const assets: Asset[] = [];
      for (let i = 0; i < allIds.length; i += POST_RECONCILE_BATCH_SIZE) {
        const batchIds = allIds.slice(i, i + POST_RECONCILE_BATCH_SIZE);
        try {
          const batch = await backend.getMany({
            userId: args.userId,
            ids: batchIds
          });
          assets.push(...batch);
        } catch (error) {
          log.warn("Post-reconcile getMany batch failed", {
            batchSize: batchIds.length,
            error: error instanceof Error ? error.message : String(error)
          });
        }
      }
      for (const asset of assets) {
        const isUpdated = updatedSet.has(asset.id);
        let current = asset;
        try {
          const contentType = isString(current.content_type)
            ? current.content_type
            : "";
          if (
            contentType &&
            isTimedMedia(contentType) &&
            (isUpdated ||
              current.duration === null ||
              current.duration === undefined)
          ) {
            const expectedUpdatedAt = current.updated_at;
            const local = await backend
              .localPath({
                userId: args.userId,
                id: current.id,
                includeExternal: true
              })
              .catch(() => null);
            if (local) {
              const probed = await probe(contentType, { path: local }).catch(
                () => null
              );
              if (probed !== null && probed !== current.duration) {
                try {
                  current = await backend.update({
                    userId: args.userId,
                    id: current.id,
                    duration: probed,
                    expectedUpdatedAt
                  });
                } catch (updateError) {
                  if (updateError instanceof AssetConflictError) {
                    // Asset changed while probing; treat this probe as stale (`TS-27`).
                    const fresh = await backend
                      .get({ userId: args.userId, id: current.id })
                      .catch(() => null);
                    if (fresh) {
                      current = fresh;
                    }
                  } else {
                    log.warn("Post-reconcile duration update failed", {
                      assetId: current.id,
                      error:
                        updateError instanceof Error
                          ? updateError.message
                          : String(updateError)
                    });
                  }
                }
              }
            }
          }
          await runPostWrite({
            userId: args.userId,
            asset: current,
            source: null,
            invalidateExistingThumbnail: isUpdated
          });
        } catch (error) {
          log.warn("Post-reconcile media hook failed", {
            assetId: asset.id,
            error: error instanceof Error ? error.message : String(error)
          });
        }
      }
      return result;
    },

    async save(input: SaveAssetInput): Promise<Asset> {
      const { asset } = await saveDetailedInternal(input);
      return asset;
    },

    saveDetailed: saveDetailedInternal,

    async commitStaged(
      input: CommitStagedAssetInput
    ): Promise<{ asset: Asset; replayed: boolean }> {
      let effectiveInput = input;
      if (
        input.duration === undefined &&
        input.source &&
        input.contentType &&
        isTimedMedia(input.contentType)
      ) {
        if (input.source.kind === "bytes") {
          const duration = await probe(input.contentType, {
            bytes: input.source.bytes
          });
          effectiveInput = { ...input, duration };
        } else if (input.source.kind === "file") {
          const duration = await probe(input.contentType, {
            path: input.source.localPath
          });
          effectiveInput = { ...input, duration };
        }
      }
      let committedNotified = false;
      const wrappedInput: CommitStagedAssetInput = {
        ...effectiveInput,
        onCommitted: (committed) => {
          committedNotified = true;
          input.onCommitted?.(committed);
        }
      };
      const result = await backend.commitStaged(wrappedInput);
      if (!committedNotified) {
        input.onCommitted?.(result);
      }
      if (!result.replayed) {
        await runPostWrite({
          userId: input.userId,
          asset: result.asset,
          source: effectiveInput.source,
          invalidateExistingThumbnail: true
        });
      }
      return result;
    },

    async update(input: UpdateAssetInput): Promise<Asset> {
      if (!input.source) {
        return backend.update(input);
      }

      let effectiveInput = input;
      if (input.duration === undefined) {
        let contentType = input.contentType
          ? normalizeAssetContentType(input.contentType, input.name)
          : undefined;
        if (!contentType) {
          const existing = await backend
            .get({ userId: input.userId, id: input.id })
            .catch(() => null);
          contentType = existing?.content_type;
        }
        if (contentType && isTimedMedia(contentType)) {
          if (input.source.kind === "bytes") {
            const duration = await probe(contentType, {
              bytes: input.source.bytes
            });
            effectiveInput = { ...input, duration };
          } else if (input.source.kind === "file") {
            const duration = await probe(contentType, {
              path: input.source.localPath
            });
            effectiveInput = { ...input, duration };
          } else {
            const bytes = await collectStream(
              input.source.stream,
              input.source.signal
            );
            const duration = await probe(contentType, { bytes });
            effectiveInput = {
              ...input,
              source: { kind: "bytes", bytes },
              duration
            };
          }
        }
      }

      const asset = await backend.update(effectiveInput);
      await runPostWrite({
        userId: input.userId,
        asset,
        source: effectiveInput.source,
        invalidateExistingThumbnail: true
      });
      return asset;
    },

    async createExternal(input: CreateExternalAssetInput): Promise<Asset> {
      // Authorize and canonicalize via the backend FIRST before any host media
      // probing or thumbnail generation (`TS-3`).
      let asset = await backend.createExternal(input);
      const authorizedPath =
        (await backend
          .localPath({
            userId: input.userId,
            id: asset.id,
            includeExternal: true
          })
          .catch(() => null)) ?? asset.external_path;

      if (
        input.duration === undefined &&
        isTimedMedia(asset.content_type) &&
        (asset.duration === null || asset.duration === undefined) &&
        authorizedPath
      ) {
        const expectedUpdatedAt = asset.updated_at;
        const duration = await probe(asset.content_type, {
          path: authorizedPath
        }).catch(() => null);
        if (duration !== null) {
          try {
            asset = await backend.update({
              userId: input.userId,
              id: asset.id,
              duration,
              expectedUpdatedAt
            });
          } catch (error) {
            log.warn("Post-createExternal duration update failed", {
              assetId: asset.id,
              error: error instanceof Error ? error.message : String(error)
            });
          }
        }
      }
      await runPostWrite({
        userId: input.userId,
        asset,
        source: authorizedPath
          ? { kind: "file", localPath: authorizedPath }
          : null,
        invalidateExistingThumbnail: false
      });
      return asset;
    },

    async relink(args: {
      userId: string;
      id: string;
      path: string;
      duration?: number | null;
    }): Promise<Asset> {
      // Authorize and canonicalize via the backend FIRST before probing (`TS-3`).
      let asset = await backend.relink(args);
      if (args.duration === undefined) {
        const expectedUpdatedAt = asset.updated_at;
        const duration = isTimedMedia(asset.content_type)
          ? await probeAuthorizedAssetDuration(
              backend,
              probe,
              args.userId,
              asset
            )
          : null;
        if (duration !== (asset.duration ?? null)) {
          try {
            asset = await backend.update({
              userId: args.userId,
              id: asset.id,
              duration,
              expectedUpdatedAt
            });
          } catch (error) {
            log.warn("Post-relink duration update failed", {
              assetId: asset.id,
              error: error instanceof Error ? error.message : String(error)
            });
          }
        }
      }
      await runPostWrite({
        userId: args.userId,
        asset,
        source: null,
        invalidateExistingThumbnail: true
      });
      return asset;
    },

    async delete(args: {
      userId: string;
      id: string;
      force?: boolean;
      clearUndoReferences?: boolean;
    }): Promise<{ deleted_asset_ids: string[] }> {
      const assetIds = await collectDeleteIds(backend, args.userId, args.id);
      if (assetIds.length > 0) {
        await hooks.onBeforeDelete?.(assetIds);
      }
      return backend.delete(args);
    }
  };

  if (backend.adoptWorkspaceFile) {
    const adopt = backend.adoptWorkspaceFile;
    decorated.adoptWorkspaceFile = (args) => adopt.call(backend, args);
  }
  return decorated;
}
