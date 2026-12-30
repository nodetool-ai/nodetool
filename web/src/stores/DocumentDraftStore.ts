import { create } from "zustand";
import type { DocumentSyncStatus } from "@nodetool-ai/editor-kit/documentSync";

interface CodeDraft {
  code: string;
  dirty: boolean;
  writtenCode: string | null;
}

interface DocumentDraftState {
  dirtyTabs: Record<string, boolean>;
  savingTabs: Record<string, boolean>;
  setSaving: (tabId: string, saving: boolean) => void;
  codeDrafts: Record<string, CodeDraft>;
  timelineWriters: Record<string, ReadonlyMap<symbol, DocumentSyncStatus>>;
  setTimelineStatus: (sequenceId: string, writer: symbol, status: DocumentSyncStatus) => void;
  discardDraft: (tabId: string) => void;
  setDirty: (tabId: string, dirty: boolean) => void;
  setCodeDraft: (sequenceId: string, draft: CodeDraft) => void;
}

/** Drafts outlive responsive editor hosts and workspace mode changes. */
export const useDocumentDraftStore = create<DocumentDraftState>((set) => ({
  dirtyTabs: {},
  savingTabs: {},
  setSaving: (tabId, saving) =>
    set((state) => ({ savingTabs: { ...state.savingTabs, [tabId]: saving } })),
  codeDrafts: {},
  timelineWriters: {},
  // A closing editor can finish saving after a second view has opened. Keep
  // each writer's state until its own acknowledgement or an explicit discard.
  setTimelineStatus: (id, writer, status) =>
    set((state) => {
      const tabId = `timeline:${id}`;
      const current = state.timelineWriters[tabId];
      if (!current?.has(writer) && status !== "unsaved") {
        return state;
      }
      const writers = new Map(current);
      if (status === "saved" || status === "reloaded") {
        writers.delete(writer);
      } else {
        writers.set(writer, status);
      }
      const timelineWriters = { ...state.timelineWriters };
      if (writers.size) {
        timelineWriters[tabId] = writers;
      } else {
        delete timelineWriters[tabId];
      }
      const dirty = writers.size > 0 || Boolean(state.codeDrafts[id]?.dirty);
      const saving = Array.from(writers.values()).includes("saving");
      return {
        timelineWriters,
        dirtyTabs: { ...state.dirtyTabs, [tabId]: dirty },
        savingTabs: { ...state.savingTabs, [tabId]: saving }
      };
    }),
  discardDraft: (tabId) =>
    set((state) => {
      const dirtyTabs = { ...state.dirtyTabs };
      const codeDrafts = { ...state.codeDrafts };
      const savingTabs = { ...state.savingTabs };
      const timelineWriters = { ...state.timelineWriters };
      delete dirtyTabs[tabId];
      delete savingTabs[tabId];
      delete timelineWriters[tabId];
      if (tabId.startsWith("timeline:")) {
        delete codeDrafts[tabId.slice("timeline:".length)];
      }
      return { dirtyTabs, savingTabs, codeDrafts, timelineWriters };
    }),
  setDirty: (tabId, dirty) =>
    set((state) => ({
      dirtyTabs: { ...state.dirtyTabs, [tabId]: dirty }
    })),
  setCodeDraft: (sequenceId, draft) =>
    set((state) => ({
      codeDrafts: { ...state.codeDrafts, [sequenceId]: draft },
      dirtyTabs: {
        ...state.dirtyTabs,
        [`timeline:${sequenceId}`]: draft.dirty || Boolean(state.timelineWriters[`timeline:${sequenceId}`])
      }
    }))
}));
