/**
 * The store port methods that the direct generation handlers of
 * `@nodetool-ai/generation-services` read and delete assets through,
 * routed via `AssetBackend` (`getServerAssetBackend(userId)`).
 */
import type { Asset } from "@nodetool-ai/models";
import type {
  AssetInfoEntry,
  ProcessingContextModelInterfaces
} from "@nodetool-ai/runtime";
import { AssetNotFoundError } from "@nodetool-ai/asset-services/backend";
import { getServerAssetBackend } from "../lib/asset-backend.js";

type HandlerModelInterfaces = Pick<
  ProcessingContextModelInterfaces,
  "readAssetBytes" | "deleteAsset"
>;

function assetInfo(asset: Asset): AssetInfoEntry {
  return {
    id: asset.id,
    content_type: asset.content_type,
    name: asset.name,
    metadata: asset.metadata ?? null,
    workspace_path: asset.workspace_path ?? null
  };
}

export function handlerModelInterfaces(): HandlerModelInterfaces {
  return {
    readAssetBytes: async ({ userId, id }) => {
      const read = await getServerAssetBackend(userId).readBytes({
        userId,
        id
      });
      return read ? { asset: assetInfo(read.asset), bytes: read.bytes } : null;
    },
    deleteAsset: async ({ userId, id }) => {
      try {
        await getServerAssetBackend(userId).delete({ userId, id });
        return true;
      } catch (error) {
        if (error instanceof AssetNotFoundError) {
          return false;
        }
        throw error;
      }
    }
  };
}
