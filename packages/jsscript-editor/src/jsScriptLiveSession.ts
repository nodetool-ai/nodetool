import type { CoreHost } from "@nodetool-ai/editor-kit/ports";
import type { DraftSyncOptions } from "@nodetool-ai/editor-kit/documentSync";
import {
  createExtraDocumentLiveSession,
  type ExtraDocumentLiveSessionOptions,
  type BufferedExtraAction
} from "@nodetool-ai/editor-kit/extras";
import { getErrorMessage } from "@nodetool-ai/editor-kit/saveErrors";
import {
  jsScriptEntryToLiveDocument,
  type JsScriptEntry,
  type JsScriptLiveDocument,
  type JsScriptInstance
} from "./JsScriptStore.js";

export interface JsScriptSyncOptions extends DraftSyncOptions {
  readonly loadExtraCore?: ExtraDocumentLiveSessionOptions["loadExtraCore"];
  readonly onDirty?: (dirty: boolean) => void;
}

/** The active view owns both the writer identity and the code conflict recovery UI. */
export function attachJsScript(
  instance: JsScriptInstance,
  host: CoreHost,
  scriptId: string,
  initialEntry: JsScriptEntry,
  options: JsScriptSyncOptions,
  onInitFailure: (
    error: unknown,
    buffered: readonly BufferedExtraAction[]
  ) => void
): () => Promise<void> {
  const { store, conflicts } = instance;
  let closing = false;
  let closingConflict: string | undefined;
  const session = createExtraDocumentLiveSession<JsScriptLiveDocument>({
    kind: "jsscript",
    documentId: scriptId,
    initialDocument: jsScriptEntryToLiveDocument(initialEntry),
    documents: host.documents,
    editingInstance: instance.editingInstance,
    userId: host.userId,
    readOnly: host.readOnly,
    loadExtraCore: options.loadExtraCore,
    onReconcileError: (error) =>
      host.notify.reportError(
        new Error(getErrorMessage(error)),
        "Sync JS script"
      ),
    fetchInitialSnapshot: true,
    onDelta: (_delta, doc) => {
      if (closing) {
        return;
      }
      store.getState().applyLiveSnapshot(scriptId, doc);
    },
    onSnapshotReset: (doc, revision) => {
      if (closing) {
        return;
      }
      store.getState().applyLiveSnapshot(scriptId, doc, revision);
    },
    onHistoryChange: (history) => {
      if (closing) {
        return;
      }
      store.getState().setLiveHistory(scriptId, history);
    },
    onRevisionChange: (revision) => {
      if (closing) {
        return;
      }
      store.getState().setLiveRevision(scriptId, revision);
    },
    onConflict: (notice) => {
      if (closing) {
        closingConflict = notice.message;
        return;
      }
      host.notify.notify({
        severity: "warning",
        dedupeKey: `jsscript-live-conflict:${scriptId}`,
        replaceExisting: true,
        message: notice.message
      });
      const recoverable = notice.recoverableCode;
      if (!recoverable) {
        store.getState().setSaveStatus(scriptId, "error");
        return;
      }
      if (recoverable) {
        store.getState().setSaveStatus(scriptId, "unsaved");
        options.onDirty?.(true);
        conflicts.getState().addConflicts(
          `jsscript:${scriptId}`,
          [
            {
              unit: {
                kind: "field",
                id: "code",
                label: "Local code edits (init conflict)"
              },
              external: recoverable.localCode,
              reason: "edited"
            }
          ],
          {
            onAccept: () => {
              recoverable.restoreLocal();
              const nextDoc = session.getOptimisticDoc();
              if (nextDoc) {
                store.getState().applyLiveSnapshot(scriptId, nextDoc);
              }
              options.onDirty?.(false);
            },
            onDiscard: () => {
              recoverable.keepRemote();
              store.getState().setSaveStatus(scriptId, "saved");
              options.onDirty?.(false);
            }
          }
        );
      }
    },
    onInitError(error, buffered) {
      if (store.getState().liveSessions[scriptId] === session) {
        store.getState().detachLiveSession(scriptId);
      }
      onInitFailure(error, buffered);
    }
  });
  store.getState().attachLiveSession(scriptId, session);
  // A rejected ready promise remains observable through flush and the recovery callback.
  void session.ready.catch(() => undefined);
  return async () => {
    closing = true;
    const drain = session.hasPendingMutations();
    if (store.getState().liveSessions[scriptId] === session) {
      store.getState().detachLiveSession(scriptId, { drain });
    }
    try {
      if (drain) {
        await session.flush();
      }
      if (closingConflict || session.getRecoverableCodeConflict()) {
        throw new Error(
          closingConflict ?? "Unresolved JS script code conflict"
        );
      }
    } catch (error) {
      // Initialization failure already transferred the buffered draft to
      // onInitFailure. A failed operation must never become a draft write.
      if (session.getInitError() === null) {
        throw error;
      }
    } finally {
      session.dispose();
    }
  };
}
