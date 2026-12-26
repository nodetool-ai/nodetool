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
    cachedExtraWasmPromise = import("@nodetool-ai/document-cores-wasm").then(
      (mod) => mod.loadExtraWasmCore()
    );
  }
  return cachedExtraWasmPromise;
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
      const inputs = diffKeyedArray(prevObj["inputs"], nextObj["inputs"], "name");
      const outputs = diffKeyedArray(
        prevObj["outputs"],
        nextObj["outputs"],
        "name"
      );
      const tests = diffKeyedArray(prevObj["tests"], nextObj["tests"], "name");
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
      const meta = diffMetaKeys(prevObj, nextObj, new Set(["scenes", "assets"]));
      return {
        kind: "game",
        ...(scenes && { scenes }),
        ...(meta && { meta })
      } as ExtraDocumentDelta;
    }
    case "model3d": {
      const objects = diffKeyedArray(
        prevObj["objects"],
        nextObj["objects"],
        "id"
      );
      const selChanged =
        stableJson(prevObj["selectedTarget"]) !==
        stableJson(nextObj["selectedTarget"]);
      const meta = diffMetaKeys(
        prevObj,
        nextObj,
        new Set(["objects", "selectedTarget"])
      );
      return {
        kind: "model3d",
        ...(objects && { objects }),
        ...(selChanged && {
          selectedTarget: isString(nextObj["selectedTarget"])
            ? nextObj["selectedTarget"]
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
  private replayPrevDoc: TDoc | null = null;
  private _disposed = false;

  constructor(
    kind: ExtraLiveDocumentKind,
    core: ExtraCoreModule,
    initialDocument: TDoc
  ) {
    this.kind = kind;
    this.core = core;
    const initialJson = JSON.stringify(initialDocument);
    this.confirmedHandle = core.createExtraHandle(kind, initialJson);
    try {
      this.optimisticHandle = core.createExtraHandle(kind, initialJson);
    } catch (error) {
      this.confirmedHandle.dispose();
      throw error;
    }
  }

  get disposed(): boolean {
    return this._disposed;
  }

  private readSnapshot(handle: ExtraDocumentHandle): TDoc {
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
        return parsed as unknown as TDoc;
      }
    }
    if (isRecord(envelope["document"])) {
      return envelope["document"] as unknown as TDoc;
    }
    throw new Error(
      `Failed to read ${this.kind} snapshot from WASM: ${res.json}`
    );
  }

  getConfirmedDoc(): TDoc {
    this.assertNotDisposed();
    return this.readSnapshot(this.confirmedHandle);
  }

  getOptimisticDoc(): TDoc {
    this.assertNotDisposed();
    return this.readSnapshot(this.optimisticHandle);
  }

  resetConfirmed(doc: TDoc): void {
    this.assertNotDisposed();
    const json = JSON.stringify(doc);
    const nextConfirmed = this.core.createExtraHandle(this.kind, json);
    let nextOptimistic: ExtraDocumentHandle;
    try {
      nextOptimistic = this.core.createExtraHandle(this.kind, json);
    } catch (error) {
      nextConfirmed.dispose();
      throw error;
    }
    this.confirmedHandle.dispose();
    this.optimisticHandle.dispose();
    this.confirmedHandle = nextConfirmed;
    this.optimisticHandle = nextOptimistic;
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
    this.replayPrevDoc = this.readSnapshot(this.optimisticHandle);
    const confirmedDoc = this.readSnapshot(this.confirmedHandle);
    const nextOptimistic = this.core.createExtraHandle(
      this.kind,
      JSON.stringify(confirmedDoc)
    );
    this.optimisticHandle.dispose();
    this.optimisticHandle = nextOptimistic;
  }

  markPostInFlightRoot(): void {
    // No-op: confirmed promotions apply deltas or ops directly inside WASM.
  }

  finishReplay(): DocumentDelta | undefined {
    this.assertNotDisposed();
    const prevDoc = this.replayPrevDoc;
    this.replayPrevDoc = null;
    if (!prevDoc) {
      return undefined;
    }
    const nextDoc = this.readSnapshot(this.optimisticHandle);
    return diffExtraDocuments(this.kind, prevDoc, nextDoc, this.core);
  }

  /** Idempotent disposal (safe across React StrictMode double-unmount). */
  dispose(): void {
    if (this._disposed) {
      return;
    }
    this._disposed = true;
    this.replayPrevDoc = null;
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

  return {
    kind,
    id: update.resource.id,
    revision,
    baseRevision,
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
  readonly onConflict?: (notice: OptimisticConflictNotice) => void;
  readonly onCrossUserUndoRequired?: (prompt: CrossUserUndoPrompt) => void;
  readonly onUiHint?: (hint: DocumentUiHintEvent) => void;
}

type BufferedExtraAction =
  | {
      readonly kind: "op";
      readonly op: DocumentOperation;
      readonly options?: ExtraLiveOpOptions;
    }
  | {
      readonly kind: "batch";
      readonly ops: readonly DocumentOperation[];
      readonly options?: ExtraLiveOpOptions;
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
  private readonly onConflict?: (notice: OptimisticConflictNotice) => void;
  private readonly onCrossUserUndoRequired?: (
    prompt: CrossUserUndoPrompt
  ) => void;
  private readonly onUiHint?: (hint: DocumentUiHintEvent) => void;

  private handle: WasmExtraOptimisticHandle<TDoc> | null = null;
  private session: OptimisticDocumentSession<TDoc> | null = null;
  private bufferedActions: BufferedExtraAction[] = [];
  private latestHistory: DocumentHistorySummary;
  private latestRevision: number;
  private unregisterRegistry: (() => void) | null = null;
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

    this.latestRevision = options.initialRevision ?? 0;
    this.latestHistory = options.initialHistory
      ? { ...options.initialHistory }
      : { ...EMPTY_DOCUMENT_HISTORY_SUMMARY };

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
    );
  }

  private async initialize(
    loadCore: () => Promise<ExtraCoreModule>,
    initialDocument: TDoc,
    fetchInitialSnapshot: boolean
  ): Promise<void> {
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

    if (
      snapshot &&
      isRecord(snapshot.document) &&
      typeof snapshot.revision === "number"
    ) {
      baseDoc = snapshot.document;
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

    const handle = new WasmExtraOptimisticHandle<TDoc>(this.kind, core, baseDoc);
    if (this.disposed) {
      handle.dispose();
      return;
    }

    const session = new OptimisticDocumentSession<TDoc>({
      backend: this.backend,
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

  /** Apply an atomic batch of canonical ops optimistically in 0 ms inside `extras.wasm`. */
  applyBatch(
    ops: readonly DocumentOperation[],
    options?: ExtraLiveOpOptions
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
