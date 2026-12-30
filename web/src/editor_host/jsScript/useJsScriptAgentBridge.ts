/**
 * useJsScriptAgentBridge
 *
 * Registers a {@link JsScriptAgentHandler} under the surrounding JsScriptSurface's
 * script id, so the `ui_jsscript_*` agent tools can address this script by id
 * whether or not it is the focused surface. Mirrors {@link useScriptAgentBridge};
 * the handler is cleared on unmount unless it has already been replaced.
 */

import { useEffect, useMemo } from "react";
import { validateJsScriptDocument } from "@nodetool-ai/protocol/api-schemas/js-scripts.js";

import {
  useJsScriptInstance,
  type JsScriptEntry,
  type JsScriptRunOutcome,
  type JsScriptTestReport
} from "@nodetool-ai/jsscript-editor/store";
import {
  registerJsScriptAgentHandler,
  type JsScriptAgentHandler,
  type JsScriptSnapshot
} from "./jsScriptAgentBridge";
import { runJsScript } from "./runJsScript";
import { gradeJsScriptTests } from "@nodetool-ai/jsscript-editor/gradeJsScriptTests";
import {
  assertJsScriptTestsPresent,
  emptyDeclaredOutputsError,
  jsScriptFlushFailedError,
  missingDeclaredOutputs
} from "@nodetool-ai/jsscript-editor/jsScriptRunGates";

export const useJsScriptAgentBridge = (scriptId: string, enabled = true): JsScriptAgentHandler => {
  const instance = useJsScriptInstance();
  const handler = useMemo<JsScriptAgentHandler>(() => {
    const store = () => instance.store.getState();

    const requireEntry = (): JsScriptEntry => {
      const entry = store().getScript(scriptId);
      if (!entry) {
        throw new Error(`No JS script "${scriptId}" is open.`);
      }
      return entry;
    };

    const snapshot = (): JsScriptSnapshot => {
      const entry = requireEntry();
      return {
        scriptId,
        name: entry.name,
        document: entry.document,
        issues: validateJsScriptDocument(entry.document),
        lastRun: store().lastRun[scriptId] ?? null,
        lastTest: store().lastTest[scriptId] ?? null
      };
    };

    const run = async (
      inputs: Record<string, unknown>,
      inputStreams?: Record<string, unknown[]>
    ): Promise<JsScriptRunOutcome> => {
      const flushed = await instance.flush();
      if (!flushed.ok) {
        const outcome: JsScriptRunOutcome = {
          ok: false,
          logs: [],
          duration_ms: 0,
          error: jsScriptFlushFailedError("run", flushed.error)
        };
        store().setLastRun(scriptId, outcome);
        return outcome;
      }
      const ports = requireEntry().document.outputs;
      store().setRunning(scriptId, true);
      try {
        const outcome = await runJsScript(scriptId, inputs, inputStreams);
        const missing = missingDeclaredOutputs(ports, outcome.outputs);
        if (outcome.ok && ports.length > 0 && missing.length === ports.length) {
          const failed: JsScriptRunOutcome = {
            ...outcome,
            ok: false,
            error: emptyDeclaredOutputsError(missing)
          };
          store().setLastRun(scriptId, failed);
          return failed;
        }
        store().setLastRun(scriptId, outcome);
        return outcome;
      } finally {
        store().setRunning(scriptId, false);
      }
    };

    return {
      getSnapshot: snapshot,
      setCode: (code) => {
        store().setCode(scriptId, code);
        return snapshot();
      },
      setPorts: (ports) => {
        store().setPorts(scriptId, ports);
        return snapshot();
      },
      setMeta: (meta) => {
        if (meta.name !== undefined) { store().setName(scriptId, meta.name); }
        if (meta.description !== undefined) {
          store().setDescription(scriptId, meta.description);
        }
        if (meta.secrets !== undefined) {
          store().setSecrets(scriptId, meta.secrets);
        }
        if (meta.timeoutSeconds !== undefined) {
          store().setTimeoutSeconds(scriptId, meta.timeoutSeconds);
        }
        if (meta.palette !== undefined) {
          store().setPalette(scriptId, meta.palette);
        }
        return snapshot();
      },
      setTests: (tests) => {
        store().setTests(scriptId, tests);
        return snapshot();
      },
      run,
      test: async (): Promise<JsScriptTestReport> => {
        const flushed = await instance.flush();
        if (!flushed.ok) {
          throw new Error(jsScriptFlushFailedError("test", flushed.error));
        }
        const tests = requireEntry().document.tests;
        assertJsScriptTestsPresent(tests);
        store().setRunning(scriptId, true);
        try {
          const report = await gradeJsScriptTests(
            tests,
            (inputs, inputStreams) =>
              runJsScript(scriptId, inputs, inputStreams)
          );
          store().setLastTest(scriptId, report);
          return report;
        } finally {
          store().setRunning(scriptId, false);
        }
      }
    };
  }, [instance, scriptId]);

  useEffect(() => {
    if (enabled && scriptId) {
      return registerJsScriptAgentHandler(scriptId, handler);
    }
  }, [scriptId, handler, enabled]);
  return handler;
};
export default useJsScriptAgentBridge;
