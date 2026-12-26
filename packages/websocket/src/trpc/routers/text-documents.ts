/**
 * Text documents router: the stored versions of a Markdown document
 * (docs/document-editor/prd.md, R11) and the workflows that reference it
 * (R15), and imports and exports (R17-R19). Reads, writes, and version
 * operations route through the active `AssetBackend.textDocuments`.
 */

import {
  Asset,
  GOOGLE_ACCESS_TOKEN_KEY,
  TextDocumentVersion,
  getSecret,
  textDocumentContentHash,
  workflowsReferencingDocument
} from "@nodetool-ai/models";
import { AssetBackendError } from "@nodetool-ai/asset-services/backend";
import {
  TextDocumentError,
  isMarkdownDocument
} from "@nodetool-ai/asset-services/text-documents";
import {
  createTextDocumentVersionInput,
  createTextDocumentVersionOutput,
  deleteTextDocumentVersionInput,
  deleteTextDocumentVersionOutput,
  exportGoogleDocInput,
  exportGoogleDocOutput,
  exportTextDocumentInput,
  importGoogleDocInput,
  importTextDocumentInput,
  textDocumentFileOutput,
  getTextDocumentVersionInput,
  getTextDocumentVersionOutput,
  listTextDocumentVersionsOutput,
  renameTextDocumentVersionInput,
  renameTextDocumentVersionOutput,
  restoreTextDocumentVersionInput,
  restoreTextDocumentVersionOutput,
  textDocumentReferencesOutput,
  textDocumentRef
} from "@nodetool-ai/protocol/api-schemas/text-documents.js";
import { ApiErrorCode } from "../../error-codes.js";
import { router } from "../index.js";
import { protectedProcedure } from "../middleware.js";
import { throwApiError } from "../error-formatter.js";
import {
  getServerAssetBackend,
  rethrowAssetBackendTrpcError
} from "../../lib/asset-backend.js";

function versionResponse(version: TextDocumentVersion) {
  return {
    version: version.version,
    name: version.name,
    save_type: version.save_type,
    cause_id: version.cause_id,
    created_at: version.created_at,
    content_hash: version.content_hash
  };
}

async function loadDocument(userId: string, assetId: string): Promise<Asset> {
  const backend = getServerAssetBackend(userId);
  let asset: Asset | null;
  try {
    asset = await backend.get({ userId, id: assetId });
  } catch (error) {
    rethrowAssetBackendTrpcError(error);
  }
  if (!asset || asset.content_type === "folder") {
    throwApiError(ApiErrorCode.NOT_FOUND, `Document ${assetId} was not found.`);
  }
  if (!isMarkdownDocument(asset)) {
    throwApiError(
      ApiErrorCode.NOT_FOUND,
      `${asset.name} is not a Markdown document (${asset.content_type}).`
    );
  }
  return asset;
}

const transfer = () => import("@nodetool-ai/agents/text-document-transfer");

function fileResponse(asset: Asset) {
  return { asset_id: asset.id, name: asset.name, path: asset.workspace_path ?? null };
}

/** Run an import or export, answering a source it cannot handle as invalid input. */
async function transferring<T>(body: () => Promise<T>): Promise<T> {
  const { DocumentTransferError } = await transfer();
  try {
    return await body();
  } catch (error) {
    if (error instanceof DocumentTransferError || error instanceof TextDocumentError) {
      throwApiError(ApiErrorCode.INVALID_INPUT, error.message);
    }
    if (error instanceof AssetBackendError) {
      rethrowAssetBackendTrpcError(error);
    }
    throw error;
  }
}

/** The user's Google access token, or an error that asks them to sign in. */
async function googleToken(userId: string): Promise<string> {
  const token = await getSecret(GOOGLE_ACCESS_TOKEN_KEY, userId);
  if (!token) {
    throwApiError(
      ApiErrorCode.UNAUTHORIZED,
      "Sign in with Google in Settings to use Google Docs."
    );
  }
  return token;
}

export const textDocumentsRouter = router({
  references: protectedProcedure
    .input(textDocumentRef)
    .output(textDocumentReferencesOutput)
    .query(async ({ ctx, input }) => {
      const asset = await loadDocument(ctx.userId, input.asset_id);
      const workflows = await workflowsReferencingDocument(ctx.userId, asset.id);
      return {
        workflows: workflows.map((workflow) => ({
          workflow_id: workflow.workflowId,
          name: workflow.name,
          node_ids: workflow.nodes.map((node) => node.nodeId)
        }))
      };
    }),

  versions: protectedProcedure
    .input(textDocumentRef)
    .output(listTextDocumentVersionsOutput)
    .query(async ({ ctx, input }) => {
      const asset = await loadDocument(ctx.userId, input.asset_id);
      const backend = getServerAssetBackend(ctx.userId);
      try {
        const versions = await backend.textDocuments.listVersions({
          userId: ctx.userId,
          assetId: asset.id
        });
        return { versions: versions.map(versionResponse) };
      } catch (error) {
        rethrowAssetBackendTrpcError(error);
      }
    }),

  version: protectedProcedure
    .input(getTextDocumentVersionInput)
    .output(getTextDocumentVersionOutput)
    .query(async ({ ctx, input }) => {
      const asset = await loadDocument(ctx.userId, input.asset_id);
      const backend = getServerAssetBackend(ctx.userId);
      let version: TextDocumentVersion | null;
      try {
        version = await backend.textDocuments.getVersion({
          userId: ctx.userId,
          assetId: asset.id,
          version: input.version
        });
      } catch (error) {
        rethrowAssetBackendTrpcError(error);
      }
      if (!version) {
        throwApiError(ApiErrorCode.NOT_FOUND, `Version ${input.version} not found`);
      }
      return { ...versionResponse(version), content: version.content };
    }),

  createVersion: protectedProcedure
    .input(createTextDocumentVersionInput)
    .output(createTextDocumentVersionOutput)
    .mutation(async ({ ctx, input }) => {
      const asset = await loadDocument(ctx.userId, input.asset_id);
      const backend = getServerAssetBackend(ctx.userId);
      try {
        const { content } = await backend.textDocuments.read({
          userId: ctx.userId,
          assetId: asset.id
        });
        const shouldDedupAutomatic =
          input.save_type === "autosave" ||
          (input.save_type === "agent_turn" && !input.name?.trim());
        if (shouldDedupAutomatic) {
          // Automatic checkpoints with unchanged content would only stack duplicates.
          const [newest] = await backend.textDocuments.listVersions({
            userId: ctx.userId,
            assetId: asset.id,
            limit: 1
          });
          if (newest?.content_hash === textDocumentContentHash(content)) {
            return { version: null };
          }
        }
        const version = await backend.textDocuments.createVersion({
          userId: ctx.userId,
          assetId: asset.id,
          content,
          cause: { saveType: input.save_type },
          name: input.name ?? null
        });
        return { version: versionResponse(version) };
      } catch (error) {
        rethrowAssetBackendTrpcError(error);
      }
    }),

  renameVersion: protectedProcedure
    .input(renameTextDocumentVersionInput)
    .output(renameTextDocumentVersionOutput)
    .mutation(async ({ ctx, input }) => {
      const asset = await loadDocument(ctx.userId, input.asset_id);
      const backend = getServerAssetBackend(ctx.userId);
      try {
        const updated = await backend.textDocuments.renameVersion({
          userId: ctx.userId,
          assetId: asset.id,
          version: input.version,
          name: input.name
        });
        return { version: versionResponse(updated) };
      } catch (error) {
        rethrowAssetBackendTrpcError(error);
      }
    }),

  deleteVersion: protectedProcedure
    .input(deleteTextDocumentVersionInput)
    .output(deleteTextDocumentVersionOutput)
    .mutation(async ({ ctx, input }) => {
      const asset = await loadDocument(ctx.userId, input.asset_id);
      const backend = getServerAssetBackend(ctx.userId);
      try {
        await backend.textDocuments.deleteVersion({
          userId: ctx.userId,
          assetId: asset.id,
          version: input.version
        });
        return { deleted_version: input.version };
      } catch (error) {
        rethrowAssetBackendTrpcError(error);
      }
    }),

  restore: protectedProcedure
    .input(restoreTextDocumentVersionInput)
    .output(restoreTextDocumentVersionOutput)
    .mutation(async ({ ctx, input }) => {
      const asset = await loadDocument(ctx.userId, input.asset_id);
      const backend = getServerAssetBackend(ctx.userId);
      try {
        const { asset: saved, restored, latest } =
          await backend.textDocuments.restoreVersion({
            userId: ctx.userId,
            assetId: asset.id,
            version: input.version
          });
        return {
          restored_version: restored.version,
          updated_at: saved.updated_at,
          latest_version: latest.version
        };
      } catch (error) {
        rethrowAssetBackendTrpcError(error);
      }
    }),

  import: protectedProcedure
    .input(importTextDocumentInput)
    .output(textDocumentFileOutput)
    .mutation(async ({ ctx, input }) => {
      const { importAssetAsDocument } = await transfer();
      const created = await transferring(() =>
        importAssetAsDocument({
          userId: ctx.userId,
          sourceAssetId: input.asset_id,
          name: input.name
        })
      );
      return fileResponse(created);
    }),

  export: protectedProcedure
    .input(exportTextDocumentInput)
    .output(textDocumentFileOutput)
    .mutation(async ({ ctx, input }) => {
      const asset = await loadDocument(ctx.userId, input.asset_id);
      const { exportDocumentFile } = await transfer();
      return fileResponse(
        await transferring(() =>
          exportDocumentFile(asset, input.format, {
            directory: input.directory,
            name: input.name
          })
        )
      );
    }),

  importGoogleDoc: protectedProcedure
    .input(importGoogleDocInput)
    .output(textDocumentFileOutput)
    .mutation(async ({ ctx, input }) => {
      const { googleDocIdOf, importGoogleDoc } = await transfer();
      const documentId = googleDocIdOf(input.document);
      if (!documentId) {
        throwApiError(ApiErrorCode.INVALID_INPUT, "Paste a Google Doc link or its id.");
      }
      const token = await googleToken(ctx.userId);
      const created = await transferring(() =>
        importGoogleDoc({
          userId: ctx.userId,
          token,
          documentId,
          projectId: input.project_id,
          directory: input.directory
        })
      );
      return fileResponse(created);
    }),

  exportGoogleDoc: protectedProcedure
    .input(exportGoogleDocInput)
    .output(exportGoogleDocOutput)
    .mutation(async ({ ctx, input }) => {
      const asset = await loadDocument(ctx.userId, input.asset_id);
      const token = await googleToken(ctx.userId);
      const { exportGoogleDoc } = await transfer();
      const doc = await exportGoogleDoc({ token, document: asset, title: input.title });
      return { document_id: doc.id, name: doc.name, url: doc.url };
    })
});
