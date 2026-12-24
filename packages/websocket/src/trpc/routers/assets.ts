/**
 * Assets router — migrated from REST `/api/assets*` (JSON operations only).
 *
 * Multipart uploads and binary responses (thumbnails, package asset file
 * downloads) stay on REST in the shrunken `routes/assets.ts` plugin.
 *
 * Ported verbatim from the legacy http-api.ts handlers. Cascading folder
 * delete is preserved; home-folder default for `list` with no filters is
 * preserved; recursive folder listing is preserved.
 */

import { Buffer } from "node:buffer";
import { TRPCError } from "@trpc/server";
import { codeOf } from "@nodetool-ai/daemon-store";
import { z } from "zod";
import { realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, relative, sep } from "node:path";
import { AmbiguousResourceIdError, Asset, Project } from "@nodetool-ai/models";
import type { Asset as AssetModel } from "@nodetool-ai/models";
import { createLogger } from "@nodetool-ai/config";
import { searchAssets, type AssetSearchOptions } from "@nodetool-ai/search-services";

const log = createLogger("nodetool.assets");
import {
  assetKeyCandidates,
  FileStorageAdapter,
  getMaxLocalUploadBytes,
  getMaxUploadBytes,
  UploadTooLargeError
} from "@nodetool-ai/storage";
import {
  getAssetFileName,
  getAssetStorageKey,
  normalizeAssetContentType,
  assetFileNameCandidates
} from "@nodetool-ai/asset-services/asset-paths";
import { getAssetAdapter } from "@nodetool-ai/asset-services/storage";
import {
  directoryFolderResponse,
  toAssetResponse,
  type AssetResponseOptions
} from "../../lib/asset-response.js";
import { probeAssetDurationSeconds } from "@nodetool-ai/asset-services/asset-duration";
import {
  externalAssetsAvailable,
  getExternalAssetThresholdBytes
} from "../../lib/external-assets.js";
import { EXTERNAL_FINGERPRINT_KEYS } from "@nodetool-ai/asset-services/external-asset-lookup";
import {
  ProjectDirectoryError,
  listProjectDirectories,
  listProjectDirectory,
  listProjectDirectoryTree,
  loadProjectDirectoryIndex,
  moveProjectDirectory,
  removeEmptyProjectDirectory,
  type ProjectDirectoryIndex
} from "@nodetool-ai/asset-services/project-asset-directories";
import {
  ProjectDirectoryResolver,
  directoryFolderId,
  directoryName,
  directoryOfParentId,
  folderNameAsDirectory,
  isSystemEntityMetadata,
  isWithinDirectory,
  joinDirectory,
  listsByDirectory,
  parentDirectory,
  parseProjectDirectoryId,
  normalizeSearchTags,
  PROJECT_DIRECTORY_ID_PREFIX,
  type ProjectDirectoryRef
} from "@nodetool-ai/protocol";
import {
  COLLECT_PATH_KEY,
  collectLinkedAssets,
  ProjectAssetRelinkError,
  moveProjectAssetToDirectory,
  relinkProjectAsset,
  renameProjectAssetFile,
  replaceProjectAssetBytes,
  saveProjectAsset,
  uploadDirectory,
  withLockedAssetRow,
  withProjectFolderLock,
  type FolderLockHold,
  type ProjectAssetFileChange,
  type ProjectAssetRelinkSource
} from "@nodetool-ai/asset-services/project-asset";
import {
  ProjectFolderUnavailableError,
  WORKSPACE_SERVER_KEYS,
  keepFingerprint,
  requireProjectAssetFile,
  requireProjectFolder
} from "@nodetool-ai/asset-services/project-asset-file";
import {
  AssetCopyError,
  COPY_SOURCE_KEYS,
  copyAssetToProject
} from "@nodetool-ai/asset-services/copy-asset-to-project";
import {
  WorkspacePathError,
  WorkspaceReservedPathError
} from "@nodetool-ai/runtime";
import {
  localPathDenialMessage,
  resolveLocalPath
} from "../../lib/local-file-access.js";
import {
  assetHasRasterThumbnail,
  assetThumbnailIsClientDrawn,
  generateThumbnailForStoredAsset,
  storeAssetThumbnail,
  storeDrawnThumbnail,
  thumbnailKey
} from "@nodetool-ai/asset-services/thumbnail";
import {
  cancelThumbnailRepair,
  ensureAssetThumbnail,
  recordRepairedThumbnailVersion
} from "../../lib/thumbnail-repair.js";
import {
  discardVideoProxy,
  scheduleVideoProxy,
  videoProxiesAvailable,
  videoProxyFileNames,
  videoProxyQueue,
  videoProxyState
} from "../../lib/video-proxy.js";
import { ApiErrorCode } from "../../error-codes.js";
import { router } from "../index.js";
import { protectedProcedure } from "../middleware.js";
import { withProjectFolderCache } from "@nodetool-ai/asset-services/project-folder-cache";
import { throwApiError } from "../error-formatter.js";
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
  type AssetResponse,
  type ResolvedAsset,
  type ResolvedAssetFile,
  type UpdateInput
} from "@nodetool-ai/protocol/api-schemas/assets.js";
import {
  getAsset,
  getAssets,
  listAssets
} from "@nodetool-ai/document-services/reads/assets";
import {
  listOutput,
  assetResponse
} from "@nodetool-ai/protocol/schema-checks/assets.js";
import { localFileEntry, localPathOfReference } from "../../lib/local-paths.js";
import {
  InvalidTreeCursorError,
  pageAssetTree,
  type TreePage
} from "../../lib/asset-tree-pages.js";

/**
 * Remove an asset's stored bytes, its thumbnail, and its preview proxy.
 *
 * Best-effort per object: the row is the source of truth, so a storage
 * failure is logged rather than thrown — one unreachable object must not
 * abort a recursive folder delete and strand everything after it. Both key
 * shapes are tried, since objects written before the owner-prefixed layout
 * are still flat.
 */
async function deleteAssetObjects(asset: AssetModel): Promise<void> {
  if (asset.content_type === "folder") return;
  const adapter = getAssetAdapter();
  // A proxy or thumbnail repair still running would land after the delete.
  videoProxyQueue.cancel(asset.id);
  void cancelThumbnailRepair(asset.id);
  // An external asset's bytes are the user's own file, outside the storage
  // root. Only its thumbnail and proxy are ours to remove.
  const derived = [thumbnailKey(asset.id), ...videoProxyFileNames(asset.id)];
  const fileNames = asset.external_path
    ? derived
    : [...assetFileNameCandidates(asset.id, asset.content_type), ...derived];
  const keys = fileNames.flatMap((fileName) =>
    assetKeyCandidates(asset.user_id, fileName)
  );
  // `delete` answers false for a key with nothing under it, so no `exists`
  // first: that was a second round trip per key on an object store. The
  // keys are independent, so they go in small groups.
  for (let start = 0; start < keys.length; start += OBJECT_DELETE_CONCURRENCY) {
    await Promise.all(
      keys.slice(start, start + OBJECT_DELETE_CONCURRENCY).map(async (key) => {
        try {
          await adapter.delete(adapter.uriForKey(key));
        } catch (err) {
          log.warn("asset object delete failed", {
            assetId: asset.id,
            key,
            error: String(err)
          });
        }
      })
    );
  }
}

/** Storage requests one asset delete keeps in flight, and folder children deleted at once. */
const OBJECT_DELETE_CONCURRENCY = 8;

/**
 * Delete an asset row together with the bytes it points at.
 *
 * An asset that is a file in its project folder loses that file first. When
 * the folder cannot be reached this throws and the row stays, so the asset
 * shows as missing instead of a file being left without its row.
 *
 * The row is read again under the project folder lock the move of legacy
 * asset bytes takes. A row loaded earlier can predate the move, which then
 * named a file on it and deleted the legacy object. That file would be left
 * with no row, and the reconcile would make it a new asset.
 */
async function deleteAssetWithObjects(asset: AssetModel): Promise<void> {
  await withLockedAssetRow(asset, async (current) => {
    if (!current) return;
    const file = await requireProjectAssetFile(current);
    if (file) await file.workspace.delete(file.path);
    await deleteAssetObjects(current);
    await current.delete();
  });
}

/**
 * Report an unreachable project folder, or a path the folder refuses because
 * it is in `.nodetool/` or in the folder of another project, with its
 * reason. Other errors pass.
 */
function rethrowFolderError(error: unknown): never {
  if (error instanceof ProjectFolderUnavailableError) {
    throwApiError(
      ApiErrorCode.SERVICE_UNAVAILABLE,
      error.message,
      "PRECONDITION_FAILED"
    );
  }
  if (error instanceof WorkspaceReservedPathError) {
    throwApiError(ApiErrorCode.INVALID_INPUT, error.message);
  }
  throw error;
}

/**
 * Recursively delete a folder and collect all deleted asset ids.
 *
 * `visited` breaks parent cycles. better-sqlite3 is synchronous, so a cycle
 * here is an unbroken microtask chain that starves the event loop and wedges
 * the process rather than merely overflowing the stack.
 */
async function deleteFolderRecursive(
  userId: string,
  folderId: string,
  visited: Set<string> = new Set()
): Promise<string[]> {
  if (visited.has(folderId)) return [];
  visited.add(folderId);

  const children = await Asset.getChildren(userId, folderId, 10000);
  const deletedIds: string[] = [];
  // In groups: every child at once opened a request per object of a folder
  // with thousands of assets.
  for (let start = 0; start < children.length; start += OBJECT_DELETE_CONCURRENCY) {
    const group = await Promise.all(
      children.slice(start, start + OBJECT_DELETE_CONCURRENCY).map(async (child) => {
        if (child.content_type === "folder") {
          return deleteFolderRecursive(userId, child.id, visited);
        }
        await deleteAssetWithObjects(child);
        return [child.id];
      })
    );
    deletedIds.push(...group.flat());
  }
  const folder = await Asset.find(userId, folderId);
  if (folder) {
    await folder.delete();
    deletedIds.push(folderId);
  }
  return deletedIds;
}

/** Flat list of every asset under a folder (including nested sub-folders). */
/** {@link pageAssetTree}, with a foreign cursor reported as bad input. */
function pageTree<T extends AssetModel>(
  items: readonly T[],
  pageSize: number,
  cursor: string | undefined
): TreePage<T> {
  try {
    return pageAssetTree(items, pageSize, cursor);
  } catch (error) {
    if (error instanceof InvalidTreeCursorError) {
      throwApiError(ApiErrorCode.INVALID_INPUT, error.message);
    }
    throw error;
  }
}

/** Rows read per database page while walking a recursive listing. */
const RECURSIVE_PAGE_LIMIT = 10_000;

async function paginateAllAssets(
  userId: string,
  projectId?: string
): Promise<AssetModel[]> {
  const all: AssetModel[] = [];
  const seenCursors = new Set<string>();
  let startKey: string | undefined;
  for (;;) {
    const opts: Parameters<typeof Asset.paginate>[1] = {
      projectId,
      limit: RECURSIVE_PAGE_LIMIT
    };
    if (startKey !== undefined) {
      opts.startKey = startKey;
    }
    const [page, nextCursor] = await Asset.paginate(userId, opts);
    all.push(...page);
    if (!nextCursor || seenCursors.has(nextCursor)) break;
    seenCursors.add(nextCursor);
    startKey = nextCursor;
  }
  return all;
}

/**
 * Every asset under a folder, at any depth, depth first and newest first in
 * each folder.
 *
 * The rows in scope are paged into memory and the tree is walked once.
 * Reading each folder's children with its own queries cost two round trips
 * per folder, one folder after the other.
 */
async function getAllAssetsRecursive(
  userId: string,
  folderId: string,
  projectId?: string
): Promise<AssetModel[]> {
  if (projectId !== undefined && folderId !== userId) {
    const folder = await Asset.find(userId, folderId);
    if (!folder || folder.project_id !== projectId) return [];
  }
  const rows = await paginateAllAssets(userId, projectId);
  // The folder each row lists under. A row with no parent, or filed in a
  // directory of a project folder, lists at Home, as `Asset.paginate` reads it.
  const childrenOf = new Map<string, AssetModel[]>();
  for (const row of rows) {
    if (isSystemEntityMetadata(row.metadata)) continue;
    const parent =
      !row.parent_id || row.parent_id.startsWith(PROJECT_DIRECTORY_ID_PREFIX)
        ? userId
        : row.parent_id;
    const list = childrenOf.get(parent);
    if (list) list.push(row);
    else childrenOf.set(parent, [row]);
  }
  const collected: AssetModel[] = [];
  const visited = new Set<string>();
  const walk = (id: string): void => {
    if (visited.has(id)) return;
    visited.add(id);
    const children = childrenOf.get(id) ?? [];
    for (const child of children) {
      collected.push(child);
      if (
        child.content_type === "folder" &&
        (projectId === undefined || child.project_id === projectId)
      ) {
        walk(child.id);
      }
    }
  };
  walk(folderId);
  return collected;
}

/**
 * Refuse a parent that would break the asset tree.
 *
 * The rule itself lives on the model, shared with the sandbox's
 * `update_asset` capability, so the two surfaces cannot disagree about what a
 * legal move is. This wrapper only turns the answer into an HTTP error.
 */
/**
 * Validate a move and return the parent's full id. `Asset.find` accepts a
 * 12-character prefix, and storing the prefix would leave the asset in no
 * folder listing, since listings match `parent_id` exactly.
 */
async function resolveValidParent(
  userId: string,
  asset: AssetModel,
  parentId: string
): Promise<string> {
  const problem = await Asset.validateParent(userId, asset, parentId);
  if (problem) {
    throwApiError(ApiErrorCode.INVALID_INPUT, problem);
  }
  if (parentId === userId) return userId;
  const parent = await Asset.find(userId, parentId);
  if (!parent) {
    throwApiError(ApiErrorCode.INVALID_INPUT, "Parent folder not found");
  }
  return parent.id;
}

/**
 * Refuse a write to a shipped system entity — a seeded style preset.
 *
 * The rule is `Asset.systemEntityRefusal`, shared with the sandbox's entity
 * capability so both write surfaces answer the same way; this wrapper only
 * turns it into an HTTP error.
 */
const BYTES_PER_MB = 1024 * 1024;

/** What the editor shows when storage refuses a file for its size. */
export function uploadTooLargeMessage(error: UploadTooLargeError): string {
  const size = (error.byteLength / BYTES_PER_MB).toFixed(1);
  const limit =
    error.maxBytes === null
      ? "the storage limit"
      : `the ${(error.maxBytes / BYTES_PER_MB).toFixed(0)} MB limit`;
  return `This file is ${size} MB, which is over ${limit}, so it was not saved.`;
}

function assertWritable(asset: AssetModel): void {
  const problem = Asset.systemEntityRefusal(asset);
  if (problem) {
    throwApiError(ApiErrorCode.FORBIDDEN, problem);
  }
}

const EXTERNAL_ASSETS_UNAVAILABLE =
  "External asset references need the local file store and are disabled in production";

/**
 * Validate a path offered for an in-place reference (R5): absolute, inside
 * the local file roots, and a regular file. Returns the resolved path and its
 * stat. Used by `createExternal` and `relinkExternal`, the only two ways a
 * path reaches a row.
 */
async function resolveExternalFile(
  path: string
): Promise<{ path: string; size: number; mtimeMs: number }> {
  if (!externalAssetsAvailable()) {
    throwApiError(ApiErrorCode.FORBIDDEN, EXTERNAL_ASSETS_UNAVAILABLE);
  }
  if (!isAbsolute(path)) {
    throwApiError(ApiErrorCode.INVALID_INPUT, "Path must be absolute");
  }
  const resolved = await resolveLocalPath(path);
  if (!resolved.ok) {
    throwApiError(ApiErrorCode.FORBIDDEN, localPathDenialMessage(resolved.reason));
  }
  const fileStat = await stat(resolved.path).catch(() => null);
  if (!fileStat) {
    throwApiError(ApiErrorCode.NOT_FOUND, "File not found");
  }
  if (!fileStat.isFile()) {
    throwApiError(ApiErrorCode.INVALID_INPUT, "Path is not a file");
  }
  return {
    path: resolved.path,
    size: fileStat.size,
    mtimeMs: fileStat.mtimeMs
  };
}

/**
 * Metadata keys of a linked asset that only the server writes: the file
 * fingerprint and the file a collect reserved (`collect_path`).
 */
const EXTERNAL_OWNED_KEYS: readonly string[] = [
  ...EXTERNAL_FINGERPRINT_KEYS,
  COLLECT_PATH_KEY
];

/**
 * Refuse a replacement file of another media kind (audio for a video clip).
 * The asset's URL takes its extension from the content type, which stays. A
 * name with no known type is accepted.
 */
function assertSameMediaKind(asset: AssetModel, fileName: string): void {
  const kind = (type: string) => type.split("/")[0];
  const offered = normalizeAssetContentType("", fileName);
  if (
    offered !== "application/octet-stream" &&
    kind(offered) !== kind(asset.content_type)
  ) {
    throwApiError(
      ApiErrorCode.INVALID_INPUT,
      `The new file is ${offered}, but this asset is ${asset.content_type}`
    );
  }
}

/**
 * The file a relink of an asset in a project folder names. A relative path is
 * a file in the folder. An absolute path is a file on this host, validated
 * like any in-place reference (R5). When that file already lies in the
 * folder it is used where it is, and otherwise it is copied in.
 */
async function projectRelinkSource(
  asset: AssetModel,
  path: string
): Promise<ProjectAssetRelinkSource> {
  if (!isAbsolute(path)) return { path };
  const file = await resolveExternalFile(path);
  const { workspace } = await requireProjectFolder(
    asset.project_id,
    asset.user_id
  );
  // The folder's directory is read only to spell a picked file's path
  // relative to the folder. The file is then reached through the workspace.
  const folderDir = workspace.localDir
    ? await realpath(workspace.localDir).catch(() => null)
    : null;
  const inFolder = folderDir ? relative(folderDir, file.path) : "";
  if (inFolder && !inFolder.startsWith("..") && !isAbsolute(inFolder)) {
    return { path: inFolder.split(sep).join("/") };
  }
  return { localPath: file.path };
}

/** Point an asset in a project folder at another file. Keeps its id. */
async function relinkProjectFile(
  asset: AssetModel,
  path: string
): Promise<void> {
  try {
    const source = await projectRelinkSource(asset, path);
    assertSameMediaKind(
      asset,
      basename("path" in source ? source.path : source.localPath)
    );
    await relinkProjectAsset(asset, source);
  } catch (error) {
    if (
      error instanceof ProjectAssetRelinkError ||
      error instanceof WorkspacePathError ||
      error instanceof WorkspaceReservedPathError
    ) {
      throwApiError(ApiErrorCode.INVALID_INPUT, error.message);
    }
    rethrowFolderError(error);
  }
}

/**
 * `next` with the external file fingerprint (`external_size`,
 * `external_mtime`) and a pending collect taken from `current`. Offline
 * detection compares the file against the fingerprint, so only import and
 * relink may write it, and collect alone writes `collect_path`.
 */
function withExternalFingerprint(
  next: Record<string, unknown>,
  current: Record<string, unknown> | null
): Record<string, unknown> {
  const owned = new Set<string>(EXTERNAL_OWNED_KEYS);
  const merged = Object.fromEntries(
    Object.entries(next).filter(([key]) => !owned.has(key))
  );
  for (const key of EXTERNAL_OWNED_KEYS) {
    if (current && key in current) {
      merged[key] = current[key];
    }
  }
  return merged;
}

// ── Directories of a project folder ─────────────────────────────

/** Whether the project a directory id names is the caller's. */
async function isOwnProject(userId: string, projectId: string): Promise<boolean> {
  if (projectId === `personal:${userId}`) return true;
  return (await Project.findOwned(userId, projectId)) !== null;
}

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

/** The directory a directory id names, when its project is the caller's. */
async function requireOwnDirectory(
  userId: string,
  ref: ProjectDirectoryRef
): Promise<ProjectDirectoryRef> {
  if (!(await isOwnProject(userId, ref.projectId))) {
    throwApiError(ApiErrorCode.NOT_FOUND, "Folder not found");
  }
  return ref;
}

/**
 * The directory a move names as the new parent, inside a project that lists
 * by directory: the home folder is the root, a directory id names its path,
 * and a legacy folder row names the path its chain spells. Null when the
 * parent is none of those, so the move keeps its folder-row rules.
 */
async function directoryOfNewParent(
  userId: string,
  projectId: string,
  parentId: string
): Promise<string | null> {
  if (parentId === userId) return "";
  const ref = parseProjectDirectoryId(parentId);
  if (ref) {
    if (ref.projectId !== projectId) {
      throwApiError(
        ApiErrorCode.INVALID_INPUT,
        "That folder belongs to another project"
      );
    }
    return ref.path;
  }
  const folder = await Asset.find(userId, parentId);
  if (!folder || folder.content_type !== "folder") return null;
  const folders = await Asset.listFolders(userId);
  return new ProjectDirectoryResolver(
    projectId,
    new Map(folders.map((row) => [row.id, row]))
  ).pathOfFolder(folder);
}

/** Report a folder operation the project folder refuses, with its reason. */
function rethrowDirectoryError(error: unknown): never {
  if (
    error instanceof ProjectDirectoryError ||
    error instanceof WorkspacePathError ||
    error instanceof WorkspaceReservedPathError
  ) {
    throwApiError(ApiErrorCode.INVALID_INPUT, error.message);
  }
  rethrowFolderError(error);
}

/**
 * The response options for a read: `local_path` only when the client asked
 * for it and this server keeps asset files on local disk, the same rule as
 * `storage.localPaths`.
 */
function readResponseOptions(ctx: { localPaths?: boolean }): AssetResponseOptions {
  return { localPath: ctx.localPaths === true && externalAssetsAvailable() };
}

/**
 * The assets and subfolders of one directory, as `list` answers, newest
 * first and one page at a time. The subfolders come on the first page.
 */
async function listDirectoryResponses(
  userId: string,
  index: ProjectDirectoryIndex,
  path: string,
  page: { size: number; cursor: string | undefined },
  options: AssetResponseOptions
): Promise<{ assets: AssetResponse[]; next: string | null }> {
  const contents = await listProjectDirectory(index, path);
  const files = pageTree(contents.assets, page.size, page.cursor);
  const directories =
    page.cursor === undefined
      ? contents.directories.map((dir) =>
          directoryFolderResponse(userId, index.projectId, dir)
        )
      : [];
  return {
    assets: [
      ...directories,
      ...(await Promise.all(files.items.map((a) => toAssetResponse(a, options))))
    ],
    next: files.next
  };
}

/**
 * Rename or move a directory of a project folder. A new `name` renames it
 * in place and a new `parent_id` moves it, together with every asset under
 * it, in one call.
 */
async function updateProjectDirectory(
  userId: string,
  ref: ProjectDirectoryRef,
  input: { name?: string | undefined; parent_id?: string | undefined }
): Promise<AssetResponse> {
  await requireOwnDirectory(userId, ref);
  const { projectId, path } = ref;
  try {
    const parent =
      input.parent_id !== undefined
        ? await directoryOfNewParent(userId, projectId, input.parent_id)
        : parentDirectory(path);
    if (parent === null) {
      throwApiError(ApiErrorCode.INVALID_INPUT, "Parent folder not found");
    }
    const name =
      input.name !== undefined
        ? folderNameAsDirectory(input.name)
        : directoryName(path);
    const target = joinDirectory(parent, name);
    const moved =
      target === path
        ? { to: path }
        : await moveProjectDirectory(userId, projectId, path, target);
    return directoryFolderResponse(userId, projectId, {
      path: moved.to,
      modifiedAt: null
    });
  } catch (error) {
    rethrowDirectoryError(error);
  }
}

/**
 * Delete a directory of a project folder: every asset under it with its
 * file, the legacy folder rows that spelled it, and the directory itself
 * when nothing else is left in it.
 */
async function deleteProjectDirectory(
  userId: string,
  ref: ProjectDirectoryRef
): Promise<string[]> {
  const index = await loadProjectDirectoryIndex(userId, ref.projectId);
  const { assets } = await listProjectDirectoryTree(index, ref.path);
  for (const asset of assets) assertWritable(asset);
  const deleted: string[] = [];
  for (const asset of assets) {
    await deleteAssetWithObjects(asset);
    deleted.push(asset.id);
  }
  for (const { row, path } of index.folders) {
    if (!isWithinDirectory(path, ref.path)) continue;
    await row.delete();
    deleted.push(row.id);
  }
  if (index.workspace) {
    await removeEmptyProjectDirectory(userId, ref.projectId, ref.path);
  }
  return deleted;
}


/**
 * Delete the row of a client-direct upload that is still pending, then run
 * `afterDelete`. It runs under the project folder lock the asset move takes,
 * and the delete is conditional on the row still being pending, so a row
 * whose bytes the move took is kept. Returns that row, or null when the row
 * was deleted or is gone.
 */
function removePendingUpload(
  asset: AssetModel,
  afterDelete?: () => Promise<void>
): Promise<AssetModel | null> {
  return withProjectFolderLock(asset.user_id, asset.project_id, async () => {
    if (await asset.deleteIfPendingUpload()) {
      await afterDelete?.();
      return null;
    }
    return Asset.find(asset.user_id, asset.id);
  });
}

/** Strictly advance `updated_at` past `previous` so same-ms saves still trip CAS. */
function nextUpdatedAtAfter(previous: string): string {
  const now = Date.now();
  const previousMs = Date.parse(previous);
  if (Number.isFinite(previousMs) && now <= previousMs) {
    return new Date(previousMs + 1).toISOString();
  }
  return new Date(now).toISOString();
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
 * Apply the fields of `input` to `asset`, without writing anything. Returns
 * the directory of the project folder the update moves the asset to, or null
 * when it moves the asset to no directory.
 */
async function applyUpdateFields(
  userId: string,
  asset: AssetModel,
  input: UpdateInput
): Promise<string | null> {
  const isExternal = Boolean(asset.external_path);
  if (input.data != null || input.expected_updated_at !== undefined) {
    // New bytes (or a CAS write) are a new version: the compare-and-swap of a
    // document editor's autosave and the versioned `get_url` both read `updated_at`.
    asset.updated_at = nextUpdatedAtAfter(asset.updated_at);
  }
  // The asset is a file in its project folder: a rename renames the
  // file and new data is written to it.
  const hasProjectFile = Boolean(asset.workspace_path);
  if (isExternal && input.data != null) {
    // New bytes would land under the storage root and shadow the
    // referenced file, which the user still sees on disk.
    throwApiError(
      ApiErrorCode.INVALID_INPUT,
      "This asset references a file in place. Relink it to another file instead of replacing its data"
    );
  }

  if (input.name !== undefined) asset.name = input.name;
  if (input.content_type !== undefined) {
    // The stored file name (and get_url) is derived from content_type. If
    // the new content_type maps to a different file extension and no new
    // bytes accompany the change, get_url would point at a file that was
    // never written while the real bytes are orphaned under the old name.
    // Reject rather than silently break the asset link.
    const changesExtension =
      getAssetFileName(asset.id, input.content_type) !==
      getAssetFileName(asset.id, asset.content_type);
    if (changesExtension && input.data == null) {
      throwApiError(
        ApiErrorCode.INVALID_INPUT,
        "Changing content_type to a different file type requires re-uploading the asset data"
      );
    }
    asset.content_type = input.content_type;
  }
  // Inside a project, a move names a directory. An asset with a file
  // there moves its file. Any other asset is filed under the directory
  // until its bytes move into the folder.
  let targetDirectory: string | null = null;
  if (input.parent_id !== undefined) {
    targetDirectory = listsByDirectory(asset.project_id)
      ? await directoryOfNewParent(userId, asset.project_id, input.parent_id)
      : null;
    if (targetDirectory === null) {
      asset.parent_id = await resolveValidParent(userId, asset, input.parent_id);
    } else if (!hasProjectFile) {
      asset.parent_id = directoryFolderId(
        userId,
        asset.project_id,
        targetDirectory
      );
    } else {
      // The file's directory places the asset. A legacy folder row stays
      // its parent, so the view across every project still finds it.
      asset.parent_id = parseProjectDirectoryId(input.parent_id)
        ? userId
        : await resolveValidParent(userId, asset, input.parent_id);
    }
  }
  if (input.metadata !== undefined) {
    // The server's own keys stay as the row has them. On an asset with no
    // file they are what the move of its bytes recorded.
    asset.metadata = isExternal
      ? withExternalFingerprint(input.metadata, asset.metadata)
      : hasProjectFile
        ? keepFingerprint(input.metadata, asset.metadata, [
            ...WORKSPACE_SERVER_KEYS,
            ...COPY_SOURCE_KEYS
          ])
        : keepFingerprint(input.metadata, asset.metadata, WORKSPACE_SERVER_KEYS);
  }
  if (input.sketch_document_id !== undefined) {
    asset.sketch_document_id = input.sketch_document_id;
  }
  if (input.timeline_id !== undefined) {
    asset.timeline_id = input.timeline_id;
  }
  if (input.favorite !== undefined) asset.favorite = input.favorite;
  if (input.tags !== undefined) {
    asset.metadata = { ...(asset.metadata ?? {}), tags: normalizeSearchTags(input.tags) };
  }
  // An external asset's size is its file's, recorded by import or relink.
  // A project file's size is recorded when the file is written.
  if (input.size !== undefined && !isExternal && !hasProjectFile) {
    asset.size = input.size;
  }
  return targetDirectory;
}

/** Save `asset`, conditional on its metadata when the update asks for that. */
async function saveUpdatedRow(
  asset: AssetModel,
  input: UpdateInput,
  previousUpdatedAt: string
): Promise<void> {
  const nextUpdatedAt = nextUpdatedAtAfter(previousUpdatedAt);
  // Asset.prototype.beforeSave() assigns `new Date().toISOString()`, which can
  // repeat `previousUpdatedAt` when two writes land within the same ms. Keep
  // the persisted timestamp strictly increasing so concurrent CAS checks always
  // observe the write.
  const hasBeforeSave = typeof asset.beforeSave === "function";
  const hadOwnBeforeSave = Object.prototype.hasOwnProperty.call(
    asset,
    "beforeSave"
  );
  const previousBeforeSave = hadOwnBeforeSave ? asset.beforeSave : undefined;
  if (hasBeforeSave) {
    asset.beforeSave = () => {
      asset.updated_at = nextUpdatedAt;
    };
  }
  try {
    if (input.expected_metadata === undefined) {
      await asset.save();
      return;
    }
    if (!(await asset.saveIfMetadataMatches(input.expected_metadata))) {
      throwApiError(
        ApiErrorCode.ALREADY_EXISTS,
        "Asset metadata changed. Reload it and try again."
      );
    }
  } finally {
    if (hasBeforeSave) {
      if (hadOwnBeforeSave && previousBeforeSave) {
        asset.beforeSave = previousBeforeSave;
      } else {
        Reflect.deleteProperty(asset, "beforeSave");
      }
    }
  }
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

/**
 * Update an asset that has no file in a project folder and no external
 * file. The caller holds the project folder lock and read `asset` under it.
 * New bytes are stored under the asset's storage key and the row is saved,
 * both under the lock, so the move of the asset's bytes never deletes them
 * and never has its row saved over. Returns the stored bytes, for the
 * thumbnail the caller makes after the lock, or null when none were sent.
 */
async function updateAssetWithoutFile(
  userId: string,
  asset: AssetModel,
  input: UpdateInput
): Promise<Uint8Array | null> {
  const previousUpdatedAt = asset.updated_at;
  await applyUpdateFields(userId, asset, input);
  const bytes = updateBytes(input);
  if (bytes) {
    log.info("asset upload (update)", {
      assetId: asset.id,
      fileName: getAssetFileName(asset.id, asset.content_type),
      contentType: asset.content_type,
      bytes: bytes.byteLength
    });
    asset.size = bytes.byteLength;
    try {
      await getAssetAdapter().store(
        getAssetStorageKey(asset.user_id, asset.id, asset.content_type),
        bytes,
        asset.content_type
      );
    } catch (error) {
      if (error instanceof UploadTooLargeError) {
        throwApiError(
          ApiErrorCode.ASSET_UPLOAD_FAILED,
          uploadTooLargeMessage(error),
          "PAYLOAD_TOO_LARGE"
        );
      }
      throw error;
    }
  }
  await saveUpdatedRow(asset, input, previousUpdatedAt);
  return bytes;
}

/**
 * Update an asset that is a file in its project folder, or an external
 * asset. Runs under the project folder lock (`hold`) against a fresh row read
 * so optimistic concurrency (`expected_updated_at`), file replacement/rename/
 * move, and DB persistence execute atomically. Returns the written bytes so
 * thumbnail generation runs after the lock is released.
 */
async function updateFolderAsset(
  userId: string,
  asset: AssetModel,
  input: UpdateInput,
  hold: FolderLockHold
): Promise<{ asset: AssetModel; stored: Uint8Array | null }> {
  const previousUpdatedAt = asset.updated_at;
  const targetDirectory = await applyUpdateFields(userId, asset, input);
  // File changes wait for the row. Each is undone when the row is not
  // saved, and what it replaced is removed only after the save.
  const fileChanges: ProjectAssetFileChange[] = [];
  const bytes = updateBytes(input);
  try {
    if (bytes) {
      log.info("asset upload (update)", {
        assetId: asset.id,
        fileName: getAssetFileName(asset.id, asset.content_type),
        contentType: asset.content_type,
        bytes: bytes.byteLength
      });
      const replaced = await replaceProjectAssetBytes(asset, bytes, {
        under: hold,
        thumbnail: false
      });
      if (!replaced) {
        throw new Error(`Asset ${asset.id} has no file to write its bytes to`);
      }
      fileChanges.push(replaced);
    }
    if (targetDirectory !== null && asset.workspace_path) {
      const moved = await moveProjectAssetToDirectory(asset, targetDirectory, {
        under: hold
      });
      if (moved) fileChanges.push(moved);
    }
    if (input.name !== undefined) {
      const renamed = await renameProjectAssetFile(asset, input.name, {
        under: hold
      });
      if (renamed) fileChanges.push(renamed);
    }

    await saveUpdatedRow(asset, input, previousUpdatedAt);
  } catch (error) {
    for (const change of fileChanges.reverse()) await change.undo();
    rethrowFolderError(error);
  }
  for (const change of fileChanges) await change.commit();
  return { asset, stored: bytes };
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

async function nativeOperation<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (cause) {
    const refusal = codeOf(cause);
    const code = refusal === "not_found" ? "NOT_FOUND" : refusal === "grant_denied" ? "FORBIDDEN" :
      refusal === "validation" ? "BAD_REQUEST" : refusal === "conflict" || refusal === "in_use" ? "CONFLICT" :
      "SERVICE_UNAVAILABLE";
    throw new TRPCError({ code, cause, message: cause instanceof Error ? cause.message : String(cause) });
  }
}

export const assetsRouter = router({
  list: assetReadProcedure
    .input(listInput.extend({ search: z.string().optional() }))
    .output(listOutput)
    .query(async ({ ctx, input }) => {
      const native = await ctx.apiOptions.nativeAssets?.(ctx.userId);
      if (native) {
        const page = await nativeOperation(() => native.list(input));
        return {
          assets: await Promise.all(page.assets.map((row) => toAssetResponse(new Asset(row), readResponseOptions(ctx)))),
          next: page.next
        };
      }
      if (input.search) {
        const searchOptions: AssetSearchOptions = {
          limit: input.page_size
        };
        if (input.project_id) {
          searchOptions.projectId = input.project_id;
        }
        if (input.content_type) {
          searchOptions.contentType = input.content_type;
        }
        if (input.workflow_id) {
          searchOptions.workflowId = input.workflow_id;
        }
        if (input.cursor) {
          searchOptions.cursor = input.cursor;
        }
        if (input.favorite !== undefined) {
          searchOptions.filter = { favorite: input.favorite };
        }
        const result = await searchAssets(ctx.userId, input.search, searchOptions);
        return { assets: await Promise.all(result.assets.map((asset) => toAssetResponse(asset, readResponseOptions(ctx)))),
          next: result.nextCursor };
      }
      // Inside a project the folders are the directories of its folder.
      const crossFolder =
        input.workflow_id ||
        input.node_id ||
        input.job_id ||
        input.timeline_id ||
        input.favorite ||
        (input.content_type && input.content_type !== "folder");
      if (listsByDirectory(input.project_id) && !crossFolder) {
        const index = await loadProjectDirectoryIndex(
          ctx.userId,
          input.project_id
        );
        if (input.content_type === "folder") {
          const directories = await listProjectDirectories(index);
          return {
            assets: directories.map((dir) =>
              directoryFolderResponse(ctx.userId, index.projectId, dir)
            ),
            next: null
          };
        }
        const path = index.resolver.directoryOfParent(input.parent_id);
        return listDirectoryResponses(
          ctx.userId,
          index,
          path,
          { size: input.page_size, cursor: input.cursor },
          readResponseOptions(ctx)
        );
      }

      const firstPage = await listAssets(ctx.userId, input);
      const collected = firstPage.assets.filter(
        (asset) => !isSystemEntityMetadata(asset.metadata)
      );
      let nextCursor = firstPage.next;
      const targetSize = input.page_size ?? 50;
      let filteredAny = collected.length < firstPage.assets.length;
      while (filteredAny && nextCursor && collected.length < targetSize) {
        const page = await listAssets(ctx.userId, {
          ...input,
          cursor: nextCursor,
          page_size: targetSize - collected.length
        });
        if (page.assets.length === 0) {
          nextCursor = null;
          break;
        }
        const visible = page.assets.filter(
          (asset) => !isSystemEntityMetadata(asset.metadata)
        );
        collected.push(...visible);
        filteredAny = visible.length < page.assets.length;
        if (!page.next || page.next === nextCursor) {
          nextCursor = null;
          break;
        }
        nextCursor = page.next;
      }
      const responseOptions = readResponseOptions(ctx);
      return {
        assets: await Promise.all(
          collected.map((a) => toAssetResponse(a, responseOptions))
        ),
        next: nextCursor
      };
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

      const directory = parseProjectDirectoryId(input.id);
      if (directory) {
        if (
          input.project_id !== undefined &&
          input.project_id !== directory.projectId
        ) {
          throwApiError(ApiErrorCode.NOT_FOUND, "Folder not found");
        }
        await requireOwnDirectory(ctx.userId, directory);
        return directoryFolderResponse(ctx.userId, directory.projectId, {
          path: directory.path,
          modifiedAt: null
        });
      }

      const options: { projectId?: string } = {};
      if (input.project_id !== undefined) options.projectId = input.project_id;
      const asset = await getAsset(ctx.userId, input.id, options);
      if (!asset) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Asset not found");
      }
      return toAssetResponse(asset, readResponseOptions(ctx));
    }),

  /**
   * Step 1 of a client-direct upload: create the row, pick the key, and mint
   * a short-lived target scoped to that key. The client never chooses where
   * it writes, so a stolen or replayed target can only overwrite the one
   * pending object it was issued for — inside its own owner's prefix.
   *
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
      const max = adapter instanceof FileStorageAdapter
        ? getMaxLocalUploadBytes()
        : getMaxUploadBytes();
      if (input.size > max) {
        throwApiError(
          ApiErrorCode.INVALID_INPUT,
          `Upload exceeds maximum size: ${input.size} > ${max} bytes`
        );
      }

      // Local file store has no signed upload URL. The client falls back to
      // POST /api/assets. Do not create a pending row that would stay empty.
      if (!adapter.createUploadUrl) {
        return { asset_id: "", key: "", upload: null };
      }

      const contentType = normalizeAssetContentType(
        input.content_type,
        input.name
      );

      const asset = (await Asset.create({
        user_id: ctx.userId,
        name: input.name,
        content_type: contentType,
        parent_id: input.parent_id || ctx.userId,
        workflow_id: input.workflow_id ?? null,
        node_id: input.node_id ?? null,
        job_id: input.job_id ?? null,
        timeline_id: input.timeline_id ?? null,
        metadata: input.metadata ?? null,
        project_id: input.project_id ?? "default",
        // Recorded on finalize from what actually landed, not from the claim.
        size: null
      }));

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
   * Step 2: confirm what actually landed. The signed target bounds *where* a
   * client can write but not *what* — so the size is read back off the object
   * rather than trusted from the client, and an over-cap or absent upload is
   * rejected and the pending row removed.
   */
  finalizeUpload: protectedProcedure
    .input(finalizeUploadInput)
    .output(finalizeUploadOutput)
    .mutation(async ({ ctx, input }) => {
      const asset = await Asset.find(ctx.userId, input.asset_id);
      if (!asset) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Asset not found");
      }

      const adapter = getAssetAdapter();
      const key = getAssetStorageKey(
        asset.user_id,
        asset.id,
        asset.content_type
      );
      // A row whose bytes are a file in its project folder by now was
      // finalized before, or its bytes were moved there. It is not an empty
      // upload and is not deleted.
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

      // The asset move may have taken the row since it was read. The size is
      // then not written, and the moved row is returned as it is.
      if (!(await asset.saveUploadSizeIf(stat.size))) {
        const current = await Asset.find(ctx.userId, asset.id);
        if (!current) throwApiError(ApiErrorCode.NOT_FOUND, "Asset not found");
        return toAssetResponse(current);
      }

      // The client wrote to the storage key, which is outside any project
      // folder. The bytes move into the folder: the file is written and the
      // row saved before the object under the key is removed, so a failure
      // leaves the asset readable from the key as before.
      const uri = adapter.uriForKey(key);
      let finalized: AssetModel;
      try {
        const bytes = await adapter.retrieve(uri);
        if (!bytes) throw new Error("The uploaded object is not readable");
        // The row is read again under the folder lock. When the asset move
        // gave it a file meanwhile, the bytes go to that file.
        finalized = await saveProjectAsset({
          asset,
          projectId: asset.project_id,
          userId: asset.user_id,
          name: asset.name,
          contentType: asset.content_type,
          bytes,
          directory: uploadDirectory(
            input.directory ??
              directoryOfParentId(asset.parent_id, asset.project_id)
          ),
          parentId: asset.parent_id
        });
      } catch (error) {
        log.warn("upload kept under its storage key", {
          assetId: asset.id,
          error: error instanceof Error ? error.message : String(error)
        });
        // The bytes are already in the bucket, so a thumbnail costs one
        // download back into this process. The generator skips objects above
        // THUMBNAIL_SOURCE_MAX_BYTES, so a multi-gigabyte video goes without.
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
    .query(async () => ({
      enabled: externalAssetsAvailable(),
      threshold_bytes: await getExternalAssetThresholdBytes()
    })),

  /**
   * Create an asset that references a local file in place. No bytes are
   * copied: reads resolve the key to `external_path` (see
   * `lib/external-asset-lookup.ts`), and deleting the asset leaves the file.
   * The path is validated once, here, against the local file roots.
   */
  createExternal: protectedProcedure
    .input(createExternalInput)
    .output(createExternalOutput)
    .mutation(async ({ ctx, input }) => {
      const file = await resolveExternalFile(input.path);
      const projectId = input.project_id ?? "default";
      if (projectId !== "default") {
        await requireOwnedProject(ctx.userId, projectId);
      }

      // A second import of the same, unchanged file into the same project
      // returns the row the first one made (R4). A row whose file changed
      // since is offline, so it is not reused.
      for (const existing of await Asset.findByExternalPath(
        ctx.userId,
        file.path
      )) {
        const meta = existing.metadata ?? {};
        if (
          existing.project_id === projectId &&
          meta["external_size"] === file.size &&
          meta["external_mtime"] === file.mtimeMs
        ) {
          log.info("external asset reused", { assetId: existing.id });
          return toAssetResponse(existing);
        }
      }

      const name = input.name ?? basename(file.path);
      const contentType = normalizeAssetContentType(
        input.content_type ?? "",
        name
      );
      const duration = await probeAssetDurationSeconds(contentType, {
        path: file.path
      });

      const asset = await Asset.create({
        user_id: ctx.userId,
        name,
        content_type: contentType,
        parent_id: input.parent_id || ctx.userId,
        workflow_id: input.workflow_id ?? null,
        project_id: projectId,
        size: file.size,
        duration,
        external_path: file.path,
        // Recorded to detect a file changed or replaced after import.
        metadata: {
          external_size: file.size,
          external_mtime: file.mtimeMs
        }
      });
      log.info("external asset created", {
        assetId: asset.id,
        contentType,
        bytes: file.size
      });

      // The adapter resolves the new row to its in-place file, so libav or
      // sharp reads it by path and a file of any size gets a thumbnail.
      await generateThumbnailForStoredAsset(
        asset.user_id,
        asset.id,
        asset.content_type
      );
      scheduleVideoProxy(asset);

      return toAssetResponse(asset);
    }),

  /**
   * Copy every linked file of a project into its `Imported/` directory and
   * point each row at its copy (PRD T6). Asset ids stay and the linked files
   * are left as they were. One asset at a time: a cancelled request stops
   * before the next asset, and calling it again finishes the rest.
   */
  collect: protectedProcedure
    .input(collectInput)
    .output(collectOutput)
    .mutation(async ({ ctx, input, signal }) => {
      if (!(await Project.findOwned(ctx.userId, input.project_id))) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Project not found");
      }
      const args: Parameters<typeof collectLinkedAssets>[0] = {
        projectId: input.project_id,
        userId: ctx.userId
      };
      if (signal) args.signal = signal;
      try {
        return await collectLinkedAssets(args);
      } catch (error) {
        rethrowFolderError(error);
      }
    }),

  /**
   * Point an in-place asset at another file: a moved, renamed, or remounted
   * original, or the same path after the file changed. The id and `get_url`
   * stay the same (D5). The path is validated again (R5), and the new size,
   * mtime, and duration are recorded before the thumbnail is regenerated.
   *
   * An asset whose file is in its project folder is relinked the same way:
   * to a file in the folder, or to a file outside it, which is copied in.
   */
  relinkExternal: protectedProcedure
    .input(relinkExternalInput)
    .output(relinkExternalOutput)
    .mutation(async ({ ctx, input }) => {
      const native = await ctx.apiOptions.nativeAssets?.(ctx.userId);
      if (native) {
        const path = isAbsolute(input.path) ? (await resolveExternalFile(input.path)).path : input.path;
        const row = await nativeOperation(() => native.relink(input.id, path));
        return toAssetResponse(new Asset(row), readResponseOptions(ctx));
      }
      const asset = await Asset.find(ctx.userId, input.id);
      if (!asset) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Asset not found");
      }
      assertWritable(asset);
      if (asset.workspace_path) {
        await relinkProjectFile(asset, input.path);
        log.info("project asset relinked", {
          assetId: asset.id,
          bytes: asset.size
        });
      } else if (!asset.external_path) {
        throwApiError(
          ApiErrorCode.INVALID_INPUT,
          "Only an asset that references a file in place can be relinked"
        );
      } else {
        const file = await resolveExternalFile(input.path);
        assertSameMediaKind(asset, basename(file.path));

        asset.external_path = file.path;
        asset.size = file.size;
        asset.duration = await probeAssetDurationSeconds(asset.content_type, {
          path: file.path
        });
        asset.metadata = {
          ...asset.metadata,
          external_size: file.size,
          external_mtime: file.mtimeMs
        };
        await asset.save();
        log.info("external asset relinked", {
          assetId: asset.id,
          bytes: file.size
        });
      }

      // Cancel any in-flight repair for the previous file and drop its
      // thumbnail first, so a new file that yields none does not keep showing
      // the old one or get overwritten by a late repair.
      await cancelThumbnailRepair(asset.id);
      const adapter = getAssetAdapter();
      for (const key of assetKeyCandidates(
        asset.user_id,
        thumbnailKey(asset.id)
      )) {
        const uri = adapter.uriForKey(key);
        if (await adapter.exists(uri)) {
          await adapter.delete(uri);
        }
      }
      await generateThumbnailForStoredAsset(
        asset.user_id,
        asset.id,
        asset.content_type
      );
      // The previous file's proxy no longer matches; make one for this file.
      await discardVideoProxy(asset);
      scheduleVideoProxy(asset);

      return toAssetResponse(asset);
    }),

  /**
   * Queue an all-intra preview proxy for a video asset, at any size, and
   * answer its state. The timeline preview plays the proxy once the asset
   * response says it is ready. A failed proxy is tried again. Refused off
   * the local file store.
   */
  ensureProxy: protectedProcedure
    .input(ensureProxyInput)
    .output(ensureProxyOutput)
    .mutation(async ({ ctx, input }) => {
      const asset = await Asset.find(ctx.userId, input.id);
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
   * deduplicated background repair when missing. Works on both local storage
   * and signed-URL object storage.
   */
  ensureThumbnail: protectedProcedure
    .input(ensureThumbnailInput)
    .output(ensureThumbnailOutput)
    .mutation(async ({ ctx, input }) => {
      const asset = await Asset.find(ctx.userId, input.id);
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
      const asset = await Asset.find(ctx.userId, input.id);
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
      const native = await ctx.apiOptions.nativeAssets?.(ctx.userId);
      const isLibraryUpdate = input.content_type === undefined && input.sketch_document_id === undefined &&
        input.timeline_id === undefined && input.size === undefined && input.data == null;
      if (native && isLibraryUpdate) {
        const row = await nativeOperation(async () => {
          let metadata = input.metadata;
          let expectedMetadata = input.expected_metadata;
          if (input.tags !== undefined) {
            const current = await native.get(input.id);
            const stored = current.metadata as Record<string, unknown> | null;
            if (expectedMetadata === undefined) expectedMetadata = stored ?? null;
            metadata = { ...(metadata ?? stored ?? {}), tags: normalizeSearchTags(input.tags) };
          }
          return native.update(input.id, {
            name: input.name,
            parentId: input.parent_id,
            favorite: input.favorite,
            metadata,
            expectedMetadata,
            expectedUpdatedAt: input.expected_updated_at
          });
        });
        return toAssetResponse(new Asset(row), readResponseOptions(ctx));
      }
      const bytesOnly = input.data != null && input.name === undefined && input.parent_id === undefined &&
        input.favorite === undefined && input.metadata === undefined && input.expected_metadata === undefined &&
        input.tags === undefined && input.sketch_document_id === undefined && input.timeline_id === undefined;
      if (native && bytesOnly) {
        const current = await nativeOperation(() => native.get(input.id));
        const bytes = updateBytes(input);
        if (current.workspace_path && bytes && (input.content_type === undefined || input.content_type === current.content_type)) {
          const row = await nativeOperation(() => native.replaceFile(input.id, { bytes }, input.expected_updated_at));
          return toAssetResponse(new Asset(row), readResponseOptions(ctx));
        }
      }
      const directory = parseProjectDirectoryId(input.id);
      if (directory) {
        return updateProjectDirectory(ctx.userId, directory, input);
      }
      const loaded = await Asset.find(ctx.userId, input.id);
      if (!loaded) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Asset not found");
      }
      assertWritable(loaded);
      assertUnchangedSince(loaded, input.expected_updated_at);
      if (input.expected_metadata !== undefined && input.data != null) {
        throwApiError(
          ApiErrorCode.INVALID_INPUT,
          "Conditional metadata updates cannot replace asset data"
        );
      }
      // Serialize reads, optimistic concurrency checks, file/byte writes, and
      // row persistence under the project folder lock so concurrent updates and
      // legacy asset moves cannot race each other.
      const updated = await withLockedAssetRow(loaded, async (current, hold) => {
        if (!current) {
          throwApiError(ApiErrorCode.NOT_FOUND, "Asset not found");
        }
        assertWritable(current);
        assertUnchangedSince(current, input.expected_updated_at);
        if (!current.workspace_path && !current.external_path) {
          return {
            asset: current,
            stored: await updateAssetWithoutFile(ctx.userId, current, input)
          };
        }
        return updateFolderAsset(ctx.userId, current, input, hold);
      });
      if (updated.stored) {
        await cancelThumbnailRepair(updated.asset.id);
        // Made after the lock, so a slow thumbnail holds up no other save.
        await storeAssetThumbnail(
          updated.asset.user_id,
          updated.asset.id,
          updated.asset.content_type,
          { bytes: updated.stored }
        );
      }
      return toAssetResponse(updated.asset);
    }),

  /**
   * Use an asset in a project (PRD D10). An asset of another project, such
   * as Personal, is copied into the project's `Imported/` directory and the
   * copy is returned, so the document stores an asset of its own project.
   */
  copyToProject: protectedProcedure
    .input(copyToProjectInput)
    .output(copyToProjectOutput)
    .mutation(async ({ ctx, input }) => {
      if (input.project_id !== "default") {
        await requireOwnedProject(ctx.userId, input.project_id);
      }
      try {
        const { asset, copied } = await copyAssetToProject({
          userId: ctx.userId,
          assetId: input.asset_id,
          projectId: input.project_id
        });
        return { asset: await toAssetResponse(asset), copied };
      } catch (error) {
        if (error instanceof AssetCopyError) {
          throwApiError(ApiErrorCode.INVALID_INPUT, error.message);
        }
        rethrowFolderError(error);
      }
    }),

  delete: protectedProcedure
    .input(deleteInput)
    .output(deleteOutput)
    .mutation(async ({ ctx, input }) => {
      const native = await ctx.apiOptions.nativeAssets?.(ctx.userId);
      if (native) return nativeOperation(() => native.remove(input.id));
      const directory = parseProjectDirectoryId(input.id);
      if (directory) {
        await requireOwnDirectory(ctx.userId, directory);
        try {
          const deleted = await deleteProjectDirectory(ctx.userId, directory);
          return { deleted_asset_ids: [...deleted, input.id] };
        } catch (error) {
          rethrowFolderError(error);
        }
      }
      const asset = await Asset.find(ctx.userId, input.id);
      if (!asset) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Asset not found");
      }
      assertWritable(asset);

      let deletedAssetIds: string[];
      try {
        if (asset.content_type === "folder" && listsByDirectory(asset.project_id)) {
          // Inside a project a legacy folder row stands for the directory its
          // chain spells, which also holds the files moved into it.
          const folders = await Asset.listFolders(ctx.userId);
          const path = new ProjectDirectoryResolver(
            asset.project_id,
            new Map(folders.map((row) => [row.id, row]))
          ).pathOfFolder(asset);
          deletedAssetIds = await deleteProjectDirectory(ctx.userId, {
            projectId: asset.project_id,
            path
          });
        } else if (asset.content_type === "folder") {
          deletedAssetIds = await deleteFolderRecursive(ctx.userId, asset.id);
        } else {
          await deleteAssetWithObjects(asset);
          deletedAssetIds = [asset.id];
        }
      } catch (error) {
        rethrowFolderError(error);
      }
      return { deleted_asset_ids: deletedAssetIds };
    }),

  recursive: assetReadProcedure
    .input(recursiveInput)
    .output(recursiveOutput)
    .query(async ({ ctx, input }) => {
      const directory = parseProjectDirectoryId(input.id);
      const projectId = directory?.projectId ?? input.project_id;
      const options = readResponseOptions(ctx);
      if (listsByDirectory(projectId)) {
        if (directory) await requireOwnDirectory(ctx.userId, directory);
        const index = await loadProjectDirectoryIndex(ctx.userId, projectId);
        // Only the first page lists the folders, so later pages skip the walk.
        const tree = await listProjectDirectoryTree(
          index,
          index.resolver.directoryOfParent(input.id),
          { directories: input.page_size === undefined || input.cursor === undefined }
        );
        const folders = tree.directories.map((dir) =>
          directoryFolderResponse(ctx.userId, projectId, dir)
        );
        if (input.page_size === undefined) {
          return {
            assets: [
              ...folders,
              ...(await Promise.all(
                tree.assets.map((a) => toAssetResponse(a, options))
              ))
            ]
          };
        }
        const page = pageTree(tree.assets, input.page_size, input.cursor);
        return {
          assets: [
            ...(input.cursor === undefined ? folders : []),
            ...(await Promise.all(
              page.items.map((a) => toAssetResponse(a, options))
            ))
          ],
          next: page.next
        };
      }
      const assets = await getAllAssetsRecursive(
        ctx.userId,
        input.id,
        input.project_id
      );
      if (input.page_size === undefined) {
        return {
          assets: await Promise.all(
            assets.map((a) => toAssetResponse(a, options))
          )
        };
      }
      const page = pageTree(assets, input.page_size, input.cursor);
      return {
        assets: await Promise.all(
          page.items.map((a) => toAssetResponse(a, options))
        ),
        next: page.next
      };
    }),

  search: assetReadProcedure
    .input(searchInput)
    .output(searchOutput)
    .query(async ({ ctx, input }) => {
      // One query over the library index: name, prompt, description and
      // tags across all of the user's assets, ranked, with the folder each
      // one is shown under and the total across pages.
      const options: AssetSearchOptions = { limit: input.page_size };
      if (input.content_type) options.contentType = input.content_type;
      if (input.project_id !== undefined) {
        // A search scoped to Personal must see the loose rows Personal is
        // about to claim. Otherwise the first scoped search, such as the
        // References list, answers empty and the client caches that. Claim
        // them first, as threads.list and documents.index do.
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
   * before it plays. Local paths only where `storage.localPaths` answers them:
   * a local server with file storage. An id the caller cannot read, or a
   * folder, is an error for that id alone.
   */
  resolve: assetReadProcedure
    .input(resolveInput)
    .output(resolveOutput)
    .query(async ({ ctx, input }) => {
      const withPaths = externalAssetsAvailable();
      const byId = new Map(
        (await getAssets(ctx.userId, input.asset_ids)).map((asset) => [asset.id, asset])
      );
      const assets = await Promise.all(
        input.asset_ids.map(async (assetId): Promise<ResolvedAsset> => {
          // A 12-character prefix of one of the caller's ids resolves too.
          let asset: AssetModel | null | undefined = byId.get(assetId);
          if (!asset) {
            try {
              asset = await getAsset(ctx.userId, assetId);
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
