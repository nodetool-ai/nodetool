/**
 * The fullscreen viewer a Create grid opens on one of its tiles.
 *
 * The arrows, filmstrip, keys and swipe page through the tiles the grid shows,
 * in the grid's order, so a kind filter on Home keeps the viewer to that kind.
 * Without a list the viewer would page through the library folder instead.
 * A tracked take carries only its asset id, so its record is fetched here. A
 * take that is still rendering has no asset and is left out.
 */

import React, { Suspense, lazy, useMemo } from "react";

import { ContextMenuProvider } from "../../providers/ContextMenuProvider";
import { useAssetsForLocators } from "../../hooks/assets/useAssetsForLocators";
import type { Asset } from "../../stores/ApiTypes";
import type { CreateFeedItem } from "./createFeed";

const AssetViewer = lazy(() => import("../assets/AssetViewer"));

/** The asset a tile shows, the opened one standing in until its fetch lands. */
export const galleryAssetsFor = (
  items: readonly CreateFeedItem[],
  fetched: readonly (Asset | undefined)[],
  opened: Asset
): Asset[] =>
  items.flatMap((item, index) => {
    const asset =
      item.asset ??
      fetched[index] ??
      (item.assetId === opened.id ? opened : undefined);
    return asset ? [asset] : [];
  });

interface CreateFeedViewerProps {
  /** The tiles the grid shows, in its order, after its filter. */
  items: readonly CreateFeedItem[];
  asset: Asset;
  onClose: () => void;
}

const CreateFeedViewer: React.FC<CreateFeedViewerProps> = ({
  items,
  asset,
  onClose
}) => {
  // Only tracked takes need a fetch; tiles read from the asset list carry
  // their record.
  const fetched = useAssetsForLocators(
    items.map((item) =>
      item.asset || !item.assetId ? null : `asset://${item.assetId}`
    )
  );
  // The viewer returns to its opening asset whenever its list changes
  // identity, and the feed and the queries hand out new arrays on every
  // refetch. Only a change in which assets the grid shows rebuilds the list.
  const assets = galleryAssetsFor(items, fetched, asset);
  const signature = assets
    .map((entry) => `${entry.id} ${entry.get_url}`)
    .join("\n");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const sortedAssets = useMemo(() => assets, [signature]);

  return (
    <ContextMenuProvider active={false}>
      <Suspense fallback={null}>
        <AssetViewer
          asset={asset}
          sortedAssets={sortedAssets}
          open
          onClose={onClose}
        />
      </Suspense>
    </ContextMenuProvider>
  );
};

export default CreateFeedViewer;
