import { useEffect, useMemo, useState } from "react";
import { isPackageAssetUri } from "@nodetool-ai/protocol";
import type { TimelineClip } from "@nodetool-ai/timeline";

import { useAssetReader } from "../hostMedia.js";
import { useAssetRevisionStore } from "../stores/TimelineInstance.js";

/**
 * The `updated_at` of the set asset behind every baked 3D clip in `clips`,
 * keyed by asset id, for the renderers that decide whether a bake still
 * shows its clip. Read again whenever `AssetRevisionStore` reports a save of
 * one of them. An asset not read yet, or not readable, has no entry, and the
 * bake is then judged by its hash alone.
 */
export function useModel3DBakeAssetRevisions(
  clips: readonly TimelineClip[]
): ReadonlyMap<string, string> {
  const getAsset = useAssetReader();
  const assetKey = useMemo(() => {
    const ids = new Set<string>();
    for (const clip of clips) {
      if (clip.model3dStyle?.bake && clip.currentAssetId && !isPackageAssetUri(clip.currentAssetId)) {
        ids.add(clip.currentAssetId);
      }
    }
    return [...ids].sort().join("\n");
  }, [clips]);
  const saves = useAssetRevisionStore((s) => s.revisions);
  const saveKey = assetKey
    .split("\n")
    .map((id) => `${id}:${saves[id] ?? 0}`)
    .join("\n");
  const [revisions, setRevisions] = useState<ReadonlyMap<string, string>>(
    () => new Map()
  );
  useEffect(() => {
    const assetIds = assetKey === "" ? [] : assetKey.split("\n");
    let cancelled = false;
    void Promise.all(
      assetIds.map(async (assetId): Promise<[string, string] | null> => {
        try {
          const revision = (await getAsset(assetId)).updated_at;
          return revision ? [assetId, revision] : null;
        } catch {
          // Unreadable: the bake is judged by its hash alone.
          return null;
        }
      })
    ).then((entries) => {
      if (cancelled) return;
      const next = new Map(
        entries.filter((entry): entry is [string, string] => entry !== null)
      );
      setRevisions((previous) =>
        previous.size === next.size &&
        [...next].every(([id, revision]) => previous.get(id) === revision)
          ? previous
          : next
      );
    });
    return () => {
      cancelled = true;
    };
  }, [assetKey, saveKey, getAsset]);
  return revisions;
}
