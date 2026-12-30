import { attachLiveDocument } from "@nodetool-ai/editor-kit/liveSession";
import type { CoreHost } from "@nodetool-ai/editor-kit/ports";
import type { StoryboardInstance } from "./StoryboardStore.js";
import {
  createStoryboardLiveSession, storyboardBoardToLiveDocument, type StoryboardLiveSession
} from "./storyboardLiveSession.js";

/** Only this mount owns the optimistic handle. The document backend owns confirmed history. */
export function attachStoryboardSession(instance: StoryboardInstance, host: CoreHost, id: string): StoryboardLiveSession {
  const { store, editingInstance } = instance;
  return attachLiveDocument({
    store,
    host,
    id,
    editingInstance,
    refreshLabel: "Refresh Storyboard",
    prepare(state, storyboardId) {
      state.ensureBoard(storyboardId);
      return storyboardBoardToLiveDocument(store.getState().boards[storyboardId]);
    },
    createSession: (options) => createStoryboardLiveSession({ storyboardId: id, ...options })
  });
}
