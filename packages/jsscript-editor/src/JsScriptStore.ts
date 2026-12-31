/** A JS script view owns its store, writer identity, conflict list and flush callback. */
import { createEditingInstance } from "@nodetool-ai/editor-kit/liveSession";
import { create } from "zustand";
import {
  createConflictStore,
  type ConflictStore
} from "@nodetool-ai/editor-kit/conflicts";
import type {
  JsScriptInstance,
  JsScriptSaveResult,
  JsScriptStore,
  JsScriptStoreState
} from "./jsScriptTypes.js";
import {
  createJsScriptLiveDispatch,
  createJsScriptLiveSlice
} from "./jsScriptLiveSlice.js";
import { createJsScriptEditSlice } from "./jsScriptEditSlice.js";

export {
  JS_SCRIPT_CODE_GROUP_ID,
  JS_SCRIPT_DEFAULT_TIMEOUT_SECONDS,
  JS_SCRIPT_MAX_TIMEOUT_SECONDS,
  MAX_JSSCRIPT_BATCH_OPS,
  emptyJsScriptDocument,
  type JsScriptDocument,
  type JsScriptEntry,
  type JsScriptInstance,
  type JsScriptLiveDocument,
  type JsScriptPalette,
  type JsScriptPort,
  type JsScriptRunOutcome,
  type JsScriptSaveResult,
  type JsScriptSaveStatus,
  type JsScriptStore,
  type JsScriptStoreState,
  type JsScriptTestCase,
  type JsScriptTestCaseReport,
  type JsScriptTestReport
} from "./jsScriptTypes.js";

export {
  jsScriptEntryToLiveDocument,
  liveDocumentToJsScriptEntry
} from "./jsScriptLiveCodec.js";

export {
  JsScriptProvider,
  useJsScriptCode,
  useJsScriptDocument,
  useJsScriptInstance,
  useJsScriptLastRun,
  useJsScriptLastTest,
  useJsScriptLiveHistory,
  useJsScriptLiveRevision,
  useJsScriptName,
  useJsScriptPorts,
  useJsScriptRunning,
  useJsScriptSaveStatus,
  useJsScriptStore,
  useJsScriptTests
} from "./JsScriptProvider.js";

export const createJsScriptStore = (): JsScriptStore =>
  create<JsScriptStoreState>((set, get) => {
    const live = createJsScriptLiveDispatch(set, get);
    return {
      scripts: {},
      serverRevisions: {},
      saveStatus: {},
      lastRun: {},
      lastTest: {},
      running: {},
      history: {},
      liveSessions: {},
      readOnly: false,
      liveHistories: {},
      liveRevisions: {},
      ...createJsScriptLiveSlice(set, get, live),
      ...createJsScriptEditSlice(set, get, live)
    };
  });

export function createJsScriptInstance(
  options: { conflicts?: ConflictStore } = {}
): JsScriptInstance {
  const store = createJsScriptStore();
  let activeFlush: (() => Promise<JsScriptSaveResult>) | undefined;
  return {
    store,
    editingInstance: createEditingInstance(),
    conflicts: options.conflicts ?? createConflictStore(),
    flush: async () =>
      activeFlush
        ? activeFlush()
        : { ok: false, error: "The JS script is not attached." },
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
