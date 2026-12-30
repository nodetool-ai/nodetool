import type { JsScriptOperation } from "@nodetool-ai/protocol";
import { computeMinimalCodeRangePatch } from "@nodetool-ai/editor-kit/extras";
import {
  JS_SCRIPT_CODE_GROUP_ID,
  JS_SCRIPT_MAX_TIMEOUT_SECONDS,
  MAX_JSSCRIPT_BATCH_OPS,
  withJsDocument,
  withJsScript,
  type JsScriptDocument,
  type JsScriptEntry,
  type JsScriptLiveDispatch,
  type JsScriptStoreGet,
  type JsScriptStoreSet,
  type JsScriptStoreState
} from "./jsScriptTypes.js";
import {
  buildMinimalKeyedOps,
  jsScriptEntryToLiveDocument
} from "./jsScriptLiveCodec.js";

type JsScriptEditSliceKeys =
  | "setName"
  | "setDescription"
  | "setCode"
  | "setPorts"
  | "setSecrets"
  | "setTimeoutSeconds"
  | "setTests"
  | "setPalette"
  | "setLastRun"
  | "setLastTest"
  | "setRunning";

export function createJsScriptEditSlice(
  set: JsScriptStoreSet,
  get: JsScriptStoreGet,
  live: JsScriptLiveDispatch
): Pick<JsScriptStoreState, JsScriptEditSliceKeys> {
  const { getActiveSession, dispatchLiveOp, dispatchLiveBatch } = live;

  return {
    setName: (scriptId, name) => {
      if (get().readOnly) {
        return;
      }
      const entry = get().scripts[scriptId];
      if (!entry || entry.name === name) return;
      if (
        dispatchLiveOp(
          scriptId,
          { op: "setJsScriptMeta", name },
          { label: "Rename script", groupId: "name" }
        )
      ) {
        return;
      }
      set((state) =>
        withJsScript(
          state,
          scriptId,
          (current) => (current.name === name ? current : { ...current, name }),
          { coalesceKey: "name" }
        )
      );
    },

    setDescription: (scriptId, description) => {
      if (get().readOnly) {
        return;
      }
      const entry = get().scripts[scriptId];
      if (!entry || entry.document.description === description) return;
      if (
        dispatchLiveOp(
          scriptId,
          { op: "setDescription", description },
          { label: "Edit description", groupId: "description" }
        )
      ) {
        return;
      }
      set((state) =>
        withJsScript(
          state,
          scriptId,
          (current) => withJsDocument(current, { description }),
          { coalesceKey: "description" }
        )
      );
    },

    setCode: (scriptId, code) => {
      if (get().readOnly) {
        return;
      }
      const entry = get().scripts[scriptId];
      if (!entry || entry.document.code === code) return;
      const rangePatch = computeMinimalCodeRangePatch(entry.document.code, code);
      if (!rangePatch) return;
      if (
        dispatchLiveOp(
          scriptId,
          {
            op: "patchCodeRange",
            startOffset: rangePatch.startOffset,
            endOffset: rangePatch.endOffset,
            insertText: rangePatch.insertText
          },
          { label: "Edit code", groupId: JS_SCRIPT_CODE_GROUP_ID }
        )
      ) {
        return;
      }
      set((state) =>
        withJsScript(
          state,
          scriptId,
          (current) => withJsDocument(current, { code }),
          { coalesceKey: JS_SCRIPT_CODE_GROUP_ID }
        )
      );
    },

    setPorts: (scriptId, ports) => {
      if (get().readOnly) {
        return;
      }
      const entry = get().scripts[scriptId];
      if (!entry) return;
      const session = getActiveSession(scriptId);
      if (session) {
        const ops: JsScriptOperation[] = [];
        if (ports.inputs) {
          ops.push(
            ...buildMinimalKeyedOps(
              entry.document.inputs,
              ports.inputs,
              (name) => ({ op: "removeInputPort", name }),
              (port, index) => ({ op: "upsertInputPort", port, index })
            )
          );
        }
        if (ports.outputs) {
          ops.push(
            ...buildMinimalKeyedOps(
              entry.document.outputs,
              ports.outputs,
              (name) => ({ op: "removeOutputPort", name }),
              (port, index) => ({ op: "upsertOutputPort", port, index })
            )
          );
        }
        if (ops.length === 0) return;
        if (ops.length > MAX_JSSCRIPT_BATCH_OPS) {
          const nextEntry: JsScriptEntry = {
            ...entry,
            document: {
              ...entry.document,
              ...(ports.inputs !== undefined && { inputs: ports.inputs }),
              ...(ports.outputs !== undefined && { outputs: ports.outputs })
            }
          };
          if (
            dispatchLiveOp(
              scriptId,
              {
                op: "replaceJsScript",
                document: jsScriptEntryToLiveDocument(nextEntry)
              },
              { label: "Update ports" }
            )
          ) {
            return;
          }
        } else if (dispatchLiveBatch(scriptId, ops, { label: "Update ports" })) {
          return;
        }
      }
      set((state) =>
        withJsScript(state, scriptId, (current) => {
          const patch: Partial<JsScriptDocument> = {};
          if (ports.inputs) patch.inputs = ports.inputs;
          if (ports.outputs) patch.outputs = ports.outputs;
          return withJsDocument(current, patch);
        })
      );
    },

    setSecrets: (scriptId, secrets) => {
      if (get().readOnly) {
        return;
      }
      const entry = get().scripts[scriptId];
      if (!entry) return;
      if (
        dispatchLiveOp(
          scriptId,
          { op: "setSecrets", secrets },
          { label: "Update secrets" }
        )
      ) {
        return;
      }
      set((state) =>
        withJsScript(state, scriptId, (current) =>
          withJsDocument(current, { secrets })
        )
      );
    },

    setTimeoutSeconds: (scriptId, timeoutSeconds) => {
      if (get().readOnly) {
        return;
      }
      const entry = get().scripts[scriptId];
      if (!entry) return;
      const clamped = Math.min(
        JS_SCRIPT_MAX_TIMEOUT_SECONDS,
        Math.max(1, Math.round(timeoutSeconds))
      );
      if (entry.document.timeoutSeconds === clamped) return;
      if (
        dispatchLiveOp(
          scriptId,
          { op: "setTimeoutSeconds", timeoutSeconds: clamped },
          { label: "Set timeout", groupId: "timeout" }
        )
      ) {
        return;
      }
      set((state) =>
        withJsScript(
          state,
          scriptId,
          (current) => withJsDocument(current, { timeoutSeconds: clamped }),
          { coalesceKey: "timeout" }
        )
      );
    },

    setTests: (scriptId, tests) => {
      if (get().readOnly) {
        return;
      }
      const entry = get().scripts[scriptId];
      if (!entry) return;
      const session = getActiveSession(scriptId);
      if (session) {
        const ops = buildMinimalKeyedOps(
          entry.document.tests,
          tests,
          (name) => ({ op: "removeTestCase", name }),
          (test, index) => ({ op: "upsertTestCase", test, index })
        );
        if (ops.length === 0) return;
        if (ops.length > MAX_JSSCRIPT_BATCH_OPS) {
          const nextEntry: JsScriptEntry = {
            ...entry,
            document: { ...entry.document, tests }
          };
          if (
            dispatchLiveOp(
              scriptId,
              {
                op: "replaceJsScript",
                document: jsScriptEntryToLiveDocument(nextEntry)
              },
              { label: "Update tests" }
            )
          ) {
            return;
          }
        } else if (dispatchLiveBatch(scriptId, ops, { label: "Update tests" })) {
          return;
        }
      }
      set((state) =>
        withJsScript(state, scriptId, (current) =>
          withJsDocument(current, { tests })
        )
      );
    },

    setPalette: (scriptId, palette) => {
      if (get().readOnly) {
        return;
      }
      const entry = get().scripts[scriptId];
      if (!entry) return;
      if (palette === null && entry.document.palette === undefined) return;
      if (
        palette !== null &&
        entry.document.palette?.category === palette.category
      ) {
        return;
      }
      if (
        dispatchLiveOp(
          scriptId,
          { op: "setPalette", palette },
          { label: "Update palette", groupId: "palette" }
        )
      ) {
        return;
      }
      set((state) =>
        withJsScript(
          state,
          scriptId,
          (current) => {
            if (palette === null) {
              if (current.document.palette === undefined) return current;
              const document = { ...current.document };
              delete document.palette;
              return { ...current, document };
            }
            return current.document.palette?.category === palette.category
              ? current
              : { ...current, document: { ...current.document, palette } };
          },
          { coalesceKey: "palette" }
        )
      );
    },

    setLastRun: (scriptId, outcome) =>
      set((state) => {
        const lastRun = { ...state.lastRun };
        if (outcome === null) delete lastRun[scriptId];
        else lastRun[scriptId] = outcome;
        return { lastRun };
      }),

    setLastTest: (scriptId, report) =>
      set((state) => {
        const lastTest = { ...state.lastTest };
        if (report === null) delete lastTest[scriptId];
        else lastTest[scriptId] = report;
        return { lastTest };
      }),

    setRunning: (scriptId, running) =>
      set((state) => {
        const next = { ...state.running };
        if (running) next[scriptId] = true;
        else delete next[scriptId];
        return { running: next };
      })
  };
}
