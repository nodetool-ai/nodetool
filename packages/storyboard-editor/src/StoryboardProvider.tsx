import {
  createContext,
  createElement,
  useContext,
  type ReactElement,
  type ReactNode
} from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type {
  DocumentHistorySummary,
  Screenplay,
  Shot
} from "@nodetool-ai/protocol";
import { EMPTY_DOCUMENT_HISTORY_SUMMARY } from "@nodetool-ai/protocol";
import type { StoryboardSetupStage } from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import type { ConflictStore } from "@nodetool-ai/editor-kit/conflicts";
import { canRedo, canUndo } from "@nodetool-ai/editor-kit/documentHistory";
import type {
  ImageModelValue,
  LanguageModelValue,
  VideoModelValue
} from "./modelTypes.js";
import type { createSceneClipPlaybackStore } from "./SceneClipPlaybackStore.js";
import type { createStoryboardSaveStatusStore } from "./StoryboardSaveStatusStore.js";
import type {
  createStoryboardRenderPrefsStore,
  createStoryboardViewStore
} from "./view.js";
import type {
  StoryboardStore,
  StoryboardStoreState
} from "./storyboardStoreTypes.js";

export type StoryboardSaveResult =
  | { ok: true; updatedAt: string | null }
  | { ok: false; error: string };

export interface StoryboardInstance {
  readonly store: StoryboardStore;
  readonly view: ReturnType<typeof createStoryboardViewStore>;
  readonly renderPrefs: ReturnType<typeof createStoryboardRenderPrefsStore>;
  readonly playback: ReturnType<typeof createSceneClipPlaybackStore>;
  readonly saveStatus: ReturnType<typeof createStoryboardSaveStatusStore>;
  readonly conflicts: ConflictStore;
  readonly editingInstance: string;
  flush(): Promise<StoryboardSaveResult>;
  connect(flush: () => Promise<StoryboardSaveResult>): () => void;
}

const InstanceContext = createContext<StoryboardInstance | null>(null);

export function StoryboardProvider({
  instance,
  children
}: {
  readonly instance: StoryboardInstance;
  readonly children?: ReactNode;
}): ReactElement {
  return createElement(InstanceContext.Provider, { value: instance }, children);
}

export function useOptionalStoryboardInstance(): StoryboardInstance | null {
  return useContext(InstanceContext);
}

export function useStoryboardInstance(): StoryboardInstance {
  const instance = useOptionalStoryboardInstance();
  if (!instance) {
    throw new Error("Mount the storyboard in a StoryboardProvider.");
  }
  return instance;
}

export function useStoryboardStore<T>(
  selector: (state: StoryboardStoreState) => T
): T {
  return useStore(useStoryboardInstance().store, selector);
}

const EMPTY_SHOTS: Shot[] = [];
const EMPTY_ENTITY_IDS: string[] = [];

/** Bind the same selectors to a host's context-aware store hook. */
export function bindStoryboardSelectors(
  useScopedStoryboardStore: <T>(selector: (state: StoryboardStoreState) => T) => T
) {
  /**
   * Reactive multi-value view of a board. Uses `useShallow` so the returned
   * object's identity churn (a fresh object every render) doesn't force a
   * re-render — only a changed field value does.
   */
  const useBoard = (
    id: string
  ): {
    screenplay: Screenplay | null;
    shots: Shot[];
    title: string;
    brief: string;
    style: string;
    entityIds: string[];
    aspectRatio: string;
    setupStage: StoryboardSetupStage;
    genre: string;
    directorModel: LanguageModelValue | null;
    imageModel: ImageModelValue | null;
    videoModel: VideoModelValue | null;
    activeShotId: string | null;
    timelineId: string | null;
  } =>
    useScopedStoryboardStore(
      useShallow((state) => {
        const b = state.boards[id];
        return {
          screenplay: b?.screenplay ?? null,
          shots: b?.shots ?? EMPTY_SHOTS,
          title: b?.title ?? "",
          brief: b?.brief ?? "",
          style: b?.style ?? "",
          entityIds: b?.entityIds ?? EMPTY_ENTITY_IDS,
          aspectRatio: b?.aspectRatio ?? "16:9",
          setupStage: b?.setupStage ?? "done",
          genre: b?.genre ?? "",
          directorModel: b?.directorModel ?? null,
          imageModel: b?.imageModel ?? null,
          videoModel: b?.videoModel ?? null,
          activeShotId: b?.activeShotId ?? null,
          timelineId: b?.timelineId ?? null
        };
      })
    );

  /** Reactive "an undo step is available" flag for a board. */
  const useStoryboardCanUndo = (boardId: string): boolean =>
    useScopedStoryboardStore((state) => {
      const session = state.liveSessions[boardId];
      if (session && !session.isDisposed()) {
        return state.liveHistories[boardId]?.canUndo ?? false;
      }
      return canUndo(state.history, boardId);
    });

  /** Reactive "a redo step is available" flag for a board. */
  const useStoryboardCanRedo = (boardId: string): boolean =>
    useScopedStoryboardStore((state) => {
      const session = state.liveSessions[boardId];
      if (session && !session.isDisposed()) {
        return state.liveHistories[boardId]?.canRedo ?? false;
      }
      return canRedo(state.history, boardId);
    });

  /** Reactive live history summary for a board (falls back to empty when unattached). */
  const useStoryboardLiveHistory = (boardId: string): DocumentHistorySummary =>
    useScopedStoryboardStore(
      (state) => state.liveHistories[boardId] ?? EMPTY_DOCUMENT_HISTORY_SUMMARY
    );

  return {
    useBoard,
    useStoryboardCanUndo,
    useStoryboardCanRedo,
    useStoryboardLiveHistory
  };
}

export const {
  useBoard,
  useStoryboardCanUndo,
  useStoryboardCanRedo,
  useStoryboardLiveHistory
} = bindStoryboardSelectors(useStoryboardStore);
