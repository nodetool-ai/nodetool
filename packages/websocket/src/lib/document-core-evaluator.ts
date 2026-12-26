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
  type LoadDocumentCoreOptions,
  type ScriptCoreModule,
  type StoryboardCoreModule,
  type TimelineCoreModule,
  type WorkflowCoreModule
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
  extractTextContent,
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

export interface NativeDocumentCoreEvaluator extends DocumentCoreEvaluator {
  /** Resolves and returns the active native core backend (`"napi"` or `"wasm"`). */
  getBackendKind(): Promise<DocumentCoreBackendKind>;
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

function unwrapExtraDocumentInput(
  kind: ExtraNativeKind,
  document: unknown
): {
  readonly coreInputJson: string;
  readonly model3dEnvelope: Record<string, unknown> | null;
} {
  if (kind === "model3d" && isModel3dAssetEnvelope(document)) {
    const scene = isRecord(document["scene"])
      ? document["scene"]
      : { version: 1, objects: [], selectedTarget: null };
    return {
      coreInputJson: JSON.stringify(scene),
      model3dEnvelope: document
    };
  }
  return {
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

  return {
    ok: true,
    changed: envelope["changed"] === true,
    nextDocument: finalized.nextDocument,
    nextDocumentJson: finalized.nextDocumentJson,
    ...(finalized.fileBytes !== undefined && { fileBytes: finalized.fileBytes }),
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
  document: unknown
): Promise<UndoBlobStore | null> {
  const rec = isRecord(document) ? document : {};
  const userId = isString(rec["user_id"])
    ? rec["user_id"]
    : isString(rec["userId"])
      ? rec["userId"]
      : undefined;
  const projectId = isString(rec["project_id"])
    ? rec["project_id"]
    : isString(rec["projectId"])
      ? rec["projectId"]
      : undefined;
  if (options.resolveUndoBlobStore) {
    return options.resolveUndoBlobStore({ userId, projectId });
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
  let workflowCorePromise: Promise<WorkflowCoreModule> | null = null;
  let scriptCorePromise: Promise<ScriptCoreModule> | null = null;
  let storyboardCorePromise: Promise<StoryboardCoreModule> | null = null;
  let timelineCorePromise: Promise<TimelineCoreModule> | null = null;
  let extraCorePromise: Promise<ExtraCoreModule> | null = null;

  const getWorkflowCore = (): Promise<WorkflowCoreModule> => {
    workflowCorePromise ??= resolveCoreModule(
      options,
      loadWorkflowCore,
      tryLoadNapiWorkflowCore
    );
    return workflowCorePromise;
  };

  const getScriptCore = (): Promise<ScriptCoreModule> => {
    scriptCorePromise ??= resolveCoreModule(
      options,
      loadScriptCore,
      tryLoadNapiScriptCore
    );
    return scriptCorePromise;
  };

  const getStoryboardCore = (): Promise<StoryboardCoreModule> => {
    storyboardCorePromise ??= resolveCoreModule(
      options,
      loadStoryboardCore,
      tryLoadNapiStoryboardCore
    );
    return storyboardCorePromise;
  };

  const getTimelineCore = (): Promise<TimelineCoreModule> => {
    timelineCorePromise ??= resolveCoreModule(
      options,
      loadTimelineCore,
      tryLoadNapiTimelineCore
    );
    return timelineCorePromise;
  };

  const getExtraCore = (): Promise<ExtraCoreModule> => {
    extraCorePromise ??= resolveCoreModule(
      options,
      loadExtraCore,
      tryLoadNapiExtraCore
    );
    return extraCorePromise;
  };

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
        const core = await getExtraCore();
        const { coreInputJson, model3dEnvelope } = unwrapExtraDocumentInput(
          kind,
          document
        );
        const res = core.evaluateExtraOp(
          kind as ExtraDocumentKindInput,
          coreInputJson,
          opJson,
          idSeed,
          batchOpIndex
        );
        return mapTransitionResult(kind, res, model3dEnvelope, document);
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
        return mapTransitionResult(kind, res);
      }
      if (kind === "script") {
        const core = await getScriptCore();
        const res = core.evaluateScriptOp(docJson, opJson, idSeed, batchOpIndex);
        return mapTransitionResult(kind, res);
      }
      if (kind === "storyboard") {
        const core = await getStoryboardCore();
        const res = core.evaluateStoryboardOp(
          docJson,
          opJson,
          idSeed,
          batchOpIndex
        );
        return mapTransitionResult(kind, res);
      }
      const core = await getTimelineCore();
      const res = core.evaluateTimelineOp(
        docJson,
        opJson,
        idSeed,
        batchOpIndex
      );
      return mapTransitionResult(kind, res);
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
        const core = await getExtraCore();
        const { coreInputJson, model3dEnvelope } = unwrapExtraDocumentInput(
          kind,
          document
        );
        const res = core.evaluateExtraBatch(
          kind as ExtraDocumentKindInput,
          coreInputJson,
          opsJson,
          idSeed
        );
        return mapTransitionResult(kind, res, model3dEnvelope, document);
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
        return mapTransitionResult(kind, res);
      }
      if (kind === "script") {
        const core = await getScriptCore();
        const res = core.evaluateScriptBatch(docJson, opsJson, idSeed);
        return mapTransitionResult(kind, res);
      }
      if (kind === "storyboard") {
        const core = await getStoryboardCore();
        const res = core.evaluateStoryboardBatch(docJson, opsJson, idSeed);
        return mapTransitionResult(kind, res);
      }
      const core = await getTimelineCore();
      const res = core.evaluateTimelineBatch(docJson, opsJson, idSeed);
      return mapTransitionResult(kind, res);
    },

    async applyUndoPayload({
      kind,
      document,
      payloadFormat,
      payload
    }: DocumentCoreApplyPayloadArgs): Promise<DocumentCoreApplyPayloadResult> {
      if (!isSupportedNativeKind(kind)) {
        return {
          ok: false,
          errorCode: "validation",
          message: `Native document core does not yet support kind "${kind}"`
        };
      }

      if (isExtraNativeKind(kind)) {
        if (payloadFormat === "snapshot_ref") {
          try {
            const ref = parseSnapshotRefPayload(payload);
            const store = await resolveBlobStoreForDocument(options, document);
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
              delta:
                kind === "game"
                  ? { kind: "game", replaced: true, draftSha256: ref.sha256 }
                  : { kind }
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
            return {
              ok: true,
              nextDocument: finalized.nextDocument,
              nextDocumentJson: finalized.nextDocumentJson,
              fileBytes: bytes,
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
          return {
            ok: true,
            nextDocument: finalized.nextDocument,
            nextDocumentJson: finalized.nextDocumentJson,
            ...(finalized.fileBytes !== undefined && {
              fileBytes: finalized.fileBytes
            }),
            delta: { kind }
          };
        }

        const { coreInputJson, model3dEnvelope } = unwrapExtraDocumentInput(
          kind,
          document
        );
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
    }
  };
}
