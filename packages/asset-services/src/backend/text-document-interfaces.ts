/**
 * `ProcessingContextModelInterfaces` text-document and asset lookup methods
 * routed through `AssetBackend` (`resolveAssetBackend`).
 */
import {
  appendSeparator,
  type WriteTextDocumentInterfaceArgs
} from "../text-documents.js";
import { resolveAssetBackend, type AssetBackendResolver } from "./resolver.js";
import { AssetConflictError } from "./types.js";

const MAX_WORKFLOW_WRITE_CAS_ATTEMPTS = 5;

/**
 * Return `getAssetInfo`, `writeTextDocument`, and `findProjectAsset` backed by
 * the active `AssetBackend` resolver.
 */
export function backendTextDocumentModelInterfaces(
  resolve: AssetBackendResolver = resolveAssetBackend
): {
  getAssetInfo: (args: {
    userId: string;
    assetId: string;
  }) => Promise<{
    id: string;
    content_type: string;
    name: string;
    metadata: Record<string, unknown> | null;
    workspace_path: string | null;
  } | null>;
  writeTextDocument: (
    args: WriteTextDocumentInterfaceArgs
  ) => Promise<{
    id: string;
    content_type: string;
    name: string;
    metadata: Record<string, unknown> | null;
    workspace_path: string | null;
  } | null>;
  findProjectAsset: (args: {
    userId: string;
    projectId: string;
    path: string;
  }) => Promise<{
    id: string;
    content_type: string;
    name: string;
    metadata: Record<string, unknown> | null;
  } | null>;
} {
  return {
    async getAssetInfo(args) {
      const asset = await resolve(args.userId).get({
        userId: args.userId,
        id: args.assetId
      });
      if (!asset) {
        return null;
      }
      return {
        id: asset.id,
        content_type: asset.content_type,
        name: asset.name,
        metadata: asset.metadata ?? null,
        workspace_path: asset.workspace_path ?? null
      };
    },

    async writeTextDocument(args) {
      const backend = resolve(args.userId);
      const found = await backend.get({
        userId: args.userId,
        id: args.assetId
      });
      if (!found) {
        return null;
      }
      // Optimistic CAS retry loop so concurrent user or external disk edits are
      // never silently discarded by a workflow append (`TS-20`).
      for (let attempt = 0; attempt < MAX_WORKFLOW_WRITE_CAS_ATTEMPTS; attempt += 1) {
        const {
          asset,
          content: previous,
          contentHash
        } = await backend.textDocuments.read({
          userId: args.userId,
          assetId: found.id
        });
        const next =
          args.mode === "append"
            ? previous + appendSeparator(previous) + args.content
            : args.content;
        const metadata = args.provenance
          ? {
              ...(asset.metadata ?? {}),
              written_by: {
                workflow_id: args.provenance.workflowId ?? null,
                node_id: args.provenance.nodeId ?? null,
                job_id: args.provenance.jobId ?? null,
                written_at: new Date().toISOString()
              }
            }
          : undefined;
        try {
          const saved = await backend.textDocuments.write({
            userId: args.userId,
            assetId: asset.id,
            content: next,
            cause: { saveType: "workflow_run", causeId: args.causeId },
            expectedUpdatedAt: asset.updated_at,
            ...(contentHash !== undefined && {
              expectedContentHash: contentHash
            }),
            ...(metadata !== undefined && { metadata })
          });
          return {
            id: saved.id,
            content_type: saved.content_type,
            name: saved.name,
            metadata: saved.metadata ?? null,
            workspace_path: saved.workspace_path ?? null
          };
        } catch (error) {
          if (
            error instanceof AssetConflictError &&
            attempt + 1 < MAX_WORKFLOW_WRITE_CAS_ATTEMPTS
          ) {
            continue;
          }
          throw error;
        }
      }
      throw new AssetConflictError(
        "Document changed repeatedly during concurrent write"
      );
    },

    async findProjectAsset(args) {
      const asset = await resolve(args.userId).findByWorkspacePath({
        userId: args.userId,
        projectId: args.projectId,
        path: args.path
      });
      if (!asset) {
        return null;
      }
      return {
        id: asset.id,
        content_type: asset.content_type,
        name: asset.name,
        metadata: asset.metadata ?? null
      };
    }
  };
}
