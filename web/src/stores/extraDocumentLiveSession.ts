/**
 * Unified lazy-loaded `extras.wasm` optimistic live document session for the
 * Web UI covering all 6 Phase 5 document kinds:
 * `image_document` (`sketch`), `application`, `jsscript`, `game`, `model3d`,
 * and `text-document` (D2 §2–3, D5 §1–2, D7 Phase 5).
 *
 * Initial page load stays code-split: `@nodetool-ai/document-cores-wasm`
 * (`extras.wasm`) is only loaded via dynamic `import()` when a server-backed
 * extra document session starts.
 */
import type {
  ExtraCoreModule,
  ExtraDocumentHandle,
  ExtraDocumentKindInput
} from "@nodetool-ai/document-cores-wasm";
import {
  EMPTY_DOCUMENT_HISTORY_SUMMARY,
  documentConflictCodeSchema,
  documentTransitionTypeSchema,
  type ApplicationOperation,
  type DocumentChangeEvent,
  type DocumentCheckpointOutcome,
  type DocumentDelta,
  type DocumentHistorySummary,
  type DocumentOperation,
  type DocumentUiHintEvent,
  type DocumentUiHintType,
  type ExtraDocumentDelta,
  type GameOperation,
  type JsScriptDocumentDelta,
  type JsScriptOperation,
  type Model3dOperation,
  type SketchOperation,
  type TextDocumentOperation
} from "@nodetool-ai/protocol";
import {
  DocumentValidationError,
  OptimisticDocumentSession,
  type CrossUserUndoPrompt,
  type OptimisticApplyResult,
  type OptimisticConflictNotice,
  type OptimisticConfirmedDeltaResult,
  type OptimisticDocumentHandle,
  type OptimisticHandleApplyResult,
  type OptimisticInFlightSpec,
  type OptimisticSessionStateSnapshot,
  type OptimisticUndoRedoResult
} from "@nodetool-ai/document-services/optimistic";
import type { DocumentBackend } from "@nodetool-ai/document-services/backend";
import type { ResourceChangeUpdate } from "./ApiTypes";
import {
  createTrpcDocumentBackend,
  type DocumentsLiveTrpcClient,
  type TrpcErrorMapper
} from "./workflowLiveSession";
import { ensureLiveWebSocketConnection } from "./liveWebSocketConnection";
import { isRecord, isString } from "../utils/typePredicates";

const NT_DOC_STATUS_OK = 0;
const NT_DOC_STATUS_OUT_OF_MEMORY = 2;

export type ExtraLiveDocumentKind =
  | "image_document"
  | "application"
  | "jsscript"
  | "game"
  | "model3d"
  | "text-document";

export type ExtraLiveOperation =
  | SketchOperation
  | ApplicationOperation
  | JsScriptOperation
  | GameOperation
  | Model3dOperation
  | TextDocumentOperation;

export function normalizeExtraLiveKind(
  kind: ExtraDocumentKindInput | "imagedocument"
): ExtraLiveDocumentKind {
  if (kind === "sketch" || kind === "imagedocument") {
    return "image_document";
  }
  return kind;
}

const extraEditingInstances = new Map<string, string>();

function extraEditingInstanceFor(
  kind: ExtraLiveDocumentKind,
  documentId: string
): string {
  const key = `${kind}:${documentId}`;
  let instance = extraEditingInstances.get(key);
  if (instance === undefined) {
    instance = crypto.randomUUID().replace(/-/g, "");
    extraEditingInstances.set(key, instance);
  }
  return instance;
}

// ── Lazy Code-Split WASM Loader ─────────────────────────────────────────────

let cachedExtraWasmPromise: Promise<ExtraCoreModule> | null = null;

/**
 * Dynamically imports `@nodetool-ai/document-cores-wasm` and instantiates the
 * code-split `extras.wasm` module once per page.
 */
export async function loadExtraWasmModule(): Promise<ExtraCoreModule> {
  if (!cachedExtraWasmPromise) {
    const promise = import("@nodetool-ai/document-cores-wasm").then((mod) =>
      mod.loadExtraWasmCore()
    );
    promise.catch(() => {
      if (cachedExtraWasmPromise === promise) {
        cachedExtraWasmPromise = null;
      }
    });
    cachedExtraWasmPromise = promise;
  }
  return cachedExtraWasmPromise;
}

// ── Model3D Envelope Helpers ────────────────────────────────────────────────

export function isModel3dAssetEnvelope(
  doc: unknown
): doc is Record<string, unknown> {
  return (
    isRecord(doc) &&
    ("scene" in doc || "content_type" in doc || "workspace_path" in doc)
  );
}

function unwrapModel3dDoc(
  doc: unknown
): { scene: Record<string, unknown>; envelope: Record<string, unknown> | null } {
  if (isModel3dAssetEnvelope(doc)) {
    const metadata = isRecord(doc["metadata"]) ? doc["metadata"] : null;
    const scene = isRecord(doc["scene"])
      ? doc["scene"]
      : metadata && isRecord(metadata["scene"])
        ? metadata["scene"]
        : metadata && isRecord(metadata["model3d_scene"])
          ? metadata["model3d_scene"]
          : { version: 1, objects: [], selectedTarget: null };
    return { scene, envelope: doc };
  }
  return {
    scene: isRecord(doc) ? doc : { version: 1, objects: [], selectedTarget: null },
    envelope: null
  };
}

// ── JS Script Minimal Code Patch & 3-Way Line Merge ─────────────────────────

export interface CodeRangePatch {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly insertText: string;
}

/**
 * Computes the minimal single-range UTF-16 splice transforming `prevCode` into
 * `nextCode`, without splitting surrogate pairs. Returns `null` when equal.
 */
export function computeMinimalCodeRangePatch(
  prevCode: string,
  nextCode: string
): CodeRangePatch | null {
  if (prevCode === nextCode) {
    return null;
  }
  const minLen = Math.min(prevCode.length, nextCode.length);
  let prefix = 0;
  while (
    prefix < minLen &&
    prevCode.charCodeAt(prefix) === nextCode.charCodeAt(prefix)
  ) {
    prefix += 1;
  }
  if (prefix > 0 && prefix < minLen) {
    const prevUnit = prevCode.charCodeAt(prefix - 1);
    if (prevUnit >= 0xd800 && prevUnit <= 0xdbff) {
      prefix -= 1;
    }
  }
  let prevEnd = prevCode.length;
  let nextEnd = nextCode.length;
  while (
    prevEnd > prefix &&
    nextEnd > prefix &&
    prevCode.charCodeAt(prevEnd - 1) === nextCode.charCodeAt(nextEnd - 1)
  ) {
    prevEnd -= 1;
    nextEnd -= 1;
  }
  if (prevEnd > prefix && prevEnd < prevCode.length) {
    const unit = prevCode.charCodeAt(prevEnd);
    if (unit >= 0xdc00 && unit <= 0xdfff) {
      prevEnd += 1;
      nextEnd += 1;
    }
  }
  return {
    startOffset: prefix,
    endOffset: prevEnd,
    insertText: nextCode.slice(prefix, nextEnd)
  };
}

function applyCodeRangePatch(code: string, patch: CodeRangePatch): string {
  const start = Math.max(0, Math.min(code.length, patch.startOffset));
  const end = Math.max(start, Math.min(code.length, patch.endOffset));
  return code.slice(0, start) + patch.insertText + code.slice(end);
}

interface LineHunk {
  readonly start: number;
  readonly end: number;
  readonly replacement: readonly string[];
}

function splitLinesPreservingNewlines(text: string): string[] {
  if (text.length === 0) {
    return [];
  }
  const lines: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      lines.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) {
    lines.push(text.slice(start));
  }
  return lines;
}

function computeLineHunk(
  baseLines: readonly string[],
  otherLines: readonly string[]
): LineHunk | null {
  let prefix = 0;
  const minLen = Math.min(baseLines.length, otherLines.length);
  while (prefix < minLen && baseLines[prefix] === otherLines[prefix]) {
    prefix += 1;
  }
  let baseEnd = baseLines.length;
  let otherEnd = otherLines.length;
  while (
    baseEnd > prefix &&
    otherEnd > prefix &&
    baseLines[baseEnd - 1] === otherLines[otherEnd - 1]
  ) {
    baseEnd -= 1;
    otherEnd -= 1;
  }
  if (prefix === baseEnd && prefix === otherEnd) {
    return null;
  }
  return {
    start: prefix,
    end: baseEnd,
    replacement: otherLines.slice(prefix, otherEnd)
  };
}

function computeLineHunks(
  baseLines: readonly string[],
  otherLines: readonly string[]
): LineHunk[] {
  // Fast common prefix/suffix trim before LCS for small changed spans.
  const minLen = Math.min(baseLines.length, otherLines.length);
  let prefix = 0;
  while (prefix < minLen && baseLines[prefix] === otherLines[prefix]) {
    prefix += 1;
  }
  let baseEnd = baseLines.length;
  let otherEnd = otherLines.length;
  while (
    baseEnd > prefix &&
    otherEnd > prefix &&
    baseLines[baseEnd - 1] === otherLines[otherEnd - 1]
  ) {
    baseEnd -= 1;
    otherEnd -= 1;
  }
  if (prefix === baseEnd && prefix === otherEnd) {
    return [];
  }
  const bLen = baseEnd - prefix;
  const oLen = otherEnd - prefix;
  // Cap DP size for huge diffs; fall back to single coarse hunk.
  if (bLen * oLen > 40_000) {
    const single = computeLineHunk(baseLines, otherLines);
    return single ? [single] : [];
  }
  const dp: Uint32Array[] = Array.from(
    { length: bLen + 1 },
    () => new Uint32Array(oLen + 1)
  );
  for (let i = bLen - 1; i >= 0; i -= 1) {
    const row = dp[i]!;
    const nextRow = dp[i + 1]!;
    const bLine = baseLines[prefix + i]!;
    for (let j = oLen - 1; j >= 0; j -= 1) {
      if (bLine === otherLines[prefix + j]!) {
        row[j] = nextRow[j + 1]! + 1;
      } else {
        const down = nextRow[j]!;
        const right = row[j + 1]!;
        row[j] = down >= right ? down : right;
      }
    }
  }
  const hunks: LineHunk[] = [];
  let i = 0;
  let j = 0;
  let hunkStart: number | null = null;
  let hunkRepStart = 0;
  while (i < bLen || j < oLen) {
    if (
      i < bLen &&
      j < oLen &&
      baseLines[prefix + i] === otherLines[prefix + j]
    ) {
      if (hunkStart !== null) {
        hunks.push({
          start: prefix + hunkStart,
          end: prefix + i,
          replacement: otherLines.slice(prefix + hunkRepStart, prefix + j)
        });
        hunkStart = null;
      }
      i += 1;
      j += 1;
    } else {
      if (hunkStart === null) {
        hunkStart = i;
        hunkRepStart = j;
      }
      if (i < bLen && (j >= oLen || dp[i + 1]![j]! >= dp[i]![j + 1]!)) {
        i += 1;
      } else {
        j += 1;
      }
    }
  }
  if (hunkStart !== null) {
    hunks.push({
      start: prefix + hunkStart,
      end: prefix + i,
      replacement: otherLines.slice(prefix + hunkRepStart, prefix + j)
    });
  }
  return hunks;
}

/**
 * 3-way line-based merge for JS script source edits.
 * Returns `{ ok: true, merged }` for disjoint changes and `{ ok: false }` when
 * remote and local modified overlapping lines.
 */
export function mergeCodeThreeWay(
  baseCode: string,
  localCode: string,
  remoteCode: string
): { readonly ok: true; readonly merged: string } | { readonly ok: false } {
  if (remoteCode === baseCode || localCode === remoteCode) {
    return { ok: true, merged: localCode };
  }
  if (localCode === baseCode) {
    return { ok: true, merged: remoteCode };
  }
  const baseLines = splitLinesPreservingNewlines(baseCode);
  const localLines = splitLinesPreservingNewlines(localCode);
  const remoteLines = splitLinesPreservingNewlines(remoteCode);
  const localHunks = computeLineHunks(baseLines, localLines);
  const remoteHunks = computeLineHunks(baseLines, remoteLines);

  const merged: string[] = [];
  let cursor = 0;
  let li = 0;
  let ri = 0;
  while (li < localHunks.length || ri < remoteHunks.length) {
    const lh = localHunks[li];
    const rh = remoteHunks[ri];
    if (lh && rh) {
      const disjointLocalFirst =
        lh.end < rh.start || (lh.end === rh.start && lh.start < rh.start);
      const disjointRemoteFirst =
        rh.end < lh.start || (rh.end === lh.start && rh.start < lh.start);
      if (disjointLocalFirst) {
        merged.push(...baseLines.slice(cursor, lh.start), ...lh.replacement);
        cursor = lh.end;
        li += 1;
        continue;
      }
      if (disjointRemoteFirst) {
        merged.push(...baseLines.slice(cursor, rh.start), ...rh.replacement);
        cursor = rh.end;
        ri += 1;
        continue;
      }
      // Same span & identical replacement is not a conflict.
      if (
        lh.start === rh.start &&
        lh.end === rh.end &&
        lh.replacement.length === rh.replacement.length &&
        lh.replacement.every((line, idx) => line === rh.replacement[idx])
      ) {
        merged.push(...baseLines.slice(cursor, lh.start), ...lh.replacement);
        cursor = lh.end;
        li += 1;
        ri += 1;
        continue;
      }
      return { ok: false };
    }
    const only = lh ?? rh!;
    merged.push(...baseLines.slice(cursor, only.start), ...only.replacement);
    cursor = only.end;
    if (lh) li += 1;
    else ri += 1;
  }
  merged.push(...baseLines.slice(cursor));
  return { ok: true, merged: merged.join("") };
}

function diffAssetBindingsMap(
  prevVal: unknown,
  nextVal: unknown
): { removed?: string[]; upserted?: Record<string, unknown> } | undefined {
  const prevObj = isRecord(prevVal) ? prevVal : {};
  const nextObj = isRecord(nextVal) ? nextVal : {};
  const upserted: Record<string, unknown> = {};
  const removed: string[] = [];
  for (const [k, v] of Object.entries(nextObj)) {
    if (v === undefined) continue;
    if (!(k in prevObj) || stableJson(prevObj[k]) !== stableJson(v)) {
      upserted[k] = v;
    }
  }
  for (const k of Object.keys(prevObj)) {
    if (!(k in nextObj) || nextObj[k] === undefined) {
      removed.push(k);
    }
  }
  if (Object.keys(upserted).length === 0 && removed.length === 0) {
    return undefined;
  }
  return {
    ...(removed.length > 0 && { removed }),
    ...(Object.keys(upserted).length > 0 && { upserted })
  };
}

function computeJsScriptArrayOrderAfterOp(
  doc: Record<string, unknown>,
  field: "inputs" | "outputs" | "tests",
  items: readonly { op: string; item: Record<string, unknown>; index?: number; removeName?: string }[]
): string[] | undefined {
  const rawArr = Array.isArray(doc[field]) ? doc[field].filter(isRecord) : [];
  const names: string[] = [];
  for (const entry of rawArr) {
    if (isString(entry["name"])) {
      names.push(entry["name"]);
    }
  }
  for (const change of items) {
    if (change.op === "remove" && isString(change.removeName)) {
      const idx = names.indexOf(change.removeName);
      if (idx !== -1) names.splice(idx, 1);
    } else if (change.op === "upsert" && isString(change.item["name"])) {
      const name = change.item["name"];
      const existing = names.indexOf(name);
      if (typeof change.index === "number" && Number.isInteger(change.index) && change.index >= 0) {
        if (existing !== -1) names.splice(existing, 1);
        const clamped = Math.min(change.index, names.length);
        names.splice(clamped, 0, name);
      } else if (existing === -1) {
        names.push(name);
      }
    }
  }
  return names;
}

function jsScriptOpsHaveOrderChanges(
  ops: readonly DocumentOperation[]
): boolean {
  return ops.some(
    (op) =>
      op.op === "upsertInputPort" ||
      op.op === "upsertOutputPort" ||
      op.op === "upsertTestCase" ||
      op.op === "replaceJsScript"
  );
}

function enrichJsScriptDeltaWithOrder(
  baseDoc: Record<string, unknown>,
  ops: readonly DocumentOperation[],
  delta: DocumentDelta
): DocumentDelta {
  if (delta.kind !== "jsscript") {
    return delta;
  }
  const d = delta as unknown as Record<string, unknown>;
  let nextDelta: Record<string, unknown> = d;
  const fields = ["inputs", "outputs", "tests"] as const;
  for (const field of fields) {
    const existingField = isRecord(d[field]) ? d[field] : null;
    if (existingField && Array.isArray(existingField["order"])) {
      continue;
    }
    const changes: Array<{
      op: string;
      item: Record<string, unknown>;
      index?: number;
      removeName?: string;
    }> = [];
    let replacedOrder: string[] | undefined;
    for (const op of ops) {
      const rec = op as Record<string, unknown>;
      if (op.op === "replaceJsScript" && isRecord(rec["document"])) {
        const repDoc = rec["document"];
        const repArr = Array.isArray(repDoc[field])
          ? repDoc[field].filter(isRecord)
          : [];
        replacedOrder = repArr
          .map((item) => item["name"])
          .filter(isString);
        changes.length = 0;
        continue;
      }
      const opIndex = typeof rec["index"] === "number" ? rec["index"] : undefined;
      if (field === "inputs" && op.op === "removeInputPort" && isString(rec["name"])) {
        changes.push({ op: "remove", item: {}, removeName: rec["name"] });
      } else if (field === "inputs" && op.op === "upsertInputPort" && isRecord(rec["port"])) {
        changes.push({ op: "upsert", item: rec["port"], index: opIndex });
      } else if (field === "outputs" && op.op === "removeOutputPort" && isString(rec["name"])) {
        changes.push({ op: "remove", item: {}, removeName: rec["name"] });
      } else if (field === "outputs" && op.op === "upsertOutputPort" && isRecord(rec["port"])) {
        changes.push({ op: "upsert", item: rec["port"], index: opIndex });
      } else if (field === "tests" && op.op === "removeTestCase" && isString(rec["name"])) {
        changes.push({ op: "remove", item: {}, removeName: rec["name"] });
      } else if (field === "tests" && op.op === "upsertTestCase" && isRecord(rec["test"])) {
        changes.push({ op: "upsert", item: rec["test"], index: opIndex });
      }
    }
    if (changes.length === 0 && replacedOrder === undefined) {
      continue;
    }
    const order =
      replacedOrder ??
      computeJsScriptArrayOrderAfterOp(baseDoc, field, changes);
    if (!order) {
      continue;
    }
    if (nextDelta === d) {
      nextDelta = { ...d };
    }
    nextDelta[field] = {
      ...(existingField ?? {}),
      order
    };
  }
  return nextDelta as DocumentDelta;
}

// ── Core Result & Delta Diff Helpers ────────────────────────────────────────

function parseJsonRecord(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function extractIdMap(
  raw: unknown
): Readonly<Record<string, string>> | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const out: Record<string, string> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (isString(value)) {
      out[key] = value;
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

function parseCoreError(
  kind: ExtraLiveDocumentKind,
  status: number,
  envelope: Record<string, unknown> | null
): Extract<OptimisticHandleApplyResult, { ok: false }> {
  const errObj =
    envelope && isRecord(envelope["error"]) ? envelope["error"] : null;
  const rawCode =
    errObj && isString(errObj["code"]) && errObj["code"].length > 0
      ? errObj["code"]
      : status === NT_DOC_STATUS_OUT_OF_MEMORY
        ? "out_of_memory"
        : "validation";
  const message =
    errObj && isString(errObj["message"]) && errObj["message"].length > 0
      ? errObj["message"]
      : `Extra ${kind} core call failed with status ${status} (${rawCode})`;
  const failedIndex =
    errObj &&
    typeof errObj["failedIndex"] === "number" &&
    Number.isInteger(errObj["failedIndex"])
      ? errObj["failedIndex"]
      : undefined;
  const parsedConflict = documentConflictCodeSchema.safeParse(rawCode);
  return {
    ok: false,
    code: parsedConflict.success ? parsedConflict.data : "validation",
    message,
    ...(failedIndex !== undefined && { failedIndex })
  };
}

function stableJson(value: unknown): string {
  return JSON.stringify(value);
}

function diffKeyedArray(
  prevArr: unknown,
  nextArr: unknown,
  keyField: "id" | "name" | "layerId",
  includeOrder = false
):
  | { removed?: string[]; upserted?: Record<string, unknown>[]; order?: string[] }
  | undefined {
  const prevItems = Array.isArray(prevArr) ? prevArr.filter(isRecord) : [];
  const nextItems = Array.isArray(nextArr) ? nextArr.filter(isRecord) : [];
  const prevByKey = new Map<string, string>();
  const prevOrder: string[] = [];
  for (const item of prevItems) {
    const key = item[keyField];
    if (isString(key)) {
      prevByKey.set(key, stableJson(item));
      prevOrder.push(key);
    }
  }
  const nextKeys = new Set<string>();
  const nextOrder: string[] = [];
  const upserted: Record<string, unknown>[] = [];
  for (const item of nextItems) {
    const key = item[keyField];
    if (!isString(key)) continue;
    nextKeys.add(key);
    nextOrder.push(key);
    if (prevByKey.get(key) !== stableJson(item)) {
      upserted.push(item);
    }
  }
  const removed = prevOrder.filter((k) => !nextKeys.has(k));
  const orderChanged =
    includeOrder &&
    (prevOrder.length !== nextOrder.length ||
      prevOrder.some((k, i) => k !== nextOrder[i]));
  if (removed.length === 0 && upserted.length === 0 && !orderChanged) {
    return undefined;
  }
  return {
    ...(removed.length > 0 && { removed }),
    ...(upserted.length > 0 && { upserted }),
    ...(orderChanged && { order: nextOrder })
  };
}

function diffMetaKeys(
  prevObj: Record<string, unknown>,
  nextObj: Record<string, unknown>,
  skipKeys: ReadonlySet<string>
): { set: Record<string, unknown>; unset: string[] } | undefined {
  const set: Record<string, unknown> = {};
  const unset: string[] = [];
  for (const [k, v] of Object.entries(nextObj)) {
    if (skipKeys.has(k) || v === undefined) continue;
    if (!(k in prevObj) || stableJson(prevObj[k]) !== stableJson(v)) {
      set[k] = v;
    }
  }
  for (const k of Object.keys(prevObj)) {
    if (skipKeys.has(k)) continue;
    if (!(k in nextObj) || nextObj[k] === undefined) {
      unset.push(k);
    }
  }
  if (Object.keys(set).length === 0 && unset.length === 0) {
    return undefined;
  }
  return { set, unset };
}

function extractTextFromDoc(doc: unknown): string {
  if (isString(doc)) return doc;
  if (isRecord(doc)) {
    if (isString(doc["text"])) return doc["text"];
    if (isString(doc["content"])) return doc["content"];
  }
  return "";
}

/**
 * Computes a minimal extra-kind delta between two snapshots for `finishReplay()`
 * after a remote rebase or conflict drop.
 */
export function diffExtraDocuments(
  kind: ExtraLiveDocumentKind,
  prevDoc: unknown,
  nextDoc: unknown,
  core: ExtraCoreModule
): ExtraDocumentDelta | undefined {
  if (stableJson(prevDoc) === stableJson(nextDoc)) {
    return undefined;
  }
  const prevObj = isRecord(prevDoc) ? prevDoc : {};
  const nextObj = isRecord(nextDoc) ? nextDoc : {};

  switch (kind) {
    case "text-document": {
      const prevText = extractTextFromDoc(prevDoc);
      const nextText = extractTextFromDoc(nextDoc);
      const diffRes = core.computeUnifiedDiff(prevText, nextText, 3);
      const env = parseJsonRecord(diffRes.json);
      const unifiedDiff =
        env && isString(env["unifiedDiff"]) ? env["unifiedDiff"] : undefined;
      return {
        kind: "text-document",
        ...(unifiedDiff !== undefined && { unifiedDiff }),
        byteLength: new TextEncoder().encode(nextText).byteLength
      };
    }
    case "jsscript": {
      const prevCode = isString(prevObj["code"]) ? prevObj["code"] : "";
      const nextCode = isString(nextObj["code"]) ? nextObj["code"] : "";
      let codeDelta: Record<string, unknown> | undefined;
      if (prevCode !== nextCode) {
        const diffRes = core.computeUnifiedDiff(prevCode, nextCode, 3);
        const env = parseJsonRecord(diffRes.json);
        codeDelta = {
          replaced: true,
          code: nextCode,
          ...(env &&
            isString(env["unifiedDiff"]) && { unifiedDiff: env["unifiedDiff"] }),
          byteLength: new TextEncoder().encode(nextCode).byteLength
        };
      }
      const inputs = diffKeyedArray(
        prevObj["inputs"],
        nextObj["inputs"],
        "name",
        true
      );
      const outputs = diffKeyedArray(
        prevObj["outputs"],
        nextObj["outputs"],
        "name",
        true
      );
      const tests = diffKeyedArray(
        prevObj["tests"],
        nextObj["tests"],
        "name",
        true
      );
      const meta = diffMetaKeys(
        prevObj,
        nextObj,
        new Set(["code", "inputs", "outputs", "tests"])
      );
      return {
        kind: "jsscript",
        ...(codeDelta && { code: codeDelta }),
        ...(inputs && { inputs }),
        ...(outputs && { outputs }),
        ...(tests && { tests }),
        ...(meta && { meta })
      } as JsScriptDocumentDelta;
    }
    case "image_document": {
      const prevRoot = isRecord(prevObj["sketch"]) ? prevObj["sketch"] : prevObj;
      const nextRoot = isRecord(nextObj["sketch"]) ? nextObj["sketch"] : nextObj;
      const layers = diffKeyedArray(
        prevRoot["layers"],
        nextRoot["layers"],
        "id",
        true
      );
      const bindings = diffKeyedArray(
        prevObj["layerBindings"],
        nextObj["layerBindings"],
        "layerId"
      );
      const canvasChanged =
        isRecord(nextRoot["canvas"]) &&
        stableJson(prevRoot["canvas"]) !== stableJson(nextRoot["canvas"]);
      const meta = diffMetaKeys(
        prevRoot,
        nextRoot,
        new Set(["layers", "canvas", "layerBindings"])
      );
      return {
        kind: "image_document",
        ...(layers && { layers }),
        ...(bindings && { bindings }),
        ...(canvasChanged && { canvas: nextRoot["canvas"] }),
        ...(meta && { meta })
      } as ExtraDocumentDelta;
    }
    case "application": {
      const operations = diffKeyedArray(
        prevObj["operations"],
        nextObj["operations"],
        "id"
      );
      const variables = diffKeyedArray(
        prevObj["variables"],
        nextObj["variables"],
        "id"
      );
      const resources = diffKeyedArray(
        prevObj["resources"],
        nextObj["resources"],
        "id"
      );
      const uiChanged =
        isRecord(nextObj["ui"]) &&
        stableJson(prevObj["ui"]) !== stableJson(nextObj["ui"]);
      const meta = diffMetaKeys(
        prevObj,
        nextObj,
        new Set(["operations", "variables", "resources", "ui"])
      );
      return {
        kind: "application",
        ...(operations && { operations }),
        ...(variables && { variables }),
        ...(resources && { resources }),
        ...(uiChanged && { ui: { replaced: true, ui: nextObj["ui"] } }),
        ...(meta && { meta })
      } as ExtraDocumentDelta;
    }
    case "game": {
      const scenes = diffKeyedArray(
        prevObj["scenes"],
        nextObj["scenes"],
        "id",
        true
      );
      const assets = diffAssetBindingsMap(prevObj["assets"], nextObj["assets"]);
      const meta = diffMetaKeys(prevObj, nextObj, new Set(["scenes", "assets"]));
      return {
        kind: "game",
        ...(scenes && { scenes }),
        ...(assets && { assets }),
        ...(meta && { meta })
      } as ExtraDocumentDelta;
    }
    case "model3d": {
      const prevRoot = unwrapModel3dDoc(prevDoc).scene;
      const nextRoot = unwrapModel3dDoc(nextDoc).scene;
      const objects = diffKeyedArray(
        prevRoot["objects"],
        nextRoot["objects"],
        "id"
      );
      const selChanged =
        stableJson(prevRoot["selectedTarget"]) !==
        stableJson(nextRoot["selectedTarget"]);
      const meta = diffMetaKeys(
        prevRoot,
        nextRoot,
        new Set(["objects", "selectedTarget"])
      );
      return {
        kind: "model3d",
        ...(objects && { objects }),
        ...(selChanged && {
          selectedTarget: isString(nextRoot["selectedTarget"])
            ? nextRoot["selectedTarget"]
            : null
        }),
        ...(meta && { meta })
      } as ExtraDocumentDelta;
    }
  }
}

// ── WASM OptimisticDocumentHandle Adapter ───────────────────────────────────

/**
 * `OptimisticDocumentHandle<TDoc>` backed by two `ExtraDocumentHandle`
 * instances in WASM linear memory (`confirmedHandle` and `optimisticHandle`).
 */
export class WasmExtraOptimisticHandle<TDoc = Record<string, unknown>>
  implements OptimisticDocumentHandle<TDoc>
{
  readonly kind: ExtraLiveDocumentKind;
  private readonly core: ExtraCoreModule;
  private confirmedHandle: ExtraDocumentHandle;
  private optimisticHandle: ExtraDocumentHandle;
  private confirmedModel3dEnvelope: Record<string, unknown> | null = null;
  private optimisticModel3dEnvelope: Record<string, unknown> | null = null;
  private replayPrevDoc: TDoc | null = null;
  private pendingResetPrevDoc: TDoc | null = null;
  private _disposed = false;

  constructor(
    kind: ExtraLiveDocumentKind,
    core: ExtraCoreModule,
    initialDocument: TDoc
  ) {
    this.kind = kind;
    this.core = core;
    const { coreJson, envelope } = this.unwrapForCore(initialDocument);
    this.confirmedModel3dEnvelope = envelope;
    this.optimisticModel3dEnvelope = envelope;
    this.confirmedHandle = core.createExtraHandle(kind, coreJson);
    try {
      this.optimisticHandle = core.createExtraHandle(kind, coreJson);
    } catch (error) {
      this.confirmedHandle.dispose();
      throw error;
    }
  }

  private unwrapForCore(doc: TDoc): {
    coreJson: string;
    envelope: Record<string, unknown> | null;
  } {
    if (this.kind === "model3d" && isModel3dAssetEnvelope(doc)) {
      const { scene, envelope } = unwrapModel3dDoc(doc);
      return { coreJson: JSON.stringify(scene), envelope };
    }
    return { coreJson: JSON.stringify(doc), envelope: null };
  }

  private readRawSnapshot(handle: ExtraDocumentHandle): Record<string, unknown> {
    const res = handle.getSnapshot(0);
    const envelope = parseJsonRecord(res.json);
    if (
      res.status !== NT_DOC_STATUS_OK ||
      !envelope ||
      envelope["ok"] !== true
    ) {
      throw new Error(
        `Failed to read ${this.kind} snapshot from WASM: ${res.json}`
      );
    }
    if (isString(envelope["snapshot"])) {
      const parsed = parseJsonRecord(envelope["snapshot"]);
      if (parsed) {
        return parsed;
      }
    }
    if (isRecord(envelope["document"])) {
      return envelope["document"];
    }
    throw new Error(
      `Failed to read ${this.kind} snapshot from WASM: ${res.json}`
    );
  }

  get disposed(): boolean {
    return this._disposed;
  }

  private readSnapshot(
    handle: ExtraDocumentHandle,
    model3dEnvelope: Record<string, unknown> | null
  ): TDoc {
    const raw = this.readRawSnapshot(handle);
    if (this.kind === "model3d" && model3dEnvelope !== null) {
      return { ...model3dEnvelope, scene: raw } as unknown as TDoc;
    }
    return raw as unknown as TDoc;
  }

  getConfirmedDoc(): TDoc {
    this.assertNotDisposed();
    return this.readSnapshot(
      this.confirmedHandle,
      this.confirmedModel3dEnvelope
    );
  }

  getOptimisticDoc(): TDoc {
    this.assertNotDisposed();
    return this.readSnapshot(
      this.optimisticHandle,
      this.optimisticModel3dEnvelope
    );
  }

  resetConfirmed(doc: TDoc): void {
    this.assertNotDisposed();
    if (this.pendingResetPrevDoc === null) {
      this.pendingResetPrevDoc = this.readSnapshot(
        this.optimisticHandle,
        this.optimisticModel3dEnvelope
      );
    }
    let effectiveDoc = doc;
    if (this.kind === "jsscript" && isRecord(doc)) {
      const prevDoc = this.readRawSnapshot(this.confirmedHandle);
      if (
        !("name" in doc) &&
        isString(prevDoc["name"]) &&
        prevDoc["name"].length > 0
      ) {
        effectiveDoc = { ...doc, name: prevDoc["name"] } as TDoc;
      }
    }
    const { coreJson, envelope } = this.unwrapForCore(effectiveDoc);
    const nextConfirmed = this.core.createExtraHandle(this.kind, coreJson);
    let nextOptimistic: ExtraDocumentHandle;
    try {
      nextOptimistic = this.core.createExtraHandle(this.kind, coreJson);
    } catch (error) {
      nextConfirmed.dispose();
      throw error;
    }
    this.confirmedHandle.dispose();
    this.optimisticHandle.dispose();
    this.confirmedHandle = nextConfirmed;
    this.optimisticHandle = nextOptimistic;
    this.confirmedModel3dEnvelope = envelope;
    this.optimisticModel3dEnvelope = envelope;
  }

  private applyJsScriptOrderToConfirmed(delta: DocumentDelta): void {
    if (this.kind !== "jsscript" || delta.kind !== "jsscript") {
      return;
    }
    const d = delta as Record<string, unknown>;
    const fields = ["inputs", "outputs", "tests"] as const;
    let needsReplace = false;
    let nextDoc: Record<string, unknown> | null = null;
    for (const field of fields) {
      const section = isRecord(d[field]) ? d[field] : null;
      const order = section && Array.isArray(section["order"])
        ? section["order"].filter(isString)
        : null;
      if (!order) {
        continue;
      }
      if (!nextDoc) {
        nextDoc = { ...this.readRawSnapshot(this.confirmedHandle) };
      }
      const existing = Array.isArray(nextDoc[field])
        ? nextDoc[field].filter(isRecord)
        : [];
      const byName = new Map<string, Record<string, unknown>>();
      for (const item of existing) {
        if (isString(item["name"])) {
          byName.set(item["name"], item);
        }
      }
      const reordered: Record<string, unknown>[] = [];
      const placed = new Set<string>();
      for (const name of order) {
        const item = byName.get(name);
        if (item) {
          reordered.push(item);
          placed.add(name);
        }
      }
      for (const item of existing) {
        if (isString(item["name"]) && !placed.has(item["name"])) {
          reordered.push(item);
        }
      }
      const currentOrder = existing.map((item) => item["name"]).filter(isString);
      const changed =
        currentOrder.length !== reordered.length ||
        reordered.some((item, idx) => item["name"] !== currentOrder[idx]);
      if (changed) {
        nextDoc[field] = reordered;
        needsReplace = true;
      }
    }
    if (needsReplace && nextDoc) {
      const nextConfirmed = this.core.createExtraHandle(
        this.kind,
        JSON.stringify(nextDoc)
      );
      this.confirmedHandle.dispose();
      this.confirmedHandle = nextConfirmed;
    }
  }

  applyConfirmedDelta(delta: DocumentDelta): OptimisticConfirmedDeltaResult {
    this.assertNotDisposed();
    const res = this.confirmedHandle.applyDelta(JSON.stringify(delta));
    const envelope = parseJsonRecord(res.json);
    if (
      res.status !== NT_DOC_STATUS_OK ||
      !envelope ||
      envelope["ok"] !== true
    ) {
      throw new Error(
        `Failed to apply confirmed ${this.kind} delta: ${res.json}`
      );
    }
    this.applyJsScriptOrderToConfirmed(delta);
    const inverseDelta = isRecord(envelope["inverseDelta"])
      ? (envelope["inverseDelta"] as DocumentDelta)
      : undefined;
    return { ...(inverseDelta !== undefined && { inverseDelta }) };
  }

  promotePostInFlightToConfirmed(
    spec: OptimisticInFlightSpec
  ): OptimisticConfirmedDeltaResult {
    this.assertNotDisposed();
    const preferIndexedOps =
      this.kind === "jsscript" &&
      ((spec.kind === "op" && spec.op && jsScriptOpsHaveOrderChanges([spec.op])) ||
        (spec.kind === "batch" && spec.ops && jsScriptOpsHaveOrderChanges(spec.ops)));
    if (!preferIndexedOps && spec.deltas && spec.deltas.length > 0) {
      let lastInverse: DocumentDelta | undefined;
      for (const delta of spec.deltas) {
        const res = this.applyConfirmedDelta(delta);
        if (res.inverseDelta) {
          lastInverse = res.inverseDelta;
        }
      }
      return { ...(lastInverse !== undefined && { inverseDelta: lastInverse }) };
    }
    if (spec.kind === "op" && spec.op && spec.idSeed) {
      const res = this.confirmedHandle.applyOp(
        JSON.stringify(spec.op),
        spec.idSeed,
        0
      );
      const envelope = parseJsonRecord(res.json);
      if (
        res.status === NT_DOC_STATUS_OK &&
        envelope &&
        envelope["ok"] === true
      ) {
        const inverseDelta = isRecord(envelope["inverseDelta"])
          ? (envelope["inverseDelta"] as DocumentDelta)
          : undefined;
        return {
          ...(inverseDelta !== undefined && { inverseDelta })
        };
      }
    } else if (spec.kind === "batch" && spec.ops && spec.idSeed) {
      const res = this.confirmedHandle.applyBatch(
        JSON.stringify(spec.ops),
        spec.idSeed
      );
      const envelope = parseJsonRecord(res.json);
      if (
        res.status === NT_DOC_STATUS_OK &&
        envelope &&
        envelope["ok"] === true
      ) {
        const inverseDelta = isRecord(envelope["inverseDelta"])
          ? (envelope["inverseDelta"] as DocumentDelta)
          : undefined;
        return {
          ...(inverseDelta !== undefined && { inverseDelta })
        };
      }
    }
    if (spec.deltas && spec.deltas.length > 0) {
      let lastInverse: DocumentDelta | undefined;
      for (const delta of spec.deltas) {
        const res = this.applyConfirmedDelta(delta);
        if (res.inverseDelta) {
          lastInverse = res.inverseDelta;
        }
      }
      return { ...(lastInverse !== undefined && { inverseDelta: lastInverse }) };
    }
    return {};
  }

  applyOptimisticMutation(args: {
    readonly kind: "op" | "batch";
    readonly op?: DocumentOperation;
    readonly ops?: readonly DocumentOperation[];
    readonly idSeed: string;
  }): OptimisticHandleApplyResult {
    this.assertNotDisposed();
    const res =
      args.kind === "op"
        ? this.optimisticHandle.applyOp(
            JSON.stringify(args.op),
            args.idSeed,
            0
          )
        : this.optimisticHandle.applyBatch(
            JSON.stringify(args.ops ?? []),
            args.idSeed
          );
    const envelope = parseJsonRecord(res.json);
    if (
      res.status !== NT_DOC_STATUS_OK ||
      !envelope ||
      envelope["ok"] !== true
    ) {
      return parseCoreError(this.kind, res.status, envelope);
    }
    const delta = isRecord(envelope["delta"])
      ? (envelope["delta"] as DocumentDelta)
      : undefined;
    const inverseDelta = isRecord(envelope["inverseDelta"])
      ? (envelope["inverseDelta"] as DocumentDelta)
      : undefined;
    const idMap = extractIdMap(envelope["idMap"]);
    return {
      ok: true,
      changed: envelope["changed"] === true,
      ...(delta !== undefined && { delta }),
      ...(inverseDelta !== undefined && { inverseDelta }),
      ...(idMap !== undefined && { idMap })
    };
  }

  applyOptimisticDelta(delta: DocumentDelta): OptimisticHandleApplyResult {
    this.assertNotDisposed();
    const res = this.optimisticHandle.applyDelta(JSON.stringify(delta));
    const envelope = parseJsonRecord(res.json);
    if (
      res.status !== NT_DOC_STATUS_OK ||
      !envelope ||
      envelope["ok"] !== true
    ) {
      return parseCoreError(this.kind, res.status, envelope);
    }
    const inverseDelta = isRecord(envelope["inverseDelta"])
      ? (envelope["inverseDelta"] as DocumentDelta)
      : undefined;
    return {
      ok: true,
      changed: envelope["changed"] === true,
      delta,
      ...(inverseDelta !== undefined && { inverseDelta })
    };
  }

  beginReplayFromConfirmed(): void {
    this.assertNotDisposed();
    this.replayPrevDoc =
      this.pendingResetPrevDoc ??
      this.readSnapshot(this.optimisticHandle, this.optimisticModel3dEnvelope);
    this.pendingResetPrevDoc = null;
    const confirmedRaw = this.readRawSnapshot(this.confirmedHandle);
    const nextOptimistic = this.core.createExtraHandle(
      this.kind,
      JSON.stringify(confirmedRaw)
    );
    this.optimisticHandle.dispose();
    this.optimisticHandle = nextOptimistic;
    this.optimisticModel3dEnvelope = this.confirmedModel3dEnvelope;
  }

  markPostInFlightRoot(): void {
    // No-op: confirmed promotions apply deltas or ops directly inside WASM.
  }

  finishReplay(): DocumentDelta | undefined {
    this.assertNotDisposed();
    const prevDoc = this.replayPrevDoc;
    this.replayPrevDoc = null;
    this.pendingResetPrevDoc = null;
    if (!prevDoc) {
      return undefined;
    }
    const nextDoc = this.readSnapshot(
      this.optimisticHandle,
      this.optimisticModel3dEnvelope
    );
    return diffExtraDocuments(this.kind, prevDoc, nextDoc, this.core);
  }

  /** Idempotent disposal (safe across React StrictMode double-unmount). */
  dispose(): void {
    if (this._disposed) {
      return;
    }
    this._disposed = true;
    this.replayPrevDoc = null;
    this.pendingResetPrevDoc = null;
    this.confirmedHandle.dispose();
    this.optimisticHandle.dispose();
  }

  private assertNotDisposed(): void {
    if (this._disposed) {
      throw new Error(
        `WasmExtraOptimisticHandle(${this.kind}) has been disposed`
      );
    }
  }
}

// ── ResourceChangeUpdate -> DocumentChangeEvent Translation ─────────────────

const RESOURCE_TYPES_FOR_EXTRA_KIND: Readonly<
  Record<ExtraLiveDocumentKind, ReadonlySet<string>>
> = {
  image_document: new Set(["imagedocument", "image_document", "sketch"]),
  application: new Set(["application"]),
  jsscript: new Set(["jsscript"]),
  game: new Set(["game"]),
  model3d: new Set(["model3d", "asset"]),
  "text-document": new Set(["text-document", "asset"])
};

/**
 * Translates a WebSocket `resource_change` frame for any of the 6 Phase 5
 * document kinds into the canonical `DocumentChangeEvent` expected by
 * `OptimisticDocumentSession.handleChangeEvent`.
 */
export function resourceChangeToExtraChangeEvent(
  kind: ExtraLiveDocumentKind,
  update: ResourceChangeUpdate
): DocumentChangeEvent | null {
  if (
    !RESOURCE_TYPES_FOR_EXTRA_KIND[kind].has(update.resource_type) ||
    !isString(update.resource?.id)
  ) {
    return null;
  }
  if (update.event !== "updated" && update.event !== "ui_hint") {
    return null;
  }

  const hasLiveFields =
    typeof update.revision === "number" ||
    typeof update.base_revision === "number" ||
    isString(update.mutation_id) ||
    update.delta !== undefined ||
    update.delta_omitted === true ||
    update.history !== undefined ||
    update.ui_hint !== undefined;

  if (!hasLiveFields) {
    return null;
  }

  let normalizedDelta: DocumentDelta | undefined;
  if (isRecord(update.delta)) {
    const rawKind = update.delta["kind"];
    const deltaKind = rawKind === "sketch" ? "image_document" : rawKind;
    if (deltaKind !== undefined && deltaKind !== kind) {
      return null;
    }
    normalizedDelta = {
      ...update.delta,
      kind
    } as DocumentDelta;
  }

  const revision = typeof update.revision === "number" ? update.revision : 0;
  const baseRevision =
    typeof update.base_revision === "number"
      ? update.base_revision
      : Math.max(0, revision - 1);
  const parsedTransition = documentTransitionTypeSchema.safeParse(
    update.transition_type
  );

  return {
    kind,
    id: update.resource.id,
    revision,
    baseRevision,
    ...(parsedTransition.success && {
      transitionType: parsedTransition.data
    }),
    ...(isString(update.mutation_id) && { mutationId: update.mutation_id }),
    ...(isString(update.writer_instance) && {
      writerInstance: update.writer_instance
    }),
    ...(normalizedDelta !== undefined && { delta: normalizedDelta }),
    ...(update.delta_omitted === true && { deltaOmitted: true }),
    ...(update.history !== undefined && { history: update.history }),
    ...(update.ui_hint !== undefined && { uiHint: update.ui_hint })
  };
}

// ── ExtraDocumentLiveSession Controller ─────────────────────────────────────

export interface ExtraLiveOpOptions {
  readonly label?: string;
  readonly groupId?: string;
  readonly allowIndependent?: boolean;
  readonly requiresMutationId?: string;
}

export interface RecoverableCodeConflict {
  readonly mutationId: string;
  readonly label: string;
  readonly baseCode: string;
  readonly localCode: string;
  readonly remoteCode: string;
  readonly restoreLocal: () => OptimisticApplyResult | null;
  readonly keepRemote: () => void;
}

export type ExtraLiveConflictNotice = OptimisticConflictNotice & {
  readonly recoverableCode?: RecoverableCodeConflict;
};

export interface ExtraDocumentLiveSessionOptions<
  TDoc = Record<string, unknown>
> {
  readonly kind: ExtraDocumentKindInput;
  readonly documentId: string;
  readonly initialDocument: TDoc;
  readonly initialRevision?: number;
  readonly initialHistory?: DocumentHistorySummary;
  readonly userId?: string;
  readonly editingInstance?: string;
  readonly backend?: DocumentBackend;
  readonly trpcLiveClient?: DocumentsLiveTrpcClient;
  readonly mapTrpcError?: TrpcErrorMapper;
  readonly loadExtraCore?: () => Promise<ExtraCoreModule>;
  readonly fetchInitialSnapshot?: boolean;
  readonly now?: () => number;
  readonly onDelta?: (delta: ExtraDocumentDelta, doc: TDoc) => void;
  readonly onSnapshotReset?: (doc: TDoc, revision: number) => void;
  readonly onHistoryChange?: (history: DocumentHistorySummary) => void;
  readonly onRevisionChange?: (revision: number) => void;
  readonly onConflict?: (notice: ExtraLiveConflictNotice) => void;
  readonly onCrossUserUndoRequired?: (prompt: CrossUserUndoPrompt) => void;
  readonly onUiHint?: (hint: DocumentUiHintEvent) => void;
  readonly onInitError?: (
    error: unknown,
    bufferedActions: readonly BufferedExtraAction[]
  ) => void;
}

interface BufferedCodeContext {
  readonly baseCode: string;
  readonly localCode: string;
}

export type BufferedExtraAction =
  | {
      readonly kind: "op";
      readonly op: DocumentOperation;
      readonly options?: ExtraLiveOpOptions;
      readonly codeContext?: BufferedCodeContext;
    }
  | {
      readonly kind: "batch";
      readonly ops: readonly DocumentOperation[];
      readonly options?: ExtraLiveOpOptions;
      readonly codeContexts?: readonly (BufferedCodeContext | null)[];
    }
  | {
      readonly kind: "undo";
      readonly allowCrossUserUndo?: boolean;
    }
  | {
      readonly kind: "redo";
    }
  | {
      readonly kind: "remote";
      readonly event: DocumentChangeEvent;
    };

export class ExtraDocumentLiveSession<TDoc = Record<string, unknown>> {
  readonly kind: ExtraLiveDocumentKind;
  readonly documentId: string;
  readonly editingInstance: string;
  readonly ready: Promise<void>;

  private readonly userId: string;
  private readonly backend: DocumentBackend;
  private readonly now?: () => number;
  private readonly onDelta?: (delta: ExtraDocumentDelta, doc: TDoc) => void;
  private readonly onSnapshotReset?: (doc: TDoc, revision: number) => void;
  private readonly onHistoryChange?: (history: DocumentHistorySummary) => void;
  private readonly onRevisionChange?: (revision: number) => void;
  private readonly onConflict?: (notice: ExtraLiveConflictNotice) => void;
  private readonly onCrossUserUndoRequired?: (
    prompt: CrossUserUndoPrompt
  ) => void;
  private readonly onUiHint?: (hint: DocumentUiHintEvent) => void;
  private readonly onInitError?: (
    error: unknown,
    bufferedActions: readonly BufferedExtraAction[]
  ) => void;

  private handle: WasmExtraOptimisticHandle<TDoc> | null = null;
  private session: OptimisticDocumentSession<TDoc> | null = null;
  private bufferedActions: BufferedExtraAction[] = [];
  private latestHistory: DocumentHistorySummary;
  private latestRevision: number;
  private unregisterRegistry: (() => void) | null = null;
  private initError: unknown = null;
  private bufferedCode: string | null = null;
  private recoverableCodeConflict: RecoverableCodeConflict | null = null;
  private pendingCodeEdits: Array<{
    readonly baseCode: string;
    readonly localCode: string;
    readonly baseRevision: number;
  }> = [];
  private codeEditsByIdSeed = new Map<
    string,
    {
      readonly baseCode: string;
      readonly localCode: string;
      readonly baseRevision: number;
    }
  >();
  private disposed = false;

  constructor(options: ExtraDocumentLiveSessionOptions<TDoc>) {
    this.kind = normalizeExtraLiveKind(options.kind);
    this.documentId = options.documentId;
    this.userId = options.userId ?? "current";
    this.editingInstance =
      options.editingInstance ??
      extraEditingInstanceFor(this.kind, this.documentId);
    this.backend =
      options.backend ??
      createTrpcDocumentBackend(options.trpcLiveClient, options.mapTrpcError);
    this.now = options.now;
    this.onDelta = options.onDelta;
    this.onSnapshotReset = options.onSnapshotReset;
    this.onHistoryChange = options.onHistoryChange;
    this.onRevisionChange = options.onRevisionChange;
    this.onConflict = options.onConflict;
    this.onCrossUserUndoRequired = options.onCrossUserUndoRequired;
    this.onUiHint = options.onUiHint;
    this.onInitError = options.onInitError;

    this.latestRevision = options.initialRevision ?? 0;
    this.latestHistory = options.initialHistory
      ? { ...options.initialHistory }
      : { ...EMPTY_DOCUMENT_HISTORY_SUMMARY };
    if (
      this.kind === "jsscript" &&
      isRecord(options.initialDocument) &&
      isString(options.initialDocument["code"])
    ) {
      this.bufferedCode = options.initialDocument["code"];
    }

    this.unregisterRegistry = registerExtraLiveSession(
      this.kind,
      this.documentId,
      this as unknown as ExtraDocumentLiveSession
    );

    const loadCore = options.loadExtraCore ?? loadExtraWasmModule;
    this.ready = this.initialize(
      loadCore,
      options.initialDocument,
      options.fetchInitialSnapshot ?? false
    ).catch((error: unknown) => {
      if (this.disposed) {
        throw error;
      }
      this.initError = error;
      const buffered = this.bufferedActions.splice(
        0,
        this.bufferedActions.length
      );
      this.dispose();
      this.onInitError?.(error, buffered);
      throw error;
    });
  }

  private wrapBackendForJsScript(inner: DocumentBackend): DocumentBackend {
    if (this.kind !== "jsscript") {
      return inner;
    }
    return {
      getSnapshot: (req) => inner.getSnapshot(req),
      getDeltasSince: (req) => inner.getDeltasSince(req),
      checkpoint: (req) => inner.checkpoint(req),
      undo: (req) => inner.undo(req),
      redo: (req) => inner.redo(req),
      commitPatch: (req) => inner.commitPatch(req),
      saveLegacy: (req) => inner.saveLegacy(req),
      emitUiHint: (req) => inner.emitUiHint(req),
      applyOp: async (req) => {
        const preConfirmed =
          this.handle && !this.handle.disposed
            ? (this.handle.getConfirmedDoc() as unknown as Record<
                string,
                unknown
              >)
            : null;
        let effectiveReq = req;
        const seedKey = isString(req.idSeed) ? req.idSeed : null;
        const isCodeOp =
          req.op.op === "patchCodeRange" || req.op.op === "setCode";
        if (isCodeOp && seedKey !== null) {
          let tracked = this.codeEditsByIdSeed.get(seedKey);
          if (!tracked) {
            tracked = this.pendingCodeEdits.shift();
            if (tracked) {
              this.codeEditsByIdSeed.set(seedKey, tracked);
            }
          }
          if (
            tracked &&
            req.expectedRevision > tracked.baseRevision &&
            preConfirmed &&
            isString(preConfirmed["code"])
          ) {
            const remoteCode = preConfirmed["code"];
            const merged = mergeCodeThreeWay(
              tracked.baseCode,
              tracked.localCode,
              remoteCode
            );
            if (!merged.ok) {
              this.codeEditsByIdSeed.delete(seedKey);
              throw new DocumentValidationError(
                "Overlapping JS script code conflict with remote changes",
                { details: { code: "revision_conflict" } }
              );
            }
            const rebasedPatch = computeMinimalCodeRangePatch(
              remoteCode,
              merged.merged
            );
            if (rebasedPatch) {
              effectiveReq = {
                ...req,
                op: {
                  op: "patchCodeRange",
                  ...rebasedPatch
                } as DocumentOperation
              };
            }
          }
        }
        try {
          const outcome = await inner.applyOp(effectiveReq);
          if (isCodeOp && seedKey !== null) {
            this.codeEditsByIdSeed.delete(seedKey);
          }
          if (preConfirmed && outcome.delta) {
            const enriched = enrichJsScriptDeltaWithOrder(
              preConfirmed,
              [effectiveReq.op],
              outcome.delta
            );
            if (enriched !== outcome.delta) {
              return { ...outcome, delta: enriched };
            }
          }
          return outcome;
        } catch (error) {
          const errCode = (error as { conflictCode?: string } | null)?.conflictCode;
          if (isCodeOp && seedKey !== null && errCode !== "revision_conflict") {
            this.codeEditsByIdSeed.delete(seedKey);
          }
          throw error;
        }
      },
      applyBatch: async (req) => {
        const preConfirmed =
          this.handle && !this.handle.disposed
            ? (this.handle.getConfirmedDoc() as unknown as Record<
                string,
                unknown
              >)
            : null;
        const outcome = await inner.applyBatch(req);
        if (preConfirmed && outcome.delta) {
          const enriched = enrichJsScriptDeltaWithOrder(
            preConfirmed,
            req.ops,
            outcome.delta
          );
          if (enriched !== outcome.delta) {
            return { ...outcome, delta: enriched };
          }
        }
        return outcome;
      }
    };
  }

  private async initialize(
    loadCore: () => Promise<ExtraCoreModule>,
    initialDocument: TDoc,
    fetchInitialSnapshot: boolean
  ): Promise<void> {
    ensureLiveWebSocketConnection();

    let baseDoc = initialDocument;
    let baseRevision = this.latestRevision;
    let baseHistory = this.latestHistory;

    const [core, snapshot] = await Promise.all([
      loadCore(),
      fetchInitialSnapshot
        ? this.backend
            .getSnapshot<TDoc>({
              userId: this.userId,
              kind: this.kind,
              id: this.documentId
            })
            .catch(() => null)
        : Promise.resolve(null)
    ]);

    if (this.disposed) {
      return;
    }

    let hasFetchedSnapshot = false;
    if (
      snapshot &&
      isRecord(snapshot.document) &&
      typeof snapshot.revision === "number"
    ) {
      let nextBase: Record<string, unknown> = snapshot.document;
      if (
        this.kind === "jsscript" &&
        isRecord(initialDocument) &&
        !("name" in nextBase) &&
        isString(initialDocument["name"]) &&
        initialDocument["name"].length > 0
      ) {
        nextBase = { ...nextBase, name: initialDocument["name"] };
      }
      baseDoc = nextBase as unknown as TDoc;
      baseRevision = snapshot.revision;
      baseHistory = snapshot.history
        ? { ...snapshot.history }
        : { ...EMPTY_DOCUMENT_HISTORY_SUMMARY };
      hasFetchedSnapshot = true;
    }

    const handle = new WasmExtraOptimisticHandle<TDoc>(this.kind, core, baseDoc);
    if (this.disposed) {
      handle.dispose();
      return;
    }

    const initialBaseCode =
      this.kind === "jsscript" &&
      isRecord(initialDocument) &&
      isString(initialDocument["code"])
        ? initialDocument["code"]
        : "";
    const bufferedFinalLocalCode =
      this.kind === "jsscript" && this.bufferedCode !== null
        ? this.bufferedCode
        : initialBaseCode;

    if (hasFetchedSnapshot) {
      this.latestRevision = baseRevision;
      this.latestHistory = baseHistory;
      this.onSnapshotReset?.(baseDoc, baseRevision);
      this.onRevisionChange?.(baseRevision);
      this.onHistoryChange?.(baseHistory);
    }

    const sessionBackend = this.wrapBackendForJsScript(this.backend);
    const session = new OptimisticDocumentSession<TDoc>({
      backend: sessionBackend,
      handle,
      kind: this.kind,
      id: this.documentId,
      userId: this.userId,
      editingInstance: this.editingInstance,
      initialRevision: baseRevision,
      initialHistory: baseHistory,
      ...(this.now !== undefined && { now: this.now }),
      onDelta: (delta) => {
        if (this.disposed) return;
        const rev = session.getConfirmedRevision();
        if (rev !== this.latestRevision) {
          this.latestRevision = rev;
          this.onRevisionChange?.(rev);
        }
        if (delta.kind === this.kind) {
          this.onDelta?.(
            delta as ExtraDocumentDelta,
            session.getOptimisticDoc()
          );
        }
      },
      onHistoryChange: (history) => {
        if (this.disposed) return;
        this.latestHistory = history;
        const rev = session.getConfirmedRevision();
        if (rev !== this.latestRevision) {
          this.latestRevision = rev;
          this.onRevisionChange?.(rev);
        }
        this.onHistoryChange?.(history);
      },
      onConflict: (notice) => {
        if (!this.disposed) {
          this.onConflict?.(notice);
        }
      },
      onCrossUserUndoRequired: (prompt) => {
        if (!this.disposed) {
          this.onCrossUserUndoRequired?.(prompt);
        }
      },
      onUiHint: (hint) => {
        if (!this.disposed) {
          this.onUiHint?.(hint);
        }
      }
    });

    this.handle = handle;
    this.session = session;

    const queued = this.bufferedActions.splice(0, this.bufferedActions.length);
    let initCodeConflict = false;
    const readOptimisticCode = (): string => {
      const optDoc = session.getOptimisticDoc() as unknown as Record<
        string,
        unknown
      >;
      return isString(optDoc["code"]) ? optDoc["code"] : "";
    };
    const rebaseBufferedCodeOp = (
      op: DocumentOperation,
      codeContext: BufferedCodeContext | null | undefined,
      label?: string,
      workingCodeOverride?: string
    ): {
      readonly skip: boolean;
      readonly op: DocumentOperation;
      readonly nextCode: string;
    } => {
      const currentCode =
        workingCodeOverride !== undefined
          ? workingCodeOverride
          : readOptimisticCode();
      if (this.kind !== "jsscript" || !codeContext) {
        return { skip: false, op, nextCode: currentCode };
      }
      if (initCodeConflict) {
        return { skip: true, op, nextCode: currentCode };
      }
      if (currentCode === codeContext.baseCode) {
        return { skip: false, op, nextCode: codeContext.localCode };
      }
      const merged = mergeCodeThreeWay(
        codeContext.baseCode,
        codeContext.localCode,
        currentCode
      );
      if (!merged.ok) {
        initCodeConflict = true;
        const mutationId = `init-code-conflict:${this.documentId}`;
        const conflictLabel = label ?? "Edit code";
        const remoteCodeSnapshot = readOptimisticCode();
        const recoverable: RecoverableCodeConflict = {
          mutationId,
          label: conflictLabel,
          baseCode: initialBaseCode,
          localCode: bufferedFinalLocalCode,
          remoteCode: remoteCodeSnapshot,
          restoreLocal: () => {
            if (this.recoverableCodeConflict === recoverable) {
              this.recoverableCodeConflict = null;
            }
            if (this.disposed || !this.session) {
              return null;
            }
            const latestDoc =
              this.session.getOptimisticDoc() as unknown as Record<
                string,
                unknown
              >;
            const latestCode = isString(latestDoc["code"])
              ? latestDoc["code"]
              : "";
            const patch = computeMinimalCodeRangePatch(
              latestCode,
              bufferedFinalLocalCode
            );
            if (!patch) {
              return null;
            }
            return this.applyOp(
              {
                op: "patchCodeRange",
                ...patch
              } as DocumentOperation,
              { label: "Restore local code edits" }
            );
          },
          keepRemote: () => {
            if (this.recoverableCodeConflict === recoverable) {
              this.recoverableCodeConflict = null;
            }
          }
        };
        this.recoverableCodeConflict = recoverable;
        this.onConflict?.({
          mutationId,
          label: conflictLabel,
          reason: "revision_conflict",
          message:
            "Overlapping JS script code conflict with remote changes during initialization",
          recoverableCode: recoverable
        });
        return { skip: true, op, nextCode: currentCode };
      }
      const rebasedPatch = computeMinimalCodeRangePatch(
        currentCode,
        merged.merged
      );
      if (!rebasedPatch) {
        return { skip: true, op, nextCode: merged.merged };
      }
      return {
        skip: false,
        op: {
          op: "patchCodeRange",
          ...rebasedPatch
        } as DocumentOperation,
        nextCode: merged.merged
      };
    };

    for (const action of queued) {
      if (this.disposed) break;
      switch (action.kind) {
        case "op": {
          const rebased = rebaseBufferedCodeOp(
            action.op,
            action.codeContext,
            action.options?.label
          );
          if (!rebased.skip) {
            this.applyOp(rebased.op, action.options);
          }
          break;
        }
        case "batch": {
          if (
            this.kind === "jsscript" &&
            action.codeContexts &&
            action.codeContexts.some((ctx) => ctx !== null)
          ) {
            const rebasedOps: DocumentOperation[] = [];
            let workingCode = readOptimisticCode();
            let batchConflicted = false;
            for (let idx = 0; idx < action.ops.length; idx += 1) {
              const itemOp = action.ops[idx]!;
              const ctx = action.codeContexts[idx] ?? null;
              const rebased = rebaseBufferedCodeOp(
                itemOp,
                ctx,
                action.options?.label,
                workingCode
              );
              workingCode = rebased.nextCode;
              if (initCodeConflict && ctx !== null) {
                batchConflicted = true;
                break;
              }
              if (!rebased.skip) {
                rebasedOps.push(rebased.op);
              }
            }
            if (!batchConflicted && rebasedOps.length > 0) {
              this.applyBatch(rebasedOps, action.options);
            }
          } else {
            this.applyBatch(action.ops, action.options);
          }
          break;
        }
        case "undo":
          this.undo({ allowCrossUserUndo: action.allowCrossUserUndo });
          break;
        case "redo":
          this.redo();
          break;
        case "remote":
          this.onRemoteEvent(action.event);
          break;
      }
    }
  }

  isReady(): boolean {
    return this.session !== null && !this.disposed;
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  getInitError(): unknown {
    return this.initError;
  }

  getRecoverableCodeConflict(): RecoverableCodeConflict | null {
    return this.recoverableCodeConflict;
  }

  /** Reconcile confirmed and optimistic handles against the backend snapshot/deltas. */
  async reconcile(): Promise<void> {
    await this.ready;
    if (this.disposed || !this.session) {
      return;
    }
    const nextRev = this.session.getConfirmedRevision() + 1;
    this.session.handleChangeEvent({
      kind: this.kind,
      id: this.documentId,
      revision: nextRev,
      baseRevision: nextRev,
      deltaOmitted: true
    });
    await this.session.flush();
    const rev = this.session.getConfirmedRevision();
    if (rev !== this.latestRevision) {
      this.latestRevision = rev;
      this.onRevisionChange?.(rev);
    }
  }

  getConfirmedRevision(): number {
    return this.session?.getConfirmedRevision() ?? this.latestRevision;
  }

  getHistorySummary(): DocumentHistorySummary {
    return this.session?.getHistorySummary() ?? this.latestHistory;
  }

  getStateSnapshot(): OptimisticSessionStateSnapshot | null {
    return this.session?.getStateSnapshot() ?? null;
  }

  getOptimisticDoc(): TDoc | null {
    return this.session ? this.session.getOptimisticDoc() : null;
  }

  getConfirmedDoc(): TDoc | null {
    return this.session ? this.session.getConfirmedDoc() : null;
  }

  /** Apply a single canonical op optimistically in 0 ms inside `extras.wasm`. */
  applyOp(
    op: DocumentOperation,
    options?: ExtraLiveOpOptions
  ): OptimisticApplyResult | null {
    if (this.disposed) {
      return null;
    }
    if (!this.session) {
      let codeContext: BufferedCodeContext | undefined;
      if (
        this.kind === "jsscript" &&
        (op.op === "patchCodeRange" || op.op === "setCode")
      ) {
        const baseCode = this.bufferedCode ?? "";
        const opRec = op as Record<string, unknown>;
        const localCode =
          op.op === "patchCodeRange"
            ? applyCodeRangePatch(baseCode, {
                startOffset:
                  typeof opRec["startOffset"] === "number"
                    ? opRec["startOffset"]
                    : 0,
                endOffset:
                  typeof opRec["endOffset"] === "number"
                    ? opRec["endOffset"]
                    : 0,
                insertText: isString(opRec["insertText"])
                  ? opRec["insertText"]
                  : ""
              })
            : isString(opRec["code"])
              ? opRec["code"]
              : baseCode;
        this.bufferedCode = localCode;
        codeContext = { baseCode, localCode };
      }
      this.bufferedActions.push({
        kind: "op",
        op,
        options,
        ...(codeContext && { codeContext })
      });
      return null;
    }
    let trackedCodeEdit = false;
    if (
      this.kind === "jsscript" &&
      (op.op === "patchCodeRange" || op.op === "setCode")
    ) {
      const optDoc = this.session.getOptimisticDoc() as unknown as Record<
        string,
        unknown
      >;
      const baseCode = isString(optDoc["code"]) ? optDoc["code"] : "";
      const opRec = op as Record<string, unknown>;
      const localCode =
        op.op === "patchCodeRange"
          ? applyCodeRangePatch(baseCode, {
              startOffset:
                typeof opRec["startOffset"] === "number"
                  ? opRec["startOffset"]
                  : 0,
              endOffset:
                typeof opRec["endOffset"] === "number"
                  ? opRec["endOffset"]
                  : 0,
              insertText: isString(opRec["insertText"])
                ? opRec["insertText"]
                : ""
            })
          : isString(opRec["code"])
            ? opRec["code"]
            : baseCode;
      this.pendingCodeEdits.push({
        baseCode,
        localCode,
        baseRevision: this.session.getConfirmedRevision()
      });
      trackedCodeEdit = true;
    }
    const res = this.session.applyOp({
      op,
      label: options?.label,
      groupId: options?.groupId,
      allowIndependent: options?.allowIndependent,
      requiresMutationId: options?.requiresMutationId
    });
    if (trackedCodeEdit && !res.ok) {
      this.pendingCodeEdits.pop();
    }
    return res;
  }

  /** Apply an atomic batch of canonical ops optimistically in 0 ms inside `extras.wasm`. */
  applyBatch(
    ops: readonly DocumentOperation[],
    options?: ExtraLiveOpOptions
  ): OptimisticApplyResult | null {
    if (this.disposed || ops.length === 0) {
      return null;
    }
    if (!this.session) {
      let codeContexts: Array<BufferedCodeContext | null> | undefined;
      if (
        this.kind === "jsscript" &&
        ops.some((op) => op.op === "patchCodeRange" || op.op === "setCode")
      ) {
        codeContexts = ops.map((op) => {
          if (op.op !== "patchCodeRange" && op.op !== "setCode") {
            return null;
          }
          const baseCode = this.bufferedCode ?? "";
          const opRec = op as Record<string, unknown>;
          const localCode =
            op.op === "patchCodeRange"
              ? applyCodeRangePatch(baseCode, {
                  startOffset:
                    typeof opRec["startOffset"] === "number"
                      ? opRec["startOffset"]
                      : 0,
                  endOffset:
                    typeof opRec["endOffset"] === "number"
                      ? opRec["endOffset"]
                      : 0,
                  insertText: isString(opRec["insertText"])
                    ? opRec["insertText"]
                    : ""
                })
              : isString(opRec["code"])
                ? opRec["code"]
                : baseCode;
          this.bufferedCode = localCode;
          return { baseCode, localCode };
        });
      }
      this.bufferedActions.push({
        kind: "batch",
        ops: [...ops],
        options,
        ...(codeContexts && { codeContexts })
      });
      return null;
    }
    return this.session.applyBatch({
      ops,
      label: options?.label,
      groupId: options?.groupId
    });
  }

  /** Optimistic Cmd+Z undo routed through `OptimisticDocumentSession`. */
  undo(
    options: { readonly allowCrossUserUndo?: boolean } = {}
  ): OptimisticUndoRedoResult | null {
    if (this.disposed) {
      return null;
    }
    if (!this.session) {
      this.bufferedActions.push({
        kind: "undo",
        allowCrossUserUndo: options.allowCrossUserUndo
      });
      return null;
    }
    return this.session.undo(options);
  }

  /** Optimistic Cmd+Shift+Z redo routed through `OptimisticDocumentSession`. */
  redo(): OptimisticUndoRedoResult | null {
    if (this.disposed) {
      return null;
    }
    if (!this.session) {
      this.bufferedActions.push({ kind: "redo" });
      return null;
    }
    return this.session.redo();
  }

  /** Route a remote `DocumentChangeEvent` into `OptimisticDocumentSession`. */
  onRemoteEvent(event: DocumentChangeEvent): void {
    if (this.disposed) {
      return;
    }
    if (!this.session) {
      this.bufferedActions.push({ kind: "remote", event });
      return;
    }
    this.session.handleChangeEvent(event);
    const rev = this.session.getConfirmedRevision();
    if (rev !== this.latestRevision) {
      this.latestRevision = rev;
      this.onRevisionChange?.(rev);
    }
  }

  /** Route a WebSocket `ResourceChangeUpdate` into `onRemoteEvent`. */
  handleResourceChange(update: ResourceChangeUpdate): boolean {
    const event = resourceChangeToExtraChangeEvent(this.kind, update);
    if (!event || event.id !== this.documentId) {
      return false;
    }
    this.onRemoteEvent(event);
    return true;
  }

  /** Flush queued edits and create a server checkpoint via `documents.live.checkpoint`. */
  async checkpoint(
    options: {
      readonly name?: string;
      readonly saveType?: "autosave" | "manual" | "checkpoint";
    } = {}
  ): Promise<DocumentCheckpointOutcome> {
    await this.ready;
    if (this.disposed) {
      throw new Error(
        `ExtraDocumentLiveSession(${this.kind}) has been disposed`
      );
    }
    await this.flush();
    return this.backend.checkpoint({
      userId: this.userId,
      kind: this.kind,
      id: this.documentId,
      expectedRevision: this.getConfirmedRevision(),
      name: options.name,
      saveType: options.saveType
    });
  }

  /** Emit an ephemeral advisory `uiHint` (never persisted or buffered in Feed). */
  async emitUiHint(
    hintType: DocumentUiHintType,
    payload: Readonly<Record<string, unknown>>
  ): Promise<void> {
    if (this.disposed) {
      return;
    }
    await this.backend.emitUiHint({
      userId: this.userId,
      kind: this.kind,
      id: this.documentId,
      hintType,
      payload,
      editingInstance: this.editingInstance
    });
  }

  /** Wait until initialization and all queued RPCs / catch-up requests settle. */
  async flush(): Promise<void> {
    await this.ready;
    if (this.disposed || !this.session) {
      return;
    }
    await this.session.flush();
  }

  /** Idempotent disposal safe across React StrictMode mount/unmount cycles. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.bufferedActions.length = 0;
    this.pendingCodeEdits.length = 0;
    this.codeEditsByIdSeed.clear();
    this.unregisterRegistry?.();
    this.unregisterRegistry = null;
    this.session?.dispose();
    this.session = null;
    this.handle?.dispose();
    this.handle = null;
  }
}

export function createExtraDocumentLiveSession<TDoc = Record<string, unknown>>(
  options: ExtraDocumentLiveSessionOptions<TDoc>
): ExtraDocumentLiveSession<TDoc> {
  return new ExtraDocumentLiveSession<TDoc>(options);
}

// ── Active Live Extra Session Registry (for ResourceChangeBus WS routing) ───

const activeExtraLiveSessions = new Map<string, ExtraDocumentLiveSession>();

function registryKey(kind: ExtraLiveDocumentKind, documentId: string): string {
  return `${kind}:${documentId}`;
}

export function registerExtraLiveSession(
  kind: ExtraDocumentKindInput,
  documentId: string,
  session: ExtraDocumentLiveSession
): () => void {
  const normalized = normalizeExtraLiveKind(kind);
  const key = registryKey(normalized, documentId);
  activeExtraLiveSessions.set(key, session);
  return () => {
    if (activeExtraLiveSessions.get(key) === session) {
      activeExtraLiveSessions.delete(key);
    }
  };
}

export function getExtraLiveSession(
  kind: ExtraDocumentKindInput,
  documentId: string
): ExtraDocumentLiveSession | undefined {
  return activeExtraLiveSessions.get(
    registryKey(normalizeExtraLiveKind(kind), documentId)
  );
}

/**
 * Routes an incoming WebSocket `resource_change` (`updated` / `ui_hint`) frame
 * to an active `ExtraDocumentLiveSession` for any of the 6 Phase 5 kinds,
 * returning `true` when the live session handled it.
 */
export function dispatchExtraLiveResourceChange(
  kind: ExtraDocumentKindInput | "imagedocument",
  update: ResourceChangeUpdate
): boolean {
  if (!isString(update.resource?.id)) {
    return false;
  }
  const normalized = normalizeExtraLiveKind(kind);
  const session = activeExtraLiveSessions.get(
    registryKey(normalized, update.resource.id)
  );
  if (!session || session.isDisposed()) {
    return false;
  }
  return session.handleResourceChange(update);
}

/**
 * Reconciles a single active `ExtraDocumentLiveSession` by `kind` and `documentId`.
 * Returns `true` when an active non-disposed session was found and reconciled.
 */
export async function reconcileExtraLiveSession(
  kind: ExtraDocumentKindInput | "imagedocument",
  documentId: string
): Promise<boolean> {
  const normalized = normalizeExtraLiveKind(kind);
  const session = activeExtraLiveSessions.get(
    registryKey(normalized, documentId)
  );
  if (!session || session.isDisposed()) {
    return false;
  }
  await session.reconcile();
  return true;
}

/** Reconcile every active `ExtraDocumentLiveSession` after reconnect or unversioned update. */
export async function reconcileAllExtraLiveSessions(): Promise<void> {
  const sessions = Array.from(activeExtraLiveSessions.values()).filter(
    (s) => !s.isDisposed()
  );
  await Promise.allSettled(sessions.map((s) => s.reconcile()));
}
