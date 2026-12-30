import { createInstanceHook } from "@nodetool-ai/editor-kit/instanceStoreHook";
import {
  bindScriptSelectors,
  createScriptStore,
  useOptionalScriptInstance
} from "@nodetool-ai/script-editor/store";

export * from "@nodetool-ai/script-editor/store";

/** The app's tools and background jobs address drafts by ID. Embedded views
 * select the store passed to their own provider. */
export const workspaceScriptStore = createScriptStore();

export const useScriptStore = createInstanceHook(
  () => useOptionalScriptInstance()?.store ?? workspaceScriptStore,
  () => workspaceScriptStore
);

export const {
  useScript,
  useScriptCast,
  useScriptStoryboardLink,
  useScriptTitle,
  useScriptSetup,
  useScriptSpeed,
  useLineVoicing,
  useScriptCanUndo,
  useScriptCanRedo,
  useScriptLiveHistory,
  useScriptSaveStatus
} = bindScriptSelectors(useScriptStore);
