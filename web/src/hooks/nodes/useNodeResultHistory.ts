/**
 * useNodeResultHistory — DB-backed generation history for a node.
 *
 * Single source of truth: the assets table. Generative nodes (those with
 * `auto_save_asset` in their metadata) write their outputs as assets on
 * job completion, each tagged with `node_id` and `job_id`.
 *
 * The hook surfaces two views:
 *   - `assetHistory` — every saved asset for this node across all runs.
 *   - `lastJobAssets` — only assets from the most recent job, used as a
 *     fallback when the live in-memory `outputResults` are gone (after a
 *     page reload or workflow switch). Cards always reflect the last
 *     workflow execution.
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { trpcClient } from "../../trpc/client";
import type { Asset } from "../../stores/ApiTypes";
import { normalizeAssetList } from "../../utils/normalizeAsset";
import { assetToOutputValue } from "../../utils/nodeGenerations";
import type { OutputPreviewValue } from "../../utils/nodeGenerations";

interface UseNodeResultHistoryResult {
  assetHistory: Asset[];
  historyCount: number;
  lastJobAssets: Asset[];
  lastJobId: string | null;
  isLoading: boolean;
  /** Re-runs the asset query; no caller reads the result. */
  refresh: () => void;
  workflowId: string | null;
}

export { assetToOutputValue };

const EMPTY_ASSETS: Asset[] = [];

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

// Node ids are copied when a workflow is duplicated, so the query is scoped to
// the workflow too. Otherwise a node shows the copy's outputs.
export const fetchNodeAssets = async (
  workflowId: string | null,
  nodeId: string,
  signal?: AbortSignal
): Promise<Asset[]> => {
  const collected: Asset[] = [];
  const seenIds = new Set<string>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined;

  while (true) {
    throwIfAborted(signal);
    const input: Parameters<typeof trpcClient.assets.list.query>[0] = workflowId
      ? { node_id: nodeId, workflow_id: workflowId }
      : { node_id: nodeId };
    if (cursor) {
      input.cursor = cursor;
    }
    const data = signal
      ? await trpcClient.assets.list.query(input, { signal })
      : await trpcClient.assets.list.query(input);
    throwIfAborted(signal);

    for (const asset of normalizeAssetList((data.assets as Asset[]) ?? [])) {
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

export const nodeAssetsQueryKey = (
  workflowId: string | null,
  nodeId: string | null
) => ["assets", { workflow_id: workflowId, node_id: nodeId }] as const;

/**
 * Reduce a list of last-job assets to a single preview value (single asset)
 * or an array (multi-asset job). Returns `undefined` for an empty list so
 * callers can use it as a `??` fallback against live results.
 *
 * `outputName` narrows the list to the assets a node produced on one output
 * handle — what a Preview wired to that handle should show. Autosave stamps
 * `metadata.output_name`; assets saved before it did carry none, so the
 * filter only applies when the list actually names its handles, and an
 * unstamped list keeps the pre-existing whole-node behavior.
 */
export const assetsToPreviewValue = (
  assets: Asset[],
  outputName?: string | null
): OutputPreviewValue | OutputPreviewValue[] | undefined => {
  if (assets.length === 0) return undefined;
  const scoped =
    outputName && assets.some((a) => a.metadata?.output_name)
      ? assets.filter((a) => a.metadata?.output_name === outputName)
      : assets;
  if (scoped.length === 0) return undefined;
  const values = scoped.map(assetToOutputValue);
  return values.length === 1 ? values[0] : values;
};

export const useNodeResultHistory = (
  workflowId: string | null,
  nodeId: string | null
): UseNodeResultHistoryResult => {
  const enabled = Boolean(nodeId);
  const query = useQuery({
    queryKey: nodeAssetsQueryKey(workflowId, nodeId),
    queryFn: ({ signal }) =>
      nodeId
        ? fetchNodeAssets(workflowId, nodeId, signal)
        : Promise.resolve(EMPTY_ASSETS),
    enabled,
    staleTime: 60_000
  });

  const assets = query.data ?? EMPTY_ASSETS;

  // Newest-first so badge/dialog/last-job derivations agree.
  const sortedAssets = useMemo(() => {
    if (assets.length < 2) return assets;
    return [...assets].sort((a, b) => {
      const aTs = a.created_at ? Date.parse(a.created_at) : 0;
      const bTs = b.created_at ? Date.parse(b.created_at) : 0;
      return bTs - aTs;
    });
  }, [assets]);

  // Group by job_id and pick the assets from the most recent group. Assets
  // without a job_id are treated as their own "last group" only when there
  // are no jobbed assets at all — otherwise they're ignored.
  const lastJobAssets = useMemo<Asset[]>(() => {
    if (sortedAssets.length === 0) return EMPTY_ASSETS;
    const jobbed = sortedAssets.filter((a) => a.job_id);
    if (jobbed.length === 0) return sortedAssets;
    const latestJobId = jobbed[0].job_id;
    return sortedAssets.filter((a) => a.job_id === latestJobId);
  }, [sortedAssets]);

  const lastJobId = lastJobAssets[0]?.job_id ?? null;

  return {
    assetHistory: sortedAssets,
    historyCount: sortedAssets.length,
    lastJobAssets,
    lastJobId,
    isLoading: query.isLoading,
    refresh: query.refetch,
    workflowId
  };
};

export default useNodeResultHistory;
