import {
  DocumentConflictError,
  DocumentNotFoundError
} from "@nodetool-ai/document-client";
import {
  connectDraftWriter,
  connectOwnedDraft,
  createDocumentSyncController,
  createDraftMutationId,
  type DraftConnection,
  type DraftNotice,
  type DraftSyncOptions,
  type DraftWatcher,
  type DocumentSyncController
} from "@nodetool-ai/editor-kit/documentSync";
import type { CoreHost } from "@nodetool-ai/editor-kit/ports";
import {
  getErrorMessage,
  isPermanentSaveError
} from "@nodetool-ai/editor-kit/saveErrors";
import type { ScriptResponse } from "@nodetool-ai/protocol/api-schemas/scripts.js";
import { attachScriptSession } from "./attach.js";
import type { MergeConflict } from "@nodetool-ai/editor-kit/documentMerge";
import type {
  ScriptDraft,
  ScriptStoreState,
  ScriptSaveStatus,
  ScriptInstance
} from "./ScriptStore.js";
import { mergeScriptDocuments } from "./merge.js";

type ScriptWireDocument = ScriptResponse["document"];

/** The saved payload: the script minus identity and transient UI state. */
export const scriptToDocument = (script: ScriptDraft): ScriptWireDocument => {
  const document = {
    cast: script.cast,
    sections: script.sections,
    // Omitted when the script has none, so a script written before the guided
    // flow existed is saved back exactly as it was read (PRD § 9.5).
    setup: script.setup ?? undefined
  } as ScriptWireDocument;
  if (script.creativeContext) {
    document.creative_context = script.creativeContext;
  }
  // The server replaces the whole document, so a field left out here is
  // erased on the first save.
  if (script.templateId) {
    document.templateId = script.templateId;
  }
  return document;
};

export const responseToScript = (
  res: Pick<ScriptResponse, "name" | "document" | "timelineId" | "storyboardId">
): Omit<ScriptDraft, "id" | "updatedAt"> => {
  const doc = res.document;
  const draft: Omit<ScriptDraft, "id" | "updatedAt"> = {
    title: res.name === "Untitled script" ? "" : res.name,
    cast: doc.cast,
    sections: doc.sections,
    setup: doc.setup ?? null,
    timelineId: res.timelineId ?? null,
    storyboardId: res.storyboardId ?? null
  };
  if (doc.creative_context) {
    draft.creativeContext = doc.creative_context;
  }
  if (doc.templateId) {
    draft.templateId = doc.templateId;
  }
  return draft;
};

/** The store fields a server copy does not carry, as `loadScript` fills them. */
const emptyDraft = (id: string): ScriptDraft => ({
  id,
  title: "",
  cast: [],
  sections: [],
  timelineId: null,
  storyboardId: null,
  setup: null,
  updatedAt: Date.now()
});

const isNotFound = (error: unknown): boolean =>
  error instanceof DocumentNotFoundError ||
  /not found/i.test(getErrorMessage(error));

const isConflict = (error: unknown): boolean =>
  error instanceof DocumentConflictError ||
  /modified since last read/i.test(getErrorMessage(error));

/** Store actions the line/take conflict resolvers need. */
type LineTakeStoreActions = Pick<
  ScriptStoreState,
  "patchLine" | "setSectionLines" | "removeTake"
>;

/** The section of `sections` holding `lineId`, if any. */
const sectionHoldingLine = (
  sections: ScriptDraft["sections"],
  lineId: string
): { section: ScriptDraft["sections"][number]; index: number } | null => {
  for (const section of sections) {
    const index = section.lines.findIndex((line) => line.id === lineId);
    if (index !== -1) return { section, index };
  }
  return null;
};

/**
 * Take one refused external line into the draft. A line the draft still
 * holds is patched field by field (its takes stay as merged); a line the
 * draft deleted is re-inserted where the server had it.
 */
function acceptLine(
  scriptId: string,
  draft: ScriptDraft,
  incoming: ScriptDraft["sections"][number]["lines"][number] | null,
  serverScript: ScriptDraft,
  actions: LineTakeStoreActions
): void {
  if (!incoming) return;
  const held = sectionHoldingLine(draft.sections, incoming.id);
  if (held) {
    const { id: _id, takes: _takes, ...fields } = incoming;
    actions.patchLine(scriptId, incoming.id, fields);
    return;
  }
  // The draft deleted it: restore into the server's slot.
  const serverPlacement = sectionHoldingLine(
    serverScript.sections,
    incoming.id
  );
  const target =
    serverPlacement &&
    draft.sections.find((section) => section.id === serverPlacement.section.id);
  if (!target) return;
  const lines = [...target.lines];
  lines.splice(Math.min(serverPlacement.index, lines.length), 0, incoming);
  actions.setSectionLines(scriptId, target.id, lines);
}

/**
 * Take one refused external take into the line that holds it, replacing in
 * place; a take the draft dropped returns onto the same line by id.
 */
function acceptTake(
  scriptId: string,
  draft: ScriptDraft,
  takeId: string,
  incoming: ScriptDraft["sections"][number]["lines"][number]["takes"][number],
  serverScript: ScriptDraft,
  actions: LineTakeStoreActions
): void {
  for (const section of draft.sections) {
    const line = section.lines.find((l) =>
      l.takes.some((t) => t.id === takeId)
    );
    if (!line) continue;
    const lines = section.lines.map((candidate) =>
      candidate.id === line.id
        ? {
            ...candidate,
            takes: candidate.takes.map((t) => (t.id === takeId ? incoming : t))
          }
        : candidate
    );
    actions.setSectionLines(scriptId, section.id, lines);
    return;
  }
  // Not in the draft: put it back on the line that holds it on the server.
  for (const serverSection of serverScript.sections) {
    const serverLine = serverSection.lines.find((l) =>
      l.takes.some((t) => t.id === takeId)
    );
    if (!serverLine) continue;
    const draftSection = draft.sections.find((s) => s.id === serverSection.id);
    if (!draftSection) continue;
    const draftLine = draftSection.lines.find((l) => l.id === serverLine.id);
    if (!draftLine) continue;
    const lines = draftSection.lines.map((candidate) =>
      candidate.id === draftLine.id
        ? { ...candidate, takes: [...candidate.takes, incoming] }
        : candidate
    );
    actions.setSectionLines(scriptId, draftSection.id, lines);
    return;
  }
}

/** Drop one refused-take deletion: remove it from whichever line holds it. */
function removeTakeById(
  scriptId: string,
  draft: ScriptDraft,
  takeId: string,
  actions: LineTakeStoreActions
): void {
  for (const section of draft.sections) {
    const line = section.lines.find((l) =>
      l.takes.some((t) => t.id === takeId)
    );
    if (!line) continue;
    actions.removeTake(scriptId, line.id, takeId);
    return;
  }
}

/** Connect one script mount. The draft and live writers never run concurrently. */
export function connectScript(
  instance: ScriptInstance,
  host: CoreHost,
  scriptId: string,
  options: DraftSyncOptions = {}
): DraftConnection {
  return connectOwnedDraft({
    store: instance.store, host, id: scriptId, drafts: host.scripts,
    reset: () => {
      instance.store.getState().removeScript(scriptId);
      instance.conflicts.getState().clear(`script:${scriptId}`);
    },
    open: () => openScript(instance, host, scriptId, options)
  });
}

function openScript(
  instance: ScriptInstance,
  host: CoreHost,
  scriptId: string,
  options: DraftSyncOptions
): DraftConnection {
  const { store } = instance;
  const readOnly = host.readOnly === true;
  const drafts = host.scripts;
  const draftPort = () => {
    if (!drafts) {
      throw new Error("The host does not support detached script drafts.");
    }
    return drafts;
  };
  let disposed = false;
  let attached = false;
  let applyingResponse = false;
  let initialLoadReady = false;
  let synced: ScriptDraft | null = null;
  let revision: string | null = null;
  const mutationId = createDraftMutationId();
  const pendingNotices: DraftNotice[] = [];
  const currentRevision = (): string | null =>
    initialLoadReady ? revision : null;
  const isDirty = (): boolean =>
    (store.getState().scripts[scriptId] ?? null) !== synced;
  const canWrite = (): boolean => Boolean(drafts) && !readOnly && !attached && initialLoadReady;

  const applyResponse = (
    res: ScriptResponse,
    statusAfter: ScriptSaveStatus | null
  ): void => {
    if (disposed) {
      return;
    }
    applyingResponse = true;
    try {
      const server = responseToScript(res);
      if (store.getState().scripts[scriptId]) {
        // A clean reload is a merge the draft contests nowhere. Going through
        // applyMerged rebases the undo stack onto the server copy; a plain
        // load would leave whole-document checkpoints that undo the external
        // write along with the creator's own edit.
        store.getState().applyMerged(scriptId, {
          ...emptyDraft(scriptId),
          ...server
        });
      } else {
        store.getState().loadScript(scriptId, server);
      }
      revision = res.updatedAt;
      synced = store.getState().scripts[scriptId] ?? null;
      store.getState().setServerRevision(scriptId, res.updatedAt);
      if (statusAfter) store.getState().setSaveStatus(scriptId, statusAfter);
    } finally {
      applyingResponse = false;
    }
  };

  const mergeExternal = async (
    notice: DraftNotice,
    prefetched?: ScriptResponse
  ): Promise<void> => {
    const beforeFetch = revision;
    let res: ScriptResponse;
    if (prefetched) {
      res = prefetched;
    } else {
      try {
        res = await draftPort().get(scriptId);
      } catch (error) {
        host.notify.reportError(
          new Error(getErrorMessage(error)),
          "Merge script"
        );
        return;
      }
    }
    // A teardown save can still need CAS recovery. A slower feed read
    // must not merge into the next owner's document once that save ends.
    if (disposed && !controller.isSaving()) return;
    if (attached || revision !== beforeFetch || res.updatedAt === revision) {
      return;
    }
    const base = synced;
    const draft = store.getState().scripts[scriptId];
    if (!base || !draft || base === draft) return;

    const serverScript: ScriptDraft = {
      ...responseToScript(res),
      id: scriptId,
      updatedAt: Date.now()
    };

    const {
      doc: merged,
      conflicts,
      nextBase
    } = mergeScriptDocuments(base, draft, serverScript, notice.ops);
    // SAFETY: `ScriptMergeDoc` is the merge engine's view of a script —
    // the same fields, with the unit collections widened to `unknown[]`
    // so the engine can carry them. The engine writes a collection back by
    // spreading the document it was given, so every other field of `draft`
    // survives; re-typing them is what makes the result a `ScriptDraft`
    // again.
    store.getState().applyMerged(scriptId, merged as unknown as ScriptDraft);
    revision = res.updatedAt;
    store.getState().setServerRevision(scriptId, res.updatedAt);
    // The server copy, except in the units the draft refused, which keep the
    // base they had — otherwise the next external write reads a refused unit
    // as unchanged on the server and the draft wins with nothing listed, so
    // the external value can never be taken again.
    // SAFETY: same widening as `merged` above — the engine's document view
    // and `ScriptDraft` are the same fields.
    synced = {
      ...(nextBase as unknown as ScriptDraft),
      id: scriptId,
      updatedAt: Date.now()
    };

    if (disposed) {
      return;
    }
    const listed = conflicts.map((conflict) =>
      conflict.unit.id
        ? conflict
        : { ...conflict, unit: { ...conflict.unit, id: conflict.unit.kind } }
    );
    instance.conflicts.getState().addConflicts(`script:${scriptId}`, listed, {
      onAccept: (_, conflict) => acceptConflict(conflict, serverScript),
      onDiscard: () => {}
    });
  };

  /** Take one refused external value into the draft (an undoable edit). */
  const acceptConflict = (
    conflict: MergeConflict,
    serverScript: ScriptDraft
  ): void => {
    const s = store.getState();
    const draft = s.scripts[scriptId];
    if (!draft) return;
    if (conflict.reason === "replaced") {
      s.loadScript(scriptId, serverScript, { checkpoint: true });
      return;
    }
    if (conflict.unit.kind === "speaker" && conflict.external != null) {
      const incoming = serverScript.cast.find(
        (speaker) => speaker.id === conflict.unit.id
      );
      if (!incoming) return;
      if (draft.cast.some((speaker) => speaker.id === incoming.id)) {
        s.updateSpeaker(scriptId, incoming.id, incoming);
      } else {
        const cast = [...draft.cast];
        const index = serverScript.cast.indexOf(incoming);
        cast.splice(Math.min(index, cast.length), 0, incoming);
        s.loadScript(scriptId, { ...draft, cast }, { checkpoint: true });
      }
      return;
    }
    if (conflict.reason === "deleted" && conflict.external === null) {
      if (conflict.unit.kind === "speaker") {
        s.removeSpeaker(scriptId, conflict.unit.id);
      } else if (conflict.unit.kind === "section") {
        s.removeSection(scriptId, conflict.unit.id);
      } else if (conflict.unit.kind === "line") {
        s.removeLine(scriptId, conflict.unit.id);
      } else if (conflict.unit.kind === "take") {
        removeTakeById(scriptId, draft, conflict.unit.id, s);
      }
      return;
    }
    if (conflict.unit.kind === "line") {
      acceptLine(
        scriptId,
        draft,
        conflict.external as
          | ScriptDraft["sections"][number]["lines"][number]
          | null,
        serverScript,
        s
      );
      return;
    }
    if (conflict.unit.kind === "take" && conflict.external != null) {
      acceptTake(
        scriptId,
        draft,
        conflict.unit.id,
        conflict.external as ScriptDraft["sections"][number]["lines"][number]["takes"][number],
        serverScript,
        s
      );
      return;
    }
    if (conflict.unit.kind === "section") {
      const incoming = serverScript.sections.find(
        (section) => section.id === conflict.unit.id
      );
      if (!incoming) return;
      if (!draft.sections.some((section) => section.id === incoming.id)) {
        const sections = [...draft.sections];
        const index = serverScript.sections.indexOf(incoming);
        sections.splice(Math.min(index, sections.length), 0, incoming);
        s.loadScript(scriptId, { ...draft, sections }, { checkpoint: true });
        return;
      }
      // Take the server's section fields; the lines merged per line and
      // stay as the draft holds them.
      const { lines: _lines, ...rest } = incoming;
      s.patchSection(scriptId, conflict.unit.id, rest);
      return;
    }
    if (conflict.unit.kind === "field" && conflict.unit.id === "title") {
      s.setTitle(scriptId, serverScript.title);
    }
    if (conflict.unit.kind === "field" && conflict.unit.id === "setup") {
      s.loadScript(scriptId, { ...draft, setup: serverScript.setup ?? null });
    }
    // The other scalars the merge adapter lists. Without these, Accept
    // cleared the banner entry and kept the draft's value.
    if (conflict.unit.kind === "field" && conflict.unit.id === "timelineId") {
      s.setTimelineLink(scriptId, serverScript.timelineId);
    }
    if (conflict.unit.kind === "field" && conflict.unit.id === "storyboardId") {
      s.setStoryboardLink(scriptId, serverScript.storyboardId);
    }
    if (
      conflict.unit.kind === "field" &&
      conflict.unit.id === "creativeContext"
    ) {
      s.setCreativeContext(scriptId, serverScript.creativeContext);
    }
  };

  const load = async (reloading = false): Promise<boolean> => {
    if (!drafts && options.live !== false) {
      return true;
    }
    const beforeFetch = revision;
    try {
      const response = await draftPort().get(scriptId);
      if (disposed || beforeFetch !== revision) {
        return false;
      }
      if (reloading && !readOnly && isDirty()) {
        await mergeExternal({ updatedAt: response.updatedAt }, response);
      } else {
        applyResponse(response, reloading ? "reloaded" : "saved");
      }
      return true;
    } catch (error) {
      if (disposed) {
        return false;
      }
      if (!isNotFound(error) || readOnly || !drafts) {
        host.notify.reportError(
          new Error(getErrorMessage(error)),
          "Load script"
        );
        store.getState().setSaveStatus(scriptId, "error");
        return false;
      }
      if (reloading || store.getState().serverRevisions[scriptId]) {
        store.getState().setSaveStatus(scriptId, "error");
        return false;
      }
      const local = store.getState().scripts[scriptId];
      try {
        const created = await drafts.create({
          id: scriptId,
          projectId: host.projectId ?? "default",
          name: local?.title || "Untitled script",
          document: local ? scriptToDocument(local) : undefined
        });
        if (disposed) {
          return false;
        }
        if (local) {
          revision = created.updatedAt;
          synced = local;
          store.getState().setServerRevision(scriptId, created.updatedAt);
          store.getState().setSaveStatus(scriptId, "saved");
        } else {
          applyResponse(created, "saved");
        }
        options.invalidateList?.();
        return true;
      } catch (createError) {
        if (disposed) return false;
        host.notify.reportError(
          new Error(getErrorMessage(createError)),
          "Create script"
        );
        store.getState().setSaveStatus(scriptId, "error");
        return false;
      }
    }
  };

  const watcher: DraftWatcher = {
    localRevision: currentRevision,
    isDirty: () => canWrite() && isDirty(),
    reload: () => {
      if (!disposed && !attached) {
        void load(true);
      }
    },
    merge: (notice) => {
      if (!canWrite() || disposed) {
        return;
      }
      if (controller.isSaving()) {
        pendingNotices.push(notice);
      } else {
        void mergeExternal(notice);
      }
    }
  };

  const controller: DocumentSyncController = createDocumentSyncController<ScriptDraft>({
    getDraft: () => store.getState().scripts[scriptId] ?? null,
    getRevision: currentRevision,
    isDirty: watcher.isDirty,
    save: async (script, baseUpdatedAt) => {
      const updated = await draftPort().update({
        id: scriptId,
        editingInstance: instance.editingInstance,
        mutationId: mutationId(script, baseUpdatedAt),
        baseUpdatedAt,
        name: script.title || "Untitled script",
        document: scriptToDocument(script),
        timelineId: script.timelineId,
        storyboardId: script.storyboardId
      });
      // Any later remote write is based on the version the server just
      // acknowledged, even when the response arrived after its change event.
      synced = script;
      revision = updated.updatedAt;
      store.getState().setServerRevision(scriptId, revision);
      options.invalidateList?.();
      while (pendingNotices.length > 0) {
        const notices = pendingNotices
          .splice(0)
          .filter((notice) => notice.updatedAt !== revision);
        if (!notices.length) {
          break;
        }
        const response = await draftPort().get(scriptId);
        if (response.updatedAt === revision) {
          continue;
        }
        if (isDirty()) {
          const ops = notices.every((notice) => notice.ops)
            ? notices.flatMap((notice) => notice.ops ?? [])
            : undefined;
          await mergeExternal({ updatedAt: response.updatedAt, ops }, response);
        } else {
          applyResponse(response, "reloaded");
        }
      }
      if (isDirty()) {
        controller.markDirty();
      }
      return { updatedAt: revision };
    },
    recoverCasConflict: async () => {
      for (const notice of pendingNotices.splice(0)) {
        await mergeExternal(notice);
      }
      const response = await draftPort().get(scriptId);
      if (!isDirty()) {
        applyResponse(response, "reloaded");
      } else if (response.updatedAt !== revision) {
        await mergeExternal({ updatedAt: response.updatedAt }, response);
      }
    },
    isCasConflict: isConflict,
    isRetryableError: (error) => !isPermanentSaveError(error),
    onStatus: (status) => {
      store.getState().setSaveStatus(scriptId, status);
    }
  });

  const stop = store.subscribe((state, previous) => {
    if (
      applyingResponse ||
      !canWrite() ||
      state.scripts[scriptId] === previous.scripts[scriptId]
    ) {
      return;
    }
    if (isDirty()) {
      controller.markDirty();
    }
  });

  return connectDraftWriter({
    host,
    id: scriptId,
    kind: "script",
    options,
    controller,
    watcher,
    connect: instance.connect,
    load: async () => {
      initialLoadReady = await load();
      if (initialLoadReady && drafts && watcher.isDirty()) {
        controller.markDirty();
      }
      return initialLoadReady;
    },
    attach: () => {
      const session = attachScriptSession(instance, host, scriptId);
      attached = true;
      return session;
    },
    detach: (session) => {
      attached = false;
      if (store.getState().liveSessions[scriptId] === session) {
        store.getState().detachLiveSession(scriptId);
      }
    },
    unsubscribe: () => {
      disposed = true;
      stop();
      instance.conflicts.getState().clear(`script:${scriptId}`);
    }
  });
}
