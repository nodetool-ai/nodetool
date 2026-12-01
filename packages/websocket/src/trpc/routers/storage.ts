/**
 * tRPC router for the storage domain — JSON ops only.
 * Binary PUT/GET stay as REST (/api/storage/*).
 */
import { loadAssetStorageConfig } from "@nodetool-ai/config";
import { createAssetUrlBuilder } from "@nodetool-ai/storage";

import { router } from "../index.js";
import { protectedProcedure } from "../middleware.js";
import { throwApiError } from "../error-formatter.js";
import {
  localFileEntry,
  localPathOfAsset,
  localPathOfReference,
  resolveReadableKey,
  validateStorageKey
} from "../../lib/local-paths.js";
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
