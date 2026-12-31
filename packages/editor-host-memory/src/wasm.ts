import {
  DocumentUnsupportedError,
  DocumentValidationError,
  type ApplyDocumentBatchRequest,
  type ApplyDocumentOpRequest,
  type CommitDocumentPatchRequest,
  type DocumentDelta,
  type DocumentOperation,
  type LiveDocumentKind
} from "@nodetool-ai/document-client";
import type { DocumentCoreCallResult } from "@nodetool-ai/document-cores-wasm";
import { documentDeltaSchema, isRecord, sha256Hex } from "@nodetool-ai/protocol";
import { fingerprint, hashBytes } from "./resources.js";

export type EditRequest = ApplyDocumentOpRequest | ApplyDocumentBatchRequest | CommitDocumentPatchRequest;

export interface DocumentVersion {
  readonly json: string;
  readonly fileBytes?: Uint8Array;
}

export interface Transition {
  readonly next: DocumentVersion;
  readonly changed: boolean;
  readonly delta?: DocumentDelta;
  readonly inverseDelta?: DocumentDelta;
  readonly idMap?: Readonly<Record<string, string>>;
}

function decode(result: DocumentCoreCallResult): Record<string, unknown> {
  const payload: unknown = JSON.parse(result.json);
  if (!isRecord(payload)) {
    throw new DocumentValidationError("Invalid response from the document core");
  }
  if (result.status !== 0 || !payload.ok) {
    const error = isRecord(payload.error) ? payload.error : payload;
    throw new DocumentValidationError(
      typeof error.message === "string" ? error.message : "The document core rejected this edit",
      {
        conflictCode: error.code === "missing_node_type_contract" ? error.code : undefined,
        failedIndex: typeof error.failedIndex === "number" ? error.failedIndex : undefined
      }
    );
  }
  return payload;
}

async function openHandle(kind: LiveDocumentKind, json: string) {
  switch (kind) {
    case "workflow":
      return (await import("@nodetool-ai/document-cores-wasm/workflow")).createWorkflowHandle(json);
    case "script":
      return (await import("@nodetool-ai/document-cores-wasm/script")).createScriptHandle(json);
    case "storyboard":
      return (await import("@nodetool-ai/document-cores-wasm/storyboard")).createStoryboardHandle(json);
    case "timeline":
      return (await import("@nodetool-ai/document-cores-wasm/timeline")).createTimelineHandle(json);
    default:
      return (await import("@nodetool-ai/document-cores-wasm/extras")).createExtraHandle(kind, json);
  }
}

async function evaluateEdit(json: string, request: ApplyDocumentOpRequest | ApplyDocumentBatchRequest): Promise<Transition> {
  const seed = request.idSeed ?? request.mutationId;
  const contracts = JSON.stringify(request.nodeTypeContracts ?? {});
  // An authoritative handle lives for one transaction. Optimistic roots never share it.
  const handle = await openHandle(request.kind, json);
  try {
    const result = decode("ops" in request
      ? handle.applyBatch(JSON.stringify(request.ops), seed, contracts)
      : handle.applyOp(JSON.stringify(request.op), seed, 0, contracts));
    const idMap: Record<string, string> = {};
    if (isRecord(result.idMap)) {
      for (const [key, value] of Object.entries(result.idMap)) {
        if (typeof value === "string") {
          idMap[key] = value;
        }
      }
    }
    return {
      next: { json: JSON.stringify(result.document) },
      changed: result.changed === true,
      delta: documentDeltaSchema.optional().parse(result.delta),
      inverseDelta: documentDeltaSchema.optional().parse(result.inverseDelta),
      idMap
    };
  } finally {
    handle.dispose();
  }
}

export async function isIndependent(op: DocumentOperation, intervening: readonly DocumentOperation[]): Promise<boolean> {
  const { loadTimelineWasmCore } = await import("@nodetool-ai/document-cores-wasm/timeline");
  const timeline = await loadTimelineWasmCore();
  const json = JSON.stringify(op);
  return intervening.every((other) =>
    decode(timeline.areTimelineOpsIndependent(json, JSON.stringify(other))).independent === true
  );
}

function unifiedDiff(payload: string): string {
  if (payload.trimStart().startsWith("{")) {
    const envelope: unknown = JSON.parse(payload);
    if (isRecord(envelope) && typeof envelope.diff === "string") {
      return envelope.diff;
    }
  }
  return payload;
}

function snapshotHash(payload: string): string {
  if (/^[0-9a-f]{64}$/.test(payload)) {
    return payload;
  }
  const envelope: unknown = JSON.parse(payload);
  if (isRecord(envelope)) {
    const hash = envelope.sha256 ?? envelope.blobSha256 ?? envelope.blobHash ?? envelope.hash;
    if (typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash)) {
      return hash;
    }
  }
  throw new DocumentValidationError("Invalid snapshot reference");
}

async function applySnapshot(version: DocumentVersion, request: CommitDocumentPatchRequest): Promise<DocumentVersion> {
  if (!["model3d", "game", "image_document"].includes(request.kind)) {
    throw new DocumentUnsupportedError(`Snapshot references are unavailable for ${request.kind}`);
  }
  const forward = snapshotHash(request.forwardPayload);
  const inverse = snapshotHash(request.inversePayload);
  const current: unknown = JSON.parse(version.json);
  const next: unknown = JSON.parse(request.nextDocumentJson ?? "{}");
  if (!isRecord(current) || !isRecord(next)) {
    throw new DocumentValidationError("A snapshot must contain a document object");
  }
  const previousHash = version.fileBytes
    ? await hashBytes(version.fileBytes)
    : current.content_hash ?? (request.kind !== "model3d" ? sha256Hex(version.json) : undefined);
  if ((previousHash && inverse !== previousHash) ||
      (request.fileBytes && forward !== await hashBytes(request.fileBytes))) {
    throw new DocumentValidationError("Snapshot reference does not match the document bytes");
  }
  if (request.kind === "model3d") {
    // The binary is the snapshot. Its companion JSON carries partial asset metadata.
    return { json: JSON.stringify({ ...current, ...next, content_hash: forward }), fileBytes: request.fileBytes };
  }
  // Game and sketch snapshots contain the complete replacement document.
  const json = request.fileBytes
    ? new TextDecoder("utf-8", { fatal: true }).decode(request.fileBytes)
    : request.nextDocumentJson;
  if (!json || (!request.fileBytes && sha256Hex(json) !== forward)) {
    throw new DocumentValidationError("Missing or mismatched snapshot reference bytes");
  }
  const supplied: unknown = JSON.parse(json);
  if (!isRecord(supplied) || (request.nextDocumentJson !== undefined && fingerprint(next) !== fingerprint(supplied))) {
    throw new DocumentValidationError("nextDocumentJson does not match the snapshot reference");
  }
  return { json, fileBytes: request.fileBytes ?? new TextEncoder().encode(json) };
}

async function applyPatch(version: DocumentVersion, request: CommitDocumentPatchRequest): Promise<DocumentVersion> {
  if (request.payloadFormat === "snapshot_ref") {
    return applySnapshot(version, request);
  }
  if (["workflow", "script", "storyboard", "timeline"].includes(request.kind)) {
    throw new DocumentUnsupportedError(`Use live operations for ${request.kind}`);
  }
  const { loadExtraWasmCore } = await import("@nodetool-ai/document-cores-wasm/extras");
  const core = await loadExtraWasmCore();
  const before: unknown = JSON.parse(version.json);
  let next: unknown;
  let restored: unknown;
  if (request.kind === "text-document") {
    if (!isRecord(before) || typeof before.text !== "string") {
      throw new DocumentValidationError("A text document must contain text");
    }
    const { text } = decode(core.applyUnifiedDiff(before.text, unifiedDiff(request.forwardPayload)));
    if (typeof text !== "string" ||
        (request.fileBytes && new TextDecoder("utf-8", { fatal: true }).decode(request.fileBytes) !== text)) {
      throw new DocumentValidationError("Text patch does not match fileBytes");
    }
    if (request.nextDocumentJson !== undefined) {
      const provided: unknown = JSON.parse(request.nextDocumentJson);
      const claimed = isRecord(provided) ? provided.text ?? provided.content : provided;
      if (claimed !== text) {
        throw new DocumentValidationError("nextDocumentJson does not match forwardPayload");
      }
    }
    next = { ...before, text };
    restored = { ...before, text: decode(core.applyUnifiedDiff(text, unifiedDiff(request.inversePayload))).text };
  } else {
    next = decode(core.applyJsonPatch(version.json, request.forwardPayload)).document;
    restored = decode(core.applyJsonPatch(JSON.stringify(next), request.inversePayload)).document;
  }
  if (fingerprint(restored) !== fingerprint(before)) {
    throw new DocumentValidationError("inversePayload does not restore the original document");
  }
  if (request.kind !== "text-document" && request.nextDocumentJson !== undefined && fingerprint(next) !== fingerprint(JSON.parse(request.nextDocumentJson))) {
    throw new DocumentValidationError("nextDocumentJson does not match forwardPayload");
  }
  return { json: JSON.stringify(next), fileBytes: request.fileBytes };
}

export async function evaluate(version: DocumentVersion, request: EditRequest): Promise<Transition> {
  if (!("payloadFormat" in request)) {
    return evaluateEdit(version.json, request);
  }
  if (request.delta && request.delta.kind !== request.kind) {
    throw new DocumentValidationError("Patch delta targets another document kind");
  }
  try {
    return { next: await applyPatch(version, request), changed: true, delta: request.delta };
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) {
      throw new DocumentValidationError("Invalid patch payload", { cause: error });
    }
    throw error;
  }
}
