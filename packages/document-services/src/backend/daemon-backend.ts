/**
 * `DaemonDocumentBackend` skeleton implementing `DocumentBackend` over an
 * injected daemon RPC client (`documents.live.v1`, D2 §1, D2 §4).
 *
 * Uses structural client interfaces with zero `@nodetool-ai/daemon-client`
 * import so `@nodetool-ai/document-services` stays free of daemon runtime
 * dependencies while supporting capability checks, §6.5 `retire` upgrade
 * handoff with whole-backend fallback, and wire error mapping.
 */
import {
  DOCUMENT_LIVE_CAPABILITY,
  DOCUMENT_LIVE_REQUIRED_CAPABILITIES,
  documentConflictCodeSchema,
  isBoolean,
  isNumber,
  isRecord,
  isString,
  normalizeLiveDocumentKind,
  type ApplyDocumentBatchRequest,
  type ApplyDocumentOpRequest,
  type CommitDocumentPatchRequest,
  type DocumentCheckpointOutcome,
  type DocumentCheckpointRequest,
  type DocumentConflictCode,
  type DocumentDelta,
  type DocumentDeltasSinceResult,
  type DocumentMutationOutcome,
  type DocumentOperation,
  type DocumentSnapshotResult,
  type DocumentUiHintRequest,
  type DocumentUiHintType,
  type DocumentUndoPayloadFormat,
  type DocumentUndoRequest,
  type LiveDocumentKind,
  type NodeTypeContract,
  type RefDocumentKind
} from "@nodetool-ai/protocol";
import type { ProjectScope } from "../reads/scope.js";
import { saveDocument, type SaveDocumentRequest, type SaveDocumentResult } from "../save.js";
import {
  DocumentBackendError,
  DocumentConflictError,
  DocumentForbiddenError,
  DocumentNotFoundError,
  DocumentPayloadTooLargeError,
  DocumentUnavailableError,
  DocumentUnsupportedError,
  DocumentValidationError,
  type DocumentErrorDetails,
  type DocumentErrorDetailValue
} from "./errors.js";
import type { DocumentBackend } from "./types.js";

/** Canonical local single-user daemon owner id (rule R8). */
export const LOCAL_DAEMON_OWNER_ID = "1";

/**
 * Maximum serialized request header byte length accepted by `nodetool-daemon`
 * (`native/daemon/wire/src/frame.cpp` / `@nodetool-ai/daemon-client` `MAX_HEADER_BYTES`).
 * Until a negotiated large-payload envelope capability is supported by both
 * endpoints, live document RPCs must enforce this bound before sending
 * (`ASTRA-DOC-BE-46`).
 */
export const MAX_DAEMON_DOCUMENT_HEADER_BYTES = 1024 * 1024;

/** Conservative decimal digit width reserved for the wire request `id` field. */
const HEADER_ID_SIZE_RESERVE = 999_999_999;

/** Required capabilities for `DaemonDocumentBackend` (D2 §1). */
export const DAEMON_DOCUMENT_BACKEND_CAPABILITIES =
  DOCUMENT_LIVE_REQUIRED_CAPABILITIES;

export interface DocumentDaemonLimits {
  readonly maxPayloadBytes?: number;
  readonly maxHeaderBytes?: number;
}

export interface DocumentDaemonWelcome {
  readonly owner?: string;
  readonly userId?: string;
  readonly database?: string;
  readonly capabilities?: readonly string[];
  readonly limits?: DocumentDaemonLimits;
}

export interface DocumentDaemonCallOptions {
  readonly requireCapabilities?: readonly string[];
  readonly signal?: AbortSignal;
  readonly priority?: number;
}

export interface DocumentDaemonCallResult {
  readonly result?: unknown;
  readonly payload?: Uint8Array;
}

/** Typed RPC parameters sent over `documents.*` daemon calls. */
export interface DocumentDaemonRpcParams {
  readonly kind?: LiveDocumentKind;
  readonly id?: string;
  readonly scope?: ProjectScope;
  readonly fromRevision?: number;
  readonly op?: DocumentOperation;
  readonly ops?: readonly DocumentOperation[];
  readonly expectedRevision?: number;
  readonly mutationId?: string;
  readonly idSeed?: string;
  readonly label?: string;
  readonly groupId?: string;
  readonly allowIndependent?: boolean;
  readonly requiresMutationId?: string;
  readonly editingInstance?: string;
  readonly nodeTypeContracts?: Readonly<Record<string, NodeTypeContract>>;
  readonly payloadFormat?: DocumentUndoPayloadFormat;
  readonly nextDocumentJson?: string;
  readonly forwardPayload?: string;
  readonly inversePayload?: string;
  readonly delta?: DocumentDelta;
  readonly targetSeq?: number;
  readonly targetMutationId?: string;
  readonly allowCrossUserUndo?: boolean;
  readonly name?: string;
  readonly saveType?: DocumentCheckpointRequest["saveType"];
  readonly materializedFileHash?: string;
  readonly hintType?: DocumentUiHintType;
  readonly payload?: DocumentUiHintRequest["payload"];
}

/**
 * Structural RPC client contract satisfied by `@nodetool-ai/daemon-client`'s
 * `DaemonClient` or test doubles.
 */
export interface DocumentDaemonClient {
  readonly welcome?: DocumentDaemonWelcome;
  readonly capabilities?: ReadonlySet<string>;
  call(
    method: string,
    params?: DocumentDaemonRpcParams,
    payload?: Uint8Array,
    options?: DocumentDaemonCallOptions
  ): Promise<DocumentDaemonCallResult>;
  retire?(reason?: string): Promise<void>;
  close?(): Promise<void>;
}

export interface DaemonDocumentBackendOptions {
  /** Must equal `LOCAL_DAEMON_OWNER_ID` (`"1"`, rule R8). */
  readonly ownerUserId?: string;
  /** Optional custom `saveLegacy` delegate (defaults to `saveDocument`). */
  readonly saveLegacy?: <K extends RefDocumentKind>(
    req: SaveDocumentRequest<K>
  ) => Promise<SaveDocumentResult<K>>;
}

export interface DaemonUpgradeFallbackOptions extends DaemonDocumentBackendOptions {
  readonly client: DocumentDaemonClient;
  /**
   * Optional §6.5 `retire` upgrade-handoff hook: retires an older daemon that
   * lacks `documents.live.v1` and returns a newly connected client.
   */
  readonly retireAndReconnect?: (
    staleClient: DocumentDaemonClient,
    missingCapabilities: readonly string[]
  ) => Promise<DocumentDaemonClient | null>;
  /** Whole-backend fallback (`WorkspaceDocumentBackend`) if `documents.live.v1` remains unavailable. */
  readonly fallbackBackend: () => DocumentBackend;
}

export type DaemonDocumentBackendResolution =
  | {
      readonly mode: "daemon";
      readonly backend: DaemonDocumentBackend;
      readonly client: DocumentDaemonClient;
      readonly retired: boolean;
    }
  | {
      readonly mode: "workspace-fallback";
      readonly backend: DocumentBackend;
      readonly retired: boolean;
      readonly missingCapabilities: readonly string[];
    };

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const utf8Encoder = new TextEncoder();

/**
 * Compute the serialized UTF-8 byte length of a `documents.*` RPC request
 * header matching `@nodetool-ai/daemon-client`'s `requestText(...)` format.
 */
export function measureDaemonDocumentRequestHeaderBytes(
  method: string,
  params: DocumentDaemonRpcParams
): number {
  const paramsJson = JSON.stringify(params);
  const header = `{"id":${HEADER_ID_SIZE_RESERVE},"method":${JSON.stringify(method)},"priority":1,"params":${paramsJson}}`;
  return utf8Encoder.encode(header).byteLength;
}

/**
 * Reject live document RPCs whose serialized JSON header exceeds the daemon's
 * frame header limit (`ASTRA-DOC-BE-46`) before sending or accepting.
 */
export function assertDaemonDocumentRequestHeaderFits(
  method: string,
  params: DocumentDaemonRpcParams,
  maxHeaderBytes: number = MAX_DAEMON_DOCUMENT_HEADER_BYTES
): void {
  let headerBytes: number;
  try {
    headerBytes = measureDaemonDocumentRequestHeaderBytes(method, params);
  } catch (error) {
    throw new DocumentValidationError(
      `Live document request "${method}" params are not JSON-serializable: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error }
    );
  }
  if (headerBytes > maxHeaderBytes) {
    throw new DocumentPayloadTooLargeError(
      `Live document request "${method}" header is ${headerBytes} bytes, above the daemon limit of ${maxHeaderBytes} bytes`,
      { details: { limit: maxHeaderBytes, headerBytes, method } }
    );
  }
}

function advertisedCapabilitiesOf(
  client: Pick<DocumentDaemonClient, "capabilities" | "welcome">
): ReadonlySet<string> {
  if (client.capabilities && client.capabilities.size > 0) {
    return client.capabilities;
  }
  const list = client.welcome?.capabilities;
  return new Set(Array.isArray(list) ? list : []);
}

function extractWelcomeOwner(welcome: DocumentDaemonWelcome | undefined): string | undefined {
  if (!welcome) {
    return undefined;
  }
  if (isString(welcome.owner) && welcome.owner.length > 0) {
    return welcome.owner;
  }
  if (isString(welcome.userId) && welcome.userId.length > 0) {
    return welcome.userId;
  }
  return undefined;
}

/** Return the list of missing required capabilities (empty when fully capable). */
export function missingDaemonDocumentCapabilities(
  client: Pick<DocumentDaemonClient, "capabilities" | "welcome">
): readonly string[] {
  const advertised = advertisedCapabilitiesOf(client);
  return DAEMON_DOCUMENT_BACKEND_CAPABILITIES.filter((cap) => !advertised.has(cap));
}

/** Return whether `client` advertises `documents.live.v1` and all companion capabilities. */
export function hasDaemonDocumentCapabilities(
  client: Pick<DocumentDaemonClient, "capabilities" | "welcome">
): boolean {
  return missingDaemonDocumentCapabilities(client).length === 0;
}

/** Enforce deterministic capability gating for `DaemonDocumentBackend`. */
export function assertDaemonDocumentCapabilities(
  client: Pick<DocumentDaemonClient, "capabilities" | "welcome">
): void {
  const missing = missingDaemonDocumentCapabilities(client);
  if (missing.length > 0) {
    throw new DocumentUnsupportedError(
      `nodetool-daemon is missing required live document capabilities: ${missing.join(", ")}`,
      { details: { missingCapabilities: missing } }
    );
  }
}

/**
 * Connect `DaemonDocumentBackend` with §6.5 `retire` upgrade handoff and
 * whole-backend fallback to `WorkspaceDocumentBackend` when an older daemon
 * binary lacks `documents.live.v1` (D2 §1).
 */
export async function connectDaemonDocumentBackendWithFallback(
  options: DaemonUpgradeFallbackOptions
): Promise<DaemonDocumentBackendResolution> {
  let activeClient = options.client;
  let missing = missingDaemonDocumentCapabilities(activeClient);
  let retired = false;

  if (missing.length > 0 && options.retireAndReconnect) {
    retired = true;
    try {
      const upgraded = await options.retireAndReconnect(activeClient, missing);
      if (upgraded) {
        activeClient = upgraded;
        missing = missingDaemonDocumentCapabilities(activeClient);
      }
    } catch {
      // Fall through cleanly to whole-backend fallback when upgrade handoff fails.
    }
  }

  if (missing.length > 0) {
    if (activeClient !== options.client) {
      await activeClient.close?.().catch(() => undefined);
    }
    return {
      mode: "workspace-fallback",
      backend: options.fallbackBackend(),
      retired,
      missingCapabilities: missing
    };
  }

  return {
    mode: "daemon",
    backend: new DaemonDocumentBackend(activeClient, {
      ownerUserId: options.ownerUserId,
      saveLegacy: options.saveLegacy
    }),
    client: activeClient,
    retired
  };
}

function decodeReplyBody<T>(reply: DocumentDaemonCallResult): T {
  if (reply.payload && reply.payload.byteLength > 0) {
    // SAFETY: Daemon documents.* responses serialize the RPC method's result contract as UTF-8 JSON in payload.
    return JSON.parse(utf8Decoder.decode(reply.payload)) as T;
  }
  // SAFETY: Daemon documents.* responses without a binary payload carry the parsed result directly in reply.result.
  return reply.result as T;
}

function definedParams(obj: DocumentDaemonRpcParams): DocumentDaemonRpcParams {
  const entries = Object.entries(obj).filter(([, value]) => value !== undefined);
  // SAFETY: Filtering out undefined entries preserves every key-value pair from DocumentDaemonRpcParams.
  return Object.fromEntries(entries) as DocumentDaemonRpcParams;
}

function toDetailValue(cause: unknown): DocumentErrorDetailValue | undefined {
  if (cause === null || isString(cause) || isNumber(cause) || isBoolean(cause)) {
    return cause;
  }
  if (Array.isArray(cause)) {
    const out: DocumentErrorDetailValue[] = [];
    for (const item of cause) {
      const converted = toDetailValue(item);
      if (converted !== undefined) {
        out.push(converted);
      }
    }
    return out;
  }
  if (isRecord(cause)) {
    const out: Record<string, DocumentErrorDetailValue | undefined> = {};
    for (const [key, val] of Object.entries(cause)) {
      const converted = toDetailValue(val);
      if (converted !== undefined) {
        out[key] = converted;
      }
    }
    return out;
  }
  return undefined;
}

function extractErrorDetails(cause: unknown): DocumentErrorDetails | undefined {
  if (!isRecord(cause)) {
    return undefined;
  }
  const rawDetails = isRecord(cause["details"])
    ? cause["details"]
    : isRecord(cause["data"])
      ? cause["data"]
      : undefined;
  if (!rawDetails) {
    return undefined;
  }
  const out: Record<string, DocumentErrorDetailValue | undefined> = {};
  for (const [key, value] of Object.entries(rawDetails)) {
    const converted = toDetailValue(value);
    if (converted !== undefined) {
      out[key] = converted;
    }
  }
  return out;
}

function extractConflictCode(
  details: DocumentErrorDetails | undefined
): DocumentConflictCode | undefined {
  const raw = details?.conflictCode ?? details?.code;
  if (!isString(raw)) {
    return undefined;
  }
  const parsed = documentConflictCodeSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/** Map a daemon wire error into the typed `DocumentBackendError` hierarchy. */
export function mapDaemonDocumentError(cause: unknown): never {
  if (cause instanceof DocumentBackendError) {
    throw cause;
  }
  if (!isRecord(cause)) {
    throw cause;
  }
  const code = isString(cause["code"]) ? cause["code"] : undefined;
  if (!code) {
    throw cause;
  }
  const message =
    isString(cause["message"]) && cause["message"].length > 0
      ? cause["message"]
      : `Daemon document request failed (${code})`;
  const details = extractErrorDetails(cause);
  const currentRevision = isNumber(details?.["currentRevision"])
    ? details["currentRevision"]
    : undefined;
  const currentUpdatedAt = isString(details?.["currentUpdatedAt"])
    ? details["currentUpdatedAt"]
    : undefined;
  const failedIndex = isNumber(details?.["failedIndex"])
    ? details["failedIndex"]
    : undefined;
  const conflictCode = extractConflictCode(details);

  switch (code) {
    case "conflict":
    case "revision_conflict":
    case "mutation_id_reused":
    case "dependency_failed":
    case "cross_user_undo_confirmation_required":
    case "undo_target_changed": {
      const directCode = documentConflictCodeSchema.safeParse(code);
      throw new DocumentConflictError(
        directCode.success ? directCode.data : (conflictCode ?? "revision_conflict"),
        message,
        { currentRevision, currentUpdatedAt, failedIndex, details, cause }
      );
    }
    case "validation":
    case "bad_request":
    case "missing_node_type_contract":
      throw new DocumentValidationError(message, {
        conflictCode:
          code === "missing_node_type_contract"
            ? "missing_node_type_contract"
            : conflictCode,
        failedIndex,
        details,
        cause
      });
    case "not_found":
      throw new DocumentNotFoundError(message, { details, cause });
    case "grant_denied":
    case "unauthorized":
    case "forbidden":
      throw new DocumentForbiddenError(message, { details, cause });
    case "too_large":
      throw new DocumentPayloadTooLargeError(message, { details, cause });
    case "unsupported":
    case "missing_capability":
    case "incompatible":
      throw new DocumentUnsupportedError(message, { details, cause });
    case "unavailable":
    case "offline":
    case "timeout":
    case "busy":
    case "shutting_down":
    case "closed":
      throw new DocumentUnavailableError(message, { details, cause });
    default:
      if (cause["retryable"] === true) {
        throw new DocumentUnavailableError(message, { details, cause });
      }
      throw cause;
  }
}

// ── DaemonDocumentBackend ───────────────────────────────────────────────────

export class DaemonDocumentBackend implements DocumentBackend {
  readonly backendKind = "daemon" as const;

  private readonly client: DocumentDaemonClient;
  private readonly ownerUserId: string;
  private readonly saveLegacyImpl?: DaemonDocumentBackendOptions["saveLegacy"];

  constructor(
    client: DocumentDaemonClient,
    options: DaemonDocumentBackendOptions = {}
  ) {
    if (
      options.ownerUserId !== undefined &&
      options.ownerUserId !== LOCAL_DAEMON_OWNER_ID
    ) {
      throw new DocumentForbiddenError(
        `DaemonDocumentBackend only serves local owner "${LOCAL_DAEMON_OWNER_ID}" (got "${options.ownerUserId}")`
      );
    }
    assertDaemonDocumentCapabilities(client);
    const welcomeOwner = extractWelcomeOwner(client.welcome);
    if (welcomeOwner !== undefined && welcomeOwner !== LOCAL_DAEMON_OWNER_ID) {
      throw new DocumentForbiddenError(
        `Daemon welcome owner "${welcomeOwner}" does not match local owner "${LOCAL_DAEMON_OWNER_ID}"`
      );
    }
    this.client = client;
    this.ownerUserId = LOCAL_DAEMON_OWNER_ID;
    this.saveLegacyImpl = options.saveLegacy;
  }

  private assertOwner(userId: string): void {
    if (userId !== this.ownerUserId) {
      throw new DocumentForbiddenError(
        `DaemonDocumentBackend only serves local owner "${this.ownerUserId}"`
      );
    }
  }

  private normalizeKind(kind: string): LiveDocumentKind {
    try {
      return normalizeLiveDocumentKind(kind);
    } catch (error) {
      throw new DocumentValidationError(
        error instanceof Error ? error.message : `Unknown document kind: ${kind}`
      );
    }
  }

  private async callLive<T>(
    method: string,
    params: DocumentDaemonRpcParams,
    payload?: Uint8Array
  ): Promise<T> {
    const cleaned = definedParams(params);
    const maxHeaderBytes =
      this.client.welcome?.limits?.maxHeaderBytes ?? MAX_DAEMON_DOCUMENT_HEADER_BYTES;
    assertDaemonDocumentRequestHeaderFits(method, cleaned, maxHeaderBytes);
    try {
      const reply = await this.client.call(method, cleaned, payload, {
        requireCapabilities: [DOCUMENT_LIVE_CAPABILITY]
      });
      return decodeReplyBody<T>(reply);
    } catch (error) {
      mapDaemonDocumentError(error);
    }
  }

  async getSnapshot<TDoc = unknown>(req: {
    userId: string;
    kind: LiveDocumentKind;
    id: string;
    scope?: ProjectScope;
  }): Promise<DocumentSnapshotResult<TDoc>> {
    this.assertOwner(req.userId);
    const kind = this.normalizeKind(req.kind);
    return this.callLive<DocumentSnapshotResult<TDoc>>("documents.getSnapshot", {
      kind,
      id: req.id,
      scope: req.scope
    });
  }

  async getDeltasSince(req: {
    userId: string;
    kind: LiveDocumentKind;
    id: string;
    fromRevision: number;
    scope?: ProjectScope;
  }): Promise<DocumentDeltasSinceResult> {
    this.assertOwner(req.userId);
    const kind = this.normalizeKind(req.kind);
    return this.callLive<DocumentDeltasSinceResult>("documents.getDeltasSince", {
      kind,
      id: req.id,
      fromRevision: req.fromRevision,
      scope: req.scope
    });
  }

  async applyOp(req: ApplyDocumentOpRequest): Promise<DocumentMutationOutcome> {
    this.assertOwner(req.userId);
    const kind = this.normalizeKind(req.kind);
    return this.callLive<DocumentMutationOutcome>("documents.applyOp", {
      kind,
      id: req.id,
      op: req.op,
      expectedRevision: req.expectedRevision,
      mutationId: req.mutationId,
      idSeed: req.idSeed ?? req.mutationId,
      label: req.label,
      groupId: req.groupId,
      allowIndependent: req.allowIndependent,
      requiresMutationId: req.requiresMutationId,
      editingInstance: req.editingInstance,
      nodeTypeContracts: req.nodeTypeContracts,
      scope: req.scope
    });
  }

  async applyBatch(
    req: ApplyDocumentBatchRequest
  ): Promise<DocumentMutationOutcome> {
    this.assertOwner(req.userId);
    const kind = this.normalizeKind(req.kind);
    return this.callLive<DocumentMutationOutcome>("documents.applyBatch", {
      kind,
      id: req.id,
      ops: req.ops,
      expectedRevision: req.expectedRevision,
      mutationId: req.mutationId,
      idSeed: req.idSeed ?? req.mutationId,
      label: req.label,
      groupId: req.groupId,
      editingInstance: req.editingInstance,
      nodeTypeContracts: req.nodeTypeContracts,
      scope: req.scope
    });
  }

  async commitPatch(
    req: CommitDocumentPatchRequest
  ): Promise<DocumentMutationOutcome> {
    this.assertOwner(req.userId);
    const kind = this.normalizeKind(req.kind);
    return this.callLive<DocumentMutationOutcome>(
      "documents.commitPatch",
      {
        kind,
        id: req.id,
        expectedRevision: req.expectedRevision,
        mutationId: req.mutationId,
        payloadFormat: req.payloadFormat,
        nextDocumentJson: req.nextDocumentJson,
        forwardPayload: req.forwardPayload,
        inversePayload: req.inversePayload,
        delta: req.delta,
        label: req.label,
        groupId: req.groupId,
        editingInstance: req.editingInstance,
        scope: req.scope
      },
      req.fileBytes
    );
  }

  async undo(req: DocumentUndoRequest): Promise<DocumentMutationOutcome> {
    this.assertOwner(req.userId);
    const kind = this.normalizeKind(req.kind);
    return this.callLive<DocumentMutationOutcome>("documents.undo", {
      kind,
      id: req.id,
      expectedRevision: req.expectedRevision,
      mutationId: req.mutationId,
      targetSeq: req.targetSeq,
      targetMutationId: req.targetMutationId,
      allowCrossUserUndo: req.allowCrossUserUndo,
      editingInstance: req.editingInstance,
      scope: req.scope
    });
  }

  async redo(req: DocumentUndoRequest): Promise<DocumentMutationOutcome> {
    this.assertOwner(req.userId);
    const kind = this.normalizeKind(req.kind);
    return this.callLive<DocumentMutationOutcome>("documents.redo", {
      kind,
      id: req.id,
      expectedRevision: req.expectedRevision,
      mutationId: req.mutationId,
      targetSeq: req.targetSeq,
      targetMutationId: req.targetMutationId,
      allowCrossUserUndo: req.allowCrossUserUndo,
      editingInstance: req.editingInstance,
      scope: req.scope
    });
  }

  async checkpoint(
    req: DocumentCheckpointRequest
  ): Promise<DocumentCheckpointOutcome> {
    this.assertOwner(req.userId);
    const kind = this.normalizeKind(req.kind);
    return this.callLive<DocumentCheckpointOutcome>(
      "documents.checkpoint",
      {
        kind,
        id: req.id,
        expectedRevision: req.expectedRevision,
        name: req.name,
        saveType: req.saveType,
        materializedFileHash: req.materializedFileHash,
        scope: req.scope
      },
      req.materializedFileBytes
    );
  }

  async emitUiHint(req: DocumentUiHintRequest): Promise<void> {
    this.assertOwner(req.userId);
    const kind = this.normalizeKind(req.kind);
    await this.callLive<void>("documents.uiHint", {
      kind,
      id: req.id,
      hintType: req.hintType,
      payload: req.payload,
      editingInstance: req.editingInstance,
      scope: req.scope
    });
  }

  async saveLegacy<K extends RefDocumentKind = RefDocumentKind>(
    req: SaveDocumentRequest<K>
  ): Promise<SaveDocumentResult<K>> {
    this.assertOwner(req.userId);
    if (this.saveLegacyImpl) {
      return this.saveLegacyImpl(req);
    }
    return saveDocument(req);
  }
}
