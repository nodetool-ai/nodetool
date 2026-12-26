/**
 * Native N-API / WASM `DocumentCoreEvaluator` wrapping `@nodetool-ai/document-cores`
 * for `WorkspaceDocumentBackend` (D2 §1, D2 §2, D4 §1).
 *
 * Executes stateless per-call transitions through the shared Qt-free C++20
 * `nodetool_workflow_core` via the native N-API v8 addon (with automatic or
 * explicit `forceWasm: true` fallback to `@nodetool-ai/document-cores-wasm`),
 * eliminating TypeScript workflow reducer duplication while keeping zero
 * resident per-tenant handles alive on Cloud servers.
 */
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  NT_DOC_STATUS,
  loadWorkflowCore,
  tryLoadNapiWorkflowCore,
  type DocumentCoreBackendKind,
  type DocumentCoreCallResult,
  type WorkflowCoreModule
} from "@nodetool-ai/document-cores";
import type {
  DocumentCoreApplyPayloadArgs,
  DocumentCoreApplyPayloadResult,
  DocumentCoreBatchEvalArgs,
  DocumentCoreComposeForwardArgs,
  DocumentCoreEvaluator,
  DocumentCoreOpEvalArgs,
  DocumentCoreTransitionResult
} from "@nodetool-ai/document-services/backend";
import {
  documentConflictCodeSchema,
  isRecord,
  isString,
  type DocumentConflictCode,
  type DocumentDelta,
  type LiveDocumentKind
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

function mapTransitionResult(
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
    : { kind: "workflow" };
  const idMap = extractIdMap(envelope["idMap"]);

  return {
    ok: true,
    changed: envelope["changed"] === true,
    nextDocument,
    nextDocumentJson: JSON.stringify(nextDocument),
    payloadFormat: "delta",
    forwardPayload: JSON.stringify(delta ?? { kind: "workflow" }),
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

async function resolveWorkflowCoreModule(
  options: NativeDocumentCoreEvaluatorOptions
): Promise<WorkflowCoreModule> {
  const preferBackend: DocumentCoreBackendKind | undefined = options.forceWasm
    ? "wasm"
    : options.preferBackend;

  if (preferBackend === "wasm") {
    return loadWorkflowCore({
      preferBackend: "wasm",
      wasmBinary: options.wasmBinary
    });
  }

  if (options.napiPath || process.env["NODETOOL_DOCUMENT_CORES_NAPI_PATH"]) {
    return loadWorkflowCore({
      preferBackend,
      napiPath: options.napiPath,
      wasmBinary: options.wasmBinary
    });
  }

  // Try installed optional platform package (`@nodetool-ai/document-cores-<target>`).
  const installedNative = tryLoadNapiWorkflowCore();
  if (installedNative !== null) {
    return installedNative;
  }

  // In monorepo checkouts without optional platform packages installed, pick up
  // the locally built C++20 N-API addon when present.
  const devAddonPath = findDevNapiAddonPath();
  if (devAddonPath !== undefined) {
    const devNative = tryLoadNapiWorkflowCore({ napiPath: devAddonPath });
    if (devNative !== null) {
      return devNative;
    }
  }

  // Fall back automatically to `@nodetool-ai/document-cores-wasm` (unless caller
  // explicitly pinned `preferBackend: "napi"`).
  return loadWorkflowCore({
    preferBackend,
    wasmBinary: options.wasmBinary
  });
}

/**
 * Create a `DocumentCoreEvaluator` backed by `@nodetool-ai/document-cores`
 * (C++20 `nodetool_workflow_core` via N-API v8, with automatic or forced WASM
 * fallback).
 */
export function createNativeDocumentCoreEvaluator(
  options: NativeDocumentCoreEvaluatorOptions = {}
): NativeDocumentCoreEvaluator {
  let corePromise: Promise<WorkflowCoreModule> | null = null;

  const getCore = (): Promise<WorkflowCoreModule> => {
    corePromise ??= resolveWorkflowCoreModule(options);
    return corePromise;
  };

  return {
    supportsKind(kind: LiveDocumentKind): boolean {
      return kind === "workflow";
    },

    async getBackendKind(): Promise<DocumentCoreBackendKind> {
      const core = await getCore();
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
      if (kind !== "workflow") {
        return {
          ok: false,
          errorCode: "validation",
          message: `Native document core does not yet support kind "${kind}"`
        };
      }
      const core = await getCore();
      const res = core.evaluateWorkflowOp(
        JSON.stringify(document),
        JSON.stringify(op),
        idSeed,
        batchOpIndex,
        nodeTypeContracts ? JSON.stringify(nodeTypeContracts) : ""
      );
      return mapTransitionResult(res);
    },

    async applyBatch({
      kind,
      document,
      ops,
      idSeed,
      nodeTypeContracts
    }: DocumentCoreBatchEvalArgs): Promise<DocumentCoreTransitionResult> {
      if (kind !== "workflow") {
        return {
          ok: false,
          errorCode: "validation",
          message: `Native document core does not yet support kind "${kind}"`
        };
      }
      const core = await getCore();
      const res = core.evaluateWorkflowBatch(
        JSON.stringify(document),
        JSON.stringify(ops),
        idSeed,
        nodeTypeContracts ? JSON.stringify(nodeTypeContracts) : ""
      );
      return mapTransitionResult(res);
    },

    async applyUndoPayload({
      kind,
      document,
      payloadFormat,
      payload
    }: DocumentCoreApplyPayloadArgs): Promise<DocumentCoreApplyPayloadResult> {
      if (kind !== "workflow") {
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
          message: `Workflow core expects payloadFormat "delta" (got "${payloadFormat}")`
        };
      }
      const core = await getCore();
      const res = core.applyWorkflowDelta(JSON.stringify(document), payload);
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

    composeForwardPayload({
      kind,
      payloadFormat,
      earlierForwardPayload,
      nextForwardPayload
    }: DocumentCoreComposeForwardArgs): string {
      if (kind === "workflow" && payloadFormat === "delta") {
        return composeWorkflowDeltas(earlierForwardPayload, nextForwardPayload);
      }
      return nextForwardPayload;
    }
  };
}
