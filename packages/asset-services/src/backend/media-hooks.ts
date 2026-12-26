/**
 * Shared derived-media decorator over `AssetBackend` (D2).
 *
 * Keeps duration probing (`probeAssetDurationSeconds`), thumbnail generation
 * and invalidation (`thumbnail.ts`), and host proxy / thumbnail-repair hooks
 * in one wrapper above both `WorkspaceAssetBackend` and `DaemonAssetBackend`.
 */
import { open } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import { createLogger } from "@nodetool-ai/config";
import type { Asset } from "@nodetool-ai/models";
import { isString, parseProjectDirectoryId } from "@nodetool-ai/protocol";
import { isTimedMedia, probeAssetDurationSeconds } from "../asset-duration.js";
import { normalizeAssetContentType } from "../asset-paths.js";
import { requireProjectFolder } from "../project-asset-file.js";
import {
  THUMBNAIL_SOURCE_MAX_BYTES,
  assetHasRasterThumbnail,
  generateThumbnailForStoredAsset,
  refreshAssetThumbnail,
  storeAssetThumbnail,
  type ThumbnailSource
} from "../thumbnail.js";
import type {
  AssetBackend,
  AssetBytesSource,
  AssetMediaHooks,
  CommitStagedAssetInput,
  CreateExternalAssetInput,
  SaveAssetInput,
  UpdateAssetInput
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

async function writeStreamToPath(
  targetPath: string,
  stream: AsyncIterable<Uint8Array>,
  signal?: AbortSignal
): Promise<void> {
  signal?.throwIfAborted();
  const iterator = stream[Symbol.asyncIterator]();
  const handle = await open(targetPath, "w");
  try {
    for (;;) {
      const step = await nextChunkWithAbort(iterator, signal);
      if (step.done) {
        break;
      }
      if (step.value.byteLength > 0) {
        await handle.write(step.value);
      }
    }
    signal?.throwIfAborted();
  } finally {
    await handle.close();
  }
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

async function probeRelinkDuration(
  probe: NonNullable<AssetMediaHooks["probeDuration"]>,
  userId: string,
  asset: Asset,
  targetPath: string
): Promise<number | null> {
  if (isAbsolute(targetPath)) {
    return probe(asset.content_type, { path: targetPath });
  }
  if (!asset.workspace_path) {
    return null;
  }
  try {
    const { workspace } = await requireProjectFolder(asset.project_id, userId);
    const key = workspace.key(targetPath);
    if (workspace.localDir) {
      try {
        return await probe(asset.content_type, {
          path: await workspace.materialize(key)
        });
      } finally {
        await workspace.cleanupScratch?.();
      }
    }
    const bytes = await workspace.read(key);
    return bytes ? probe(asset.content_type, { bytes }) : null;
  } catch {
    // Let the underlying backend report path validation or folder errors.
    return null;
  }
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
    await hooks.cancelThumbnailRepair?.(asset.id);

    const contentType = isString(asset.content_type) ? asset.content_type : "";
    const hasRaster = contentType ? assetHasRasterThumbnail(contentType) : false;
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
        await refreshAssetThumbnail(userId, asset.id, asset.content_type, null);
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

    if (contentType.startsWith("video/")) {
      await hooks.onVideoWritten?.(asset);
    }
  }

  return {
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
      const assets = await backend.getMany({ userId: args.userId, ids: allIds });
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
            (isUpdated || current.duration === null || current.duration === undefined)
          ) {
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
                current = await backend
                  .update({
                    userId: args.userId,
                    id: current.id,
                    duration: probed
                  })
                  .catch(() => current);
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
      if (input.id !== undefined) {
        const existing = await backend.get({
          userId: input.userId,
          id: input.id
        });
        if (existing) {
          if (input.source?.kind === "stream") {
            await input.source.stream[Symbol.asyncIterator]().return?.();
          }
          return existing;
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
          return asset;
        }
        let duration: number | null;
        let commitSource: AssetBytesSource | undefined;
        try {
          if (staged.stagingPath) {
            await writeStreamToPath(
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
        } catch (error) {
          await backend
            .discardStaged({ userId: input.userId, handle: staged.handle })
            .catch(() => undefined);
          throw error;
        }
        const { asset, replayed } = await backend.commitStaged({
          userId: input.userId,
          handle: staged.handle,
          source: commitSource,
          parentId: input.parentId,
          provenance: input.provenance,
          metadata: input.metadata,
          duration
        });
        if (!replayed) {
          await runPostWrite({
            userId: input.userId,
            asset,
            source: commitSource,
            invalidateExistingThumbnail: input.path !== undefined
          });
        }
        return asset;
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

      const asset = await backend.save(effectiveInput);
      if (effectiveInput.source) {
        await runPostWrite({
          userId: input.userId,
          asset,
          source: effectiveInput.source,
          invalidateExistingThumbnail:
            input.path !== undefined || input.existingAssetId !== undefined
        });
      }
      return asset;
    },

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
      const result = await backend.commitStaged(effectiveInput);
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
      const contentType = normalizeAssetContentType(
        input.contentType ?? "",
        input.name ?? basename(input.path)
      );
      let effectiveInput = input;
      if (input.duration === undefined && isTimedMedia(contentType)) {
        const duration = await probe(contentType, { path: input.path });
        effectiveInput = { ...input, duration };
      }
      const asset = await backend.createExternal(effectiveInput);
      await runPostWrite({
        userId: input.userId,
        asset,
        source: { kind: "file", localPath: input.path },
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
      let effectiveArgs = args;
      if (args.duration === undefined) {
        const existing = await backend
          .get({ userId: args.userId, id: args.id })
          .catch(() => null);
        if (existing && isTimedMedia(existing.content_type)) {
          const duration = await probeRelinkDuration(
            probe,
            args.userId,
            existing,
            args.path
          );
          effectiveArgs = { ...args, duration };
        }
      }
      const asset = await backend.relink(effectiveArgs);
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
    }): Promise<{ deleted_asset_ids: string[] }> {
      const assetIds = await collectDeleteIds(backend, args.userId, args.id);
      if (assetIds.length > 0) {
        await hooks.onBeforeDelete?.(assetIds);
      }
      return backend.delete(args);
    }
  };
}
