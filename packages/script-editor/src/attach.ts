import { attachLiveDocument } from "@nodetool-ai/editor-kit/liveSession";
import type { CoreHost } from "@nodetool-ai/editor-kit/ports";
import type { ScriptInstance } from "./ScriptStore.js";
import {
  createScriptLiveSession, scriptDraftToLiveDocument, type ScriptLiveSession
} from "./scriptLiveSession.js";

/** Only this mount owns the optimistic handle. The document backend owns confirmed history. */
export function attachScriptSession(instance: ScriptInstance, host: CoreHost, id: string): ScriptLiveSession {
  const { store, editingInstance } = instance;
  return attachLiveDocument({
    store,
    host,
    id,
    editingInstance,
    refreshLabel: "Refresh Script",
    prepare(state, scriptId) {
      state.ensureScript(scriptId);
      return scriptDraftToLiveDocument(store.getState().scripts[scriptId]);
    },
    createSession: (options) => createScriptLiveSession({ scriptId: id, ...options })
  });
}
