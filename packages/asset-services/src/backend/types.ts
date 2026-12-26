/**
 * Unified `AssetBackend` contract, inputs, outputs, media hooks, and typed
 * errors (`@nodetool-ai/asset-services/backend`).
 *
 * Shared by `WorkspaceAssetBackend` (Cloud, PostgreSQL, S3/R2, no-daemon
 * SQLite) and `DaemonAssetBackend` (Phase 3, local `nodetool-daemon`).
 */
import type { Asset, TextDocumentVersion } from "@nodetool-ai/models";
import type { AssetReferenceHit } from "../asset-references.js";
import type { CollectLinkedAssetsResult } from "../project-asset.js";
import type { TextDocumentCause } from "../text-documents.js";
import type { ThumbnailSource } from "../thumbnail.js";

export type {
  AssetReferenceHit,
  AssetReferenceSourceKind,
  UndoAssetReferenceDocument
} from "../asset-references.js";
export type { CollectLinkedAssetsResult } from "../project-asset.js";
export type { TextDocumentCause } from "../text-documents.js";

// ── Typed backend errors ────────────────────────────────────────────────────

export type AssetBackendErrorCode =
  | "unsupported"
  | "in_use"
  | "conflict"
  | "not_found"
  | "validation"
  | "payload_too_large"
  | "forbidden"
  | "unavailable";

/** Base error for typed failures across every `AssetBackend` implementation. */
export class AssetBackendError extends Error {
  readonly code: AssetBackendErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(
    code: AssetBackendErrorCode,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "AssetBackendError";
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

/** Raised when an operation is unsupported on the active backend (e.g. local external paths on cloud/virtual workspaces). */
export class AssetUnsupportedError extends AssetBackendError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("unsupported", message, details);
    this.name = "AssetUnsupportedError";
  }
}

/** Structured reason codes attached to `AssetInUseError`. */
export type AssetInUseReason = "undo_history_only";

/** One document whose undo/redo history references a deleting asset. */
export interface AssetInUseUndoDocument {
  readonly kind: string;
  readonly id: string;
  readonly name: string | null;
  readonly assetIds: readonly string[];
}

/** Raised when deleting an asset or folder is refused because a surviving document, draft, undo history, or entity references it. */
export class AssetInUseError extends AssetBackendError {
  readonly references: readonly AssetReferenceHit[];
  readonly reason?: AssetInUseReason;
  readonly documents?: readonly AssetInUseUndoDocument[];

  constructor(
    message: string,
    references: readonly AssetReferenceHit[] = [],
    options?: {
      readonly reason?: AssetInUseReason;
      readonly documents?: readonly AssetInUseUndoDocument[];
    }
  ) {
    const details: Record<string, unknown> = {};
    if (references.length > 0) {
      details["references"] = references;
    }
    if (options?.reason !== undefined) {
      details["reason"] = options.reason;
    }
    if (options?.documents !== undefined) {
      details["documents"] = options.documents;
    }
    super(
      "in_use",
      message,
      Object.keys(details).length > 0 ? details : undefined
    );
    this.name = "AssetInUseError";
    this.references = references;
    if (options?.reason !== undefined) {
      this.reason = options.reason;
    }
    if (options?.documents !== undefined) {
      this.documents = options.documents;
    }
  }
}

/** Raised on optimistic concurrency mismatch (`expectedUpdatedAt` / `expectedMetadata`), duplicate folder collision, or committed staging discard. */
export class AssetConflictError extends AssetBackendError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("conflict", message, details);
    this.name = "AssetConflictError";
  }
}

/** Raised when the requested asset, directory, staged handle, or version does not exist in the caller's scope. */
export class AssetNotFoundError extends AssetBackendError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("not_found", message, details);
    this.name = "AssetNotFoundError";
  }
}

/** Raised when an input argument, path, cursor, parent folder, or media kind is invalid. */
export class AssetValidationError extends AssetBackendError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("validation", message, details);
    this.name = "AssetValidationError";
  }
}

/** Raised when a daemon request, upload, or response payload exceeds size limits (HTTP 413). */
export class AssetPayloadTooLargeError extends AssetBackendError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("payload_too_large", message, details);
    this.name = "AssetPayloadTooLargeError";
  }
}

/** Raised when modifying or deleting a protected resource such as a shipped system style preset. */
export class AssetForbiddenError extends AssetBackendError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("forbidden", message, details);
    this.name = "AssetForbiddenError";
  }
}

/** Raised when the backing project folder or storage cannot be reached. */
export class AssetUnavailableError extends AssetBackendError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("unavailable", message, details);
    this.name = "AssetUnavailableError";
  }
}

// ── Bytes sources & provenance ──────────────────────────────────────────────

export type AssetBytesSource =
  | { readonly kind: "bytes"; readonly bytes: Uint8Array }
  | { readonly kind: "file"; readonly localPath: string }
  | {
      readonly kind: "stream";
      readonly stream: AsyncIterable<Uint8Array>;
      readonly signal?: AbortSignal;
    };

export interface AssetProvenance {
  readonly workflow_id?: string | null;
  readonly node_id?: string | null;
  readonly job_id?: string | null;
  readonly timeline_id?: string | null;
  readonly sketch_document_id?: string | null;
}

// ── Mutation & query inputs ─────────────────────────────────────────────────

export interface StagedAssetHandle {
  readonly handle: string;
  readonly assetId: string;
  readonly stagingPath: string | null;
  /** True when the caller supplied an `assetId` that already exists and commit will replay it. */
  readonly replayed?: boolean;
}

export interface SaveAssetInput {
  readonly userId: string;
  readonly projectId?: string | null;
  readonly name: string;
  readonly contentType: string;
  readonly source?: AssetBytesSource | null;
  /** Default: "Generated". Imports pass "Imported" or a dropped subdirectory. "" targets project root. */
  readonly directory?: string;
  /** Exact project-relative path. Replaces an existing file and updates its row if present. */
  readonly path?: string;
  readonly parentId?: string | null;
  readonly provenance?: AssetProvenance;
  readonly metadata?: Record<string, unknown> | null;
  readonly duration?: number | null;
  /** Optional declared byte size for row-only metadata assets (`source` absent). */
  readonly size?: number | null;
  /** Caller-chosen stable 32-hex id for idempotent replay. */
  readonly id?: string;
  /** Existing pending row to attach bytes to (direct-upload finalize on WorkspaceAssetBackend). */
  readonly existingAssetId?: string;
  /** Invoked after staging bytes and before commit (generation-output lease handoff). */
  readonly onStaged?: (staged: StagedAssetHandle) => Promise<void>;
}

export interface StageAssetInput {
  readonly userId: string;
  readonly projectId?: string | null;
  readonly name: string;
  readonly contentType: string;
  /** Default: "Generated". Imports pass "Imported" or a dropped subdirectory. "" targets project root. */
  readonly directory?: string;
  /** Exact project-relative path. Replaces an existing file and updates its row on commit. */
  readonly path?: string;
  /** Caller-chosen stable 32-hex asset id for idempotent replay. */
  readonly assetId?: string;
  /** Existing asset id when staging replacement bytes. */
  readonly replaceAssetId?: string;
}

export interface CommitStagedAssetInput {
  readonly userId: string;
  readonly handle: string;
  /**
   * Bytes source for commits where the caller did not write directly into
   * `stagingPath` (for example on virtual/cloud workspaces where `stagingPath` is null).
   */
  readonly source?: AssetBytesSource;
  readonly parentId?: string | null;
  readonly provenance?: AssetProvenance;
  readonly metadata?: Record<string, unknown> | null;
  readonly duration?: number | null;
  /** Optimistic concurrency guard when committing a staged `replaceAssetId`. */
  readonly expectedUpdatedAt?: string;
  /** Optional updated content type when committing a staged replacement. */
  readonly contentType?: string;
  /** Invoked immediately after persistent commit succeeds, before post-commit media hooks. */
  readonly onCommitted?: (result: { asset: Asset; replayed: boolean }) => void;
}

export interface UpdateAssetInput {
  readonly userId: string;
  readonly id: string;
  readonly name?: string;
  readonly parentId?: string | null;
  readonly favorite?: boolean;
  readonly tags?: readonly string[];
  readonly metadata?: Record<string, unknown>;
  readonly expectedMetadata?: Record<string, unknown> | null;
  readonly expectedUpdatedAt?: string;
  readonly contentType?: string;
  readonly sketchDocumentId?: string | null;
  readonly timelineId?: string | null;
  readonly size?: number | null;
  readonly source?: AssetBytesSource;
  readonly duration?: number | null;
}

export interface ListAssetsInput {
  readonly userId: string;
  readonly parentId?: string;
  readonly projectId?: string;
  readonly contentType?: string;
  readonly workflowId?: string;
  readonly nodeId?: string;
  readonly jobId?: string;
  readonly timelineId?: string;
  readonly favorite?: boolean;
  readonly search?: string;
  /** When true, return a flat project-wide list across all folders (omitting synthetic directory rows). */
  readonly flat?: boolean;
  /** When true, include shipped system style preset entities (`isSystemEntityMetadata`). Defaults to false. */
  readonly includeSystemEntities?: boolean;
  readonly cursor?: string;
  readonly pageSize?: number;
}

export interface ListRecursiveAssetsInput {
  readonly userId: string;
  readonly id: string;
  readonly projectId?: string;
  readonly cursor?: string;
  readonly pageSize?: number;
}

export interface CreateExternalAssetInput {
  readonly userId: string;
  readonly path: string;
  readonly name?: string;
  readonly contentType?: string;
  readonly parentId?: string | null;
  readonly projectId?: string | null;
  readonly workflowId?: string | null;
  readonly duration?: number | null;
  readonly metadata?: Record<string, unknown> | null;
}

export interface RescanAssetsResult {
  readonly updated: number;
  readonly missing: number;
  readonly pruned: number;
  readonly errors: number;
  readonly total: number;
  readonly files?: number;
  readonly created?: number;
  readonly moved?: number;
  readonly offline?: number;
  readonly online?: number;
  readonly createdAssetIds?: readonly string[];
  readonly updatedAssetIds?: readonly string[];
  readonly movedAssetIds?: readonly string[];
  readonly offlineAssetIds?: readonly string[];
}

// ── Text documents (Markdown + version history) ─────────────────────────────

export interface TextDocumentBackend {
  read(args: { userId: string; assetId: string }): Promise<{
    asset: Asset;
    content: string;
    /** SHA-256 hex digest of the raw file bytes read from storage, when available. */
    contentHash?: string;
  }>;
  write(args: {
    userId: string;
    assetId: string;
    content: string;
    cause?: TextDocumentCause;
    expectedUpdatedAt?: string;
    expectedContentHash?: string;
    metadata?: Record<string, unknown> | null;
  }): Promise<Asset>;
  create(args: {
    userId: string;
    projectId?: string | null;
    name: string;
    content: string;
    directory?: string;
  }): Promise<Asset>;
  listVersions(args: {
    userId: string;
    assetId: string;
    limit?: number;
  }): Promise<TextDocumentVersion[]>;
  getVersion(args: {
    userId: string;
    assetId: string;
    version: number;
  }): Promise<TextDocumentVersion | null>;
  createVersion(args: {
    userId: string;
    assetId: string;
    content: string;
    cause: TextDocumentCause;
    name?: string | null;
  }): Promise<TextDocumentVersion>;
  renameVersion(args: {
    userId: string;
    assetId: string;
    version: number;
    name: string | null;
  }): Promise<TextDocumentVersion>;
  deleteVersion(args: {
    userId: string;
    assetId: string;
    version: number;
  }): Promise<void>;
  restoreVersion(args: {
    userId: string;
    assetId: string;
    version: number;
  }): Promise<{
    asset: Asset;
    restored: TextDocumentVersion;
    latest: TextDocumentVersion;
    changed: boolean;
  }>;
}

// ── Media derivation hooks (D2) ─────────────────────────────────────────────

export interface AssetMediaHooks {
  /** Cancel any in-flight lazy thumbnail repair before replacing, relinking, or writing an asset. */
  readonly cancelThumbnailRepair?: (assetId: string) => void | Promise<void>;
  /** Invoked after a video asset is written, replaced, staged-committed, linked, or relinked to discard stale proxies and schedule a new one. */
  readonly onVideoWritten?: (asset: Asset) => void | Promise<void>;
  /** Invoked before `delete` unlinks derived files so active proxy and thumbnail repair jobs can be cancelled first. */
  readonly onBeforeDelete?: (assetIds: readonly string[]) => void | Promise<void>;
  /** Optional override for probing audio/video duration (defaults to `probeAssetDurationSeconds`). */
  readonly probeDuration?: (
    contentType: string,
    source: { path: string } | { bytes: Uint8Array }
  ) => Promise<number | null>;
  /** Optional override for storing a new thumbnail (defaults to `storeAssetThumbnail`). */
  readonly storeThumbnail?: (
    userId: string,
    assetId: string,
    contentType: string,
    source: ThumbnailSource
  ) => Promise<void>;
  /** Optional override for invalidating and regenerating a thumbnail (defaults to `refreshAssetThumbnail`). */
  readonly refreshThumbnail?: (
    userId: string,
    assetId: string,
    contentType: string,
    source: ThumbnailSource | null
  ) => Promise<void>;
  /** Optional override for generating a thumbnail from stored media (defaults to `generateThumbnailForStoredAsset`). */
  readonly generateThumbnailForStored?: (
    userId: string,
    assetId: string,
    contentType: string
  ) => Promise<void>;
}

// ── Unified AssetBackend interface (D1) ─────────────────────────────────────

export interface AssetBackend {
  readonly kind: "daemon" | "workspace";

  // Reads
  get(args: { userId: string; id: string; projectId?: string }): Promise<Asset | null>;
  getMany(args: { userId: string; ids: readonly string[] }): Promise<Asset[]>;
  list(args: ListAssetsInput): Promise<{ assets: Asset[]; next: string | null }>;
  listRecursive(args: ListRecursiveAssetsInput): Promise<{ assets: Asset[]; next?: string | null }>;
  findByWorkspacePath(args: { userId: string; projectId: string; path: string }): Promise<Asset | null>;
  localPath(args: { userId: string; id: string; includeExternal?: boolean }): Promise<string | null>;
  readBytes(args: { userId: string; id: string }): Promise<{ asset: Asset; bytes: Uint8Array } | null>;

  // Create / stage / commit
  save(input: SaveAssetInput): Promise<Asset>;
  /** Optional save returning whether an existing stable-ID asset was replayed without new writes. */
  saveDetailed?(input: SaveAssetInput): Promise<{ asset: Asset; replayed: boolean }>;
  /**
   * Index an existing project file without rewriting or republishing its bytes
   * on disk (used by `ensureAssetForPath` in daemon mode, `TS-13`).
   */
  adoptWorkspaceFile?(args: {
    userId: string;
    projectId: string;
    path: string;
    name: string;
    contentType: string;
    size: number;
    modifiedAt: number;
    partialHash: string;
  }): Promise<Asset>;
  stage(input: StageAssetInput): Promise<StagedAssetHandle>;
  commitStaged(input: CommitStagedAssetInput): Promise<{ asset: Asset; replayed: boolean }>;
  discardStaged(args: { userId: string; handle: string }): Promise<void>;
  createFolder(args: { userId: string; projectId?: string | null; parentId: string; name: string }): Promise<Asset>;

  // Mutate / delete
  update(input: UpdateAssetInput): Promise<Asset>;
  delete(args: {
    userId: string;
    id: string;
    force?: boolean;
    clearUndoReferences?: boolean;
  }): Promise<{ deleted_asset_ids: string[] }>;

  // External & cross-project
  createExternal(input: CreateExternalAssetInput): Promise<Asset>;
  relink(args: { userId: string; id: string; path: string; duration?: number | null }): Promise<Asset>;
  collectLinked(args: { userId: string; projectId: string; signal?: AbortSignal }): Promise<CollectLinkedAssetsResult>;
  copyToProject(args: { userId: string; assetId: string; projectId: string }): Promise<{ asset: Asset; copied: boolean }>;
  moveToProject(args: { userId: string; assetId: string; projectId: string }): Promise<Asset>;

  // Maintenance & Markdown versions
  rescan(args: {
    userId: string;
    projectId: string;
    pruneMissing?: boolean;
    reconcile?: boolean;
  }): Promise<RescanAssetsResult>;
  readonly textDocuments: TextDocumentBackend;
}
