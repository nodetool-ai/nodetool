/**
 * Thin re-exports of the timeline tRPC hooks.
 *
 * Components can also call `trpc.timeline.*` directly; these wrappers exist for
 * call-sites that previously used the REST-flavoured names.
 */

import { useCallback } from "react";

import { queryClient } from "../queryClient";
import { trpc, type RouterOutputs } from "../trpc/client";

/**
 * Invalidate the cached `timeline.get` query for one sequence after an
 * out-of-band mutation through `trpcClient`.
 */
export function invalidateTimelineGetQuery(id: string): void {
  queryClient.invalidateQueries({
    predicate: (query) => {
      // SAFETY: tRPC's React-Query integration keys queries as
      // [path segments, { input, type }].
      const [path, opts] = query.queryKey as [
        string[] | undefined,
        { input?: unknown } | undefined
      ];
      if (!Array.isArray(path) || path[0] !== "timeline" || path[1] !== "get") {
        return false;
      }
      // SAFETY: the timeline.get input is { id }, per the tRPC router.
      const input = opts?.input as { id?: string } | undefined;
      return input?.id === id;
    }
  });
}

/** List sequences, optionally filtered by projectId. */
export const useTimelines = (
  projectId?: string,
  options?: { enabled?: boolean }
) =>
  trpc.timeline.list.useQuery(
    { projectId },
    { staleTime: 30_000, enabled: options?.enabled ?? true }
  );

export const useExampleTimelines = () =>
  trpc.timeline.examples.useQuery(undefined, { staleTime: 5 * 60_000 });

export const useInstallExampleTimeline = () => {
  const utils = trpc.useUtils();
  return trpc.timeline.installExample.useMutation({
    onSuccess: (created) => {
      void utils.timeline.list.invalidate();
      utils.timeline.get.setData({ id: created.id }, created);
    }
  });
};

/** Fetch a single sequence by id. */
export const useTimeline = (id: string | null | undefined) =>
  trpc.timeline.get.useQuery(
    { id: id ?? "" },
    { enabled: !!id, staleTime: 30_000 }
  );

/** Create a new timeline sequence. List + detail caches refresh automatically. */
export const useCreateTimeline = () => {
  const utils = trpc.useUtils();
  return trpc.timeline.create.useMutation({
    onSuccess: (created) => {
      utils.timeline.list.invalidate();
      utils.timeline.get.setData({ id: created.id }, created);
    }
  });
};

/** Delete a sequence. The list refreshes whether or not the delete lands. */
export const useDeleteTimeline = () => {
  const utils = trpc.useUtils();
  return trpc.timeline.delete.useMutation({
    onSettled: () => {
      void utils.timeline.list.invalidate();
    }
  });
};

/**
 * Write a sequence the caller just PATCHed into the detail cache.
 *
 * `useCreateTimeline` seeds `timeline.get` with the sequence as created, and
 * that copy carries no `setup`. A flow that creates a sequence and then PATCHes
 * the setup onto it would otherwise hand the pre-PATCH copy to the first render
 * of the flow; `useLoadTimelineIntoStore` skips every later copy of the same id,
 * so the store kept `setup: null`, the stage read `done`, and the flow rendered
 * nothing at all.
 */
export const useSeedTimelineDetail = () => {
  const utils = trpc.useUtils();
  return useCallback(
    (sequence: RouterOutputs["timeline"]["get"]) =>
      utils.timeline.get.setData({ id: sequence.id }, sequence),
    [utils]
  );
};
