/**
 * Native N-API / WASM `DocumentCoreEvaluator` wrapping `@nodetool-ai/document-cores`
 * for `WorkspaceDocumentBackend` (D2 §1, D2 §2, D3 §2, D4 §1).
 *
 * Executes stateless per-call transitions through the shared Qt-free C++20
 * `nodetool_workflow_core`, `nodetool_script_core`, `nodetool_storyboard_core`,
 * and `nodetool_timeline_core` via the native N-API v8 addon (with automatic or
 * explicit `forceWasm: true` fallback to `@nodetool-ai/document-cores-wasm`),
 * eliminating TypeScript reducer duplication while keeping zero resident
 * per-tenant handles alive on Cloud servers.
 */
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  NT_DOC_STATUS,
  loadScriptCore,
  loadStoryboardCore,
  loadTimelineCore,
  loadWorkflowCore,
  tryLoadNapiScriptCore,
  tryLoadNapiStoryboardCore,
  tryLoadNapiTimelineCore,
  tryLoadNapiWorkflowCore,
  type DocumentCoreBackendKind,
  type DocumentCoreCallResult,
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

export interface NativeDocumentCoreEvaluatorOptions {
  /** Force the WebAssembly fallback instead of attempting the native N-API addon. */
  readonly forceWasm?: boolean;
  /** Explicit backend preference (`"napi"` requires native addon; `"wasm"` forces WASM). */
  readonly preferBackend?: DocumentCoreBackendKind;
  /** Explicit path to a built `nodetool_document_cores_napi.node` addon. */
  readonly napiPath?: string;
  /** Optional pre-fetched `.wasm` bytes forwarded to `@nodetool-ai/document-cores-wasm`. */
  readonly wasmBinary?: Uint8Array;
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

type SupportedNativeKind = "workflow" | "script" | "storyboard" | "timeline";

function isSupportedNativeKind(kind: LiveDocumentKind): kind is SupportedNativeKind {
  return (
    kind === "workflow" ||
    kind === "script" ||
    kind === "storyboard" ||
    kind === "timeline"
  );
}

function mapTransitionResult(
  kind: SupportedNativeKind,
  res: DocumentCoreCallResult
): DocumentCoreTransitionResult {
  const envelope = parseEnvelope(res.json);
  if (res.status !== NT_DOC_STATUS.OK || !envelope || envelope["ok"] !== true) {
    return mapNativeError(res, envelope);
  }
  const nextDocument = envelope["document"];
  const delta = isRecord(envelope["delta"])
    ? (envelope["delta"] as DocumentDelta)
    : undefined;
  const inverseDelta = isRecord(envelope["inverseDelta"])
    ? envelope["inverseDelta"]
    : { kind };
  const idMap = extractIdMap(envelope["idMap"]);

  return {
    ok: true,
    changed: envelope["changed"] === true,
    nextDocument,
    nextDocumentJson: JSON.stringify(nextDocument),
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
 * (C++20 `nodetool_workflow_core`, `nodetool_script_core`,
 * `nodetool_storyboard_core`, and `nodetool_timeline_core` via N-API v8, with
 * automatic or forced WASM fallback).
 */
export function createNativeDocumentCoreEvaluator(
  options: NativeDocumentCoreEvaluatorOptions = {}
): NativeDocumentCoreEvaluator {
  let workflowCorePromise: Promise<WorkflowCoreModule> | null = null;
  let scriptCorePromise: Promise<ScriptCoreModule> | null = null;
  let storyboardCorePromise: Promise<StoryboardCoreModule> | null = null;
  let timelineCorePromise: Promise<TimelineCoreModule> | null = null;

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
      const docJson = JSON.stringify(document);
      const opJson = JSON.stringify(op);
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
      const docJson = JSON.stringify(document);
      const opsJson = JSON.stringify(ops);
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
      nextForwardPayload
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
      return nextForwardPayload;
    }
  };
}
