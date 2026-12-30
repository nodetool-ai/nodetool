import { create } from "zustand";
import { createEditingInstance } from "@nodetool-ai/editor-kit/liveSession";
import {
  createConflictStore,
  type ConflictStore
} from "@nodetool-ai/editor-kit/conflicts";
import type {
  ScriptInstance,
  ScriptSaveResult,
  ScriptStore,
  ScriptStoreState
} from "./scriptStoreTypes.js";
import {
  createScriptLiveDispatch,
  createScriptLiveSlice
} from "./scriptLiveSlice.js";
import { createScriptMetaAndCastSlice } from "./scriptMetaAndCastSlice.js";
import { createScriptLineAndTakeSlice } from "./scriptLineAndTakeSlice.js";

export {
  effectiveVoice,
  lineStatus,
  type LineStatus,
  type ScriptCaptionWord,
  type ScriptDraft,
  type ScriptLine,
  type ScriptSaveStatus,
  type ScriptSection,
  type ScriptSpeaker,
  type ScriptTake,
  type VoiceBinding
} from "./scriptTypes.js";

export type {
  ScriptInstance,
  ScriptSaveResult,
  ScriptStore,
  ScriptStoreState
} from "./scriptStoreTypes.js";

export {
  ScriptProvider,
  bindScriptSelectors,
  useLineVoicing,
  useOptionalScriptInstance,
  useScript,
  useScriptCanRedo,
  useScriptCanUndo,
  useScriptCast,
  useScriptInstance,
  useScriptLiveHistory,
  useScriptSaveStatus,
  useScriptSetup,
  useScriptSpeed,
  useScriptStore,
  useScriptStoryboardLink,
  useScriptTitle
} from "./ScriptProvider.js";

export const createScriptStore = (): ScriptStore =>
  create<ScriptStoreState>((set, get) => {
    const live = createScriptLiveDispatch(get);
    return {
      scripts: {},
      serverRevisions: {},
      saveStatus: {},
      voicingLineIds: {},
      history: {},
      liveSessions: {},
      liveHistories: {},
      liveRevisions: {},
      ...createScriptLiveSlice(set, get, live),
      ...createScriptMetaAndCastSlice(set, get, live),
      ...createScriptLineAndTakeSlice(set, get, live)
    };
  });

export function createScriptInstance(
  options: { conflicts?: ConflictStore; store?: ScriptStore } = {}
): ScriptInstance {
  const store = options.store ?? createScriptStore();
  let activeFlush: (() => Promise<ScriptSaveResult>) | undefined;
  return {
    store,
    editingInstance: createEditingInstance(),
    conflicts: options.conflicts ?? createConflictStore(),
    flush: async () =>
      activeFlush
        ? activeFlush()
        : { ok: false, error: "The script is not attached." },
    connect(flush) {
      activeFlush = flush;
      return () => {
        if (activeFlush === flush) {
          activeFlush = undefined;
        }
      };
    }
  };
}
