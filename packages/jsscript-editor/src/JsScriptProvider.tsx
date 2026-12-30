import {
  createContext,
  createElement,
  useContext,
  type ReactElement,
  type ReactNode
} from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import {
  EMPTY_DOCUMENT_HISTORY_SUMMARY,
  type DocumentHistorySummary
} from "@nodetool-ai/protocol";
import {
  emptyJsScriptDocument,
  type JsScriptDocument,
  type JsScriptInstance,
  type JsScriptPort,
  type JsScriptRunOutcome,
  type JsScriptSaveStatus,
  type JsScriptStoreState,
  type JsScriptTestCase,
  type JsScriptTestReport
} from "./jsScriptTypes.js";

const InstanceContext = createContext<JsScriptInstance | null>(null);

export function JsScriptProvider({
  instance,
  children
}: {
  readonly instance: JsScriptInstance;
  readonly children?: ReactNode;
}): ReactElement {
  return createElement(InstanceContext.Provider, { value: instance }, children);
}

export function useJsScriptInstance(): JsScriptInstance {
  const instance = useContext(InstanceContext);
  if (!instance) {
    throw new Error("Mount the JS script in a JsScriptProvider.");
  }
  return instance;
}

export function useJsScriptStore<T>(
  selector: (state: JsScriptStoreState) => T
): T {
  return useStore(useJsScriptInstance().store, selector);
}

const EMPTY_DOCUMENT = emptyJsScriptDocument();
const EMPTY_PORTS: JsScriptPort[] = [];
const EMPTY_TESTS: JsScriptTestCase[] = [];

/** Reactive document for a script (the empty document before it loads). */
export const useJsScriptDocument = (id: string): JsScriptDocument =>
  useJsScriptStore((state) => state.scripts[id]?.document ?? EMPTY_DOCUMENT);

/** Reactive name — narrow, so typing in the body does not re-render the header. */
export const useJsScriptName = (id: string): string =>
  useJsScriptStore((state) => state.scripts[id]?.name ?? "");

/** Reactive body. */
export const useJsScriptCode = (id: string): string =>
  useJsScriptStore((state) => state.scripts[id]?.document.code ?? "");

/** Reactive declared ports (shallow-compared). */
export const useJsScriptPorts = (
  id: string
): { inputs: JsScriptPort[]; outputs: JsScriptPort[] } =>
  useJsScriptStore(
    useShallow((state) => ({
      inputs: state.scripts[id]?.document.inputs ?? EMPTY_PORTS,
      outputs: state.scripts[id]?.document.outputs ?? EMPTY_PORTS
    }))
  );

/** Reactive saved test cases. */
export const useJsScriptTests = (id: string): JsScriptTestCase[] =>
  useJsScriptStore((state) => state.scripts[id]?.document.tests ?? EMPTY_TESTS);

export const useJsScriptSaveStatus = (id: string): JsScriptSaveStatus =>
  useJsScriptStore((state) => state.saveStatus[id] ?? "saved");

export const useJsScriptLastRun = (id: string): JsScriptRunOutcome | null =>
  useJsScriptStore((state) => state.lastRun[id] ?? null);

export const useJsScriptLastTest = (id: string): JsScriptTestReport | null =>
  useJsScriptStore((state) => state.lastTest[id] ?? null);

export const useJsScriptRunning = (id: string): boolean =>
  useJsScriptStore((state) => state.running[id] === true);

export const useJsScriptLiveHistory = (id: string): DocumentHistorySummary =>
  useJsScriptStore(
    (state) => state.liveHistories[id] ?? EMPTY_DOCUMENT_HISTORY_SUMMARY
  );

export const useJsScriptLiveRevision = (id: string): number =>
  useJsScriptStore((state) => state.liveRevisions[id] ?? 0);
