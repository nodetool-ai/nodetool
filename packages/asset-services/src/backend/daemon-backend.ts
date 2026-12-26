/**
 * `DaemonAssetBackend` — implements the full `AssetBackend` contract against
 * `nodetool-daemon` (`assets.unified.v1`, D1/D3/D4/D6/Q3).
 *
 * Used on single-user local installs where `nodetool-daemon` owns SQLite and
 * project folders. Enforces deterministic Q3 capability gating (`assets.unified.v1`
 * and required asset/generic capabilities) so older daemons never degrade into
 * silent partial routing splits.
 */
import { randomBytes } from "node:crypto";
import { readFile, unlink } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  DaemonCapability,
  DaemonClient,
  LOCAL_USER_ID,
  encodeSqlParams,
  type CallOptions,
  type CallResult,
  type ConnectOptions,
  type RowsWriteFileOp,
  type SubscribeOptions,
  type Subscription,
  type Welcome,
  type WriteEvent
} from "@nodetool-ai/daemon-client";
import { Asset, createTimeOrderedUuid } from "@nodetool-ai/models";
import {
  directoryFolderId,
  isBoolean,
  isNumber,
  isRecord,
  isString,
  isSystemEntityMetadata,
  listsByDirectory,
  parentDirectory,
  parseProjectDirectoryId
} from "@nodetool-ai/protocol";
import {
  assetFileNameCandidates,
  normalizeAssetContentType,
  videoProxyFileNames
} from "../asset-paths.js";
import type { AssetReferenceHit } from "../asset-references.js";
import { PENDING_UPLOAD_METADATA_KEY } from "../project-asset-file.js";
import { thumbnailKey } from "../thumbnail.js";
import { createDaemonTextDocumentBackend } from "./daemon-text-documents.js";
import {
  assertStrictAssetId,
  copyFileToSafeStagingFile,
  writeBytesToSafeStagingFile,
  writeStreamToSafeStagingFile
} from "./safe-staging.js";
import { pageAssetTree } from "./tree-pages.js";
import {
  AssetBackendError,
  AssetConflictError,
  AssetForbiddenError,
  AssetInUseError,
  AssetNotFoundError,
  AssetPayloadTooLargeError,
  AssetUnavailableError,
  AssetUnsupportedError,
  AssetValidationError,
  type AssetBackend,
  type AssetBytesSource,
  type CollectLinkedAssetsResult,
  type CommitStagedAssetInput,
  type CreateExternalAssetInput,
  type ListAssetsInput,
  type ListRecursiveAssetsInput,
  type RescanAssetsResult,
  type SaveAssetInput,
  type StageAssetInput,
  type StagedAssetHandle,
  type TextDocumentBackend,
  type UpdateAssetInput
} from "./types.js";

/** Required capabilities for `DaemonAssetBackend` (D3 / D4 / Q3). */
export const DAEMON_ASSET_BACKEND_CAPABILITIES = [
  DaemonCapability.rowsRead,
  DaemonCapability.changes,
  DaemonCapability.assetsWrite,
  DaemonCapability.assetsManage,
  DaemonCapability.assetsDiscard,
  DaemonCapability.assetsLocalPath,
  DaemonCapability.storeGeneric,
  DaemonCapability.assetsUnified
] as const;

/** Structural client interface satisfied by `@nodetool-ai/daemon-client`'s `DaemonClient`. */
export interface AssetDaemonClient {
  readonly welcome: Welcome;
  readonly capabilities: ReadonlySet<string>;
  call(
    method: string,
    params?: Record<string, unknown>,
    payload?: Uint8Array,
    options?: CallOptions
  ): Promise<CallResult>;
  subscribe?(options: SubscribeOptions): Promise<Subscription>;
  close?(): Promise<void>;
}

export interface DaemonAssetBackendOptions {
  /** Single local user id served by this daemon connection (defaults to `LOCAL_USER_ID` = `"1"`). */
  readonly ownerUserId?: string;
  /**
   * Optional host policy validator for local external file paths (such as
   * `resolveLocalPath` in `packages/websocket`).
   */
  readonly validateExternalPath?: (path: string) => Promise<string>;
}

export interface CreateDaemonAssetBackendConnectionOptions
  extends Omit<ConnectOptions, "identity">,
    DaemonAssetBackendOptions {
  /** Dedicated trusted daemon identity (defaults to `{ kind: "trusted", name: "nodetool-server-assets" }`). */
  readonly identity?: ConnectOptions["identity"];
}

export interface DaemonAssetBackendConnection {
  readonly backend: DaemonAssetBackend;
  readonly client: DaemonClient;
  close(): Promise<void>;
}

interface StagedHandleMeta {
  readonly stagingPath: string | null;
  readonly replaceAssetId?: string;
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const utf8Encoder = new TextEncoder();

/** Media content types indexed exclusively by daemon `assets.rescan` (`CARBON-ASSET-TS-6`). */
const INDEXED_MEDIA_CONTENT_TYPE = /^(image|video|audio|model)\//;

const adoptQueues = new Map<string, Promise<unknown>>();

function withAdoptLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = adoptQueues.get(key) ?? Promise.resolve();
  const next = previous.then(task, task);
  const settled = next.catch(() => undefined);
  adoptQueues.set(key, settled);
  void settled.then(() => {
    if (adoptQueues.get(key) === settled) {
      adoptQueues.delete(key);
    }
  });
  return next;
}

function stripPendingUploadMeta(
  metadata: Record<string, unknown> | null | undefined
): Record<string, unknown> | null | undefined {
  if (!metadata || !(PENDING_UPLOAD_METADATA_KEY in metadata)) {
    return metadata;
  }
  const cleaned: Record<string, unknown> = { ...metadata };
  delete cleaned[PENDING_UPLOAD_METADATA_KEY];
  return cleaned;
}

function defined<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

type DaemonReplyBody =
  | Record<string, unknown>
  | unknown[]
  | string
  | number
  | boolean
  | null
  | undefined;

const ASSET_REFERENCE_SOURCE_KINDS: ReadonlySet<string> = new Set([
  "storyboard",
  "script",
  "timeline",
  "timeline_version",
  "sketch",
  "sketch_version",
  "js_script",
  "js_script_version",
  "application",
  "application_version",
  "workflow",
  "workflow_version",
  "text_document_version",
  "markdown_file",
  "entity",
  "game",
  "draft",
  "saved_document",
  "document_undo_entry"
]);

function isAssetReferenceSourceKind(
  value: string
): value is AssetReferenceHit["kind"] {
  return ASSET_REFERENCE_SOURCE_KINDS.has(value);
}

function errnoCode(cause: unknown): string | undefined {
  return isRecord(cause) && isString(cause["code"]) ? cause["code"] : undefined;
}

function extractWelcomeOwner(welcome: Welcome | undefined): string | undefined {
  if (!isRecord(welcome)) {
    return undefined;
  }
  if (isString(welcome["owner"]) && welcome["owner"].length > 0) {
    return welcome["owner"];
  }
  if (isString(welcome["userId"]) && welcome["userId"].length > 0) {
    return welcome["userId"];
  }
  return undefined;
}

function replyBody(reply: CallResult): DaemonReplyBody {
  if (reply.payload && reply.payload.byteLength > 0) {
    // SAFETY: JSON.parse of a daemon UTF-8 payload returns a JSON value covered by DaemonReplyBody.
    return JSON.parse(utf8Decoder.decode(reply.payload)) as DaemonReplyBody;
  }
  const raw = reply.result;
  if (
    raw === null ||
    raw === undefined ||
    isRecord(raw) ||
    Array.isArray(raw) ||
    isString(raw) ||
    isNumber(raw) ||
    isBoolean(raw)
  ) {
    return raw;
  }
  return undefined;
}

function answeredProject(userId: string, projectId: string): string {
  if (!projectId || projectId === "default") {
    return `personal:${userId}`;
  }
  return projectId;
}

function homeFolderAsset(userId: string, projectId?: string): Asset {
  return new Asset({
    id: userId,
    user_id: userId,
    parent_id: "",
    name: "Home",
    content_type: "folder",
    project_id: projectId ?? "default",
    size: null,
    duration: null,
    metadata: null,
    created_at: "",
    updated_at: ""
  });
}

function toAsset(raw: DaemonReplyBody, ownerUserId: string): Asset {
  if (!isRecord(raw) || !isString(raw["id"])) {
    throw new AssetUnavailableError("The daemon answered no asset row");
  }
  const normalized: Record<string, unknown> = { ...raw };
  if (isString(normalized["metadata"])) {
    try {
      const parsed: unknown = JSON.parse(normalized["metadata"]);
      normalized["metadata"] = isRecord(parsed) ? parsed : null;
    } catch {
      normalized["metadata"] = null;
    }
  }
  const rawUserId = normalized["user_id"];
  if (isString(rawUserId) && rawUserId.length > 0 && rawUserId !== ownerUserId) {
    throw new AssetForbiddenError(
      `Daemon returned an asset row belonging to user "${rawUserId}" instead of local owner "${ownerUserId}"`
    );
  }
  normalized["user_id"] = ownerUserId;
  const uid = ownerUserId;
  const rawProject = isString(normalized["project_id"])
    ? normalized["project_id"]
    : "default";
  const projectId = answeredProject(uid, rawProject);
  normalized["project_id"] = projectId;
  const wsPath = isString(normalized["workspace_path"])
    ? normalized["workspace_path"]
    : "";
  if (wsPath && listsByDirectory(projectId)) {
    normalized["parent_id"] = directoryFolderId(
      uid,
      projectId,
      parentDirectory(wsPath)
    );
  }
  return new Asset(normalized);
}

function optionalPayloadRecord(reply: CallResult): Record<string, unknown> | null {
  if (!reply.payload || reply.payload.byteLength === 0) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(utf8Decoder.decode(reply.payload));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function advertisedCapabilitiesOf(
  client: Pick<AssetDaemonClient, "capabilities" | "welcome">
): ReadonlySet<string> {
  if (client.capabilities && client.capabilities.size > 0) {
    return client.capabilities;
  }
  const list = client.welcome?.capabilities;
  return new Set(Array.isArray(list) ? list : []);
}

/**
 * Enforce Q3 deterministic capability gating: verify the connected daemon
 * advertises `assets.unified.v1` and all required asset/generic capabilities.
 */
export function assertDaemonAssetCapabilities(
  client: Pick<AssetDaemonClient, "capabilities" | "welcome">
): void {
  const advertised = advertisedCapabilitiesOf(client);
  const missing = DAEMON_ASSET_BACKEND_CAPABILITIES.filter(
    (cap) => !advertised.has(cap)
  );
  if (missing.length > 0) {
    throw new AssetUnsupportedError(
      `nodetool-daemon is missing required unified asset capabilities: ${missing.join(", ")}`,
      { missingCapabilities: missing }
    );
  }
}

function parseReferenceHits(
  details: Record<string, unknown> | undefined,
  message: string,
  assetId?: string
): AssetReferenceHit[] {
  const rawRefs = details?.["references"];
  if (Array.isArray(rawRefs)) {
    const parsed: AssetReferenceHit[] = [];
    for (const item of rawRefs) {
      if (
        isRecord(item) &&
        isString(item["kind"]) &&
        isString(item["sourceId"])
      ) {
        const ids = Array.isArray(item["assetIds"])
          ? item["assetIds"].filter(isString)
          : assetId
            ? [assetId]
            : [];
        parsed.push({
          kind: isAssetReferenceSourceKind(item["kind"])
            ? item["kind"]
            : "saved_document",
          sourceId: item["sourceId"],
          sourceName: isString(item["sourceName"]) ? item["sourceName"] : null,
          assetIds: ids
        });
      }
    }
    if (parsed.length > 0) {
      return parsed;
    }
  }

  const lower = message.toLowerCase();
  const assetIds = assetId ? [assetId] : [];
  if (lower.includes("open draft")) {
    return [
      {
        kind: "draft",
        sourceId: "open-draft",
        sourceName: "Open draft",
        assetIds
      }
    ];
  }
  if (lower.includes("entity")) {
    return [
      {
        kind: "entity",
        sourceId: "entity",
        sourceName: "Entity",
        assetIds
      }
    ];
  }
  return [
    {
      kind: "saved_document",
      sourceId: "saved-document",
      sourceName: "Saved document",
      assetIds
    }
  ];
}

/** Map a daemon `WireError` / `DaemonError` to the typed `AssetBackendError` hierarchy. */
export function mapDaemonError(
  cause: unknown,
  context?: { assetId?: string }
): never {
  if (cause instanceof AssetBackendError) {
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
      : `Daemon request failed (${code})`;
  const details = isRecord(cause["details"])
    ? cause["details"]
    : isRecord(cause["data"])
      ? cause["data"]
      : undefined;
  const retryable = cause["retryable"] === true;

  switch (code) {
    case "in_use": {
      const reason =
        details?.["reason"] === "undo_history_only"
          ? ("undo_history_only" as const)
          : undefined;
      const rawDocuments = details?.["documents"];
      const documents = Array.isArray(rawDocuments)
        ? rawDocuments.filter(isRecord).flatMap((doc) => {
            const kind = doc["kind"];
            const id = doc["id"];
            if (!isString(kind) || !isString(id)) {
              return [];
            }
            return [
              {
                kind,
                id,
                name: isString(doc["name"]) ? doc["name"] : null,
                assetIds: Array.isArray(doc["assetIds"])
                  ? doc["assetIds"].filter(isString)
                  : context?.assetId
                    ? [context.assetId]
                    : []
              }
            ];
          })
        : undefined;
      throw new AssetInUseError(
        message,
        parseReferenceHits(details, message, context?.assetId),
        reason !== undefined || documents !== undefined
          ? { reason, documents }
          : undefined
      );
    }
    case "conflict":
    case "file_changed":
      throw new AssetConflictError(message, details);
    case "not_found":
      throw new AssetNotFoundError(message, details);
    case "too_large":
      throw new AssetPayloadTooLargeError(message, details);
    case "validation":
      if (message.includes("shipped style preset")) {
        throw new AssetForbiddenError(message, details);
      }
      if (message.includes("already exists")) {
        throw new AssetConflictError(message, details);
      }
      throw new AssetValidationError(message, details);
    case "grant_denied":
    case "unauthorized":
      throw new AssetForbiddenError(message, details);
    case "unsupported":
    case "missing_capability":
    case "incompatible":
    case "schema_too_new":
    case "schema_downgrade":
      throw new AssetUnsupportedError(message, details);
    case "offline":
    case "timeout":
      throw new AssetUnavailableError(message, {
        ...(details ?? {}),
        daemonCode: code,
        outcomeUnknown: true
      });
    case "unavailable":
    case "busy":
    case "shutting_down":
    case "closed":
    case "no_daemon":
    case "daemon_not_found":
    case "start_failed":
    case "writer_locked":
    case "server_owns":
    case "manifest_mismatch":
    case "other_database":
    case "wrong_database":
    case "endpoint_dir": {
      const outcomeUnknown = details?.["subject"] === "outcome_unknown";
      throw new AssetUnavailableError(message, {
        ...(details ?? {}),
        daemonCode: code,
        ...(outcomeUnknown && { outcomeUnknown: true })
      });
    }
    case "cancelled":
      throw cause;
    default:
      if (retryable) {
        throw new AssetUnavailableError(message, details);
      }
      throw cause;
  }
}

async function writeSourceToStagingFile(
  stagingPath: string,
  source: AssetBytesSource
): Promise<void> {
  if (source.kind === "bytes") {
    await writeBytesToSafeStagingFile(stagingPath, source.bytes);
    return;
  }
  if (source.kind === "file") {
    await copyFileToSafeStagingFile(source.localPath, stagingPath);
    return;
  }
  await writeStreamToSafeStagingFile(stagingPath, source.stream, source.signal);
}

function isUnknownOutcomeDaemonError(cause: unknown): boolean {
  if (
    cause instanceof AssetUnavailableError &&
    cause.details?.["outcomeUnknown"] === true
  ) {
    return true;
  }
  if (!isRecord(cause)) {
    return false;
  }
  const code = cause["code"];
  if (code === "offline" || code === "timeout") {
    return true;
  }
  const data = isRecord(cause["data"])
    ? cause["data"]
    : isRecord(cause["details"])
      ? cause["details"]
      : undefined;
  return data?.["subject"] === "outcome_unknown";
}

// ── DaemonAssetBackend ──────────────────────────────────────────────────────

export class DaemonAssetBackend implements AssetBackend {
  readonly kind = "daemon" as const;
  readonly textDocuments: TextDocumentBackend;

  private readonly client: AssetDaemonClient;
  private readonly ownerUserId: string;
  private readonly validateExternalPath?: (path: string) => Promise<string>;
  private readonly stagedHandles = new Map<string, StagedHandleMeta>();

  constructor(
    client: AssetDaemonClient,
    options: DaemonAssetBackendOptions = {}
  ) {
    if (
      options.ownerUserId !== undefined &&
      options.ownerUserId !== LOCAL_USER_ID
    ) {
      throw new AssetForbiddenError(
        `DaemonAssetBackend only serves local owner "${LOCAL_USER_ID}" (got "${options.ownerUserId}")`
      );
    }
    assertDaemonAssetCapabilities(client);
    const welcomeOwner = extractWelcomeOwner(client.welcome);
    if (welcomeOwner !== undefined && welcomeOwner !== LOCAL_USER_ID) {
      throw new AssetForbiddenError(
        `Daemon welcome owner "${welcomeOwner}" does not match local owner "${LOCAL_USER_ID}"`
      );
    }
    this.client = client;
    this.ownerUserId = LOCAL_USER_ID;
    this.validateExternalPath = options.validateExternalPath;
    this.textDocuments = createDaemonTextDocumentBackend({
      ownerUserId: this.ownerUserId,
      call: (method, params, payload, callOptions) =>
        this.callDaemon(method, params, payload, callOptions),
      getAsset: (args) => this.get(args),
      saveAsset: (input) => this.save(input),
      resolveProjectFolder: (projectId) => this.resolveProjectFolder(projectId),
      mapError: (error, context) => mapDaemonError(error, context)
    });
  }

  private assertOwnerOrNotFound(userId: string): void {
    if (userId !== this.ownerUserId) {
      throw new AssetNotFoundError("Asset not found");
    }
  }

  private assertOwnerOrForbidden(userId: string): void {
    if (userId !== this.ownerUserId) {
      throw new AssetForbiddenError(
        `DaemonAssetBackend only serves local owner "${this.ownerUserId}"`
      );
    }
  }

  private pinnedCallOptions(extra: CallOptions = {}): CallOptions {
    const pinnedWelcome = this.client.welcome;
    const reqCaps = [
      DaemonCapability.assetsUnified,
      ...(extra.requireCapabilities ?? [])
    ];
    return {
      ...extra,
      requireCapabilities: [...new Set(reqCaps)],
      assertWelcome(welcome) {
        if (welcome !== pinnedWelcome) {
          throw new AssetUnavailableError(
            "The asset daemon reconnected during staging"
          );
        }
        extra.assertWelcome?.(welcome);
      }
    };
  }

  /**
   * Call options for committed-handle import replay (`TS-23`): verifies the
   * reconnected daemon serves the exact same database and required
   * capabilities instead of rejecting a new `Welcome` object by identity.
   */
  private sameDatabaseCallOptions(extra: CallOptions = {}): CallOptions {
    const expectedDatabase = this.client.welcome?.database;
    const expectedOwner = this.ownerUserId;
    const reqCaps = [
      DaemonCapability.assetsUnified,
      ...(extra.requireCapabilities ?? [])
    ];
    return {
      ...extra,
      requireCapabilities: [...new Set(reqCaps)],
      assertWelcome(welcome) {
        if (
          expectedDatabase &&
          welcome.database &&
          welcome.database !== expectedDatabase
        ) {
          throw new AssetUnavailableError(
            "The asset daemon reconnected to a different database"
          );
        }
        const owner = extractWelcomeOwner(welcome);
        if (owner !== undefined && owner !== expectedOwner) {
          throw new AssetForbiddenError(
            `Daemon welcome owner "${owner}" does not match local owner "${expectedOwner}"`
          );
        }
        extra.assertWelcome?.(welcome);
      }
    };
  }

  private async callDaemon(
    method: string,
    params?: Record<string, unknown>,
    payload?: Uint8Array,
    options: CallOptions = {}
  ): Promise<CallResult> {
    const reqCaps = [
      DaemonCapability.assetsUnified,
      ...(options.requireCapabilities ?? [])
    ];
    return this.client.call(method, params ?? {}, payload, {
      ...options,
      requireCapabilities: [...new Set(reqCaps)]
    });
  }

  private async discardQuietly(
    handle: string,
    options?: CallOptions
  ): Promise<void> {
    if (!handle) {
      return;
    }
    this.stagedHandles.delete(handle);
    await this.callDaemon("assets.discard", { handle }, undefined, {
      ...options,
      priority: 2
    }).catch(() => undefined);
  }

  private async resolveProjectFolder(projectId: string): Promise<string> {
    const personalId = `personal:${this.ownerUserId}`;
    const extractFolder = (proj: DaemonReplyBody): string | null => {
      if (!isRecord(proj)) {
        return null;
      }
      const folder = proj["folder"];
      if (
        isRecord(folder) &&
        isString(folder["path"]) &&
        folder["path"].length > 0 &&
        folder["is_accessible"] === true
      ) {
        return folder["path"];
      }
      return null;
    };

    try {
      const reply = await this.callDaemon("rows.get", {
        kind: "project",
        id: projectId
      });
      const proj = replyBody(reply);
      const direct = extractFolder(proj);
      if (direct) {
        return direct;
      }
      if ((proj === null || proj === undefined) && projectId === personalId) {
        const listReply = await this.callDaemon("rows.list", {
          kind: "project"
        });
        const listed = replyBody(listReply);
        const rows = Array.isArray(listed)
          ? listed
          : isRecord(listed) && Array.isArray(listed["projects"])
            ? listed["projects"]
            : isRecord(listed) && Array.isArray(listed["rows"])
              ? listed["rows"]
              : [];
        for (const item of rows) {
          if (isRecord(item) && item["kind"] === "personal") {
            const folder = extractFolder(item);
            if (folder) {
              return folder;
            }
          }
        }
      }
    } catch (error) {
      mapDaemonError(error);
    }
    throw new AssetUnavailableError(
      "The file cannot be reached in its project folder."
    );
  }

  // ── Reads ───────────────────────────────────────────────────────────────

  async get(args: {
    userId: string;
    id: string;
    projectId?: string;
  }): Promise<Asset | null> {
    if (args.userId !== this.ownerUserId) {
      return null;
    }
    if (args.id === args.userId) {
      return homeFolderAsset(args.userId, args.projectId);
    }
    let body: DaemonReplyBody;
    try {
      body = replyBody(
        await this.callDaemon("rows.get", { kind: "asset", id: args.id })
      );
    } catch (error) {
      if (isRecord(error) && error["code"] === "not_found") {
        return null;
      }
      mapDaemonError(error, { assetId: args.id });
    }
    if (body === null || body === undefined) {
      return null;
    }
    const asset = toAsset(body, this.ownerUserId);
    if (args.projectId !== undefined) {
      const wanted = answeredProject(this.ownerUserId, args.projectId);
      const actual = answeredProject(this.ownerUserId, asset.project_id);
      if (actual !== wanted) {
        return null;
      }
    }
    return asset;
  }

  async getMany(args: {
    userId: string;
    ids: readonly string[];
  }): Promise<Asset[]> {
    if (args.userId !== this.ownerUserId || args.ids.length === 0) {
      return [];
    }
    const rowIds: string[] = [];
    const dirIds: string[] = [];
    for (const id of args.ids) {
      if (parseProjectDirectoryId(id)) {
        dirIds.push(id);
      } else {
        rowIds.push(id);
      }
    }

    const byId = new Map<string, Asset>();
    if (rowIds.length > 0) {
      try {
        const body = replyBody(
          await this.callDaemon("rows.getMany", {
            kind: "asset",
            ids: rowIds
          })
        );
        if (Array.isArray(body)) {
          for (const raw of body) {
            const asset = toAsset(
              isRecord(raw) ? raw : null,
              this.ownerUserId
            );
            byId.set(asset.id, asset);
          }
        }
      } catch (error) {
        mapDaemonError(error);
      }
    }

    for (const dirId of dirIds) {
      if (!byId.has(dirId)) {
        const dirAsset = await this.get({ userId: args.userId, id: dirId });
        if (dirAsset) {
          byId.set(dirId, dirAsset);
        }
      }
    }

    const ordered: Asset[] = [];
    for (const id of args.ids) {
      const found = byId.get(id);
      if (found) {
        ordered.push(found);
      }
    }
    return ordered;
  }

  async list(
    args: ListAssetsInput
  ): Promise<{ assets: Asset[]; next: string | null }> {
    if (args.userId !== this.ownerUserId) {
      return { assets: [], next: null };
    }
    const pageSize = args.pageSize ?? 50;
    if (!Number.isInteger(pageSize) || pageSize < 1) {
      throw new AssetValidationError("pageSize must be a positive integer");
    }

    // Explicit flat project-wide listing across all folders (omits synthetic
    // directories so resource providers see nested project files, `TS-29`).
    if (args.flat && !args.search) {
      const where: Record<string, unknown>[] = [];
      if (args.projectId !== undefined) {
        const personalId = `personal:${this.ownerUserId}`;
        if (args.projectId === "default" || args.projectId === personalId) {
          where.push({
            column: "project_id",
            op: "in",
            value: ["default", personalId]
          });
        } else {
          where.push({
            column: "project_id",
            op: "=",
            value: args.projectId
          });
        }
      }
      if (args.parentId !== undefined) {
        where.push({ column: "parent_id", op: "=", value: args.parentId });
      }
      if (args.workflowId !== undefined) {
        where.push({ column: "workflow_id", op: "=", value: args.workflowId });
      }
      if (args.nodeId !== undefined) {
        where.push({ column: "node_id", op: "=", value: args.nodeId });
      }
      if (args.jobId !== undefined) {
        where.push({ column: "job_id", op: "=", value: args.jobId });
      }
      if (args.timelineId !== undefined) {
        where.push({ column: "timeline_id", op: "=", value: args.timelineId });
      }
      if (args.favorite !== undefined) {
        where.push({ column: "favorite", op: "=", value: args.favorite });
      }
      if (args.contentType !== undefined && !args.contentType.endsWith("/")) {
        where.push({
          column: "content_type",
          op: "=",
          value: args.contentType
        });
      }

      const collected: Asset[] = [];
      let cursor = args.cursor;
      let nextCursor: string | null = null;
      const seenCursors = new Set<string>();
      for (;;) {
        const remaining = pageSize - collected.length;
        const limit = Math.min(Math.max(remaining, 1), 1000);
        let body: unknown;
        try {
          body = replyBody(
            await this.callDaemon(
              "rows.list",
              defined({
                kind: "asset",
                where: where.length > 0 ? where : undefined,
                order: [{ column: "created_at", direction: "desc" }],
                limit,
                cursor
              }),
              undefined,
              { requireCapabilities: [DaemonCapability.storeGeneric] }
            )
          );
        } catch (error) {
          mapDaemonError(error);
        }
        const rawRows =
          isRecord(body) && Array.isArray(body["rows"])
            ? body["rows"].filter(isRecord)
            : Array.isArray(body)
              ? body.filter(isRecord)
              : [];
        const rawNext =
          isRecord(body) && isString(body["next"]) && body["next"].length > 0
            ? body["next"]
            : null;
        for (const row of rawRows) {
          const asset = toAsset(row, this.ownerUserId);
          if (
            !args.includeSystemEntities &&
            isSystemEntityMetadata(asset.metadata)
          ) {
            continue;
          }
          if (
            args.contentType !== undefined &&
            args.contentType.endsWith("/") &&
            !asset.content_type.startsWith(args.contentType)
          ) {
            continue;
          }
          collected.push(asset);
          if (collected.length >= pageSize) {
            break;
          }
        }
        nextCursor = rawNext;
        if (
          collected.length >= pageSize ||
          !nextCursor ||
          seenCursors.has(nextCursor) ||
          rawRows.length === 0
        ) {
          break;
        }
        seenCursors.add(nextCursor);
        cursor = nextCursor;
      }
      return { assets: collected, next: nextCursor };
    }

    const query = defined({
      parent_id: args.parentId,
      project_id: args.projectId,
      content_type: args.contentType,
      workflow_id: args.workflowId,
      node_id: args.nodeId,
      job_id: args.jobId,
      timeline_id: args.timelineId,
      favorite: args.favorite,
      search: args.search,
      cursor: args.cursor,
      page_size: pageSize
    });

    let body: unknown;
    try {
      body = replyBody(
        await this.callDaemon("rows.list", { kind: "asset", query })
      );
    } catch (error) {
      mapDaemonError(error);
    }

    if (
      !isRecord(body) ||
      !Array.isArray(body["assets"]) ||
      (body["next"] !== null && !isString(body["next"]))
    ) {
      throw new AssetUnavailableError("The daemon answered no asset page");
    }

    const assets = body["assets"]
      .map((row) => toAsset(isRecord(row) ? row : null, this.ownerUserId))
      .filter(
        (asset) =>
          args.includeSystemEntities === true ||
          !isSystemEntityMetadata(asset.metadata)
      );
    const next = isString(body["next"]) ? body["next"] : null;
    return { assets, next };
  }

  async listRecursive(
    args: ListRecursiveAssetsInput
  ): Promise<{ assets: Asset[]; next?: string | null }> {
    if (args.userId !== this.ownerUserId) {
      return { assets: [], next: null };
    }
    if (
      args.pageSize !== undefined &&
      (!Number.isInteger(args.pageSize) || args.pageSize < 1)
    ) {
      throw new AssetValidationError("pageSize must be a positive integer");
    }

    const directory = parseProjectDirectoryId(args.id);
    const projectId = directory?.projectId ?? args.projectId;
    if (listsByDirectory(projectId)) {
      if (directory) {
        const check = await this.get({ userId: args.userId, id: args.id });
        if (!check) {
          throw new AssetNotFoundError("Folder not found");
        }
      }
      // Unpaged recursive traversal drains all native continuation cursors
      // rather than silently stopping at 10,000 files (`TS-28`).
      if (args.pageSize === undefined) {
        const allAssets: Asset[] = [];
        const seenCursors = new Set<string>();
        let cursor = args.cursor;
        for (;;) {
          const query = defined({
            project_id: projectId,
            parent_id: args.id,
            recursive: true,
            cursor,
            page_size: 10_000
          });
          let body: unknown;
          try {
            body = replyBody(
              await this.callDaemon("rows.list", {
                kind: "asset",
                recursive: true,
                query
              })
            );
          } catch (error) {
            mapDaemonError(error);
          }
          if (!isRecord(body) || !Array.isArray(body["assets"])) {
            throw new AssetUnavailableError("The daemon answered no asset tree");
          }
          const pageAssets = body["assets"]
            .map((row) => toAsset(isRecord(row) ? row : null, this.ownerUserId))
            .filter((asset) => !isSystemEntityMetadata(asset.metadata));
          allAssets.push(...pageAssets);
          const next =
            isString(body["next"]) && body["next"].length > 0
              ? body["next"]
              : null;
          if (!next || seenCursors.has(next)) {
            break;
          }
          seenCursors.add(next);
          cursor = next;
        }
        return { assets: allAssets, next: null };
      }

      const query = defined({
        project_id: projectId,
        parent_id: args.id,
        recursive: true,
        cursor: args.cursor,
        page_size: args.pageSize
      });
      let body: unknown;
      try {
        body = replyBody(
          await this.callDaemon("rows.list", {
            kind: "asset",
            recursive: true,
            query
          })
        );
      } catch (error) {
        mapDaemonError(error);
      }
      if (!isRecord(body) || !Array.isArray(body["assets"])) {
        throw new AssetUnavailableError("The daemon answered no asset tree");
      }
      const assets = body["assets"]
        .map((row) => toAsset(isRecord(row) ? row : null, this.ownerUserId))
        .filter((asset) => !isSystemEntityMetadata(asset.metadata));
      const next = isString(body["next"]) ? body["next"] : null;
      return { assets, next };
    }

    // Legacy non-directory ("default") project recursive walk
    const visited = new Set<string>([args.id]);
    const pending: string[] = [args.id];
    const collected: Asset[] = [];
    while (pending.length > 0) {
      const parentId = pending.shift()!;
      let cursor: string | undefined;
      for (;;) {
        const page = await this.list({
          userId: args.userId,
          parentId,
          projectId: args.projectId,
          cursor,
          pageSize: 1000
        });
        for (const item of page.assets) {
          collected.push(item);
          if (item.content_type === "folder" && !visited.has(item.id)) {
            visited.add(item.id);
            pending.push(item.id);
          }
        }
        if (!page.next || page.next === cursor) {
          break;
        }
        cursor = page.next;
      }
    }
    if (args.pageSize === undefined) {
      return { assets: collected, next: null };
    }
    const paged = pageAssetTree(collected, args.pageSize, args.cursor);
    return { assets: paged.items, next: paged.next };
  }

  async findByWorkspacePath(args: {
    userId: string;
    projectId: string;
    path: string;
  }): Promise<Asset | null> {
    if (args.userId !== this.ownerUserId) {
      return null;
    }
    const normalized = args.path
      .replaceAll("\\", "/")
      .replace(/^(\.\/)+/, "")
      .replace(/^\/+/, "");
    if (!normalized || normalized.split("/").includes("..")) {
      return null;
    }
    const personalId = `personal:${this.ownerUserId}`;
    const projectFilter =
      args.projectId === "default" || args.projectId === personalId
        ? { column: "project_id", op: "in", value: ["default", personalId] }
        : { column: "project_id", op: "=", value: args.projectId };

    let body: unknown;
    try {
      body = replyBody(
        await this.callDaemon(
          "rows.list",
          {
            kind: "asset",
            where: [
              projectFilter,
              { column: "workspace_path", op: "=", value: normalized }
            ],
            limit: 1
          },
          undefined,
          { requireCapabilities: [DaemonCapability.storeGeneric] }
        )
      );
    } catch (error) {
      mapDaemonError(error);
    }
    const rows =
      isRecord(body) && Array.isArray(body["rows"])
        ? body["rows"].filter(isRecord)
        : Array.isArray(body)
          ? body.filter(isRecord)
          : [];
    const match = rows[0];
    if (!match) {
      return null;
    }
    return toAsset(match, this.ownerUserId);
  }

  async localPath(args: {
    userId: string;
    id: string;
    includeExternal?: boolean;
  }): Promise<string | null> {
    if (args.userId !== this.ownerUserId) {
      return null;
    }
    try {
      const reply = await this.callDaemon("assets.localPath", {
        id: args.id,
        includeExternal: args.includeExternal === true
      });
      const result = isRecord(reply.result) ? reply.result : {};
      const path = isString(result["path"]) ? result["path"] : "";
      return path || null;
    } catch (error) {
      if (isRecord(error) && error["code"] === "not_found") {
        return null;
      }
      mapDaemonError(error, { assetId: args.id });
    }
  }

  async readBytes(args: {
    userId: string;
    id: string;
  }): Promise<{ asset: Asset; bytes: Uint8Array } | null> {
    if (args.userId !== this.ownerUserId) {
      return null;
    }
    const asset = await this.get({ userId: args.userId, id: args.id });
    if (!asset || asset.content_type === "folder") {
      return null;
    }
    const path = await this.localPath({
      userId: args.userId,
      id: asset.id,
      includeExternal: true
    });
    if (!path) {
      return null;
    }
    try {
      const buf = await readFile(path);
      return {
        asset,
        bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
      };
    } catch (error) {
      const code = errnoCode(error);
      if (code === "ENOENT" || code === "ENOTDIR") {
        return null;
      }
      throw error;
    }
  }

  // ── Create / stage / commit ─────────────────────────────────────────────

  async stage(input: StageAssetInput): Promise<StagedAssetHandle> {
    this.assertOwnerOrForbidden(input.userId);
    if (input.assetId !== undefined) {
      assertStrictAssetId(input.assetId, "assetId");
    }
    const contentType = normalizeAssetContentType(
      input.contentType,
      input.name
    );
    const rawParams: Record<string, unknown> = {
      name: input.name,
      contentType,
      projectId: input.projectId ?? undefined,
      replaceAssetId: input.replaceAssetId,
      assetId: input.assetId
    };
    if (input.replaceAssetId === undefined) {
      if (input.path !== undefined) {
        rawParams["path"] = input.path;
      } else {
        rawParams["directory"] = input.directory ?? "Generated";
      }
    }
    const params = defined(rawParams);

    let reply: CallResult;
    try {
      reply = await this.callDaemon("assets.stage", params);
    } catch (error) {
      mapDaemonError(error, { assetId: input.replaceAssetId ?? input.assetId });
    }

    const result = isRecord(reply.result) ? reply.result : {};
    const handle = isString(result["handle"]) ? result["handle"] : "";
    const assetId = isString(result["assetId"]) ? result["assetId"] : handle;
    const rawPath = isString(result["path"]) ? result["path"] : "";
    const replayed = result["replayed"] === true;

    if (!handle || (!replayed && !rawPath)) {
      throw new AssetUnavailableError(
        "The daemon answered no asset staging handle or path"
      );
    }

    const stagingPath = rawPath || null;
    if (!replayed) {
      this.stagedHandles.set(handle, {
        stagingPath,
        replaceAssetId: input.replaceAssetId
      });
    }

    const staged: StagedAssetHandle = {
      handle,
      assetId,
      stagingPath
    };
    if (replayed) {
      return { ...staged, replayed: true };
    }
    return staged;
  }

  async commitStaged(
    input: CommitStagedAssetInput
  ): Promise<{ asset: Asset; replayed: boolean }> {
    this.assertOwnerOrNotFound(input.userId);
    const tracked = this.stagedHandles.get(input.handle);
    if (input.source && tracked?.stagingPath) {
      await writeSourceToStagingFile(tracked.stagingPath, input.source);
    }

    if (tracked?.replaceAssetId) {
      const params = defined({
        id: tracked.replaceAssetId,
        handle: input.handle,
        expectedUpdatedAt: input.expectedUpdatedAt,
        contentType: input.contentType,
        metadata: input.metadata ?? undefined,
        duration: input.duration
      });
      try {
        const reply = await this.callDaemon("assets.replaceBytes", params);
        this.stagedHandles.delete(input.handle);
        const committed = {
          asset: toAsset(replyBody(reply), this.ownerUserId),
          replayed: false
        };
        input.onCommitted?.(committed);
        return committed;
      } catch (error) {
        mapDaemonError(error, { assetId: tracked.replaceAssetId });
      }
    }

    const params = defined({
      handle: input.handle,
      parentId: input.parentId ?? undefined,
      metadata: input.metadata ?? undefined,
      duration: input.duration,
      workflowId: input.provenance?.workflow_id,
      nodeId: input.provenance?.node_id,
      jobId: input.provenance?.job_id,
      timelineId: input.provenance?.timeline_id,
      sketchDocumentId: input.provenance?.sketch_document_id
    });
    try {
      const reply = await this.callDaemon(
        "assets.import",
        params,
        undefined,
        this.sameDatabaseCallOptions()
      );
      this.stagedHandles.delete(input.handle);
      const result = isRecord(reply.result) ? reply.result : {};
      const committed = {
        asset: toAsset(replyBody(reply), this.ownerUserId),
        replayed: result["replayed"] === true
      };
      input.onCommitted?.(committed);
      return committed;
    } catch (error) {
      mapDaemonError(error);
    }
  }

  async discardStaged(args: { userId: string; handle: string }): Promise<void> {
    this.assertOwnerOrNotFound(args.userId);
    this.stagedHandles.delete(args.handle);
    try {
      await this.callDaemon("assets.discard", { handle: args.handle });
    } catch (error) {
      mapDaemonError(error);
    }
  }

  async adoptWorkspaceFile(args: {
    userId: string;
    projectId: string;
    path: string;
    name: string;
    contentType: string;
    size: number;
    modifiedAt: number;
    partialHash: string;
  }): Promise<Asset> {
    this.assertOwnerOrForbidden(args.userId);
    const normalizedPath = args.path
      .replaceAll("\\", "/")
      .replace(/^(\.\/)+/, "")
      .replace(/^\/+/, "");
    if (!normalizedPath || normalizedPath.split("/").includes("..")) {
      throw new AssetValidationError(`Invalid workspace path: ${args.path}`);
    }
    const contentType = normalizeAssetContentType(args.contentType, args.name);
    if (INDEXED_MEDIA_CONTENT_TYPE.test(contentType)) {
      throw new AssetValidationError(
        `Media file ${normalizedPath} must be indexed by rescan, not adopted directly`
      );
    }
    const projectId = answeredProject(this.ownerUserId, args.projectId);
    const lockKey = `${this.ownerUserId}\u0000${projectId}\u0000${normalizedPath}`;

    return withAdoptLock(lockKey, async () => {
      const existing = await this.findByWorkspacePath({
        userId: args.userId,
        projectId: args.projectId,
        path: normalizedPath
      });
      if (existing) {
        return existing;
      }
      const id = createTimeOrderedUuid();
      const now = new Date().toISOString();
      const rowValues: Record<string, unknown> = {
        id,
        user_id: this.ownerUserId,
        parent_id: this.ownerUserId,
        file_id: null,
        name: args.name,
        content_type: contentType,
        size: args.size,
        duration: null,
        metadata: {
          workspace_size: args.size,
          workspace_mtime: args.modifiedAt,
          workspace_hash: args.partialHash
        },
        sketch_document_id: null,
        workflow_id: null,
        node_id: null,
        job_id: null,
        timeline_id: null,
        project_id: projectId,
        external_path: null,
        workspace_path: normalizedPath,
        content_hash: null,
        favorite: false,
        created_at: now,
        updated_at: now
      };
      const mutationId = randomBytes(16).toString("hex");
      const body = {
        mutationId,
        ops: [{ put: "asset", values: rowValues }],
        events: [
          {
            kind: "asset",
            id,
            projectId,
            change: "created",
            revision: { updatedAt: now }
          } satisfies WriteEvent
        ]
      };
      try {
        await this.callDaemon(
          "rows.write",
          { mutationId },
          utf8Encoder.encode(JSON.stringify(body)),
          { requireCapabilities: [DaemonCapability.storeGeneric] }
        );
      } catch (error) {
        const raced = await this.findByWorkspacePath({
          userId: args.userId,
          projectId: args.projectId,
          path: normalizedPath
        }).catch(() => null);
        if (raced) {
          return raced;
        }
        mapDaemonError(error, { assetId: id });
      }

      // Cross-process deduplication: if another client concurrently adopted the
      // same `(project_id, workspace_path)` without a SQL UNIQUE constraint,
      // deterministically keep the earliest row and remove our duplicate (`CARBON-ASSET-TS-6`).
      try {
        const listed = replyBody(
          await this.callDaemon(
            "rows.list",
            {
              kind: "asset",
              where: [
                { column: "project_id", op: "=", value: projectId },
                { column: "workspace_path", op: "=", value: normalizedPath }
              ],
              order: [
                { column: "created_at", direction: "asc" },
                { column: "id", direction: "asc" }
              ],
              limit: 10
            },
            undefined,
            { requireCapabilities: [DaemonCapability.storeGeneric] }
          )
        );
        const matches =
          isRecord(listed) && Array.isArray(listed["rows"])
            ? listed["rows"].filter(isRecord)
            : Array.isArray(listed)
              ? listed.filter(isRecord)
              : [];
        if (matches.length > 1) {
          const winner = toAsset(matches[0]!, this.ownerUserId);
          if (winner.id !== id) {
            const cleanupMutationId = randomBytes(16).toString("hex");
            const cleanupBody = {
              mutationId: cleanupMutationId,
              ops: [{ delete: "asset", id, expect: { id } }],
              events: [
                {
                  kind: "asset",
                  id,
                  projectId,
                  change: "deleted"
                } satisfies WriteEvent
              ]
            };
            await this.callDaemon(
              "rows.write",
              { mutationId: cleanupMutationId },
              utf8Encoder.encode(JSON.stringify(cleanupBody)),
              { requireCapabilities: [DaemonCapability.storeGeneric] }
            ).catch(() => undefined);
            return winner;
          }
        }
      } catch {
        // Best-effort cross-process dedupe; our inserted row is already valid.
      }
      return toAsset(rowValues, this.ownerUserId);
    });
  }

  async save(input: SaveAssetInput): Promise<Asset> {
    const { asset } = await this.saveDetailed(input);
    return asset;
  }

  async saveDetailed(
    input: SaveAssetInput
  ): Promise<{ asset: Asset; replayed: boolean }> {
    this.assertOwnerOrForbidden(input.userId);
    if (input.id !== undefined) {
      assertStrictAssetId(input.id, "id");
    }

    // Row-only metadata asset (no file bytes) via store.generic.v1 `rows.write`.
    if (input.source === null || input.source === undefined) {
      if (input.id !== undefined) {
        const existing = await this.get({
          userId: input.userId,
          id: input.id
        });
        if (existing) {
          return { asset: existing, replayed: true };
        }
      }
      const id = input.id ?? createTimeOrderedUuid();
      const now = new Date().toISOString();
      const projectId = input.projectId ?? "default";
      const contentType = normalizeAssetContentType(
        input.contentType,
        input.name
      );
      const rowValues: Record<string, unknown> = {
        id,
        user_id: input.userId,
        parent_id: input.parentId ?? input.userId,
        file_id: null,
        name: input.name,
        content_type: contentType,
        size: input.size ?? null,
        duration: input.duration ?? null,
        metadata: stripPendingUploadMeta(input.metadata) ?? null,
        sketch_document_id: input.provenance?.sketch_document_id ?? null,
        workflow_id: input.provenance?.workflow_id ?? null,
        node_id: input.provenance?.node_id ?? null,
        job_id: input.provenance?.job_id ?? null,
        timeline_id: input.provenance?.timeline_id ?? null,
        project_id: projectId,
        external_path: null,
        workspace_path: null,
        content_hash: null,
        favorite: false,
        created_at: now,
        updated_at: now
      };
      const mutationId = randomBytes(16).toString("hex");
      const body = {
        mutationId,
        ops: [{ put: "asset", values: rowValues }],
        events: [
          {
            kind: "asset",
            id,
            projectId: answeredProject(this.ownerUserId, projectId),
            change: "created",
            revision: { updatedAt: now }
          } satisfies WriteEvent
        ]
      };
      try {
        await this.callDaemon(
          "rows.write",
          { mutationId },
          utf8Encoder.encode(JSON.stringify(body)),
          { requireCapabilities: [DaemonCapability.storeGeneric] }
        );
      } catch (error) {
        if (input.id !== undefined) {
          const existing = await this.get({
            userId: input.userId,
            id: input.id
          }).catch(() => null);
          if (existing) {
            return { asset: existing, replayed: true };
          }
        }
        mapDaemonError(error, { assetId: id });
      }
      return { asset: toAsset(rowValues, this.ownerUserId), replayed: false };
    }

    if (input.existingAssetId) {
      const updated = await this.update({
        userId: input.userId,
        id: input.existingAssetId,
        contentType: input.contentType,
        source: input.source,
        duration: input.duration,
        metadata: input.metadata ?? undefined
      });
      return { asset: updated, replayed: false };
    }

    const stageOpts = this.pinnedCallOptions();
    const importOpts = this.sameDatabaseCallOptions();
    const contentType = normalizeAssetContentType(
      input.contentType,
      input.name
    );
    const stageParams = defined({
      name: input.name,
      contentType,
      projectId: input.projectId ?? undefined,
      ...(input.path !== undefined
        ? { path: input.path }
        : { directory: input.directory ?? "Generated" }),
      assetId: input.id
    });

    let stageReply: CallResult;
    try {
      stageReply = await this.callDaemon(
        "assets.stage",
        stageParams,
        undefined,
        stageOpts
      );
    } catch (error) {
      if (input.source.kind === "stream") {
        await input.source.stream[Symbol.asyncIterator]().return?.().catch(() => undefined);
      }
      mapDaemonError(error, { assetId: input.id });
    }

    const stageResult = isRecord(stageReply.result) ? stageReply.result : {};
    const handle = isString(stageResult["handle"]) ? stageResult["handle"] : "";
    const assetId = isString(stageResult["assetId"])
      ? stageResult["assetId"]
      : handle;
    const stagingPath =
      isString(stageResult["path"]) && stageResult["path"].length > 0
        ? stageResult["path"]
        : null;
    const replayed = stageResult["replayed"] === true;

    if (!handle || (!replayed && !stagingPath)) {
      throw new AssetUnavailableError(
        "The daemon answered no asset staging handle or path"
      );
    }

    if (replayed) {
      if (input.source.kind === "stream") {
        await input.source.stream[Symbol.asyncIterator]().return?.().catch(() => undefined);
      }
      try {
        const importReply = await this.callDaemon(
          "assets.import",
          { handle },
          undefined,
          importOpts
        );
        return {
          asset: toAsset(replyBody(importReply), this.ownerUserId),
          replayed: true
        };
      } catch (error) {
        mapDaemonError(error, { assetId });
      }
    }

    const importParams = defined({
      handle,
      parentId: input.parentId ?? undefined,
      metadata: input.metadata ?? undefined,
      duration: input.duration,
      workflowId: input.provenance?.workflow_id,
      nodeId: input.provenance?.node_id,
      jobId: input.provenance?.job_id,
      timelineId: input.provenance?.timeline_id,
      sketchDocumentId: input.provenance?.sketch_document_id
    });

    // Single lifetime guard covering staging write, `onStaged`, and `assets.import` (TS-23, TS-25).
    try {
      if (!stagingPath) {
        throw new AssetUnavailableError(
          "The daemon answered no asset staging path"
        );
      }
      await writeSourceToStagingFile(stagingPath, input.source);
      if (input.onStaged) {
        await input.onStaged({ handle, assetId, stagingPath });
      }
      const importReply = await this.callDaemon(
        "assets.import",
        importParams,
        undefined,
        importOpts
      );
      const importResult = isRecord(importReply.result)
        ? importReply.result
        : {};
      return {
        asset: toAsset(replyBody(importReply), this.ownerUserId),
        replayed: importResult["replayed"] === true
      };
    } catch (error) {
      if (!isUnknownOutcomeDaemonError(error)) {
        await this.discardQuietly(handle, importOpts);
      }
      if (error instanceof AssetBackendError) {
        throw error;
      }
      mapDaemonError(error, { assetId });
    }
  }

  async createFolder(args: {
    userId: string;
    projectId?: string | null;
    parentId: string;
    name: string;
  }): Promise<Asset> {
    this.assertOwnerOrForbidden(args.userId);
    try {
      const reply = await this.callDaemon(
        "assets.createFolder",
        defined({
          name: args.name,
          parentId: args.parentId,
          projectId: args.projectId ?? undefined
        })
      );
      return toAsset(replyBody(reply), this.ownerUserId);
    } catch (error) {
      mapDaemonError(error);
    }
  }

  // ── Mutate / delete ─────────────────────────────────────────────────────

  async update(input: UpdateAssetInput): Promise<Asset> {
    this.assertOwnerOrNotFound(input.userId);
    const normalizedParentId =
      input.parentId === null ? this.ownerUserId : input.parentId;

    if (!input.source) {
      let expectedMetadata = input.expectedMetadata;
      if (input.metadata !== undefined && expectedMetadata === undefined) {
        const current = await this.get({
          userId: input.userId,
          id: input.id
        });
        if (!current) {
          throw new AssetNotFoundError("Asset not found");
        }
        expectedMetadata = current.metadata ?? null;
      }
      const params = defined({
        id: input.id,
        name: input.name,
        parentId: normalizedParentId,
        favorite: input.favorite,
        tags: input.tags !== undefined ? [...input.tags] : undefined,
        metadata: stripPendingUploadMeta(input.metadata) ?? undefined,
        expectedMetadata,
        expectedUpdatedAt: input.expectedUpdatedAt,
        contentType: input.contentType,
        timelineId: input.timelineId,
        sketchDocumentId: input.sketchDocumentId,
        size: input.size,
        duration: input.duration
      });
      try {
        const reply = await this.callDaemon("assets.updateMetadata", params);
        return toAsset(replyBody(reply), this.ownerUserId);
      } catch (error) {
        mapDaemonError(error, { assetId: input.id });
      }
    }

    // Combined or pure byte replacement (`input.source` is present).
    // Stage bytes FIRST and send ALL metadata + byte updates in ONE single
    // atomic `assets.replaceBytes` call so partial commits are impossible (`TS-19`).
    const closeStream = async (): Promise<void> => {
      if (input.source?.kind === "stream") {
        await input.source.stream[Symbol.asyncIterator]().return?.().catch(() => undefined);
      }
    };

    const current = await this.get({ userId: input.userId, id: input.id });
    if (!current) {
      await closeStream();
      throw new AssetNotFoundError("Asset not found");
    }
    if (isSystemEntityMetadata(current.metadata)) {
      await closeStream();
      throw new AssetForbiddenError(
        `"${current.name || current.id}" is a shipped style preset and cannot be changed.`
      );
    }
    if (current.external_path) {
      await closeStream();
      throw new AssetValidationError(
        "This asset references a file in place. Relink it to another file instead of replacing its data"
      );
    }

    const expectedMetadata =
      input.metadata !== undefined && input.expectedMetadata === undefined
        ? (current.metadata ?? null)
        : input.expectedMetadata;

    const opts = this.pinnedCallOptions();
    const nextName = input.name ?? current.name;
    const nextContentType = input.contentType
      ? normalizeAssetContentType(input.contentType, nextName)
      : current.content_type;

    let stageReply: CallResult;
    try {
      stageReply = await this.callDaemon(
        "assets.stage",
        defined({
          name: nextName || "asset",
          contentType: nextContentType,
          projectId: current.project_id,
          replaceAssetId: current.id
        }),
        undefined,
        opts
      );
    } catch (error) {
      await closeStream();
      mapDaemonError(error, { assetId: current.id });
    }

    const stageResult = isRecord(stageReply.result) ? stageReply.result : {};
    const handle = isString(stageResult["handle"]) ? stageResult["handle"] : "";
    const stagingPath = isString(stageResult["path"])
      ? stageResult["path"]
      : "";
    if (!handle || !stagingPath) {
      await closeStream();
      throw new AssetUnavailableError(
        "The daemon answered no asset staging path for replaceBytes"
      );
    }

    // Caller-supplied derived `size` is intentionally ignored during byte replacement (`TS-19`).
    const replaceParams = defined({
      id: current.id,
      handle,
      expectedUpdatedAt: input.expectedUpdatedAt,
      contentType: input.contentType ? nextContentType : undefined,
      duration: input.duration,
      name: input.name,
      parentId: normalizedParentId,
      favorite: input.favorite,
      tags: input.tags !== undefined ? [...input.tags] : undefined,
      metadata: input.metadata,
      expectedMetadata,
      timelineId: input.timelineId,
      sketchDocumentId: input.sketchDocumentId
    });

    try {
      await writeSourceToStagingFile(stagingPath, input.source);
      const reply = await this.callDaemon(
        "assets.replaceBytes",
        replaceParams,
        undefined,
        opts
      );
      return toAsset(replyBody(reply), this.ownerUserId);
    } catch (error) {
      if (!isUnknownOutcomeDaemonError(error)) {
        await this.discardQuietly(handle, opts);
      }
      if (error instanceof AssetBackendError) {
        throw error;
      }
      mapDaemonError(error, { assetId: current.id });
    }
  }

  async delete(args: {
    userId: string;
    id: string;
    force?: boolean;
    clearUndoReferences?: boolean;
  }): Promise<{ deleted_asset_ids: string[] }> {
    this.assertOwnerOrNotFound(args.userId);
    try {
      const reply = await this.callDaemon(
        "assets.delete",
        defined({
          id: args.id,
          clearUndoReferences:
            args.clearUndoReferences === true ? true : undefined
        })
      );
      const raw = replyBody(reply);
      if (
        !isRecord(raw) ||
        !Array.isArray(raw["deleted_asset_ids"]) ||
        !raw["deleted_asset_ids"].every(
          (item): item is string => typeof item === "string"
        )
      ) {
        throw new AssetUnavailableError(
          "The daemon answered no deleted_asset_ids"
        );
      }
      return { deleted_asset_ids: raw["deleted_asset_ids"] };
    } catch (error) {
      if (
        args.force === true &&
        isRecord(error) &&
        error["code"] === "in_use"
      ) {
        return this.forceDeleteReferenced(args.userId, args.id);
      }
      mapDaemonError(error, { assetId: args.id });
    }
  }

  private async forceDeleteReferenced(
    userId: string,
    id: string
  ): Promise<{ deleted_asset_ids: string[] }> {
    const caps = advertisedCapabilitiesOf(this.client);
    if (!caps.has(DaemonCapability.sql)) {
      throw new AssetUnsupportedError(
        "Forced deletion of a referenced asset requires sql.v1 on the daemon"
      );
    }

    const dirRef = parseProjectDirectoryId(id);
    const targets: Asset[] = [];
    if (dirRef) {
      const tree = await this.listRecursive({ userId, id });
      for (const item of tree.assets) {
        if (item.content_type !== "folder") {
          targets.push(item);
        }
      }
    } else {
      const asset = await this.get({ userId, id });
      if (!asset) {
        throw new AssetNotFoundError("Asset not found");
      }
      if (asset.content_type === "folder") {
        const tree = await this.listRecursive({
          userId,
          id: asset.id,
          projectId: asset.project_id
        });
        for (const item of tree.assets) {
          targets.push(item);
        }
        targets.push(asset);
      } else {
        targets.push(asset);
      }
    }

    for (const target of targets) {
      if (isSystemEntityMetadata(target.metadata)) {
        throw new AssetForbiddenError(
          `"${target.name || target.id}" is a shipped style preset and cannot be deleted.`
        );
      }
    }

    const statements: Array<{ sql: string; params: unknown[] }> = [];
    const files: RowsWriteFileOp[] = [];
    const events: WriteEvent[] = [];
    const deletedIds: string[] = [];

    for (const target of targets) {
      if (target.workspace_path) {
        const local = await this.localPath({ userId, id: target.id });
        if (local) {
          files.push({ remove: local });
        }
      }
      statements.push({
        sql: "DELETE FROM text_document_versions WHERE asset_id = ?",
        params: encodeSqlParams([target.id])
      });
      statements.push({
        sql: "DELETE FROM nodetool_assets WHERE id = ? AND user_id = ?",
        params: encodeSqlParams([target.id, this.ownerUserId])
      });
      events.push({
        kind: "asset",
        id: target.id,
        projectId: answeredProject(this.ownerUserId, target.project_id),
        change: "deleted"
      });
      deletedIds.push(target.id);
    }

    if (dirRef) {
      deletedIds.push(id);
    }

    if (statements.length > 0) {
      try {
        await this.callDaemon(
          "sql.batch",
          defined({
            statements,
            files: files.length > 0 ? files : undefined,
            events: events.length > 0 ? events : undefined
          }),
          undefined,
          { requireCapabilities: [DaemonCapability.sql] }
        );
      } catch (error) {
        mapDaemonError(error, { assetId: id });
      }
    }

    // Best-effort cleanup of derived preview artifacts under <dataDir>/assets.
    const dataDir = this.client.welcome?.dataDir;
    if (dataDir) {
      const assetsDir = join(dataDir, "assets");
      for (const target of targets) {
        if (target.content_type === "folder") {
          continue;
        }
        const names = [
          thumbnailKey(target.id),
          ...videoProxyFileNames(target.id),
          ...(!target.external_path && !target.workspace_path
            ? assetFileNameCandidates(target.id, target.content_type)
            : [])
        ];
        for (const name of names) {
          await unlink(join(assetsDir, this.ownerUserId, name)).catch(
            () => undefined
          );
          await unlink(join(assetsDir, name)).catch(() => undefined);
        }
      }
    }

    return { deleted_asset_ids: deletedIds };
  }

  // ── External & cross-project ────────────────────────────────────────────

  async createExternal(input: CreateExternalAssetInput): Promise<Asset> {
    this.assertOwnerOrForbidden(input.userId);
    const resolvedPath = this.validateExternalPath
      ? await this.validateExternalPath(input.path)
      : input.path;
    const params = defined({
      path: resolvedPath,
      projectId: input.projectId ?? undefined,
      name: input.name,
      contentType: input.contentType,
      parentId: input.parentId ?? undefined,
      workflowId: input.workflowId,
      duration: input.duration,
      metadata: input.metadata ?? undefined
    });
    try {
      const reply = await this.callDaemon("assets.createExternal", params);
      return toAsset(replyBody(reply), this.ownerUserId);
    } catch (error) {
      mapDaemonError(error);
    }
  }

  async relink(args: {
    userId: string;
    id: string;
    path: string;
    duration?: number | null;
  }): Promise<Asset> {
    this.assertOwnerOrNotFound(args.userId);
    const targetPath =
      this.validateExternalPath && isAbsolute(args.path)
        ? await this.validateExternalPath(args.path)
        : args.path;
    const params = defined({
      id: args.id,
      path: targetPath,
      duration: args.duration
    });
    try {
      const reply = await this.callDaemon("assets.relinkExternal", params);
      return toAsset(replyBody(reply), this.ownerUserId);
    } catch (error) {
      mapDaemonError(error, { assetId: args.id });
    }
  }

  async collectLinked(args: {
    userId: string;
    projectId: string;
    signal?: AbortSignal;
  }): Promise<CollectLinkedAssetsResult> {
    this.assertOwnerOrForbidden(args.userId);
    if (args.signal?.aborted) {
      return { copied: [], skipped: [], failed: [], interrupted: true };
    }
    let reply: CallResult;
    try {
      reply = await this.callDaemon(
        "assets.collectLinked",
        { projectId: args.projectId },
        undefined,
        { signal: args.signal }
      );
    } catch (error) {
      if (args.signal?.aborted) {
        return { copied: [], skipped: [], failed: [], interrupted: true };
      }
      mapDaemonError(error);
    }
    const result = isRecord(reply.result) ? reply.result : {};
    const payloadObj = optionalPayloadRecord(reply);
    const arraysSource = payloadObj ?? result;
    const copied: CollectLinkedAssetsResult["copied"] = [];
    const rawCopied = arraysSource["copied"] ?? result["copied"];
    if (Array.isArray(rawCopied)) {
      for (const item of rawCopied) {
        if (
          isRecord(item) &&
          isString(item["id"]) &&
          isString(item["name"]) &&
          isString(item["workspace_path"])
        ) {
          copied.push({
            id: item["id"],
            name: item["name"],
            workspace_path: item["workspace_path"]
          });
        }
      }
    }
    const skipped: CollectLinkedAssetsResult["skipped"] = [];
    const rawSkipped = arraysSource["skipped"] ?? result["skipped"];
    if (Array.isArray(rawSkipped)) {
      for (const item of rawSkipped) {
        if (
          isRecord(item) &&
          isString(item["id"]) &&
          isString(item["name"]) &&
          isString(item["reason"])
        ) {
          skipped.push({
            id: item["id"],
            name: item["name"],
            reason: item["reason"]
          });
        }
      }
    }
    const failed: CollectLinkedAssetsResult["failed"] = [];
    const rawFailed = arraysSource["failed"] ?? result["failed"];
    if (Array.isArray(rawFailed)) {
      for (const item of rawFailed) {
        if (
          isRecord(item) &&
          isString(item["id"]) &&
          isString(item["name"]) &&
          isString(item["reason"])
        ) {
          failed.push({
            id: item["id"],
            name: item["name"],
            reason: item["reason"]
          });
        }
      }
    }
    const interrupted = result["interrupted"] === true;
    return { copied, skipped, failed, interrupted };
  }

  async copyToProject(args: {
    userId: string;
    assetId: string;
    projectId: string;
  }): Promise<{ asset: Asset; copied: boolean }> {
    this.assertOwnerOrNotFound(args.userId);
    try {
      const reply = await this.callDaemon("assets.copyToProject", {
        assetId: args.assetId,
        projectId: args.projectId
      });
      const result = isRecord(reply.result) ? reply.result : {};
      return {
        asset: toAsset(replyBody(reply), this.ownerUserId),
        copied: result["copied"] === true
      };
    } catch (error) {
      mapDaemonError(error, { assetId: args.assetId });
    }
  }

  async moveToProject(args: {
    userId: string;
    assetId: string;
    projectId: string;
  }): Promise<Asset> {
    this.assertOwnerOrNotFound(args.userId);
    try {
      const reply = await this.callDaemon("assets.moveToProject", {
        assetId: args.assetId,
        projectId: args.projectId
      });
      return toAsset(replyBody(reply), this.ownerUserId);
    } catch (error) {
      mapDaemonError(error, { assetId: args.assetId });
    }
  }

  // ── Maintenance ─────────────────────────────────────────────────────────

  async rescan(args: {
    userId: string;
    projectId: string;
    pruneMissing?: boolean;
    reconcile?: boolean;
  }): Promise<RescanAssetsResult> {
    this.assertOwnerOrForbidden(args.userId);

    // Delegate the full scan (including optional `reconcile: true` discovery,
    // hash-matched moves, workspace_offline marking, and reference-checked
    // pruning under FolderLock) directly to `nodetool-daemon`.
    let reply: CallResult;
    try {
      reply = await this.callDaemon(
        "assets.rescan",
        defined({
          projectId: args.projectId,
          pruneMissing: args.pruneMissing === true,
          reconcile: args.reconcile === true ? true : undefined
        })
      );
    } catch (error) {
      mapDaemonError(error);
    }

    const result = isRecord(reply.result) ? reply.result : {};
    const payloadObj = optionalPayloadRecord(reply);
    const asNumber = (key: string): number => {
      const value = result[key];
      return isNumber(value) ? value : 0;
    };
    const asOptionalNumber = (key: string): number | undefined => {
      const value = result[key];
      return isNumber(value) ? value : undefined;
    };
    const asOptionalIds = (key: string): string[] | undefined => {
      const value = payloadObj?.[key] ?? result[key];
      if (!Array.isArray(value)) {
        return undefined;
      }
      return value.filter(isString);
    };

    const out: {
      updated: number;
      missing: number;
      pruned: number;
      errors: number;
      total: number;
      files?: number;
      created?: number;
      moved?: number;
      offline?: number;
      online?: number;
      createdAssetIds?: string[];
      updatedAssetIds?: string[];
      movedAssetIds?: string[];
      offlineAssetIds?: string[];
    } = {
      updated: asNumber("updated"),
      missing: asNumber("missing"),
      pruned: asNumber("pruned"),
      errors: asNumber("errors"),
      total: asNumber("total")
    };
    const files = asOptionalNumber("files");
    if (files !== undefined) {
      out.files = files;
    }
    const created = asOptionalNumber("created");
    if (created !== undefined) {
      out.created = created;
    }
    const moved = asOptionalNumber("moved");
    if (moved !== undefined) {
      out.moved = moved;
    }
    const offline = asOptionalNumber("offline");
    if (offline !== undefined) {
      out.offline = offline;
    }
    const online = asOptionalNumber("online");
    if (online !== undefined) {
      out.online = online;
    }
    const createdAssetIds = asOptionalIds("createdAssetIds");
    if (createdAssetIds !== undefined) {
      out.createdAssetIds = createdAssetIds;
    }
    const updatedAssetIds = asOptionalIds("updatedAssetIds");
    if (updatedAssetIds !== undefined) {
      out.updatedAssetIds = updatedAssetIds;
    }
    const movedAssetIds = asOptionalIds("movedAssetIds");
    if (movedAssetIds !== undefined) {
      out.movedAssetIds = movedAssetIds;
    }
    const offlineAssetIds = asOptionalIds("offlineAssetIds");
    if (offlineAssetIds !== undefined) {
      out.offlineAssetIds = offlineAssetIds;
    }
    return out;
  }
}

/**
 * Open a dedicated `DaemonClient` connection (`nodetool-server-assets` by
 * default) enforcing Q3 capability gating (`assets.unified.v1` + all required
 * capabilities) and return a ready-to-use `DaemonAssetBackend` plus `close()`.
 */
export async function createDaemonAssetBackendConnection(
  options: CreateDaemonAssetBackendConnectionOptions
): Promise<DaemonAssetBackendConnection> {
  const {
    ownerUserId,
    validateExternalPath,
    identity,
    want,
    requireCapabilities,
    ...connectRest
  } = options;

  if (ownerUserId !== undefined && ownerUserId !== LOCAL_USER_ID) {
    throw new AssetForbiddenError(
      `DaemonAssetBackend only serves local owner "${LOCAL_USER_ID}" (got "${ownerUserId}")`
    );
  }

  const mergedCaps = [
    ...new Set([
      ...DAEMON_ASSET_BACKEND_CAPABILITIES,
      ...(want ?? []),
      ...(requireCapabilities ?? [])
    ])
  ];

  let client: DaemonClient;
  try {
    client = await DaemonClient.connect({
      ...connectRest,
      identity: identity ?? {
        kind: "trusted",
        name: "nodetool-server-assets"
      },
      want: mergedCaps,
      requireCapabilities: mergedCaps
    });
  } catch (error) {
    mapDaemonError(error);
  }

  try {
    const backend = new DaemonAssetBackend(client, {
      ownerUserId,
      validateExternalPath
    });
    return {
      backend,
      client,
      async close(): Promise<void> {
        await client.close();
      }
    };
  } catch (error) {
    await client.close().catch(() => undefined);
    throw error;
  }
}
