/**
 * The server's side of a receive from a cloud project: the storage it reads
 * files from, the access rules it checks and the reference sets that decide
 * which files a reader gets (`@nodetool-ai/project-services/cloud-receive`).
 */
import { Asset } from "@nodetool-ai/models";
import { refsOf } from "@nodetool-ai/protocol";
import type { ReceiveHost } from "@nodetool-ai/project-services/cloud-receive";
import type { EffectiveAccessItem } from "@nodetool-ai/protocol/api-schemas/workflows.js";
import { grantedAccess, type AccessKind } from "./document-access.js";
import { readableFilesOf } from "./document-refs.js";
import { getAssetAdapter } from "@nodetool-ai/asset-services/storage";

/**
 * The access a receive works under. A public workflow gives none (review
 * F3), and a viewer receives only through a grant that allows downloads,
 * since a receive delivers the original files.
 */
async function receiveAccess(userId: string, kind: AccessKind, id: string): Promise<EffectiveAccessItem | null> {
  const access = await grantedAccess(userId, kind, id);
  if (!access || (access.role === "viewer" && !access.options.allow_download)) return null;
  return access;
}

export function receiveHost(): ReceiveHost {
  return {
    storage: getAssetAdapter(),
    async documentRole(userId, kind, id) {
      return (await receiveAccess(userId, kind, id))?.role ?? null;
    },
    async readableFiles(userId, kind, id, content, onlyAssetId) {
      const access = await receiveAccess(userId, kind, id);
      if (!access) return [];
      const refs = [...new Set(refsOf(kind, content))];
      const files = await readableFilesOf(
        kind,
        id,
        access,
        onlyAssetId === undefined ? refs : refs.filter((ref) => ref === onlyAssetId)
      );
      // One query for every file, not one per file.
      const rows = new Map<string, Asset>();
      for (const row of await Asset.getMany<Asset>(files)) rows.set(row.id, row);
      return files.map((assetId) => {
        const asset = rows.get(assetId);
        return {
          assetId,
          hash: asset?.content_hash ?? null,
          size: Number(asset?.size ?? 0),
          name: asset?.name ?? assetId,
          contentType: asset?.content_type ?? "application/octet-stream",
          path: asset?.workspace_path ?? null
        };
      });
    }
  };
}
