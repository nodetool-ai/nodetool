/**
 * The `updated_at` of a 3D clip's set asset, for the Blockout reference rows.
 *
 * A set is saved in place under the same id, so its revision is the only thing
 * that shows the reference was rendered from an older set. The query shares
 * the `["asset", id]` key the model editor invalidates when it saves, so a save
 * there moves this value without a reload.
 */

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { TimelineClip } from "@nodetool-ai/timeline";

import { useAssetStore } from "../../stores/AssetStore";
import { useAssetRevisionStore } from "../../stores/AssetRevisionStore";

/** Undefined while the asset loads or when it has no revision. */
export function useModel3DAssetRevision(
  assetId: string | undefined
): string | undefined {
  const getAsset = useAssetStore((s) => s.get);
  const { data } = useQuery({
    queryKey: ["asset", assetId],
    queryFn: () => getAsset(assetId ?? ""),
    enabled: Boolean(assetId),
    staleTime: 0
  });
  return assetId ? (data?.updated_at ?? undefined) : undefined;
}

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
  const getAsset = useAssetStore((s) => s.get);
  const assetKey = useMemo(() => {
    const ids = new Set<string>();
    for (const clip of clips) {
      if (clip.model3dStyle?.bake && clip.currentAssetId) {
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
