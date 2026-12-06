/**
 * The Drizzle side of the store port methods that the direct generation
 * handlers of `@nodetool-ai/generation-services` read: an asset's bytes, and
 * the delete of an asset a failed request stored. Each method's contract and
 * its daemon mapping are on the port, in `@nodetool-ai/runtime-core`.
 */
import { Asset } from "@nodetool-ai/models";
import type {
  AssetInfoEntry,
  ProcessingContextModelInterfaces
} from "@nodetool-ai/runtime";
import { assetObjectKey } from "@nodetool-ai/storage";
import { retrieveAssetBytes } from "@nodetool-ai/asset-services/asset-paths";
import { deleteProjectAssetFile } from "@nodetool-ai/asset-services/project-asset";
import { getAssetAdapter } from "@nodetool-ai/asset-services/storage";
import { thumbnailKey } from "@nodetool-ai/asset-services/thumbnail";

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
      const asset = await Asset.find(userId, id);
      if (!asset) return null;
      // `id` may be a short id the row lookup resolved. Storage keys use the
      // full one.
      const bytes = await retrieveAssetBytes(
        getAssetAdapter(),
        userId,
        asset.id,
        asset.content_type
      );
      return bytes ? { asset: assetInfo(asset), bytes } : null;
    },
    deleteAsset: async ({ userId, id }) => {
      const asset = await Asset.find(userId, id);
      if (!asset) return false;
      // The project file goes before its row, then the thumbnail object.
      await deleteProjectAssetFile(asset);
      const adapter = getAssetAdapter();
      const thumb = adapter.uriForKey(
        assetObjectKey(userId, thumbnailKey(asset.id))
      );
      if (await adapter.exists(thumb)) {
        await adapter.delete(thumb);
      }
      await asset.delete();
      return true;
    }
  };
}
