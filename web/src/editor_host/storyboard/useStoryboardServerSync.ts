import { useEffect, useMemo, useRef } from "react";
import type { DocumentLoadState, DraftSyncOptions } from "@nodetool-ai/editor-kit/documentSync";
import { createStoryboardInstance, useOptionalStoryboardInstance, type StoryboardInstance } from "@nodetool-ai/storyboard-editor/store";
import { connectStoryboard } from "@nodetool-ai/storyboard-editor/sync";
import { trpc, trpcClient } from "../../trpc/client";
import { useWebEditorHost } from "../webEditorHost";
import { createWorkspaceConnections, useWorkspaceConnection, type WorkspaceBinding } from "../editorConnections";
import { workspaceStoryboardStore } from "./StoryboardStore";
import { useConflictStore } from "../../stores/ConflictStore";
import { registerDocumentSync } from "../../stores/documentSync";
import { workspaceStoryboardSaveStatusStore } from "./StoryboardSaveStatusStore";
import { persistedStoryboardView } from "./StoryboardViewStore";
import { persistedStoryboardRenderPrefs } from "./StoryboardRenderPrefsStore";
import { registerStoryboardSaver } from "./storyboardSaveRegistry";

export { boardToDocument, responseToBoard } from "@nodetool-ai/storyboard-editor/sync";

const acquire = createWorkspaceConnections("storyboards", connectStoryboard, (id, flush) => {
  registerStoryboardSaver(id, flush);
  return () => registerStoryboardSaver(id, null, flush);
});

export function useWebStoryboardBinding(boardId: string, readOnly = false): WorkspaceBinding<StoryboardInstance> {
  const parent = useWebEditorHost();
  // Keep the creation project stable while a loose tab loads in the background.
  const host = useMemo(() => ({ ...parent, readOnly: parent.readOnly || readOnly }), [parent, readOnly]);
  const external = useOptionalStoryboardInstance();
  const { instance, documentId } = useMemo(() => {
    if (external) {
      return { documentId: boardId, instance: external };
    }
    const created = createStoryboardInstance({ store: workspaceStoryboardStore, conflicts: useConflictStore });
    const { cardSize, stillsOnly } = persistedStoryboardView.getState();
    created.view.setState({ cardSize, stillsOnly });
    created.renderPrefs.setState({ clipResolution: persistedStoryboardRenderPrefs.getState().clipResolution });
    return {
      documentId: boardId,
      instance: { ...created, saveStatus: workspaceStoryboardSaveStatusStore }
    };
  }, [external, boardId]);
  useEffect(() => {
    if (external) {
      return;
    }
    const view = instance.view.subscribe(({ cardSize, stillsOnly }) =>
      persistedStoryboardView.setState({ cardSize, stillsOnly }));
    const render = instance.renderPrefs.subscribe(({ clipResolution }) =>
      persistedStoryboardRenderPrefs.setState({ clipResolution }));
    return () => { view(); render(); };
  }, [external, instance]);
  const utils = trpc.useUtils();
  const utilsRef = useRef(utils);
  utilsRef.current = utils;
  const sync = useMemo<DraftSyncOptions>(() => ({
    live: !host.readOnly && Boolean(trpcClient.documents?.live),
    invalidateList: () => { void utilsRef.current.storyboards.list.invalidate(); },
    watchDraft: (id, watcher) => registerDocumentSync("storyboard", id, watcher)
  }), [host]);
  return { documentId, instance, host, sync, acquire };
}

export function useStoryboardServerSync(
  boardId: string,
  retryToken = 0,
  { readOnly = false }: { readOnly?: boolean } = {}
): DocumentLoadState {
  const binding = useWebStoryboardBinding(boardId, readOnly);
  return useWorkspaceConnection(binding, retryToken);
}

export default useStoryboardServerSync;
