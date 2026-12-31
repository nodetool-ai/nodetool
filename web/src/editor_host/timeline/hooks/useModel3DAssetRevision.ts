import { isPackageAssetUri } from "@nodetool-ai/protocol";
import { useAssetById } from "../../../serverState/useAssetById";

/** The model editor updates this same asset query after saving the set. */
export function useModel3DAssetRevision(assetId: string | undefined): string | undefined {
  const id = assetId && !isPackageAssetUri(assetId) ? assetId : undefined;
  const { data } = useAssetById(id);
  return id ? data?.updated_at ?? undefined : undefined;
}
