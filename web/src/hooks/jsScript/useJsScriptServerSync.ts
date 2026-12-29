/**
 * useJsScriptServerSync
 *
 * Server persistence for one JS script tab. On mount: load the server document
 * into the store (or upsert-create it when the tab refs a script the server
 * does not know). After load: watch the store and autosave with a debounce,
 * using the server's `updatedAt` as a CAS token (`baseUpdatedAt`). On a CAS
 * conflict it re-reads and retries the draft through the shared lifecycle.
 *
 * Copied from useScriptServerSync — same machinery, js-script payload.
 *
 * The hook also registers a flush in {@link registerJsScriptSaver}, so a
 * caller that wrote into the store can learn whether the write persisted.
 */

import { useEffect, useRef, useState } from "react";
import {
  jsScriptDocument,
  type JsScriptDocument,
  type JsScriptTestCase
} from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
import type { DocumentOp } from "@nodetool-ai/protocol";
import { trpc, trpcClient } from "../../trpc/client";
import {
  jsScriptEntryToLiveDocument,
  useJsScriptStore,
  type JsScriptEntry,
  type JsScriptLiveDocument,
  type JsScriptSaveStatus
} from "../../stores/jsScript/JsScriptStore";
import {
  createExtraDocumentLiveSession,
  type BufferedExtraAction,
  type ExtraDocumentLiveSession
} from "../../stores/extraDocumentLiveSession";
import type { DocumentsLiveTrpcClient } from "../../stores/workflowLiveSession";
import { useNotificationStore } from "../../stores/NotificationStore";
import { useDocumentDraftStore } from "../../stores/DocumentDraftStore";
import { creationProjectId, tabId } from "../../stores/WorkspaceTabsStore";

function getDocumentsLiveClient(): DocumentsLiveTrpcClient | undefined {
  return (
    trpcClient as unknown as { documents?: { live?: DocumentsLiveTrpcClient } }
  ).documents?.live;
}

type InitErrorListener = (
  error: unknown,
  buffered: readonly BufferedExtraAction[]
) => void;

const retainedJsScriptLiveSessions = new Map<
  string,
  {
    session: ExtraDocumentLiveSession<JsScriptLiveDocument>;
    refs: number;
    initErrorListeners: Set<InitErrorListener>;
  }
>();

function retainJsScriptLiveSession(
  scriptId: string,
  onInitFailure?: InitErrorListener
): () => void {
  const existing = retainedJsScriptLiveSessions.get(scriptId);
  if (existing && !existing.session.isDisposed()) {
    existing.refs += 1;
    if (onInitFailure) {
      existing.initErrorListeners.add(onInitFailure);
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (onInitFailure) {
        existing.initErrorListeners.delete(onInitFailure);
      }
      releaseJsScriptLiveSession(scriptId, existing.session);
    };
  }
  const liveClient = getDocumentsLiveClient();
  const initialEntry = useJsScriptStore.getState().scripts[scriptId];
  if (!liveClient || !initialEntry) {
    return () => {};
  }
  const initErrorListeners = new Set<InitErrorListener>();
  if (onInitFailure) {
    initErrorListeners.add(onInitFailure);
  }
  const session = createExtraDocumentLiveSession<JsScriptLiveDocument>({
    kind: "jsscript",
    documentId: scriptId,
    initialDocument: jsScriptEntryToLiveDocument(initialEntry),
    trpcLiveClient: liveClient,
    fetchInitialSnapshot: true,
    onDelta: (_delta, doc) => {
      useJsScriptStore.getState().applyLiveSnapshot(scriptId, doc);
    },
    onSnapshotReset: (doc, revision) => {
      useJsScriptStore.getState().applyLiveSnapshot(scriptId, doc, revision);
    },
    onHistoryChange: (history) => {
      useJsScriptStore.getState().setLiveHistory(scriptId, history);
    },
    onRevisionChange: (revision) => {
      useJsScriptStore.getState().setLiveRevision(scriptId, revision);
    },
    onConflict: (notice) => {
      useNotificationStore.getState().addNotification({
        type: "warning",
        alert: true,
        dismissable: true,
        dedupeKey: `jsscript-live-conflict:${scriptId}`,
        replaceExisting: true,
        content: notice.message
      });
      const recoverable = notice.recoverableCode;
      if (recoverable) {
        const jsTabId = tabId("jsscript", scriptId);
        useJsScriptStore.getState().setSaveStatus(scriptId, "unsaved");
        useDocumentDraftStore.getState().setDirty(jsTabId, true);
        useConflictStore.getState().addConflicts(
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
                useJsScriptStore
                  .getState()
                  .applyLiveSnapshot(scriptId, nextDoc);
              }
              useDocumentDraftStore.getState().setDirty(jsTabId, false);
            },
            onDiscard: () => {
              recoverable.keepRemote();
              useJsScriptStore.getState().setSaveStatus(scriptId, "saved");
              useDocumentDraftStore.getState().setDirty(jsTabId, false);
            }
          }
        );
      }
    },
    onInitError: (error, buffered: readonly BufferedExtraAction[]) => {
      const entry = retainedJsScriptLiveSessions.get(scriptId);
      const listeners =
        entry?.session === session ? [...entry.initErrorListeners] : [...initErrorListeners];
      if (entry?.session === session) {
        retainedJsScriptLiveSessions.delete(scriptId);
      }
      if (useJsScriptStore.getState().liveSessions[scriptId] === session) {
        useJsScriptStore.getState().detachLiveSession(scriptId);
      }
      if (buffered.length > 0) {
        useJsScriptStore.getState().setSaveStatus(scriptId, "unsaved");
      }
      for (const listener of listeners) {
        listener(error, buffered);
      }
    }
  });
  retainedJsScriptLiveSessions.set(scriptId, {
    session,
    refs: 1,
    initErrorListeners
  });
  useJsScriptStore.getState().attachLiveSession(scriptId, session);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (onInitFailure) {
      initErrorListeners.delete(onInitFailure);
    }
    releaseJsScriptLiveSession(scriptId, session);
  };
}

function releaseJsScriptLiveSession(
  scriptId: string,
  session: ExtraDocumentLiveSession<JsScriptLiveDocument>
): void {
  const entry = retainedJsScriptLiveSessions.get(scriptId);
  if (!entry || entry.session !== session) {
    return;
  }
  entry.refs -= 1;
  if (entry.refs > 0) {
    return;
  }
  retainedJsScriptLiveSessions.delete(scriptId);
  if (useJsScriptStore.getState().liveSessions[scriptId] === session) {
    useJsScriptStore.getState().detachLiveSession(scriptId);
  } else {
    session.dispose();
  }
}

function hasActiveJsScriptLiveSession(scriptId: string): boolean {
  const session = useJsScriptStore.getState().liveSessions[scriptId];
  return Boolean(session && !session.isDisposed());
}
import {
  mergeJsScriptDocuments,
  type JsScriptMergeDoc
} from "../../stores/jsScript/merge";
import type { MergeConflict } from "../../stores/documentMerge";
import { useConflictStore } from "../../stores/ConflictStore";
import { getErrorMessage } from "../../utils/errorHandling";
import {
  registerDocumentSync,
  type DocumentLoadState,
  createDocumentSyncController,
  type DocumentSyncController
} from "../../stores/documentSync";
import {
  isPermanentSaveError
} from "../../utils/saveErrors";
import {
  registerJsScriptSaver,
  type JsScriptSaveResult
} from "./jsScriptSaveRegistry";

const DEFAULT_NAME = "Untitled JS script";

type JsScriptResponse = Awaited<
  ReturnType<typeof trpcClient.jsScripts.get.query>
>;

/**
 * Re-parse the wire document with its own schema rather than casting: tRPC's
 * output inference widens `z.unknown()` fields into optional ones, and a parse
 * both settles the type and rejects a row the server somehow stored malformed.
 */
const responseToEntry = (
  res: JsScriptResponse
): Omit<JsScriptEntry, "id" | "updatedAt"> => ({
  name: res.name,
  document: jsScriptDocument.parse(res.document)
});

/** Merge slice: the wire document plus the row's name (name is not in the document). */
const toMergeDoc = (entry: {
  name: string;
  document: JsScriptDocument;
}): JsScriptMergeDoc => ({
  ...entry.document,
  name: entry.name
});

const documentFromMerge = (
  merged: JsScriptMergeDoc
): { name: string; document: JsScriptDocument } => {
  const { name, ...fields } = merged;
  // SAFETY: `JsScriptMergeDoc` is the parsed document plus the row's `name`;
  // dropping `name` leaves exactly the document the merge was fed, with each
  // field resolved to a value one side already held.
  return { name, document: fields as unknown as JsScriptDocument };
};

const isNotFound = (error: unknown): boolean =>
  /not found/i.test(getErrorMessage(error));

export const useJsScriptServerSync = (
  scriptId: string
): DocumentLoadState => {
  const utils = trpc.useUtils();
  const [loadState, setLoadState] = useState<DocumentLoadState>("loading");
  const syncedRef = useRef<JsScriptEntry | null>(null);
  const revisionRef = useRef<string | null>(null);
  const loadPromiseRef = useRef<Promise<void> | null>(null);
  const utilsRef = useRef(utils);
  utilsRef.current = utils;

  useEffect(() => {
    let disposed = false;
    let syncGeneration = 0;
    const store = useJsScriptStore;
    setLoadState("loading");
    const pendingNotices: Array<{ updatedAt: string | null; ops?: DocumentOp[] }> = [];

    const applyResponse = (
      res: JsScriptResponse,
      statusAfter: JsScriptSaveStatus | null
    ): void => {
      if (disposed) return;
      store.getState().loadScript(scriptId, responseToEntry(res));
      revisionRef.current = res.updatedAt;
      store.getState().setServerRevision(scriptId, res.updatedAt);
      syncedRef.current = store.getState().scripts[scriptId] ?? null;
      if (statusAfter) store.getState().setSaveStatus(scriptId, statusAfter);
    };

    // `statusAfter` is applied only once the server copy has replaced the local
    // one, so the indicator never claims a state before it is true.
    const load = async (
      statusAfter: JsScriptSaveStatus | null = "saved"
    ): Promise<void> => {
      try {
        applyResponse(
          await trpcClient.jsScripts.get.query({ id: scriptId }),
          statusAfter
        );
      } catch (error) {
        if (!isNotFound(error)) {
          console.error("Failed to load JS script", error);
          store.getState().setSaveStatus(scriptId, "error");
          return;
        }
        // Unknown to the server: upsert-create carrying any local content.
        const local = store.getState().scripts[scriptId];
        try {
          const input: Parameters<
            typeof trpcClient.jsScripts.create.mutate
          >[0] = {
            id: scriptId,
            name: local?.name || DEFAULT_NAME,
            projectId: creationProjectId()
          };
          if (local) input.document = local.document;
          const created = await trpcClient.jsScripts.create.mutate(input);
          if (disposed) return;
          revisionRef.current = created.updatedAt;
          store.getState().setServerRevision(scriptId, created.updatedAt);
          syncedRef.current = store.getState().scripts[scriptId] ?? null;
          if (statusAfter) {
            store.getState().setSaveStatus(scriptId, statusAfter);
          }
          void utilsRef.current.jsScripts.list.invalidate();
        } catch (createError) {
          console.error("Failed to create JS script", createError);
          store.getState().setSaveStatus(scriptId, "error");
        }
      }
    };

    const currentRevision = (): string | null =>
      store.getState().serverRevisions[scriptId] ?? null;

    let controller: DocumentSyncController;
    let releaseLiveSession: (() => void) | null = null;
    const ensureLiveSession = (): void => {
      if (disposed || releaseLiveSession) return;
      if (!getDocumentsLiveClient()) return;
      if (!store.getState().serverRevisions[scriptId]) return;
      if (!store.getState().scripts[scriptId]) return;
      const acknowledgedBaseline = syncedRef.current;
      releaseLiveSession = retainJsScriptLiveSession(
        scriptId,
        (_error, buffered) => {
          if (disposed) return;
          releaseLiveSession = null;
          // Restore the acknowledged baseline so buffered local edits remain
          // classified as dirty and are scheduled for fallback persistence.
          if (acknowledgedBaseline && syncedRef.current !== acknowledgedBaseline) {
            syncedRef.current = acknowledgedBaseline;
          }
          const currentEntry = store.getState().scripts[scriptId] ?? null;
          if (buffered.length > 0 || currentEntry !== syncedRef.current) {
            store.getState().setSaveStatus(scriptId, "unsaved");
            controller.markDirty();
          }
        }
      );
    };
    const flushNow = async (): Promise<JsScriptSaveResult> => {
      await loadPromiseRef.current;
      const live = store.getState().liveSessions[scriptId];
      if (live && !live.isDisposed()) {
        try {
          await live.flush();
          if (!live.isDisposed() && live.getInitError() === null) {
            return { ok: true, updatedAt: currentRevision() };
          }
        } catch (error) {
          if (!live.isDisposed() && live.getInitError() === null) {
            return { ok: false, error: getErrorMessage(error) };
          }
        }
      }
      return controller.flush();
    };

    const unsubscribe = store.subscribe((state, prev) => {
      if (state.scripts[scriptId] === prev.scripts[scriptId]) return;
      if (hasActiveJsScriptLiveSession(scriptId)) {
        // Keep `syncedRef.current` at the last acknowledged server baseline so
        // optimistic edits during live initialization are never misclassified
        // as synchronized if live initialization fails.
        return;
      }
      if (state.scripts[scriptId] === syncedRef.current) return;
      if (!state.serverRevisions[scriptId]) return;
      store.getState().setSaveStatus(scriptId, "unsaved");
      // A new edit is new content: give it a full retry budget.
      controller.markDirty();
    });

    // Writes from outside this browser (agent tools, CLI, another tab) arrive
    // as `resource_change`. A clean tab takes the server copy; a dirty one is
    // told rather than overwritten.
    // Writes from outside this browser (agent doc-ops, CLI, another tab) come
    // in as `resource_change`. A clean tab takes the server copy; a dirty one
    // merges the change per merge unit — draft wins, refused values land in
    // the conflict banner, no undo entry for external work (ADR 0001).
    const mergeExternal = async (
      notice: { ops?: DocumentOp[]; updatedAt?: string | null },
      prefetched?: JsScriptResponse,
      allowDisposed = false,
      expectedGeneration?: number
    ): Promise<void> => {
      const generation =
        expectedGeneration !== undefined
          ? expectedGeneration
          : ++syncGeneration;
      let res: JsScriptResponse;
      if (prefetched) {
        res = prefetched;
      } else {
        try {
          res = await trpcClient.jsScripts.get.query({ id: scriptId });
        } catch (error) {
          if ((disposed && !allowDisposed) || generation !== syncGeneration) {
            return;
          }
          console.error("Failed to fetch JS script for merge", error);
          return;
        }
      }
      if ((disposed && !allowDisposed) || generation !== syncGeneration) {
        return;
      }
      const base = syncedRef.current;
      const draft = store.getState().scripts[scriptId];
      if (!base || !draft || base === draft) return;

      const serverEntry = responseToEntry(res);
      const { doc: merged, conflicts, nextBase } = mergeJsScriptDocuments(
        toMergeDoc(base),
        toMergeDoc(draft),
        toMergeDoc(serverEntry),
        notice.ops
      );
      const applied = documentFromMerge(merged);
      store.getState().applyMerged(scriptId, {
        id: scriptId,
        name: applied.name,
        document: applied.document,
        updatedAt: Date.now()
      });
      revisionRef.current = res.updatedAt;
      store.getState().setServerRevision(scriptId, res.updatedAt);
      // The server copy, except in the units the draft refused, which keep the
      // base they had — otherwise the next external write reads a refused unit
      // as unchanged on the server and the draft wins with nothing listed, so
      // the external value can never be taken again.
      const nextBaseEntry = documentFromMerge(nextBase);
      syncedRef.current = {
        id: scriptId,
        name: nextBaseEntry.name,
        document: nextBaseEntry.document,
        updatedAt: Date.now()
      };

      const listed = conflicts.map((conflict) =>
        conflict.unit.id
          ? conflict
          : { ...conflict, unit: { ...conflict.unit, id: conflict.unit.kind } }
      );
      useConflictStore.getState().addConflicts(`jsscript:${scriptId}`, listed, {
        onAccept: (unitId) => {
          const entry =
            useConflictStore.getState().byKey[`jsscript:${scriptId}`];
          const conflict = entry?.conflicts.find((c) => c.unit.id === unitId);
          if (!conflict) return;
          acceptConflict(conflict, serverEntry);
        },
        onDiscard: () => {}
      });
    };

    /** Take one refused external value into the draft (an undoable edit). */
    const acceptConflict = (
      conflict: MergeConflict,
      serverEntry: { name: string; document: JsScriptDocument }
    ): void => {
      const s = store.getState();
      const serverDocument = serverEntry.document;
      if (conflict.reason === "replaced") {
        // The whole server row is what was refused, its name included: a
        // rename made elsewhere must not be dropped by taking the draft's.
        s.loadScript(
          scriptId,
          {
            name: serverEntry.name || DEFAULT_NAME,
            document: serverDocument
          },
          { checkpoint: true }
        );
        return;
      }
      if (conflict.unit.kind === "field" && conflict.unit.id === "code") {
        s.setCode(scriptId, serverDocument.code);
        return;
      }
      if (conflict.unit.kind === "field" && conflict.unit.id === "name") {
        s.setName(scriptId, String(conflict.external ?? ""));
        return;
      }
      if (conflict.unit.kind === "test" && conflict.external != null) {
        const current = s.getScript(scriptId)?.document.tests ?? [];
        const incoming = conflict.external as JsScriptTestCase;
        const tests = current.some((t) => t.name === incoming.name)
          ? current.map((t) => (t.name === incoming.name ? incoming : t))
          : [...current, incoming];
        s.setTests(scriptId, tests);
        return;
      }
      if (
        (conflict.unit.kind === "input" || conflict.unit.kind === "output") &&
        conflict.external != null
      ) {
        const incoming = conflict.external as { name?: unknown };
        const doc = s.getScript(scriptId)?.document;
        if (!doc || typeof incoming?.name !== "string") return;
        const isInput = conflict.unit.kind === "input";
        const list = isInput ? doc.inputs : doc.outputs;
        const next = list.some((p) => p.name === incoming.name)
          ? list.map((p) =>
              p.name === incoming.name
                ? (incoming as (typeof list)[number])
                : p
            )
          : [...list, incoming as (typeof list)[number]];
        s.setPorts(
          scriptId,
          isInput ? { inputs: next } : { outputs: next }
        );
        return;
      }
      if (conflict.reason === "deleted" && conflict.external === null) {
        const doc = s.getScript(scriptId)?.document;
        if (!doc) return;
        if (conflict.unit.kind === "test") {
          s.setTests(
            scriptId,
            doc.tests.filter((test) => test.name !== conflict.unit.id)
          );
        } else if (
          conflict.unit.kind === "input" ||
          conflict.unit.kind === "output"
        ) {
          const isInput = conflict.unit.kind === "input";
          const ports = isInput ? doc.inputs : doc.outputs;
          const next = ports.filter((port) => port.name !== conflict.unit.id);
          s.setPorts(
            scriptId,
            isInput ? { inputs: next } : { outputs: next }
          );
        }
      }
    };

    const reloadExternal = async (): Promise<void> => {
      const generation = ++syncGeneration;
      const capturedSynced = syncedRef.current;
      const capturedRevision = revisionRef.current;
      let res: JsScriptResponse;
      try {
        res = await trpcClient.jsScripts.get.query({ id: scriptId });
      } catch (error) {
        if (disposed || generation !== syncGeneration) return;
        console.error("Failed to reload JS script", error);
        store.getState().setSaveStatus(scriptId, "error");
        return;
      }
      if (disposed || generation !== syncGeneration) return;
      if (hasActiveJsScriptLiveSession(scriptId)) return;
      const currentEntry = store.getState().scripts[scriptId] ?? null;
      if (currentEntry !== syncedRef.current) {
        await mergeExternal({ updatedAt: res.updatedAt }, res, false, generation);
        return;
      }
      if (
        syncedRef.current !== capturedSynced ||
        revisionRef.current !== capturedRevision
      ) {
        return;
      }
      applyResponse(res, "reloaded");
    };

    const unwatch = registerDocumentSync("jsscript", scriptId, {
      localRevision: () => revisionRef.current,
      isDirty: () =>
        !hasActiveJsScriptLiveSession(scriptId) &&
        (store.getState().scripts[scriptId] ?? null) !== syncedRef.current,
      reload: () => {
        const live = store.getState().liveSessions[scriptId];
        if (live && !live.isDisposed()) {
          void live.reconcile();
          return;
        }
        void reloadExternal();
      },
      merge: (notice) => {
        const live = store.getState().liveSessions[scriptId];
        if (live && !live.isDisposed()) {
          void live.reconcile();
          return;
        }
        if (controller.isSaving()) {
          pendingNotices.push(notice);
          return;
        }
        void mergeExternal(notice);
      }
    });

    controller = createDocumentSyncController<JsScriptEntry>({
      getDraft: () => store.getState().scripts[scriptId] ?? null,
      getRevision: currentRevision,
      isDirty: () =>
        !hasActiveJsScriptLiveSession(scriptId) &&
        (store.getState().scripts[scriptId] ?? null) !== syncedRef.current,
      save: async (entry, revision) => {
        if (hasActiveJsScriptLiveSession(scriptId)) {
          return { updatedAt: revision };
        }
        const updated = await trpcClient.jsScripts.update.mutate({
          id: scriptId,
          baseUpdatedAt: revision,
          name: entry.name || DEFAULT_NAME,
          document: entry.document
        });
        revisionRef.current = updated.updatedAt;
        syncGeneration += 1;
        store.getState().setServerRevision(scriptId, updated.updatedAt);
        void utilsRef.current.jsScripts.list.invalidate();
        const notices = pendingNotices.splice(0, pendingNotices.length);
        for (const notice of notices) {
          if (notice.updatedAt === updated.updatedAt) continue;
          await mergeExternal(notice);
        }
        if (store.getState().scripts[scriptId] === entry) {
          syncedRef.current = entry;
        }
        if (store.getState().scripts[scriptId] !== entry) controller.markDirty();
        return { updatedAt: updated.updatedAt };
      },
      recoverCasConflict: async () => {
        const generation = ++syncGeneration;
        const res = await trpcClient.jsScripts.get.query({ id: scriptId });
        if (generation !== syncGeneration) return;
        await mergeExternal({ updatedAt: res.updatedAt }, res, true, generation);
        if (generation !== syncGeneration) return;
        if (!adapterStillDirty()) {
          store.getState().setSaveStatus(scriptId, "reloaded");
        }
      },
      isCasConflict: (error) => /modified since last read/i.test(getErrorMessage(error)),
      isRetryableError: (error) => !isPermanentSaveError(error),
      onStatus: (status) => store.getState().setSaveStatus(scriptId, status)
    });

    const adapterStillDirty = (): boolean =>
      (store.getState().scripts[scriptId] ?? null) !== syncedRef.current;

    registerJsScriptSaver(scriptId, flushNow);

    // The initial load gates rendering: a script with no server revision once
    // it has settled is one that failed to load. Later reloads (CAS conflict,
    // resource_change) leave the state alone — the surface already has a
    // document to show.
    loadPromiseRef.current = load().finally(() => {
      if (disposed) return;
      ensureLiveSession();
      setLoadState(
        store.getState().serverRevisions[scriptId] ? "ready" : "error"
      );
    });
    void loadPromiseRef.current;

    return () => {
      disposed = true;
      registerJsScriptSaver(scriptId, null);
      unwatch();
      unsubscribe();
      controller.dispose();
      const release = releaseLiveSession;
      releaseLiveSession = null;
      if (release) {
        release();
      }
    };
  }, [scriptId]);

  return loadState;
};

export default useJsScriptServerSync;
