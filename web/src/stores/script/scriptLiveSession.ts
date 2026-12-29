/**
 * Live optimistic script session for the Web UI (`ScriptStore.ts`).
 *
 * Wraps lazy-loaded `@nodetool-ai/document-cores-wasm` (`script.wasm`) inside
 * an `OptimisticDocumentHandle<ScriptLiveDocument>` paired with
 * `OptimisticDocumentSession` (`@nodetool-ai/document-services/optimistic`),
 * connected to `documents.live.*` tRPC endpoints and WebSocket
 * `ResourceChangeBus` events.
 *
 * Initial page load stays code-split: `@nodetool-ai/document-cores-wasm` is only
 * loaded via dynamic `import()` when a server-backed script session starts.
 */
import type {
  ScriptCoreModule,
  ScriptDocumentHandle
} from "@nodetool-ai/document-cores-wasm";
import {
  EMPTY_DOCUMENT_HISTORY_SUMMARY,
  documentConflictCodeSchema,
  documentTransitionTypeSchema,
  type CreativeContext,
  type DocumentChangeEvent,
  type DocumentCheckpointOutcome,
  type DocumentDelta,
  type DocumentHistorySummary,
  type DocumentOperation,
  type DocumentUiHintEvent,
  type DocumentUiHintType,
  type ScriptDocumentDelta,
  type ScriptOperation,
  type ScriptRowCollectionDelta
} from "@nodetool-ai/protocol";
import type { ScriptSetup } from "@nodetool-ai/protocol/api-schemas/scripts.js";
import {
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
import type { ResourceChangeUpdate } from "../ApiTypes";
import {
  createTrpcDocumentBackend,
  type DocumentsLiveTrpcClient,
  type TrpcErrorMapper
} from "../workflowLiveSession";
import { ensureLiveWebSocketConnection } from "../liveWebSocketConnection";
import { isRecord, isString } from "../../utils/typePredicates";

const scriptEditingInstances = new Map<string, string>();

function scriptEditingInstanceFor(scriptId: string): string {
  let instance = scriptEditingInstances.get(scriptId);
  if (instance === undefined) {
    instance = crypto.randomUUID().replace(/-/g, "");
    scriptEditingInstances.set(scriptId, instance);
  }
  return instance;
}
import type {
  ScriptDraft,
  ScriptLine,
  ScriptSection,
  ScriptSpeaker
} from "./ScriptStore";

const NT_DOC_STATUS_OK = 0;
const NT_DOC_STATUS_OUT_OF_MEMORY = 2;

// ── Live Script Document Shape ──────────────────────────────────────────────

/**
 * Bare or wrapped script document stored inside WASM linear memory by
 * `nodetool_script_core`.
 */
export interface ScriptLiveDocument {
  cast?: ScriptSpeaker[];
  sections: ScriptSection[];
  setup?: ScriptSetup | null;
  creative_context?: CreativeContext;
  templateId?: string | null;
  name?: string;
  timelineId?: string | null;
  storyboardId?: string | null;
  [key: string]: unknown;
}

// ── Lazy Code-Split WASM Loader ─────────────────────────────────────────────

let cachedScriptWasmPromise: Promise<ScriptCoreModule> | null = null;

/**
 * Dynamically imports `@nodetool-ai/document-cores-wasm` and instantiates the
 * code-split `script.wasm` module once per page.
 */
export async function loadScriptWasmModule(): Promise<ScriptCoreModule> {
  if (!cachedScriptWasmPromise) {
    const promise = import("@nodetool-ai/document-cores-wasm").then((mod) =>
      mod.loadScriptWasmCore()
    );
    promise.catch(() => {
      if (cachedScriptWasmPromise === promise) {
        cachedScriptWasmPromise = null;
      }
    });
    cachedScriptWasmPromise = promise;
  }
  return cachedScriptWasmPromise;
}

// ── Draft <-> LiveDocument Conversion ───────────────────────────────────────

/** Convert a Zustand `ScriptDraft` into the canonical `ScriptLiveDocument` payload. */
export function scriptDraftToLiveDocument(
  draft: ScriptDraft
): ScriptLiveDocument {
  const doc: ScriptLiveDocument = {
    cast: draft.cast,
    sections: draft.sections
  };
  if (draft.setup !== null && draft.setup !== undefined) {
    doc.setup = draft.setup;
  }
  if (draft.creativeContext !== undefined) {
    doc.creative_context = draft.creativeContext;
  }
  if (draft.templateId !== undefined) {
    doc.templateId = draft.templateId;
  }
  if (draft.title.length > 0) {
    doc.name = draft.title;
  }
  if (draft.timelineId !== null) {
    doc.timelineId = draft.timelineId;
  }
  if (draft.storyboardId !== null) {
    doc.storyboardId = draft.storyboardId;
  }
  return doc;
}

/**
 * Convert a server/WASM `ScriptLiveDocument` (either bare or wrapped resource
 * envelope) into a `ScriptDraft`, preserving local store metadata when omitted.
 */
export function liveDocumentToScriptDraft(
  id: string,
  raw: ScriptLiveDocument | Record<string, unknown>,
  current?: ScriptDraft
): ScriptDraft {
  const isWrapped =
    !Array.isArray(raw["sections"]) && isRecord(raw["document"]);
  const inner = isWrapped
    ? (raw["document"] as Record<string, unknown>)
    : (raw as Record<string, unknown>);

  const rawName = isString(raw["name"])
    ? raw["name"]
    : isString(inner["name"])
      ? inner["name"]
      : undefined;
  const title =
    rawName !== undefined
      ? rawName === "Untitled script"
        ? ""
        : rawName
      : (current?.title ?? "");

  const rawTimeline =
    "timelineId" in raw
      ? raw["timelineId"]
      : "timelineId" in inner
        ? inner["timelineId"]
        : undefined;
  const timelineId =
    rawTimeline === null || isString(rawTimeline)
      ? rawTimeline
      : (current?.timelineId ?? null);

  const rawStoryboard =
    "storyboardId" in raw
      ? raw["storyboardId"]
      : "storyboardId" in inner
        ? inner["storyboardId"]
        : undefined;
  const storyboardId =
    rawStoryboard === null || isString(rawStoryboard)
      ? rawStoryboard
      : (current?.storyboardId ?? null);

  const cast = Array.isArray(inner["cast"])
    ? (inner["cast"] as ScriptSpeaker[])
    : [];
  const sections = Array.isArray(inner["sections"])
    ? (inner["sections"] as ScriptSection[])
    : [];

  const draft: ScriptDraft = {
    id,
    title,
    cast,
    sections,
    timelineId,
    storyboardId,
    setup: isRecord(inner["setup"])
      ? (inner["setup"] as unknown as ScriptSetup)
      : null,
    updatedAt: Date.now()
  };

  if (isRecord(inner["creative_context"])) {
    draft.creativeContext = inner["creative_context"] as CreativeContext;
  }
  if (isString(inner["templateId"]) || inner["templateId"] === null) {
    draft.templateId = inner["templateId"];
  }
  return draft;
}

// ── Incremental Delta Diff & Patch Helpers ──────────────────────────────────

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
      : `Script core call failed with status ${status} (${rawCode})`;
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

function diffRowCollection(
  beforeRows: ReadonlyArray<Record<string, unknown>>,
  afterRows: ReadonlyArray<Record<string, unknown>>,
  ordered: boolean,
  omitKeys: ReadonlySet<string> = new Set()
): ScriptRowCollectionDelta | undefined {
  const stripRow = (row: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      if (k !== "id" && !omitKeys.has(k) && v !== undefined) {
        out[k] = v;
      }
    }
    return out;
  };

  const beforeIds: string[] = [];
  const beforeMap = new Map<string, Record<string, unknown>>();
  for (const row of beforeRows) {
    if (isString(row["id"])) {
      beforeIds.push(row["id"]);
      beforeMap.set(row["id"], stripRow(row));
    }
  }

  const afterIds: string[] = [];
  const afterMap = new Map<string, Record<string, unknown>>();
  for (const row of afterRows) {
    if (isString(row["id"])) {
      afterIds.push(row["id"]);
      afterMap.set(row["id"], stripRow(row));
    }
  }

  const removed = beforeIds.filter((id) => !afterMap.has(id));
  const fields: Array<{
    id: string;
    set: Record<string, unknown>;
    unset: string[];
  }> = [];

  for (const id of afterIds) {
    const afterRow = afterMap.get(id)!;
    const prevRow = beforeMap.get(id);
    if (!prevRow) {
      fields.push({ id, set: afterRow, unset: [] });
      continue;
    }
    const set: Record<string, unknown> = {};
    const unset: string[] = [];
    for (const [k, v] of Object.entries(afterRow)) {
      if (!(k in prevRow) || stableJson(prevRow[k]) !== stableJson(v)) {
        set[k] = v;
      }
    }
    for (const k of Object.keys(prevRow)) {
      if (!(k in afterRow)) {
        unset.push(k);
      }
    }
    if (Object.keys(set).length > 0 || unset.length > 0) {
      fields.push({ id, set, unset });
    }
  }

  const orderChanged =
    ordered &&
    (beforeIds.length !== afterIds.length ||
      beforeIds.some((id, i) => id !== afterIds[i]));

  if (removed.length === 0 && fields.length === 0 && !orderChanged) {
    return undefined;
  }
  return {
    ...(removed.length > 0 && { removed }),
    ...(fields.length > 0 && { fields }),
    ...(orderChanged && { order: afterIds })
  };
}

/**
 * Computes a minimal `ScriptDocumentDelta` between two `ScriptLiveDocument`
 * snapshots. Used by `finishReplay()` after a remote rebase or conflict drop.
 */
export function diffScriptLiveDocuments(
  prevDoc: ScriptLiveDocument,
  nextDoc: ScriptLiveDocument
): ScriptDocumentDelta | undefined {
  const prevSections = Array.isArray(prevDoc.sections) ? prevDoc.sections : [];
  const nextSections = Array.isArray(nextDoc.sections) ? nextDoc.sections : [];

  const prevLines = prevSections.flatMap((s) => s.lines ?? []);
  const nextLines = nextSections.flatMap((s) => s.lines ?? []);

  const sectionsDelta = diffRowCollection(
    prevSections as unknown as Record<string, unknown>[],
    nextSections as unknown as Record<string, unknown>[],
    true,
    new Set(["lines"])
  );
  const linesDelta = diffRowCollection(
    prevLines as unknown as Record<string, unknown>[],
    nextLines as unknown as Record<string, unknown>[],
    false
  );

  const prevHasCast = Array.isArray(prevDoc.cast);
  const nextHasCast = Array.isArray(nextDoc.cast);
  let castDelta = diffRowCollection(
    (prevHasCast ? prevDoc.cast : []) as unknown as Record<string, unknown>[],
    (nextHasCast ? nextDoc.cast : []) as unknown as Record<string, unknown>[],
    true
  );
  if (prevHasCast !== nextHasCast) {
    castDelta = { ...(castDelta ?? {}), present: nextHasCast };
  }

  const prevOrderBySec = new Map<string, string[]>(
    prevSections.map((s) => [s.id, (s.lines ?? []).map((l) => l.id)])
  );
  const lineOrder: Array<{ sectionId: string; ids: string[] }> = [];
  for (const sec of nextSections) {
    const nextIds = (sec.lines ?? []).map((l) => l.id);
    const prevIds = prevOrderBySec.get(sec.id);
    if (
      !prevIds ||
      prevIds.length !== nextIds.length ||
      prevIds.some((id, i) => id !== nextIds[i])
    ) {
      lineOrder.push({ sectionId: sec.id, ids: nextIds });
    }
  }

  const metaSet: Record<string, unknown> = {};
  const metaUnset: string[] = [];
  const skipMeta = new Set(["sections", "cast"]);
  for (const [k, v] of Object.entries(nextDoc)) {
    if (skipMeta.has(k) || v === undefined) continue;
    if (!(k in prevDoc) || stableJson(prevDoc[k]) !== stableJson(v)) {
      metaSet[k] = v;
    }
  }
  for (const k of Object.keys(prevDoc)) {
    if (skipMeta.has(k)) continue;
    if (!(k in nextDoc) || nextDoc[k] === undefined) {
      metaUnset.push(k);
    }
  }
  const metaDelta =
    Object.keys(metaSet).length > 0 || metaUnset.length > 0
      ? { set: metaSet, unset: metaUnset }
      : undefined;

  if (
    !sectionsDelta &&
    !linesDelta &&
    !castDelta &&
    lineOrder.length === 0 &&
    !metaDelta
  ) {
    return undefined;
  }

  return {
    kind: "script",
    ...(sectionsDelta && { sections: sectionsDelta }),
    ...(linesDelta && { lines: linesDelta }),
    ...(castDelta && { cast: castDelta }),
    ...(lineOrder.length > 0 && { lineOrder }),
    ...(metaDelta && { meta: metaDelta })
  };
}

function applyRowCollectionPatch<T extends { id: string }>(
  existingRows: readonly T[],
  delta: ScriptRowCollectionDelta
): T[] {
  const byId = new Map<string, Record<string, unknown>>();
  const ids: string[] = [];
  for (const row of existingRows) {
    ids.push(row.id);
    byId.set(row.id, { ...(row as unknown as Record<string, unknown>) });
  }

  let keptIds = ids;
  if (delta.removed && delta.removed.length > 0) {
    const remSet = new Set(delta.removed);
    for (const id of remSet) {
      byId.delete(id);
    }
    keptIds = keptIds.filter((id) => !remSet.has(id));
  }

  if (delta.fields) {
    for (const entry of delta.fields) {
      let row = byId.get(entry.id);
      if (!row) {
        row = { id: entry.id };
        byId.set(entry.id, row);
        keptIds.push(entry.id);
      }
      for (const [k, v] of Object.entries(entry.set)) {
        row[k] = v;
      }
      for (const k of entry.unset) {
        delete row[k];
      }
    }
  }

  const finalOrder = delta.order ?? keptIds;
  const result: T[] = [];
  for (const id of finalOrder) {
    const row = byId.get(id);
    if (row) {
      result.push(row as unknown as T);
    }
  }
  return result;
}

/**
 * Patches a `ScriptDraft` in place from an incremental `ScriptDocumentDelta`,
 * keeping transient store metadata intact.
 */
export function applyScriptDeltaToDraft(
  draft: ScriptDraft,
  delta: ScriptDocumentDelta
): ScriptDraft {
  let nextCast = draft.cast;
  if (delta.cast) {
    nextCast =
      delta.cast.present === false
        ? []
        : applyRowCollectionPatch(draft.cast, delta.cast);
  }

  let nextSections = draft.sections;
  if (delta.sections || delta.lines || delta.lineOrder) {
    // Index existing lines across all sections
    const lineById = new Map<string, Record<string, unknown>>();
    const lineOrderBySec = new Map<string, string[]>();
    const sectionRows: Array<Record<string, unknown> & { id: string }> = [];

    for (const sec of draft.sections) {
      const { lines, ...secFields } = sec;
      sectionRows.push({
        ...(secFields as Record<string, unknown>),
        id: sec.id
      });
      lineOrderBySec.set(
        sec.id,
        lines.map((l) => l.id)
      );
      for (const line of lines) {
        lineById.set(line.id, { ...(line as unknown as Record<string, unknown>) });
      }
    }

    // Apply lines row delta
    if (delta.lines) {
      if (delta.lines.removed) {
        for (const id of delta.lines.removed) {
          lineById.delete(id);
        }
      }
      if (delta.lines.fields) {
        for (const entry of delta.lines.fields) {
          let line = lineById.get(entry.id);
          if (!line) {
            line = { id: entry.id, text: "", takes: [] };
            lineById.set(entry.id, line);
          }
          for (const [k, v] of Object.entries(entry.set)) {
            line[k] = v;
          }
          for (const k of entry.unset) {
            delete line[k];
          }
          if (!Array.isArray(line["takes"])) {
            line["takes"] = [];
          }
          if (typeof line["text"] !== "string") {
            line["text"] = "";
          }
        }
      }
    }

    // Apply section metadata/order delta
    const patchedSections = delta.sections
      ? applyRowCollectionPatch(sectionRows, delta.sections)
      : sectionRows;

    // Apply lineOrder delta
    if (delta.lineOrder) {
      for (const entry of delta.lineOrder) {
        lineOrderBySec.set(entry.sectionId, [...entry.ids]);
      }
    }

    nextSections = patchedSections.map((secRow) => {
      const orderedIds = lineOrderBySec.get(secRow.id) ?? [];
      const lines: ScriptLine[] = [];
      for (const lid of orderedIds) {
        const line = lineById.get(lid);
        if (line) {
          lines.push(line as unknown as ScriptLine);
        }
      }
      const out: ScriptSection = {
        id: secRow.id,
        lines
      };
      if (isString(secRow["title"])) {
        out.title = secRow["title"];
      }
      return out;
    });
  }

  let nextTitle = draft.title;
  let nextTimelineId = draft.timelineId;
  let nextStoryboardId = draft.storyboardId;
  let nextSetup = draft.setup;
  let nextCreativeContext = draft.creativeContext;
  let nextTemplateId = draft.templateId;

  if (delta.meta) {
    for (const [k, v] of Object.entries(delta.meta.set)) {
      if (k === "name" && isString(v)) {
        nextTitle = v === "Untitled script" ? "" : v;
      } else if (k === "timelineId" && (v === null || isString(v))) {
        nextTimelineId = v;
      } else if (k === "storyboardId" && (v === null || isString(v))) {
        nextStoryboardId = v;
      } else if (k === "setup") {
        nextSetup = isRecord(v) ? (v as unknown as ScriptSetup) : null;
      } else if (k === "creative_context") {
        nextCreativeContext = isRecord(v)
          ? (v as CreativeContext)
          : undefined;
      } else if (k === "templateId" && (v === null || isString(v))) {
        nextTemplateId = v;
      }
    }
    for (const k of delta.meta.unset) {
      if (k === "name") {
        nextTitle = "";
      } else if (k === "timelineId") {
        nextTimelineId = null;
      } else if (k === "storyboardId") {
        nextStoryboardId = null;
      } else if (k === "setup") {
        nextSetup = null;
      } else if (k === "creative_context") {
        nextCreativeContext = undefined;
      } else if (k === "templateId") {
        nextTemplateId = undefined;
      }
    }
  }

  const nextDraft: ScriptDraft = {
    id: draft.id,
    title: nextTitle,
    cast: nextCast,
    sections: nextSections,
    timelineId: nextTimelineId,
    storyboardId: nextStoryboardId,
    setup: nextSetup,
    updatedAt: Date.now()
  };
  if (nextCreativeContext !== undefined) {
    nextDraft.creativeContext = nextCreativeContext;
  }
  if (nextTemplateId !== undefined) {
    nextDraft.templateId = nextTemplateId;
  }
  return nextDraft;
}

// ── WASM OptimisticDocumentHandle Adapter ───────────────────────────────────

/**
 * `OptimisticDocumentHandle<ScriptLiveDocument>` backed by two
 * `ScriptDocumentHandle` instances in WASM linear memory (`confirmedHandle`
 * and `optimisticHandle`).
 */
export class WasmScriptOptimisticHandle
  implements OptimisticDocumentHandle<ScriptLiveDocument>
{
  private readonly core: ScriptCoreModule;
  private confirmedHandle: ScriptDocumentHandle;
  private optimisticHandle: ScriptDocumentHandle;
  private replayPrevDoc: ScriptLiveDocument | null = null;
  private pendingResetPrevDoc: ScriptLiveDocument | null = null;
  private postInFlightSnapshotJson: string | null = null;
  private _disposed = false;

  constructor(core: ScriptCoreModule, initialDocument: ScriptLiveDocument) {
    this.core = core;
    const initialJson = JSON.stringify(initialDocument);
    this.confirmedHandle = core.createScriptHandle(initialJson);
    try {
      this.optimisticHandle = core.createScriptHandle(initialJson);
    } catch (error) {
      this.confirmedHandle.dispose();
      throw error;
    }
  }

  get disposed(): boolean {
    return this._disposed;
  }

  private readSnapshot(handle: ScriptDocumentHandle): ScriptLiveDocument {
    const res = handle.getSnapshot(0);
    const envelope = parseJsonRecord(res.json);
    if (res.status !== NT_DOC_STATUS_OK || !envelope || envelope["ok"] !== true) {
      throw new Error(`Failed to read script snapshot from WASM: ${res.json}`);
    }
    if (isString(envelope["snapshot"])) {
      const parsed = parseJsonRecord(envelope["snapshot"]);
      if (parsed) {
        return parsed as ScriptLiveDocument;
      }
    }
    if (isRecord(envelope["document"])) {
      return envelope["document"] as ScriptLiveDocument;
    }
    throw new Error(`Failed to read script snapshot from WASM: ${res.json}`);
  }

  getConfirmedDoc(): ScriptLiveDocument {
    this.assertNotDisposed();
    return this.readSnapshot(this.confirmedHandle);
  }

  getOptimisticDoc(): ScriptLiveDocument {
    this.assertNotDisposed();
    return this.readSnapshot(this.optimisticHandle);
  }

  resetConfirmed(doc: ScriptLiveDocument): void {
    this.assertNotDisposed();
    if (this.pendingResetPrevDoc === null) {
      this.pendingResetPrevDoc = this.readSnapshot(this.optimisticHandle);
    }
    const prevDoc = this.readSnapshot(this.confirmedHandle);
    const mergedDoc: ScriptLiveDocument = { ...doc };
    if (!("name" in mergedDoc) && isString(prevDoc["name"]) && prevDoc["name"].length > 0) {
      mergedDoc.name = prevDoc["name"];
    }
    if (!("timelineId" in mergedDoc) && "timelineId" in prevDoc) {
      mergedDoc.timelineId = prevDoc["timelineId"];
    }
    if (!("storyboardId" in mergedDoc) && "storyboardId" in prevDoc) {
      mergedDoc.storyboardId = prevDoc["storyboardId"];
    }
    const json = JSON.stringify(mergedDoc);
    const nextConfirmed = this.core.createScriptHandle(json);
    let nextOptimistic: ScriptDocumentHandle;
    try {
      nextOptimistic = this.core.createScriptHandle(json);
    } catch (error) {
      nextConfirmed.dispose();
      throw error;
    }
    this.confirmedHandle.dispose();
    this.optimisticHandle.dispose();
    this.confirmedHandle = nextConfirmed;
    this.optimisticHandle = nextOptimistic;
    this.postInFlightSnapshotJson = null;
  }

  applyConfirmedDelta(delta: DocumentDelta): OptimisticConfirmedDeltaResult {
    this.assertNotDisposed();
    const res = this.confirmedHandle.applyDelta(JSON.stringify(delta));
    const envelope = parseJsonRecord(res.json);
    if (res.status !== NT_DOC_STATUS_OK || !envelope || envelope["ok"] !== true) {
      throw new Error(`Failed to apply confirmed script delta: ${res.json}`);
    }
    const inverseDelta = isRecord(envelope["inverseDelta"])
      ? (envelope["inverseDelta"] as DocumentDelta)
      : undefined;
    return { ...(inverseDelta !== undefined && { inverseDelta }) };
  }

  promotePostInFlightToConfirmed(
    spec: OptimisticInFlightSpec
  ): OptimisticConfirmedDeltaResult {
    this.assertNotDisposed();

    if (spec.deltas && spec.deltas.length > 0) {
      let lastInverse: DocumentDelta | undefined;
      for (const delta of spec.deltas) {
        const res = this.applyConfirmedDelta(delta);
        if (res.inverseDelta) {
          lastInverse = res.inverseDelta;
        }
      }
      this.postInFlightSnapshotJson = null;
      return { ...(lastInverse !== undefined && { inverseDelta: lastInverse }) };
    }

    if (spec.kind === "op" && spec.op && spec.idSeed) {
      const res = this.confirmedHandle.applyOp(
        JSON.stringify(spec.op),
        spec.idSeed,
        0
      );
      const envelope = parseJsonRecord(res.json);
      this.postInFlightSnapshotJson = null;
      if (res.status === NT_DOC_STATUS_OK && envelope && envelope["ok"] === true) {
        const inverseDelta = isRecord(envelope["inverseDelta"])
          ? (envelope["inverseDelta"] as DocumentDelta)
          : undefined;
        return { ...(inverseDelta !== undefined && { inverseDelta }) };
      }
    } else if (spec.kind === "batch" && spec.ops && spec.idSeed) {
      const res = this.confirmedHandle.applyBatch(
        JSON.stringify(spec.ops),
        spec.idSeed
      );
      const envelope = parseJsonRecord(res.json);
      this.postInFlightSnapshotJson = null;
      if (res.status === NT_DOC_STATUS_OK && envelope && envelope["ok"] === true) {
        const inverseDelta = isRecord(envelope["inverseDelta"])
          ? (envelope["inverseDelta"] as DocumentDelta)
          : undefined;
        return { ...(inverseDelta !== undefined && { inverseDelta }) };
      }
    }

    if (this.postInFlightSnapshotJson !== null) {
      const nextConfirmed = this.core.createScriptHandle(
        this.postInFlightSnapshotJson
      );
      this.confirmedHandle.dispose();
      this.confirmedHandle = nextConfirmed;
      this.postInFlightSnapshotJson = null;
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
        ? this.optimisticHandle.applyOp(JSON.stringify(args.op), args.idSeed, 0)
        : this.optimisticHandle.applyBatch(
            JSON.stringify(args.ops ?? []),
            args.idSeed
          );
    const envelope = parseJsonRecord(res.json);
    if (res.status !== NT_DOC_STATUS_OK || !envelope || envelope["ok"] !== true) {
      return parseCoreError(res.status, envelope);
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
    if (res.status !== NT_DOC_STATUS_OK || !envelope || envelope["ok"] !== true) {
      return parseCoreError(res.status, envelope);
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
      this.pendingResetPrevDoc ?? this.readSnapshot(this.optimisticHandle);
    this.pendingResetPrevDoc = null;
    const confirmedDoc = this.readSnapshot(this.confirmedHandle);
    const nextOptimistic = this.core.createScriptHandle(
      JSON.stringify(confirmedDoc)
    );
    this.optimisticHandle.dispose();
    this.optimisticHandle = nextOptimistic;
    this.postInFlightSnapshotJson = null;
  }

  markPostInFlightRoot(): void {
    this.postInFlightSnapshotJson = null;
  }

  finishReplay(): DocumentDelta | undefined {
    this.assertNotDisposed();
    const prevDoc = this.replayPrevDoc;
    this.replayPrevDoc = null;
    this.pendingResetPrevDoc = null;
    if (!prevDoc) {
      return undefined;
    }
    const nextDoc = this.readSnapshot(this.optimisticHandle);
    return diffScriptLiveDocuments(prevDoc, nextDoc);
  }

  /** Idempotent disposal (safe across React StrictMode double-unmount). */
  dispose(): void {
    if (this._disposed) {
      return;
    }
    this._disposed = true;
    this.replayPrevDoc = null;
    this.pendingResetPrevDoc = null;
    this.postInFlightSnapshotJson = null;
    this.confirmedHandle.dispose();
    this.optimisticHandle.dispose();
  }

  private assertNotDisposed(): void {
    if (this._disposed) {
      throw new Error("WasmScriptOptimisticHandle has been disposed");
    }
  }
}

// ── ResourceChangeUpdate -> DocumentChangeEvent Translation ─────────────────

/**
 * Translates a WebSocket `resource_change` script frame into the canonical
 * `DocumentChangeEvent` expected by `OptimisticDocumentSession.handleChangeEvent`.
 */
export function resourceChangeToScriptChangeEvent(
  update: ResourceChangeUpdate
): DocumentChangeEvent | null {
  if (update.resource_type !== "script" || !isString(update.resource?.id)) {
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

  const revision = typeof update.revision === "number" ? update.revision : 0;
  const baseRevision =
    typeof update.base_revision === "number"
      ? update.base_revision
      : Math.max(0, revision - 1);
  const parsedTransition = documentTransitionTypeSchema.safeParse(
    update.transition_type
  );

  return {
    kind: "script",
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
    ...(update.delta !== undefined && {
      delta: update.delta as DocumentDelta
    }),
    ...(update.delta_omitted === true && { deltaOmitted: true }),
    ...(update.history !== undefined && { history: update.history }),
    ...(update.ui_hint !== undefined && { uiHint: update.ui_hint })
  };
}

// ── ScriptLiveSession Controller ────────────────────────────────────────────

export interface ScriptLiveOpOptions {
  readonly label?: string;
  readonly groupId?: string;
  readonly allowIndependent?: boolean;
  readonly requiresMutationId?: string;
}

export interface ScriptLiveSessionOptions {
  readonly scriptId: string;
  readonly initialDocument: ScriptLiveDocument;
  readonly initialRevision?: number;
  readonly initialHistory?: DocumentHistorySummary;
  readonly userId?: string;
  readonly editingInstance?: string;
  readonly backend?: DocumentBackend;
  readonly trpcLiveClient?: DocumentsLiveTrpcClient;
  readonly mapTrpcError?: TrpcErrorMapper;
  readonly loadScriptCore?: () => Promise<ScriptCoreModule>;
  readonly fetchInitialSnapshot?: boolean;
  readonly now?: () => number;
  readonly onDelta?: (delta: ScriptDocumentDelta) => void;
  readonly onSnapshotReset?: (doc: ScriptLiveDocument, revision: number) => void;
  readonly onHistoryChange?: (history: DocumentHistorySummary) => void;
  readonly onRevisionChange?: (revision: number) => void;
  readonly onConflict?: (notice: OptimisticConflictNotice) => void;
  readonly onCrossUserUndoRequired?: (prompt: CrossUserUndoPrompt) => void;
  readonly onUiHint?: (hint: DocumentUiHintEvent) => void;
  readonly onInitError?: (
    error: unknown,
    bufferedActions: readonly ScriptBufferedAction[]
  ) => void;
}

export type ScriptBufferedAction =
  | {
      readonly kind: "op";
      readonly op: ScriptOperation;
      readonly options?: ScriptLiveOpOptions;
    }
  | {
      readonly kind: "batch";
      readonly ops: readonly ScriptOperation[];
      readonly options?: ScriptLiveOpOptions;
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

export class ScriptLiveSession {
  readonly scriptId: string;
  readonly editingInstance: string;
  readonly ready: Promise<void>;

  private readonly userId: string;
  private readonly backend: DocumentBackend;
  private readonly now?: () => number;
  private readonly onDelta?: (delta: ScriptDocumentDelta) => void;
  private readonly onSnapshotReset?: (
    doc: ScriptLiveDocument,
    revision: number
  ) => void;
  private readonly onHistoryChange?: (history: DocumentHistorySummary) => void;
  private readonly onRevisionChange?: (revision: number) => void;
  private readonly onConflict?: (notice: OptimisticConflictNotice) => void;
  private readonly onCrossUserUndoRequired?: (
    prompt: CrossUserUndoPrompt
  ) => void;
  private readonly onUiHint?: (hint: DocumentUiHintEvent) => void;
  private readonly onInitError?: (
    error: unknown,
    bufferedActions: readonly ScriptBufferedAction[]
  ) => void;

  private handle: WasmScriptOptimisticHandle | null = null;
  private session: OptimisticDocumentSession<ScriptLiveDocument> | null = null;
  private bufferedActions: ScriptBufferedAction[] = [];
  private latestHistory: DocumentHistorySummary;
  private latestRevision: number;
  private unregisterRegistry: (() => void) | null = null;
  private initError: unknown = null;
  private disposed = false;

  constructor(options: ScriptLiveSessionOptions) {
    this.scriptId = options.scriptId;
    this.userId = options.userId ?? "current";
    this.editingInstance =
      options.editingInstance ?? scriptEditingInstanceFor(options.scriptId);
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

    this.unregisterRegistry = registerScriptLiveSession(this.scriptId, this);

    const loadCore = options.loadScriptCore ?? loadScriptWasmModule;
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

  private async initialize(
    loadCore: () => Promise<ScriptCoreModule>,
    initialDocument: ScriptLiveDocument,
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
            .getSnapshot<ScriptLiveDocument>({
              userId: this.userId,
              kind: "script",
              id: this.scriptId
            })
            .catch(() => null)
        : Promise.resolve(null)
    ]);

    if (this.disposed) {
      return;
    }

    if (
      snapshot &&
      isRecord(snapshot.document) &&
      typeof snapshot.revision === "number"
    ) {
      baseDoc = { ...snapshot.document };
      if (
        !("name" in baseDoc) &&
        isString(initialDocument.name) &&
        initialDocument.name.length > 0
      ) {
        baseDoc.name = initialDocument.name;
      }
      if (!("timelineId" in baseDoc) && "timelineId" in initialDocument) {
        baseDoc.timelineId = initialDocument.timelineId;
      }
      if (!("storyboardId" in baseDoc) && "storyboardId" in initialDocument) {
        baseDoc.storyboardId = initialDocument.storyboardId;
      }
      baseRevision = snapshot.revision;
      baseHistory = snapshot.history
        ? { ...snapshot.history }
        : { ...EMPTY_DOCUMENT_HISTORY_SUMMARY };
      this.latestRevision = baseRevision;
      this.latestHistory = baseHistory;
      this.onSnapshotReset?.(baseDoc, baseRevision);
      this.onRevisionChange?.(baseRevision);
      this.onHistoryChange?.(baseHistory);
    }

    const handle = new WasmScriptOptimisticHandle(core, baseDoc);
    if (this.disposed) {
      handle.dispose();
      return;
    }

    const session = new OptimisticDocumentSession<ScriptLiveDocument>({
      backend: this.backend,
      handle,
      kind: "script",
      id: this.scriptId,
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
        if (delta.kind === "script") {
          this.onDelta?.(delta as ScriptDocumentDelta);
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
    for (const action of queued) {
      if (this.disposed) break;
      switch (action.kind) {
        case "op":
          this.applyOp(action.op, action.options);
          break;
        case "batch":
          this.applyBatch(action.ops, action.options);
          break;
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

  /** Reconcile confirmed and optimistic handles against the backend snapshot/deltas. */
  async reconcile(): Promise<void> {
    await this.ready;
    if (this.disposed || !this.session) {
      return;
    }
    const nextRev = this.session.getConfirmedRevision() + 1;
    this.session.handleChangeEvent({
      kind: "script",
      id: this.scriptId,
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

  getOptimisticDoc(): ScriptLiveDocument | null {
    return this.session ? this.session.getOptimisticDoc() : null;
  }

  getConfirmedDoc(): ScriptLiveDocument | null {
    return this.session ? this.session.getConfirmedDoc() : null;
  }

  /** Apply a single canonical script op optimistically in 0 ms. */
  applyOp(
    op: ScriptOperation,
    options?: ScriptLiveOpOptions
  ): OptimisticApplyResult | null {
    if (this.disposed) {
      return null;
    }
    if (!this.session) {
      this.bufferedActions.push({ kind: "op", op, options });
      return null;
    }
    return this.session.applyOp({
      op,
      label: options?.label,
      groupId: options?.groupId,
      allowIndependent: options?.allowIndependent,
      requiresMutationId: options?.requiresMutationId
    });
  }

  /** Apply an atomic batch of canonical script ops optimistically in 0 ms. */
  applyBatch(
    ops: readonly ScriptOperation[],
    options?: ScriptLiveOpOptions
  ): OptimisticApplyResult | null {
    if (this.disposed || ops.length === 0) {
      return null;
    }
    if (!this.session) {
      this.bufferedActions.push({ kind: "batch", ops: [...ops], options });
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
    const event = resourceChangeToScriptChangeEvent(update);
    if (!event || event.id !== this.scriptId) {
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
      throw new Error("ScriptLiveSession has been disposed");
    }
    await this.flush();
    return this.backend.checkpoint({
      userId: this.userId,
      kind: "script",
      id: this.scriptId,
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
      kind: "script",
      id: this.scriptId,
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
    this.unregisterRegistry?.();
    this.unregisterRegistry = null;
    this.session?.dispose();
    this.session = null;
    this.handle?.dispose();
    this.handle = null;
  }
}

export function createScriptLiveSession(
  options: ScriptLiveSessionOptions
): ScriptLiveSession {
  return new ScriptLiveSession(options);
}

// ── Active Live Script Session Registry (for ResourceChangeBus WS routing) ──

const activeScriptLiveSessions = new Map<string, ScriptLiveSession>();

export function registerScriptLiveSession(
  scriptId: string,
  session: ScriptLiveSession
): () => void {
  activeScriptLiveSessions.set(scriptId, session);
  return () => {
    if (activeScriptLiveSessions.get(scriptId) === session) {
      activeScriptLiveSessions.delete(scriptId);
    }
  };
}

export function getScriptLiveSession(
  scriptId: string
): ScriptLiveSession | undefined {
  return activeScriptLiveSessions.get(scriptId);
}

/**
 * Routes an incoming WebSocket `resource_change` event to an active
 * `ScriptLiveSession`, returning `true` when the live session handled it.
 */
export function dispatchScriptLiveResourceChange(
  update: ResourceChangeUpdate
): boolean {
  if (update.resource_type !== "script" || !isString(update.resource?.id)) {
    return false;
  }
  const session = activeScriptLiveSessions.get(update.resource.id);
  if (!session || session.isDisposed()) {
    return false;
  }
  return session.handleResourceChange(update);
}

/**
 * Reconciles a single active `ScriptLiveSession` by `scriptId`.
 * Returns `true` when an active non-disposed session was found and reconciled.
 */
export async function reconcileScriptLiveSession(
  scriptId: string
): Promise<boolean> {
  const session = activeScriptLiveSessions.get(scriptId);
  if (!session || session.isDisposed()) {
    return false;
  }
  await session.reconcile();
  return true;
}

/** Reconcile every active `ScriptLiveSession` after reconnect or unversioned update. */
export async function reconcileAllScriptLiveSessions(): Promise<void> {
  const sessions = Array.from(activeScriptLiveSessions.values()).filter(
    (s) => !s.isDisposed()
  );
  await Promise.allSettled(sessions.map((s) => s.reconcile()));
}
