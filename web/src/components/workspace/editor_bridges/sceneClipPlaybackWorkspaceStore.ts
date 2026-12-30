import { createInstanceHook } from "@nodetool-ai/editor-kit/instanceStoreHook";
import { createSceneClipPlaybackStore } from "@nodetool-ai/storyboard-editor/SceneClipPlaybackStore";
import { useOptionalStoryboardInstance } from "@nodetool-ai/storyboard-editor/store";

export * from "@nodetool-ai/storyboard-editor/SceneClipPlaybackStore";

export const workspaceSceneClipPlaybackStore = createSceneClipPlaybackStore();
export const useSceneClipPlaybackStore = createInstanceHook(
  () =>
    useOptionalStoryboardInstance()?.playback ?? workspaceSceneClipPlaybackStore,
  () => workspaceSceneClipPlaybackStore
);
