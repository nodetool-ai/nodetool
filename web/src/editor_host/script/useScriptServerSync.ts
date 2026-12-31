import { useMemo, useRef } from "react";
import type { DocumentLoadState, DraftSyncOptions } from "@nodetool-ai/editor-kit/documentSync";
import { createScriptInstance, useOptionalScriptInstance, type ScriptInstance } from "@nodetool-ai/script-editor/store";
import { connectScript } from "@nodetool-ai/script-editor/sync";
import { trpc, trpcClient } from "../../trpc/client";
import { useWebEditorHost } from "../webEditorHost";
import { createWorkspaceConnections, useWorkspaceConnection, type WorkspaceBinding } from "../editorConnections";
import { workspaceScriptStore } from "./ScriptStore";
import { useConflictStore } from "../../stores/ConflictStore";
import { registerDocumentSync } from "../../stores/documentSync";

export { scriptToDocument, responseToScript } from "@nodetool-ai/script-editor/sync";

const flushers = new Map<string, Set<() => Promise<unknown>>>();

/** Flush every open copy before a timeline or agent reads this script. */
export async function flushScriptSync(id: string): Promise<void> {
  await Promise.all(Array.from(flushers.get(id) ?? [], (flush) => flush()));
}

const acquire = createWorkspaceConnections("scripts", connectScript, (id, flush) => {
  const active = flushers.get(id) ?? new Set();
  active.add(flush);
  flushers.set(id, active);
  return () => {
    active.delete(flush);
    if (!active.size) {
      flushers.delete(id);
    }
  };
});

export function useWebScriptBinding(scriptId: string, readOnly = false): WorkspaceBinding<ScriptInstance> {
  const parent = useWebEditorHost();
  // Snapshot the web host's active-project getter before a pending read can
  // fall back to creating this draft in a subsequently focused tab.
  const host = useMemo(() => ({ ...parent, readOnly: parent.readOnly || readOnly }), [parent, readOnly]);
  const external = useOptionalScriptInstance();
  const { instance, documentId } = useMemo(() => ({
    documentId: scriptId,
    instance: external ?? createScriptInstance({
      store: workspaceScriptStore,
      conflicts: useConflictStore
    })
  }), [external, scriptId]);
  const utils = trpc.useUtils();
  const utilsRef = useRef(utils);
  utilsRef.current = utils;
  const sync = useMemo<DraftSyncOptions>(() => ({
    live: !host.readOnly && Boolean(trpcClient.documents?.live),
    invalidateList: () => { void utilsRef.current.scripts.list.invalidate(); },
    watchDraft: (id, watcher) => registerDocumentSync("script", id, watcher)
  }), [host]);
  return { documentId, instance, host, sync, acquire };
}

export function useScriptServerSync(
  scriptId: string
): DocumentLoadState {
  const binding = useWebScriptBinding(scriptId);
  return useWorkspaceConnection(binding);
}

export default useScriptServerSync;
