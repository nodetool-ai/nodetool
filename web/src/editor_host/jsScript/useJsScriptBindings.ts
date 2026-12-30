import { useMemo, useRef } from "react";
import type { CoreHost } from "@nodetool-ai/editor-kit/ports";
import type { JsScriptInstance, JsScriptSyncOptions } from "@nodetool-ai/jsscript-editor";
import { useDocumentDraftStore } from "../../stores/DocumentDraftStore";
import { registerDocumentSync } from "../../stores/documentSync";
import { tabId } from "../../stores/WorkspaceTabsStore";
import { trpc, trpcClient } from "../../trpc/client";
import { useWebEditorHost } from "../webEditorHost";

/** Tab state, query invalidation and notices for detached legacy rows stay in web. */
export function useJsScriptBindings(scriptId: string, instance: JsScriptInstance, viewOnly = false): {
  readonly host: CoreHost;
  readonly sync: JsScriptSyncOptions;
} {
  const parent = useWebEditorHost();
  const utils = trpc.useUtils();
  const current = useRef(utils);
  current.current = utils;
  return useMemo(() => ({
    host: viewOnly ? { ...parent, readOnly: true } : parent,
    sync: {
      live: Boolean(trpcClient.documents?.live),
      invalidateList: () => { void current.current.jsScripts.list.invalidate(); },
      onDirty: (dirty) => useDocumentDraftStore.getState().setDirty(tabId("jsscript", scriptId), dirty),
      watchDraft: (id, watcher) => registerDocumentSync("jsscript", id, {
        ...watcher,
        async flush() {
          const result = await instance.flush();
          if (!result.ok) {
            throw new Error(result.error);
          }
        }
      })
    }
  }), [instance, parent, scriptId, viewOnly]);
}
