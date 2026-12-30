import type { CoreHost } from "@nodetool-ai/editor-kit/ports";
import type { DocumentOp } from "@nodetool-ai/protocol";
import {
  jsScriptDocument,
  type JsScriptResponse,
  type JsScriptDocument
} from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
import {
  getErrorMessage,
  isPermanentSaveError
} from "@nodetool-ai/editor-kit/saveErrors";
import {
  connectOwnedDraft,
  createDocumentSyncController,
  createDraftMutationId,
  type DraftConnection,
  type DraftWatcher,
  type DocumentLoadState,
  type DocumentSyncController
} from "@nodetool-ai/editor-kit/documentSync";
import type { MergeConflict } from "@nodetool-ai/editor-kit/documentMerge";
import {
  acceptJsScriptConflict,
  mergeJsScriptDocuments,
  type JsScriptMergeDoc
} from "./merge.js";
import {
  type JsScriptEntry,
  type JsScriptLiveDocument,
  type JsScriptSaveStatus,
  type JsScriptInstance,
  type JsScriptSaveResult
} from "./JsScriptStore.js";
import {
  attachJsScript,
  type JsScriptSyncOptions
} from "./jsScriptLiveSession.js";

const DEFAULT_NAME = "Untitled JS script";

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
  return { name, document: fields };
};

export type JsScriptConnection = DraftConnection;

/** Keep the detached CAS writer separate from the live operation queue. */
export function connectJsScript(
  instance: JsScriptInstance,
  host: CoreHost,
  scriptId: string,
  options: JsScriptSyncOptions = {}
): JsScriptConnection {
  // Getters on the shell can change projects while the old write drains.
  const { documents, jsScripts, media, notify, projectId, userId, readOnly } =
    host;
  const owner = {
    documents,
    jsScripts,
    media,
    notify,
    projectId,
    userId,
    readOnly
  };
  return connectOwnedDraft({
    store: instance.store,
    host: owner,
    id: scriptId,
    drafts: jsScripts,
    reset() {
      instance.store.getState().removeScript(scriptId);
      instance.conflicts.getState().clear("jsscript:" + scriptId);
    },
    open: () => openJsScript(instance, owner, scriptId, options)
  });
}

function openJsScript(
  instance: JsScriptInstance,
  host: CoreHost,
  scriptId: string,
  options: JsScriptSyncOptions
): JsScriptConnection {
  const { store } = instance;
  const drafts = host.jsScripts ?? {
    async get(id: string): Promise<JsScriptResponse> {
      const row = await host.documents.getSnapshot<JsScriptLiveDocument>({
        kind: "jsscript",
        id,
        userId: host.userId ?? "current"
      });
      return {
        id,
        projectId: row.projectId,
        name: row.document.name ?? DEFAULT_NAME,
        document: jsScriptDocument.parse(row.document),
        createdAt: row.updatedAt,
        updatedAt: row.updatedAt
      };
    },
    async create(): Promise<never> {
      throw new Error("Script creation is unavailable.");
    },
    async update(): Promise<never> {
      throw new Error("Draft saving is unavailable.");
    }
  };
  store.setState({ readOnly: Boolean(host.readOnly) });
  store.getState().ensureScript(scriptId);
  let synced: JsScriptEntry | null = null;
  let revision: string | null = null;
  let disposed = false;
  let syncGeneration = 0;
  let applyingResponse = false;
  const pendingNotices: Array<{
    updatedAt: string | null;
    ops?: DocumentOp[];
  }> = [];

  const applyResponse = (
    res: JsScriptResponse,
    statusAfter: JsScriptSaveStatus | null
  ): void => {
    if (disposed) {
      return;
    }
    applyingResponse = true;
    try {
      store.getState().loadScript(scriptId, responseToEntry(res));
    } finally {
      applyingResponse = false;
    }
    revision = res.updatedAt;
    store.getState().setServerRevision(scriptId, res.updatedAt);
    synced = store.getState().scripts[scriptId] ?? null;
    if (statusAfter) {
      store.getState().setSaveStatus(scriptId, statusAfter);
    }
  };

  // `statusAfter` is applied only once the server copy has replaced the local
  // one, so the indicator never claims a state before it is true.
  const load = async (
    statusAfter: JsScriptSaveStatus | null = "saved"
  ): Promise<void> => {
    const start = store.getState().scripts[scriptId];
    try {
      const response = await drafts.get(scriptId);
      if (disposed) {
        return;
      }
      if (
        !host.readOnly &&
        start &&
        store.getState().scripts[scriptId] !== start
      ) {
        synced = start;
        await mergeExternal({ updatedAt: response.updatedAt }, response);
        controller.markDirty();
      } else {
        applyResponse(response, statusAfter);
      }
    } catch (error) {
      if (disposed) {
        return;
      }
      if (
        !/not found/i.test(getErrorMessage(error)) ||
        host.readOnly ||
        !host.jsScripts
      ) {
        host.notify.reportError(
          new Error(getErrorMessage(error)),
          "Failed to load JS script"
        );
        store.getState().setSaveStatus(scriptId, "error");
        return;
      }
      // Unknown to the server: upsert-create carrying any local content.
      const local = store.getState().scripts[scriptId];
      try {
        const input: Parameters<typeof drafts.create>[0] = {
          id: scriptId,
          name: local?.name || DEFAULT_NAME,
          projectId: host.projectId ?? "default"
        };
        if (local) {
          input.document = local.document;
        }
        const created = await drafts.create(input);
        if (disposed) {
          return;
        }
        if (!local || store.getState().scripts[scriptId] === local) {
          applyResponse(created, statusAfter);
        } else {
          // The server acknowledged the submitted draft. The user has kept typing.
          revision = created.updatedAt;
          synced = {
            id: scriptId,
            ...responseToEntry(created),
            updatedAt: Date.now()
          };
          store.getState().setServerRevision(scriptId, revision);
          controller.markDirty();
        }
        options.invalidateList?.();
      } catch (createError) {
        if (disposed) {
          return;
        }
        host.notify.reportError(
          new Error(getErrorMessage(createError)),
          "Failed to create JS script"
        );
        store.getState().setSaveStatus(scriptId, "error");
      }
    }
  };

  const currentRevision = (): string | null => revision;

  let failure: string | null = null;
  let closing: Promise<JsScriptSaveResult> | undefined;
  let unwatch: (() => void) | undefined;
  let releaseLiveSession: (() => Promise<void>) | null = null;
  const isLive = (): boolean => {
    const session = store.getState().liveSessions[scriptId];
    // Detaching removes the session from the store before its last write
    // settles. Only an initialization failure gives the draft writer ownership.
    return Boolean(
      (disposed && releaseLiveSession) || (session && !session.isDisposed())
    );
  };
  const ensureLiveSession = (): void => {
    if (disposed || releaseLiveSession) {
      return;
    }
    if (options.live === false) {
      return;
    }
    if (!revision) {
      return;
    }
    if (!store.getState().scripts[scriptId]) {
      return;
    }
    const acknowledgedBaseline = synced;
    releaseLiveSession = attachJsScript(
      instance,
      host,
      scriptId,
      store.getState().scripts[scriptId],
      options,
      (_error, buffered) => {
        releaseLiveSession = null;
        if (!host.jsScripts || host.readOnly) {
          failure = getErrorMessage(_error);
          store.getState().setSaveStatus(scriptId, "error");
          return;
        }
        if (disposed) {
          return;
        }
        watch();
        // Restore the acknowledged baseline so buffered local edits remain
        // classified as dirty and are scheduled for fallback persistence.
        if (acknowledgedBaseline && synced !== acknowledgedBaseline) {
          synced = acknowledgedBaseline;
        }
        const currentEntry = store.getState().scripts[scriptId] ?? null;
        if (buffered.length > 0 || currentEntry !== synced) {
          store.getState().setSaveStatus(scriptId, "unsaved");
          controller.markDirty();
        }
      }
    );
  };
  const flushNow = async (): Promise<JsScriptSaveResult> => {
    if ((await ready) !== "ready") {
      return { ok: false, error: "The JS script could not be loaded." };
    }
    if (closing) {
      return closing;
    }
    const live = store.getState().liveSessions[scriptId];
    if (live && !live.isDisposed()) {
      try {
        await live.flush();
        if (closing) {
          return closing;
        }
        if (
          live.getRecoverableCodeConflict() ||
          store.getState().saveStatus[scriptId] === "error"
        ) {
          return {
            ok: false,
            error:
              "Resolve the script conflict or save error before continuing."
          };
        }
        if (!live.isDisposed() && live.getInitError() === null) {
          return { ok: true, updatedAt: currentRevision() };
        }
      } catch (error) {
        if (live.getInitError() === null) {
          return { ok: false, error: getErrorMessage(error) };
        }
      }
    }
    return (
      closing ?? (failure ? { ok: false, error: failure } : controller.flush())
    );
  };

  const unsubscribe = store.subscribe((state, prev) => {
    if (
      applyingResponse ||
      host.readOnly ||
      state.scripts[scriptId] === prev.scripts[scriptId]
    ) {
      return;
    }
    if (isLive()) {
      // Keep `synced` at the last acknowledged server baseline so
      // optimistic edits during live initialization are never misclassified
      // as synchronized if live initialization fails.
      return;
    }
    if (state.scripts[scriptId] === synced) {
      return;
    }
    if (!revision) {
      return;
    }
    store.getState().setSaveStatus(scriptId, "unsaved");
    // A new edit is new content: give it a full retry budget.
    controller.markDirty();
  });

  const mergeExternal = async (
    notice: { ops?: DocumentOp[]; updatedAt?: string | null },
    prefetched?: JsScriptResponse,
    expectedGeneration?: number
  ): Promise<void> => {
    const generation =
      expectedGeneration !== undefined ? expectedGeneration : ++syncGeneration;
    let res: JsScriptResponse;
    if (prefetched) {
      res = prefetched;
    } else {
      try {
        res = await drafts.get(scriptId);
      } catch (error) {
        if (disposed || generation !== syncGeneration) {
          return;
        }
        host.notify.reportError(
          new Error(getErrorMessage(error)),
          "Failed to fetch JS script for merge"
        );
        return;
      }
    }
    if (disposed || generation !== syncGeneration) {
      return;
    }
    const base = synced;
    const draft = store.getState().scripts[scriptId];
    if (!base || !draft || base === draft) {
      return;
    }

    const serverEntry = responseToEntry(res);
    const {
      doc: merged,
      conflicts,
      nextBase
    } = mergeJsScriptDocuments(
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
    revision = res.updatedAt;
    store.getState().setServerRevision(scriptId, res.updatedAt);
    // The server copy, except in the units the draft refused, which keep the
    // base they had — otherwise the next external write reads a refused unit
    // as unchanged on the server and the draft wins with nothing listed, so
    // the external value can never be taken again.
    const nextBaseEntry = documentFromMerge(nextBase);
    synced = {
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
    instance.conflicts.getState().addConflicts(`jsscript:${scriptId}`, listed, {
      onAccept: (_, conflict) => acceptConflict(conflict, serverEntry),
      onDiscard: () => {}
    });
  };

  /** Take one refused external value into the draft (an undoable edit). */
  const acceptConflict = (
    conflict: MergeConflict,
    serverEntry: { name: string; document: JsScriptDocument }
  ): void => {
    const state = store.getState();
    const entry = state.getScript(scriptId);
    if (!entry || state.readOnly) {
      return;
    }
    const accepted = acceptJsScriptConflict(
      toMergeDoc(entry),
      toMergeDoc(serverEntry),
      conflict
    );
    // A conflict choice is one undo step, even if the user just typed
    // in that field and the ordinary setters would coalesce both edits.
    state.loadScript(scriptId, documentFromMerge(accepted), {
      checkpoint: true
    });
  };

  const reloadExternal = async (): Promise<void> => {
    const generation = ++syncGeneration;
    const capturedSynced = synced;
    const capturedRevision = revision;
    let res: JsScriptResponse;
    try {
      res = await drafts.get(scriptId);
    } catch (error) {
      if (disposed || generation !== syncGeneration) {
        return;
      }
      host.notify.reportError(
        new Error(getErrorMessage(error)),
        "Failed to reload JS script"
      );
      store.getState().setSaveStatus(scriptId, "error");
      return;
    }
    if (disposed || generation !== syncGeneration) {
      return;
    }
    if (isLive()) {
      return;
    }
    const currentEntry = store.getState().scripts[scriptId] ?? null;
    if (currentEntry !== synced) {
      await mergeExternal({ updatedAt: res.updatedAt }, res, generation);
      return;
    }
    if (synced !== capturedSynced || revision !== capturedRevision) {
      return;
    }
    applyResponse(res, "reloaded");
  };

  const watch = (): void => {
    if (disposed || unwatch) {
      return;
    }
    const watcher: DraftWatcher = {
      localRevision: () => revision,
      isDirty: () =>
        !host.readOnly &&
        !isLive() &&
        (store.getState().scripts[scriptId] ?? null) !== synced,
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
    };
    unwatch =
      options.watchDraft?.(scriptId, watcher) ??
      host.documents.subscribe("jsscript", scriptId, () => {
        if (watcher.isDirty()) {
          watcher.merge({ updatedAt: null });
        } else {
          watcher.reload();
        }
      });
  };

  let closingDraft: JsScriptEntry | null = null;
  const currentDraft = (): JsScriptEntry | null =>
    disposed ? closingDraft : (store.getState().scripts[scriptId] ?? null);
  const isDraftConflict = (error: unknown): boolean =>
    /modified since last read/i.test(getErrorMessage(error));
  const mutationId = createDraftMutationId();
  const controller: DocumentSyncController =
    createDocumentSyncController<JsScriptEntry>({
      getDraft: currentDraft,
      getRevision: currentRevision,
      isDirty: () => !host.readOnly && !isLive() && currentDraft() !== synced,
      canSave: () => !host.readOnly && !failure && !isLive(),
      save: async (entry, baseUpdatedAt) => {
        if (isLive()) {
          return { updatedAt: baseUpdatedAt };
        }
        const updated = await drafts.update({
          editingInstance: instance.editingInstance,
          mutationId: mutationId(entry, baseUpdatedAt),
          id: scriptId,
          baseUpdatedAt,
          name: entry.name || DEFAULT_NAME,
          document: entry.document
        });
        revision = updated.updatedAt;
        synced = entry;
        syncGeneration += 1;
        store.getState().setServerRevision(scriptId, revision);
        options.invalidateList?.();
        // Merge against the value that was saved, including notifications
        // that arrive while a preceding reload is in progress.
        while (pendingNotices.length && !disposed) {
          const notices = pendingNotices.splice(0);
          for (const notice of notices) {
            if (notice.updatedAt === revision) {
              continue;
            }
            if (store.getState().scripts[scriptId] === synced) {
              await reloadExternal();
            } else {
              await mergeExternal(notice);
            }
          }
        }
        if (adapterStillDirty()) {
          controller.markDirty();
        }
        return { updatedAt: revision };
      },
      recoverCasConflict: async () => {
        const generation = ++syncGeneration;
        const res = await drafts.get(scriptId);
        if (generation !== syncGeneration) {
          return;
        }
        await mergeExternal({ updatedAt: res.updatedAt }, res, generation);
        if (disposed) {
          // A closed editor cannot offer a choice between competing drafts.
          failure = "The JS script changed before it could be saved.";
          throw new Error(failure);
        }
        if (generation !== syncGeneration) {
          return;
        }
        if (!adapterStillDirty()) {
          store.getState().setSaveStatus(scriptId, "reloaded");
        }
      },
      isCasConflict: (error) => !disposed && isDraftConflict(error),
      isRetryableError: (error) => {
        // The memory host returns a typed conflict instead of the server's
        // draft error message. Neither can succeed by resending after close.
        if (
          disposed &&
          error instanceof Error &&
          "conflictCode" in error &&
          error.conflictCode === "revision_conflict"
        ) {
          return false;
        }
        return (
          !failure && !isDraftConflict(error) && !isPermanentSaveError(error)
        );
      },
      onStatus: (status) => store.getState().setSaveStatus(scriptId, status)
    });

  const adapterStillDirty = (): boolean =>
    (store.getState().scripts[scriptId] ?? null) !== synced;

  const drain = async (): Promise<JsScriptSaveResult> => {
    try {
      if (releaseLiveSession) {
        await releaseLiveSession();
      }
    } catch (error) {
      failure = getErrorMessage(error);
    } finally {
      // On failed startup, dispose writes the last draft once against its
      // original revision. Otherwise the live writer still owns the edit.
      controller.dispose();
    }
    const result = await controller.flush();
    return failure ? { ok: false, error: failure } : result;
  };

  const disconnect = instance.connect(flushNow);
  const ready: Promise<DocumentLoadState> = load().then(async () => {
    if (disposed || !currentRevision()) {
      return "error";
    }
    if (
      store.getState().scripts[scriptId] !== synced ||
      controller.isSaving()
    ) {
      const result = await controller.flush();
      if (!result.ok || store.getState().scripts[scriptId] !== synced) {
        watch();
        return "ready";
      }
    }
    if (disposed) {
      return "error";
    }
    ensureLiveSession();
    if (!isLive()) {
      watch();
    }
    return "ready";
  });
  return {
    ready,
    handover: controller.handover,
    async dispose() {
      if (disposed) {
        return;
      }
      // The caller can reuse its store before live initialization settles.
      closingDraft = currentDraft();
      disposed = true;
      let cleanupError: Error | undefined;
      for (const release of [disconnect, unwatch, unsubscribe]) {
        try {
          release?.();
        } catch (error) {
          cleanupError ??=
            error instanceof Error ? error : new Error(getErrorMessage(error));
        }
      }
      try {
        closing = drain();
        const result = await closing;
        if (!result.ok) {
          store.getState().setSaveStatus(scriptId, "error");
          host.notify.reportError(new Error(result.error), "Save JS script");
        }
      } finally {
        instance.conflicts.getState().clear("jsscript:" + scriptId);
      }
      if (cleanupError) {
        throw cleanupError;
      }
    }
  };
}
