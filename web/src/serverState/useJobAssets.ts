import { useQuery } from "@tanstack/react-query";
import { trpcClient } from "../trpc/client";
import { Asset } from "../stores/ApiTypes";
import { normalizeAssetList } from "../utils/normalizeAsset";

const throwIfAborted = (signal?: AbortSignal): void => {
  if (!signal?.aborted) {
    return;
  }
  if (signal.reason !== undefined) {
    throw signal.reason;
  }
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  throw error;
};

export const fetchJobAssets = async (
  jobId: string,
  signal?: AbortSignal
): Promise<Asset[]> => {
  const collected: Asset[] = [];
  const seenIds = new Set<string>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined;

  while (true) {
    throwIfAborted(signal);
    const input: Parameters<typeof trpcClient.assets.list.query>[0] = cursor
      ? { job_id: jobId, cursor }
      : { job_id: jobId };
    const data = signal
      ? await trpcClient.assets.list.query(input, { signal })
      : await trpcClient.assets.list.query(input);
    throwIfAborted(signal);

    for (const asset of normalizeAssetList(data.assets ?? [])) {
      if (!seenIds.has(asset.id)) {
        seenIds.add(asset.id);
        collected.push(asset);
      }
    }

    const nextCursor = data.next;
    if (!nextCursor || seenCursors.has(nextCursor)) {
      break;
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  return collected;
};

export const useJobAssets = (jobId: string) => {
  return useQuery({
    queryKey: ["assets", { job_id: jobId }],
    queryFn: ({ signal }) => fetchJobAssets(jobId, signal),
    enabled: !!jobId,
    staleTime: 1000 * 60 * 5 // 5 minutes
  });
};
