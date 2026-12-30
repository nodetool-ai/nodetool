/**
 * Host `DocumentBackend` wiring and Drizzle SQLite/PostgreSQL persistence
 * adapter for `packages/websocket` (D1, D2 §1, D2 §4–5, R8).
 *
 * Centralizes:
 * - `DrizzleDocumentPersistence`: real SQLite/PostgreSQL persistence for
 *   all 10 live document kinds (`revision`, `document_undo_entries` with
 *   `actor_user_id` + 500 ms `groupId` coalescing + 100/30 entry & 16 MiB caps,
 *   `document_revision_deltas` append-only log pruned to 64, and
 *   `document_mutations` replay metadata pruned to 128).
 * - `WorkspaceDocumentBackend` host security & side-effect hooks
 *   (`lockDocumentRow`, `lockAccessEpochs`, `WorkflowCollaborator` +
 *   `DocumentCollaborator` `mayEdit`, `checkSaveAttach`, `publishSave`,
 *   `host.workflowSaved` for `TriggerService`, and `ResourceChangeBus` delta +
 *   `ui_hint` broadcast).
 * - Single-backend `DaemonDocumentBackend` connection with §6.5 `retire`
 *   upgrade handoff and whole-backend fallback to `WorkspaceDocumentBackend`.
 * - R8 process-wide resolver (`installServerDocumentBackendResolver`,
 *   `getServerDocumentBackend`) and injectable `DocumentCoreEvaluator`.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { basename, dirname } from "node:path";
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, like, max, or } from "drizzle-orm";
import { setDocumentBackendPortResolver } from "@nodetool-ai/agents";
import { addUndoEntriesRemovedHook } from "@nodetool-ai/asset-services";
import { createLogger } from "@nodetool-ai/config";
import {
  DaemonCapability,
  DaemonClient,
  endpointFor,
  requestRetire,
  SHIPPED_DAEMON_VERSION,
  type ConnectOptions
} from "@nodetool-ai/daemon-client";
import { sketchOraPathForRow } from "@nodetool-ai/daemon-store";
import {
  DaemonDocumentBackend,
  DocumentBackendError,
  DocumentConflictError,
  DocumentForbiddenError,
  DocumentNotFoundError,
  DocumentPayloadTooLargeError,
  DocumentUnavailableError,
  DocumentUnsupportedError,
  DocumentValidationError,
  WorkspaceDocumentBackend,
  clearDocumentBackendResolver,
  connectDaemonDocumentBackendWithFallback,
  hasDocumentBackendResolver,
  resolveDocumentBackend,
  setDocumentBackendResolver,
  shouldUseDaemonDocumentBackend,
  type CommitCheckpointArgs,
  type CommitLiveMutationArgs,
  type CommitLiveMutationResult,
  type DocumentBackend,
  type DocumentCoreEvaluator,
  type DocumentDaemonClient,
  type DocumentPatchReducerRegistry,
  type LiveDocumentRow,
  type PreparedLiveMutation,
  type StoredDocumentMutation,
  type StoredUndoEntry,
  type WorkspaceDocumentPersistenceAdapter,
  type WorkspaceDocumentSecurityHooks
} from "@nodetool-ai/document-services/backend";
import { workspaceFromRow } from "@nodetool-ai/execution/service";
import {
  checkSaveAttach as refsCheckSaveAttach,
  currentContent,
  publishSave as refsPublishSave,
  type DocumentContent
} from "@nodetool-ai/document-services/refs";
import { isDocumentSaveRefusal } from "@nodetool-ai/document-services/save-rules";
import {
  saveDocument,
  type SaveDocumentRequest,
  type SaveDocumentResult,
  type SaveHost
} from "@nodetool-ai/document-services/save";
import {
  Application,
  Asset,
  ImageDocument,
  ImageDocumentVersion,
  JsScript,
  JsScriptVersion,
  Script,
  Storyboard,
  TextDocumentVersion,
  TimelineSequence,
  TimelineSequenceVersion,
  Workflow,
  WorkflowVersion,
  Workspace as WorkspaceRow,
  answeredProjectId,
  applications,
  assets,
  canonicalLiveDocumentKind,
  createTimeOrderedUuid,
  documentMutations,
  documentRevisionDeltas,
  documentUndoEntries,
  gameDraftVersionPath,
  games,
  getDbType,
  getPortableDb,
  imageDocuments,
  inTransaction,
  isDaemonDb,
  jsScripts,
  lockAccessEpochs,
  lockDocumentRow as modelsLockDocumentRow,
  newGameDraftVersionId,
  nextUpdatedAtAfter,
  removeDocumentLiveState,
  scripts,
  addLiveHistoryRemovedListener,
  storyboards,
  syncCommittedDocumentFile,
  timelineSequences,
  withHeldEffects,
  workflows,
  type FolderLockOps
} from "@nodetool-ai/models";
import { forUpdate } from "@nodetool-ai/models/documents";
import {
  DEFAULT_DOCUMENT_UNDO_LIMIT,
  DOCUMENT_COALESCE_WINDOW_MS,
  DOCUMENT_LIVE_REQUIRED_CAPABILITIES,
  DOCUMENT_MAX_QUEUE_BYTES,
  EMPTY_DOCUMENT_HISTORY_SUMMARY,
  SKETCH_DOCUMENT_UNDO_LIMIT,
  isDraftVersionedKind,
  isRecord,
  isShortResourceId,
  isString,
  liveMarkdownMetadata,
  normalizeLiveDocumentKind,
  toRefDocumentKind,
  type DocumentChangeEvent,
  type DocumentCheckpointOutcome,
  type DocumentDelta,
  type DocumentHistorySummary,
  type DocumentMutationOutcome,
  type DocumentRevisionDeltaEntry,
  type DocumentTransitionType,
  type DocumentUiHintEvent,
  type DocumentUndoPayloadFormat,
  type LiveDocumentKind,
  type RefDocumentKind
} from "@nodetool-ai/protocol";
import {
  getProjectFolderResolver,
  type Workspace
} from "@nodetool-ai/runtime";
import { ApiErrorCode, apiError } from "../error-codes.js";
import { throwApiError } from "../trpc/error-formatter.js";
import {
  createNativeDocumentCoreEvaluator,
  type NativeDocumentCoreEvaluator,
  type NativeDocumentCoreEvaluatorOptions
} from "./document-core-evaluator.js";
import {
  createStageAPatchReducers,
  extractTextContent
} from "./document-patch-reducers.js";
import { documentSaveHost } from "./document-save-host.js";
import {
  externalizeSketchLayerBlobs,
  gcUnreferencedUndoBlobs,
  pinUndoBlobHashes,
  resolveUndoBlobStoreForProject,
  sha256HexOfBytes,
  withUndoBlobProjectLock,
  type GcUnreferencedUndoBlobsResult,
  type UndoBlobStore
} from "./document-undo-blobs.js";
import {
  LOCAL_DAEMON_OWNER_ID,
  daemonKindToResourceType
} from "./local-daemon-mode.js";
import {
  resourceChangeBus,
  type ResourceChange,
  type ResourceChangeBus
} from "./resource-change-bus.js";
import { extractModel3dSceneFromBytes } from "./model3d-live-sync.js";
import { syncTriggerRegistrations } from "./workflow-service.js";

const log = createLogger("nodetool.websocket.document-backend");

const MAX_DELTA_LOG_ENTRIES = 64;
const MAX_MUTATION_RECORDS = 128;

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8");

function looksLikeJsonObjectBytes(bytes: Uint8Array): boolean {
  let i = 0;
  // Skip UTF-8 BOM if present.
  if (
    bytes.byteLength >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
  ) {
    i = 3;
  }
  while (i < bytes.byteLength) {
    const b = bytes[i]!;
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) {
      i += 1;
      continue;
    }
    return b === 0x7b /* { */;
  }
  return false;
}

function readCanonicalModel3dScene(
  metadata: unknown
): Record<string, unknown> | null {
  if (!isRecord(metadata)) {
    return null;
  }
  if (isRecord(metadata["scene"])) {
    return metadata["scene"];
  }
  if (isRecord(metadata["model3d_scene"])) {
    return metadata["model3d_scene"];
  }
  return null;
}

function joinGameDraftPath(sourceRoot: string): string {
  const cleaned = sourceRoot.replace(/^\/+|\/+$/g, "");
  return cleaned.length === 0 || cleaned === "." ? "draft.json" : `${cleaned}/draft.json`;
}

function extractImageDocumentRowUpdate(
  nextDocument: unknown,
  nextDocumentJson: string
): {
  documentJson: string;
  name?: string;
  width?: number;
  height?: number;
  background_color?: string;
} {
  const parsed = isRecord(nextDocument)
    ? nextDocument
    : parseJsonSafe(nextDocumentJson, {});
  if (!isRecord(parsed)) {
    return { documentJson: nextDocumentJson };
  }
  const out: {
    documentJson: string;
    name?: string;
    width?: number;
    height?: number;
    background_color?: string;
  } = { documentJson: nextDocumentJson };
  if (typeof parsed["name"] === "string" && parsed["name"].length > 0) {
    out.name = parsed["name"];
  }
  const sketch = isRecord(parsed["sketch"]) ? parsed["sketch"] : parsed;
  const canvas = isRecord(sketch["canvas"]) ? sketch["canvas"] : null;
  if (canvas) {
    if (
      typeof canvas["width"] === "number" &&
      Number.isFinite(canvas["width"]) &&
      canvas["width"] > 0
    ) {
      out.width = Math.round(canvas["width"]);
    }
    if (
      typeof canvas["height"] === "number" &&
      Number.isFinite(canvas["height"]) &&
      canvas["height"] > 0
    ) {
      out.height = Math.round(canvas["height"]);
    }
    if (typeof canvas["backgroundColor"] === "string") {
      out.background_color = canvas["backgroundColor"];
    }
  }
  return out;
}

function extractApplicationRowUpdate(
  nextDocument: unknown,
  nextDocumentJson: string
): {
  documentJson: string;
  name?: string;
  description?: string;
} {
  const parsed = isRecord(nextDocument)
    ? nextDocument
    : parseJsonSafe(nextDocumentJson, {});
  if (!isRecord(parsed)) {
    return { documentJson: nextDocumentJson };
  }
  return {
    documentJson: nextDocumentJson,
    ...(typeof parsed["name"] === "string" && { name: parsed["name"] }),
    ...(typeof parsed["description"] === "string"
      ? { description: parsed["description"] }
      : parsed["description"] === null
        ? { description: "" }
        : {})
  };
}

function extractJsScriptRowUpdate(
  nextDocument: unknown,
  nextDocumentJson: string
): {
  documentJson: string;
  name?: string;
} {
  const parsed = isRecord(nextDocument)
    ? nextDocument
    : parseJsonSafe(nextDocumentJson, {});
  if (!isRecord(parsed)) {
    return { documentJson: nextDocumentJson };
  }
  return {
    documentJson: nextDocumentJson,
    ...(typeof parsed["name"] === "string" && { name: parsed["name"] })
  };
}

function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).byteLength;
}

function sha256HexBytes(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function parseJsonSafe(raw: unknown, fallback: unknown = {}): unknown {
  if (typeof raw !== "string") {
    return raw ?? fallback;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function isWorkflowGraphLike(
  value: unknown
): value is { nodes: Record<string, unknown>[]; edges: Record<string, unknown>[] } {
  return (
    isRecord(value) &&
    Array.isArray(value["nodes"]) &&
    Array.isArray(value["edges"])
  );
}

/**
 * Normalize a stored `Workflow` row into the canonical live workflow document
 * envelope (`{ id, name, description, tags, settings, access, graph }`).
 */
function buildWorkflowLiveDocument(row: typeof workflows.$inferSelect): Record<string, unknown> {
  const graph = parseJsonSafe(row.graph, { nodes: [], edges: [] });
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? "",
    tags: Array.isArray(row.tags) ? row.tags : [],
    settings: row.settings ?? null,
    access: row.access,
    graph
  };
}

/**
 * Extract the `graph` (and optional workflow metadata updates) from a committed
 * `nextDocument` value, accepting either a full workflow envelope or a bare graph.
 */
function extractWorkflowRowUpdate(
  nextDocument: unknown,
  nextDocumentJson: string
): {
  graph: { nodes: Record<string, unknown>[]; edges: Record<string, unknown>[] };
  name?: string;
  description?: string;
  tags?: string[] | null;
  settings?: Record<string, unknown> | null;
  access?: string;
} {
  const parsed = isRecord(nextDocument) ? nextDocument : parseJsonSafe(nextDocumentJson, {});
  if (isRecord(parsed) && isWorkflowGraphLike(parsed["graph"])) {
    const out: {
      graph: { nodes: Record<string, unknown>[]; edges: Record<string, unknown>[] };
      name?: string;
      description?: string;
      tags?: string[] | null;
      settings?: Record<string, unknown> | null;
      access?: string;
    } = {
      graph: parsed["graph"]
    };
    if (typeof parsed["name"] === "string") {
      out.name = parsed["name"];
    }
    if (typeof parsed["description"] === "string") {
      out.description = parsed["description"];
    } else if (parsed["description"] === null) {
      out.description = "";
    }
    if (Array.isArray(parsed["tags"])) {
      out.tags = parsed["tags"].filter((t): t is string => typeof t === "string");
    } else if (parsed["tags"] === null) {
      out.tags = null;
    }
    if (isRecord(parsed["settings"]) || parsed["settings"] === null) {
      out.settings = parsed["settings"] as Record<string, unknown> | null;
    }
    if (parsed["access"] === "public" || parsed["access"] === "private") {
      out.access = parsed["access"];
    }
    return out;
  }
  if (isWorkflowGraphLike(parsed)) {
    return { graph: parsed };
  }
  return { graph: { nodes: [], edges: [] } };
}

/**
 * Extract the inner `timeline_sequences.document` JSON and optional SQL-column
 * metadata (`name`, `fps`, `width`, `height`, `duration_ms`) from either a
 * wrapped envelope (`{ document, name?, fps?, width?, height?, durationMs? }`)
 * or a flat `TimelineDocument` / `TimelineSequenceResponse` payload.
 * Recomputes `duration_ms` from `clips` when clips are present and no explicit
 * `durationMs` was supplied.
 */
function computeTimelineClipsDurationMs(clips: unknown): number | undefined {
  if (!Array.isArray(clips)) {
    return undefined;
  }
  let end = 0;
  for (const clip of clips) {
    if (!isRecord(clip)) continue;
    const start = Number(clip["startMs"]) || 0;
    const length = Number(clip["durationMs"]) || 0;
    const clipEnd = start + length;
    if (clipEnd > end) {
      end = clipEnd;
    }
  }
  return Math.round(end);
}

function extractTimelineRowUpdate(
  nextDocument: unknown,
  nextDocumentJson: string,
  prevDurationMs?: number
): {
  documentJson: string;
  name?: string;
  fps?: number;
  width?: number;
  height?: number;
  duration_ms?: number;
} {
  const parsed = isRecord(nextDocument)
    ? nextDocument
    : parseJsonSafe(nextDocumentJson, {});
  if (!isRecord(parsed)) {
    return { documentJson: nextDocumentJson };
  }
  const out: {
    documentJson: string;
    name?: string;
    fps?: number;
    width?: number;
    height?: number;
    duration_ms?: number;
  } = { documentJson: nextDocumentJson };

  if (typeof parsed["name"] === "string") {
    out.name = parsed["name"];
  }
  if (typeof parsed["fps"] === "number" && Number.isFinite(parsed["fps"]) && parsed["fps"] > 0) {
    out.fps = Math.round(parsed["fps"]);
  }
  if (
    typeof parsed["width"] === "number" &&
    Number.isFinite(parsed["width"]) &&
    parsed["width"] > 0
  ) {
    out.width = Math.round(parsed["width"]);
  }
  if (
    typeof parsed["height"] === "number" &&
    Number.isFinite(parsed["height"]) &&
    parsed["height"] > 0
  ) {
    out.height = Math.round(parsed["height"]);
  }
  if (
    typeof parsed["durationMs"] === "number" &&
    Number.isFinite(parsed["durationMs"]) &&
    parsed["durationMs"] >= 0
  ) {
    out.duration_ms = Math.round(parsed["durationMs"]);
  } else if (
    typeof parsed["duration_ms"] === "number" &&
    Number.isFinite(parsed["duration_ms"]) &&
    parsed["duration_ms"] >= 0
  ) {
    out.duration_ms = Math.round(parsed["duration_ms"]);
  }

  if (isRecord(parsed["document"]) && !Array.isArray(parsed["clips"])) {
    const innerDoc = parsed["document"];
    // Preserve fractional fps inside document JSON because the SQL fps column is integer.
    const nextInner =
      typeof parsed["fps"] === "number" &&
      Number.isFinite(parsed["fps"]) &&
      parsed["fps"] > 0 &&
      !Number.isInteger(parsed["fps"])
        ? { ...innerDoc, fps: parsed["fps"] }
        : innerDoc;
    out.documentJson = JSON.stringify(nextInner);
    const computed = computeTimelineClipsDurationMs(innerDoc["clips"]);
    if (
      computed !== undefined &&
      (out.duration_ms === undefined || out.duration_ms === prevDurationMs)
    ) {
      out.duration_ms = computed;
    }
    return out;
  }

  const computed = computeTimelineClipsDurationMs(parsed["clips"]);
  if (
    computed !== undefined &&
    (out.duration_ms === undefined || out.duration_ms === prevDurationMs)
  ) {
    out.duration_ms = computed;
  }

  if (
    "name" in parsed ||
    "fps" in parsed ||
    "width" in parsed ||
    "height" in parsed ||
    "durationMs" in parsed ||
    "duration_ms" in parsed
  ) {
    const inner: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (
        key === "name" ||
        key === "width" ||
        key === "height" ||
        key === "durationMs" ||
        key === "duration_ms"
      ) {
        continue;
      }
      // Keep fractional fps in document JSON so reload preserves e.g. 23.976.
      if (key === "fps" && typeof value === "number" && Number.isInteger(value)) {
        continue;
      }
      inner[key] = value;
    }
    out.documentJson = JSON.stringify(inner);
  }
  return out;
}

/**
 * Extract the inner `scripts.document` JSON and optional row-column metadata
 * (`name`, `timeline_id`, `storyboard_id`) from either a wrapped resource
 * envelope (`{ document, name?, timelineId?, storyboardId? }`) or a bare
 * `ScriptDocument` payload, preserving `nextDocumentJson` verbatim when no
 * row-column wrapper fields are present.
 */
function extractScriptRowUpdate(
  nextDocument: unknown,
  nextDocumentJson: string
): {
  documentJson: string;
  name?: string;
  timeline_id?: string | null;
  storyboard_id?: string | null;
} {
  const parsed = isRecord(nextDocument) ? nextDocument : parseJsonSafe(nextDocumentJson, {});
  if (!isRecord(parsed)) {
    return { documentJson: nextDocumentJson };
  }
  const out: {
    documentJson: string;
    name?: string;
    timeline_id?: string | null;
    storyboard_id?: string | null;
  } = { documentJson: nextDocumentJson };

  if (typeof parsed["name"] === "string") {
    out.name = parsed["name"];
  }
  const hasHydratedMeta =
    "name" in parsed || "timelineId" in parsed || "storyboardId" in parsed;
  if (typeof parsed["timelineId"] === "string") {
    out.timeline_id = parsed["timelineId"];
  } else if (parsed["timelineId"] === null || (hasHydratedMeta && !("timelineId" in parsed))) {
    out.timeline_id = null;
  }
  if (typeof parsed["storyboardId"] === "string") {
    out.storyboard_id = parsed["storyboardId"];
  } else if (parsed["storyboardId"] === null || (hasHydratedMeta && !("storyboardId" in parsed))) {
    out.storyboard_id = null;
  }

  if (isRecord(parsed["document"]) && !Array.isArray(parsed["sections"])) {
    out.documentJson = JSON.stringify(parsed["document"]);
    return out;
  }

  if (
    out.name !== undefined ||
    out.timeline_id !== undefined ||
    out.storyboard_id !== undefined
  ) {
    const inner: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (key === "name" || key === "timelineId" || key === "storyboardId") {
        continue;
      }
      inner[key] = value;
    }
    out.documentJson = JSON.stringify(inner);
  }
  return out;
}

/**
 * Extract the inner `storyboards.document` JSON and optional row-column
 * metadata (`name`, `timeline_id`) from either a wrapped resource envelope
 * (`{ document, name?, timelineId? }`) or a bare `StoryboardDocument` payload,
 * preserving `nextDocumentJson` verbatim when no row-column wrapper fields are
 * present.
 */
function extractStoryboardRowUpdate(
  nextDocument: unknown,
  nextDocumentJson: string
): {
  documentJson: string;
  name?: string;
  timeline_id?: string | null;
} {
  const parsed = isRecord(nextDocument) ? nextDocument : parseJsonSafe(nextDocumentJson, {});
  if (!isRecord(parsed)) {
    return { documentJson: nextDocumentJson };
  }
  const out: {
    documentJson: string;
    name?: string;
    timeline_id?: string | null;
  } = { documentJson: nextDocumentJson };

  if (typeof parsed["name"] === "string") {
    out.name = parsed["name"];
  }
  const hasHydratedMeta = "name" in parsed || "timelineId" in parsed;
  if (typeof parsed["timelineId"] === "string") {
    out.timeline_id = parsed["timelineId"];
  } else if (parsed["timelineId"] === null || (hasHydratedMeta && !("timelineId" in parsed))) {
    out.timeline_id = null;
  }

  if (isRecord(parsed["document"]) && !Array.isArray(parsed["shots"])) {
    out.documentJson = JSON.stringify(parsed["document"]);
    return out;
  }

  if (out.name !== undefined || out.timeline_id !== undefined) {
    const inner: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (key === "name" || key === "timelineId") {
        continue;
      }
      inner[key] = value;
    }
    out.documentJson = JSON.stringify(inner);
  }
  return out;
}

function asPayloadFormat(raw: string): DocumentUndoPayloadFormat {
  if (raw === "delta" || raw === "patch" || raw === "snapshot_ref") {
    return raw;
  }
  return "delta";
}

function asTransitionType(raw: string): DocumentTransitionType {
  if (raw === "apply" || raw === "undo" || raw === "redo" || raw === "legacy_save") {
    return raw;
  }
  return "apply";
}

function mapUndoRow(row: typeof documentUndoEntries.$inferSelect): StoredUndoEntry {
  return {
    id: row.id,
    kind: row.kind as LiveDocumentKind,
    documentId: row.document_id,
    userId: row.user_id,
    actorUserId: row.actor_user_id,
    seq: row.seq,
    state: row.state === "undone" ? "undone" : "applied",
    ...(row.group_id !== null && { groupId: row.group_id }),
    ...(row.mutation_id !== null && { mutationId: row.mutation_id }),
    baseRevision: row.base_revision,
    resultRevision: row.result_revision,
    label: row.label,
    actorInstance: row.actor_instance,
    payloadFormat: asPayloadFormat(row.payload_format),
    forwardPayload: row.forward_payload,
    inversePayload: row.inverse_payload,
    payloadBytes: row.payload_bytes,
    createdAt: row.created_at
  };
}

// ── Drizzle SQLite / PostgreSQL Persistence Adapter ─────────────────────────

export interface ResolveLiveDocumentWorkspaceArgs {
  readonly kind: LiveDocumentKind;
  readonly userId: string;
  readonly projectId: string;
  readonly workspaceId?: string;
}

export interface DrizzleDocumentPersistenceOptions {
  /** Clock override (for deterministic 500 ms `groupId` coalescing tests). */
  readonly now?: () => number;
  /** Per-document undo payload byte cap (defaults to `DOCUMENT_MAX_QUEUE_BYTES` = 16 MiB). */
  readonly undoByteBudget?: number;
  /** Maximum append-only delta rows kept per document (defaults to 64). */
  readonly deltaLogLimit?: number;
  /** Maximum idempotency mutation records kept per document (defaults to 128). */
  readonly mutationRecordLimit?: number;
  /** Optional host filesystem folder-lock primitives for synchronous `checkpoint` file flush. */
  readonly folderLockOps?: FolderLockOps;
  /**
   * Optional workspace resolver for file-authoritative kinds (`game`, `model3d`,
   * `text-document`) and materialized `.sketch.ora` writes. Defaults to
   * `WorkspaceRow.find` (for `game`) and `getProjectFolderResolver()`.
   */
  readonly resolveWorkspace?: (
    args: ResolveLiveDocumentWorkspaceArgs
  ) => Promise<Workspace | null> | Workspace | null;
  /**
   * Optional content-addressed undo-blob store resolver for `sketch`, `model3d`,
   * `game`, and GC. Defaults to `resolveUndoBlobStoreForProject`.
   */
  readonly resolveUndoBlobStore?: (
    userId: string,
    projectId: string
  ) => Promise<UndoBlobStore | null> | UndoBlobStore | null;
}

interface CommittedRowBroadcastMeta {
  readonly ownerUserId: string;
  readonly projectId: string;
  readonly updatedAt: string;
  readonly schemaVersion: number;
}

interface ActiveLiveOwnerContext {
  userId?: string;
  projectId?: string;
}

type PreparedMutationToken =
  | { readonly kind: "none" }
  | { readonly kind: "image_document" }
  | {
      readonly kind: "game";
      readonly versionId: string;
    }
  | {
      readonly kind: "model3d";
      readonly nextHash?: string;
      readonly nextSize?: number;
    }
  | {
      readonly kind: "text-document";
      readonly nextHash: string;
      readonly nextSize: number;
      readonly metadata?: Record<string, unknown>;
    };

function asPreparedMutationToken(raw: unknown): PreparedMutationToken | null {
  if (!isRecord(raw) || typeof raw["kind"] !== "string") {
    return null;
  }
  const kind = raw["kind"];
  if (
    kind === "none" ||
    kind === "image_document" ||
    kind === "game" ||
    kind === "model3d" ||
    kind === "text-document"
  ) {
    return raw as unknown as PreparedMutationToken;
  }
  return null;
}

/**
 * Wrap an `UndoBlobStore` so every `writeUndoBlob` synchronously pins its
 * SHA-256 hash *before* writing bytes to storage. Used on fallback paths that
 * are already inside an open DB transaction where acquiring
 * `withUndoBlobProjectLock` would invert lock order against GC.
 */
function createPinningUndoBlobStore(
  store: UndoBlobStore,
  userId: string,
  projectId: string,
  unpins: Array<() => void>
): UndoBlobStore {
  return {
    async writeUndoBlob(bytes: Uint8Array): Promise<string> {
      const sha256 = sha256HexOfBytes(bytes);
      unpins.push(pinUndoBlobHashes(userId, projectId, [sha256]));
      return store.writeUndoBlob(bytes);
    },
    readUndoBlob: (sha256) => store.readUndoBlob(sha256),
    deleteUndoBlob: (sha256) => store.deleteUndoBlob(sha256),
    listUndoBlobHashes: () => store.listUndoBlobHashes()
  };
}

/**
 * Production Drizzle persistence adapter for `WorkspaceDocumentBackend`.
 * Uses `getPortableDb()` and Drizzle query builders so every read, write,
 * lock, undo/redo transition, delta log append, and mutation replay works
 * uniformly across both SQLite and PostgreSQL.
 */
export class DrizzleDocumentPersistence
  implements WorkspaceDocumentPersistenceAdapter
{
  private readonly now: () => number;
  private readonly undoByteBudget: number;
  private readonly deltaLogLimit: number;
  private readonly mutationRecordLimit: number;
  private readonly folderLockOps?: FolderLockOps;
  private readonly resolveWorkspaceOpt?: DrizzleDocumentPersistenceOptions["resolveWorkspace"];
  private readonly resolveUndoBlobStoreOpt?: DrizzleDocumentPersistenceOptions["resolveUndoBlobStore"];
  private readonly recentRowMeta = new Map<string, CommittedRowBroadcastMeta>();
  private readonly txPostCommit = new AsyncLocalStorage<
    Array<() => Promise<void>>
  >();
  private readonly txRollback = new AsyncLocalStorage<
    Array<() => Promise<void>>
  >();
  private readonly activeOwner = new AsyncLocalStorage<ActiveLiveOwnerContext>();
  private readonly suppressAutoGc = new AsyncLocalStorage<boolean>();
  private readonly heldFileLocks = new AsyncLocalStorage<Set<string>>();
  private readonly fileLocks = new Map<string, Promise<void>>();
  private readonly dirtyMaterializeTimers = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; revision: number; kind: LiveDocumentKind; id: string }
  >();
  private readonly dirtyMaterializeInFlight = new Set<Promise<void>>();

  private async withDocumentFileLock<T>(
    kind: LiveDocumentKind,
    id: string,
    fn: () => Promise<T>
  ): Promise<T> {
    const key = `${kind}:${id}`;
    const held = this.heldFileLocks.getStore();
    if (held?.has(key)) {
      return fn();
    }
    const prev = this.fileLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.catch(() => undefined).then(() => gate);
    this.fileLocks.set(key, chained);
    await prev.catch(() => undefined);
    const nextHeld = new Set(held);
    nextHeld.add(key);
    try {
      return await this.heldFileLocks.run(nextHeld, fn);
    } finally {
      release();
      if (this.fileLocks.get(key) === chained) {
        this.fileLocks.delete(key);
      }
    }
  }

  async withDocumentMutationLock<T>(
    kind: LiveDocumentKind,
    id: string,
    run: () => Promise<T>
  ): Promise<T> {
    return this.withDocumentFileLock(kind, id, run);
  }

  private scheduleDirtyMaterialization(
    kind: LiveDocumentKind,
    id: string,
    revision: number
  ): void {
    const refKind = toRefDocumentKind(kind);
    if (refKind === null) {
      return;
    }
    const key = `${kind}:${id}`;
    const existing = this.dirtyMaterializeTimers.get(key);
    if (existing) {
      if (existing.revision >= revision) {
        return;
      }
      clearTimeout(existing.timer);
    }
    const timer = setTimeout(() => {
      this.dirtyMaterializeTimers.delete(key);
      const task = this.materializeDirtyDocument(kind, id, revision).catch(
        (error) => {
          log.warn("Background document materialization failed", {
            kind,
            id,
            revision,
            error: error instanceof Error ? error.message : String(error)
          });
        }
      );
      this.dirtyMaterializeInFlight.add(task);
      void task.finally(() => {
        this.dirtyMaterializeInFlight.delete(task);
      });
    }, 250);
    if (typeof timer.unref === "function") {
      timer.unref();
    }
    this.dirtyMaterializeTimers.set(key, { timer, revision, kind, id });
  }

  private async materializeDirtyDocument(
    kind: LiveDocumentKind,
    id: string,
    expectedRevision: number
  ): Promise<void> {
    const refKind = toRefDocumentKind(kind);
    if (refKind === null) {
      return;
    }
    await this.withDocumentFileLock(kind, id, async () => {
      const latest = await this.loadRow(kind, id);
      if (!latest || latest.revision !== expectedRevision) {
        return;
      }
      await syncCommittedDocumentFile(refKind, id, null, this.folderLockOps);
    });
  }

  /** Flush all pending debounced dirty-document file materializations. */
  async flushPendingMaterializations(): Promise<void> {
    const pending = [...this.dirtyMaterializeTimers.values()];
    this.dirtyMaterializeTimers.clear();
    for (const entry of pending) {
      clearTimeout(entry.timer);
      const task = this.materializeDirtyDocument(
        entry.kind,
        entry.id,
        entry.revision
      ).catch((error) => {
        log.warn("Document materialization flush failed", {
          kind: entry.kind,
          id: entry.id,
          revision: entry.revision,
          error: error instanceof Error ? error.message : String(error)
        });
      });
      this.dirtyMaterializeInFlight.add(task);
      void task.finally(() => {
        this.dirtyMaterializeInFlight.delete(task);
      });
    }
    while (this.dirtyMaterializeInFlight.size > 0) {
      await Promise.allSettled([...this.dirtyMaterializeInFlight]);
    }
  }

  constructor(options: DrizzleDocumentPersistenceOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.undoByteBudget = options.undoByteBudget ?? DOCUMENT_MAX_QUEUE_BYTES;
    this.deltaLogLimit = options.deltaLogLimit ?? MAX_DELTA_LOG_ENTRIES;
    this.mutationRecordLimit =
      options.mutationRecordLimit ?? MAX_MUTATION_RECORDS;
    this.folderLockOps = options.folderLockOps;
    this.resolveWorkspaceOpt = options.resolveWorkspace;
    this.resolveUndoBlobStoreOpt = options.resolveUndoBlobStore;
  }

  /** Resolve the project/game `Workspace` for file-authoritative persistence. */
  async resolveWorkspaceFor(
    args: ResolveLiveDocumentWorkspaceArgs
  ): Promise<Workspace | null> {
    if (this.resolveWorkspaceOpt) {
      return this.resolveWorkspaceOpt(args);
    }
    if (args.kind === "game" && args.workspaceId) {
      const wsRow = await WorkspaceRow.find(args.userId, args.workspaceId);
      if (wsRow) {
        return workspaceFromRow(wsRow);
      }
    }
    const folderResolver = getProjectFolderResolver();
    if (folderResolver) {
      const resolved = await folderResolver(args.projectId, args.userId);
      if (resolved.ok) {
        return resolved.workspace;
      }
    }
    return null;
  }

  /**
   * Resolve the content-addressed `UndoBlobStore` for `(userId, projectId)`.
   * Falls back to the active transaction's owner context when omitted by a
   * reducer callback.
   */
  async resolveUndoBlobStoreFor(
    userId?: string,
    projectId?: string
  ): Promise<UndoBlobStore | null> {
    const active = this.activeOwner.getStore();
    const resolvedUserId = userId ?? active?.userId;
    const resolvedProjectId = projectId ?? active?.projectId;
    if (!resolvedUserId || !resolvedProjectId) {
      return null;
    }
    if (this.resolveUndoBlobStoreOpt) {
      return this.resolveUndoBlobStoreOpt(resolvedUserId, resolvedProjectId);
    }
    return resolveUndoBlobStoreForProject(resolvedUserId, resolvedProjectId);
  }

  /** Run reference-counted undo-blob garbage collection for `(userId, projectId)`. */
  async runUndoBlobGc(
    userId: string,
    projectId: string
  ): Promise<GcUnreferencedUndoBlobsResult> {
    return withUndoBlobProjectLock(userId, projectId, async () => {
      const store = await this.resolveUndoBlobStoreFor(userId, projectId);
      if (!store) {
        return { scanned: 0, kept: 0, deleted: [] };
      }
      return gcUnreferencedUndoBlobs(userId, projectId, { store });
    });
  }

  /** Check whether an explicit synchronous GC caller is currently active. */
  isAutoGcSuppressed(): boolean {
    return this.suppressAutoGc.getStore() === true;
  }

  /**
   * Cascade-delete live undo/delta/mutation rows for a deleted document and
   * sweep any unreferenced undo blobs in `(userId, projectId)` (D1 §2, D5 §2).
   */
  async deleteDocumentLiveState(
    kind: LiveDocumentKind,
    documentId: string,
    userId: string,
    projectId: string
  ): Promise<GcUnreferencedUndoBlobsResult> {
    const canonical = canonicalLiveDocumentKind(kind) as LiveDocumentKind;
    await suppressGlobalAutoGc.run(true, () =>
      removeDocumentLiveState(canonical, documentId, { userId, projectId })
    );
    try {
      return await this.runUndoBlobGc(userId, projectId);
    } catch (error) {
      log.warn("Undo blob GC failed after deleting document live state", {
        kind: canonical,
        documentId,
        error: error instanceof Error ? error.message : String(error)
      });
      return { scanned: 0, kept: 0, deleted: [] };
    }
  }

  /** Retrieve metadata captured on the latest commit for `ResourceChangeBus` fanout. */
  consumeBroadcastMeta(
    kind: LiveDocumentKind,
    id: string
  ): CommittedRowBroadcastMeta | undefined {
    const key = `${kind}:${id}`;
    const meta = this.recentRowMeta.get(key);
    this.recentRowMeta.delete(key);
    return meta;
  }

  async withTransaction<T>(run: () => Promise<T>): Promise<T> {
    const postCommit: Array<() => Promise<void>> = [];
    const rollbackActions: Array<() => Promise<void>> = [];
    const ownerCtx: ActiveLiveOwnerContext = {};
    let result: T;
    try {
      ({ result } = await this.activeOwner.run(ownerCtx, () =>
        this.txRollback.run(rollbackActions, () =>
          this.txPostCommit.run(postCommit, () => withHeldEffects(run))
        )
      ));
    } catch (error) {
      for (let i = rollbackActions.length - 1; i >= 0; i -= 1) {
        try {
          await rollbackActions[i]();
        } catch (rollbackError) {
          log.error("File rollback failed after DB transaction error", {
            error:
              rollbackError instanceof Error
                ? rollbackError.message
                : String(rollbackError)
          });
        }
      }
      throw error;
    }
    for (const task of postCommit) {
      try {
        await task();
      } catch (postError) {
        log.warn("Post-commit persistence task failed", {
          error:
            postError instanceof Error ? postError.message : String(postError)
        });
      }
    }
    return result;
  }

  private async resolveIdForKind(
    kind: LiveDocumentKind,
    id: string
  ): Promise<string | null> {
    if (!isShortResourceId(id)) {
      return id;
    }
    const db = getPortableDb();
    const pattern = `${id}%`;
    let rows: Array<{ id: string }>;
    switch (kind) {
      case "workflow":
        rows = await db
          .select({ id: workflows.id })
          .from(workflows)
          .where(like(workflows.id, pattern))
          .limit(2);
        break;
      case "timeline":
        rows = await db
          .select({ id: timelineSequences.id })
          .from(timelineSequences)
          .where(like(timelineSequences.id, pattern))
          .limit(2);
        break;
      case "script":
        rows = await db
          .select({ id: scripts.id })
          .from(scripts)
          .where(like(scripts.id, pattern))
          .limit(2);
        break;
      case "storyboard":
        rows = await db
          .select({ id: storyboards.id })
          .from(storyboards)
          .where(like(storyboards.id, pattern))
          .limit(2);
        break;
      case "image_document":
        rows = await db
          .select({ id: imageDocuments.id })
          .from(imageDocuments)
          .where(like(imageDocuments.id, pattern))
          .limit(2);
        break;
      case "application":
        rows = await db
          .select({ id: applications.id })
          .from(applications)
          .where(like(applications.id, pattern))
          .limit(2);
        break;
      case "jsscript":
        rows = await db
          .select({ id: jsScripts.id })
          .from(jsScripts)
          .where(like(jsScripts.id, pattern))
          .limit(2);
        break;
      case "game":
        rows = await db
          .select({ id: games.id })
          .from(games)
          .where(like(games.id, pattern))
          .limit(2);
        break;
      case "model3d":
      case "text-document":
        rows = await db
          .select({ id: assets.id })
          .from(assets)
          .where(like(assets.id, pattern))
          .limit(2);
        break;
    }
    if (rows.length === 0) {
      return null;
    }
    if (rows.length > 1) {
      throw new DocumentValidationError(
        `Compact resource id "${id}" is ambiguous for kind "${kind}"`,
        { details: { id, kind } }
      );
    }
    return rows[0].id;
  }

  /**
   * DB-only row header read for verifying revision, ownership, and project scope
   * inside `withTransaction` without touching workspace files.
   */
  async loadRowHeader(
    kind: LiveDocumentKind,
    rawId: string
  ): Promise<LiveDocumentRow | null> {
    if (kind !== "game" && kind !== "model3d" && kind !== "text-document") {
      return this.loadRow(kind, rawId);
    }
    const id = await this.resolveIdForKind(kind, rawId);
    if (id === null) {
      return null;
    }
    const db = getPortableDb();
    if (kind === "game") {
      const [row] = await db
        .select()
        .from(games)
        .where(eq(games.id, id))
        .limit(1);
      if (!row) return null;
      const projectId = answeredProjectId(row.user_id, row.project_id);
      this.recordActiveOwner(row.user_id, projectId);
      return {
        id: row.id,
        kind,
        userId: row.user_id,
        projectId,
        revision: row.revision ?? 0,
        updatedAt: row.updated_at,
        schemaVersion: 1,
        document: {},
        rawRow: row
      };
    }
    const [row] = await db
      .select()
      .from(assets)
      .where(eq(assets.id, id))
      .limit(1);
    if (!row) return null;
    const projectId = answeredProjectId(row.user_id, row.project_id);
    this.recordActiveOwner(row.user_id, projectId);
    return {
      id: row.id,
      kind,
      userId: row.user_id,
      projectId,
      revision: row.revision ?? 0,
      updatedAt: row.updated_at,
      schemaVersion: 1,
      document: {
        id: row.id,
        user_id: row.user_id,
        project_id: projectId,
        name: row.name,
        content_type: row.content_type,
        metadata: row.metadata ?? null,
        workspace_path: row.workspace_path,
        content_hash: row.content_hash
      },
      rawRow: new Asset(row as Record<string, unknown>)
    };
  }

  /**
   * Stage undo-blob externalization, content-addressed blob writes + pinning
   * (acquiring and releasing `withUndoBlobProjectLock` strictly before any DB
   * transaction opens), and workspace file writes with rollback compensation.
   */
  async prepareMutation(
    args: CommitLiveMutationArgs
  ): Promise<PreparedLiveMutation> {
    const db = getPortableDb();
    const unpins: Array<() => void> = [];
    const rollbackActions: Array<() => Promise<void>> = [];
    const commitActions: Array<(result: CommitLiveMutationResult) => Promise<void>> = [];
    let rolledBack = false;
    let committed = false;

    const releaseAllPins = (): void => {
      while (unpins.length > 0) {
        unpins.pop()!();
      }
    };

    const runRollback = async (): Promise<void> => {
      if (rolledBack || committed) {
        return;
      }
      rolledBack = true;
      for (let i = rollbackActions.length - 1; i >= 0; i -= 1) {
        try {
          await rollbackActions[i]();
        } catch (rollbackError) {
          log.error("File rollback failed after DB transaction error", {
            kind: args.kind,
            id: args.id,
            error:
              rollbackError instanceof Error
                ? rollbackError.message
                : String(rollbackError)
          });
        }
      }
      releaseAllPins();
    };

    const runCommit = async (result: CommitLiveMutationResult): Promise<void> => {
      if (committed || rolledBack) {
        return;
      }
      committed = true;
      releaseAllPins();
      for (const action of commitActions) {
        try {
          await action(result);
        } catch (postError) {
          log.warn("Post-commit staged action failed", {
            kind: args.kind,
            id: args.id,
            error:
              postError instanceof Error ? postError.message : String(postError)
          });
        }
      }
    };

    try {
      let nextDocument: unknown = args.nextDocument;
      let nextDocumentJson = args.nextDocumentJson;
      let token: PreparedMutationToken = { kind: "none" };

      if (args.kind === "image_document") {
        const [existingRow] = await db
          .select({
            user_id: imageDocuments.user_id,
            project_id: imageDocuments.project_id
          })
          .from(imageDocuments)
          .where(eq(imageDocuments.id, args.id))
          .limit(1);
        if (existingRow && isRecord(nextDocument)) {
          const projectId = answeredProjectId(
            existingRow.user_id,
            existingRow.project_id
          );
          const store = await this.resolveUndoBlobStoreFor(
            existingRow.user_id,
            projectId
          );
          if (store) {
            const docToExternalize = nextDocument;
            await withUndoBlobProjectLock(
              existingRow.user_id,
              projectId,
              async () => {
                const ext = await externalizeSketchLayerBlobs(
                  docToExternalize,
                  store
                );
                if (ext.externalizedCount > 0) {
                  unpins.push(
                    pinUndoBlobHashes(
                      existingRow.user_id,
                      projectId,
                      ext.hashes
                    )
                  );
                  nextDocument = ext.document;
                  nextDocumentJson = JSON.stringify(ext.document);
                }
              }
            );
          }
        }
        token = { kind: "image_document" };
      } else if (args.kind === "game") {
        const [existingRow] = await db
          .select()
          .from(games)
          .where(eq(games.id, args.id))
          .limit(1);
        if (!existingRow) {
          throw new DocumentNotFoundError(`Game "${args.id}" not found`);
        }
        const projectId = answeredProjectId(
          existingRow.user_id,
          existingRow.project_id
        );
        const workspace = await this.resolveWorkspaceFor({
          kind: "game",
          userId: existingRow.user_id,
          projectId,
          workspaceId: existingRow.workspace_id
        });
        if (!workspace) {
          throw new DocumentUnavailableError(
            `Workspace storage is unavailable for game "${existingRow.id}"`
          );
        }
        const bytes =
          args.fileBytes ?? utf8Encoder.encode(args.nextDocumentJson);
        const versionId = newGameDraftVersionId(
          sha256HexBytes(bytes),
          existingRow.draft_updated_at
        );
        const versionPath = gameDraftVersionPath(
          existingRow.source_root,
          versionId
        );
        await this.withDocumentFileLock("game", existingRow.id, async () => {
          await workspace.write(versionPath, bytes, "application/json");
          rollbackActions.push(async () => {
            await workspace.delete(versionPath);
          });
        });
        commitActions.push(async (result) => {
          await this.withDocumentFileLock("game", existingRow.id, async () => {
            const [latest] = await getPortableDb()
              .select({ revision: games.revision })
              .from(games)
              .where(eq(games.id, args.id))
              .limit(1);
            if (!latest || latest.revision !== result.revision) {
              return;
            }
            await workspace.write(
              joinGameDraftPath(existingRow.source_root),
              bytes,
              "application/json"
            );
          });
        });
        token = { kind: "game", versionId };
      } else if (args.kind === "model3d") {
        let nextHash: string | undefined;
        let nextSize: number | undefined;
        if (args.fileBytes) {
          const [existingRow] = await db
            .select()
            .from(assets)
            .where(eq(assets.id, args.id))
            .limit(1);
          if (!existingRow) {
            throw new DocumentNotFoundError(
              `Model3D asset "${args.id}" not found`
            );
          }
          if (!existingRow.workspace_path) {
            throw new DocumentValidationError(
              `Model3D asset "${existingRow.id}" has no workspace_path`
            );
          }
          const projectId = answeredProjectId(
            existingRow.user_id,
            existingRow.project_id
          );
          const [workspace, undoBlobStore] = await Promise.all([
            this.resolveWorkspaceFor({
              kind: "model3d",
              userId: existingRow.user_id,
              projectId
            }),
            this.resolveUndoBlobStoreFor(existingRow.user_id, projectId)
          ]);
          if (!workspace) {
            throw new DocumentUnavailableError(
              `Workspace storage is unavailable for model3d "${existingRow.id}"`
            );
          }
          const targetPath = existingRow.workspace_path;
          const contentType = existingRow.content_type || "model/gltf-binary";
          const fileBytes = args.fileBytes;
          await this.withDocumentFileLock(
            "model3d",
            existingRow.id,
            async () => {
              const priorBytes = await workspace.read(targetPath);
              if (args.transitionType === "apply" && undoBlobStore) {
                await withUndoBlobProjectLock(
                  existingRow.user_id,
                  projectId,
                  async () => {
                    const hashesToPin: string[] = [];
                    if (priorBytes && priorBytes.byteLength > 0) {
                      hashesToPin.push(
                        await undoBlobStore.writeUndoBlob(priorBytes)
                      );
                    }
                    hashesToPin.push(
                      await undoBlobStore.writeUndoBlob(fileBytes)
                    );
                    unpins.push(
                      pinUndoBlobHashes(
                        existingRow.user_id,
                        projectId,
                        hashesToPin
                      )
                    );
                  }
                );
              }
              await workspace.write(targetPath, fileBytes, contentType);
              rollbackActions.push(async () => {
                if (priorBytes !== null) {
                  await workspace.write(targetPath, priorBytes, contentType);
                } else {
                  await workspace.delete(targetPath);
                }
              });
            }
          );
          nextHash = sha256HexBytes(fileBytes);
          nextSize = fileBytes.byteLength;
        }
        token = { kind: "model3d", nextHash, nextSize };
      } else if (args.kind === "text-document") {
        const [existingRow] = await db
          .select()
          .from(assets)
          .where(eq(assets.id, args.id))
          .limit(1);
        if (!existingRow) {
          throw new DocumentNotFoundError(
            `Text document asset "${args.id}" not found`
          );
        }
        if (!existingRow.workspace_path) {
          throw new DocumentValidationError(
            `Text document asset "${existingRow.id}" has no workspace_path`
          );
        }
        const projectId = answeredProjectId(
          existingRow.user_id,
          existingRow.project_id
        );
        const workspace = await this.resolveWorkspaceFor({
          kind: "text-document",
          userId: existingRow.user_id,
          projectId
        });
        if (!workspace) {
          throw new DocumentUnavailableError(
            `Workspace storage is unavailable for text document "${existingRow.id}"`
          );
        }
        const bytes =
          args.fileBytes ??
          utf8Encoder.encode(extractTextContent(args.nextDocument));
        const nextHash = sha256HexBytes(bytes);
        const targetPath = existingRow.workspace_path;
        const contentType = existingRow.content_type || "text/plain";
        let metadata: Record<string, unknown> | undefined;
        await this.withDocumentFileLock(
          "text-document",
          existingRow.id,
          async () => {
            const priorBytes = await workspace.read(targetPath);
            metadata = liveMarkdownMetadata(
              args.id, args.baseRevision + 1, args.nextDocument,
              priorBytes === null ? undefined : utf8Decoder.decode(priorBytes)
            );
            await workspace.write(targetPath, bytes, contentType);
            rollbackActions.push(async () => {
              if (priorBytes !== null) {
                await workspace.write(targetPath, priorBytes, contentType);
              } else {
                await workspace.delete(targetPath);
              }
            });
          }
        );
        token = {
          kind: "text-document",
          metadata,
          nextHash,
          nextSize: bytes.byteLength
        };
      }

      return {
        nextDocument,
        nextDocumentJson,
        token,
        commit: runCommit,
        rollback: runRollback
      };
    } catch (error) {
      await runRollback();
      throw error;
    }
  }

  async loadRow(
    kind: LiveDocumentKind,
    rawId: string
  ): Promise<LiveDocumentRow | null> {
    const id = await this.resolveIdForKind(kind, rawId);
    if (id === null) {
      return null;
    }
    const db = getPortableDb();
    switch (kind) {
      case "workflow": {
        const [row] = await db
          .select()
          .from(workflows)
          .where(eq(workflows.id, id))
          .limit(1);
        if (!row) return null;
        return {
          id: row.id,
          kind,
          userId: row.user_id,
          projectId: answeredProjectId(row.user_id, row.project_id),
          revision: row.revision ?? 0,
          updatedAt: row.updated_at,
          schemaVersion: row.schema_version ?? 1,
          document: buildWorkflowLiveDocument(row),
          rawRow: new Workflow(row as Record<string, unknown>)
        };
      }
      case "timeline": {
        const [row] = await db
          .select()
          .from(timelineSequences)
          .where(eq(timelineSequences.id, id))
          .limit(1);
        if (!row) return null;
        const parsedDoc = parseJsonSafe(row.document, {
          tracks: [],
          clips: [],
          markers: []
        });
        const hydratedDoc = isRecord(parsedDoc)
          ? {
              tracks: [],
              clips: [],
              markers: [],
              ...parsedDoc,
              name: typeof parsedDoc["name"] === "string" ? parsedDoc["name"] : row.name,
              fps: typeof parsedDoc["fps"] === "number" ? parsedDoc["fps"] : row.fps,
              width: typeof parsedDoc["width"] === "number" ? parsedDoc["width"] : row.width,
              height: typeof parsedDoc["height"] === "number" ? parsedDoc["height"] : row.height,
              durationMs:
                typeof parsedDoc["durationMs"] === "number"
                  ? parsedDoc["durationMs"]
                  : row.duration_ms
            }
          : parsedDoc;
        return {
          id: row.id,
          kind,
          userId: row.user_id,
          projectId: answeredProjectId(row.user_id, row.project_id),
          revision: row.revision ?? 0,
          updatedAt: row.updated_at,
          schemaVersion: row.schema_version ?? 1,
          document: hydratedDoc,
          rawRow: new TimelineSequence(row as Record<string, unknown>)
        };
      }
      case "script": {
        const [row] = await db
          .select()
          .from(scripts)
          .where(eq(scripts.id, id))
          .limit(1);
        if (!row) return null;
        const parsedScript = parseJsonSafe(row.document, { cast: [], sections: [] });
        const hydratedScript = isRecord(parsedScript)
          ? {
              ...parsedScript,
              name: row.name,
              timelineId: row.timeline_id ?? null,
              storyboardId: row.storyboard_id ?? null
            }
          : parsedScript;
        return {
          id: row.id,
          kind,
          userId: row.user_id,
          projectId: answeredProjectId(row.user_id, row.project_id),
          revision: row.revision ?? 0,
          updatedAt: row.updated_at,
          schemaVersion: 1,
          document: hydratedScript,
          rawRow: new Script(row as Record<string, unknown>)
        };
      }
      case "storyboard": {
        const [row] = await db
          .select()
          .from(storyboards)
          .where(eq(storyboards.id, id))
          .limit(1);
        if (!row) return null;
        const parsedBoard = parseJsonSafe(row.document, { shots: [] });
        const hydratedBoard = isRecord(parsedBoard)
          ? {
              ...parsedBoard,
              name: row.name,
              timelineId: row.timeline_id ?? null
            }
          : parsedBoard;
        return {
          id: row.id,
          kind,
          userId: row.user_id,
          projectId: answeredProjectId(row.user_id, row.project_id),
          revision: row.revision ?? 0,
          updatedAt: row.updated_at,
          schemaVersion: 1,
          document: hydratedBoard,
          rawRow: new Storyboard(row as Record<string, unknown>)
        };
      }
      case "image_document": {
        const [row] = await db
          .select()
          .from(imageDocuments)
          .where(eq(imageDocuments.id, id))
          .limit(1);
        if (!row) return null;
        const projectId = answeredProjectId(row.user_id, row.project_id);
        this.recordActiveOwner(row.user_id, projectId);
        return {
          id: row.id,
          kind,
          userId: row.user_id,
          projectId,
          revision: row.revision ?? 0,
          updatedAt: row.updated_at,
          schemaVersion: 1,
          document: parseJsonSafe(row.document, {}),
          rawRow: new ImageDocument(row as Record<string, unknown>)
        };
      }
      case "application": {
        const [row] = await db
          .select()
          .from(applications)
          .where(eq(applications.id, id))
          .limit(1);
        if (!row) return null;
        const projectId = answeredProjectId(row.user_id, row.project_id);
        this.recordActiveOwner(row.user_id, projectId);
        const parsedApp = parseJsonSafe(row.document, {});
        const hydratedApp = isRecord(parsedApp)
          ? {
              ...parsedApp,
              name: row.name,
              description: row.description ?? ""
            }
          : parsedApp;
        return {
          id: row.id,
          kind,
          userId: row.user_id,
          projectId,
          revision: row.revision ?? 0,
          updatedAt: row.updated_at,
          schemaVersion: 1,
          document: hydratedApp,
          rawRow: new Application(row as Record<string, unknown>)
        };
      }
      case "jsscript": {
        const [row] = await db
          .select()
          .from(jsScripts)
          .where(eq(jsScripts.id, id))
          .limit(1);
        if (!row) return null;
        const projectId = answeredProjectId(row.user_id, row.project_id);
        this.recordActiveOwner(row.user_id, projectId);
        const parsedJs = parseJsonSafe(row.document, {});
        const hydratedJs = isRecord(parsedJs)
          ? {
              ...parsedJs,
              name: row.name
            }
          : parsedJs;
        return {
          id: row.id,
          kind,
          userId: row.user_id,
          projectId,
          revision: row.revision ?? 0,
          updatedAt: row.updated_at,
          schemaVersion: 1,
          document: hydratedJs,
          rawRow: new JsScript(row as Record<string, unknown>)
        };
      }
      case "game": {
        const [row] = await db
          .select()
          .from(games)
          .where(eq(games.id, id))
          .limit(1);
        if (!row) return null;
        const projectId = answeredProjectId(row.user_id, row.project_id);
        this.recordActiveOwner(row.user_id, projectId);
        const workspace = await this.resolveWorkspaceFor({
          kind: "game",
          userId: row.user_id,
          projectId,
          workspaceId: row.workspace_id
        });
        if (!workspace) {
          throw new DocumentUnavailableError(
            `Workspace storage is unavailable for game "${row.id}"`
          );
        }
        const versionedPath = row.draft_version_id
          ? gameDraftVersionPath(row.source_root, row.draft_version_id)
          : null;
        const draftText =
          (versionedPath ? await workspace.readText(versionedPath) : null) ??
          (await workspace.readText(joinGameDraftPath(row.source_root))) ??
          (await workspace.readText(
            `${row.source_root}/revisions/${row.current_revision}/game.json`
          ));
        if (draftText === null) {
          throw new DocumentUnavailableError(
            `Authoritative draft source is missing for game "${row.id}"`
          );
        }
        return {
          id: row.id,
          kind,
          userId: row.user_id,
          projectId,
          revision: row.revision ?? 0,
          updatedAt: row.updated_at,
          schemaVersion: 1,
          document: parseJsonSafe(draftText, { scenes: [] }),
          rawRow: row
        };
      }
      case "model3d":
      case "text-document": {
        const [row] = await db
          .select()
          .from(assets)
          .where(eq(assets.id, id))
          .limit(1);
        if (!row) return null;
        const projectId = answeredProjectId(row.user_id, row.project_id);
        this.recordActiveOwner(row.user_id, projectId);
        const doc: Record<string, unknown> = {
          id: row.id,
          user_id: row.user_id,
          project_id: projectId,
          name: row.name,
          content_type: row.content_type,
          metadata: row.metadata ?? null,
          workspace_path: row.workspace_path,
          content_hash: row.content_hash
        };
        if (kind === "text-document") {
          if (!row.workspace_path) {
            throw new DocumentValidationError(
              `Text document asset "${row.id}" has no workspace_path`
            );
          }
          const workspace = await this.resolveWorkspaceFor({
            kind: "text-document",
            userId: row.user_id,
            projectId
          });
          if (!workspace) {
            throw new DocumentUnavailableError(
              `Workspace storage is unavailable for text document "${row.id}"`
            );
          }
          const content = await workspace.readText(row.workspace_path);
          if (content === null) {
            throw new DocumentUnavailableError(
              `Backing file "${row.workspace_path}" is missing for text document "${row.id}"`
            );
          }
          doc["text"] = content;
          doc["content"] = content;
          doc["metadata"] = liveMarkdownMetadata(row.id, row.revision ?? 0, doc) ?? doc["metadata"];
        } else if (kind === "model3d") {
          let fileIsJson = false;
          let gltfSceneHydrated = false;
          if (row.workspace_path) {
            const workspace = await this.resolveWorkspaceFor({
              kind: "model3d",
              userId: row.user_id,
              projectId
            });
            if (workspace) {
              const rawBytes = await workspace.read(row.workspace_path);
              if (rawBytes) {
                const gltfScene = extractModel3dSceneFromBytes(rawBytes);
                if (gltfScene !== null) {
                  doc["scene"] = gltfScene;
                  gltfSceneHydrated = true;
                } else if (looksLikeJsonObjectBytes(rawBytes)) {
                  const parsed = parseJsonSafe(utf8Decoder.decode(rawBytes), null);
                  if (isRecord(parsed)) {
                    doc["scene"] = parsed;
                    fileIsJson = true;
                  }
                }
              }
            }
          }
          if (!fileIsJson && !gltfSceneHydrated) {
            const metaScene = readCanonicalModel3dScene(row.metadata);
            if (metaScene !== null) {
              doc["scene"] = metaScene;
            }
          }
          doc["model3d_file_is_json"] = fileIsJson;
        }
        return {
          id: row.id,
          kind,
          userId: row.user_id,
          projectId,
          revision: row.revision ?? 0,
          updatedAt: row.updated_at,
          schemaVersion: 1,
          document: doc,
          rawRow: new Asset(row as Record<string, unknown>)
        };
      }
    }
  }

  async findMutation(
    kind: LiveDocumentKind,
    documentId: string,
    mutationId: string
  ): Promise<StoredDocumentMutation | null> {
    if (isDaemonDb()) {
      throw new DocumentUnavailableError(
        "WorkspaceDocumentBackend cannot query document_mutations directly while daemon SQL is active"
      );
    }
    const db = getPortableDb();
    const [row] = await db
      .select()
      .from(documentMutations)
      .where(
        and(
          eq(documentMutations.kind, kind),
          eq(documentMutations.document_id, documentId),
          eq(documentMutations.mutation_id, mutationId)
        )
      )
      .limit(1);
    if (!row) {
      return null;
    }
    if (row.request_hash === null || row.outcome_json === null) {
      throw new DocumentConflictError(
        "mutation_id_reused",
        `Mutation id "${mutationId}" was already used by a legacy save`,
        { details: { mutationId } }
      );
    }
    try {
      const outcome = JSON.parse(row.outcome_json) as DocumentMutationOutcome;
      return {
        mutationId: row.mutation_id,
        requestHash: row.request_hash,
        resultRevision: row.result_revision,
        outcome
      };
    } catch {
      return null;
    }
  }

  async getHistorySummary(
    kind: LiveDocumentKind,
    documentId: string
  ): Promise<DocumentHistorySummary> {
    const db = getPortableDb();
    const rows = await db
      .select({
        seq: documentUndoEntries.seq,
        state: documentUndoEntries.state,
        label: documentUndoEntries.label,
        mutation_id: documentUndoEntries.mutation_id
      })
      .from(documentUndoEntries)
      .where(
        and(
          eq(documentUndoEntries.kind, kind),
          eq(documentUndoEntries.document_id, documentId)
        )
      )
      .orderBy(asc(documentUndoEntries.seq));

    if (rows.length === 0) {
      return EMPTY_DOCUMENT_HISTORY_SUMMARY;
    }

    let undoDepth = 0;
    let redoDepth = 0;
    let topUndo: (typeof rows)[number] | undefined;
    let topRedo: (typeof rows)[number] | undefined;

    for (const row of rows) {
      if (row.state === "applied") {
        undoDepth += 1;
        topUndo = row; // rows sorted asc -> last applied has max seq
      } else if (row.state === "undone") {
        redoDepth += 1;
        if (topRedo === undefined) {
          topRedo = row; // rows sorted asc -> first undone has min seq
        }
      }
    }

    return {
      canUndo: undoDepth > 0,
      canRedo: redoDepth > 0,
      undoLabel: topUndo?.label ?? "",
      redoLabel: topRedo?.label ?? "",
      undoDepth,
      redoDepth,
      ...(topUndo !== undefined && { topUndoSeq: topUndo.seq }),
      ...(topRedo !== undefined && { topRedoSeq: topRedo.seq }),
      ...(topUndo?.mutation_id !== null &&
        topUndo?.mutation_id !== undefined && {
          topUndoMutationId: topUndo.mutation_id
        }),
      ...(topRedo?.mutation_id !== null &&
        topRedo?.mutation_id !== undefined && {
          topRedoMutationId: topRedo.mutation_id
        })
    };
  }

  async getTopUndoEntry(
    kind: LiveDocumentKind,
    documentId: string
  ): Promise<StoredUndoEntry | null> {
    const db = getPortableDb();
    const [row] = await db
      .select()
      .from(documentUndoEntries)
      .where(
        and(
          eq(documentUndoEntries.kind, kind),
          eq(documentUndoEntries.document_id, documentId),
          eq(documentUndoEntries.state, "applied")
        )
      )
      .orderBy(desc(documentUndoEntries.seq))
      .limit(1);
    return row ? mapUndoRow(row) : null;
  }

  async getTopRedoEntry(
    kind: LiveDocumentKind,
    documentId: string
  ): Promise<StoredUndoEntry | null> {
    const db = getPortableDb();
    const [row] = await db
      .select()
      .from(documentUndoEntries)
      .where(
        and(
          eq(documentUndoEntries.kind, kind),
          eq(documentUndoEntries.document_id, documentId),
          eq(documentUndoEntries.state, "undone")
        )
      )
      .orderBy(asc(documentUndoEntries.seq))
      .limit(1);
    return row ? mapUndoRow(row) : null;
  }

  async listRevisionDeltasSince(
    kind: LiveDocumentKind,
    documentId: string,
    fromRevision: number
  ): Promise<{
    readonly deltas: readonly DocumentRevisionDeltaEntry[];
    readonly fullReloadRequired: boolean;
  }> {
    const row = await this.loadRow(kind, documentId);
    if (!row) {
      return { deltas: [], fullReloadRequired: true };
    }
    if (fromRevision === row.revision) {
      return { deltas: [], fullReloadRequired: false };
    }
    if (fromRevision > row.revision) {
      return { deltas: [], fullReloadRequired: true };
    }

    const db = getPortableDb();
    const entries = await db
      .select()
      .from(documentRevisionDeltas)
      .where(
        and(
          eq(documentRevisionDeltas.kind, kind),
          eq(documentRevisionDeltas.document_id, documentId),
          gt(documentRevisionDeltas.revision, fromRevision)
        )
      )
      .orderBy(asc(documentRevisionDeltas.revision));

    if (entries.length === 0 || entries[0].base_revision !== fromRevision) {
      return { deltas: [], fullReloadRequired: true };
    }

    const deltas: DocumentRevisionDeltaEntry[] = [];
    let expectedBase = fromRevision;
    for (const entry of entries) {
      if (entry.base_revision !== expectedBase || entry.delta_omitted !== 0) {
        return { deltas: [], fullReloadRequired: true };
      }
      let parsedDelta: DocumentDelta | undefined;
      if (entry.delta_json !== null) {
        try {
          parsedDelta = JSON.parse(entry.delta_json) as DocumentDelta;
        } catch {
          return { deltas: [], fullReloadRequired: true };
        }
      }
      deltas.push({
        baseRevision: entry.base_revision,
        revision: entry.revision,
        transitionType: asTransitionType(entry.transition_type),
        ...(entry.mutation_id !== null && { mutationId: entry.mutation_id }),
        actorInstance: entry.actor_instance,
        ...(parsedDelta !== undefined && { delta: parsedDelta })
      });
      expectedBase = entry.revision;
    }

    if (expectedBase !== row.revision) {
      return { deltas: [], fullReloadRequired: true };
    }
    return { deltas, fullReloadRequired: false };
  }

  async commitMutation(
    args: CommitLiveMutationArgs
  ): Promise<CommitLiveMutationResult> {
    if (isDaemonDb()) {
      throw new DocumentUnavailableError(
        "WorkspaceDocumentBackend cannot commit live mutations directly while daemon SQL is active"
      );
    }
    const db = getPortableDb();
    const nowMs = this.now();
    const prevRow = await this.loadRowHeader(args.kind, args.id);
    const coalesceCreatedAt = new Date(nowMs).toISOString();
    const wallIso = coalesceCreatedAt;
    const updatedAt = prevRow?.updatedAt
      ? (() => {
          const minAfterPrev = nextUpdatedAtAfter(prevRow.updatedAt);
          return minAfterPrev > wallIso ? minAfterPrev : wallIso;
        })()
      : wallIso;
    const nextRevision = args.baseRevision + 1;

    // 1. Update the authoritative document row (marking file_hash = NULL for column-backed JSON + sketch kinds).
    const effectiveNextDoc = await this.updateDocumentRow(
      args,
      nextRevision,
      updatedAt
    );

    // 2. Update `document_undo_entries` (stack + 500 ms groupId coalescing + retention/byte pruning).
    let shouldGcUndoBlobs = false;
    if (args.transitionType === "apply" && args.undoEntry) {
      // Clear undone redo branch on new forward apply.
      const clearedUndone = await db
        .delete(documentUndoEntries)
        .where(
          and(
            eq(documentUndoEntries.kind, args.kind),
            eq(documentUndoEntries.document_id, args.id),
            eq(documentUndoEntries.state, "undone")
          )
        )
        .returning({ id: documentUndoEntries.id });
      if (clearedUndone.length > 0) {
        shouldGcUndoBlobs = true;
      }

      const topApplied = await this.getTopUndoEntry(args.kind, args.id);
      const canCoalesce =
        topApplied !== null &&
        topApplied.payloadFormat === args.undoEntry.payloadFormat &&
        args.undoEntry.groupId !== undefined &&
        args.undoEntry.groupId.length > 0 &&
        topApplied.groupId === args.undoEntry.groupId &&
        topApplied.actorUserId === args.actorUserId &&
        topApplied.actorInstance === args.actorInstance &&
        nowMs - Date.parse(topApplied.createdAt) <= DOCUMENT_COALESCE_WINDOW_MS;

      const composedForward =
        canCoalesce && topApplied && args.undoEntry.composeForward
          ? args.undoEntry.composeForward(
              topApplied.forwardPayload,
              topApplied.inversePayload
            )
          : null;
      const composedInverse =
        canCoalesce && topApplied && args.undoEntry.composeInverse
          ? args.undoEntry.composeInverse(topApplied.inversePayload)
          : null;

      if (
        canCoalesce &&
        topApplied &&
        composedForward !== null &&
        composedInverse !== null
      ) {
        const payloadBytes =
          utf8ByteLength(composedForward) + utf8ByteLength(composedInverse);
        await db
          .update(documentUndoEntries)
          .set({
            mutation_id: args.mutationId,
            result_revision: nextRevision,
            label: args.undoEntry.label || topApplied.label,
            forward_payload: composedForward,
            inverse_payload: composedInverse,
            payload_bytes: payloadBytes,
            created_at: coalesceCreatedAt
          })
          .where(eq(documentUndoEntries.id, topApplied.id));
        shouldGcUndoBlobs = true;
      } else {
        const [maxRow] = await db
          .select({ maxSeq: max(documentUndoEntries.seq) })
          .from(documentUndoEntries)
          .where(
            and(
              eq(documentUndoEntries.kind, args.kind),
              eq(documentUndoEntries.document_id, args.id)
            )
          );
        const nextSeq = Number(maxRow?.maxSeq ?? 0) + 1;
        const payloadBytes =
          utf8ByteLength(args.undoEntry.forwardPayload) +
          utf8ByteLength(args.undoEntry.inversePayload);

        await db.insert(documentUndoEntries).values({
          id: createTimeOrderedUuid(),
          kind: args.kind,
          document_id: args.id,
          user_id: args.ownerUserId,
          actor_user_id: args.actorUserId,
          seq: nextSeq,
          state: "applied",
          group_id: args.undoEntry.groupId ?? null,
          mutation_id: args.mutationId,
          base_revision: args.baseRevision,
          result_revision: nextRevision,
          label: args.undoEntry.label,
          actor_instance: args.actorInstance,
          payload_format: args.undoEntry.payloadFormat,
          forward_payload: args.undoEntry.forwardPayload,
          inverse_payload: args.undoEntry.inversePayload,
          payload_bytes: payloadBytes,
          created_at: coalesceCreatedAt
        });
      }

      const prunedCount = await this.pruneUndoEntries(args.kind, args.id);
      if (prunedCount > 0) {
        shouldGcUndoBlobs = true;
      }
    } else if (
      (args.transitionType === "undo" || args.transitionType === "redo") &&
      args.flipUndoEntrySeq !== undefined
    ) {
      const targetState = args.transitionType === "undo" ? "undone" : "applied";
      await db
        .update(documentUndoEntries)
        .set({ state: targetState })
        .where(
          and(
            eq(documentUndoEntries.kind, args.kind),
            eq(documentUndoEntries.document_id, args.id),
            eq(documentUndoEntries.seq, args.flipUndoEntrySeq)
          )
        );
    }

    // 3. Append strictly monotonic row to `document_revision_deltas` and prune to newest 64.
    const serializedDelta =
      args.delta !== undefined && !args.deltaOmitted
        ? JSON.stringify(args.delta)
        : null;
    await db.insert(documentRevisionDeltas).values({
      kind: args.kind,
      document_id: args.id,
      user_id: args.ownerUserId,
      revision: nextRevision,
      base_revision: args.baseRevision,
      transition_type: args.transitionType,
      mutation_id: args.mutationId,
      actor_instance: args.actorInstance,
      delta_json: serializedDelta,
      delta_omitted: args.deltaOmitted ? 1 : 0,
      delta_bytes: args.deltaBytes,
      created_at: updatedAt
    });
    await this.pruneRevisionDeltas(args.kind, args.id);

    // 4. Reload updated row header (DB-only, no fs I/O inside SQLite tx), compute history,
    // and persist `document_mutations` replay envelope (prune to 128).
    const updatedHeader = await this.loadRowHeader(args.kind, args.id);
    if (!updatedHeader) {
      throw new DocumentNotFoundError(`Document ${args.kind}:${args.id} not found`);
    }
    const updatedRow: LiveDocumentRow =
      args.kind === "game" ||
      args.kind === "model3d" ||
      args.kind === "text-document"
        ? {
            ...updatedHeader,
            document: effectiveNextDoc
          }
        : updatedHeader;
    const history = await this.getHistorySummary(args.kind, args.id);

    const replayOutcome: DocumentMutationOutcome = {
      kind: args.kind,
      id: args.id,
      baseRevision: args.baseRevision,
      revision: nextRevision,
      ...(args.rebasedFrom !== undefined && { rebasedFrom: args.rebasedFrom }),
      updatedAt,
      ...(!args.replayDeltaOmitted &&
        args.delta !== undefined && { delta: args.delta }),
      ...(args.replayDeltaOmitted && { deltaOmitted: true }),
      history,
      ...(args.idMap !== undefined && { idMap: args.idMap }),
      replayed: false
    };

    await db.insert(documentMutations).values({
      id: createTimeOrderedUuid(),
      kind: args.kind,
      document_id: args.id,
      mutation_id: args.mutationId,
      result_updated_at: updatedAt,
      schema_version: updatedRow.schemaVersion,
      stripped_json: "[]",
      left_file_json: null,
      result_revision: nextRevision,
      request_hash: args.requestHash,
      outcome_json: JSON.stringify(replayOutcome),
      created_at: updatedAt
    });
    await this.pruneMutations(args.kind, args.id);

    this.recentRowMeta.set(`${args.kind}:${args.id}`, {
      ownerUserId: updatedRow.userId,
      projectId: updatedRow.projectId,
      updatedAt,
      schemaVersion: updatedRow.schemaVersion
    });

    if (shouldGcUndoBlobs) {
      const gcTask = async (): Promise<void> => {
        try {
          await this.runUndoBlobGc(updatedRow.userId, updatedRow.projectId);
        } catch (gcError) {
          log.warn("Post-commit undo blob GC failed; will retry on future sweep", {
            kind: args.kind,
            id: args.id,
            error: gcError instanceof Error ? gcError.message : String(gcError)
          });
        }
      };
      const postCommit = this.txPostCommit.getStore();
      if (postCommit) {
        postCommit.push(gcTask);
      } else {
        await gcTask();
      }
    }

    if (toRefDocumentKind(args.kind) !== null) {
      const schedule = () => {
        this.scheduleDirtyMaterialization(args.kind, args.id, nextRevision);
      };
      const postCommit = this.txPostCommit.getStore();
      if (postCommit) {
        postCommit.push(async () => {
          schedule();
        });
      } else {
        schedule();
      }
    }

    return {
      revision: nextRevision,
      updatedAt,
      history,
      updatedRow
    };
  }

  async commitCheckpoint(
    args: CommitCheckpointArgs
  ): Promise<DocumentCheckpointOutcome> {
    const row = args.loadedRow ?? (await this.loadRow(args.kind, args.id));
    if (!row) {
      throw new DocumentNotFoundError(`Document ${args.kind}:${args.id} not found`);
    }
    if (
      args.expectedRevision !== undefined &&
      row.revision !== args.expectedRevision
    ) {
      throw new DocumentConflictError(
        "revision_conflict",
        `Expected revision ${args.expectedRevision}, current revision is ${row.revision}`,
        { currentRevision: row.revision, currentUpdatedAt: row.updatedAt }
      );
    }

    const expectedRevAtStart = row.revision;
    const isAssetKind = args.kind === "text-document" || args.kind === "model3d";
    const existingAssetHash =
      isAssetKind && row.rawRow instanceof Asset
        ? row.rawRow.content_hash
        : null;
    const fallbackHash =
      args.materializedFileHash ??
      (args.materializedFileBytes
        ? sha256HexBytes(args.materializedFileBytes)
        : isAssetKind && existingAssetHash
          ? existingAssetHash
          : sha256HexBytes(JSON.stringify(row.document)));

    let versionId: string | undefined;
    if (isDraftVersionedKind(args.kind)) {
      versionId = await this.createDraftVersionRow(row, args);
    }

    const outcome: {
      kind: LiveDocumentKind;
      id: string;
      revision: number;
      updatedAt: string;
      fileHash?: string;
      versionId?: string;
    } = {
      kind: args.kind,
      id: args.id,
      revision: row.revision,
      updatedAt: row.updatedAt,
      fileHash: fallbackHash,
      ...(versionId !== undefined && { versionId })
    };

    const flushFile = async (): Promise<void> => {
      await this.withDocumentFileLock(args.kind, args.id, async () => {
        if (args.materializedFileBytes !== undefined) {
          // Re-verify revision before writing materialized bytes or clearing `file_hash = NULL`.
          const latest = await this.loadRow(args.kind, args.id);
          if (!latest || latest.revision !== expectedRevAtStart) {
            throw new DocumentConflictError(
              "revision_conflict",
              `Stale materialized checkpoint at revision ${expectedRevAtStart} (current revision ${latest?.revision ?? -1})`,
              {
                currentRevision: latest?.revision ?? expectedRevAtStart,
                currentUpdatedAt: latest?.updatedAt ?? row.updatedAt
              }
            );
          }
          const workspace = await this.resolveWorkspaceFor({
            kind: args.kind,
            userId: row.userId,
            projectId: row.projectId
          });
          let writtenFilePath: string | undefined;
          if (workspace) {
            if (args.kind === "image_document") {
              const img = row.rawRow as ImageDocument | undefined;
              writtenFilePath = sketchOraPathForRow({
                id: row.id,
                name: img?.name ?? row.id,
                filePath: img?.file_path ?? null
              });
              await workspace.write(
                writtenFilePath,
                args.materializedFileBytes,
                "image/openraster"
              );
            } else if (args.kind === "text-document" || args.kind === "model3d") {
              const asset = row.rawRow as Asset | undefined;
              if (!asset?.workspace_path) {
                throw new DocumentValidationError(
                  `Asset "${row.id}" has no workspace_path for checkpoint`
                );
              }
              await workspace.write(
                asset.workspace_path,
                args.materializedFileBytes,
                asset.content_type
              );
            }
          } else if (isAssetKind || args.kind === "image_document") {
            throw new DocumentUnavailableError(
              `Workspace storage is unavailable for checkpoint of ${args.kind}:${row.id}`
            );
          }
          const updatedCount = await this.updateDocumentFileHash(
            args.kind,
            args.id,
            fallbackHash,
            expectedRevAtStart,
            writtenFilePath
          );
          if (updatedCount === 0) {
            throw new DocumentConflictError(
              "revision_conflict",
              `Checkpoint at revision ${expectedRevAtStart} lost race to a newer revision`,
              {
                currentRevision: expectedRevAtStart,
                currentUpdatedAt: row.updatedAt
              }
            );
          }
          outcome.fileHash = fallbackHash;
          return;
        }

        const refKind = toRefDocumentKind(args.kind);
        if (refKind !== null && args.materializedFileHash === undefined) {
          await syncCommittedDocumentFile(
            refKind,
            args.id,
            null,
            this.folderLockOps
          );
          const syncedHash = await this.readDocumentFileHash(args.kind, args.id);
          if (syncedHash !== null) {
            outcome.fileHash = syncedHash;
            return;
          }
        }
        // Preserve existing asset content_hash when no new bytes were supplied.
        if (
          isAssetKind &&
          args.materializedFileHash === undefined &&
          existingAssetHash !== null
        ) {
          outcome.fileHash = existingAssetHash;
          return;
        }
        const updatedCount = await this.updateDocumentFileHash(
          args.kind,
          args.id,
          fallbackHash,
          expectedRevAtStart
        );
        if (updatedCount === 0) {
          throw new DocumentConflictError(
            "revision_conflict",
            `Checkpoint at revision ${expectedRevAtStart} lost race to a newer revision`,
            {
              currentRevision: expectedRevAtStart,
              currentUpdatedAt: row.updatedAt
            }
          );
        }
        outcome.fileHash = fallbackHash;
      });
    };

    const postCommit = this.txPostCommit.getStore();
    if (postCommit) {
      // Run outside `withHeldEffects` before `withTransaction` resolves so
      // `DocumentFileBinding.saved` flushes project-folder files synchronously.
      postCommit.push(flushFile);
    } else {
      await flushFile();
    }

    return outcome;
  }

  /**
   * Ensure a completed non-replayed `saveLegacy` monotonically increments the
   * document's integer `revision` column (for tables whose legacy model update
   * does not already bump `revision`) and appends a `legacy_save` entry with
   * `delta_omitted = 1` to `document_revision_deltas` (D1 §1, D2 §5).
   */
  async recordLegacySaveRevision(args: {
    readonly kind: LiveDocumentKind;
    readonly id: string;
    readonly ownerUserId: string;
    readonly beforeRevision: number;
    readonly currentRevision: number;
    readonly mutationId?: string;
    readonly actorInstance: string;
    readonly updatedAt: string;
  }): Promise<number> {
    const nextRevision =
      args.currentRevision > args.beforeRevision
        ? args.currentRevision
        : args.beforeRevision + 1;

    if (args.currentRevision <= args.beforeRevision) {
      await this.updateDocumentRevisionOnly(args.kind, args.id, nextRevision);
    }

    const db = getPortableDb();
    await db
      .insert(documentRevisionDeltas)
      .values({
        kind: args.kind,
        document_id: args.id,
        user_id: args.ownerUserId,
        revision: nextRevision,
        base_revision: args.beforeRevision,
        transition_type: "legacy_save",
        mutation_id: args.mutationId ?? null,
        actor_instance: args.actorInstance,
        delta_json: null,
        delta_omitted: 1,
        delta_bytes: 0,
        created_at: args.updatedAt
      })
      .onConflictDoNothing();
    await this.pruneRevisionDeltas(args.kind, args.id);

    return nextRevision;
  }

  private async updateDocumentRevisionOnly(
    kind: LiveDocumentKind,
    id: string,
    nextRevision: number
  ): Promise<void> {
    const db = getPortableDb();
    switch (kind) {
      case "workflow":
        await db
          .update(workflows)
          .set({ revision: nextRevision })
          .where(eq(workflows.id, id));
        return;
      case "timeline":
        await db
          .update(timelineSequences)
          .set({ revision: nextRevision })
          .where(eq(timelineSequences.id, id));
        return;
      case "script":
        await db
          .update(scripts)
          .set({ revision: nextRevision })
          .where(eq(scripts.id, id));
        return;
      case "storyboard":
        await db
          .update(storyboards)
          .set({ revision: nextRevision })
          .where(eq(storyboards.id, id));
        return;
      case "image_document":
        await db
          .update(imageDocuments)
          .set({ revision: nextRevision })
          .where(eq(imageDocuments.id, id));
        return;
      case "application":
        await db
          .update(applications)
          .set({ revision: nextRevision })
          .where(eq(applications.id, id));
        return;
      case "jsscript":
        await db
          .update(jsScripts)
          .set({ revision: nextRevision })
          .where(eq(jsScripts.id, id));
        return;
      case "game":
        await db
          .update(games)
          .set({ revision: nextRevision })
          .where(eq(games.id, id));
        return;
      case "model3d":
      case "text-document":
        await db
          .update(assets)
          .set({ revision: nextRevision })
          .where(eq(assets.id, id));
        return;
    }
  }

  private async updateDocumentRow(
    args: CommitLiveMutationArgs,
    nextRevision: number,
    updatedAt: string
  ): Promise<unknown> {
    const db = getPortableDb();
    const writer = args.actorInstance.length > 0 ? args.actorInstance : null;
    const preparedToken = asPreparedMutationToken(args.prepared);

    switch (args.kind) {
      case "workflow": {
        const update = extractWorkflowRowUpdate(
          args.nextDocument,
          args.nextDocumentJson
        );
        await db
          .update(workflows)
          .set({
            graph: update.graph,
            ...(update.name !== undefined && { name: update.name }),
            ...(update.description !== undefined && {
              description: update.description
            }),
            ...(update.tags !== undefined && { tags: update.tags }),
            ...(update.settings !== undefined && { settings: update.settings }),
            ...(update.access !== undefined && { access: update.access }),
            revision: nextRevision,
            updated_at: updatedAt,
            file_hash: null,
            last_writer_instance: writer
          })
          .where(eq(workflows.id, args.id));
        return args.nextDocument;
      }
      case "timeline": {
        const [existingRow] = await db
          .select({ duration_ms: timelineSequences.duration_ms })
          .from(timelineSequences)
          .where(eq(timelineSequences.id, args.id))
          .limit(1);
        const update = extractTimelineRowUpdate(
          args.nextDocument,
          args.nextDocumentJson,
          existingRow?.duration_ms
        );
        await db
          .update(timelineSequences)
          .set({
            document: update.documentJson,
            ...(update.name !== undefined && { name: update.name }),
            ...(update.fps !== undefined && { fps: update.fps }),
            ...(update.width !== undefined && { width: update.width }),
            ...(update.height !== undefined && { height: update.height }),
            ...(update.duration_ms !== undefined && {
              duration_ms: update.duration_ms
            }),
            revision: nextRevision,
            updated_at: updatedAt,
            file_hash: null,
            last_writer_instance: writer
          })
          .where(eq(timelineSequences.id, args.id));
        return args.nextDocument;
      }
      case "script": {
        const update = extractScriptRowUpdate(
          args.nextDocument,
          args.nextDocumentJson
        );
        await db
          .update(scripts)
          .set({
            document: update.documentJson,
            ...(update.name !== undefined && { name: update.name }),
            ...(update.timeline_id !== undefined && {
              timeline_id: update.timeline_id
            }),
            ...(update.storyboard_id !== undefined && {
              storyboard_id: update.storyboard_id
            }),
            revision: nextRevision,
            updated_at: updatedAt,
            file_hash: null
          })
          .where(eq(scripts.id, args.id));
        return args.nextDocument;
      }
      case "storyboard": {
        const update = extractStoryboardRowUpdate(
          args.nextDocument,
          args.nextDocumentJson
        );
        await db
          .update(storyboards)
          .set({
            document: update.documentJson,
            ...(update.name !== undefined && { name: update.name }),
            ...(update.timeline_id !== undefined && {
              timeline_id: update.timeline_id
            }),
            revision: nextRevision,
            updated_at: updatedAt,
            file_hash: null
          })
          .where(eq(storyboards.id, args.id));
        return args.nextDocument;
      }
      case "image_document": {
        let nextDoc: unknown = args.nextDocument;
        let nextJson = args.nextDocumentJson;
        if (preparedToken?.kind !== "image_document") {
          const [existingRow] = await db
            .select({
              user_id: imageDocuments.user_id,
              project_id: imageDocuments.project_id
            })
            .from(imageDocuments)
            .where(eq(imageDocuments.id, args.id))
            .limit(1);
          if (existingRow) {
            const projectId = answeredProjectId(
              existingRow.user_id,
              existingRow.project_id
            );
            const store = await this.resolveUndoBlobStoreFor(
              existingRow.user_id,
              projectId
            );
            if (store && isRecord(nextDoc)) {
              const docToExternalize = nextDoc;
              const externalizeWork = async (
                activeStore: UndoBlobStore,
                unpins?: Array<() => void>
              ): Promise<void> => {
                const ext = await externalizeSketchLayerBlobs(
                  docToExternalize,
                  activeStore
                );
                if (ext.externalizedCount > 0) {
                  const unpin = unpins
                    ? () => {
                        while (unpins.length > 0) unpins.pop()!();
                      }
                    : pinUndoBlobHashes(
                        existingRow.user_id,
                        projectId,
                        ext.hashes
                      );
                  this.txPostCommit.getStore()?.push(async () => {
                    unpin();
                  });
                  this.txRollback.getStore()?.push(async () => {
                    unpin();
                  });
                  nextDoc = ext.document;
                  nextJson = JSON.stringify(ext.document);
                } else if (unpins) {
                  while (unpins.length > 0) unpins.pop()!();
                }
              };
              if (inTransaction()) {
                // Never acquire `withUndoBlobProjectLock` inside an open DB tx (AB-BA deadlock).
                const unpins: Array<() => void> = [];
                await externalizeWork(
                  createPinningUndoBlobStore(
                    store,
                    existingRow.user_id,
                    projectId,
                    unpins
                  ),
                  unpins
                );
              } else {
                await withUndoBlobProjectLock(
                  existingRow.user_id,
                  projectId,
                  () => externalizeWork(store)
                );
              }
            }
          }
        }
        const update = extractImageDocumentRowUpdate(nextDoc, nextJson);
        await db
          .update(imageDocuments)
          .set({
            document: update.documentJson,
            ...(update.name !== undefined && { name: update.name }),
            ...(update.width !== undefined && { width: update.width }),
            ...(update.height !== undefined && { height: update.height }),
            ...(update.background_color !== undefined && {
              background_color: update.background_color
            }),
            revision: nextRevision,
            updated_at: updatedAt,
            file_hash: null
          })
          .where(eq(imageDocuments.id, args.id));
        return nextDoc;
      }
      case "application": {
        const update = extractApplicationRowUpdate(
          args.nextDocument,
          args.nextDocumentJson
        );
        await db
          .update(applications)
          .set({
            document: update.documentJson,
            ...(update.name !== undefined && { name: update.name }),
            ...(update.description !== undefined && {
              description: update.description
            }),
            revision: nextRevision,
            updated_at: updatedAt,
            file_hash: null
          })
          .where(eq(applications.id, args.id));
        return args.nextDocument;
      }
      case "jsscript": {
        const update = extractJsScriptRowUpdate(
          args.nextDocument,
          args.nextDocumentJson
        );
        await db
          .update(jsScripts)
          .set({
            document: update.documentJson,
            ...(update.name !== undefined && { name: update.name }),
            revision: nextRevision,
            updated_at: updatedAt,
            file_hash: null
          })
          .where(eq(jsScripts.id, args.id));
        return args.nextDocument;
      }
      case "game": {
        if (preparedToken?.kind === "game") {
          await db
            .update(games)
            .set({
              draft_version_id: preparedToken.versionId,
              revision: nextRevision,
              draft_updated_at: updatedAt,
              updated_at: updatedAt
            })
            .where(eq(games.id, args.id));
          return args.nextDocument;
        }
        const [existingRow] = await db
          .select()
          .from(games)
          .where(eq(games.id, args.id))
          .limit(1);
        if (!existingRow) {
          throw new DocumentNotFoundError(`Game "${args.id}" not found`);
        }
        const projectId = answeredProjectId(
          existingRow.user_id,
          existingRow.project_id
        );
        const workspace = await this.resolveWorkspaceFor({
          kind: "game",
          userId: existingRow.user_id,
          projectId,
          workspaceId: existingRow.workspace_id
        });
        if (!workspace) {
          throw new DocumentUnavailableError(
            `Workspace storage is unavailable for game "${existingRow.id}"`
          );
        }
        const bytes =
          args.fileBytes ?? utf8Encoder.encode(args.nextDocumentJson);
        const versionId = newGameDraftVersionId(
          sha256HexBytes(bytes),
          existingRow.draft_updated_at
        );
        const versionPath = gameDraftVersionPath(
          existingRow.source_root,
          versionId
        );
        await this.withDocumentFileLock("game", existingRow.id, async () => {
          await workspace.write(versionPath, bytes, "application/json");
          this.txRollback.getStore()?.push(async () => {
            await workspace.delete(versionPath);
          });
        });
        await db
          .update(games)
          .set({
            draft_version_id: versionId,
            revision: nextRevision,
            draft_updated_at: updatedAt,
            updated_at: updatedAt
          })
          .where(eq(games.id, args.id));
        const mirrorRefresh = async (): Promise<void> => {
          await this.withDocumentFileLock("game", existingRow.id, async () => {
            const [latest] = await getPortableDb()
              .select({ revision: games.revision })
              .from(games)
              .where(eq(games.id, args.id))
              .limit(1);
            if (!latest || latest.revision !== nextRevision) {
              return;
            }
            await workspace.write(
              joinGameDraftPath(existingRow.source_root),
              bytes,
              "application/json"
            );
          });
        };
        const postCommit = this.txPostCommit.getStore();
        if (postCommit) {
          postCommit.push(mirrorRefresh);
        } else {
          await mirrorRefresh();
        }
        return args.nextDocument;
      }
      case "model3d": {
        const [existingRow] = await db
          .select()
          .from(assets)
          .where(eq(assets.id, args.id))
          .limit(1);
        if (!existingRow) {
          throw new DocumentNotFoundError(`Model3D asset "${args.id}" not found`);
        }
        let nextHash =
          preparedToken?.kind === "model3d"
            ? preparedToken.nextHash
            : args.fileBytes
              ? sha256HexBytes(args.fileBytes)
              : undefined;
        let nextSize: number | undefined =
          preparedToken?.kind === "model3d"
            ? preparedToken.nextSize
            : args.fileBytes?.byteLength;
        let nextMetadata = existingRow.metadata ?? null;
        if (isRecord(args.nextDocument) && isRecord(args.nextDocument["scene"])) {
          const baseMeta = isRecord(nextMetadata) ? { ...nextMetadata } : {};
          baseMeta["scene"] = args.nextDocument["scene"];
          delete baseMeta["model3d_scene"];
          nextMetadata = baseMeta;
        }
        if (preparedToken?.kind !== "model3d" && args.fileBytes) {
          if (!existingRow.workspace_path) {
            throw new DocumentValidationError(
              `Model3D asset "${existingRow.id}" has no workspace_path`
            );
          }
          const projectId = answeredProjectId(
            existingRow.user_id,
            existingRow.project_id
          );
          const [workspace, undoBlobStore] = await Promise.all([
            this.resolveWorkspaceFor({
              kind: "model3d",
              userId: existingRow.user_id,
              projectId
            }),
            this.resolveUndoBlobStoreFor(existingRow.user_id, projectId)
          ]);
          if (!workspace) {
            throw new DocumentUnavailableError(
              `Workspace storage is unavailable for model3d "${existingRow.id}"`
            );
          }
          const targetPath = existingRow.workspace_path;
          const contentType = existingRow.content_type || "model/gltf-binary";
          await this.withDocumentFileLock("model3d", existingRow.id, async () => {
            const priorBytes = await workspace.read(targetPath);
            // Preserve prior `.glb` bytes in the undo-blob store BEFORE overwriting live bytes (D5 §2).
            if (args.transitionType === "apply" && undoBlobStore) {
              const writeAndPin = async (
                activeStore: UndoBlobStore,
                unpins?: Array<() => void>
              ): Promise<void> => {
                const hashesToPin: string[] = [];
                if (priorBytes && priorBytes.byteLength > 0) {
                  hashesToPin.push(await activeStore.writeUndoBlob(priorBytes));
                }
                hashesToPin.push(await activeStore.writeUndoBlob(args.fileBytes!));
                const unpin = unpins
                  ? () => {
                      while (unpins.length > 0) unpins.pop()!();
                    }
                  : pinUndoBlobHashes(
                      existingRow.user_id,
                      projectId,
                      hashesToPin
                    );
                this.txPostCommit.getStore()?.push(async () => {
                  unpin();
                });
                this.txRollback.getStore()?.push(async () => {
                  unpin();
                });
              };
              if (inTransaction()) {
                // Never acquire `withUndoBlobProjectLock` inside an open DB tx (AB-BA deadlock).
                const unpins: Array<() => void> = [];
                await writeAndPin(
                  createPinningUndoBlobStore(
                    undoBlobStore,
                    existingRow.user_id,
                    projectId,
                    unpins
                  ),
                  unpins
                );
              } else {
                await withUndoBlobProjectLock(
                  existingRow.user_id,
                  projectId,
                  () => writeAndPin(undoBlobStore)
                );
              }
            }
            await workspace.write(targetPath, args.fileBytes!, contentType);
            this.txRollback.getStore()?.push(async () => {
              if (priorBytes !== null) {
                await workspace.write(targetPath, priorBytes, contentType);
              } else {
                await workspace.delete(targetPath);
              }
            });
          });
          nextHash = sha256HexBytes(args.fileBytes);
          nextSize = args.fileBytes.byteLength;
        }
        await db
          .update(assets)
          .set({
            revision: nextRevision,
            updated_at: updatedAt,
            ...(nextHash !== undefined && { content_hash: nextHash }),
            ...(nextSize !== undefined && { size: nextSize }),
            ...(nextMetadata !== existingRow.metadata && {
              metadata: nextMetadata
            })
          })
          .where(eq(assets.id, args.id));
        return args.nextDocument;
      }
      case "text-document": {
        if (preparedToken?.kind === "text-document") {
          const { metadata } = preparedToken;
          await db
            .update(assets)
            .set({
              revision: nextRevision,
              updated_at: updatedAt,
              content_hash: preparedToken.nextHash,
              metadata,
              size: preparedToken.nextSize
            })
            .where(eq(assets.id, args.id));
          return metadata && isRecord(args.nextDocument)
            ? { ...args.nextDocument, metadata }
            : args.nextDocument;
        }
        const [existingRow] = await db
          .select()
          .from(assets)
          .where(eq(assets.id, args.id))
          .limit(1);
        if (!existingRow) {
          throw new DocumentNotFoundError(
            `Text document asset "${args.id}" not found`
          );
        }
        if (!existingRow.workspace_path) {
          throw new DocumentValidationError(
            `Text document asset "${existingRow.id}" has no workspace_path`
          );
        }
        const projectId = answeredProjectId(
          existingRow.user_id,
          existingRow.project_id
        );
        const workspace = await this.resolveWorkspaceFor({
          kind: "text-document",
          userId: existingRow.user_id,
          projectId
        });
        if (!workspace) {
          throw new DocumentUnavailableError(
            `Workspace storage is unavailable for text document "${existingRow.id}"`
          );
        }
        const bytes =
          args.fileBytes ??
          utf8Encoder.encode(extractTextContent(args.nextDocument));
        const nextHash = sha256HexBytes(bytes);
        const targetPath = existingRow.workspace_path;
        const contentType = existingRow.content_type || "text/plain";
        let metadata: Record<string, unknown> | undefined;
        await this.withDocumentFileLock(
          "text-document",
          existingRow.id,
          async () => {
            const priorBytes = await workspace.read(targetPath);
            metadata = liveMarkdownMetadata(
              args.id, nextRevision, args.nextDocument,
              priorBytes === null ? undefined : utf8Decoder.decode(priorBytes)
            );
            await workspace.write(targetPath, bytes, contentType);
            this.txRollback.getStore()?.push(async () => {
              if (priorBytes !== null) {
                await workspace.write(targetPath, priorBytes, contentType);
              } else {
                await workspace.delete(targetPath);
              }
            });
          }
        );
        await db
          .update(assets)
          .set({
            revision: nextRevision,
            updated_at: updatedAt,
            content_hash: nextHash,
            metadata,
            size: bytes.byteLength
          })
          .where(eq(assets.id, args.id));
        return metadata && isRecord(args.nextDocument)
          ? { ...args.nextDocument, metadata }
          : args.nextDocument;
      }
    }
  }

  private async readDocumentFileHash(
    kind: LiveDocumentKind,
    id: string
  ): Promise<string | null> {
    const db = getPortableDb();
    switch (kind) {
      case "workflow": {
        const [row] = await db
          .select({ file_hash: workflows.file_hash })
          .from(workflows)
          .where(eq(workflows.id, id))
          .limit(1);
        return row?.file_hash ?? null;
      }
      case "timeline": {
        const [row] = await db
          .select({ file_hash: timelineSequences.file_hash })
          .from(timelineSequences)
          .where(eq(timelineSequences.id, id))
          .limit(1);
        return row?.file_hash ?? null;
      }
      case "script": {
        const [row] = await db
          .select({ file_hash: scripts.file_hash })
          .from(scripts)
          .where(eq(scripts.id, id))
          .limit(1);
        return row?.file_hash ?? null;
      }
      case "storyboard": {
        const [row] = await db
          .select({ file_hash: storyboards.file_hash })
          .from(storyboards)
          .where(eq(storyboards.id, id))
          .limit(1);
        return row?.file_hash ?? null;
      }
      case "image_document": {
        const [row] = await db
          .select({ file_hash: imageDocuments.file_hash })
          .from(imageDocuments)
          .where(eq(imageDocuments.id, id))
          .limit(1);
        return row?.file_hash ?? null;
      }
      case "application": {
        const [row] = await db
          .select({ file_hash: applications.file_hash })
          .from(applications)
          .where(eq(applications.id, id))
          .limit(1);
        return row?.file_hash ?? null;
      }
      case "jsscript": {
        const [row] = await db
          .select({ file_hash: jsScripts.file_hash })
          .from(jsScripts)
          .where(eq(jsScripts.id, id))
          .limit(1);
        return row?.file_hash ?? null;
      }
      case "model3d":
      case "text-document": {
        const [row] = await db
          .select({ content_hash: assets.content_hash })
          .from(assets)
          .where(eq(assets.id, id))
          .limit(1);
        return row?.content_hash ?? null;
      }
      case "game":
        return null;
    }
  }

  private recordActiveOwner(userId: string, projectId: string): void {
    const store = this.activeOwner.getStore();
    if (store) {
      store.userId = userId;
      store.projectId = projectId;
    }
  }

  private async updateDocumentFileHash(
    kind: LiveDocumentKind,
    id: string,
    fileHash: string,
    expectedRevision?: number,
    filePath?: string
  ): Promise<number> {
    const db = getPortableDb();
    switch (kind) {
      case "workflow": {
        const rows = await db
          .update(workflows)
          .set({ file_hash: fileHash })
          .where(
            expectedRevision !== undefined
              ? and(eq(workflows.id, id), eq(workflows.revision, expectedRevision))
              : eq(workflows.id, id)
          )
          .returning({ id: workflows.id });
        return rows.length;
      }
      case "timeline": {
        const rows = await db
          .update(timelineSequences)
          .set({ file_hash: fileHash })
          .where(
            expectedRevision !== undefined
              ? and(
                  eq(timelineSequences.id, id),
                  eq(timelineSequences.revision, expectedRevision)
                )
              : eq(timelineSequences.id, id)
          )
          .returning({ id: timelineSequences.id });
        return rows.length;
      }
      case "script": {
        const rows = await db
          .update(scripts)
          .set({ file_hash: fileHash })
          .where(
            expectedRevision !== undefined
              ? and(eq(scripts.id, id), eq(scripts.revision, expectedRevision))
              : eq(scripts.id, id)
          )
          .returning({ id: scripts.id });
        return rows.length;
      }
      case "storyboard": {
        const rows = await db
          .update(storyboards)
          .set({ file_hash: fileHash })
          .where(
            expectedRevision !== undefined
              ? and(
                  eq(storyboards.id, id),
                  eq(storyboards.revision, expectedRevision)
                )
              : eq(storyboards.id, id)
          )
          .returning({ id: storyboards.id });
        return rows.length;
      }
      case "image_document": {
        const rows = await db
          .update(imageDocuments)
          .set({
            file_hash: fileHash,
            ...(filePath !== undefined && { file_path: filePath })
          })
          .where(
            expectedRevision !== undefined
              ? and(
                  eq(imageDocuments.id, id),
                  eq(imageDocuments.revision, expectedRevision)
                )
              : eq(imageDocuments.id, id)
          )
          .returning({ id: imageDocuments.id });
        return rows.length;
      }
      case "application": {
        const rows = await db
          .update(applications)
          .set({ file_hash: fileHash })
          .where(
            expectedRevision !== undefined
              ? and(
                  eq(applications.id, id),
                  eq(applications.revision, expectedRevision)
                )
              : eq(applications.id, id)
          )
          .returning({ id: applications.id });
        return rows.length;
      }
      case "jsscript": {
        const rows = await db
          .update(jsScripts)
          .set({ file_hash: fileHash })
          .where(
            expectedRevision !== undefined
              ? and(eq(jsScripts.id, id), eq(jsScripts.revision, expectedRevision))
              : eq(jsScripts.id, id)
          )
          .returning({ id: jsScripts.id });
        return rows.length;
      }
      case "model3d":
      case "text-document": {
        const rows = await db
          .update(assets)
          .set({ content_hash: fileHash })
          .where(
            expectedRevision !== undefined
              ? and(eq(assets.id, id), eq(assets.revision, expectedRevision))
              : eq(assets.id, id)
          )
          .returning({ id: assets.id });
        return rows.length;
      }
      case "game":
        return 1;
    }
  }

  private async createDraftVersionRow(
    row: LiveDocumentRow,
    args: CommitCheckpointArgs
  ): Promise<string | undefined> {
    const saveType = args.saveType === "autosave" ? "autosave" : "manual";
    switch (row.kind) {
      case "workflow": {
        const wf = row.rawRow as Workflow;
        const version = await WorkflowVersion.nextVersion(wf.id);
        const created = await WorkflowVersion.create<WorkflowVersion>({
          id: createTimeOrderedUuid(),
          workflow_id: wf.id,
          user_id: wf.user_id,
          name: args.name ?? wf.name,
          description: wf.description ?? null,
          graph: wf.graph,
          version,
          save_type: args.saveType ?? "checkpoint",
          created_at: new Date(this.now()).toISOString()
        });
        return created.id;
      }
      case "timeline": {
        const seq = row.rawRow as TimelineSequence;
        const created = await TimelineSequenceVersion.snapshot(seq, {
          saveType,
          name: args.name ?? null
        });
        return created.id;
      }
      case "image_document": {
        const img = row.rawRow as ImageDocument;
        const created = await ImageDocumentVersion.snapshot(img, {
          saveType,
          name: args.name ?? null
        });
        return created.id;
      }
      case "jsscript": {
        const script = row.rawRow as JsScript;
        const created = await JsScriptVersion.snapshot(script, {
          saveType,
          name: args.name ?? null
        });
        return created.id;
      }
      case "text-document": {
        const content = args.materializedFileBytes
          ? utf8Decoder.decode(args.materializedFileBytes)
          : extractTextContent(row.document);
        const created = await TextDocumentVersion.snapshot({
          assetId: row.id,
          userId: row.userId,
          content,
          saveType,
          name: args.name ?? null
        });
        return created.id;
      }
      default:
        return undefined;
    }
  }

  private async pruneUndoEntries(
    kind: LiveDocumentKind,
    documentId: string
  ): Promise<number> {
    const db = getPortableDb();
    const maxEntries =
      kind === "image_document"
        ? SKETCH_DOCUMENT_UNDO_LIMIT
        : DEFAULT_DOCUMENT_UNDO_LIMIT;
    const applied = await db
      .select({
        id: documentUndoEntries.id,
        payload_bytes: documentUndoEntries.payload_bytes
      })
      .from(documentUndoEntries)
      .where(
        and(
          eq(documentUndoEntries.kind, kind),
          eq(documentUndoEntries.document_id, documentId),
          eq(documentUndoEntries.state, "applied")
        )
      )
      .orderBy(asc(documentUndoEntries.seq));

    const toDelete: string[] = [];
    let startIdx = 0;
    while (applied.length - startIdx > maxEntries && applied.length - startIdx > 1) {
      toDelete.push(applied[startIdx].id);
      startIdx += 1;
    }
    let totalBytes = 0;
    for (let i = startIdx; i < applied.length; i += 1) {
      totalBytes += applied[i].payload_bytes;
    }
    while (totalBytes > this.undoByteBudget && applied.length - startIdx > 1) {
      totalBytes -= applied[startIdx].payload_bytes;
      toDelete.push(applied[startIdx].id);
      startIdx += 1;
    }

    if (toDelete.length > 0) {
      await db
        .delete(documentUndoEntries)
        .where(inArray(documentUndoEntries.id, toDelete));
    }
    return toDelete.length;
  }

  private async pruneRevisionDeltas(
    kind: LiveDocumentKind,
    documentId: string
  ): Promise<void> {
    const db = getPortableDb();
    const rows = await db
      .select({ revision: documentRevisionDeltas.revision })
      .from(documentRevisionDeltas)
      .where(
        and(
          eq(documentRevisionDeltas.kind, kind),
          eq(documentRevisionDeltas.document_id, documentId)
        )
      )
      .orderBy(desc(documentRevisionDeltas.revision));

    if (rows.length <= this.deltaLogLimit) {
      return;
    }
    const excessRevs = rows
      .slice(this.deltaLogLimit)
      .map((row) => row.revision);
    if (excessRevs.length > 0) {
      await db
        .delete(documentRevisionDeltas)
        .where(
          and(
            eq(documentRevisionDeltas.kind, kind),
            eq(documentRevisionDeltas.document_id, documentId),
            inArray(documentRevisionDeltas.revision, excessRevs)
          )
        );
    }
  }

  private async pruneMutations(
    kind: LiveDocumentKind,
    documentId: string
  ): Promise<void> {
    const db = getPortableDb();
    const liveRows = await db
      .select({ id: documentMutations.id })
      .from(documentMutations)
      .where(
        and(
          eq(documentMutations.kind, kind),
          eq(documentMutations.document_id, documentId),
          or(
            isNotNull(documentMutations.request_hash),
            isNotNull(documentMutations.outcome_json)
          )
        )
      )
      .orderBy(desc(documentMutations.created_at), desc(documentMutations.id));

    if (liveRows.length > this.mutationRecordLimit) {
      const excessIds = liveRows
        .slice(this.mutationRecordLimit)
        .map((row) => row.id);
      if (excessIds.length > 0) {
        await db
          .delete(documentMutations)
          .where(inArray(documentMutations.id, excessIds));
      }
    }

    const legacyRows = await db
      .select({ id: documentMutations.id })
      .from(documentMutations)
      .where(
        and(
          eq(documentMutations.kind, kind),
          eq(documentMutations.document_id, documentId),
          isNull(documentMutations.request_hash),
          isNull(documentMutations.outcome_json)
        )
      )
      .orderBy(desc(documentMutations.created_at), desc(documentMutations.id));

    if (legacyRows.length > 32) {
      const excessLegacyIds = legacyRows.slice(32).map((row) => row.id);
      if (excessLegacyIds.length > 0) {
        await db
          .delete(documentMutations)
          .where(inArray(documentMutations.id, excessLegacyIds));
      }
    }
  }
}

// ── Host Security, Trigger, and ResourceChangeBus Hooks ─────────────────────

async function lockLiveDocumentRow(
  kind: LiveDocumentKind,
  id: string
): Promise<void> {
  const refKind = toRefDocumentKind(kind);
  if (refKind !== null) {
    await modelsLockDocumentRow(refKind, id);
    return;
  }
  if (getDbType() !== "postgres") {
    return;
  }
  const db = getPortableDb();
  if (kind === "game") {
    await forUpdate(db.select({ id: games.id }).from(games).where(eq(games.id, id)));
  } else {
    await forUpdate(db.select({ id: assets.id }).from(assets).where(eq(assets.id, id)));
  }
}

function buildAttachContentForKind(
  kind: LiveDocumentKind,
  row: LiveDocumentRow,
  nextDocument: unknown,
  nextDocumentJson: string
): DocumentContent {
  if (kind === "workflow") {
    return extractWorkflowRowUpdate(nextDocument, nextDocumentJson)
      .graph as DocumentContent;
  }
  if (kind === "timeline") {
    return extractTimelineRowUpdate(nextDocument, nextDocumentJson)
      .documentJson as DocumentContent;
  }
  if (kind === "script") {
    return extractScriptRowUpdate(nextDocument, nextDocumentJson)
      .documentJson as DocumentContent;
  }
  if (kind === "storyboard") {
    return extractStoryboardRowUpdate(nextDocument, nextDocumentJson)
      .documentJson as DocumentContent;
  }
  if (kind === "image_document") {
    const img = row.rawRow as ImageDocument | undefined;
    return {
      document: (isRecord(nextDocument)
        ? nextDocument
        : parseJsonSafe(nextDocumentJson, {})) as DocumentContent,
      thumbnail_asset_id: img?.thumbnail_asset_id ?? null
    } as DocumentContent;
  }
  return nextDocumentJson as DocumentContent;
}

export interface CreateServerWorkspaceDocumentBackendOptions
  extends DrizzleDocumentPersistenceOptions {
  /** Injectable C++20 N-API/WASM evaluator (wired to `@nodetool-ai/document-cores`). */
  readonly evaluator?: DocumentCoreEvaluator;
  /** Optional DI registry for Stage-A patch reducers. */
  readonly reducers?: DocumentPatchReducerRegistry;
  /** Override `ResourceChangeBus` instance (defaults to process-wide `resourceChangeBus`). */
  readonly bus?: ResourceChangeBus;
  /** Override `workflowSaved` hook (defaults to `syncTriggerRegistrations`). */
  readonly workflowSaved?: SaveHost["workflowSaved"];
  /** Optional extra hook overrides for tests. */
  readonly hooks?: Partial<WorkspaceDocumentSecurityHooks>;
}

/**
 * Construct a `WorkspaceDocumentBackend` wired with `DrizzleDocumentPersistence`,
 * SQLite/Postgres row + access-epoch locking, `checkSaveAttach` / `publishSave`,
 * `TriggerService` (`syncTriggerRegistrations`), and `ResourceChangeBus` delta
 * + `ui_hint` broadcasting.
 */
const suppressGlobalAutoGc = new AsyncLocalStorage<boolean>();

const activePersistenceInstances = new Set<DrizzleDocumentPersistence>();
const activePersistenceCleanup = new Map<DrizzleDocumentPersistence, () => void>();

/** Unregister a persistence instance's listeners and remove it from active tracking. */
function disposePersistenceInstance(persistence: DrizzleDocumentPersistence): void {
  const cleanup = activePersistenceCleanup.get(persistence);
  activePersistenceCleanup.delete(persistence);
  activePersistenceInstances.delete(persistence);
  cleanup?.();
}

/** Flush all pending debounced dirty-document file materializations across active server backends. */
export async function flushPendingDocumentMaterializations(): Promise<void> {
  await Promise.allSettled(
    [...activePersistenceInstances].map((instance) =>
      instance.flushPendingMaterializations()
    )
  );
}

export function createServerWorkspaceDocumentBackend(
  options: CreateServerWorkspaceDocumentBackendOptions = {}
): WorkspaceDocumentBackend & { dispose(): void } {
  const persistence = new DrizzleDocumentPersistence({
    ...options,
    folderLockOps: options.folderLockOps ?? documentSaveHost.folderLockOps
  });
  activePersistenceInstances.add(persistence);
  const removeHistoryListener = addLiveHistoryRemovedListener((info) => {
    if (suppressGlobalAutoGc.getStore() === true) {
      return;
    }
    if (info.userId && info.projectId) {
      void persistence
        .runUndoBlobGc(info.userId, info.projectId)
        .catch((error) => {
          log.warn("Undo blob GC failed after history removal", {
            kind: info.kind,
            error: error instanceof Error ? error.message : String(error)
          });
        });
    }
  });
  const removeUndoHook = addUndoEntriesRemovedHook((event) => {
    void (async () => {
      const projectIds = new Set<string>();
      for (const item of event.removed) {
        if (item.projectId) {
          projectIds.add(item.projectId);
          continue;
        }
        try {
          const liveKind = normalizeLiveDocumentKind(item.kind);
          const row = await persistence.loadRow(liveKind, item.documentId);
          if (row?.projectId) {
            projectIds.add(row.projectId);
          } else {
            log.warn(
              "Skipping undo blob GC for deleted document without projectId",
              {
                userId: event.userId,
                kind: item.kind,
                documentId: item.documentId
              }
            );
          }
        } catch {
          log.warn(
            "Skipping undo blob GC for unavailable document without projectId",
            {
              userId: event.userId,
              kind: item.kind,
              documentId: item.documentId
            }
          );
        }
      }
      for (const projectId of projectIds) {
        await persistence
          .runUndoBlobGc(event.userId, projectId)
          .catch((error) => {
            log.warn("Undo blob GC failed after asset-reference pruning", {
              userId: event.userId,
              projectId,
              error: error instanceof Error ? error.message : String(error)
            });
          });
      }
    })();
  });
  activePersistenceCleanup.set(persistence, () => {
    removeHistoryListener();
    removeUndoHook();
  });
  const bus = options.bus ?? resourceChangeBus;

  const publishLiveChange = async (event: DocumentChangeEvent): Promise<void> => {
    const meta = persistence.consumeBroadcastMeta(event.kind, event.id);
    const loaded = meta ? null : await persistence.loadRow(event.kind, event.id);
    const ownerUserId = meta?.ownerUserId ?? loaded?.userId ?? null;
    const projectId = meta?.projectId ?? loaded?.projectId;
    const updatedAt = meta?.updatedAt ?? loaded?.updatedAt;
    const schemaVersion = meta?.schemaVersion ?? loaded?.schemaVersion;

    const resource: Record<string, unknown> = { id: event.id };
    if (projectId) {
      resource["project_id"] = projectId;
    }
    if (updatedAt) {
      resource["updated_at"] = updatedAt;
    }
    const payload: ResourceChange = {
      resource_type: daemonKindToResourceType(event.kind),
      event: "updated",
      resource,
      owner_user_id: ownerUserId,
      revision: event.revision,
      base_revision: event.baseRevision,
      ...(event.mutationId !== undefined && { mutation_id: event.mutationId }),
      ...(event.transitionType !== undefined && {
        transition_type: event.transitionType
      }),
      ...(event.writerInstance !== undefined &&
        event.writerInstance.length > 0 && {
          writer_instance: event.writerInstance
        }),
      ...(schemaVersion !== undefined && { schema_version: schemaVersion }),
      ...(event.delta !== undefined &&
        !event.deltaOmitted && {
          delta: event.delta as Record<string, unknown>
        }),
      ...(event.deltaOmitted && { delta_omitted: true }),
      ...(event.history !== undefined && { history: event.history })
    };
    bus.publish(payload);
  };

  const publishLiveUiHint = async (event: DocumentUiHintEvent): Promise<void> => {
    const loaded = await persistence.loadRow(event.kind, event.id);
    const resource: Record<string, unknown> = { id: event.id };
    if (loaded?.projectId) {
      resource["project_id"] = loaded.projectId;
    }
    const payload: ResourceChange = {
      resource_type: daemonKindToResourceType(event.kind),
      event: "ui_hint",
      resource,
      owner_user_id: loaded?.userId ?? null,
      ...(event.writerInstance !== undefined &&
        event.writerInstance.length > 0 && {
          writer_instance: event.writerInstance
        }),
      ui_hint: {
        hintType: event.hintType,
        payload: { ...event.payload }
      }
    };
    bus.publish(payload);
  };

  const hooks: WorkspaceDocumentSecurityHooks = {
    lockDocumentRow: lockLiveDocumentRow,
    lockAccessEpochs: async (keys) => {
      await lockAccessEpochs(keys);
    },
    checkSaveAttach: async ({ kind, row, userId, nextDocument, nextDocumentJson }) => {
      const refKind = toRefDocumentKind(kind);
      if (refKind === null || row.rawRow === undefined) {
        return { toAdmit: [] };
      }
      const rawRowWithOwner = row.rawRow as { id: string; user_id: string };
      const before = currentContent(refKind, rawRowWithOwner);
      const nextContent = buildAttachContentForKind(
        kind,
        row,
        nextDocument,
        nextDocumentJson
      );
      try {
        return await refsCheckSaveAttach(
          refKind,
          { id: row.id, user_id: row.userId, before },
          userId,
          nextContent
        );
      } catch (error) {
        if (isDocumentSaveRefusal(error) && error.code === ApiErrorCode.FILE_NOT_READABLE) {
          throw new DocumentForbiddenError(error.message, {
            details: { apiCode: ApiErrorCode.FILE_NOT_READABLE },
            cause: error
          });
        }
        throw error;
      }
    },
    publishSave: async ({ kind, row, refs }) => {
      const refKind = toRefDocumentKind(kind);
      if (refKind === null || row.rawRow === undefined) {
        return;
      }
      const rawRowWithOwner = row.rawRow as { id: string; user_id: string };
      await refsPublishSave(refKind, rawRowWithOwner, [], refs);
    },
    publishChangeEvent: publishLiveChange,
    publishUiHint: publishLiveUiHint,
    ...options.hooks
  };

  const saveHost: SaveHost = {
    ...documentSaveHost,
    workflowSaved: options.workflowSaved ?? syncTriggerRegistrations
  };

  const evaluator =
    options.evaluator ??
    defaultServerDocumentCoreEvaluator ??
    getDefaultNativeDocumentCoreEvaluator();

  const saveLegacy = async <K extends RefDocumentKind>(
    req: SaveDocumentRequest<K>
  ): Promise<SaveDocumentResult<K>> => {
    const liveKind = normalizeLiveDocumentKind(req.kind);
    const beforeRow = await persistence.loadRow(liveKind, req.id);
    const result = await saveDocument({
      ...req,
      host: req.host ?? saveHost
    });
    if (!result.replayed) {
      const afterRow = await persistence.loadRow(liveKind, result.row.id);
      if (afterRow !== null) {
        const beforeRevision = beforeRow?.revision ?? Math.max(0, afterRow.revision - 1);
        const nextRevision = await persistence.recordLegacySaveRevision({
          kind: liveKind,
          id: afterRow.id,
          ownerUserId: afterRow.userId,
          beforeRevision,
          currentRevision: afterRow.revision,
          mutationId: req.mutationId,
          actorInstance: req.editingInstance ?? "",
          updatedAt: result.revision.updatedAt
        });
        if ("revision" in result.row) {
          (result.row as { revision: number }).revision = nextRevision;
        }
      }
    }
    return result;
  };

  const reducers =
    options.reducers ??
    createStageAPatchReducers({
      resolveUndoBlobStore: ({ userId, projectId }) =>
        persistence.resolveUndoBlobStoreFor(userId, projectId)
    });

  const backend = new WorkspaceDocumentBackend({
    persistence,
    evaluator,
    reducers,
    hooks,
    host: saveHost,
    saveLegacy
  }) as WorkspaceDocumentBackend & { dispose(): void };
  backend.dispose = () => {
    disposePersistenceInstance(persistence);
  };
  return backend;
}

// ── Daemon Connection with §6.5 Retire Upgrade Handoff ──────────────────────

export interface ConnectServerDocumentBackendOptions
  extends CreateServerWorkspaceDocumentBackendOptions {
  readonly database: string;
  readonly start?: boolean;
  readonly daemonArgs?: readonly string[];
  readonly daemonPath?: string;
  /** Optional custom connector for tests (defaults to `DaemonClient.connect`). */
  readonly connectClient?: (
    options: Omit<ConnectOptions, "identity"> & {
      readonly identity: ConnectOptions["identity"];
    }
  ) => Promise<DocumentDaemonClient>;
  /** Optional §6.5 retire trigger for tests (defaults to `requestRetire`). */
  readonly retireDaemon?: (database: string) => Promise<void>;
}

export interface ServerDocumentBackendHandle {
  readonly mode: "daemon" | "workspace_fallback";
  readonly client: DocumentDaemonClient | null;
  readonly daemonBackend: DaemonDocumentBackend | null;
  readonly workspaceBackend: WorkspaceDocumentBackend;
  readonly retired: boolean;
  close(): Promise<void>;
}

/**
 * Connect the dedicated `nodetool-server-documents` `DaemonDocumentBackend`
 * requiring `documents.live.v1` (+ companion capabilities) with §6.5 `retire`
 * upgrade handoff and whole-backend fallback to `WorkspaceDocumentBackend` (D2 §1).
 */
export async function connectServerDocumentBackend(
  options: ConnectServerDocumentBackendOptions
): Promise<ServerDocumentBackendHandle> {
  const workspaceBackend = createServerWorkspaceDocumentBackend(options);
  const connectClient =
    options.connectClient ??
    ((opts: ConnectOptions) => DaemonClient.connect(opts));
  const identity = {
    kind: "trusted" as const,
    name: "nodetool-server-documents"
  };

  const openClient = async (): Promise<DocumentDaemonClient> =>
    connectClient({
      database: options.database,
      identity,
      start: options.start ?? true,
      ...(options.daemonArgs !== undefined && {
        daemonArgs: [...options.daemonArgs]
      }),
      ...(options.daemonPath !== undefined && {
        daemonPath: options.daemonPath
      })
    });

  let initialClient: DocumentDaemonClient;
  try {
    initialClient = await openClient();
  } catch (error) {
    if (
      isRecord(error) &&
      (error["code"] === "missing_capability" || error["code"] === "unsupported")
    ) {
      log.warn(
        "Connected nodetool-daemon lacks documents.live.v1; falling back to WorkspaceDocumentBackend as a whole",
        { error: isString(error["message"]) ? error["message"] : String(error) }
      );
      return {
        mode: "workspace_fallback",
        client: null,
        daemonBackend: null,
        workspaceBackend,
        retired: false,
        async close() {
          workspaceBackend.dispose();
        }
      };
    }
    workspaceBackend.dispose();
    throw error;
  }

  let activeClient: DocumentDaemonClient = initialClient;
  let resolved: Awaited<
    ReturnType<typeof connectDaemonDocumentBackendWithFallback>
  >;
  try {
    resolved = await connectDaemonDocumentBackendWithFallback({
      client: initialClient,
      retireAndReconnect: async (staleClient) => {
        try {
          if (options.retireDaemon) {
            await options.retireDaemon(options.database);
          } else if (typeof staleClient.retire === "function") {
            await staleClient.retire("upgrade");
          } else {
            const endpoint = await endpointFor(
              dirname(options.database),
              basename(options.database)
            );
            await requestRetire(endpoint, SHIPPED_DAEMON_VERSION);
          }
        } finally {
          await staleClient.close?.().catch(() => undefined);
        }
        const nextClient = await openClient();
        activeClient = nextClient;
        return nextClient;
      },
      fallbackBackend: () => workspaceBackend
    });
  } catch (error) {
    await activeClient.close?.().catch(() => undefined);
    if (activeClient !== initialClient) {
      await initialClient.close?.().catch(() => undefined);
    }
    workspaceBackend.dispose();
    throw error;
  }

  if (resolved.mode === "workspace-fallback") {
    // Close both original and replacement clients if still open to prevent leaking sockets.
    await activeClient.close?.().catch(() => undefined);
    if (activeClient !== initialClient) {
      await initialClient.close?.().catch(() => undefined);
    }
    log.warn(
      "nodetool-daemon lacks required live document capabilities after upgrade check; falling back to WorkspaceDocumentBackend",
      {
        missingCapabilities: resolved.missingCapabilities,
        required: [...DOCUMENT_LIVE_REQUIRED_CAPABILITIES]
      }
    );
    return {
      mode: "workspace_fallback",
      client: null,
      daemonBackend: null,
      workspaceBackend,
      retired: resolved.retired,
      async close() {
        workspaceBackend.dispose();
      }
    };
  }

  return {
    mode: "daemon",
    client: resolved.client,
    daemonBackend: resolved.backend,
    workspaceBackend,
    retired: resolved.retired,
    async close() {
      try {
        await resolved.client.close?.();
      } finally {
        workspaceBackend.dispose();
      }
    }
  };
}

// ── Process-Wide R8 Resolver & Injectable Core Evaluator ────────────────────

let defaultNativeDocumentCoreEvaluator: NativeDocumentCoreEvaluator | null =
  null;
let defaultServerDocumentCoreEvaluator: DocumentCoreEvaluator | undefined;
let defaultServerWorkspaceDocumentBackend:
  | (WorkspaceDocumentBackend & { dispose(): void })
  | null = null;
let ownedInstalledWorkspaceBackend:
  | (WorkspaceDocumentBackend & { dispose(): void })
  | null = null;

/** Return the count of currently registered server persistence instances. */
export function getActiveDocumentPersistenceCount(): number {
  return activePersistenceInstances.size;
}

function getDefaultNativeDocumentCoreEvaluator(): NativeDocumentCoreEvaluator {
  defaultNativeDocumentCoreEvaluator ??= createNativeDocumentCoreEvaluator();
  return defaultNativeDocumentCoreEvaluator;
}

/**
 * Register (or clear) the process-wide `DocumentCoreEvaluator` override.
 * When unset, `createServerWorkspaceDocumentBackend` and
 * `getServerDocumentBackend` default to `createNativeDocumentCoreEvaluator()`
 * (`@nodetool-ai/document-cores` C++20 N-API addon with WASM fallback).
 * Resets the lazily constructed default `WorkspaceDocumentBackend`.
 */
export function setServerDocumentCoreEvaluator(
  evaluator: DocumentCoreEvaluator | undefined
): void {
  defaultServerDocumentCoreEvaluator = evaluator;
  defaultServerWorkspaceDocumentBackend?.dispose();
  defaultServerWorkspaceDocumentBackend = null;
}

/** Return the active default `DocumentCoreEvaluator` (override or native C++20 core). */
export function getServerDocumentCoreEvaluator(): DocumentCoreEvaluator {
  return (
    defaultServerDocumentCoreEvaluator ??
    getDefaultNativeDocumentCoreEvaluator()
  );
}

export interface InstallServerDocumentBackendResolverOptions {
  readonly usingDaemonDb: () => boolean;
  readonly daemonBackend: DaemonDocumentBackend | null;
  readonly workspaceBackend?: WorkspaceDocumentBackend;
  readonly daemonDisabled?: () => boolean;
  readonly enforceAuth?: () => boolean;
  readonly isMultiTenant?: () => boolean;
  readonly authProvider?: () => string | undefined;
}

/**
 * Install the process-wide `DocumentBackend` resolver enforcing rule R8:
 * `DaemonDocumentBackend` is selected ONLY when the daemon backend is active,
 * `userId === LOCAL_DAEMON_OWNER_ID` (`"1"`), and `documents.live.v1` connected;
 * every other caller resolves to `WorkspaceDocumentBackend`.
 */
export function installServerDocumentBackendResolver(
  args: InstallServerDocumentBackendResolverOptions
): void {
  const createdInternally = args.workspaceBackend === undefined;
  const workspaceBackend =
    args.workspaceBackend ??
    createServerWorkspaceDocumentBackend({
      evaluator: getServerDocumentCoreEvaluator()
    });
  if (ownedInstalledWorkspaceBackend !== null) {
    ownedInstalledWorkspaceBackend.dispose();
    ownedInstalledWorkspaceBackend = null;
  }
  if (createdInternally) {
    ownedInstalledWorkspaceBackend =
      workspaceBackend as WorkspaceDocumentBackend & { dispose(): void };
  }
  setDocumentBackendResolver((userId) => {
    const useDaemon =
      args.daemonBackend !== null &&
      shouldUseDaemonDocumentBackend({
        databaseBackend: args.usingDaemonDb() ? "daemon" : "sqlite",
        userId,
        daemonDisabled: args.daemonDisabled?.(),
        enforceAuth: args.enforceAuth?.(),
        isMultiTenant: args.isMultiTenant?.(),
        authProvider: args.authProvider?.()
      });
    return useDaemon && args.daemonBackend !== null
      ? args.daemonBackend
      : workspaceBackend;
  });
  setDocumentBackendPortResolver((userId) => resolveDocumentBackend(userId));
}

/**
 * Resolve the active `DocumentBackend` for `userId` (rule R8).
 *
 * Uses the installed process-wide resolver when present; otherwise lazily
 * creates the default Drizzle-backed `WorkspaceDocumentBackend` wired to the
 * active `DocumentCoreEvaluator` (defaulting to `@nodetool-ai/document-cores`
 * N-API/WASM).
 */
export function getServerDocumentBackend(userId: string): DocumentBackend {
  if (hasDocumentBackendResolver()) {
    return resolveDocumentBackend(userId);
  }
  defaultServerWorkspaceDocumentBackend ??= createServerWorkspaceDocumentBackend({
    evaluator: getServerDocumentCoreEvaluator()
  });
  return defaultServerWorkspaceDocumentBackend;
}

/** Clear both the process-wide `DocumentBackend` resolver and the agent port resolver (shutdown/tests). */
export function clearServerDocumentBackendResolver(): void {
  clearDocumentBackendResolver();
  setDocumentBackendPortResolver(null);
  if (ownedInstalledWorkspaceBackend !== null) {
    ownedInstalledWorkspaceBackend.dispose();
    ownedInstalledWorkspaceBackend = null;
  }
}

/** Reset lazy default workspace backend, active persistence listeners, and evaluator overrides (for tests). */
export function resetServerDocumentBackendDefaults(): void {
  for (const instance of [...activePersistenceInstances]) {
    disposePersistenceInstance(instance);
  }
  activePersistenceInstances.clear();
  activePersistenceCleanup.clear();
  ownedInstalledWorkspaceBackend = null;
  defaultServerWorkspaceDocumentBackend = null;
  defaultServerDocumentCoreEvaluator = undefined;
  defaultNativeDocumentCoreEvaluator = null;
}

// ── Typed Error Mapping (tRPC & HTTP) ───────────────────────────────────────

export function rethrowDocumentBackendTrpcError(error: unknown): never {
  if (!(error instanceof DocumentBackendError)) {
    throw error;
  }
  const data = {
    ...(error.conflictCode !== undefined && {
      conflictCode: error.conflictCode
    }),
    ...(error.currentRevision !== undefined && {
      currentRevision: error.currentRevision
    }),
    ...(error.currentUpdatedAt !== undefined && {
      currentUpdatedAt: error.currentUpdatedAt
    }),
    ...(error.failedIndex !== undefined && {
      failedIndex: error.failedIndex
    }),
    ...(error.details !== undefined && {
      details: error.details as Record<string, unknown>
    })
  };
  if (error instanceof DocumentPayloadTooLargeError) {
    throwApiError(
      ApiErrorCode.INVALID_INPUT,
      error.message,
      "PAYLOAD_TOO_LARGE",
      data
    );
  }
  if (error instanceof DocumentConflictError) {
    throwApiError(ApiErrorCode.ALREADY_EXISTS, error.message, "CONFLICT", data);
  }
  if (error instanceof DocumentNotFoundError) {
    throwApiError(ApiErrorCode.NOT_FOUND, error.message, "NOT_FOUND", data);
  }
  if (error instanceof DocumentValidationError) {
    throwApiError(
      ApiErrorCode.INVALID_INPUT,
      error.message,
      "BAD_REQUEST",
      data
    );
  }
  if (error instanceof DocumentForbiddenError) {
    throwApiError(ApiErrorCode.FORBIDDEN, error.message, "FORBIDDEN", data);
  }
  if (error instanceof DocumentUnsupportedError) {
    throwApiError(ApiErrorCode.FORBIDDEN, error.message, "FORBIDDEN", data);
  }
  if (error instanceof DocumentUnavailableError) {
    throwApiError(
      ApiErrorCode.SERVICE_UNAVAILABLE,
      error.message,
      "PRECONDITION_FAILED",
      data
    );
  }
  throw error;
}

export function documentBackendErrorToHttpResponse(
  error: unknown
): Response | null {
  if (!(error instanceof DocumentBackendError)) {
    return null;
  }
  const code =
    error instanceof DocumentPayloadTooLargeError ||
    error instanceof DocumentValidationError
      ? ApiErrorCode.INVALID_INPUT
      : error instanceof DocumentConflictError
        ? ApiErrorCode.ALREADY_EXISTS
        : error instanceof DocumentNotFoundError
          ? ApiErrorCode.NOT_FOUND
          : error instanceof DocumentForbiddenError ||
              error instanceof DocumentUnsupportedError
            ? ApiErrorCode.FORBIDDEN
            : ApiErrorCode.SERVICE_UNAVAILABLE;

  const body: Record<string, unknown> = {
    ...apiError(code, error.message),
    ...(error.conflictCode !== undefined && { conflictCode: error.conflictCode }),
    ...(error.currentRevision !== undefined && {
      currentRevision: error.currentRevision
    }),
    ...(error.currentUpdatedAt !== undefined && {
      currentUpdatedAt: error.currentUpdatedAt
    }),
    ...(error.failedIndex !== undefined && { failedIndex: error.failedIndex }),
    ...(error.details !== undefined && { details: error.details })
  };

  return new Response(JSON.stringify(body), {
    status: error.status,
    headers: { "content-type": "application/json" }
  });
}

export {
  DaemonCapability,
  LOCAL_DAEMON_OWNER_ID,
  createNativeDocumentCoreEvaluator,
  type NativeDocumentCoreEvaluator,
  type NativeDocumentCoreEvaluatorOptions
};
