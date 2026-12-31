import type { JsScriptOperation } from "@nodetool-ai/protocol";
import { isRecord, isString } from "@nodetool-ai/editor-kit/predicates";
import {
  emptyJsScriptDocument,
  type JsScriptDocument,
  type JsScriptEntry,
  type JsScriptLiveDocument,
  type JsScriptPort,
  type JsScriptTestCase
} from "./jsScriptTypes.js";

export function jsScriptEntryToLiveDocument(
  entry: JsScriptEntry
): JsScriptLiveDocument {
  return {
    ...entry.document,
    ...(entry.name.length > 0 && { name: entry.name })
  };
}

export function buildMinimalKeyedOps<T extends { name: string }>(
  prevItems: readonly T[],
  nextItems: readonly T[],
  makeRemove: (name: string) => JsScriptOperation,
  makeUpsert: (item: T, index: number) => JsScriptOperation
): JsScriptOperation[] {
  const ops: JsScriptOperation[] = [];
  const nextNames = new Set(nextItems.map((item) => item.name));
  const working: T[] = [];
  for (const prev of prevItems) {
    if (!nextNames.has(prev.name)) {
      ops.push(makeRemove(prev.name));
    } else {
      working.push(prev);
    }
  }
  for (let i = 0; i < nextItems.length; i += 1) {
    const target = nextItems[i]!;
    const existingIdx = working.findIndex((item) => item.name === target.name);
    if (existingIdx === -1) {
      ops.push(makeUpsert(target, i));
      working.splice(i, 0, target);
    } else if (
      existingIdx !== i ||
      JSON.stringify(working[existingIdx]) !== JSON.stringify(target)
    ) {
      ops.push(makeUpsert(target, i));
      working.splice(existingIdx, 1);
      working.splice(i, 0, target);
    }
  }
  return ops;
}

export function liveDocumentToJsScriptEntry(
  id: string,
  raw: JsScriptLiveDocument | Record<string, unknown>,
  current?: JsScriptEntry
): JsScriptEntry {
  const base = emptyJsScriptDocument();
  const nextDoc: JsScriptDocument = {
    schemaVersion: 1,
    description: isString(raw["description"])
      ? raw["description"]
      : (current?.document.description ?? base.description),
    code: isString(raw["code"])
      ? raw["code"]
      : (current?.document.code ?? base.code),
    inputs: Array.isArray(raw["inputs"])
      ? (raw["inputs"] as JsScriptPort[])
      : (current?.document.inputs ?? base.inputs),
    outputs: Array.isArray(raw["outputs"])
      ? (raw["outputs"] as JsScriptPort[])
      : (current?.document.outputs ?? base.outputs),
    secrets: Array.isArray(raw["secrets"])
      ? (raw["secrets"] as string[])
      : (current?.document.secrets ?? base.secrets),
    timeoutSeconds:
      typeof raw["timeoutSeconds"] === "number"
        ? raw["timeoutSeconds"]
        : (current?.document.timeoutSeconds ?? base.timeoutSeconds),
    tests: Array.isArray(raw["tests"])
      ? (raw["tests"] as JsScriptTestCase[])
      : (current?.document.tests ?? base.tests)
  };
  if (isRecord(raw["palette"]) && isString(raw["palette"]["category"])) {
    nextDoc.palette = { category: raw["palette"]["category"] };
  }
  const name = isString(raw["name"]) ? raw["name"] : "";
  return {
    id,
    name,
    document: nextDoc,
    updatedAt: Date.now()
  };
}
