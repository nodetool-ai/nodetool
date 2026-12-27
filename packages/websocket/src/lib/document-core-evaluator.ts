/**
 * Native N-API / WASM `DocumentCoreEvaluator` wrapping `@nodetool-ai/document-cores`
 * for `WorkspaceDocumentBackend` (D2 §1, D2 §2, D3 §2, D4 §1, D5 §1–2).
 *
 * Executes stateless per-call transitions for all 10 document kinds
 * (`workflow`, `script`, `storyboard`, `timeline`, `image_document`/`sketch`,
 * `application`, `jsscript`, `game`, `model3d`, `text-document`) through the
 * shared Qt-free C++20 cores via the native N-API v8 addon (with automatic or
 * explicit `forceWasm: true` fallback to `@nodetool-ai/document-cores-wasm`),
 * eliminating TypeScript reducer duplication while keeping zero resident
 * per-tenant handles alive on Cloud servers.
 */
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  NT_DOC_STATUS,
  loadExtraCore,
  loadScriptCore,
  loadStoryboardCore,
  loadTimelineCore,
  loadWorkflowCore,
  tryLoadNapiExtraCore,
  tryLoadNapiScriptCore,
  tryLoadNapiStoryboardCore,
  tryLoadNapiTimelineCore,
  tryLoadNapiWorkflowCore,
  type DocumentCoreBackendKind,
  type DocumentCoreCallResult,
  type ExtraCoreModule,
  type ExtraDocumentKindInput,
  type LoadDocumentCoreOptions
} from "@nodetool-ai/document-cores";
import type {
  DocumentCoreApplyPayloadArgs,
  DocumentCoreApplyPayloadResult,
  DocumentCoreBatchEvalArgs,
  DocumentCoreComposeForwardArgs,
  DocumentCoreEvaluator,
  DocumentCoreOpEvalArgs,
  DocumentCoreRebaseOpArgs,
  DocumentCoreTransitionResult
} from "@nodetool-ai/document-services/backend";
import {
  classifyTimelineDeltaDomain,
  documentConflictCodeSchema,
  isRecord,
  isString,
  type DocumentConflictCode,
  type DocumentDelta,
  type LiveDocumentKind,
  type TimelineDocumentDelta,
  type TimelineMutationDomain
} from "@nodetool-ai/protocol";
import {
  composePatchTransitionPayloads,
  extractTextContent,
  isSupportedPatchFormat,
  parseSnapshotRefPayload
} from "./document-patch-reducers.js";
import {
  resolveUndoBlobStoreForProject,
  sha256HexOfBytes,
  type UndoBlobStore
} from "./document-undo-blobs.js";

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8");

export interface NativeDocumentCoreEvaluatorOptions {
  /** Force the WebAssembly fallback instead of attempting the native N-API addon. */
  readonly forceWasm?: boolean;
  /** Explicit backend preference (`"napi"` requires native addon; `"wasm"` forces WASM). */
  readonly preferBackend?: DocumentCoreBackendKind;
  /** Explicit path to a built `nodetool_document_cores_napi.node` addon. */
  readonly napiPath?: string;
  /** Optional pre-fetched `.wasm` bytes forwarded to `@nodetool-ai/document-cores-wasm`. */
  readonly wasmBinary?: Uint8Array;
  /** Optional `UndoBlobStore` resolver for `snapshot_ref` undo/redo payloads (`model3d`, `sketch`, `game`). */
  readonly resolveUndoBlobStore?: (ctx: {
    readonly userId?: string;
    readonly projectId?: string;
  }) => Promise<UndoBlobStore | null> | UndoBlobStore | null;
}

export interface NativeDocumentCoreApplyPayloadArgs
  extends DocumentCoreApplyPayloadArgs {
  /** Locked row owner user ID for resolving content-addressed undo blobs (BE-15). */
  readonly ownerUserId?: string;
  /** Optional caller/row user ID fallback for resolving undo blobs (BE-15). */
  readonly userId?: string;
  /** Locked row project ID for resolving content-addressed undo blobs (BE-15). */
  readonly projectId?: string;
  /** Optional per-call `UndoBlobStore` resolver overriding evaluator defaults (BE-15). */
  readonly resolveUndoBlobStore?: NativeDocumentCoreEvaluatorOptions["resolveUndoBlobStore"];
}

export type NativeDocumentCoreApplyPayloadResult =
  | (Extract<DocumentCoreApplyPayloadResult, { ok: true }> & {
      /** True when no verified incremental delta could be emitted; callers must recover via snapshot (BE-9). */
      readonly deltaOmitted?: boolean;
    })
  | Extract<DocumentCoreApplyPayloadResult, { ok: false }>;

export interface DocumentCoreComposeInverseArgs {
  readonly kind: LiveDocumentKind;
  readonly payloadFormat: DocumentCoreComposeForwardArgs["payloadFormat"];
  readonly nextPayloadFormat?: DocumentCoreComposeForwardArgs["payloadFormat"];
  readonly earlierInversePayload: string;
  readonly nextInversePayload: string;
  readonly beforeDocument?: unknown;
  readonly afterDocument?: unknown;
}

export interface DocumentCoreComposeTransitionArgs {
  readonly kind: LiveDocumentKind;
  readonly earlierPayloadFormat: DocumentCoreComposeForwardArgs["payloadFormat"];
  readonly nextPayloadFormat: DocumentCoreComposeForwardArgs["payloadFormat"];
  readonly earlierForwardPayload: string;
  readonly earlierInversePayload: string;
  readonly nextForwardPayload: string;
  readonly nextInversePayload: string;
  readonly beforeDocument?: unknown;
  readonly afterDocument?: unknown;
}

export interface ComposedNativeTransitionPayloads {
  readonly payloadFormat: DocumentCoreComposeForwardArgs["payloadFormat"];
  readonly forwardPayload: string;
  readonly inversePayload: string;
}

export interface NativeDocumentCoreEvaluator extends DocumentCoreEvaluator {
  /** Resolves and returns the active native core backend (`"napi"` or `"wasm"`). */
  getBackendKind(): Promise<DocumentCoreBackendKind>;
  /**
   * Apply a stored undo/redo payload with explicit locked-row ownership context
   * and verified delta generation / `deltaOmitted` fallback (BE-9, BE-15).
   */
  applyUndoPayload(
    args: NativeDocumentCoreApplyPayloadArgs
  ): Promise<NativeDocumentCoreApplyPayloadResult>;
  /**
   * Compose two sequential inverse payloads (`inv2` then `inv1`, i.e. `S2->S1->S0`).
   * Returns `null` when the format or delta cannot be reversibly composed (BE-10).
   */
  composeInversePayload(args: DocumentCoreComposeInverseArgs): string | null;
  /**
   * Compose both forward and inverse payloads for coalescing. Returns `null`
   * when coalescing cannot produce a reversible transition (BE-10).
   */
  composeTransitionPayloads(
    args: DocumentCoreComposeTransitionArgs
  ): ComposedNativeTransitionPayloads | null;
}

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const DEV_NAPI_ADDON_CANDIDATES = [
  resolve(MODULE_DIR, "../../../../native/document-cores/build/nodetool_document_cores_napi.node"),
  resolve(MODULE_DIR, "../../../../../native/document-cores/build/nodetool_document_cores_napi.node")
];

function findDevNapiAddonPath(): string | undefined {
  return DEV_NAPI_ADDON_CANDIDATES.find((candidate) => existsSync(candidate));
}

function parseEnvelope(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function mapNativeError(
  res: DocumentCoreCallResult,
  envelope: Record<string, unknown> | null
): Extract<DocumentCoreTransitionResult, { ok: false }> {
  const errObj = envelope && isRecord(envelope["error"]) ? envelope["error"] : null;
  const rawCode =
    errObj && isString(errObj["code"]) && errObj["code"].length > 0
      ? errObj["code"]
      : res.status === NT_DOC_STATUS.ERR_OUT_OF_MEMORY
        ? "out_of_memory"
        : "native_core_error";
  const message =
    errObj && isString(errObj["message"]) && errObj["message"].length > 0
      ? errObj["message"]
      : `Document core call failed with status ${res.status} (${rawCode})`;
  const failedIndex =
    errObj && typeof errObj["failedIndex"] === "number" && Number.isInteger(errObj["failedIndex"])
      ? errObj["failedIndex"]
      : undefined;

  const parsedConflict = documentConflictCodeSchema.safeParse(rawCode);
  const errorCode: DocumentConflictCode | "validation" = parsedConflict.success
    ? parsedConflict.data
    : "validation";

  return {
    ok: false,
    errorCode,
    message,
    ...(failedIndex !== undefined && { failedIndex }),
    details: { code: rawCode }
  };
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

type ExtraNativeKind =
  | "image_document"
  | "application"
  | "jsscript"
  | "game"
  | "model3d"
  | "text-document";

type SupportedNativeKind =
  | "workflow"
  | "script"
  | "storyboard"
  | "timeline"
  | ExtraNativeKind;

function isExtraNativeKind(kind: LiveDocumentKind): kind is ExtraNativeKind {
  return (
    kind === "image_document" ||
    kind === "application" ||
    kind === "jsscript" ||
    kind === "game" ||
    kind === "model3d" ||
    kind === "text-document"
  );
}

function isSupportedNativeKind(kind: LiveDocumentKind): kind is SupportedNativeKind {
  return (
    kind === "workflow" ||
    kind === "script" ||
    kind === "storyboard" ||
    kind === "timeline" ||
    isExtraNativeKind(kind)
  );
}

function isModel3dAssetEnvelope(doc: unknown): doc is Record<string, unknown> {
  return (
    isRecord(doc) &&
    !Array.isArray(doc["objects"]) &&
    ("scene" in doc || "content_type" in doc || "workspace_path" in doc)
  );
}

function deepEqualValues(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqualValues(a[i], b[i])) return false;
    }
    return true;
  }
  if (isRecord(a) && isRecord(b)) {
    const keysA = Object.keys(a).filter((k) => a[k] !== undefined);
    const keysB = Object.keys(b).filter((k) => b[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
      if (!Object.hasOwn(b, key) || !deepEqualValues(a[key], b[key])) {
        return false;
      }
    }
    return true;
  }
  return false;
}

function model3dMissingSceneError(): Extract<
  DocumentCoreTransitionResult,
  { ok: false }
> {
  return {
    ok: false,
    errorCode: "validation",
    message:
      "Model3D scene operation requires a hydrated scene or GLB codec; cannot synthesize an empty scene for a model asset without scene data",
    details: { code: "model3d_codec_unavailable", reason: "missing_scene" }
  };
}

function unwrapExtraDocumentInput(
  kind: ExtraNativeKind,
  document: unknown
):
  | {
      readonly ok: true;
      readonly coreInputJson: string;
      readonly model3dEnvelope: Record<string, unknown> | null;
    }
  | {
      readonly ok: false;
      readonly error: Extract<DocumentCoreTransitionResult, { ok: false }>;
    } {
  if (kind === "model3d" && isModel3dAssetEnvelope(document)) {
    if (!isRecord(document["scene"])) {
      return {
        ok: false,
        error: model3dMissingSceneError()
      };
    }
    return {
      ok: true,
      coreInputJson: JSON.stringify(document["scene"]),
      model3dEnvelope: document
    };
  }
  return {
    ok: true,
    coreInputJson: JSON.stringify(document),
    model3dEnvelope: null
  };
}

function finalizeExtraDocument(
  kind: ExtraNativeKind,
  rawNextDoc: unknown,
  model3dEnvelope: Record<string, unknown> | null
): {
  readonly nextDocument: unknown;
  readonly nextDocumentJson: string;
  readonly fileBytes?: Uint8Array;
} {
  if (kind === "model3d" && model3dEnvelope !== null) {
    const wrapped = { ...model3dEnvelope, scene: rawNextDoc };
    return {
      nextDocument: wrapped,
      nextDocumentJson: JSON.stringify(wrapped)
    };
  }
  if (kind === "text-document") {
    const text = extractTextContent(rawNextDoc);
    const bytes = utf8Encoder.encode(text);
    const contentHash = sha256HexOfBytes(bytes);
    const normalized = isRecord(rawNextDoc)
      ? { ...rawNextDoc, text, content: text, content_hash: contentHash }
      : { text, content: text, content_hash: contentHash };
    return {
      nextDocument: normalized,
      nextDocumentJson: JSON.stringify(normalized),
      fileBytes: bytes
    };
  }
  if (kind === "game") {
    const formatted = JSON.stringify(rawNextDoc, null, 2);
    return {
      nextDocument: rawNextDoc,
      nextDocumentJson: formatted,
      fileBytes: utf8Encoder.encode(formatted)
    };
  }
  return {
    nextDocument: rawNextDoc,
    nextDocumentJson: JSON.stringify(rawNextDoc)
  };
}

function mapTransitionResult(
  kind: SupportedNativeKind,
  res: DocumentCoreCallResult,
  model3dEnvelope: Record<string, unknown> | null = null,
  beforeDocument?: unknown
): DocumentCoreTransitionResult {
  const envelope = parseEnvelope(res.json);
  if (res.status !== NT_DOC_STATUS.OK || !envelope || envelope["ok"] !== true) {
    return mapNativeError(res, envelope);
  }
  const finalized = isExtraNativeKind(kind)
    ? finalizeExtraDocument(kind, envelope["document"], model3dEnvelope)
    : {
        nextDocument: envelope["document"],
        nextDocumentJson: JSON.stringify(envelope["document"])
      };
  const delta = isRecord(envelope["delta"])
    ? (envelope["delta"] as DocumentDelta)
    : undefined;
  const rawInverseDelta = isRecord(envelope["inverseDelta"])
    ? envelope["inverseDelta"]
    : { kind };
  const inverseDelta: Record<string, unknown> = { ...rawInverseDelta };
  // Preserve pre-edit baseline for coalesced `groupId` undo on unified-diff kinds
  // (`jsscript` / `text-document`), where a coalesced follow-up edit keeps the
  // first entry's `inverse_payload` intact while advancing the document text.
  if (kind === "text-document" && beforeDocument !== undefined) {
    const beforeText = extractTextContent(beforeDocument);
    if (beforeText.length <= 512 * 1024) {
      inverseDelta["beforeText"] = beforeText;
    }
  } else if (
    kind === "jsscript" &&
    isRecord(beforeDocument) &&
    isString(beforeDocument["code"]) &&
    isRecord(inverseDelta["code"]) &&
    beforeDocument["code"].length <= 512 * 1024
  ) {
    inverseDelta["code"] = {
      ...inverseDelta["code"],
      beforeCode: beforeDocument["code"]
    };
  }
  const idMap = extractIdMap(envelope["idMap"]);
  let changed = envelope["changed"] === true;
  if (changed && beforeDocument !== undefined) {
    if (kind === "text-document") {
      changed =
        extractTextContent(beforeDocument) !==
        extractTextContent(finalized.nextDocument);
    } else if (deepEqualValues(beforeDocument, finalized.nextDocument)) {
      changed = false;
    }
  }
  const nextDocument =
    !changed && beforeDocument !== undefined
      ? beforeDocument
      : finalized.nextDocument;
  const nextDocumentJson =
    !changed && beforeDocument !== undefined
      ? kind === "game"
        ? JSON.stringify(beforeDocument, null, 2)
        : JSON.stringify(beforeDocument)
      : finalized.nextDocumentJson;

  return {
    ok: true,
    changed,
    nextDocument,
    nextDocumentJson,
    ...(changed && finalized.fileBytes !== undefined && {
      fileBytes: finalized.fileBytes
    }),
    payloadFormat: "delta",
    forwardPayload: JSON.stringify(delta ?? { kind }),
    inversePayload: JSON.stringify(inverseDelta),
    ...(delta !== undefined && { delta }),
    ...(idMap !== undefined && { idMap })
  };
}

interface WorkflowSectionDelta {
  removed: string[];
  upserted: Record<string, unknown>[];
}

function mergeArraySection(
  earlier: unknown,
  next: unknown
): WorkflowSectionDelta | undefined {
  const earlierObj = isRecord(earlier) ? earlier : null;
  const nextObj = isRecord(next) ? next : null;
  if (!earlierObj && !nextObj) {
    return undefined;
  }

  const removed = new Set<string>();
  const upserted = new Map<string, Record<string, unknown>>();

  const applySection = (section: Record<string, unknown> | null): void => {
    if (!section) return;
    if (Array.isArray(section["removed"])) {
      for (const id of section["removed"]) {
        if (isString(id)) {
          upserted.delete(id);
          removed.add(id);
        }
      }
    }
    if (Array.isArray(section["upserted"])) {
      for (const item of section["upserted"]) {
        if (isRecord(item) && isString(item["id"])) {
          removed.delete(item["id"]);
          upserted.set(item["id"], item);
        }
      }
    }
  };

  applySection(earlierObj);
  applySection(nextObj);

  return {
    removed: [...removed],
    upserted: [...upserted.values()]
  };
}

function mergeMetaSection(
  earlier: unknown,
  next: unknown
): { set: Record<string, unknown>; unset: string[] } | undefined {
  const earlierObj = isRecord(earlier) ? earlier : null;
  const nextObj = isRecord(next) ? next : null;
  if (!earlierObj && !nextObj) {
    return undefined;
  }

  const set: Record<string, unknown> = {};
  const unset = new Set<string>();

  const applyMeta = (meta: Record<string, unknown> | null): void => {
    if (!meta) return;
    if (Array.isArray(meta["unset"])) {
      for (const key of meta["unset"]) {
        if (isString(key)) {
          delete set[key];
          unset.add(key);
        }
      }
    }
    if (isRecord(meta["set"])) {
      for (const [key, value] of Object.entries(meta["set"])) {
        unset.delete(key);
        set[key] = value;
      }
    }
  };

  applyMeta(earlierObj);
  applyMeta(nextObj);

  return {
    set,
    unset: [...unset]
  };
}

function composeWorkflowDeltas(
  earlierForwardPayload: string,
  nextForwardPayload: string
): string {
  const earlier = parseEnvelope(earlierForwardPayload);
  const next = parseEnvelope(nextForwardPayload);
  if (
    !earlier ||
    !next ||
    earlier["kind"] !== "workflow" ||
    next["kind"] !== "workflow"
  ) {
    return nextForwardPayload;
  }

  const composed: Record<string, unknown> = { kind: "workflow" };
  const nodes = mergeArraySection(earlier["nodes"], next["nodes"]);
  if (nodes) composed["nodes"] = nodes;
  const edges = mergeArraySection(earlier["edges"], next["edges"]);
  if (edges) composed["edges"] = edges;
  const links = mergeArraySection(earlier["links"], next["links"]);
  if (links) composed["links"] = links;
  const meta = mergeMetaSection(earlier["meta"], next["meta"]);
  if (meta) composed["meta"] = meta;

  return JSON.stringify(composed);
}

function mergeObjectDelta(
  earlier: unknown,
  next: unknown
): { set: Record<string, unknown>; unset: string[]; present?: boolean } | undefined {
  const earlierObj = isRecord(earlier) ? earlier : null;
  const nextObj = isRecord(next) ? next : null;
  if (!earlierObj && !nextObj) {
    return undefined;
  }

  let set: Record<string, unknown> = {};
  const unset = new Set<string>();
  let present: boolean | undefined;

  const applyObject = (obj: Record<string, unknown> | null): void => {
    if (!obj) return;
    if (obj["present"] === false) {
      set = {};
      unset.clear();
      present = false;
      return;
    }
    if (typeof obj["present"] === "boolean") {
      present = obj["present"];
    }
    if (Array.isArray(obj["unset"])) {
      for (const key of obj["unset"]) {
        if (isString(key)) {
          delete set[key];
          unset.add(key);
        }
      }
    }
    if (isRecord(obj["set"])) {
      for (const [key, value] of Object.entries(obj["set"])) {
        unset.delete(key);
        set[key] = value;
      }
    }
  };

  applyObject(earlierObj);
  applyObject(nextObj);

  return {
    set,
    unset: [...unset],
    ...(present !== undefined && { present })
  };
}

function mergeRowCollectionDelta(
  earlier: unknown,
  next: unknown
): Record<string, unknown> | undefined {
  const earlierObj = isRecord(earlier) ? earlier : null;
  const nextObj = isRecord(next) ? next : null;
  if (!earlierObj && !nextObj) {
    return undefined;
  }

  const removed = new Set<string>();
  const fields = new Map<
    string,
    { set: Record<string, unknown>; unset: Set<string> }
  >();
  let order: unknown[] | undefined;
  let orderIds: unknown[] | undefined;
  let present: boolean | undefined;

  const applyCollection = (col: Record<string, unknown> | null): void => {
    if (!col) return;
    if (Array.isArray(col["removed"])) {
      for (const id of col["removed"]) {
        if (isString(id)) {
          fields.delete(id);
          removed.add(id);
        }
      }
    }
    if (Array.isArray(col["fields"])) {
      for (const entry of col["fields"]) {
        if (!isRecord(entry) || !isString(entry["id"])) {
          continue;
        }
        const id = entry["id"];
        removed.delete(id);
        const current = fields.get(id) ?? {
          set: {},
          unset: new Set<string>()
        };
        if (Array.isArray(entry["unset"])) {
          for (const key of entry["unset"]) {
            if (isString(key)) {
              delete current.set[key];
              current.unset.add(key);
            }
          }
        }
        if (isRecord(entry["set"])) {
          for (const [key, value] of Object.entries(entry["set"])) {
            current.unset.delete(key);
            current.set[key] = value;
          }
        }
        fields.set(id, current);
      }
    }
    if (Array.isArray(col["order"])) {
      order = col["order"];
    }
    if (Array.isArray(col["orderIds"])) {
      orderIds = col["orderIds"];
    }
    if (typeof col["present"] === "boolean") {
      present = col["present"];
    }
  };

  applyCollection(earlierObj);
  applyCollection(nextObj);

  const out: Record<string, unknown> = {};
  if (removed.size > 0) {
    out["removed"] = [...removed];
  }
  if (fields.size > 0) {
    out["fields"] = [...fields.entries()].map(([id, entry]) => ({
      id,
      set: entry.set,
      unset: [...entry.unset]
    }));
  }
  if (order !== undefined) {
    out["order"] = order;
  }
  if (orderIds !== undefined) {
    out["orderIds"] = orderIds;
  }
  if (present !== undefined) {
    out["present"] = present;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function mergeScriptLineOrder(
  earlier: unknown,
  next: unknown
): Array<{ sectionId: string; ids: string[] }> | undefined {
  const earlierArr = Array.isArray(earlier) ? earlier : null;
  const nextArr = Array.isArray(next) ? next : null;
  if (!earlierArr && !nextArr) {
    return undefined;
  }
  const bySection = new Map<string, string[]>();
  const applyOrder = (arr: unknown[] | null): void => {
    if (!arr) return;
    for (const entry of arr) {
      if (
        isRecord(entry) &&
        isString(entry["sectionId"]) &&
        Array.isArray(entry["ids"])
      ) {
        bySection.set(
          entry["sectionId"],
          entry["ids"].filter((id): id is string => isString(id))
        );
      }
    }
  };
  applyOrder(earlierArr);
  applyOrder(nextArr);
  if (bySection.size === 0) {
    return undefined;
  }
  return [...bySection.entries()].map(([sectionId, ids]) => ({
    sectionId,
    ids
  }));
}

function composeScriptDeltas(
  earlierForwardPayload: string,
  nextForwardPayload: string
): string {
  const earlier = parseEnvelope(earlierForwardPayload);
  const next = parseEnvelope(nextForwardPayload);
  if (
    !earlier ||
    !next ||
    earlier["kind"] !== "script" ||
    next["kind"] !== "script"
  ) {
    return nextForwardPayload;
  }

  const composed: Record<string, unknown> = { kind: "script" };
  const sections = mergeRowCollectionDelta(
    earlier["sections"],
    next["sections"]
  );
  if (sections) composed["sections"] = sections;
  const lines = mergeRowCollectionDelta(earlier["lines"], next["lines"]);
  if (lines) composed["lines"] = lines;
  const cast = mergeRowCollectionDelta(earlier["cast"], next["cast"]);
  if (cast) composed["cast"] = cast;
  const lineOrder = mergeScriptLineOrder(
    earlier["lineOrder"],
    next["lineOrder"]
  );
  if (lineOrder) composed["lineOrder"] = lineOrder;
  const meta = mergeMetaSection(earlier["meta"], next["meta"]);
  if (meta) composed["meta"] = meta;

  return JSON.stringify(composed);
}

function composeStoryboardDeltas(
  earlierForwardPayload: string,
  nextForwardPayload: string
): string {
  const earlier = parseEnvelope(earlierForwardPayload);
  const next = parseEnvelope(nextForwardPayload);
  if (
    !earlier ||
    !next ||
    earlier["kind"] !== "storyboard" ||
    next["kind"] !== "storyboard"
  ) {
    return nextForwardPayload;
  }

  const composed: Record<string, unknown> = { kind: "storyboard" };
  const shots = mergeRowCollectionDelta(earlier["shots"], next["shots"]);
  if (shots) composed["shots"] = shots;
  const scenes = mergeRowCollectionDelta(earlier["scenes"], next["scenes"]);
  if (scenes) composed["scenes"] = scenes;
  const beats = mergeRowCollectionDelta(earlier["beats"], next["beats"]);
  if (beats) composed["beats"] = beats;
  const sceneClips = mergeRowCollectionDelta(
    earlier["sceneClips"],
    next["sceneClips"]
  );
  if (sceneClips) composed["sceneClips"] = sceneClips;
  const screenplay = mergeObjectDelta(
    earlier["screenplay"],
    next["screenplay"]
  );
  if (screenplay) composed["screenplay"] = screenplay;
  const meta = mergeObjectDelta(earlier["meta"], next["meta"]);
  if (meta) composed["meta"] = meta;

  return JSON.stringify(composed);
}

interface TimelineIndexedDeltaCollection {
  removed: string[];
  inserted: Array<Record<string, unknown>>;
  order?: string[];
  present?: boolean;
}

function mergeTimelineIndexedCollection(
  earlierRemoved: unknown,
  earlierInserted: unknown,
  earlierOrder: unknown,
  earlierPresent: unknown,
  nextRemoved: unknown,
  nextInserted: unknown,
  nextOrder: unknown,
  nextPresent: unknown,
  itemKey: "clip" | "track" | "marker" | "mediaTrack"
): TimelineIndexedDeltaCollection | undefined {
  const hasEarlier =
    Array.isArray(earlierRemoved) ||
    Array.isArray(earlierInserted) ||
    Array.isArray(earlierOrder) ||
    typeof earlierPresent === "boolean";
  const hasNext =
    Array.isArray(nextRemoved) ||
    Array.isArray(nextInserted) ||
    Array.isArray(nextOrder) ||
    typeof nextPresent === "boolean";
  if (!hasEarlier && !hasNext) {
    return undefined;
  }

  const removed = new Set<string>();
  const addedOnly = new Set<string>();
  const insertedById = new Map<
    string,
    { index: number; item: Record<string, unknown> }
  >();

  if (Array.isArray(earlierRemoved)) {
    for (const id of earlierRemoved) {
      if (isString(id)) {
        removed.add(id);
      }
    }
  }
  if (Array.isArray(earlierInserted)) {
    for (const entry of earlierInserted) {
      if (
        !isRecord(entry) ||
        typeof entry["index"] !== "number" ||
        !isRecord(entry[itemKey])
      ) {
        continue;
      }
      const item = entry[itemKey] as Record<string, unknown>;
      const id = item["id"];
      if (!isString(id)) continue;
      if (!removed.has(id)) {
        addedOnly.add(id);
      }
      insertedById.set(id, { index: entry["index"], item });
    }
  }

  if (Array.isArray(nextRemoved)) {
    for (const id of nextRemoved) {
      if (!isString(id)) continue;
      insertedById.delete(id);
      if (addedOnly.has(id)) {
        addedOnly.delete(id);
      } else {
        removed.add(id);
      }
    }
  }
  if (Array.isArray(nextInserted)) {
    for (const entry of nextInserted) {
      if (
        !isRecord(entry) ||
        typeof entry["index"] !== "number" ||
        !isRecord(entry[itemKey])
      ) {
        continue;
      }
      const item = entry[itemKey] as Record<string, unknown>;
      const id = item["id"];
      if (!isString(id)) continue;
      insertedById.set(id, { index: entry["index"], item });
    }
  }

  const inserted = [...insertedById.values()]
    .sort((a, b) => a.index - b.index)
    .map(({ index, item }) => ({ index, [itemKey]: item }));

  const order = Array.isArray(nextOrder)
    ? nextOrder.filter(isString)
    : Array.isArray(earlierOrder)
      ? earlierOrder.filter(isString)
      : undefined;
  const present =
    typeof nextPresent === "boolean"
      ? nextPresent
      : typeof earlierPresent === "boolean"
        ? earlierPresent
        : undefined;

  if (
    removed.size === 0 &&
    inserted.length === 0 &&
    order === undefined &&
    present === undefined
  ) {
    return undefined;
  }

  return {
    removed: [...removed],
    inserted,
    ...(order !== undefined && { order }),
    ...(present !== undefined && { present })
  };
}

function mergeTimelineNestedRowDelta(
  earlier: unknown,
  next: unknown,
  itemKey: "track" | "marker" | "mediaTrack"
): TimelineIndexedDeltaCollection | undefined {
  const earlierObj = isRecord(earlier) ? earlier : null;
  const nextObj = isRecord(next) ? next : null;
  if (!earlierObj && !nextObj) {
    return undefined;
  }
  return mergeTimelineIndexedCollection(
    earlierObj?.["removed"],
    earlierObj?.["inserted"],
    earlierObj?.["order"],
    earlierObj?.["present"],
    nextObj?.["removed"],
    nextObj?.["inserted"],
    nextObj?.["order"],
    nextObj?.["present"],
    itemKey
  );
}

/**
 * Composes two sequential `TimelineDocumentDelta` payloads into a single net
 * forward delta for 500 ms `groupId` undo coalescing.
 */
export function composeTimelineDeltas(
  earlierForwardPayload: string,
  nextForwardPayload: string
): string {
  const earlier = parseEnvelope(earlierForwardPayload);
  const next = parseEnvelope(nextForwardPayload);
  if (
    !earlier ||
    !next ||
    earlier["kind"] !== "timeline" ||
    next["kind"] !== "timeline"
  ) {
    return nextForwardPayload;
  }

  const composed: Record<string, unknown> = { kind: "timeline" };
  const clips = mergeTimelineIndexedCollection(
    earlier["removed"],
    earlier["inserted"],
    earlier["clipOrder"],
    earlier["clipsPresent"],
    next["removed"],
    next["inserted"],
    next["clipOrder"],
    next["clipsPresent"],
    "clip"
  );
  if (clips) {
    if (clips.removed.length > 0) composed["removed"] = clips.removed;
    if (clips.inserted.length > 0) composed["inserted"] = clips.inserted;
    if (clips.order !== undefined) composed["clipOrder"] = clips.order;
    if (clips.present !== undefined) composed["clipsPresent"] = clips.present;
  }

  const tracks = mergeTimelineNestedRowDelta(
    earlier["tracks"],
    next["tracks"],
    "track"
  );
  if (tracks) composed["tracks"] = tracks;

  const markers = mergeTimelineNestedRowDelta(
    earlier["markers"],
    next["markers"],
    "marker"
  );
  if (markers) composed["markers"] = markers;

  const mediaTracks = mergeTimelineNestedRowDelta(
    earlier["mediaTracks"],
    next["mediaTracks"],
    "mediaTrack"
  );
  if (mediaTracks) composed["mediaTracks"] = mediaTracks;

  const metadata = mergeMetaSection(earlier["metadata"], next["metadata"]);
  if (metadata && (Object.keys(metadata.set).length > 0 || metadata.unset.length > 0)) {
    composed["metadata"] = metadata;
  }

  return JSON.stringify(composed);
}

function mergeKeyedArraySection(
  earlier: unknown,
  next: unknown,
  keyField: "id" | "name" | "layerId"
): { removed?: string[]; upserted?: Record<string, unknown>[]; order?: string[] } | undefined {
  const earlierObj = isRecord(earlier) ? earlier : null;
  const nextObj = isRecord(next) ? next : null;
  if (!earlierObj && !nextObj) {
    return undefined;
  }
  const removed = new Set<string>();
  const upserted = new Map<string, Record<string, unknown>>();
  let order: string[] | undefined;

  const applySection = (section: Record<string, unknown> | null): void => {
    if (!section) return;
    if (Array.isArray(section["removed"])) {
      for (const id of section["removed"]) {
        if (isString(id)) {
          upserted.delete(id);
          removed.add(id);
        }
      }
    }
    if (Array.isArray(section["upserted"])) {
      for (const item of section["upserted"]) {
        if (isRecord(item) && isString(item[keyField])) {
          removed.delete(item[keyField]);
          upserted.set(item[keyField], item);
        }
      }
    }
    if (Array.isArray(section["order"])) {
      order = section["order"].filter(isString);
    }
  };

  applySection(earlierObj);
  applySection(nextObj);

  const out: {
    removed?: string[];
    upserted?: Record<string, unknown>[];
    order?: string[];
  } = {};
  if (removed.size > 0) out.removed = [...removed];
  if (upserted.size > 0) out.upserted = [...upserted.values()];
  if (order !== undefined) out.order = order;
  return Object.keys(out).length > 0 ? out : undefined;
}

function composeExtraDeltas(
  kind: ExtraNativeKind,
  earlierForwardPayload: string,
  nextForwardPayload: string,
  nextDocument: unknown
): string {
  const earlier = parseEnvelope(earlierForwardPayload);
  const next = parseEnvelope(nextForwardPayload);
  if (!earlier || !next || earlier["kind"] !== kind || next["kind"] !== kind) {
    return nextForwardPayload;
  }

  switch (kind) {
    case "image_document": {
      const composed: Record<string, unknown> = { kind };
      const layers = mergeKeyedArraySection(earlier["layers"], next["layers"], "id");
      if (layers) composed["layers"] = layers;
      const bindings = mergeKeyedArraySection(
        earlier["bindings"],
        next["bindings"],
        "layerId"
      );
      if (bindings) composed["bindings"] = bindings;
      const earlierCanvas = isRecord(earlier["canvas"]) ? earlier["canvas"] : null;
      const nextCanvas = isRecord(next["canvas"]) ? next["canvas"] : null;
      if (earlierCanvas || nextCanvas) {
        composed["canvas"] = { ...(earlierCanvas ?? {}), ...(nextCanvas ?? {}) };
      }
      const meta = mergeMetaSection(earlier["meta"], next["meta"]);
      if (meta && (Object.keys(meta.set).length > 0 || meta.unset.length > 0)) {
        composed["meta"] = meta;
      }
      return JSON.stringify(composed);
    }
    case "application": {
      const composed: Record<string, unknown> = { kind };
      const operations = mergeKeyedArraySection(
        earlier["operations"],
        next["operations"],
        "id"
      );
      if (operations) composed["operations"] = operations;
      const variables = mergeKeyedArraySection(
        earlier["variables"],
        next["variables"],
        "id"
      );
      if (variables) composed["variables"] = variables;
      const resources = mergeKeyedArraySection(
        earlier["resources"],
        next["resources"],
        "id"
      );
      if (resources) composed["resources"] = resources;
      if (isRecord(earlier["ui"]) || isRecord(next["ui"])) {
        if (isRecord(nextDocument) && isRecord(nextDocument["ui"])) {
          composed["ui"] = { replaced: true, ui: nextDocument["ui"] };
        } else if (isRecord(next["ui"])) {
          composed["ui"] = next["ui"];
        } else if (isRecord(earlier["ui"])) {
          composed["ui"] = earlier["ui"];
        }
      }
      const meta = mergeMetaSection(earlier["meta"], next["meta"]);
      if (meta && (Object.keys(meta.set).length > 0 || meta.unset.length > 0)) {
        composed["meta"] = meta;
      }
      return JSON.stringify(composed);
    }
    case "jsscript": {
      const composed: Record<string, unknown> = { kind };
      if (isRecord(earlier["code"]) || isRecord(next["code"])) {
        if (isRecord(nextDocument) && isString(nextDocument["code"])) {
          const code = nextDocument["code"];
          composed["code"] = {
            replaced: true,
            code,
            byteLength: utf8Encoder.encode(code).byteLength
          };
        } else if (isRecord(next["code"])) {
          composed["code"] = next["code"];
        }
      }
      const inputs = mergeKeyedArraySection(
        earlier["inputs"],
        next["inputs"],
        "name"
      );
      if (inputs) composed["inputs"] = inputs;
      const outputs = mergeKeyedArraySection(
        earlier["outputs"],
        next["outputs"],
        "name"
      );
      if (outputs) composed["outputs"] = outputs;
      const tests = mergeKeyedArraySection(
        earlier["tests"],
        next["tests"],
        "name"
      );
      if (tests) composed["tests"] = tests;
      const meta = mergeMetaSection(earlier["meta"], next["meta"]);
      if (meta && (Object.keys(meta.set).length > 0 || meta.unset.length > 0)) {
        composed["meta"] = meta;
      }
      return JSON.stringify(composed);
    }
    case "game": {
      const composed: Record<string, unknown> = { kind };
      const scenes = mergeKeyedArraySection(
        earlier["scenes"],
        next["scenes"],
        "id"
      );
      if (scenes) composed["scenes"] = scenes;
      const earlierAssets = isRecord(earlier["assets"]) ? earlier["assets"] : null;
      const nextAssets = isRecord(next["assets"]) ? next["assets"] : null;
      if (earlierAssets || nextAssets) {
        const removed = new Set<string>();
        const upserted: Record<string, unknown> = {};
        for (const section of [earlierAssets, nextAssets]) {
          if (!section) continue;
          if (Array.isArray(section["removed"])) {
            for (const key of section["removed"]) {
              if (isString(key)) {
                delete upserted[key];
                removed.add(key);
              }
            }
          }
          if (isRecord(section["upserted"])) {
            for (const [key, value] of Object.entries(section["upserted"])) {
              removed.delete(key);
              upserted[key] = value;
            }
          }
        }
        const assetsDelta: Record<string, unknown> = {};
        if (removed.size > 0) assetsDelta["removed"] = [...removed];
        if (Object.keys(upserted).length > 0) assetsDelta["upserted"] = upserted;
        if (Object.keys(assetsDelta).length > 0) {
          composed["assets"] = assetsDelta;
        }
      }
      const meta = mergeMetaSection(earlier["meta"], next["meta"]);
      if (meta && (Object.keys(meta.set).length > 0 || meta.unset.length > 0)) {
        composed["meta"] = meta;
      }
      if (isString(next["draftSha256"])) {
        composed["draftSha256"] = next["draftSha256"];
      }
      return JSON.stringify(composed);
    }
    case "model3d": {
      const composed: Record<string, unknown> = { kind };
      const objects = mergeKeyedArraySection(
        earlier["objects"],
        next["objects"],
        "id"
      );
      if (objects) composed["objects"] = objects;
      if ("selectedTarget" in next) {
        composed["selectedTarget"] = next["selectedTarget"];
      } else if ("selectedTarget" in earlier) {
        composed["selectedTarget"] = earlier["selectedTarget"];
      }
      const meta = mergeMetaSection(earlier["meta"], next["meta"]);
      if (meta && (Object.keys(meta.set).length > 0 || meta.unset.length > 0)) {
        composed["meta"] = meta;
      }
      if (isString(next["blobSha256"])) {
        composed["blobSha256"] = next["blobSha256"];
      }
      return JSON.stringify(composed);
    }
    case "text-document": {
      const nextText = extractTextContent(nextDocument);
      const bytes = utf8Encoder.encode(nextText);
      const lineCount =
        nextText.length === 0
          ? 0
          : (nextText.endsWith("\n") ? nextText.slice(0, -1) : nextText).split(
              "\n"
            ).length;
      return JSON.stringify({
        kind: "text-document",
        text: nextText,
        lineCount,
        byteLength: bytes.byteLength,
        contentHash: sha256HexOfBytes(bytes)
      });
    }
  }
}

function computeKeyedArrayDelta(
  beforeArr: unknown,
  afterArr: unknown,
  keyField: "id" | "name" | "layerId"
): { removed?: string[]; upserted?: Record<string, unknown>[]; order?: string[] } | undefined {
  const before = Array.isArray(beforeArr) ? beforeArr : [];
  const after = Array.isArray(afterArr) ? afterArr : [];
  const beforeByKey = new Map<string, Record<string, unknown>>();
  const afterByKey = new Map<string, Record<string, unknown>>();
  const beforeOrder: string[] = [];
  const afterOrder: string[] = [];

  for (const item of before) {
    if (isRecord(item) && isString(item[keyField])) {
      const k = item[keyField];
      beforeByKey.set(k, item);
      beforeOrder.push(k);
    }
  }
  for (const item of after) {
    if (isRecord(item) && isString(item[keyField])) {
      const k = item[keyField];
      afterByKey.set(k, item);
      afterOrder.push(k);
    }
  }

  const removed: string[] = [];
  for (const k of beforeByKey.keys()) {
    if (!afterByKey.has(k)) removed.push(k);
  }
  const upserted: Record<string, unknown>[] = [];
  for (const [k, item] of afterByKey.entries()) {
    const prev = beforeByKey.get(k);
    if (!prev || !deepEqualValues(prev, item)) {
      upserted.push(item);
    }
  }
  const orderChanged = !deepEqualValues(beforeOrder, afterOrder);

  const out: { removed?: string[]; upserted?: Record<string, unknown>[]; order?: string[] } = {};
  if (removed.length > 0) out.removed = removed;
  if (upserted.length > 0) out.upserted = upserted;
  if (orderChanged) out.order = afterOrder;
  return Object.keys(out).length > 0 ? out : undefined;
}

function computeMetaObjectDelta(
  beforeRec: Record<string, unknown>,
  afterRec: Record<string, unknown>,
  excludedKeys: ReadonlySet<string>
): { set: Record<string, unknown>; unset: string[] } | undefined {
  const set: Record<string, unknown> = {};
  const unset: string[] = [];
  const allKeys = new Set([...Object.keys(beforeRec), ...Object.keys(afterRec)]);
  for (const key of allKeys) {
    if (excludedKeys.has(key)) continue;
    const inBefore = Object.hasOwn(beforeRec, key) && beforeRec[key] !== undefined;
    const inAfter = Object.hasOwn(afterRec, key) && afterRec[key] !== undefined;
    if (inBefore && !inAfter) {
      unset.push(key);
    } else if (inAfter && (!inBefore || !deepEqualValues(beforeRec[key], afterRec[key]))) {
      set[key] = afterRec[key];
    }
  }
  if (Object.keys(set).length === 0 && unset.length === 0) {
    return undefined;
  }
  return { set, unset };
}

function buildVerifiedExtraDelta(
  core: ExtraCoreModule,
  kind: ExtraNativeKind,
  beforeDoc: unknown,
  afterDoc: unknown
): DocumentDelta | null {
  if (!isRecord(beforeDoc) || !isRecord(afterDoc)) {
    return null;
  }
  let candidate: Record<string, unknown> | null = null;
  switch (kind) {
    case "application": {
      const delta: Record<string, unknown> = { kind: "application" };
      const operations = computeKeyedArrayDelta(beforeDoc["operations"], afterDoc["operations"], "id");
      if (operations) delta["operations"] = operations;
      const variables = computeKeyedArrayDelta(beforeDoc["variables"], afterDoc["variables"], "id");
      if (variables) delta["variables"] = variables;
      const resources = computeKeyedArrayDelta(beforeDoc["resources"], afterDoc["resources"], "id");
      if (resources) delta["resources"] = resources;
      if (!deepEqualValues(beforeDoc["ui"], afterDoc["ui"])) {
        if (!isRecord(afterDoc["ui"])) return null;
        delta["ui"] = { replaced: true, ui: afterDoc["ui"] };
      }
      const meta = computeMetaObjectDelta(
        beforeDoc,
        afterDoc,
        new Set(["operations", "variables", "resources", "ui"])
      );
      if (meta) delta["meta"] = meta;
      candidate = delta;
      break;
    }
    case "image_document": {
      const beforeSketch = isRecord(beforeDoc["sketch"]) ? beforeDoc["sketch"] : beforeDoc;
      const afterSketch = isRecord(afterDoc["sketch"]) ? afterDoc["sketch"] : afterDoc;
      const delta: Record<string, unknown> = { kind: "image_document" };
      const layers = computeKeyedArrayDelta(beforeSketch["layers"], afterSketch["layers"], "id");
      if (layers) delta["layers"] = layers;
      const bindings = computeKeyedArrayDelta(beforeDoc["layerBindings"], afterDoc["layerBindings"], "layerId");
      if (bindings) delta["bindings"] = bindings;
      if (!deepEqualValues(beforeSketch["canvas"], afterSketch["canvas"]) && isRecord(afterSketch["canvas"])) {
        delta["canvas"] = afterSketch["canvas"];
      }
      const meta = computeMetaObjectDelta(
        beforeSketch,
        afterSketch,
        new Set(["layers", "canvas"])
      );
      if (meta) delta["meta"] = meta;
      candidate = delta;
      break;
    }
    case "jsscript": {
      const delta: Record<string, unknown> = { kind: "jsscript" };
      if (!deepEqualValues(beforeDoc["code"], afterDoc["code"])) {
        if (!isString(afterDoc["code"])) return null;
        delta["code"] = {
          replaced: true,
          code: afterDoc["code"],
          byteLength: utf8Encoder.encode(afterDoc["code"]).byteLength
        };
      }
      const inputs = computeKeyedArrayDelta(beforeDoc["inputs"], afterDoc["inputs"], "name");
      if (inputs) delta["inputs"] = inputs;
      const outputs = computeKeyedArrayDelta(beforeDoc["outputs"], afterDoc["outputs"], "name");
      if (outputs) delta["outputs"] = outputs;
      const tests = computeKeyedArrayDelta(beforeDoc["tests"], afterDoc["tests"], "name");
      if (tests) delta["tests"] = tests;
      const meta = computeMetaObjectDelta(
        beforeDoc,
        afterDoc,
        new Set(["code", "inputs", "outputs", "tests"])
      );
      if (meta) delta["meta"] = meta;
      candidate = delta;
      break;
    }
    case "game": {
      const delta: Record<string, unknown> = { kind: "game" };
      const scenes = computeKeyedArrayDelta(beforeDoc["scenes"], afterDoc["scenes"], "id");
      if (scenes) delta["scenes"] = scenes;
      const meta = computeMetaObjectDelta(beforeDoc, afterDoc, new Set(["scenes", "assets"]));
      if (meta) delta["meta"] = meta;
      if (!deepEqualValues(beforeDoc["assets"], afterDoc["assets"])) {
        const beforeAssets = isRecord(beforeDoc["assets"]) ? beforeDoc["assets"] : {};
        const afterAssets = isRecord(afterDoc["assets"]) ? afterDoc["assets"] : {};
        const removed: string[] = [];
        const upserted: Record<string, unknown> = {};
        for (const key of Object.keys(beforeAssets)) {
          if (!Object.hasOwn(afterAssets, key)) removed.push(key);
        }
        for (const [key, val] of Object.entries(afterAssets)) {
          if (!deepEqualValues(beforeAssets[key], val)) upserted[key] = val;
        }
        const assetsDelta: Record<string, unknown> = {};
        if (removed.length > 0) assetsDelta["removed"] = removed;
        if (Object.keys(upserted).length > 0) assetsDelta["upserted"] = upserted;
        if (Object.keys(assetsDelta).length > 0) delta["assets"] = assetsDelta;
      }
      candidate = delta;
      break;
    }
    case "model3d": {
      const beforeScene = isRecord(beforeDoc["scene"]) ? beforeDoc["scene"] : beforeDoc;
      const afterScene = isRecord(afterDoc["scene"]) ? afterDoc["scene"] : afterDoc;
      const delta: Record<string, unknown> = { kind: "model3d" };
      const objects = computeKeyedArrayDelta(beforeScene["objects"], afterScene["objects"], "id");
      if (objects) delta["objects"] = objects;
      if (!deepEqualValues(beforeScene["selectedTarget"], afterScene["selectedTarget"])) {
        delta["selectedTarget"] = afterScene["selectedTarget"];
      }
      const meta = computeMetaObjectDelta(beforeScene, afterScene, new Set(["objects", "selectedTarget"]));
      if (meta) delta["meta"] = meta;
      candidate = delta;
      break;
    }
    case "text-document":
      return null;
  }

  if (!candidate || Object.keys(candidate).length <= 1) {
    return null;
  }

  // Verify the computed delta actually reproduces `afterDoc` when applied via the core.
  const verifyInput =
    kind === "model3d" && isModel3dAssetEnvelope(beforeDoc)
      ? beforeDoc["scene"]
      : beforeDoc;
  const verifyExpected =
    kind === "model3d" && isModel3dAssetEnvelope(afterDoc)
      ? afterDoc["scene"]
      : afterDoc;
  if (!isRecord(verifyInput) || !isRecord(verifyExpected)) {
    return null;
  }
  const verify = core.applyExtraDelta(
    kind as ExtraDocumentKindInput,
    JSON.stringify(verifyInput),
    JSON.stringify(candidate)
  );
  const envelope = parseEnvelope(verify.json);
  if (
    verify.status !== NT_DOC_STATUS.OK ||
    !envelope ||
    envelope["ok"] !== true ||
    !deepEqualValues(envelope["document"], verifyExpected)
  ) {
    return null;
  }
  return candidate as DocumentDelta;
}

function parsePureInPlaceReplacements(
  section: Record<string, unknown>,
  itemKey: "clip" | "track" | "marker" | "mediaTrack"
): Set<string> | null {
  const removed = section["removed"];
  const inserted = section["inserted"];
  if (!Array.isArray(removed) || !Array.isArray(inserted) || inserted.length === 0) {
    return null;
  }
  const removedIds = new Set<string>();
  for (const id of removed) {
    if (!isString(id) || removedIds.has(id)) {
      return null;
    }
    removedIds.add(id);
  }
  const insertedIds = new Set<string>();
  for (const entry of inserted) {
    if (
      !isRecord(entry) ||
      typeof entry["index"] !== "number" ||
      !Number.isInteger(entry["index"]) ||
      entry["index"] < 0 ||
      !isRecord(entry[itemKey])
    ) {
      return null;
    }
    const id = entry[itemKey]["id"];
    if (!isString(id) || insertedIds.has(id) || !removedIds.has(id)) {
      return null;
    }
    insertedIds.add(id);
  }
  return insertedIds.size === removedIds.size ? insertedIds : null;
}

function hasTimelineInsertCollision(
  earlier: unknown,
  next: unknown,
  itemKey: "clip" | "track" | "marker" | "mediaTrack"
): boolean {
  const earlierObj = isRecord(earlier) ? earlier : null;
  const nextObj = isRecord(next) ? next : null;
  const earlierHasInserted =
    Array.isArray(earlierObj?.["inserted"]) && earlierObj["inserted"].length > 0;
  const nextHasInserted =
    Array.isArray(nextObj?.["inserted"]) && nextObj["inserted"].length > 0;
  if (!earlierHasInserted || !nextHasInserted) {
    return false;
  }
  // Safe when both deltas are unordered pure in-place replacements of the exact
  // same ID set: removing those IDs leaves untouched elements identical across
  // S0/S1/S2, so replaying the earlier delta's inserted entries restores S0.
  if (Array.isArray(earlierObj?.["order"]) || Array.isArray(nextObj?.["order"])) {
    return true;
  }
  const earlierIds = parsePureInPlaceReplacements(earlierObj!, itemKey);
  const nextIds = parsePureInPlaceReplacements(nextObj!, itemKey);
  if (!earlierIds || !nextIds || earlierIds.size !== nextIds.size) {
    return true;
  }
  for (const id of earlierIds) {
    if (!nextIds.has(id)) {
      return true;
    }
  }
  return false;
}

function canReversiblyComposeTimelineDeltas(
  earlierPayload: string,
  nextPayload: string
): boolean {
  const earlier = parseEnvelope(earlierPayload);
  const next = parseEnvelope(nextPayload);
  if (
    !earlier ||
    !next ||
    earlier["kind"] !== "timeline" ||
    next["kind"] !== "timeline"
  ) {
    return false;
  }
  if (
    hasTimelineInsertCollision(
      {
        removed: earlier["removed"],
        inserted: earlier["inserted"],
        order: earlier["clipOrder"]
      },
      {
        removed: next["removed"],
        inserted: next["inserted"],
        order: next["clipOrder"]
      },
      "clip"
    )
  ) {
    return false;
  }
  if (
    hasTimelineInsertCollision(earlier["tracks"], next["tracks"], "track") ||
    hasTimelineInsertCollision(earlier["markers"], next["markers"], "marker") ||
    hasTimelineInsertCollision(
      earlier["mediaTracks"],
      next["mediaTracks"],
      "mediaTrack"
    )
  ) {
    return false;
  }
  return true;
}

function tryComposeInverseDeltaPayload(
  kind: SupportedNativeKind,
  earlierInversePayload: string,
  nextInversePayload: string,
  beforeDocument?: unknown
): string | null {
  const earlierInv = parseEnvelope(earlierInversePayload);
  const nextInv = parseEnvelope(nextInversePayload);
  if (!earlierInv || !nextInv || earlierInv["kind"] !== kind || nextInv["kind"] !== kind) {
    return null;
  }

  // Inverse composition applies `nextInverse` (S2 -> S1) FIRST, then `earlierInverse` (S1 -> S0).
  if (kind === "workflow") {
    return composeWorkflowDeltas(nextInversePayload, earlierInversePayload);
  }
  if (kind === "script") {
    return composeScriptDeltas(nextInversePayload, earlierInversePayload);
  }
  if (kind === "storyboard") {
    return composeStoryboardDeltas(nextInversePayload, earlierInversePayload);
  }
  if (kind === "timeline") {
    if (!canReversiblyComposeTimelineDeltas(nextInversePayload, earlierInversePayload)) {
      return null;
    }
    return composeTimelineDeltas(nextInversePayload, earlierInversePayload);
  }
  if (kind === "text-document") {
    if (isString(earlierInv["beforeText"])) {
      return JSON.stringify({
        kind: "text-document",
        text: earlierInv["beforeText"],
        beforeText: earlierInv["beforeText"]
      });
    }
    if (beforeDocument !== undefined) {
      const beforeText = extractTextContent(beforeDocument);
      return JSON.stringify({
        kind: "text-document",
        text: beforeText,
        beforeText
      });
    }
    return null;
  }
  if (kind === "jsscript") {
    const nextCode = isRecord(nextInv["code"]) ? nextInv["code"] : null;
    const earlierCode = isRecord(earlierInv["code"]) ? earlierInv["code"] : null;
    const nextHasCode = nextCode !== null;
    const earlierHasCode = earlierCode !== null;
    if (nextCode && earlierCode) {
      const beforeCode = isString(earlierCode["beforeCode"])
        ? earlierCode["beforeCode"]
        : isRecord(beforeDocument) && isString(beforeDocument["code"])
          ? beforeDocument["code"]
          : null;
      if (beforeCode === null) {
        return null;
      }
      const composed = parseEnvelope(
        composeExtraDeltas(kind, nextInversePayload, earlierInversePayload, beforeDocument)
      );
      if (!composed) return null;
      composed["code"] = {
        replaced: true,
        code: beforeCode,
        beforeCode,
        byteLength: utf8Encoder.encode(beforeCode).byteLength
      };
      return JSON.stringify(composed);
    }
    const composed = parseEnvelope(
      composeExtraDeltas(kind, nextInversePayload, earlierInversePayload, beforeDocument)
    );
    if (!composed) return null;
    if (nextHasCode && !earlierHasCode) {
      composed["code"] = nextCode;
    } else if (!nextHasCode && earlierHasCode) {
      composed["code"] = earlierCode;
    }
    return JSON.stringify(composed);
  }
  if (kind === "application") {
    const nextUi = isRecord(nextInv["ui"]) ? nextInv["ui"] : null;
    const earlierUi = isRecord(earlierInv["ui"]) ? earlierInv["ui"] : null;
    if (nextUi && earlierUi) {
      const hasFullBeforeUi =
        (earlierUi["replaced"] === true && isRecord(earlierUi["ui"])) ||
        (isRecord(beforeDocument) && isRecord(beforeDocument["ui"]));
      if (!hasFullBeforeUi) {
        return null;
      }
    }
    return composeExtraDeltas(
      kind,
      nextInversePayload,
      earlierInversePayload,
      beforeDocument
    );
  }
  if (
    kind === "image_document" ||
    kind === "game" ||
    kind === "model3d"
  ) {
    return composeExtraDeltas(
      kind,
      nextInversePayload,
      earlierInversePayload,
      beforeDocument
    );
  }
  return null;
}

function parseUnifiedDiffPayload(payload: string): string {
  const trimmed = payload.trim();
  if (trimmed.startsWith("{")) {
    const parsed = parseEnvelope(trimmed);
    if (parsed && isString(parsed["diff"])) {
      return parsed["diff"];
    }
  }
  return payload;
}

async function resolveBlobStoreForDocument(
  options: NativeDocumentCoreEvaluatorOptions,
  document: unknown,
  context?: {
    readonly ownerUserId?: string;
    readonly userId?: string;
    readonly projectId?: string;
    readonly resolveUndoBlobStore?: NativeDocumentCoreEvaluatorOptions["resolveUndoBlobStore"];
  }
): Promise<UndoBlobStore | null> {
  const rec = isRecord(document) ? document : {};
  const userId =
    context?.ownerUserId ??
    context?.userId ??
    (isString(rec["user_id"])
      ? rec["user_id"]
      : isString(rec["userId"])
        ? rec["userId"]
        : undefined);
  const projectId =
    context?.projectId ??
    (isString(rec["project_id"])
      ? rec["project_id"]
      : isString(rec["projectId"])
        ? rec["projectId"]
        : undefined);
  const resolver = context?.resolveUndoBlobStore ?? options.resolveUndoBlobStore;
  if (resolver) {
    return resolver({ userId, projectId });
  }
  if (userId && projectId) {
    return resolveUndoBlobStoreForProject(userId, projectId);
  }
  return null;
}

const TIMELINE_DOMAIN_REPRESENTATIVE_OP: Readonly<
  Record<TimelineMutationDomain, string>
> = {
  markers: "markers.add",
  clips: "moveClips",
  tracks: "createTrack",
  meta: "setTimelineMeta",
  global: "replaceTimeline"
};

async function resolveCoreModule<T>(
  options: NativeDocumentCoreEvaluatorOptions,
  loadCore: (opts?: LoadDocumentCoreOptions) => Promise<T>,
  tryLoadNapi: (opts?: Pick<LoadDocumentCoreOptions, "napiPath">) => T | null
): Promise<T> {
  const preferBackend: DocumentCoreBackendKind | undefined = options.forceWasm
    ? "wasm"
    : options.preferBackend;

  if (preferBackend === "wasm") {
    return loadCore({
      preferBackend: "wasm",
      wasmBinary: options.wasmBinary
    });
  }

  if (options.napiPath || process.env["NODETOOL_DOCUMENT_CORES_NAPI_PATH"]) {
    return loadCore({
      preferBackend,
      napiPath: options.napiPath,
      wasmBinary: options.wasmBinary
    });
  }

  // Try installed optional platform package (`@nodetool-ai/document-cores-<target>`).
  const installedNative = tryLoadNapi();
  if (installedNative !== null) {
    return installedNative;
  }

  // In monorepo checkouts without optional platform packages installed, pick up
  // the locally built C++20 N-API addon when present.
  const devAddonPath = findDevNapiAddonPath();
  if (devAddonPath !== undefined) {
    const devNative = tryLoadNapi({ napiPath: devAddonPath });
    if (devNative !== null) {
      return devNative;
    }
  }

  // Fall back automatically to `@nodetool-ai/document-cores-wasm` (unless caller
  // explicitly pinned `preferBackend: "napi"`).
  return loadCore({
    preferBackend,
    wasmBinary: options.wasmBinary
  });
}

function createCachedCoreLoader<T>(load: () => Promise<T>): () => Promise<T> {
  let cached: Promise<T> | null = null;
  return () => {
    if (cached === null) {
      const pending = load();
      cached = pending;
      // Clear cache slot on rejection so transient failures can be retried,
      // while preserving single-flight initialization for concurrent/successful callers (BE-55).
      pending.catch(() => {
        if (cached === pending) {
          cached = null;
        }
      });
    }
    return cached;
  };
}

/**
 * Create a `DocumentCoreEvaluator` backed by `@nodetool-ai/document-cores`
 * covering all 10 document kinds (`workflow`, `script`, `storyboard`,
 * `timeline`, `image_document`/`sketch`, `application`, `jsscript`, `game`,
 * `model3d`, and `text-document`) via N-API v8, with automatic or forced WASM
 * fallback.
 */
export function createNativeDocumentCoreEvaluator(
  options: NativeDocumentCoreEvaluatorOptions = {}
): NativeDocumentCoreEvaluator {
  const getWorkflowCore = createCachedCoreLoader(() =>
    resolveCoreModule(options, loadWorkflowCore, tryLoadNapiWorkflowCore)
  );
  const getScriptCore = createCachedCoreLoader(() =>
    resolveCoreModule(options, loadScriptCore, tryLoadNapiScriptCore)
  );
  const getStoryboardCore = createCachedCoreLoader(() =>
    resolveCoreModule(options, loadStoryboardCore, tryLoadNapiStoryboardCore)
  );
  const getTimelineCore = createCachedCoreLoader(() =>
    resolveCoreModule(options, loadTimelineCore, tryLoadNapiTimelineCore)
  );
  const getExtraCore = createCachedCoreLoader(() =>
    resolveCoreModule(options, loadExtraCore, tryLoadNapiExtraCore)
  );

  return {
    supportsKind(kind: LiveDocumentKind): boolean {
      return isSupportedNativeKind(kind);
    },

    async getBackendKind(): Promise<DocumentCoreBackendKind> {
      const core = await getWorkflowCore();
      return core.backend;
    },

    async applyOp({
      kind,
      document,
      op,
      idSeed,
      batchOpIndex = 0,
      nodeTypeContracts
    }: DocumentCoreOpEvalArgs): Promise<DocumentCoreTransitionResult> {
      if (!isSupportedNativeKind(kind)) {
        return {
          ok: false,
          errorCode: "validation",
          message: `Native document core does not yet support kind "${kind}"`
        };
      }
      const opJson = JSON.stringify(op);
      if (isExtraNativeKind(kind)) {
        const unwrapped = unwrapExtraDocumentInput(kind, document);
        if (!unwrapped.ok) {
          return unwrapped.error;
        }
        const core = await getExtraCore();
        const res = core.evaluateExtraOp(
          kind as ExtraDocumentKindInput,
          unwrapped.coreInputJson,
          opJson,
          idSeed,
          batchOpIndex
        );
        return mapTransitionResult(
          kind,
          res,
          unwrapped.model3dEnvelope,
          document
        );
      }
      const docJson = JSON.stringify(document);
      if (kind === "workflow") {
        const core = await getWorkflowCore();
        const res = core.evaluateWorkflowOp(
          docJson,
          opJson,
          idSeed,
          batchOpIndex,
          nodeTypeContracts ? JSON.stringify(nodeTypeContracts) : ""
        );
        return mapTransitionResult(kind, res, null, document);
      }
      if (kind === "script") {
        const core = await getScriptCore();
        const res = core.evaluateScriptOp(docJson, opJson, idSeed, batchOpIndex);
        return mapTransitionResult(kind, res, null, document);
      }
      if (kind === "storyboard") {
        const core = await getStoryboardCore();
        const res = core.evaluateStoryboardOp(
          docJson,
          opJson,
          idSeed,
          batchOpIndex
        );
        return mapTransitionResult(kind, res, null, document);
      }
      const core = await getTimelineCore();
      const res = core.evaluateTimelineOp(
        docJson,
        opJson,
        idSeed,
        batchOpIndex
      );
      return mapTransitionResult(kind, res, null, document);
    },

    async applyBatch({
      kind,
      document,
      ops,
      idSeed,
      nodeTypeContracts
    }: DocumentCoreBatchEvalArgs): Promise<DocumentCoreTransitionResult> {
      if (!isSupportedNativeKind(kind)) {
        return {
          ok: false,
          errorCode: "validation",
          message: `Native document core does not yet support kind "${kind}"`
        };
      }
      const opsJson = JSON.stringify(ops);
      if (isExtraNativeKind(kind)) {
        const unwrapped = unwrapExtraDocumentInput(kind, document);
        if (!unwrapped.ok) {
          return unwrapped.error;
        }
        const core = await getExtraCore();
        const res = core.evaluateExtraBatch(
          kind as ExtraDocumentKindInput,
          unwrapped.coreInputJson,
          opsJson,
          idSeed
        );
        return mapTransitionResult(
          kind,
          res,
          unwrapped.model3dEnvelope,
          document
        );
      }
      const docJson = JSON.stringify(document);
      if (kind === "workflow") {
        const core = await getWorkflowCore();
        const res = core.evaluateWorkflowBatch(
          docJson,
          opsJson,
          idSeed,
          nodeTypeContracts ? JSON.stringify(nodeTypeContracts) : ""
        );
        return mapTransitionResult(kind, res, null, document);
      }
      if (kind === "script") {
        const core = await getScriptCore();
        const res = core.evaluateScriptBatch(docJson, opsJson, idSeed);
        return mapTransitionResult(kind, res, null, document);
      }
      if (kind === "storyboard") {
        const core = await getStoryboardCore();
        const res = core.evaluateStoryboardBatch(docJson, opsJson, idSeed);
        return mapTransitionResult(kind, res, null, document);
      }
      const core = await getTimelineCore();
      const res = core.evaluateTimelineBatch(docJson, opsJson, idSeed);
      return mapTransitionResult(kind, res, null, document);
    },

    async applyUndoPayload({
      kind,
      document,
      payloadFormat,
      payload,
      ownerUserId,
      userId,
      projectId,
      resolveUndoBlobStore
    }: NativeDocumentCoreApplyPayloadArgs): Promise<NativeDocumentCoreApplyPayloadResult> {
      if (!isSupportedNativeKind(kind)) {
        return {
          ok: false,
          errorCode: "validation",
          message: `Native document core does not yet support kind "${kind}"`
        };
      }

      if (isExtraNativeKind(kind)) {
        if (payloadFormat === "snapshot_ref") {
          if (!isSupportedPatchFormat(kind, "snapshot_ref")) {
            return {
              ok: false,
              errorCode: "validation",
              message: `Payload format "snapshot_ref" is not supported for kind "${kind}"`
            };
          }
          try {
            const ref = parseSnapshotRefPayload(payload);
            const store = await resolveBlobStoreForDocument(options, document, {
              ownerUserId,
              userId,
              projectId,
              resolveUndoBlobStore
            });
            if (!store) {
              return {
                ok: false,
                errorCode: "validation",
                message: `UndoBlobStore is required to restore ${kind} snapshot_ref`
              };
            }
            const bytes = await store.readUndoBlob(ref.sha256);
            if (!bytes) {
              return {
                ok: false,
                errorCode: "validation",
                message: `Missing ${kind} undo blob "${ref.sha256}"`
              };
            }
            if (kind === "model3d") {
              const baseDoc = isRecord(document) ? structuredClone(document) : {};
              baseDoc["content_hash"] = ref.sha256;
              if (ref.metadata !== undefined) {
                baseDoc["metadata"] = ref.metadata;
              }
              return {
                ok: true,
                nextDocument: baseDoc,
                nextDocumentJson: JSON.stringify(baseDoc),
                fileBytes: bytes,
                delta: { kind: "model3d", blobSha256: ref.sha256 }
              };
            }
            const nextJson = utf8Decoder.decode(bytes);
            const nextDoc: unknown = JSON.parse(nextJson);
            return {
              ok: true,
              nextDocument: nextDoc,
              nextDocumentJson: nextJson,
              ...(kind === "game" && { fileBytes: bytes }),
              deltaOmitted: true
            };
          } catch (error) {
            return {
              ok: false,
              errorCode: "validation",
              message: error instanceof Error ? error.message : String(error)
            };
          }
        }

        const core = await getExtraCore();
        if (payloadFormat === "patch") {
          if (!isSupportedPatchFormat(kind, "patch")) {
            return {
              ok: false,
              errorCode: "validation",
              message: `Payload format "patch" is not supported for kind "${kind}"`
            };
          }
          if (kind === "text-document") {
            const prevText = extractTextContent(document);
            const diffText = parseUnifiedDiffPayload(payload);
            const res = core.applyUnifiedDiff(prevText, diffText);
            const envelope = parseEnvelope(res.json);
            if (
              res.status !== NT_DOC_STATUS.OK ||
              !envelope ||
              envelope["ok"] !== true ||
              !isString(envelope["text"])
            ) {
              const mapped = mapNativeError(res, envelope);
              return {
                ok: false,
                errorCode: mapped.errorCode,
                message: mapped.message,
                details: mapped.details
              };
            }
            const nextText = envelope["text"];
            const finalized = finalizeExtraDocument(
              "text-document",
              isRecord(document) ? { ...document, text: nextText } : { text: nextText },
              null
            );
            const bytes = finalized.fileBytes ?? utf8Encoder.encode(nextText);
            const hasEmptyDiffForChange =
              prevText !== nextText && diffText.length === 0;
            return {
              ok: true,
              nextDocument: finalized.nextDocument,
              nextDocumentJson: finalized.nextDocumentJson,
              fileBytes: bytes,
              ...(hasEmptyDiffForChange
                ? { deltaOmitted: true }
                : {
                    delta: {
                      kind: "text-document",
                      unifiedDiff: diffText,
                      lineCount:
                        nextText.length === 0
                          ? 0
                          : (nextText.endsWith("\n")
                              ? nextText.slice(0, -1)
                              : nextText
                            ).split("\n").length,
                      byteLength: bytes.byteLength,
                      contentHash: sha256HexOfBytes(bytes)
                    }
                  })
            };
          }

          const res = core.applyJsonPatch(JSON.stringify(document), payload);
          const envelope = parseEnvelope(res.json);
          if (
            res.status !== NT_DOC_STATUS.OK ||
            !envelope ||
            envelope["ok"] !== true
          ) {
            const mapped = mapNativeError(res, envelope);
            return {
              ok: false,
              errorCode: mapped.errorCode,
              message: mapped.message,
              details: mapped.details
            };
          }
          const finalized = finalizeExtraDocument(kind, envelope["document"], null);
          const verifiedDelta = buildVerifiedExtraDelta(
            core,
            kind,
            document,
            finalized.nextDocument
          );
          return {
            ok: true,
            nextDocument: finalized.nextDocument,
            nextDocumentJson: finalized.nextDocumentJson,
            ...(finalized.fileBytes !== undefined && {
              fileBytes: finalized.fileBytes
            }),
            ...(verifiedDelta !== null
              ? { delta: verifiedDelta }
              : { deltaOmitted: true })
          };
        }

        if (payloadFormat !== "delta") {
          return {
            ok: false,
            errorCode: "validation",
            message: `Unsupported payload format "${payloadFormat}" for kind "${kind}"`
          };
        }

        const unwrapped = unwrapExtraDocumentInput(kind, document);
        if (!unwrapped.ok) {
          return {
            ok: false,
            errorCode: unwrapped.error.errorCode,
            message: unwrapped.error.message,
            details: unwrapped.error.details
          };
        }
        const { coreInputJson, model3dEnvelope } = unwrapped;
        let res = core.applyExtraDelta(
          kind as ExtraDocumentKindInput,
          coreInputJson,
          payload
        );
        let envelope = parseEnvelope(res.json);
        if (
          res.status !== NT_DOC_STATUS.OK ||
          !envelope ||
          envelope["ok"] !== true
        ) {
          // If a coalesced `groupId` undo's unifiedDiff no longer matches the
          // post-coalesce text, fall back to the captured pre-burst baseline.
          const parsedPayload = parseEnvelope(payload);
          if (
            kind === "text-document" &&
            parsedPayload &&
            isString(parsedPayload["beforeText"])
          ) {
            const fallbackDelta = {
              kind: "text-document",
              text: parsedPayload["beforeText"]
            };
            res = core.applyExtraDelta(
              "text-document",
              coreInputJson,
              JSON.stringify(fallbackDelta)
            );
            envelope = parseEnvelope(res.json);
          } else if (
            kind === "jsscript" &&
            parsedPayload &&
            isRecord(parsedPayload["code"]) &&
            isString(parsedPayload["code"]["beforeCode"])
          ) {
            const fallbackDelta = {
              ...parsedPayload,
              code: {
                replaced: true,
                code: parsedPayload["code"]["beforeCode"]
              }
            };
            res = core.applyExtraDelta(
              "jsscript",
              coreInputJson,
              JSON.stringify(fallbackDelta)
            );
            envelope = parseEnvelope(res.json);
          }
        }
        if (
          res.status !== NT_DOC_STATUS.OK ||
          !envelope ||
          envelope["ok"] !== true
        ) {
          const mapped = mapNativeError(res, envelope);
          return {
            ok: false,
            errorCode: mapped.errorCode,
            message: mapped.message,
            details: mapped.details
          };
        }
        const finalized = finalizeExtraDocument(
          kind,
          envelope["document"],
          model3dEnvelope
        );
        const appliedDelta = parseEnvelope(payload);
        return {
          ok: true,
          nextDocument: finalized.nextDocument,
          nextDocumentJson: finalized.nextDocumentJson,
          ...(finalized.fileBytes !== undefined && {
            fileBytes: finalized.fileBytes
          }),
          ...(appliedDelta !== null && { delta: appliedDelta as DocumentDelta })
        };
      }

      if (payloadFormat !== "delta") {
        return {
          ok: false,
          errorCode: "validation",
          message: `Native ${kind} core expects payloadFormat "delta" (got "${payloadFormat}")`
        };
      }
      const docJson = JSON.stringify(document);
      let res: DocumentCoreCallResult;
      if (kind === "workflow") {
        const core = await getWorkflowCore();
        res = core.applyWorkflowDelta(docJson, payload);
      } else if (kind === "script") {
        const core = await getScriptCore();
        res = core.applyScriptDelta(docJson, payload);
      } else if (kind === "storyboard") {
        const core = await getStoryboardCore();
        res = core.applyStoryboardDelta(docJson, payload);
      } else {
        const core = await getTimelineCore();
        res = core.applyTimelineDelta(docJson, payload);
      }
      const envelope = parseEnvelope(res.json);
      if (res.status !== NT_DOC_STATUS.OK || !envelope || envelope["ok"] !== true) {
        const mapped = mapNativeError(res, envelope);
        return {
          ok: false,
          errorCode: mapped.errorCode,
          message: mapped.message,
          details: mapped.details
        };
      }
      const nextDocument = envelope["document"];
      const appliedDelta = parseEnvelope(payload);
      return {
        ok: true,
        nextDocument,
        nextDocumentJson: JSON.stringify(nextDocument),
        ...(appliedDelta !== null && { delta: appliedDelta as DocumentDelta })
      };
    },

    async tryRebaseIndependentOp({
      kind,
      document,
      op,
      idSeed,
      batchOpIndex = 0,
      allowIndependent,
      interveningDeltas
    }: DocumentCoreRebaseOpArgs): Promise<DocumentCoreTransitionResult | null> {
      if (kind !== "timeline" || allowIndependent !== true) {
        return null;
      }
      if (interveningDeltas.length === 0) {
        return null;
      }
      const core = await getTimelineCore();
      const opJson = JSON.stringify(op);
      for (const entry of interveningDeltas) {
        if (
          entry.deltaOmitted ||
          !entry.delta ||
          entry.delta.kind !== "timeline"
        ) {
          return null;
        }
        const interveningDomain = classifyTimelineDeltaDomain(
          entry.delta as TimelineDocumentDelta
        );
        const representativeOp =
          TIMELINE_DOMAIN_REPRESENTATIVE_OP[interveningDomain];
        const check = core.areTimelineOpsIndependent(opJson, representativeOp);
        const envelope = parseEnvelope(check.json);
        if (
          check.status !== NT_DOC_STATUS.OK ||
          !envelope ||
          envelope["ok"] !== true ||
          envelope["independent"] !== true
        ) {
          return null;
        }
      }
      const res = core.evaluateTimelineOp(
        JSON.stringify(document),
        opJson,
        idSeed,
        batchOpIndex
      );
      return mapTransitionResult("timeline", res);
    },

    composeForwardPayload({
      kind,
      payloadFormat,
      earlierForwardPayload,
      nextForwardPayload,
      nextDocument
    }: DocumentCoreComposeForwardArgs): string {
      if (payloadFormat === "patch" || payloadFormat === "snapshot_ref") {
        const composed = composePatchTransitionPayloads({
          kind,
          earlierPayloadFormat: payloadFormat,
          nextPayloadFormat: payloadFormat,
          earlierForwardPayload,
          earlierInversePayload: payloadFormat === "snapshot_ref" ? earlierForwardPayload : "[]",
          nextForwardPayload,
          nextInversePayload: payloadFormat === "snapshot_ref" ? nextForwardPayload : "[]"
        });
        return composed ? composed.forwardPayload : nextForwardPayload;
      }
      if (payloadFormat !== "delta") {
        return nextForwardPayload;
      }
      if (kind === "workflow") {
        return composeWorkflowDeltas(earlierForwardPayload, nextForwardPayload);
      }
      if (kind === "script") {
        return composeScriptDeltas(earlierForwardPayload, nextForwardPayload);
      }
      if (kind === "storyboard") {
        return composeStoryboardDeltas(
          earlierForwardPayload,
          nextForwardPayload
        );
      }
      if (kind === "timeline") {
        return composeTimelineDeltas(earlierForwardPayload, nextForwardPayload);
      }
      if (isExtraNativeKind(kind)) {
        return composeExtraDeltas(
          kind,
          earlierForwardPayload,
          nextForwardPayload,
          nextDocument
        );
      }
      return nextForwardPayload;
    },

    composeInversePayload({
      kind,
      payloadFormat,
      nextPayloadFormat = payloadFormat,
      earlierInversePayload,
      nextInversePayload,
      beforeDocument,
      afterDocument
    }: DocumentCoreComposeInverseArgs): string | null {
      if (payloadFormat !== nextPayloadFormat || !isSupportedNativeKind(kind)) {
        return null;
      }
      if (payloadFormat === "patch" || payloadFormat === "snapshot_ref") {
        const composed = composePatchTransitionPayloads({
          kind,
          earlierPayloadFormat: payloadFormat,
          nextPayloadFormat,
          earlierForwardPayload: payloadFormat === "snapshot_ref" ? earlierInversePayload : "[]",
          earlierInversePayload,
          nextForwardPayload: payloadFormat === "snapshot_ref" ? nextInversePayload : "[]",
          nextInversePayload,
          beforeDocument,
          afterDocument
        });
        return composed ? composed.inversePayload : null;
      }
      if (payloadFormat !== "delta") {
        return null;
      }
      return tryComposeInverseDeltaPayload(
        kind,
        earlierInversePayload,
        nextInversePayload,
        beforeDocument
      );
    },

    composeTransitionPayloads({
      kind,
      earlierPayloadFormat,
      nextPayloadFormat,
      earlierForwardPayload,
      earlierInversePayload,
      nextForwardPayload,
      nextInversePayload,
      beforeDocument,
      afterDocument
    }: DocumentCoreComposeTransitionArgs): ComposedNativeTransitionPayloads | null {
      if (
        earlierPayloadFormat !== nextPayloadFormat ||
        !isSupportedNativeKind(kind)
      ) {
        return null;
      }
      if (
        earlierPayloadFormat === "patch" ||
        earlierPayloadFormat === "snapshot_ref"
      ) {
        return composePatchTransitionPayloads({
          kind,
          earlierPayloadFormat,
          nextPayloadFormat,
          earlierForwardPayload,
          earlierInversePayload,
          nextForwardPayload,
          nextInversePayload,
          beforeDocument,
          afterDocument
        });
      }
      if (earlierPayloadFormat !== "delta") {
        return null;
      }
      const inversePayload = tryComposeInverseDeltaPayload(
        kind,
        earlierInversePayload,
        nextInversePayload,
        beforeDocument
      );
      if (inversePayload === null) {
        return null;
      }
      if (
        kind === "timeline" &&
        !canReversiblyComposeTimelineDeltas(
          earlierForwardPayload,
          nextForwardPayload
        )
      ) {
        return null;
      }
      let forwardPayload: string;
      if (kind === "workflow") {
        forwardPayload = composeWorkflowDeltas(
          earlierForwardPayload,
          nextForwardPayload
        );
      } else if (kind === "script") {
        forwardPayload = composeScriptDeltas(
          earlierForwardPayload,
          nextForwardPayload
        );
      } else if (kind === "storyboard") {
        forwardPayload = composeStoryboardDeltas(
          earlierForwardPayload,
          nextForwardPayload
        );
      } else if (kind === "timeline") {
        forwardPayload = composeTimelineDeltas(
          earlierForwardPayload,
          nextForwardPayload
        );
      } else {
        forwardPayload = composeExtraDeltas(
          kind,
          earlierForwardPayload,
          nextForwardPayload,
          afterDocument
        );
      }
      return {
        payloadFormat: "delta",
        forwardPayload,
        inversePayload
      };
    }
  };
}
