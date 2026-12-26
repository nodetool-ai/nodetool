/**
 * `ProcessingContextModelInterfaces` text-document and asset lookup methods
 * routed through `AssetBackend` (`resolveAssetBackend`).
 */
import {
  appendSeparator,
  type WriteTextDocumentInterfaceArgs
} from "../text-documents.js";
import { resolveAssetBackend, type AssetBackendResolver } from "./resolver.js";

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
      const { asset, content: previous } = await backend.textDocuments.read({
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
      const saved = await backend.textDocuments.write({
        userId: args.userId,
        assetId: asset.id,
        content: next,
        cause: { saveType: "workflow_run", causeId: args.causeId },
        ...(metadata !== undefined && { metadata })
      });
      return {
        id: saved.id,
        content_type: saved.content_type,
        name: saved.name,
        metadata: saved.metadata ?? null,
        workspace_path: saved.workspace_path ?? null
      };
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
