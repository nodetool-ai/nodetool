import { createInstanceHook } from "@nodetool-ai/editor-kit/instanceStoreHook";
import {
  bindStoryboardSelectors,
  createStoryboardStore,
  useOptionalStoryboardInstance,
  emptyBoard,
  type StoryboardBoard
} from "@nodetool-ai/storyboard-editor/store";
import {
  clearAcknowledgedStoryboardSnapshot,
  setAcknowledgedStoryboardSnapshot
} from "../../../serverState/storyboardAcknowledgedSnapshot";

export * from "@nodetool-ai/storyboard-editor/store";

/** The app's tools and background jobs address drafts by ID. Embedded views
 * select the store passed to their own provider. */
export const workspaceStoryboardStore = createStoryboardStore({
  set: setAcknowledgedStoryboardSnapshot,
  clear: clearAcknowledgedStoryboardSnapshot
});

export const useStoryboardStore = createInstanceHook(
  () => useOptionalStoryboardInstance()?.store ?? workspaceStoryboardStore,
  () => workspaceStoryboardStore
);

export const {
  useBoard,
  useStoryboardCanUndo,
  useStoryboardCanRedo,
  useStoryboardLiveHistory
} = bindStoryboardSelectors(useStoryboardStore);

/**
 * One-time migration: boards saved by the short-lived localStorage
 * persistence land in the in-memory store, and the server-sync upsert
 * publishes them the next time their tab is opened.
 */
try {
  const legacy = localStorage.getItem("storyboard-boards");
  if (legacy) {
    // SAFETY: JSON.parse returns any. The blob was written by this store's
    // earlier persist middleware, and the surrounding try/catch handles a
    // corrupt or differently shaped one.
    const parsed = JSON.parse(legacy) as {
      state?: { boards?: Record<string, StoryboardBoard> };
    };
    const boards = parsed.state?.boards ?? {};
    for (const [id, b] of Object.entries(boards)) {
      useStoryboardStore.getState().loadBoard(id, { ...emptyBoard(id), ...b });
    }
    localStorage.removeItem("storyboard-boards");
  }
} catch {
  // Corrupt legacy blob — nothing worth keeping.
}
