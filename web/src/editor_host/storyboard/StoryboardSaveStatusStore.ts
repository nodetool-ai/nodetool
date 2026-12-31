import { createInstanceHook } from "@nodetool-ai/editor-kit/instanceStoreHook";
import { createStoryboardSaveStatusStore, type StoryboardSaveStatus } from "@nodetool-ai/storyboard-editor/StoryboardSaveStatusStore";
import { useOptionalStoryboardInstance } from "@nodetool-ai/storyboard-editor/store";

export * from "@nodetool-ai/storyboard-editor/StoryboardSaveStatusStore";

export const workspaceStoryboardSaveStatusStore = createStoryboardSaveStatusStore();
export const useStoryboardSaveStatusStore = createInstanceHook(
  () => useOptionalStoryboardInstance()?.saveStatus ?? workspaceStoryboardSaveStatusStore,
  () => workspaceStoryboardSaveStatusStore
);

export const useStoryboardSaveStatus = (id: string): StoryboardSaveStatus =>
  useStoryboardSaveStatusStore((state) => state.statuses[id] ?? "saved");
