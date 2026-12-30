/**
 * Unified lazy-loaded `extras.wasm` optimistic live document session for the
 * Web UI covering all 6 Phase 5 document kinds:
 * `image_document` (`sketch`), `application`, `jsscript`, `game`, `model3d`,
 * and `text-document` (D2 §2–3, D5 §1–2, D7 Phase 5).
 *
 * Initial page load stays code-split: `@nodetool-ai/document-cores-wasm/extras`
 * (`extras.wasm`) is only loaded via dynamic `import()` when a server-backed
 * extra document session starts.
 */
import type {
  ExtraCoreModule,
  ExtraDocumentHandle,
  ExtraDocumentKindInput
} from "@nodetool-ai/document-cores-wasm/extras";
import { documentConflictCodeSchema, type ApplicationOperation, type DocumentDelta, type DocumentOperation, type ExtraDocumentDelta, type GameOperation, type JsScriptDocumentDelta, type JsScriptOperation, type Model3dOperation, type SketchOperation, type TextDocumentOperation } from "@nodetool-ai/protocol";
import { type OptimisticConfirmedDeltaResult, type OptimisticDocumentHandle, type OptimisticHandleApplyResult, type OptimisticInFlightSpec } from "@nodetool-ai/document-client";
import { isRecord, isString } from "./predicates.js";

import { jsScriptOpsHaveOrderChanges } from "./extrasCode.js";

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

// ── Lazy Code-Split WASM Loader ─────────────────────────────────────────────

let cachedExtraWasmPromise: Promise<ExtraCoreModule> | null = null;

/**
 * Dynamically imports `@nodetool-ai/document-cores-wasm/extras` and instantiates the
 * code-split `extras.wasm` module once per page.
 */
export async function loadExtraWasmModule(): Promise<ExtraCoreModule> {
  if (!cachedExtraWasmPromise) {
    const promise = import("@nodetool-ai/document-cores-wasm/extras").then((mod) =>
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

