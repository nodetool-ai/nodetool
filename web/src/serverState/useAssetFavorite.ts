import { useCallback } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { trpcClient } from "../trpc/client";
import { useNotificationStore } from "../stores/NotificationStore";
import type { Asset } from "../stores/ApiTypes";

interface SetAssetFavoriteInput {
  assetIds: string[];
  favorite: boolean;
}

/**
 * Flip the star on every cached list holding one of the assets, paged lists
 * included.
 */
const withFavorite = (
  data: unknown,
  ids: Set<string>,
  favorite: boolean
): unknown => {
  if (typeof data !== "object" || data === null) {
    return data;
  }
  if ("pages" in data && Array.isArray(data.pages)) {
    return {
      ...data,
      pages: data.pages.map((page: unknown) =>
        withFavorite(page, ids, favorite)
      )
    };
  }
  if (!("assets" in data)) {
    return data;
  }
  const { assets } = data;
  if (!Array.isArray(assets)) {
    return data;
  }
  return {
    ...data,
    assets: (assets as Asset[]).map((asset) =>
      ids.has(asset.id) ? { ...asset, favorite } : asset
    )
  };
};

/** Star or unstar assets. Every asset list is refetched, Favorites included. */
export const useSetAssetFavorite = (): ((
  assetIds: string[],
  favorite: boolean
) => void) => {
  const queryClient = useQueryClient();
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );
  const { mutate } = useMutation({
    mutationFn: ({ assetIds, favorite }: SetAssetFavoriteInput) =>
      Promise.all(
        assetIds.map((id) => trpcClient.assets.update.mutate({ id, favorite }))
      ),
    onMutate: async ({ assetIds, favorite }) => {
      await queryClient.cancelQueries({ queryKey: ["assets"] });
      const previous = queryClient.getQueriesData({ queryKey: ["assets"] });
      const ids = new Set(assetIds);
      queryClient.setQueriesData({ queryKey: ["assets"] }, (data: unknown) =>
        withFavorite(data, ids, favorite)
      );
      return { previous };
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["assets"] }),
    onError: (error: Error, _variables, context) => {
      if (context?.previous) {
        for (const [queryKey, data] of context.previous) {
          queryClient.setQueryData(queryKey, data);
        }
      }
      console.error("Failed to update favorites", error);
      addNotification({
        type: "error",
        alert: true,
        content: "Could not update favorites.",
        dismissable: true
      });
    }
  });
  return useCallback(
    (assetIds: string[], favorite: boolean) => mutate({ assetIds, favorite }),
    [mutate]
  );
};
