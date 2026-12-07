/**
 * Add a library model to the set a 3D clip films. Both files are read, merged
 * by `mergeModelIntoSet`, and the set is saved back under its own id, which
 * is what the model editor's save does: every clip drawing the set reloads it,
 * and a blockout reference rendered before reads as stale by the asset's
 * revision.
 */

import { useCallback } from "react";

import type { Model3DSceneObject, Vec3 } from "@nodetool-ai/model3d";
import { useAssetStore } from "../../stores/AssetStore";
import { useAssetRevisionStore } from "../../stores/AssetRevisionStore";
import { resolveMediaUri } from "../../utils/resolveMediaUri";
import { mergeModelIntoSet } from "../../components/timeline/addModelToSet";

async function assetBytes(assetId: string): Promise<Uint8Array> {
  const url = await resolveMediaUri(`asset://${assetId}`);
  if (!url) {
    throw new Error(`Asset ${assetId} has no download URL.`);
  }
  // A set is saved in place under the same URL, so a cached copy would merge
  // into an older set and the save below would drop the newer edits.
  const response = await fetch(url, { cache: "no-cache" });
  if (!response.ok) {
    throw new Error(`Could not read asset ${assetId} (HTTP ${response.status}).`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export interface AddModelToSetRequest {
  setAssetId: string;
  model: { id: string; name: string };
  position: Vec3;
}

export function useAddModelToSet(): (
  request: AddModelToSetRequest
) => Promise<Model3DSceneObject | null> {
  const updateAsset = useAssetStore((s) => s.update);
  const invalidateQueries = useAssetStore((s) => s.invalidateQueries);

  return useCallback(
    async ({ setAssetId, model, position }: AddModelToSetRequest) => {
      const [setBytes, modelBytes] = await Promise.all([
        assetBytes(setAssetId),
        assetBytes(model.id)
      ]);
      const merged = mergeModelIntoSet(setBytes, modelBytes, model.name, position);
      await updateAsset({
        id: setAssetId,
        data: bytesToBase64(merged.bytes),
        data_encoding: "base64",
        content_type: merged.contentType
      });
      invalidateQueries(["asset", setAssetId]);
      useAssetRevisionStore.getState().bump(setAssetId);
      return merged.object;
    },
    [invalidateQueries, updateAsset]
  );
}
