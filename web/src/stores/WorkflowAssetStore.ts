/**
 * Assets scoped to a specific workflow (by workflow_id), cached separately from
 * AssetStore's global, folder-navigable asset management.
 */

import { create } from "zustand";
import { Asset } from "./ApiTypes";
import { trpcClient } from "../trpc/client";
import { normalizeAssetList } from "../utils/normalizeAsset";

const EMPTY_ASSETS: Asset[] = [];

interface WorkflowAssetState {
  assetsByWorkflow: Record<string, Asset[]>;
  loadingByWorkflow: Record<string, boolean>;
  errorsByWorkflow: Record<string, Error | null>;
}

interface WorkflowAssetStore extends WorkflowAssetState {
  loadWorkflowAssets: (workflowId: string) => Promise<Asset[]>;
  getWorkflowAssets: (workflowId: string) => Asset[];
  clearWorkflowAssets: (workflowId: string) => void;
  clearAllWorkflowAssets: () => void;
  isWorkflowLoading: (workflowId: string) => boolean;
  getWorkflowError: (workflowId: string) => Error | null;
}

// Per-workflow request session: only the most recent in-flight request
// for a given workflow may write back, and starting a new load or clearing
// the workflow aborts any in-flight page fetch immediately.
//
// Tokens are unique object references (not counters) so the map can be
// safely pruned on `clearWorkflowAssets` without risking that a freshly
// minted counter value collides with one captured by an earlier
// in-flight call against the same workflowId.
const loadSessions = new Map<
  string,
  { token: object; controller: AbortController }
>();

export const useWorkflowAssetStore = create<WorkflowAssetStore>(
  (set, get) => ({
    assetsByWorkflow: {},
    loadingByWorkflow: {},
    errorsByWorkflow: {},

    loadWorkflowAssets: async (workflowId: string): Promise<Asset[]> => {
      loadSessions.get(workflowId)?.controller.abort();
      const token = {};
      const controller = new AbortController();
      loadSessions.set(workflowId, { token, controller });

      const isCurrent = () => loadSessions.get(workflowId)?.token === token;

      // Set loading state via functional setter so concurrent loads for
      // different workflows don't drop each other's entries.
      set((state) => ({
        loadingByWorkflow: {
          ...state.loadingByWorkflow,
          [workflowId]: true
        },
        errorsByWorkflow: {
          ...state.errorsByWorkflow,
          [workflowId]: null
        }
      }));

      try {
        const assets: Asset[] = [];
        const seenIds = new Set<string>();
        const seenCursors = new Set<string>();
        let cursor: string | undefined;

        while (true) {
          if (!isCurrent() || controller.signal.aborted) {
            return assets;
          }
          const input: Parameters<typeof trpcClient.assets.list.query>[0] =
            cursor
              ? { workflow_id: workflowId, cursor }
              : { workflow_id: workflowId };
          const data = await trpcClient.assets.list.query(input, {
            signal: controller.signal
          });
          if (!isCurrent() || controller.signal.aborted) {
            return assets;
          }
          for (const asset of normalizeAssetList(data.assets ?? [])) {
            if (!seenIds.has(asset.id)) {
              seenIds.add(asset.id);
              assets.push(asset);
            }
          }
          const nextCursor = data.next;
          if (!nextCursor || seenCursors.has(nextCursor)) {
            break;
          }
          seenCursors.add(nextCursor);
          cursor = nextCursor;
        }

        if (!isCurrent()) {
          return assets;
        }

        loadSessions.delete(workflowId);
        set((state) => ({
          assetsByWorkflow: {
            ...state.assetsByWorkflow,
            [workflowId]: assets
          },
          loadingByWorkflow: {
            ...state.loadingByWorkflow,
            [workflowId]: false
          }
        }));

        return assets;
      } catch (error) {
        const err =
          error instanceof Error ? error : new Error("Failed to load assets");

        if (isCurrent()) {
          loadSessions.delete(workflowId);
          console.error("Failed to load workflow assets:", err);
          set((state) => ({
            loadingByWorkflow: {
              ...state.loadingByWorkflow,
              [workflowId]: false
            },
            errorsByWorkflow: {
              ...state.errorsByWorkflow,
              [workflowId]: err
            }
          }));
        }

        throw err;
      }
    },

    getWorkflowAssets: (workflowId: string) => {
      return get().assetsByWorkflow[workflowId] ?? EMPTY_ASSETS;
    },

    clearWorkflowAssets: (workflowId: string) => {
      // Abort and drop the in-flight session entirely so loadSessions stays bounded.
      loadSessions.get(workflowId)?.controller.abort();
      loadSessions.delete(workflowId);
      set((state) => {
        const assetsByWorkflow = { ...state.assetsByWorkflow };
        delete assetsByWorkflow[workflowId];

        const loadingByWorkflow = { ...state.loadingByWorkflow };
        delete loadingByWorkflow[workflowId];

        const errorsByWorkflow = { ...state.errorsByWorkflow };
        delete errorsByWorkflow[workflowId];

        return { assetsByWorkflow, loadingByWorkflow, errorsByWorkflow };
      });
    },

    clearAllWorkflowAssets: () => {
      for (const session of loadSessions.values()) {
        session.controller.abort();
      }
      loadSessions.clear();
      set({
        assetsByWorkflow: {},
        loadingByWorkflow: {},
        errorsByWorkflow: {}
      });
    },

    isWorkflowLoading: (workflowId: string) => {
      return get().loadingByWorkflow[workflowId] || false;
    },

    getWorkflowError: (workflowId: string) => {
      return get().errorsByWorkflow[workflowId] || null;
    }
  })
);

export default useWorkflowAssetStore;
