/**
 * `WorkspaceAssetBackend` — implements `AssetBackend` purely over `Workspace`,
 * Drizzle `Asset` / `TextDocumentVersion`, and `StorageAdapter` (D1, D5, Q1).
 *
 * Used on NodeTool Cloud, PostgreSQL deployments, multi-tenant servers, and
 * no-daemon SQLite (`NODETOOL_DAEMON=0`, `:memory:`, or missing daemon binary).
 * Contains zero daemon imports and refuses local-only external-path operations
 * with `AssetUnsupportedError` when the workspace is virtual / cloud.
 */
import { createHash } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { createLogger } from "@nodetool-ai/config";
import {
  Asset,
  TextDocumentVersion,
  createTimeOrderedUuid,
  executeRawQuery,
  getDatabase,
  getDbType,
  lockAssetReferencesForDelete,
  lockAssetRowForUpdate,
  moveTargetOf,
  withTransaction
} from "@nodetool-ai/models";
import {
  PROJECT_DIRECTORY_ID_PREFIX,
  ProjectDirectoryResolver,
  directoryFolderId,
  directoryName,
  folderNameAsDirectory,
  isCallable,
  isNumber,
  isSystemEntityMetadata,
  isWithinDirectory,
  joinDirectory,
  listsByDirectory,
  normalizeSearchTags,
  parentDirectory,
  parseProjectDirectoryId,
  type ProjectDirectoryRef
} from "@nodetool-ai/protocol";
import {
  NestedFolders,
  WorkspacePathError,
  WorkspaceReservedPathError,
  getProjectFolderResolver
} from "@nodetool-ai/runtime/workspace";
import { assetKeyCandidates, type StorageAdapter } from "@nodetool-ai/storage";
import {
  assetFileNameCandidates,
  getAssetFileName,
  getAssetStorageKey,
  localAssetPath,
  normalizeAssetContentType,
  retrieveAssetBytes,
  videoProxyFileNames
} from "../asset-paths.js";
import {
  AssetReferenceCheckUnavailableError,
  deleteSelfOwnedAssetDocumentHistory,
  findSavedAssetReferences,
  findSavedDbAssetReferences,
  formatAssetInUseMessage,
  mergeUndoAssetReferenceDocuments,
  notifyUndoEntriesRemoved,
  pruneDocumentUndoReferences,
  scanSavedFilesystemAssetReferencesDetailed,
  scanUndoSnapshotBlobAssetReferences,
  undoHitsToAssetReferenceHits,
  type UndoAssetReferenceDocument
} from "../asset-references.js";
import {
  AssetCopyError,
  COPY_SOURCE_KEYS,
  copyAssetToProject
} from "../copy-asset-to-project.js";
import {
  EXTERNAL_FINGERPRINT_KEYS,
  verifiedExternalPath
} from "../external-asset-lookup.js";
import { withProjectFolderLock } from "../folder-locks.js";
import {
  COLLECT_PATH_KEY,
  ProjectAssetIdConflictError,
  ProjectAssetRelinkError,
  collectLinkedAssets,
  moveProjectAssetFile,
  moveProjectAssetToDirectory,
  relinkProjectAsset,
  renameProjectAssetFile,
  replaceProjectAssetBytes,
  saveProjectAsset,
  storeLegacyAssetBytes,
  withLockedAssetRow,
  type ProjectAssetFileChange,
  type ProjectAssetRelinkSource,
  type SaveProjectAssetArgs
} from "../project-asset.js";
import {
  ProjectDirectoryError,
  createProjectDirectory,
  listProjectDirectories,
  listProjectDirectory,
  listProjectDirectoryTree,
  loadProjectDirectoryIndex,
  moveProjectDirectory,
  removeEmptyProjectDirectory
} from "../project-asset-directories.js";
import {
  PENDING_UPLOAD_METADATA_KEY,
  ProjectFolderUnavailableError,
  WORKSPACE_MOVE_KEYS,
  WORKSPACE_SERVER_KEYS,
  keepFingerprint,
  localProjectAssetPath,
  partialContentHash,
  partialContentHashOfWorkspaceFile,
  projectAssetFile,
  requireProjectAssetFile,
  requireProjectFolder,
  withWorkspaceFingerprint,
  type ProjectAssetFile
} from "../project-asset-file.js";
import { getAssetAdapter } from "../storage.js";
import {
  TextDocumentError,
  createTextDocument,
  deleteTextDocumentVersion,
  readAssetFileBytes,
  recordTextDocumentVersion,
  renameTextDocumentVersion,
  requireTextDocument,
  restoreTextDocumentVersion,
  writeTextDocument
} from "../text-documents.js";
import { thumbnailKey } from "../thumbnail.js";
import {
  assertStrictAssetId,
  copyFileToSafeStagingFile,
  writeBytesToSafeStagingFile,
  writeStreamToSafeStagingFile
} from "./safe-staging.js";
import { pageAssetTree } from "./tree-pages.js";
import {
  AssetBackendError,
  AssetConflictError,
  AssetForbiddenError,
  AssetInUseError,
  AssetNotFoundError,
  AssetUnavailableError,
  AssetUnsupportedError,
  AssetValidationError,
  type AssetBackend,
  type AssetBytesSource,
  type CollectLinkedAssetsResult,
  type CommitStagedAssetInput,
  type CreateExternalAssetInput,
  type ListAssetsInput,
  type ListRecursiveAssetsInput,
  type RescanAssetsResult,
  type SaveAssetInput,
  type StageAssetInput,
  type StagedAssetHandle,
  type TextDocumentBackend,
  type UpdateAssetInput
} from "./types.js";

const log = createLogger("nodetool.asset-services.workspace-backend");

const OBJECT_DELETE_CONCURRENCY = 8;
const RECURSIVE_PAGE_LIMIT = 10_000;
const MAX_COMMITTED_HANDLE_HISTORY = 1000;
const EXTERNAL_OWNED_KEYS: readonly string[] = [
  ...EXTERNAL_FINGERPRINT_KEYS,
  COLLECT_PATH_KEY,
  PENDING_UPLOAD_METADATA_KEY
];

function createUndoOnlyAssetInUseError(
  undoHits: readonly UndoAssetReferenceDocument[]
): AssetInUseError {
  const references = undoHitsToAssetReferenceHits(undoHits);
  const documents = undoHits.map((entry) => ({
    kind: entry.kind,
    id: entry.documentId,
    name: entry.documentName,
    assetIds: [...entry.assetIds]
  }));
  const summary = documents
    .slice(0, 3)
    .map((doc) =>
      doc.name ? `${doc.kind} "${doc.name}"` : `${doc.kind} ${doc.id}`
    )
    .join(", ");
  const extra = documents.length > 3 ? ` (+${documents.length - 3} more)` : "";
  return new AssetInUseError(
    `Asset is referenced only in document undo history (${summary}${extra}). Pass clearUndoReferences to prune those undo entries and delete it.`,
    references,
    { reason: "undo_history_only", documents }
  );
}

/**
 * Strip server-owned pending-upload tokens from caller-supplied metadata so
 * ordinary asset creates/updates can never forge pending direct-upload state
 * (`CARBON-ASSET-TS-8`).
 */
function stripPendingUploadMetadata(
  metadata: Record<string, unknown> | null | undefined
): Record<string, unknown> | null | undefined {
  if (!metadata || !(PENDING_UPLOAD_METADATA_KEY in metadata)) {
    return metadata;
  }
  const cleaned: Record<string, unknown> = { ...metadata };
  delete cleaned[PENDING_UPLOAD_METADATA_KEY];
  return cleaned;
}

export interface WorkspaceAssetBackendOptions {
  /** Override the storage adapter (defaults to `getAssetAdapter()`). */
  readonly getAdapter?: () => StorageAdapter;
  /**
   * Optional host policy validator for local external file paths (such as
   * `resolveLocalPath` in `packages/websocket`). When omitted, `realpath` is
   * used on local workspaces.
   */
  readonly validateExternalPath?: (path: string) => Promise<string>;
  /**
   * Explicit toggle for external local-file operations (`createExternal`,
   * `collectLinked`, absolute-path `relink`, and external `localPath` /
   * `readBytes`). Defaults to `false` (deny) unless explicitly enabled for a
   * local single-user host (`TS-2`, R8).
   */
  readonly allowExternalPaths?: boolean | ((userId: string) => boolean);
}

interface InternalStagedHandle {
  readonly handle: string;
  readonly assetId: string;
  readonly userId: string;
  readonly projectId: string;
  readonly name: string;
  readonly contentType: string;
  readonly directory?: string;
  readonly path?: string;
  readonly replaceAssetId?: string;
  readonly stagingPath: string | null;
}

// ── Per-asset in-process serialization ──────────────────────────────────────

const assetQueues = new Map<string, Promise<unknown>>();

function withAssetLock<T>(
  userId: string,
  assetId: string,
  task: () => Promise<T>
): Promise<T> {
  const key = `${userId}\u0000${assetId}`;
  const previous = assetQueues.get(key) ?? Promise.resolve();
  const next = previous.then(task, task);
  const settled = next.catch(() => undefined);
  assetQueues.set(key, settled);
  void settled.then(() => {
    if (assetQueues.get(key) === settled) {
      assetQueues.delete(key);
    }
  });
  return next;
}

/**
 * Guarantee `Asset.beforeSave()` (`new Date().toISOString()`) produces a
 * strictly newer timestamp than `previousIso`, so back-to-back CAS updates
 * within the same millisecond never share an identical `updated_at`.
 */
async function waitForNextMillisecond(previousIso: string): Promise<void> {
  const previousMs = Date.parse(previousIso);
  if (!Number.isFinite(previousMs)) {
    return;
  }
  while (Date.now() <= previousMs) {
    const delay = Math.max(1, previousMs - Date.now() + 1);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, delay);
    });
  }
}

// ── Abort-aware stream helpers ──────────────────────────────────────────────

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

async function collectStreamBytes(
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
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function sourceToBytes(source: AssetBytesSource): Promise<Uint8Array> {
  if (source.kind === "bytes") {
    return source.bytes;
  }
  if (source.kind === "file") {
    return new Uint8Array(await readFile(source.localPath));
  }
  return collectStreamBytes(source.stream, source.signal);
}

// ── Synthetic directory & ownership helpers ─────────────────────────────────

function directoryAsAsset(
  userId: string,
  projectId: string,
  directory: { path: string; modifiedAt: number | null }
): Asset {
  const iso = new Date(directory.modifiedAt ?? 0).toISOString();
  return new Asset({
    id: directoryFolderId(userId, projectId, directory.path),
    user_id: userId,
    parent_id: directoryFolderId(userId, projectId, parentDirectory(directory.path)),
    name: directoryName(directory.path),
    content_type: "folder",
    project_id: projectId,
    size: null,
    duration: null,
    metadata: null,
    created_at: iso,
    updated_at: iso
  });
}

function homeFolderAsset(userId: string, projectId?: string): Asset {
  return new Asset({
    id: userId,
    user_id: userId,
    parent_id: "",
    name: "Home",
    content_type: "folder",
    project_id: projectId ?? "default",
    size: null,
    duration: null,
    metadata: null,
    created_at: "",
    updated_at: ""
  });
}

async function isProjectOwned(userId: string, projectId: string): Promise<boolean> {
  if (projectId === "default" || projectId === `personal:${userId}`) {
    return true;
  }
  const p1 = getDbType() === "postgres" ? "$1" : "?";
  const { rows } = await executeRawQuery(
    `SELECT user_id, deleted_at FROM projects WHERE id = ${p1} LIMIT 1`,
    [projectId]
  );
  if (rows.length > 0) {
    const row = rows[0]!;
    return row["user_id"] === userId && row["deleted_at"] === null;
  }
  const resolve = getProjectFolderResolver();
  if (!resolve) {
    return false;
  }
  const folder = await resolve(projectId, userId).catch(() => null);
  return folder?.ok === true;
}

async function requireOwnProject(userId: string, projectId: string): Promise<void> {
  if (!(await isProjectOwned(userId, projectId))) {
    throw new AssetNotFoundError("Folder not found");
  }
}

function assertWritable(asset: Asset): void {
  const refusal = Asset.systemEntityRefusal(asset);
  if (refusal) {
    throw new AssetForbiddenError(refusal);
  }
}

function assertSameMediaKind(asset: Asset, fileName: string): void {
  const kindOf = (type: string): string => type.split("/")[0] ?? "";
  const offered = normalizeAssetContentType("", fileName);
  if (
    offered !== "application/octet-stream" &&
    kindOf(offered) !== kindOf(asset.content_type)
  ) {
    throw new AssetValidationError(
      `The new file is ${offered}, but this asset is ${asset.content_type}`
    );
  }
}

function mapFolderError(cause: unknown): never {
  if (cause instanceof AssetBackendError) {
    throw cause;
  }
  if (cause instanceof ProjectAssetIdConflictError) {
    throw new AssetConflictError(cause.message);
  }
  if (
    cause instanceof ProjectFolderUnavailableError ||
    cause instanceof AssetReferenceCheckUnavailableError
  ) {
    throw new AssetUnavailableError(cause.message);
  }
  if (cause instanceof ProjectDirectoryError) {
    if (cause.message.includes("already exists")) {
      throw new AssetConflictError(cause.message);
    }
    throw new AssetValidationError(cause.message);
  }
  if (
    cause instanceof ProjectAssetRelinkError ||
    cause instanceof WorkspacePathError ||
    cause instanceof WorkspaceReservedPathError
  ) {
    throw new AssetValidationError(cause.message);
  }
  throw cause;
}

function mapTextDocumentError(cause: unknown): never {
  if (cause instanceof AssetBackendError) {
    throw cause;
  }
  if (cause instanceof TextDocumentError) {
    if (cause.message.includes("changed since it was read")) {
      throw new AssetConflictError(cause.message);
    }
    if (
      cause.message.includes("was not found") ||
      cause.message.includes("has no version")
    ) {
      throw new AssetNotFoundError(cause.message);
    }
    throw new AssetValidationError(cause.message);
  }
  mapFolderError(cause);
}

async function directoryOfNewParent(
  userId: string,
  projectId: string,
  parentId: string
): Promise<string | null> {
  if (parentId === userId) {
    return "";
  }
  const ref = parseProjectDirectoryId(parentId);
  if (ref) {
    if (ref.projectId !== projectId) {
      throw new AssetValidationError("That folder belongs to another project");
    }
    return ref.path;
  }
  const folder = await Asset.find(userId, parentId);
  if (!folder || folder.content_type !== "folder") {
    return null;
  }
  const folders = await Asset.listFolders(userId);
  return new ProjectDirectoryResolver(
    projectId,
    new Map(folders.map((row) => [row.id, row]))
  ).pathOfFolder(folder);
}

async function resolveValidParent(
  userId: string,
  asset: Asset,
  parentId: string
): Promise<string> {
  const problem = await Asset.validateParent(userId, asset, parentId);
  if (problem) {
    throw new AssetValidationError(problem);
  }
  if (parentId === userId) {
    return userId;
  }
  const parent = await Asset.find(userId, parentId);
  if (!parent) {
    throw new AssetValidationError("Parent folder not found");
  }
  return parent.id;
}

async function ensureLocalStagingDir(localDir: string): Promise<string> {
  const nodetoolDir = join(localDir, ".nodetool");
  const stagingDir = join(nodetoolDir, "staging");
  for (const dir of [nodetoolDir, stagingDir]) {
    const info = await lstat(dir).catch(() => null);
    if (info?.isSymbolicLink()) {
      throw new AssetForbiddenError("Staging directory cannot be a symlink");
    }
  }
  await mkdir(stagingDir, { recursive: true });
  for (const dir of [nodetoolDir, stagingDir]) {
    const info = await lstat(dir).catch(() => null);
    if (info?.isSymbolicLink()) {
      throw new AssetForbiddenError("Staging directory cannot be a symlink");
    }
  }
  return stagingDir;
}

function isDatabaseInitialized(): boolean {
  try {
    getDatabase();
    return true;
  } catch {
    return false;
  }
}

async function runInDbTransaction<T>(body: () => Promise<T>): Promise<T> {
  if (!isDatabaseInitialized()) {
    return body();
  }
  return withTransaction(body);
}

const ASSET_LIVE_KINDS = ["model3d", "text-document"] as const;
type AssetLiveDocumentKind = (typeof ASSET_LIVE_KINDS)[number];

const TEXT_DOCUMENT_EXTENSIONS =
  /\.(md|markdown|txt|json|yaml|yml|toml|csv|xml|html|htm|js|mjs|cjs|ts|tsx|jsx|css|sql|py|sh|rs|cpp|h)$/i;

function inferredLiveKindForAsset(
  asset: Pick<Asset, "content_type" | "name">
): AssetLiveDocumentKind | null {
  const ct = asset.content_type.toLowerCase();
  if (
    ct === "model/gltf-binary" ||
    ct === "model/gltf+json" ||
    /\.(glb|gltf)$/i.test(asset.name)
  ) {
    return "model3d";
  }
  if (
    ct.startsWith("text/") ||
    ct === "application/json" ||
    ct === "application/xml" ||
    ct === "application/yaml" ||
    ct === "application/x-yaml" ||
    ct === "application/javascript" ||
    TEXT_DOCUMENT_EXTENSIONS.test(asset.name)
  ) {
    return "text-document";
  }
  return null;
}

function sqlParam(index: number): string {
  return getDbType() === "postgres" ? `$${index}` : "?";
}

async function liveTableExists(tableName: string): Promise<boolean> {
  const query =
    getDbType() === "postgres"
      ? "SELECT 1 AS found FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1 LIMIT 1"
      : "SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1";
  const { rows } = await executeRawQuery(query, [tableName]);
  return rows.length > 0;
}

/**
 * Inside the guarded asset byte-replacement write transaction, invalidate
 * incompatible `document_undo_entries` and append a `legacy_save` row to
 * `document_revision_deltas` (`ASTRA-DOC-BE-1`).
 */
async function recordAssetByteReplacementLiveRevision(args: {
  readonly asset: Asset;
  readonly beforeRevision: number;
  readonly nextRevision: number;
}): Promise<Array<{ kind: string; documentId: string; projectId?: string }>> {
  if (!isDatabaseInitialized()) {
    return [];
  }
  const p1 = sqlParam(1);
  const p2 = sqlParam(2);
  const p3 = sqlParam(3);
  await executeRawQuery(
    `UPDATE nodetool_assets SET revision = ${p1} WHERE user_id = ${p2} AND id = ${p3}`,
    [args.nextRevision, args.asset.user_id, args.asset.id]
  );
  const trackedKinds = new Set<AssetLiveDocumentKind>();
  const removedUndoDocs: Array<{
    kind: string;
    documentId: string;
    projectId?: string;
  }> = [];

  if (await liveTableExists("document_undo_entries")) {
    const { rows: undoKinds } = await executeRawQuery(
      `SELECT DISTINCT kind FROM document_undo_entries WHERE user_id = ${p1} AND kind IN ('model3d', 'text-document') AND document_id = ${p2}`,
      [args.asset.user_id, args.asset.id]
    );
    if (undoKinds.length > 0) {
      for (const row of undoKinds) {
        const rawKind = row["kind"];
        if (rawKind === "model3d" || rawKind === "text-document") {
          trackedKinds.add(rawKind);
          const removedDoc: {
            kind: string;
            documentId: string;
            projectId?: string;
          } = {
            kind: rawKind,
            documentId: args.asset.id
          };
          if (args.asset.project_id) {
            removedDoc.projectId = args.asset.project_id;
          }
          removedUndoDocs.push(removedDoc);
        }
      }
      await executeRawQuery(
        `DELETE FROM document_undo_entries WHERE user_id = ${p1} AND kind IN ('model3d', 'text-document') AND document_id = ${p2}`,
        [args.asset.user_id, args.asset.id]
      );
    }
  }

  const hasDeltasTable = await liveTableExists("document_revision_deltas");
  if (hasDeltasTable) {
    const { rows: deltaKinds } = await executeRawQuery(
      `SELECT DISTINCT kind FROM document_revision_deltas WHERE user_id = ${p1} AND kind IN ('model3d', 'text-document') AND document_id = ${p2}`,
      [args.asset.user_id, args.asset.id]
    );
    for (const row of deltaKinds) {
      const rawKind = row["kind"];
      if (rawKind === "model3d" || rawKind === "text-document") {
        trackedKinds.add(rawKind);
      }
    }
  }

  if (trackedKinds.size === 0) {
    const inferred = inferredLiveKindForAsset(args.asset);
    if (inferred) {
      trackedKinds.add(inferred);
    }
  }

  if (hasDeltasTable && trackedKinds.size > 0) {
    const p4 = sqlParam(4);
    const p5 = sqlParam(5);
    const p6 = sqlParam(6);
    for (const kind of trackedKinds) {
      await executeRawQuery(
        `INSERT INTO document_revision_deltas (kind, document_id, user_id, revision, base_revision, transition_type, mutation_id, actor_instance, delta_json, delta_omitted, delta_bytes, created_at) VALUES (${p1}, ${p2}, ${p3}, ${p4}, ${p5}, 'legacy_save', NULL, 'asset-backend', NULL, 1, 0, ${p6}) ON CONFLICT DO NOTHING`,
        [
          kind,
          args.asset.id,
          args.asset.user_id,
          args.nextRevision,
          args.beforeRevision,
          args.asset.updated_at
        ]
      );
    }
  }

  return removedUndoDocs;
}

// ── WorkspaceAssetBackend ───────────────────────────────────────────────────

export class WorkspaceAssetBackend implements AssetBackend {
  readonly kind = "workspace" as const;
  readonly textDocuments: TextDocumentBackend;

  private readonly getAdapter: () => StorageAdapter;
  private readonly validateExternalPath?: (path: string) => Promise<string>;
  private readonly allowExternalPaths?: boolean | ((userId: string) => boolean);
  private readonly stagedHandles = new Map<string, InternalStagedHandle>();
  private readonly committedHandles = new Map<
    string,
    { userId: string; assetId: string }
  >();

  constructor(options: WorkspaceAssetBackendOptions = {}) {
    this.getAdapter = options.getAdapter ?? getAssetAdapter;
    this.validateExternalPath = options.validateExternalPath;
    this.allowExternalPaths = options.allowExternalPaths;
    this.textDocuments = this.createTextDocumentBackend();
  }

  private isExternalPathsAllowed(
    userId: string,
    folderLocalDir?: string | null
  ): boolean {
    if (isCallable(this.allowExternalPaths)) {
      return this.allowExternalPaths(userId) === true;
    }
    if (this.allowExternalPaths !== true) {
      return false;
    }
    if (folderLocalDir === null) {
      return false;
    }
    return true;
  }

  private assertExternalPathsAllowed(
    userId: string,
    folderLocalDir: string | null | undefined,
    message: string
  ): void {
    if (!this.isExternalPathsAllowed(userId, folderLocalDir)) {
      if (process.env["NODETOOL_ENV"] === "production") {
        throw new AssetForbiddenError(
          "External asset references need the local file store and are disabled in production"
        );
      }
      throw new AssetUnsupportedError(message);
    }
  }

  // ── Reads ───────────────────────────────────────────────────────────────

  async get(args: {
    userId: string;
    id: string;
    projectId?: string;
  }): Promise<Asset | null> {
    if (args.id === args.userId) {
      return homeFolderAsset(args.userId, args.projectId);
    }
    const dir = parseProjectDirectoryId(args.id);
    if (dir) {
      if (args.projectId !== undefined && args.projectId !== dir.projectId) {
        return null;
      }
      if (!(await isProjectOwned(args.userId, dir.projectId))) {
        return null;
      }
      return directoryAsAsset(args.userId, dir.projectId, {
        path: dir.path,
        modifiedAt: null
      });
    }
    const asset = await Asset.find(args.userId, args.id);
    if (!asset) {
      return null;
    }
    if (args.projectId !== undefined && asset.project_id !== args.projectId) {
      return null;
    }
    return asset;
  }

  async getMany(args: {
    userId: string;
    ids: readonly string[];
  }): Promise<Asset[]> {
    if (args.ids.length === 0) {
      return [];
    }
    const found = await Asset.findMany(args.userId, [...args.ids]);
    const byId = new Map<string, Asset>(found.map((asset) => [asset.id, asset]));
    const ordered: Asset[] = [];
    for (const id of args.ids) {
      const match = byId.get(id);
      if (match) {
        ordered.push(match);
        continue;
      }
      const dir = parseProjectDirectoryId(id);
      if (dir && (await isProjectOwned(args.userId, dir.projectId))) {
        ordered.push(
          directoryAsAsset(args.userId, dir.projectId, {
            path: dir.path,
            modifiedAt: null
          })
        );
      }
    }
    return ordered;
  }

  async list(
    args: ListAssetsInput
  ): Promise<{ assets: Asset[]; next: string | null }> {
    const pageSize = args.pageSize ?? 50;
    if (!Number.isInteger(pageSize) || pageSize < 1) {
      throw new AssetValidationError("pageSize must be a positive integer");
    }

    if (args.search) {
      const [found, nextCursor] = await Asset.searchAssetsGlobal(
        args.userId,
        args.search,
        {
          contentType: args.contentType,
          projectId: args.projectId,
          limit: pageSize,
          cursor: args.cursor
        }
      );
      const filtered = found.filter((asset) => {
        if (!args.includeSystemEntities && isSystemEntityMetadata(asset.metadata)) {
          return false;
        }
        if (args.workflowId && asset.workflow_id !== args.workflowId) {
          return false;
        }
        if (args.nodeId && asset.node_id !== args.nodeId) {
          return false;
        }
        if (args.jobId && asset.job_id !== args.jobId) {
          return false;
        }
        if (args.timelineId && asset.timeline_id !== args.timelineId) {
          return false;
        }
        if (args.favorite !== undefined && asset.favorite !== args.favorite) {
          return false;
        }
        return true;
      });
      return { assets: filtered, next: nextCursor || null };
    }

    const crossFolder = Boolean(
      args.flat ||
        args.workflowId ||
        args.nodeId ||
        args.jobId ||
        args.timelineId ||
        args.favorite ||
        (args.contentType && args.contentType !== "folder")
    );

    if (listsByDirectory(args.projectId) && !crossFolder) {
      if (!(await isProjectOwned(args.userId, args.projectId))) {
        return { assets: [], next: null };
      }
      const index = await loadProjectDirectoryIndex(args.userId, args.projectId);
      if (args.contentType === "folder") {
        const directories = await listProjectDirectories(index);
        return {
          assets: directories.map((dir) =>
            directoryAsAsset(args.userId, index.projectId, dir)
          ),
          next: null
        };
      }
      const path = index.resolver.directoryOfParent(args.parentId);
      const contents = await listProjectDirectory(index, path);
      const page = pageAssetTree(contents.assets, pageSize, args.cursor);
      const directories =
        args.cursor === undefined
          ? contents.directories.map((dir) =>
              directoryAsAsset(args.userId, index.projectId, dir)
            )
          : [];
      return {
        assets: [...directories, ...page.items],
        next: page.next
      };
    }

    const effectiveParentId =
      !args.flat &&
      args.parentId === undefined &&
      !args.contentType &&
      !args.workflowId &&
      !args.nodeId &&
      !args.jobId &&
      !args.timelineId &&
      !args.favorite &&
      args.projectId === undefined
        ? args.userId
        : args.parentId;

    const collected: Asset[] = [];
    let cursor = args.cursor;
    let nextCursor: string | null = null;
    for (;;) {
      const remaining = pageSize - collected.length;
      const [page, rawNext] = await Asset.paginate(args.userId, {
        parentId: effectiveParentId,
        projectId: args.projectId,
        contentType: args.contentType,
        workflowId: args.workflowId,
        nodeId: args.nodeId,
        jobId: args.jobId,
        timelineId: args.timelineId,
        favorite: args.favorite,
        startKey: cursor,
        limit: remaining
      });
      const visible = args.includeSystemEntities
        ? page
        : page.filter((asset) => !isSystemEntityMetadata(asset.metadata));
      collected.push(...visible);
      nextCursor = rawNext || null;
      const filteredAny = visible.length < page.length;
      if (
        !filteredAny ||
        !nextCursor ||
        nextCursor === cursor ||
        collected.length >= pageSize ||
        page.length === 0
      ) {
        break;
      }
      cursor = nextCursor;
    }
    return { assets: collected, next: nextCursor };
  }

  async listRecursive(
    args: ListRecursiveAssetsInput
  ): Promise<{ assets: Asset[]; next?: string | null }> {
    const directory = parseProjectDirectoryId(args.id);
    const projectId = directory?.projectId ?? args.projectId;
    if (listsByDirectory(projectId)) {
      if (directory) {
        await requireOwnProject(args.userId, directory.projectId);
      } else {
        const p1 = getDbType() === "postgres" ? "$1" : "?";
        const { rows } = await executeRawQuery(
          `SELECT user_id, deleted_at FROM projects WHERE id = ${p1} LIMIT 1`,
          [projectId]
        );
        if (
          rows.length > 0 &&
          (rows[0]!["user_id"] !== args.userId || rows[0]!["deleted_at"] !== null)
        ) {
          return { assets: [], next: null };
        }
      }
      const index = await loadProjectDirectoryIndex(args.userId, projectId);
      const tree = await listProjectDirectoryTree(
        index,
        index.resolver.directoryOfParent(args.id),
        {
          directories: args.pageSize === undefined || args.cursor === undefined
        }
      );
      const folders = tree.directories.map((dir) =>
        directoryAsAsset(args.userId, projectId, dir)
      );
      if (args.pageSize === undefined) {
        return { assets: [...folders, ...tree.assets], next: null };
      }
      const page = pageAssetTree(tree.assets, args.pageSize, args.cursor);
      return {
        assets: [
          ...(args.cursor === undefined ? folders : []),
          ...page.items
        ],
        next: page.next
      };
    }

    const collected = await this.collectLegacyRecursive(
      args.userId,
      args.id,
      args.projectId
    );
    if (args.pageSize === undefined) {
      return { assets: collected, next: null };
    }
    const page = pageAssetTree(collected, args.pageSize, args.cursor);
    return { assets: page.items, next: page.next };
  }

  async findByWorkspacePath(args: {
    userId: string;
    projectId: string;
    path: string;
  }): Promise<Asset | null> {
    const normalized = args.path
      .replaceAll("\\", "/")
      .replace(/^(\.\/)+/, "")
      .replace(/^\/+/, "");
    if (!normalized || normalized.split("/").includes("..")) {
      return null;
    }
    const [asset] = await Asset.findByWorkspacePath(
      args.userId,
      args.projectId,
      normalized
    );
    return asset ?? null;
  }

  async localPath(args: {
    userId: string;
    id: string;
    includeExternal?: boolean;
  }): Promise<string | null> {
    const asset = await Asset.find(args.userId, args.id);
    if (!asset || asset.content_type === "folder") {
      return null;
    }
    if (asset.workspace_path) {
      const file = await projectAssetFile(asset);
      return file ? localProjectAssetPath(file) : null;
    }
    if (asset.external_path) {
      if (
        !args.includeExternal ||
        !this.isExternalPathsAllowed(args.userId, undefined)
      ) {
        return null;
      }
      return verifiedExternalPath(asset);
    }
    return localAssetPath(
      this.getAdapter(),
      asset.user_id || args.userId,
      asset.id,
      asset.content_type
    );
  }

  async readBytes(args: {
    userId: string;
    id: string;
  }): Promise<{ asset: Asset; bytes: Uint8Array } | null> {
    const asset = await Asset.find(args.userId, args.id);
    if (!asset || asset.content_type === "folder") {
      return null;
    }
    if (asset.workspace_path) {
      const file = await projectAssetFile(asset);
      if (!file) {
        return null;
      }
      const bytes = await file.workspace.read(file.path);
      return bytes ? { asset, bytes } : null;
    }
    if (asset.external_path) {
      if (!this.isExternalPathsAllowed(args.userId, undefined)) {
        return null;
      }
      const verified = await verifiedExternalPath(asset);
      if (!verified) {
        return null;
      }
      const bytes = new Uint8Array(await readFile(verified));
      return { asset, bytes };
    }
    const bytes = await retrieveAssetBytes(
      this.getAdapter(),
      asset.user_id || args.userId,
      asset.id,
      asset.content_type
    );
    return bytes ? { asset, bytes } : null;
  }

  // ── Create / stage / commit ─────────────────────────────────────────────

  async save(input: SaveAssetInput): Promise<Asset> {
    const { asset } = await this.saveDetailed(input);
    return asset;
  }

  async saveDetailed(
    input: SaveAssetInput
  ): Promise<{ asset: Asset; replayed: boolean }> {
    if (!input.name || input.name.trim().length === 0) {
      throw new AssetValidationError("Asset name is required");
    }
    if (input.id !== undefined && input.existingAssetId !== undefined) {
      throw new AssetValidationError(
        "Pass either existingAssetId or id, not both"
      );
    }
    if (input.id !== undefined) {
      assertStrictAssetId(input.id, "id");
    }
    const contentType = normalizeAssetContentType(input.contentType, input.name);

    // Row-only metadata asset (no bytes).
    if (!input.source) {
      if (input.id !== undefined) {
        const replayed = await Asset.find(input.userId, input.id);
        if (replayed) {
          return { asset: replayed, replayed: true };
        }
      }
      const provenance = input.provenance ?? {};
      const asset = new Asset({
        ...(input.id !== undefined && { id: input.id }),
        user_id: input.userId,
        project_id: input.projectId ?? "default",
        parent_id: input.parentId ?? input.userId,
        name: input.name,
        content_type: contentType,
        size: input.size ?? null,
        duration: input.duration ?? null,
        workflow_id: provenance.workflow_id ?? null,
        node_id: provenance.node_id ?? null,
        job_id: provenance.job_id ?? null,
        timeline_id: provenance.timeline_id ?? null,
        sketch_document_id: provenance.sketch_document_id ?? null,
        metadata: stripPendingUploadMetadata(input.metadata) ?? null
      });
      if (input.id !== undefined) {
        // Insert-only for caller-supplied stable IDs so a PK conflict can never
        // overwrite another tenant's asset row (TS-1).
        const inserted = await asset.insertIfAbsent();
        if (!inserted) {
          const ownedReplay = await Asset.find(input.userId, input.id);
          if (ownedReplay) {
            return { asset: ownedReplay, replayed: true };
          }
          throw new AssetConflictError("Asset id is already in use");
        }
        return { asset, replayed: false };
      }
      await asset.save();
      return { asset, replayed: false };
    }

    // Fast idempotent replay check before consuming streams or staging files.
    if (input.id !== undefined) {
      const replayed = await Asset.find(input.userId, input.id);
      if (replayed) {
        if (input.source.kind === "stream") {
          await input.source.stream[Symbol.asyncIterator]().return?.();
        }
        return { asset: replayed, replayed: true };
      }
    }

    // Staged path when the caller requests `onStaged` lease handoff.
    if (input.onStaged) {
      const staged = await this.stage({
        userId: input.userId,
        projectId: input.projectId,
        name: input.name,
        contentType,
        directory: input.directory,
        path: input.path,
        assetId: input.id
      });
      if (staged.replayed) {
        if (input.source.kind === "stream") {
          await input.source.stream[Symbol.asyncIterator]().return?.();
        }
        return this.commitStaged({
          userId: input.userId,
          handle: staged.handle
        });
      }
      let commitSource: AssetBytesSource | undefined;
      try {
        if (staged.stagingPath) {
          await this.fillStagingFile(staged.stagingPath, input.source);
        } else {
          const bytes = await sourceToBytes(input.source);
          commitSource = { kind: "bytes", bytes };
        }
        await input.onStaged(staged);
      } catch (error) {
        await this.discardStaged({
          userId: input.userId,
          handle: staged.handle
        }).catch(() => undefined);
        throw error;
      }
      try {
        return await this.commitStaged({
          userId: input.userId,
          handle: staged.handle,
          source: commitSource,
          parentId: input.parentId,
          provenance: input.provenance,
          metadata: input.metadata,
          duration: input.duration
        });
      } catch (error) {
        await this.discardStaged({
          userId: input.userId,
          handle: staged.handle
        }).catch(() => undefined);
        throw error;
      }
    }

    let existingAsset: Asset | undefined;
    if (input.existingAssetId !== undefined) {
      const found = await Asset.find(input.userId, input.existingAssetId);
      if (!found) {
        throw new AssetNotFoundError("Asset not found");
      }
      existingAsset = found;
    }

    let tempStagingPath: string | null = null;
    try {
      let fileArg: { bytes: Uint8Array } | { localPath: string };
      if (input.source.kind === "bytes") {
        fileArg = { bytes: input.source.bytes };
      } else if (input.source.kind === "file") {
        fileArg = { localPath: input.source.localPath };
      } else {
        const folder = await requireProjectFolder(
          input.projectId,
          input.userId
        ).catch((error) => mapFolderError(error));
        if (folder.workspace.localDir) {
          const stagingDir = await ensureLocalStagingDir(folder.workspace.localDir);
          tempStagingPath = join(stagingDir, `${createTimeOrderedUuid()}.part`);
          const createdHandle = await open(tempStagingPath, "wx", 0o600);
          await createdHandle.close();
          await writeStreamToSafeStagingFile(
            tempStagingPath,
            input.source.stream,
            input.source.signal
          );
          fileArg = { localPath: tempStagingPath };
        } else {
          const bytes = await collectStreamBytes(
            input.source.stream,
            input.source.signal
          );
          fileArg = { bytes };
        }
      }

      let replayed = false;
      const saveArgs: SaveProjectAssetArgs = {
        ...fileArg,
        projectId: input.projectId,
        userId: input.userId,
        name: input.name,
        contentType,
        ...(input.directory !== undefined && { directory: input.directory }),
        ...(input.path !== undefined && { path: input.path }),
        parentId: input.parentId ?? input.userId,
        ...(input.provenance !== undefined && { provenance: input.provenance }),
        ...(input.metadata !== undefined && {
          metadata: stripPendingUploadMetadata(input.metadata)
        }),
        ...(input.id !== undefined && { id: input.id }),
        ...(existingAsset !== undefined && { asset: existingAsset }),
        duration: input.duration ?? null,
        skipMediaDerivation: true,
        onReplayed: () => {
          replayed = true;
        }
      };
      const asset = await saveProjectAsset(saveArgs);
      return { asset, replayed };
    } catch (error) {
      return mapFolderError(error);
    } finally {
      if (tempStagingPath) {
        await rm(tempStagingPath, { force: true }).catch(() => undefined);
      }
    }
  }

  async stage(input: StageAssetInput): Promise<StagedAssetHandle> {
    if (!input.name || input.name.trim().length === 0) {
      throw new AssetValidationError("Stage requires a non-empty asset name");
    }
    if (input.assetId !== undefined) {
      assertStrictAssetId(input.assetId, "assetId");
    }
    const contentType = normalizeAssetContentType(input.contentType, input.name);

    if (input.assetId !== undefined && !input.replaceAssetId) {
      const existing = await Asset.find(input.userId, input.assetId);
      if (existing) {
        return {
          handle: input.assetId,
          assetId: existing.id,
          stagingPath: null,
          replayed: true
        };
      }
    }

    let projectId = input.projectId ?? null;
    let assetId = input.assetId ?? createTimeOrderedUuid();
    let handle = assetId;

    if (input.replaceAssetId) {
      const target = await Asset.find(input.userId, input.replaceAssetId);
      if (!target) {
        throw new AssetNotFoundError("Asset not found");
      }
      assertWritable(target);
      if (target.external_path) {
        throw new AssetValidationError(
          "This asset references a file in place. Relink it to another file instead of replacing its data"
        );
      }
      projectId = target.project_id;
      assetId = target.id;
      handle = createTimeOrderedUuid();
    }

    const folder = await requireProjectFolder(projectId, input.userId).catch(
      (error) => mapFolderError(error)
    );

    let stagingPath: string | null = null;
    if (folder.workspace.localDir) {
      const stagingDir = await ensureLocalStagingDir(folder.workspace.localDir);
      stagingPath = join(stagingDir, `${handle}.part`);
      const fileHandle = await open(stagingPath, "wx", 0o600);
      await fileHandle.close();
    }

    this.stagedHandles.set(handle, {
      handle,
      assetId,
      userId: input.userId,
      projectId: folder.projectId,
      name: input.name,
      contentType,
      directory: input.directory,
      path: input.path,
      replaceAssetId: input.replaceAssetId,
      stagingPath
    });

    return { handle, assetId, stagingPath, replayed: false };
  }

  async commitStaged(
    input: CommitStagedAssetInput
  ): Promise<{ asset: Asset; replayed: boolean }> {
    const entry = this.stagedHandles.get(input.handle);
    if (!entry || entry.userId !== input.userId) {
      const committed = this.committedHandles.get(input.handle);
      if (committed && committed.userId === input.userId) {
        const replayed = await Asset.find(input.userId, committed.assetId);
        if (replayed) {
          const replayResult = { asset: replayed, replayed: true };
          input.onCommitted?.(replayResult);
          return replayResult;
        }
      }
      const existing = await Asset.find(input.userId, input.handle);
      if (existing) {
        const replayResult = { asset: existing, replayed: true };
        input.onCommitted?.(replayResult);
        return replayResult;
      }
      throw new AssetNotFoundError("No staged file has this handle");
    }

    let resolvedSource: AssetBytesSource;
    if (input.source) {
      resolvedSource = input.source;
    } else if (entry.stagingPath) {
      const info = await stat(entry.stagingPath).catch(() => null);
      if (!info || !info.isFile()) {
        throw new AssetNotFoundError("The staging file is gone");
      }
      resolvedSource = { kind: "file", localPath: entry.stagingPath };
    } else {
      throw new AssetValidationError(
        "Committing a staged handle on a virtual workspace requires a source"
      );
    }

    let asset: Asset;
    let replayed = false;
    if (entry.replaceAssetId) {
      asset = await this.update({
        userId: input.userId,
        id: entry.replaceAssetId,
        contentType: input.contentType,
        metadata: input.metadata ?? undefined,
        expectedUpdatedAt: input.expectedUpdatedAt,
        duration: input.duration,
        source: resolvedSource
      });
    } else {
      const effectiveContentType = input.contentType
        ? normalizeAssetContentType(input.contentType, entry.name)
        : entry.contentType;
      const fileArg: { bytes: Uint8Array } | { localPath: string } =
        resolvedSource.kind === "file"
          ? { localPath: resolvedSource.localPath }
          : { bytes: await sourceToBytes(resolvedSource) };

      const saveArgs: SaveProjectAssetArgs = {
        ...fileArg,
        projectId: entry.projectId,
        userId: entry.userId,
        name: entry.name,
        contentType: effectiveContentType,
        ...(entry.directory !== undefined && { directory: entry.directory }),
        ...(entry.path !== undefined && { path: entry.path }),
        parentId: input.parentId ?? entry.userId,
        ...(input.provenance !== undefined && { provenance: input.provenance }),
        ...(input.metadata !== undefined && {
          metadata: stripPendingUploadMetadata(input.metadata)
        }),
        id: entry.assetId,
        duration: input.duration ?? null,
        skipMediaDerivation: true,
        onReplayed: () => {
          replayed = true;
        }
      };
      try {
        asset = await saveProjectAsset(saveArgs);
      } catch (error) {
        mapFolderError(error);
      }
    }

    this.stagedHandles.delete(input.handle);
    this.recordCommittedHandle(input.handle, input.userId, asset.id);
    if (entry.stagingPath) {
      await rm(entry.stagingPath, { force: true }).catch(() => undefined);
    }
    const result = { asset, replayed };
    input.onCommitted?.(result);
    return result;
  }

  async discardStaged(args: { userId: string; handle: string }): Promise<void> {
    const entry = this.stagedHandles.get(args.handle);
    if (entry && entry.userId === args.userId) {
      this.stagedHandles.delete(args.handle);
      if (entry.stagingPath) {
        await rm(entry.stagingPath, { force: true }).catch(() => undefined);
      }
      return;
    }
    const committed = this.committedHandles.get(args.handle);
    if (committed && committed.userId === args.userId) {
      throw new AssetConflictError("The handle reached an import");
    }
    const existing = await Asset.find(args.userId, args.handle);
    if (existing) {
      throw new AssetConflictError("The handle reached an import");
    }
    throw new AssetNotFoundError("No staged file has this handle");
  }

  async createFolder(args: {
    userId: string;
    projectId?: string | null;
    parentId: string;
    name: string;
  }): Promise<Asset> {
    if (!args.name || args.name.trim().length === 0) {
      throw new AssetValidationError("Folder name is required");
    }
    const projectId = args.projectId ?? "default";
    if (listsByDirectory(projectId)) {
      await requireOwnProject(args.userId, projectId);
      const parentPath = await directoryOfNewParent(
        args.userId,
        projectId,
        args.parentId || args.userId
      );
      if (parentPath === null) {
        throw new AssetValidationError("Parent folder not found");
      }
      try {
        const createdPath = await createProjectDirectory(
          args.userId,
          projectId,
          parentPath,
          args.name
        );
        return directoryAsAsset(args.userId, projectId, {
          path: createdPath,
          modifiedAt: Date.now()
        });
      } catch (error) {
        mapFolderError(error);
      }
    }

    const parentId = args.parentId || args.userId;
    if (parentId !== args.userId) {
      const parent = await Asset.find(args.userId, parentId);
      if (!parent || parent.content_type !== "folder") {
        throw new AssetValidationError("Parent folder not found");
      }
    }
    return Asset.create<Asset>({
      user_id: args.userId,
      project_id: projectId,
      parent_id: parentId,
      name: args.name,
      content_type: "folder"
    });
  }

  // ── Mutate / delete ─────────────────────────────────────────────────────

  async update(input: UpdateAssetInput): Promise<Asset> {
    const dirRef = parseProjectDirectoryId(input.id);
    if (dirRef) {
      return this.updateDirectory(input.userId, dirRef, input);
    }

    const initial = await Asset.find(input.userId, input.id);
    if (!initial) {
      throw new AssetNotFoundError("Asset not found");
    }

    return withAssetLock(input.userId, initial.id, async () => {
      const asset = await Asset.find(input.userId, initial.id);
      if (!asset) {
        throw new AssetNotFoundError("Asset not found");
      }
      assertWritable(asset);
      if (
        input.expectedUpdatedAt !== undefined &&
        asset.updated_at !== input.expectedUpdatedAt
      ) {
        throw new AssetConflictError(
          "Asset was modified since last read (optimistic concurrency conflict)"
        );
      }
      if (input.expectedMetadata !== undefined && input.source !== undefined) {
        throw new AssetValidationError(
          "Conditional metadata updates cannot replace asset data"
        );
      }
      if (
        input.expectedMetadata !== undefined &&
        !isDeepStrictEqual(asset.metadata, input.expectedMetadata)
      ) {
        throw new AssetConflictError(
          "Asset metadata changed. Reload it and try again."
        );
      }

      const isExternal = Boolean(asset.external_path);
      if (isExternal && input.source !== undefined) {
        throw new AssetValidationError(
          "This asset references a file in place. Relink it to another file instead of replacing its data"
        );
      }

      const bytes = input.source ? await sourceToBytes(input.source) : null;
      const previousUpdatedAt = asset.updated_at;

      const hasProjectFile = Boolean(asset.workspace_path);
      if (input.name !== undefined) {
        asset.name = input.name;
      }
      if (input.contentType !== undefined) {
        const nextType = normalizeAssetContentType(input.contentType, asset.name);
        const changesExtension =
          getAssetFileName(asset.id, nextType) !==
          getAssetFileName(asset.id, asset.content_type);
        if (changesExtension && bytes === null) {
          throw new AssetValidationError(
            "Changing content_type to a different file type requires re-uploading the asset data"
          );
        }
        asset.content_type = nextType;
      }

      let targetDirectory: string | null = null;
      const normalizedParentId =
        input.parentId === null ? input.userId : input.parentId;
      if (normalizedParentId !== undefined) {
        const parsedParentDir = parseProjectDirectoryId(normalizedParentId);
        const personalProjectId = `personal:${input.userId}`;
        const effectiveDirProjectId =
          asset.project_id === "default" &&
          parsedParentDir?.projectId === personalProjectId
            ? personalProjectId
            : asset.project_id;
        targetDirectory = listsByDirectory(effectiveDirProjectId)
          ? await directoryOfNewParent(
              input.userId,
              effectiveDirProjectId,
              normalizedParentId
            )
          : null;
        if (targetDirectory === null) {
          asset.parent_id = await resolveValidParent(
            input.userId,
            asset,
            normalizedParentId
          );
        } else if (!hasProjectFile) {
          asset.parent_id = directoryFolderId(
            input.userId,
            effectiveDirProjectId,
            targetDirectory
          );
        } else {
          asset.parent_id = parsedParentDir
            ? input.userId
            : await resolveValidParent(
                input.userId,
                asset,
                normalizedParentId
              );
        }
      }

      if (input.metadata !== undefined) {
        asset.metadata = isExternal
          ? keepFingerprint(input.metadata, asset.metadata, EXTERNAL_OWNED_KEYS)
          : hasProjectFile
            ? keepFingerprint(input.metadata, asset.metadata, [
                ...WORKSPACE_SERVER_KEYS,
                ...COPY_SOURCE_KEYS
              ])
            : keepFingerprint(
                input.metadata,
                asset.metadata,
                WORKSPACE_SERVER_KEYS
              );
      }
      if (input.tags !== undefined) {
        asset.metadata = {
          ...(asset.metadata ?? {}),
          tags: normalizeSearchTags(input.tags)
        };
      }
      if (input.sketchDocumentId !== undefined) {
        asset.sketch_document_id = input.sketchDocumentId;
      }
      if (input.timelineId !== undefined) {
        asset.timeline_id = input.timelineId;
      }
      if (input.favorite !== undefined) {
        asset.favorite = input.favorite;
      }
      if (input.size !== undefined && !isExternal && !hasProjectFile) {
        asset.size = input.size;
      }
      if (input.duration !== undefined) {
        asset.duration = input.duration;
      }

      const saveRow = async (): Promise<void> => {
        await waitForNextMillisecond(previousUpdatedAt);
        if (
          input.expectedUpdatedAt !== undefined ||
          input.expectedMetadata !== undefined
        ) {
          const saveIfMatches = asset.saveIfMatches;
          if (saveIfMatches) {
            const saved = await saveIfMatches.call(asset, {
              expectedUpdatedAt: input.expectedUpdatedAt,
              expectedMetadata: input.expectedMetadata
            });
            if (!saved) {
              throw new AssetConflictError(
                input.expectedMetadata !== undefined
                  ? "Asset metadata changed. Reload it and try again."
                  : "Asset was modified since last read (optimistic concurrency conflict)"
              );
            }
            return;
          }
        }
        await asset.save();
      };

      if (bytes !== null) {
        const previousMs = Date.parse(asset.updated_at);
        asset.updated_at = new Date(
          Number.isFinite(previousMs)
            ? Math.max(Date.now(), previousMs + 1)
            : Date.now()
        ).toISOString();
      }

      // Legacy asset without project file or external path.
      if (!hasProjectFile && !isExternal) {
        if (bytes !== null) {
          let removedUndoDocs: Array<{ kind: string; documentId: string }> = [];
          const outcome = await storeLegacyAssetBytes(asset, async () => {
            const adapter = this.getAdapter();
            const key = getAssetStorageKey(
              asset.user_id,
              asset.id,
              asset.content_type
            );
            const hasCas =
              input.expectedUpdatedAt !== undefined ||
              input.expectedMetadata !== undefined;
            const previousBytes = hasCas
              ? await adapter.retrieve(adapter.uriForKey(key)).catch(() => null)
              : null;
            await adapter.store(key, bytes, asset.content_type);
            asset.size = bytes.byteLength;
            await waitForNextMillisecond(previousUpdatedAt);
            try {
              removedUndoDocs = await runInDbTransaction(async () => {
                const locked = isDatabaseInitialized()
                  ? getDbType() === "postgres"
                    ? await lockAssetRowForUpdate(asset.user_id, asset.id)
                    : await Asset.find(asset.user_id, asset.id)
                  : null;
                if (isDatabaseInitialized() && !locked) {
                  throw new AssetNotFoundError("Asset not found");
                }
                if (
                  locked &&
                  input.expectedUpdatedAt !== undefined &&
                  locked.updated_at !== input.expectedUpdatedAt
                ) {
                  throw new AssetConflictError(
                    "Asset was modified since last read (optimistic concurrency conflict)"
                  );
                }
                if (
                  locked &&
                  input.expectedMetadata !== undefined &&
                  !isDeepStrictEqual(locked.metadata, input.expectedMetadata)
                ) {
                  throw new AssetConflictError(
                    "Asset metadata changed. Reload it and try again."
                  );
                }
                const beforeRevision = isDatabaseInitialized()
                  ? ((await Asset.find(asset.user_id, asset.id))?.revision ?? 0)
                  : (asset.revision ?? 0);
                asset.revision = beforeRevision + 1;
                await saveRow();
                return recordAssetByteReplacementLiveRevision({
                  asset,
                  beforeRevision,
                  nextRevision: asset.revision
                });
              });
            } catch (error) {
              if (previousBytes) {
                await adapter
                  .store(key, previousBytes, asset.content_type)
                  .catch(() => undefined);
              }
              throw error;
            }
          });
          if (outcome === "stored") {
            await notifyUndoEntriesRemoved({
              userId: asset.user_id,
              removed: removedUndoDocs
            });
            await this.deleteDerivedObjects(asset);
            return asset;
          }
          // Fall through: legacy bytes were moved into the project folder while waiting.
        } else {
          await saveRow();
          return asset;
        }
      }

      const fileChanges: ProjectAssetFileChange[] = [];
      const isPostgres = isDatabaseInitialized() && getDbType() === "postgres";
      let committedInTx = false;
      let removedUndoDocs: Array<{ kind: string; documentId: string }> = [];
      try {
        if (bytes !== null) {
          const replaced = await replaceProjectAssetBytes(asset, bytes, {
            skipThumbnail: true,
            ...(targetDirectory !== null && { directory: targetDirectory }),
            ...(input.name !== undefined && { name: input.name })
          });
          if (!replaced) {
            throw new AssetUnavailableError(
              `Asset ${asset.id} has no file to write its bytes to`
            );
          }
          fileChanges.push(replaced);
        } else {
          if (targetDirectory !== null && asset.workspace_path) {
            const moved = await moveProjectAssetToDirectory(
              asset,
              targetDirectory
            );
            if (moved) {
              fileChanges.push(moved);
            }
          }
          if (input.name !== undefined && asset.workspace_path) {
            const renamed = await renameProjectAssetFile(asset, input.name);
            if (renamed) {
              fileChanges.push(renamed);
            }
          }
        }

        const persistRow = async (): Promise<void> => {
          if (moveTargetOf(asset) === null) {
            await saveRow();
          } else {
            await withLockedAssetRow(asset, async (current) => {
              if (!current) {
                throw new AssetNotFoundError("Asset not found");
              }
              asset.metadata = keepFingerprint(
                asset.metadata ?? {},
                current.metadata,
                WORKSPACE_MOVE_KEYS
              );
              await saveRow();
            });
          }
        };

        if (bytes !== null) {
          await waitForNextMillisecond(previousUpdatedAt);
          removedUndoDocs = await runInDbTransaction(async () => {
            const locked = isDatabaseInitialized()
              ? isPostgres
                ? await lockAssetRowForUpdate(asset.user_id, asset.id)
                : await Asset.find(asset.user_id, asset.id)
              : null;
            if (isDatabaseInitialized() && !locked) {
              throw new AssetNotFoundError("Asset not found");
            }
            if (
              locked &&
              input.expectedUpdatedAt !== undefined &&
              locked.updated_at !== input.expectedUpdatedAt
            ) {
              throw new AssetConflictError(
                "Asset was modified since last read (optimistic concurrency conflict)"
              );
            }
            if (
              locked &&
              input.expectedMetadata !== undefined &&
              !isDeepStrictEqual(locked.metadata, input.expectedMetadata)
            ) {
              throw new AssetConflictError(
                "Asset metadata changed. Reload it and try again."
              );
            }
            const beforeRevision = isDatabaseInitialized()
              ? ((await Asset.find(asset.user_id, asset.id))?.revision ?? 0)
              : (asset.revision ?? 0);
            asset.revision = beforeRevision + 1;
            await persistRow();
            const removed = await recordAssetByteReplacementLiveRevision({
              asset,
              beforeRevision,
              nextRevision: asset.revision
            });
            if (isPostgres) {
              for (const change of fileChanges) {
                await change.commit();
              }
              committedInTx = true;
            }
            return removed;
          });
        } else {
          await persistRow();
        }
      } catch (error) {
        if (!committedInTx) {
          for (const change of fileChanges.reverse()) {
            await change.undo();
          }
        }
        mapFolderError(error);
      }
      if (!committedInTx) {
        for (const change of fileChanges) {
          await change.commit();
        }
      }
      if (bytes !== null) {
        await notifyUndoEntriesRemoved({
          userId: asset.user_id,
          removed: removedUndoDocs
        });
        await this.deleteDerivedObjects(asset);
      }
      return asset;
    });
  }

  async delete(args: {
    userId: string;
    id: string;
    force?: boolean;
    clearUndoReferences?: boolean;
  }): Promise<{ deleted_asset_ids: string[] }> {
    const force = args.force === true;
    const clearUndoReferences = args.clearUndoReferences === true;
    const directory = parseProjectDirectoryId(args.id);
    if (directory) {
      await requireOwnProject(args.userId, directory.projectId);
      try {
        const deleted = await this.deleteProjectDirectory(
          args.userId,
          directory,
          force,
          clearUndoReferences
        );
        return { deleted_asset_ids: [...deleted, args.id] };
      } catch (error) {
        mapFolderError(error);
      }
    }

    const found = await Asset.find(args.userId, args.id);
    if (!found) {
      throw new AssetNotFoundError("Asset not found");
    }
    assertWritable(found);

    try {
      if (found.content_type === "folder" && listsByDirectory(found.project_id)) {
        const folders = await Asset.listFolders(args.userId);
        const path = new ProjectDirectoryResolver(
          found.project_id,
          new Map(folders.map((row) => [row.id, row]))
        ).pathOfFolder(found);
        const deleted = await this.deleteProjectDirectory(
          args.userId,
          { projectId: found.project_id, path },
          force,
          clearUndoReferences
        );
        return { deleted_asset_ids: deleted };
      }
      if (found.content_type === "folder") {
        const deleted = await this.deleteLegacyFolderTree(
          args.userId,
          found.id,
          force,
          clearUndoReferences
        );
        return { deleted_asset_ids: deleted };
      }

      return await withAssetLock(args.userId, found.id, async () => {
        const deletedId = await this.deleteAssetAtomically(
          found,
          force,
          clearUndoReferences
        );
        return { deleted_asset_ids: [deletedId] };
      });
    } catch (error) {
      mapFolderError(error);
    }
  }

  // ── External & cross-project ────────────────────────────────────────────

  async createExternal(input: CreateExternalAssetInput): Promise<Asset> {
    this.assertExternalPathsAllowed(
      input.userId,
      undefined,
      "External asset references are not supported on virtual, cloud, or multi-tenant workspaces"
    );
    const projectId = input.projectId ?? "default";
    if (projectId !== "default") {
      await requireOwnProject(input.userId, projectId);
    }
    const folder = await requireProjectFolder(projectId, input.userId).catch(
      () => null
    );
    this.assertExternalPathsAllowed(
      input.userId,
      folder ? folder.workspace.localDir : undefined,
      "External asset references are not supported on virtual, cloud, or multi-tenant workspaces"
    );

    const file = await this.resolveLocalExternalFile(input.path);

    for (const existing of await Asset.findByExternalPath(
      input.userId,
      file.path
    )) {
      const meta = existing.metadata ?? {};
      if (
        existing.project_id === projectId &&
        meta["external_size"] === file.size &&
        meta["external_mtime"] === file.mtimeMs
      ) {
        return existing;
      }
    }

    const name = input.name ?? basename(file.path);
    const contentType = normalizeAssetContentType(input.contentType ?? "", name);
    return Asset.create<Asset>({
      user_id: input.userId,
      name,
      content_type: contentType,
      parent_id: input.parentId || input.userId,
      workflow_id: input.workflowId ?? null,
      project_id: projectId,
      size: file.size,
      duration: input.duration ?? null,
      external_path: file.path,
      metadata: {
        ...(stripPendingUploadMetadata(input.metadata) ?? {}),
        external_size: file.size,
        external_mtime: file.mtimeMs
      }
    });
  }

  async relink(args: {
    userId: string;
    id: string;
    path: string;
    duration?: number | null;
  }): Promise<Asset> {
    const initial = await Asset.find(args.userId, args.id);
    if (!initial) {
      throw new AssetNotFoundError("Asset not found");
    }

    return withAssetLock(args.userId, initial.id, async () => {
      const asset = await Asset.find(args.userId, initial.id);
      if (!asset) {
        throw new AssetNotFoundError("Asset not found");
      }
      assertWritable(asset);
      const previousUpdatedAt = asset.updated_at;

      if (asset.workspace_path) {
        try {
          const source = await this.resolveProjectRelinkSource(asset, args.path);
          assertSameMediaKind(
            asset,
            basename("path" in source ? source.path : source.localPath)
          );
          await waitForNextMillisecond(previousUpdatedAt);
          await relinkProjectAsset(asset, source, {
            duration: args.duration,
            skipDurationProbe: true
          });
        } catch (error) {
          mapFolderError(error);
        }
      } else if (asset.external_path) {
        this.assertExternalPathsAllowed(
          args.userId,
          undefined,
          "External asset relinking is not supported on virtual, cloud, or multi-tenant workspaces"
        );
        const folder = await requireProjectFolder(
          asset.project_id,
          args.userId
        ).catch(() => null);
        this.assertExternalPathsAllowed(
          args.userId,
          folder ? folder.workspace.localDir : undefined,
          "External asset relinking is not supported on virtual, cloud, or multi-tenant workspaces"
        );
        const file = await this.resolveLocalExternalFile(args.path);
        assertSameMediaKind(asset, basename(file.path));
        await waitForNextMillisecond(previousUpdatedAt);
        asset.external_path = file.path;
        asset.size = file.size;
        asset.duration = args.duration ?? null;
        asset.metadata = {
          ...(asset.metadata ?? {}),
          external_size: file.size,
          external_mtime: file.mtimeMs
        };
        await asset.save();
      } else {
        throw new AssetValidationError(
          "Only an asset that references a file can be relinked"
        );
      }

      await this.deleteDerivedObjects(asset);
      return asset;
    });
  }

  async collectLinked(args: {
    userId: string;
    projectId: string;
    signal?: AbortSignal;
  }): Promise<CollectLinkedAssetsResult> {
    this.assertExternalPathsAllowed(
      args.userId,
      undefined,
      "Collecting linked external files is not supported on virtual, cloud, or multi-tenant workspaces"
    );
    const folder = await requireProjectFolder(args.projectId, args.userId).catch(
      (error) => mapFolderError(error)
    );
    this.assertExternalPathsAllowed(
      args.userId,
      folder.workspace.localDir,
      "Collecting linked external files is not supported on virtual, cloud, or multi-tenant workspaces"
    );
    try {
      return await collectLinkedAssets({
        userId: args.userId,
        projectId: args.projectId,
        signal: args.signal
      });
    } catch (error) {
      mapFolderError(error);
    }
  }

  async copyToProject(args: {
    userId: string;
    assetId: string;
    projectId: string;
  }): Promise<{ asset: Asset; copied: boolean }> {
    const source = await Asset.find(args.userId, args.assetId);
    if (!source) {
      throw new AssetNotFoundError(`Asset ${args.assetId} was not found`);
    }
    try {
      return await copyAssetToProject({
        userId: args.userId,
        assetId: source.id,
        projectId: args.projectId,
        adapter: this.getAdapter(),
        skipMediaDerivation: true
      });
    } catch (error) {
      if (error instanceof AssetCopyError) {
        if (error.message.includes("was not found")) {
          throw new AssetNotFoundError(error.message);
        }
        throw new AssetValidationError(error.message);
      }
      mapFolderError(error);
    }
  }

  async moveToProject(args: {
    userId: string;
    assetId: string;
    projectId: string;
  }): Promise<Asset> {
    const initial = await Asset.find(args.userId, args.assetId);
    if (!initial) {
      throw new AssetNotFoundError("Asset not found");
    }

    return withAssetLock(args.userId, initial.id, async () => {
      const asset = await Asset.find(args.userId, initial.id);
      if (!asset) {
        throw new AssetNotFoundError("Asset not found");
      }
      assertWritable(asset);
      if (asset.project_id === args.projectId) {
        return asset;
      }
      if (!asset.workspace_path) {
        asset.project_id = args.projectId;
        await asset.save();
        return asset;
      }
      let move: ProjectAssetFileChange;
      try {
        move = await moveProjectAssetFile(asset, args.projectId);
      } catch (error) {
        mapFolderError(error);
      }
      try {
        await asset.save();
      } catch (error) {
        await move.undo();
        mapFolderError(error);
      }
      await move.commit();
      return asset;
    });
  }

  // ── Maintenance ─────────────────────────────────────────────────────────

  async rescan(args: {
    userId: string;
    projectId: string;
    pruneMissing?: boolean;
    reconcile?: boolean;
  }): Promise<RescanAssetsResult> {
    const folder = await requireProjectFolder(args.projectId, args.userId).catch(
      (error) => mapFolderError(error)
    );
    const { workspace, projectId } = folder;
    const nested = new NestedFolders(workspace);
    const rows = (await Asset.listProjectFiles(args.userId, projectId)).filter(
      (row) => row.content_type !== "folder" && Boolean(row.workspace_path)
    );

    let updated = 0;
    let missing = 0;
    let pruned = 0;
    let errors = 0;

    for (const row of rows) {
      const rawPath = row.workspace_path;
      if (!rawPath) {
        continue;
      }
      let key: string;
      try {
        key = workspace.key(rawPath);
      } catch {
        errors += 1;
        continue;
      }
      if (await nested.holds(key)) {
        errors += 1;
        continue;
      }
      let info: Awaited<ReturnType<typeof workspace.stat>>;
      try {
        info = await workspace.stat(key);
      } catch {
        errors += 1;
        continue;
      }
      if (!info) {
        missing += 1;
        if (args.pruneMissing) {
          let refs;
          try {
            refs = await findSavedAssetReferences(args.userId, [row.id]);
          } catch (error) {
            if (error instanceof AssetReferenceCheckUnavailableError) {
              errors += 1;
              continue;
            }
            throw error;
          }
          if (refs.length === 0) {
            await runInDbTransaction(async () => {
              const txDb = await findSavedDbAssetReferences(args.userId, [row.id]);
              if (txDb.hits.length > 0 || txDb.undoHits.length > 0) {
                return;
              }
              await deleteSelfOwnedAssetDocumentHistory([row.id]);
              await TextDocumentVersion.deleteForAsset(row.id);
              await row.delete();
              pruned += 1;
            });
            await this.deleteDerivedObjects(row);
          }
        }
        continue;
      }
      if (info.isDirectory) {
        errors += 1;
        continue;
      }
      const storedMtime = isNumber(row.metadata?.["workspace_mtime"])
        ? row.metadata["workspace_mtime"]
        : null;
      if (row.size === info.size && storedMtime === info.modifiedAt) {
        continue;
      }

      let hash: string;
      try {
        if (workspace.localDir) {
          hash = await partialContentHashOfWorkspaceFile(workspace, key);
        } else {
          const bytes = await workspace.read(key);
          if (!bytes) {
            missing += 1;
            continue;
          }
          hash = partialContentHash(bytes);
        }
      } catch {
        errors += 1;
        continue;
      }

      row.size = info.size;
      row.content_hash = null;
      row.metadata = withWorkspaceFingerprint(row.metadata, {
        workspace_size: info.size,
        workspace_mtime: info.modifiedAt,
        workspace_hash: hash
      });
      await row.save();
      updated += 1;
    }

    return {
      updated,
      missing,
      pruned,
      errors,
      total: rows.length
    };
  }

  // ── Private helpers ─────────────────────────────────────────────────────

  private recordCommittedHandle(
    handle: string,
    userId: string,
    assetId: string
  ): void {
    this.committedHandles.set(handle, { userId, assetId });
    if (this.committedHandles.size > MAX_COMMITTED_HANDLE_HISTORY) {
      const oldest = this.committedHandles.keys().next().value;
      if (oldest !== undefined) {
        this.committedHandles.delete(oldest);
      }
    }
  }

  private async fillStagingFile(
    stagingPath: string,
    source: AssetBytesSource
  ): Promise<void> {
    if (source.kind === "stream") {
      await writeStreamToSafeStagingFile(stagingPath, source.stream, source.signal);
      return;
    }
    if (source.kind === "file") {
      await copyFileToSafeStagingFile(source.localPath, stagingPath);
      return;
    }
    await writeBytesToSafeStagingFile(stagingPath, source.bytes);
  }

  private async resolveLocalExternalFile(
    inputPath: string
  ): Promise<{ path: string; size: number; mtimeMs: number }> {
    if (!isAbsolute(inputPath)) {
      throw new AssetValidationError("Path must be absolute");
    }
    const resolved = this.validateExternalPath
      ? await this.validateExternalPath(inputPath)
      : await realpath(inputPath).catch(() => {
          throw new AssetNotFoundError("File not found");
        });
    const info = await stat(resolved).catch(() => null);
    if (!info) {
      throw new AssetNotFoundError("File not found");
    }
    if (!info.isFile()) {
      throw new AssetValidationError("Path is not a file");
    }
    return { path: resolved, size: info.size, mtimeMs: info.mtimeMs };
  }

  private async resolveProjectRelinkSource(
    asset: Asset,
    inputPath: string
  ): Promise<ProjectAssetRelinkSource> {
    if (!isAbsolute(inputPath)) {
      return { path: inputPath };
    }
    this.assertExternalPathsAllowed(
      asset.user_id,
      undefined,
      "Absolute-path relink is not supported on virtual, cloud, or multi-tenant workspaces"
    );
    const { workspace } = await requireProjectFolder(
      asset.project_id,
      asset.user_id
    );
    this.assertExternalPathsAllowed(
      asset.user_id,
      workspace.localDir,
      "Absolute-path relink is not supported on virtual, cloud, or multi-tenant workspaces"
    );
    const file = await this.resolveLocalExternalFile(inputPath);
    const folderDir = workspace.localDir
      ? await realpath(workspace.localDir).catch(() => null)
      : null;
    const inFolder = folderDir ? relative(folderDir, file.path) : "";
    if (inFolder && !inFolder.startsWith("..") && !isAbsolute(inFolder)) {
      return { path: inFolder.split(sep).join("/") };
    }
    return { localPath: file.path };
  }

  private async updateDirectory(
    userId: string,
    ref: ProjectDirectoryRef,
    input: UpdateAssetInput
  ): Promise<Asset> {
    await requireOwnProject(userId, ref.projectId);
    try {
      const normalizedParentId =
        input.parentId === null ? userId : input.parentId;
      const parent =
        normalizedParentId !== undefined
          ? await directoryOfNewParent(userId, ref.projectId, normalizedParentId)
          : parentDirectory(ref.path);
      if (parent === null) {
        throw new AssetValidationError("Parent folder not found");
      }
      const name =
        input.name !== undefined
          ? folderNameAsDirectory(input.name)
          : directoryName(ref.path);
      const target = joinDirectory(parent, name);
      const moved =
        target === ref.path
          ? { to: ref.path }
          : await moveProjectDirectory(userId, ref.projectId, ref.path, target);
      return directoryAsAsset(userId, ref.projectId, {
        path: moved.to,
        modifiedAt: Date.now()
      });
    } catch (error) {
      mapFolderError(error);
    }
  }

  private async deleteDerivedObjects(asset: Asset): Promise<void> {
    if (asset.content_type === "folder") {
      return;
    }
    const adapter = this.getAdapter();
    const derived = [thumbnailKey(asset.id), ...videoProxyFileNames(asset.id)];
    const keys = derived.flatMap((fileName) =>
      assetKeyCandidates(asset.user_id, fileName)
    );
    await this.deleteStorageKeys(adapter, asset.id, keys);
  }

  private async deleteAssetObjects(asset: Asset): Promise<void> {
    if (asset.content_type === "folder") {
      return;
    }
    const adapter = this.getAdapter();
    const derived = [thumbnailKey(asset.id), ...videoProxyFileNames(asset.id)];
    const fileNames = asset.external_path
      ? derived
      : [...assetFileNameCandidates(asset.id, asset.content_type), ...derived];
    const keys = fileNames.flatMap((fileName) =>
      assetKeyCandidates(asset.user_id, fileName)
    );
    await this.deleteStorageKeys(adapter, asset.id, keys);
  }

  private async deleteStorageKeys(
    adapter: StorageAdapter,
    assetId: string,
    keys: readonly string[]
  ): Promise<void> {
    for (let start = 0; start < keys.length; start += OBJECT_DELETE_CONCURRENCY) {
      await Promise.all(
        keys.slice(start, start + OBJECT_DELETE_CONCURRENCY).map(async (key) => {
          try {
            await adapter.delete(adapter.uriForKey(key));
          } catch (error) {
            log.warn("asset object delete failed", {
              assetId,
              key,
              error: String(error)
            });
          }
        })
      );
    }
  }

  private async stageReversibleFileDelete(
    file: ProjectAssetFile
  ): Promise<{ commit(): Promise<void>; undo(): Promise<void> }> {
    if (file.workspace.localDir) {
      const exists = await file.workspace.exists(file.path);
      if (!exists) {
        return {
          commit: async () => undefined,
          undo: async () => undefined
        };
      }
      const absPath = await file.workspace.materialize(file.path);
      const stagingDir = await ensureLocalStagingDir(file.workspace.localDir);
      const backupPath = join(stagingDir, `.del-${createTimeOrderedUuid()}.tmp`);
      await rename(absPath, backupPath);
      return {
        commit: async () => {
          await rm(backupPath, { force: true }).catch(() => undefined);
        },
        undo: async () => {
          await rename(backupPath, absPath).catch(() => undefined);
        }
      };
    }
    // Virtual/cloud workspaces (`CARBON-ASSET-TS-3`): never buffer whole cloud
    // files into RAM or unlink live S3 objects before the DB transaction commits.
    // Delete the cloud object post-commit (idempotent / best-effort).
    return {
      commit: async () => {
        try {
          await file.workspace.delete(file.path);
        } catch (error) {
          log.warn("virtual asset file delete failed post-commit", {
            path: file.path,
            error: String(error)
          });
        }
      },
      undo: async () => undefined
    };
  }

  private async commitStagedDeletes(
    stagedFiles: ReadonlyArray<{ commit(): Promise<void> }>
  ): Promise<void> {
    for (
      let start = 0;
      start < stagedFiles.length;
      start += OBJECT_DELETE_CONCURRENCY
    ) {
      await Promise.all(
        stagedFiles
          .slice(start, start + OBJECT_DELETE_CONCURRENCY)
          .map((staged) => staged.commit())
      );
    }
  }

  private async deleteAssetAtomically(
    asset: Asset,
    force: boolean,
    clearUndoReferences: boolean
  ): Promise<string> {
    let committedRow: Asset | null = null;
    await withLockedAssetRow(asset, async (current) => {
      if (!current) {
        throw new AssetNotFoundError("Asset not found");
      }
      assertWritable(current);
      const blobRefsCache = new Map<string, readonly string[]>();
      if (!force) {
        const preDb = await findSavedDbAssetReferences(current.user_id, [
          current.id
        ]);
        if (preDb.hits.length > 0) {
          throw new AssetInUseError(
            formatAssetInUseMessage(preDb.hits),
            preDb.hits
          );
        }
        const preFs = await scanSavedFilesystemAssetReferencesDetailed(
          current.user_id,
          preDb,
          { blobRefsCache }
        );
        if (preFs.hits.length > 0) {
          throw new AssetInUseError(
            formatAssetInUseMessage(preFs.hits),
            preFs.hits
          );
        }
        const preUndoHits = mergeUndoAssetReferenceDocuments(
          preDb.undoHits,
          preFs.undoHits
        );
        if (preUndoHits.length > 0 && !clearUndoReferences) {
          throw createUndoOnlyAssetInUseError(preUndoHits);
        }
      }

      const file = await requireProjectAssetFile(current);
      const stagedFile = file
        ? await this.stageReversibleFileDelete(file)
        : null;
      const prunedUndoDocs: Array<{
  kind: string;
  documentId: string;
  projectId?: string;
}> = [];
      try {
        await runInDbTransaction(async () => {
          if (!force && isDatabaseInitialized()) {
            await lockAssetReferencesForDelete(current.user_id);
          }
          const txCurrent = await Asset.find(current.user_id, current.id);
          if (!txCurrent) {
            throw new AssetNotFoundError("Asset not found");
          }
          assertWritable(txCurrent);
          if (!force && isDatabaseInitialized()) {
            const txDb = await findSavedDbAssetReferences(txCurrent.user_id, [
              txCurrent.id
            ]);
            if (txDb.hits.length > 0) {
              throw new AssetInUseError(
                formatAssetInUseMessage(txDb.hits),
                txDb.hits
              );
            }
            const txBlobUndoHits =
              (txDb.undoSnapshotSources?.length ?? 0) > 0
                ? await scanUndoSnapshotBlobAssetReferences(
                    txCurrent.user_id,
                    txDb,
                    { blobRefsCache }
                  )
                : [];
            const txUndoHits = mergeUndoAssetReferenceDocuments(
              txDb.undoHits,
              txBlobUndoHits
            );
            if (txUndoHits.length > 0) {
              if (!clearUndoReferences) {
                throw createUndoOnlyAssetInUseError(txUndoHits);
              }
              await pruneDocumentUndoReferences(
                txCurrent.user_id,
                txUndoHits,
                {
                  onUndoEntriesRemoved: (event) => {
                    prunedUndoDocs.push(...event.removed);
                  }
                }
              );
            }
          }
          await deleteSelfOwnedAssetDocumentHistory([txCurrent.id]);
          await TextDocumentVersion.deleteForAsset(txCurrent.id);
          await txCurrent.delete();
        });
      } catch (error) {
        await stagedFile?.undo();
        throw error;
      }
      await stagedFile?.commit();
      await notifyUndoEntriesRemoved({
        userId: current.user_id,
        removed: prunedUndoDocs
      });
      committedRow = current;
    });

    if (committedRow) {
      await this.deleteAssetObjects(committedRow);
    }
    return asset.id;
  }

  private async deleteProjectDirectory(
    userId: string,
    ref: ProjectDirectoryRef,
    force: boolean,
    clearUndoReferences: boolean
  ): Promise<string[]> {
    const { deleted, deletedAssets, hasWorkspace } = await withProjectFolderLock(
      userId,
      ref.projectId,
      async () => {
        const index = await loadProjectDirectoryIndex(userId, ref.projectId);
        const { assets } = await listProjectDirectoryTree(index, ref.path);
        for (const asset of assets) {
          assertWritable(asset);
        }
        const matchingFolders = index.folders.filter(({ path }) =>
          isWithinDirectory(path, ref.path)
        );
        const deletingIds = [
          ...assets.map((asset) => asset.id),
          ...matchingFolders.map(({ row }) => row.id)
        ];
        const blobRefsCache = new Map<string, readonly string[]>();
        if (!force && deletingIds.length > 0) {
          const preDb = await findSavedDbAssetReferences(userId, deletingIds);
          if (preDb.hits.length > 0) {
            throw new AssetInUseError(
              formatAssetInUseMessage(preDb.hits),
              preDb.hits
            );
          }
          const preFs = await scanSavedFilesystemAssetReferencesDetailed(
            userId,
            preDb,
            { blobRefsCache }
          );
          if (preFs.hits.length > 0) {
            throw new AssetInUseError(
              formatAssetInUseMessage(preFs.hits),
              preFs.hits
            );
          }
          const preUndoHits = mergeUndoAssetReferenceDocuments(
            preDb.undoHits,
            preFs.undoHits
          );
          if (preUndoHits.length > 0 && !clearUndoReferences) {
            throw createUndoOnlyAssetInUseError(preUndoHits);
          }
        }

        const stagedFiles: Array<{
          commit(): Promise<void>;
          undo(): Promise<void>;
        }> = [];
        const prunedUndoDocs: Array<{
  kind: string;
  documentId: string;
  projectId?: string;
}> = [];
        try {
          for (const asset of assets) {
            const file = await requireProjectAssetFile(asset);
            if (file) {
              stagedFiles.push(await this.stageReversibleFileDelete(file));
            }
          }
          await runInDbTransaction(async () => {
            if (!force && deletingIds.length > 0 && isDatabaseInitialized()) {
              await lockAssetReferencesForDelete(userId);
              const txDb = await findSavedDbAssetReferences(userId, deletingIds);
              if (txDb.hits.length > 0) {
                throw new AssetInUseError(
                  formatAssetInUseMessage(txDb.hits),
                  txDb.hits
                );
              }
              const txBlobUndoHits =
                (txDb.undoSnapshotSources?.length ?? 0) > 0
                  ? await scanUndoSnapshotBlobAssetReferences(userId, txDb, {
                      blobRefsCache
                    })
                  : [];
              const txUndoHits = mergeUndoAssetReferenceDocuments(
                txDb.undoHits,
                txBlobUndoHits
              );
              if (txUndoHits.length > 0) {
                if (!clearUndoReferences) {
                  throw createUndoOnlyAssetInUseError(txUndoHits);
                }
                await pruneDocumentUndoReferences(userId, txUndoHits, {
                  onUndoEntriesRemoved: (event) => {
                    prunedUndoDocs.push(...event.removed);
                  }
                });
              }
            }
            if (assets.length > 0) {
              await deleteSelfOwnedAssetDocumentHistory(
                assets.map((asset) => asset.id)
              );
            }
            for (const asset of assets) {
              await TextDocumentVersion.deleteForAsset(asset.id);
              await asset.delete();
            }
            for (const { row } of matchingFolders) {
              await row.delete();
            }
          });
        } catch (error) {
          for (const staged of stagedFiles.reverse()) {
            await staged.undo();
          }
          throw error;
        }
        await this.commitStagedDeletes(stagedFiles);
        await notifyUndoEntriesRemoved({ userId, removed: prunedUndoDocs });
        return {
          deleted: deletingIds,
          deletedAssets: assets,
          hasWorkspace: Boolean(index.workspace)
        };
      }
    );

    for (const asset of deletedAssets) {
      await this.deleteAssetObjects(asset);
    }
    if (hasWorkspace) {
      await removeEmptyProjectDirectory(userId, ref.projectId, ref.path);
    }
    return deleted;
  }

  private async deleteLegacyFolderTree(
    userId: string,
    folderId: string,
    force: boolean,
    clearUndoReferences: boolean
  ): Promise<string[]> {
    const tree: Asset[] = [];
    const visited = new Set<string>();
    const collect = async (currentId: string): Promise<void> => {
      if (visited.has(currentId)) {
        return;
      }
      visited.add(currentId);
      const children = await Asset.getChildren(userId, currentId, 10_000);
      for (const child of children) {
        if (child.content_type === "folder") {
          await collect(child.id);
        } else {
          tree.push(child);
        }
      }
      const folder = await Asset.find(userId, currentId);
      if (folder) {
        tree.push(folder);
      }
    };
    await collect(folderId);
    for (const member of tree) {
      assertWritable(member);
    }
    const deletingIds = tree.map((member) => member.id);
    const blobRefsCache = new Map<string, readonly string[]>();
    if (!force && deletingIds.length > 0) {
      const preDb = await findSavedDbAssetReferences(userId, deletingIds);
      if (preDb.hits.length > 0) {
        throw new AssetInUseError(
          formatAssetInUseMessage(preDb.hits),
          preDb.hits
        );
      }
      const preFs = await scanSavedFilesystemAssetReferencesDetailed(
        userId,
        preDb,
        { blobRefsCache }
      );
      if (preFs.hits.length > 0) {
        throw new AssetInUseError(
          formatAssetInUseMessage(preFs.hits),
          preFs.hits
        );
      }
      const preUndoHits = mergeUndoAssetReferenceDocuments(
        preDb.undoHits,
        preFs.undoHits
      );
      if (preUndoHits.length > 0 && !clearUndoReferences) {
        throw createUndoOnlyAssetInUseError(preUndoHits);
      }
    }

    const stagedFiles: Array<{
      commit(): Promise<void>;
      undo(): Promise<void>;
    }> = [];
    const prunedUndoDocs: Array<{
  kind: string;
  documentId: string;
  projectId?: string;
}> = [];
    try {
      for (const member of tree) {
        if (member.content_type !== "folder") {
          const file = await requireProjectAssetFile(member);
          if (file) {
            stagedFiles.push(await this.stageReversibleFileDelete(file));
          }
        }
      }
      await runInDbTransaction(async () => {
        if (!force && deletingIds.length > 0 && isDatabaseInitialized()) {
          await lockAssetReferencesForDelete(userId);
          const txDb = await findSavedDbAssetReferences(userId, deletingIds);
          if (txDb.hits.length > 0) {
            throw new AssetInUseError(
              formatAssetInUseMessage(txDb.hits),
              txDb.hits
            );
          }
          const txBlobUndoHits =
            (txDb.undoSnapshotSources?.length ?? 0) > 0
              ? await scanUndoSnapshotBlobAssetReferences(userId, txDb, {
                  blobRefsCache
                })
              : [];
          const txUndoHits = mergeUndoAssetReferenceDocuments(
            txDb.undoHits,
            txBlobUndoHits
          );
          if (txUndoHits.length > 0) {
            if (!clearUndoReferences) {
              throw createUndoOnlyAssetInUseError(txUndoHits);
            }
            await pruneDocumentUndoReferences(userId, txUndoHits, {
              onUndoEntriesRemoved: (event) => {
                prunedUndoDocs.push(...event.removed);
              }
            });
          }
        }
        const nonFolderIds = tree
          .filter((member) => member.content_type !== "folder")
          .map((member) => member.id);
        if (nonFolderIds.length > 0) {
          await deleteSelfOwnedAssetDocumentHistory(nonFolderIds);
        }
        for (const member of tree) {
          if (member.content_type !== "folder") {
            await TextDocumentVersion.deleteForAsset(member.id);
          }
          await member.delete();
        }
      });
    } catch (error) {
      for (const staged of stagedFiles.reverse()) {
        await staged.undo();
      }
      throw error;
    }
    await this.commitStagedDeletes(stagedFiles);
    await notifyUndoEntriesRemoved({ userId, removed: prunedUndoDocs });
    for (const member of tree) {
      if (member.content_type !== "folder") {
        await this.deleteAssetObjects(member);
      }
    }
    return deletingIds;
  }

  private async collectLegacyRecursive(
    userId: string,
    folderId: string,
    projectId?: string
  ): Promise<Asset[]> {
    if (projectId !== undefined && folderId !== userId) {
      const folder = await Asset.find(userId, folderId);
      if (!folder || folder.project_id !== projectId) {
        return [];
      }
    }
    const all: Asset[] = [];
    const seenCursors = new Set<string>();
    let startKey: string | undefined;
    for (;;) {
      const [page, nextCursor] = await Asset.paginate(userId, {
        projectId,
        limit: RECURSIVE_PAGE_LIMIT,
        startKey
      });
      all.push(...page);
      if (!nextCursor || seenCursors.has(nextCursor)) {
        break;
      }
      seenCursors.add(nextCursor);
      startKey = nextCursor;
    }

    const childrenOf = new Map<string, Asset[]>();
    for (const row of all) {
      if (isSystemEntityMetadata(row.metadata)) {
        continue;
      }
      const parent =
        !row.parent_id || row.parent_id.startsWith(PROJECT_DIRECTORY_ID_PREFIX)
          ? userId
          : row.parent_id;
      const list = childrenOf.get(parent);
      if (list) {
        list.push(row);
      } else {
        childrenOf.set(parent, [row]);
      }
    }

    const collected: Asset[] = [];
    const visited = new Set<string>();
    const walk = (id: string): void => {
      if (visited.has(id)) {
        return;
      }
      visited.add(id);
      for (const child of childrenOf.get(id) ?? []) {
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

  private createTextDocumentBackend(): TextDocumentBackend {
    return {
      async read(args) {
        try {
          const asset = await requireTextDocument(args.userId, args.assetId);
          const rawBytes = await readAssetFileBytes(asset);
          const contentHash = createHash("sha256").update(rawBytes).digest("hex");
          const content = new TextDecoder().decode(rawBytes);
          return { asset, content, contentHash };
        } catch (error) {
          mapTextDocumentError(error);
        }
      },

      async write(args) {
        let initial: Asset;
        try {
          initial = await requireTextDocument(args.userId, args.assetId);
        } catch (error) {
          mapTextDocumentError(error);
        }
        return withAssetLock(args.userId, initial.id, async () => {
          try {
            const asset = await requireTextDocument(args.userId, initial.id);
            assertWritable(asset);
            if (
              args.expectedUpdatedAt !== undefined &&
              asset.updated_at !== args.expectedUpdatedAt
            ) {
              throw new AssetConflictError(
                `${asset.name} changed since it was read. Read it again and repeat the edit.`
              );
            }
            if (args.expectedContentHash !== undefined) {
              const currentBytes = await readAssetFileBytes(asset).catch(
                () => null
              );
              const currentHash = currentBytes
                ? createHash("sha256").update(currentBytes).digest("hex")
                : null;
              if (currentHash !== args.expectedContentHash) {
                throw new AssetConflictError(
                  `${asset.name} changed since it was read. Read it again and repeat the edit.`
                );
              }
            }
            if (args.metadata !== undefined && args.metadata !== null) {
              asset.metadata = keepFingerprint(
                { ...(asset.metadata ?? {}), ...args.metadata },
                asset.metadata,
                [...WORKSPACE_SERVER_KEYS, ...COPY_SOURCE_KEYS]
              );
            }
            await waitForNextMillisecond(asset.updated_at);
            return await writeTextDocument(asset, args.content, {
              cause: args.cause,
              expectedUpdatedAt: args.expectedUpdatedAt
            });
          } catch (error) {
            mapTextDocumentError(error);
          }
        });
      },

      async create(args) {
        try {
          return await createTextDocument({
            userId: args.userId,
            projectId: args.projectId ?? null,
            name: args.name,
            content: args.content,
            directory: args.directory
          });
        } catch (error) {
          mapTextDocumentError(error);
        }
      },

      async listVersions(args) {
        try {
          const asset = await requireTextDocument(args.userId, args.assetId);
          return await TextDocumentVersion.listForAsset(asset.id, {
            limit: args.limit
          });
        } catch (error) {
          mapTextDocumentError(error);
        }
      },

      async getVersion(args) {
        try {
          const asset = await requireTextDocument(args.userId, args.assetId);
          return await TextDocumentVersion.findByVersion(asset.id, args.version);
        } catch (error) {
          mapTextDocumentError(error);
        }
      },

      async createVersion(args) {
        try {
          const asset = await requireTextDocument(args.userId, args.assetId);
          return await recordTextDocumentVersion(
            asset,
            args.content,
            args.cause,
            args.name
          );
        } catch (error) {
          mapTextDocumentError(error);
        }
      },

      async renameVersion(args) {
        try {
          const asset = await requireTextDocument(args.userId, args.assetId);
          return await renameTextDocumentVersion(asset, args.version, args.name);
        } catch (error) {
          mapTextDocumentError(error);
        }
      },

      async deleteVersion(args) {
        try {
          const asset = await requireTextDocument(args.userId, args.assetId);
          await deleteTextDocumentVersion(asset, args.version);
        } catch (error) {
          mapTextDocumentError(error);
        }
      },

      async restoreVersion(args) {
        let initial: Asset;
        try {
          initial = await requireTextDocument(args.userId, args.assetId);
        } catch (error) {
          mapTextDocumentError(error);
        }
        return withAssetLock(args.userId, initial.id, async () => {
          try {
            const asset = await requireTextDocument(args.userId, initial.id);
            assertWritable(asset);
            await waitForNextMillisecond(asset.updated_at);
            return await restoreTextDocumentVersion(asset, args.version);
          } catch (error) {
            mapTextDocumentError(error);
          }
        });
      }
    };
  }
}
