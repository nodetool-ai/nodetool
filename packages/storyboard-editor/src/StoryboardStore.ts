import { create } from "zustand";
import { createEditingInstance } from "@nodetool-ai/editor-kit/liveSession";
import { createConflictStore, type ConflictStore } from "@nodetool-ai/editor-kit/conflicts";
import { createSceneClipPlaybackStore } from "./SceneClipPlaybackStore.js";
import { createStoryboardSaveStatusStore } from "./StoryboardSaveStatusStore.js";
import { createStoryboardViewStore, createStoryboardRenderPrefsStore } from "./view.js";
import { createStoryboardBeatsAndClipsSlice } from "./storyboardBeatsAndClipsSlice.js";
import { createStoryboardBoardMetaSlice } from "./storyboardBoardMetaSlice.js";
import {
  createStoryboardLiveDispatch,
  createStoryboardLiveSlice
} from "./storyboardLiveSlice.js";
import { createStoryboardMediaSlice } from "./storyboardMediaSlice.js";
import { createStoryboardShotSceneSlice } from "./storyboardShotSceneSlice.js";
import type {
  StoryboardSliceContext,
  StoryboardStore,
  StoryboardStoreState
} from "./storyboardStoreTypes.js";
import type { StoryboardSnapshotCache } from "./storyboardTypes.js";
import type {
  StoryboardInstance,
  StoryboardSaveResult
} from "./StoryboardProvider.js";

export type {
  ScenePatch,
  ShotDraftCommit,
  StoryboardBoard,
  StoryboardSetupPatch,
  StoryboardSnapshotCache,
  StoryboardTextEdit
} from "./storyboardTypes.js";
export {
  blankStoryboardFields,
  emptyBoard,
  sameMediaRef,
  upsertSceneClip
} from "./storyboardTypes.js";
export type {
  StoryboardStore,
  StoryboardStoreState
} from "./storyboardStoreTypes.js";
export {
  StoryboardProvider,
  bindStoryboardSelectors,
  useBoard,
  useOptionalStoryboardInstance,
  useStoryboardCanRedo,
  useStoryboardCanUndo,
  useStoryboardInstance,
  useStoryboardLiveHistory,
  useStoryboardStore,
  type StoryboardInstance,
  type StoryboardSaveResult
} from "./StoryboardProvider.js";

export const createStoryboardStore = (
  snapshots?: StoryboardSnapshotCache
): StoryboardStore =>
  create<StoryboardStoreState>((set, get) => {
    const ctx: StoryboardSliceContext = {
      set,
      get,
      snapshots,
      ...createStoryboardLiveDispatch(get)
    };
    return {
      ...createStoryboardLiveSlice(ctx),
      ...createStoryboardBoardMetaSlice(ctx),
      ...createStoryboardBeatsAndClipsSlice(ctx),
      ...createStoryboardMediaSlice(ctx),
      ...createStoryboardShotSceneSlice(ctx)
    };
  });

export function createStoryboardInstance(
  options: { conflicts?: ConflictStore; store?: StoryboardStore } = {}
): StoryboardInstance {
  const store = options.store ?? createStoryboardStore();
  let activeFlush: (() => Promise<StoryboardSaveResult>) | undefined;
  return {
    store,
    view: createStoryboardViewStore(),
    renderPrefs: createStoryboardRenderPrefsStore(),
    playback: createSceneClipPlaybackStore(),
    saveStatus: createStoryboardSaveStatusStore(),
    editingInstance: createEditingInstance(),
    conflicts: options.conflicts ?? createConflictStore(),
    flush: async () =>
      activeFlush
        ? activeFlush()
        : { ok: false, error: "The storyboard is not attached." },
    connect(flush) {
      activeFlush = flush;
      return () => {
        if (activeFlush === flush) {
          activeFlush = undefined;
        }
      };
    }
  };
}
