/**
 * tRPC router for the storage domain — JSON ops only.
 * Binary PUT/GET stay as REST (/api/storage/*).
 */
import { stat } from "node:fs/promises";
import { loadAssetStorageConfig } from "@nodetool-ai/config";
import { createAssetUrlBuilder } from "@nodetool-ai/storage";

import { router } from "../index.js";
import { protectedProcedure } from "../middleware.js";
import { throwApiError } from "../error-formatter.js";
import { assetKeyOwner } from "@nodetool-ai/storage";
import {
  callerOwnsStorageKey,
  canReadStorageKey,
  isRuntimeScratchKey
} from "../../lib/storage-access.js";
import {
  localAssetPath,
  resolveExistingAssetKey
} from "@nodetool-ai/asset-services/asset-paths";
import { getAssetAdapter } from "@nodetool-ai/asset-services/storage";
import {
  eraseFileInput,
  eraseFileOutput,
  erasePreviewOutput,
  projectFileListsInput,
  projectFileListsOutput,
  uneraseFileOutput,
  signUrlInput,
  signUrlOutput,
  localPathsInput,
  localPathsOutput,
  storageAllowanceOutput,
  storageFilesOutput,
  type StorageHolder
} from "@nodetool-ai/protocol/api-schemas/storage.js";
import {
  Asset,
  isSharedDocumentType,
  storageAllowanceStatus,
  storageFiles,
  type StorageHolder as ModelStorageHolder
} from "@nodetool-ai/models";
import {
  eraseProjectFile,
  EraseRequestError,
  previewErase,
  takeOffErasedList,
  type EraseHost
} from "@nodetool-ai/project-services/project-erase";
import { effectiveAccess, loadAccessDocument } from "../../lib/document-access.js";
import { externalAssetsAvailable } from "../../lib/external-assets.js";
import { projectFileLists, ProjectFileListsNotFound } from "../../lib/project-file-lists.js";
import { ApiErrorCode } from "@nodetool-ai/protocol/api-schemas/api-error-code.js";

// ── Key validation (mirrors storage-api.ts) ──────────────────────────────────

function validateStorageKey(key: string): string | null {
  if (!key) return "Key is required";
  if (key.startsWith("/")) return "Key must not be absolute path";
  const parts = key
    .replace(/\\/g, "/")
    .split("/")
    .filter((p) => p && p !== ".");
  if (parts.some((p) => p === ".."))
    return "Key must not contain path traversal";
  return null; // valid
}

// ── URL builder (lazy, cached per backend kind) ───────────────────────────────

let _urlBuilder: ((key: string) => Promise<string>) | null = null;
let _urlBuilderKind: string | null = null;

function getUrlBuilder(): (key: string) => Promise<string> {
  const config = loadAssetStorageConfig();
  if (!_urlBuilder || _urlBuilderKind !== config.kind) {
    _urlBuilderKind = config.kind;
    _urlBuilder = createAssetUrlBuilder(config);
  }
  return _urlBuilder;
}

// ── Key resolution ───────────────────────────────────────────────────────────

/**
 * The stored key `userId` reads for `key`, or null when the caller may not
 * read it.
 *
 * Prefer the owner-prefixed object; fall back to the flat legacy key when a
 * deployment hasn't run `nodetool storage migrate-keys` yet. Also handle the
 * reverse: a flat asset reference (e.g. from an old `asset://<id>.png`
 * markdown image) is translated to the current owner-prefixed key when that
 * object exists. A prefixed key that passed the read check is the caller's
 * own or, for a collaborator, that of an owner whose shared document shows
 * the asset.
 */
async function resolveReadableKey(
  userId: string,
  key: string
): Promise<string | null> {
  if (!(await canReadStorageKey(userId, key))) return null;
  // A run's scratch object has no owner segment to resolve: `temp` and
  // `assets` are reserved prefixes, not user ids.
  if (isRuntimeScratchKey(key)) return key;
  const adapter = getAssetAdapter();
  const owner = assetKeyOwner(key);
  if (owner !== null) {
    const resolved = await resolveExistingAssetKey(
      adapter,
      owner,
      key.slice(owner.length + 1)
    );
    if (!resolved) return key;
    // Falling back drops the owner prefix, and the prefix was the only
    // thing that vouched for ownership — `<me>/<someone-else's-id>.png`
    // would otherwise resolve to (and sign) their flat object. Re-check
    // against the `assets` row, exactly as the REST route does.
    const stillOwned =
      assetKeyOwner(resolved) === owner ||
      (await callerOwnsStorageKey(owner, resolved));
    return stillOwned ? resolved : null;
  }
  // Flat key (legacy or from `asset://<id>.ext`): prefer the owner-prefixed
  // object when it exists, otherwise keep the flat key. This lets
  // `asset://<asset-id>.png` references resolve to `<user>/<asset-id>.png` on
  // deployments that have migrated.
  const resolved = await resolveExistingAssetKey(adapter, userId, key);
  if (!resolved) return key;
  const stillOwned =
    assetKeyOwner(resolved) === userId ||
    (await callerOwnsStorageKey(userId, resolved));
  return stillOwned ? resolved : null;
}

// ── Local paths ──────────────────────────────────────────────────────────────

const STORAGE_PATH_PREFIX = "/api/storage/";

/**
 * The storage key a reference names, or null for a reference that names
 * none: `/api/storage/<key>` (relative or absolute URL, query ignored) or
 * `asset://<id>.<ext>`. Only the key is read from an absolute URL; its host
 * plays no part, since the file is looked up on this server.
 */
function storageKeyOfReference(reference: string): string | null {
  let pathname: string;
  if (reference.startsWith("asset://")) {
    const rest = stripQueryAndFragment(reference.slice("asset://".length));
    return rest.includes(".") && !rest.includes("/") ? rest : null;
  }
  if (/^https?:\/\//.test(reference)) {
    try {
      pathname = new URL(reference).pathname;
    } catch {
      return null;
    }
  } else {
    pathname = stripQueryAndFragment(
      reference.startsWith("/") ? reference : `/${reference}`
    );
  }
  if (!pathname.startsWith(STORAGE_PATH_PREFIX)) return null;
  try {
    const key = decodeURIComponent(pathname.slice(STORAGE_PATH_PREFIX.length));
    return validateStorageKey(key) === null ? key : null;
  } catch {
    return null;
  }
}

function stripQueryAndFragment(value: string): string {
  const query = value.indexOf("?");
  const fragment = value.indexOf("#");
  const cuts = [query, fragment].filter((index) => index >= 0);
  return cuts.length > 0 ? value.slice(0, Math.min(...cuts)) : value;
}

/** A file and its size and mtime, or all nulls when there is none. */
async function localFileEntry(
  filePath: string | null
): Promise<{ path: string | null; size: number | null; modified_at: number | null }> {
  if (filePath) {
    const info = await stat(filePath).catch(() => null);
    if (info?.isFile()) {
      return { path: filePath, size: info.size, modified_at: Math.trunc(info.mtimeMs) };
    }
  }
  return { path: null, size: null, modified_at: null };
}

/** The local file behind a storage reference the caller may read. */
async function localPathOfReference(
  userId: string,
  reference: string
): Promise<string | null> {
  const key = storageKeyOfReference(reference);
  if (key === null) return null;
  const readable = await resolveReadableKey(userId, key);
  if (readable === null) return null;
  const adapter = getAssetAdapter();
  return adapter.localPath(adapter.uriForKey(readable));
}

/** The local file of one of the caller's own assets. */
async function localPathOfAsset(
  userId: string,
  assetId: string
): Promise<string | null> {
  const asset = await Asset.find(userId, assetId).catch(() => null);
  if (!asset || asset.content_type === "folder") return null;
  return localAssetPath(
    getAssetAdapter(),
    asset.user_id,
    asset.id,
    asset.content_type
  );
}

// ── Storage view ─────────────────────────────────────────────────────────────

/** Whether the document exists and the caller owns it. */
async function ownsDocument(userId: string, documentType: string, documentId: string): Promise<boolean> {
  if (documentType !== "workflow" && !isSharedDocumentType(documentType)) return false;
  const document = await loadAccessDocument(documentType, documentId);
  return document?.user_id === userId;
}

function holderResponse(holder: ModelStorageHolder): StorageHolder {
  switch (holder.kind) {
    case "current":
      return { kind: "current", document_type: holder.documentType, document_id: holder.documentId };
    case "version":
      return {
        kind: "version",
        document_type: holder.documentType,
        document_id: holder.documentId,
        version_id: holder.versionId
      };
    case "deleted_document":
      return {
        kind: "deleted_document",
        document_type: holder.documentType,
        document_id: holder.documentId,
        name: holder.name,
        purge_at: holder.purgeAt
      };
    case "deleted_project":
      return { kind: "deleted_project", project_id: holder.projectId, name: holder.name, purge_at: holder.purgeAt };
  }
}

// ── Erase ────────────────────────────────────────────────────────────────────

function eraseHost(): EraseHost {
  return {
    storage: getAssetAdapter(),
    async documentRole(userId, kind, id) {
      return (await effectiveAccess(userId, kind, id))?.role ?? null;
    }
  };
}

const API_CODE_BY_ERASE_CODE: Record<EraseRequestError["code"], ApiErrorCode> = {
  NOT_FOUND: ApiErrorCode.NOT_FOUND,
  FORBIDDEN: ApiErrorCode.FORBIDDEN,
  INVALID: ApiErrorCode.INVALID_INPUT
};

async function withEraseRefusal<T>(body: () => Promise<T>): Promise<T> {
  try {
    return await body();
  } catch (error) {
    if (error instanceof EraseRequestError) throwApiError(API_CODE_BY_ERASE_CODE[error.code], error.message);
    throw error;
  }
}

// ── Router ────────────────────────────────────────────────────────────────────

export const storageRouter = router({
  signUrl: protectedProcedure
    .input(signUrlInput)
    .output(signUrlOutput)
    .query(async ({ ctx, input }) => {
      const validationError = validateStorageKey(input.key);
      if (validationError) {
        throwApiError(ApiErrorCode.INVALID_INPUT, validationError);
      }
      const key = await resolveReadableKey(ctx.userId, input.key);
      if (key === null) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Object not found");
      }
      const url = await getUrlBuilder()(key);
      return { url };
    }),

  /**
   * The local files behind storage references, for a native client on the
   * same machine that reads them in place instead of downloading them. Off
   * wherever external assets are off: production, and any backend that is
   * not the local file store. A reference the caller cannot read, or that
   * no file holds, answers a null path.
   */
  localPaths: protectedProcedure
    .input(localPathsInput)
    .output(localPathsOutput)
    .query(async ({ ctx, input }) => {
      if (!externalAssetsAvailable()) {
        throwApiError(
          ApiErrorCode.FORBIDDEN,
          "Local file paths are available only on a local server with file storage"
        );
      }
      const userId = ctx.userId;
      const [uris, assetIds] = await Promise.all([
        Promise.all(
          input.uris.map(async (uri) => ({
            uri,
            ...(await localFileEntry(
              await localPathOfReference(userId, uri).catch(() => null)
            ))
          }))
        ),
        Promise.all(
          input.asset_ids.map(async (assetId) => ({
            asset_id: assetId,
            ...(await localFileEntry(
              await localPathOfAsset(userId, assetId).catch(() => null)
            ))
          }))
        )
      ]);
      return { uris, asset_ids: assetIds };
    }),

  /** The caller's storage use against the allowance (WP2.3). */
  allowance: protectedProcedure.output(storageAllowanceOutput).query(async ({ ctx }) => {
    const status = await storageAllowanceStatus(ctx.userId);
    return {
      used_bytes: status.usedBytes,
      file_count: status.fileCount,
      allowance_bytes: status.allowanceBytes,
      over_allowance: status.overAllowance,
      near_allowance: status.nearAllowance
    };
  }),

  /**
   * The storage view: every file the caller's use counts and what keeps it.
   * A document of another person that refers to the caller's file is not
   * named.
   */
  files: protectedProcedure.output(storageFilesOutput).query(async ({ ctx }) => {
    const files = await storageFiles(ctx.userId, (type, id) => ownsDocument(ctx.userId, type, id));
    return {
      files: files.map((file) => ({
        hash: file.hash,
        size: file.size,
        projects: file.projects,
        asset_ids: file.assetIds,
        holders: file.holders.map(holderResponse)
      }))
    };
  }),

  /** What the erase dialog lists before the confirmation (FR79). Owner only. */
  erasePreview: protectedProcedure
    .input(eraseFileInput)
    .output(erasePreviewOutput)
    .query(({ ctx, input }) => withEraseRefusal(() => previewErase(eraseHost(), ctx.userId, input))),

  /**
   * Erases a file of a cloud project, or answers with the current content
   * that shows it. Owner only (SR33).
   */
  erase: protectedProcedure
    .input(eraseFileInput)
    .output(eraseFileOutput)
    .mutation(({ ctx, input }) => withEraseRefusal(() => eraseProjectFile(eraseHost(), ctx.userId, input))),

  /**
   * The project's Incomplete and erased lists as the caller may see them:
   * only files that content the caller may read refers to (SR32, AC73).
   */
  projectFileLists: protectedProcedure
    .input(projectFileListsInput)
    .output(projectFileListsOutput)
    .query(async ({ ctx, input }) => {
      try {
        return await projectFileLists(ctx.userId, input.project_id);
      } catch (error) {
        if (error instanceof ProjectFileListsNotFound) throwApiError(ApiErrorCode.NOT_FOUND, error.message);
        throw error;
      }
    }),

  /** Takes a file off the project's erased list. Owner only. */
  unerase: protectedProcedure
    .input(eraseFileInput)
    .output(uneraseFileOutput)
    .mutation(async ({ ctx, input }) => ({
      removed: await withEraseRefusal(() => takeOffErasedList(eraseHost(), ctx.userId, input))
    }))
});
