/**
 * Single-user local daemon mode (T12) for `packages/websocket`.
 *
 * Keeps backend selection pure and testable (R8: multi-tenant servers never
 * start or connect to the single-user daemon), bridges the daemon's
 * `changes.subscribe` feed into `ResourceChangeBus` with self-echo suppression,
 * and flushes `ModelObserver` / `withHeldEffects` writes to the daemon so open
 * native apps receive live updates (R6).
 */

import { realpathSync, statSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { TRPCError } from "@trpc/server";
import type { FastifyReply, FastifyRequest } from "fastify";
import { createLogger } from "@nodetool-ai/config";
import {
  documentHistorySummarySchema,
  documentTransitionTypeSchema,
  documentUiHintTypeSchema
} from "@nodetool-ai/protocol";
import {
  DaemonCapability,
  type ChangeEvent,
  type DaemonError,
  type SqlBatchOptions,
  type SqlBatchResult,
  type SqlStatement,
  type SubscribeOptions,
  type Subscription,
  type WriteEvent
} from "@nodetool-ai/daemon-client";
import {
  ModelChangeEvent,
  ModelObserver,
  consumeCommittedDaemonTxEvent,
  enqueueDaemonTxEvent,
  isDaemonDb,
  isHeldNotificationCommittedOnDaemon,
  modelChangeToDaemonWriteEvent as sharedModelChangeToDaemonWriteEvent,
  type DBModel,
  type HeldNotification,
  type ModelChangeMeta
} from "@nodetool-ai/models";
import {
  resourceChangeBus,
  type ResourceBusSignal,
  type ResourceChange,
  type ResourceChangeBus
} from "./resource-change-bus.js";
import { ApiErrorCode } from "../error-codes.js";
import { throwApiError } from "../trpc/error-formatter.js";
import { denyWithStatus } from "./ws-upgrade.js";

const log = createLogger("nodetool.websocket.local-daemon-mode");

/** The sole owner ID served by a local single-user `nodetool-daemon`. */
export const LOCAL_DAEMON_OWNER_ID = "1";

/** Document and row kinds subscribed on `nodetool-daemon`'s `changes.subscribe` feed. */
export const DAEMON_SUBSCRIBE_KINDS = [
  "workflow",
  "timeline",
  "image_document",
  "storyboard",
  "script",
  "jsscript",
  "application",
  "game",
  "model3d",
  "text-document",
  "project",
  "asset",
  "entity",
  "setting",
  "thread",
  "message"
] as const;

const DAEMON_KIND_TO_RESOURCE_TYPE: Readonly<Record<string, string>> = {
  workflow: "workflow",
  timeline: "timelinesequence",
  image_document: "imagedocument",
  sketch: "imagedocument",
  storyboard: "storyboard",
  script: "script",
  jsscript: "jsscript",
  application: "application",
  game: "game",
  model3d: "model3d",
  "text-document": "text-document",
  project: "project",
  asset: "asset",
  entity: "entity",
  setting: "setting",
  thread: "thread",
  message: "message"
};

const RESOURCE_TYPE_TO_DAEMON_KIND: Readonly<Record<string, string>> = {
  workflow: "workflow",
  timelinesequence: "timeline",
  imagedocument: "image_document",
  sketch: "image_document",
  storyboard: "storyboard",
  script: "script",
  jsscript: "jsscript",
  application: "application",
  game: "game",
  model3d: "model3d",
  "text-document": "text-document",
  textdocument: "text-document",
  project: "project",
  asset: "asset",
  entity: "entity",
  setting: "setting",
  thread: "thread",
  message: "message"
};

export type ServerDatabaseBackend = "postgres" | "daemon" | "sqlite";

export type ServerDatabaseBackendReason =
  | "postgres_configured"
  | "transient_sqlite"
  | "multi_tenant_supabase"
  | "multi_tenant_oidc"
  | "multi_tenant_auth_enforced"
  | "multi_tenant_api_users"
  | "daemon_disabled_by_env"
  | "daemon_enabled_by_env"
  | "daemon_binary_available"
  | "daemon_binary_unavailable";

export interface ServerDatabaseBackendInput {
  /** Configured PostgreSQL connection URL, or null/undefined/empty when unset. */
  readonly postgresDatabaseUrl: string | null | undefined;
  /** True for `:memory:` or `""` SQLite targets. */
  readonly sqliteTransient: boolean;
  /** True when Supabase Auth (`SUPABASE_URL` + `SUPABASE_KEY`) is configured. */
  readonly supabaseMode: boolean;
  /** True when OIDC SSO (`OIDC_ISSUER` + `OIDC_CLIENT_ID`) is configured. */
  readonly oidcMode: boolean;
  /** True when authentication is enforced across multiple users. */
  readonly enforceAuth: boolean;
  /**
   * User IDs configured in `FileUserManager` (`USERS_FILE`), if any.
   * Any non-`"1"` user ID or multiple users disable single-user daemon mode (R8).
   */
  readonly apiUserIds: readonly string[];
  /** Raw `process.env.NODETOOL_DAEMON` value (`"0"`, `"1"`, or unset). */
  readonly daemonEnv: string | undefined;
  /** Whether a `nodetool-daemon` binary was discovered by `daemonBinary()`. */
  readonly hasDaemonBinary: boolean;
}

export interface ServerDatabaseBackendDecision {
  readonly backend: ServerDatabaseBackend;
  readonly reason: ServerDatabaseBackendReason;
}

/**
 * Whether this server deployment is a single-user local host (R8, `TS-2`, `TS-4`).
 *
 * Returns `false` for PostgreSQL deployments, Supabase Auth, OIDC SSO,
 * enforced authentication, or any `USERS_FILE` configuration with multiple
 * users or a non-`"1"` user ID — even when running on SQLite.
 */
export function isSingleUserLocalDeployment(
  input: Pick<
    ServerDatabaseBackendInput,
    | "postgresDatabaseUrl"
    | "supabaseMode"
    | "oidcMode"
    | "enforceAuth"
    | "apiUserIds"
  >
): boolean {
  if (
    typeof input.postgresDatabaseUrl === "string" &&
    input.postgresDatabaseUrl.trim().length > 0
  ) {
    return false;
  }
  if (input.supabaseMode || input.oidcMode || input.enforceAuth) {
    return false;
  }
  const uniqueApiUsers = new Set(
    input.apiUserIds.filter((id) => typeof id === "string" && id.length > 0)
  );
  if (
    uniqueApiUsers.size > 1 ||
    [...uniqueApiUsers].some((id) => id !== LOCAL_DAEMON_OWNER_ID)
  ) {
    return false;
  }
  return true;
}

/**
 * Decide which database backend `packages/websocket` opens at startup.
 *
 * Per R8 and T12, `"daemon"` is selected ONLY for an explicitly single-user
 * local SQLite deployment where every authenticated request resolves to owner
 * `"1"`. Any PostgreSQL deployment, transient SQLite target, OIDC/Supabase
 * auth deployment, multi-user / non-`"1"` API-user configuration, or
 * `NODETOOL_DAEMON=0` override stays on its direct database adapter.
 */
export function selectServerDatabaseBackend(
  input: ServerDatabaseBackendInput
): ServerDatabaseBackendDecision {
  if (
    typeof input.postgresDatabaseUrl === "string" &&
    input.postgresDatabaseUrl.trim().length > 0
  ) {
    return { backend: "postgres", reason: "postgres_configured" };
  }
  if (input.sqliteTransient) {
    return { backend: "sqlite", reason: "transient_sqlite" };
  }
  if (input.supabaseMode) {
    return { backend: "sqlite", reason: "multi_tenant_supabase" };
  }
  if (input.oidcMode) {
    return { backend: "sqlite", reason: "multi_tenant_oidc" };
  }
  if (input.enforceAuth) {
    return { backend: "sqlite", reason: "multi_tenant_auth_enforced" };
  }
  const uniqueApiUsers = new Set(
    input.apiUserIds.filter((id) => typeof id === "string" && id.length > 0)
  );
  if (
    uniqueApiUsers.size > 1 ||
    [...uniqueApiUsers].some((id) => id !== LOCAL_DAEMON_OWNER_ID)
  ) {
    return { backend: "sqlite", reason: "multi_tenant_api_users" };
  }
  if (input.daemonEnv === "0") {
    return { backend: "sqlite", reason: "daemon_disabled_by_env" };
  }
  if (input.daemonEnv === "1") {
    return { backend: "daemon", reason: "daemon_enabled_by_env" };
  }
  if (input.hasDaemonBinary) {
    return { backend: "daemon", reason: "daemon_binary_available" };
  }
  return { backend: "sqlite", reason: "daemon_binary_unavailable" };
}

/**
 * Common `onRequest` auth boundary guard for single-user daemon mode (R8, T12).
 *
 * Every authenticated request (FileUserManager, DB-backed AccessToken, OAuth
 * bearer, delegated token, or app session) must resolve to owner `"1"` while
 * the server is backed by `nodetool-daemon`. Any other owner is refused with
 * 403 and cleared from the request before any route or WebSocket handler runs.
 *
 * A guest is the one exception. They own nothing: every surface they reach
 * (`lib/guest-access.ts`) reads or saves a document of owner `"1"` after a
 * check of the grant that owner gave them.
 */
export async function enforceDaemonSingleUserOwner(
  req: FastifyRequest,
  reply: FastifyReply
): Promise<void> {
  if (!req.userId || reply.sent || !isDaemonDb()) {
    return;
  }
  if (req.userId === LOCAL_DAEMON_OWNER_ID || req.authKind === "guest") {
    return;
  }
  req.userId = null;
  req.authKind = null;
  req.authToken = null;
  req.appSession = null;
  req.nativeSessionId = null;
  req.nativeTokenExpiresAt = null;
  denyWithStatus(req, reply, 403, {
    error: "daemon_single_user_only"
  });
}

/** Normalize wire daemon document kind aliases (`"sketch"` -> `"image_document"`). */
export function normalizeDaemonDocumentKind(kind: string): string {
  return kind === "sketch" ? "image_document" : kind;
}

/** Map a daemon `ChangeEvent.kind` wire string to `ResourceChange.resource_type`. */
export function daemonKindToResourceType(kind: string): string {
  const normalized = normalizeDaemonDocumentKind(kind);
  return DAEMON_KIND_TO_RESOURCE_TYPE[normalized] ?? normalized;
}

/** Map a lowercased model class name (`resource_type`) to a daemon `WriteEvent.kind`, or null if unwatched. */
export function resourceTypeToDaemonKind(resourceType: string): string | null {
  return RESOURCE_TYPE_TO_DAEMON_KIND[resourceType] ?? null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Extract the client's `hello.instance` identifier from a `DaemonClient` (or a
 * mock with a public `instanceId` property) for self-echo suppression.
 */
export function resolveDaemonClientInstanceId(client: unknown): string | null {
  if (!isRecord(client)) {
    return null;
  }
  if (typeof client["instanceId"] === "string" && client["instanceId"].length > 0) {
    return client["instanceId"];
  }
  const input = client["input"];
  if (isRecord(input)) {
    const hello = input["hello"];
    if (isRecord(hello) && typeof hello["instance"] === "string" && hello["instance"].length > 0) {
      return hello["instance"];
    }
  }
  return null;
}

/**
 * Translate a daemon `ChangeEvent` into a `ResourceBusSignal` for live
 * WebSocket fanout, returning `null` when the event is an echo from our own
 * `writerInstance`.
 */
export function daemonChangeEventToResourceBusSignal(
  event: ChangeEvent,
  selfInstanceId?: string | null
): ResourceBusSignal | null {
  if (event.change === "resync" || event.change === "revoked") {
    return { type: "resource_resync" };
  }
  if (
    selfInstanceId &&
    event.writerInstance.length > 0 &&
    event.writerInstance === selfInstanceId
  ) {
    return null;
  }
  const resource: Record<string, unknown> = { id: event.id };
  if (event.projectId) {
    resource["project_id"] = event.projectId;
  }
  if (event.revision?.updatedAt) {
    resource["updated_at"] = event.revision.updatedAt;
  }
  const payload: ResourceChange = {
    resource_type: daemonKindToResourceType(event.kind),
    event: event.change,
    resource,
    owner_user_id: event.ownerId || LOCAL_DAEMON_OWNER_ID
  };
  if (event.writerInstance.length > 0) {
    payload.writer_instance = event.writerInstance;
  }
  if (Array.isArray(event.ops) && event.ops.length > 0) {
    payload.ops = event.ops;
  }
  if (typeof event.revision?.schemaVersion === "number") {
    payload.schema_version = event.revision.schemaVersion;
  }
  if (typeof event.revision?.rev === "number") {
    payload.revision = event.revision.rev;
  }
  if (typeof event.baseRev === "number") {
    payload.base_revision = event.baseRev;
  }
  if (typeof event.mutationId === "string" && event.mutationId.length > 0) {
    payload.mutation_id = event.mutationId;
  }
  if (event.transitionType !== undefined) {
    const parsedTransition = documentTransitionTypeSchema.safeParse(
      event.transitionType
    );
    if (parsedTransition.success) {
      payload.transition_type = parsedTransition.data;
    }
  }
  if (typeof event.deltaOmitted === "boolean") {
    payload.delta_omitted = event.deltaOmitted;
  }
  if (typeof event.deltaJson === "string" && event.deltaJson.length > 0 && !event.deltaOmitted) {
    try {
      const parsed: unknown = JSON.parse(event.deltaJson);
      if (isRecord(parsed)) {
        const delta: Record<string, unknown> = { ...parsed };
        if (delta["kind"] === "sketch") {
          delta["kind"] = "image_document";
        }
        payload.delta = delta;
      } else {
        payload.delta_omitted = true;
      }
    } catch {
      payload.delta_omitted = true;
    }
  }
  if (event.history !== undefined) {
    const parsedHistory = documentHistorySummarySchema.safeParse(event.history);
    if (parsedHistory.success) {
      payload.history = parsedHistory.data;
    }
  }
  if (event.uiHint !== undefined) {
    const parsedHintType = documentUiHintTypeSchema.safeParse(event.uiHint.hintType);
    if (parsedHintType.success) {
      payload.ui_hint = {
        hintType: parsedHintType.data,
        payload: event.uiHint.payload
      };
    }
  }
  return payload;
}

/**
 * Translate a `ModelObserver` notification into a daemon `WriteEvent`, or null
 * when the model is not one of the daemon-watched resource kinds.
 */
export function modelChangeToDaemonWriteEvent(
  instance: DBModel,
  event: ModelChangeEvent,
  meta?: ModelChangeMeta
): WriteEvent | null {
  return sharedModelChangeToDaemonWriteEvent(instance, event, meta);
}

export interface DaemonChangeFeedClient {
  readonly instanceId?: string;
  subscribe(options: SubscribeOptions): Promise<Subscription>;
}

export interface DaemonChangeFeedBridgeOptions {
  /** Target bus for local delivery. Defaults to `resourceChangeBus`. */
  readonly bus?: ResourceChangeBus;
  /** Override for self-echo suppression (`event.writerInstance === selfInstanceId`). */
  readonly selfInstanceId?: string | null;
  /** Override for subscribed kinds. Defaults to `DAEMON_SUBSCRIBE_KINDS`. */
  readonly kinds?: readonly string[];
  /** Optional hook called on subscription errors. */
  readonly onError?: (error: DaemonError) => void;
}

export interface DaemonChangeFeedBridge {
  /** Unsubscribe from the daemon change feed. Idempotent. */
  stop(): Promise<void>;
}

/**
 * Subscribe to the daemon's `changes.subscribe` feed and forward external
 * `ChangeEvent`s into `ResourceChangeBus` (`deliverLocal` / `resync`),
 * suppressing echoes from our own `writerInstance`.
 */
export async function startDaemonChangeFeedBridge(
  client: DaemonChangeFeedClient,
  options: DaemonChangeFeedBridgeOptions = {}
): Promise<DaemonChangeFeedBridge> {
  const bus = options.bus ?? resourceChangeBus;
  const selfInstanceId =
    options.selfInstanceId !== undefined
      ? options.selfInstanceId
      : resolveDaemonClientInstanceId(client);
  const kinds = options.kinds ? [...options.kinds] : [...DAEMON_SUBSCRIBE_KINDS];
  let stopped = false;
  let resyncEmittedThisTurn = false;

  const subscription = await client.subscribe({
    kinds,
    onEvent: (event) => {
      if (stopped) {
        return;
      }
      const signal = daemonChangeEventToResourceBusSignal(event, selfInstanceId);
      if (!signal) {
        return;
      }
      if ("type" in signal) {
        if (!resyncEmittedThisTurn) {
          resyncEmittedThisTurn = true;
          bus.resync();
          queueMicrotask(() => {
            resyncEmittedThisTurn = false;
          });
        }
      } else {
        bus.deliverLocal(signal);
      }
    },
    onError: (error) => {
      if (stopped) {
        return;
      }
      if (options.onError) {
        options.onError(error);
      } else {
        log.warn("Daemon change feed subscription error", {
          code: error.code,
          message: error.message
        });
      }
    }
  });

  return {
    async stop(): Promise<void> {
      if (stopped) {
        return;
      }
      stopped = true;
      resyncEmittedThisTurn = false;
      await subscription.unsubscribe().catch(() => undefined);
    }
  };
}

export interface DaemonEventFlushClient {
  sqlBatch?(
    statements: readonly SqlStatement[],
    options?: SqlBatchOptions
  ): Promise<SqlBatchResult>;
  call?(
    method: string,
    params?: Record<string, unknown>
  ): Promise<{ result: unknown; payload?: Uint8Array }>;
}

async function publishWriteEventsToDaemon(
  client: DaemonEventFlushClient,
  events: readonly WriteEvent[]
): Promise<void> {
  if (events.length === 0) {
    return;
  }
  if (typeof client.sqlBatch === "function") {
    await client.sqlBatch([], { events });
    return;
  }
  if (typeof client.call === "function") {
    await client.call("sql.batch", { statements: [], events: [...events] });
  }
}

/**
 * Flush `withHeldEffects` notifications to `nodetool-daemon` as `WriteEvent`s.
 *
 * Notifications already attached to the originating `sql.tx.commit` by
 * `withHeldEffects` are skipped so no duplicate post-commit `sql.batch` is
 * emitted. When called inside an active daemon transaction, events are attached
 * to that transaction's `sql.tx.commit` instead of a separate batch.
 */
export async function flushHeldNotificationsToDaemon(
  client: DaemonEventFlushClient,
  held: readonly HeldNotification[]
): Promise<void> {
  const events: WriteEvent[] = [];
  for (const item of held) {
    if (isHeldNotificationCommittedOnDaemon(item)) {
      continue;
    }
    const writeEvent = modelChangeToDaemonWriteEvent(
      item.instance,
      item.event,
      item.meta
    );
    if (!writeEvent) {
      continue;
    }
    if (enqueueDaemonTxEvent(writeEvent)) {
      continue;
    }
    if (consumeCommittedDaemonTxEvent(writeEvent)) {
      continue;
    }
    events.push(writeEvent);
  }
  await publishWriteEventsToDaemon(client, events);
}

export interface DaemonModelFlushBridgeOptions {
  /** Only flush while `isDaemonDb()` is true. Defaults to `true`. */
  readonly requireDaemonDb?: boolean;
  /** Optional error callback for async flush failures. */
  readonly onError?: (error: unknown) => void;
}

export interface DaemonModelFlushBridge {
  /** Unsubscribe from `ModelObserver` and cancel any pending flush. */
  stop(): void;
  /** Drain all currently queued events immediately. */
  flush(): Promise<void>;
}

/**
 * Subscribe to `ModelObserver` and forward server model writes to
 * `nodetool-daemon`:
 * - Inside a daemon SQL transaction (`withTransaction`), queues the event onto
 *   the active transaction lease so `sql.tx.commit` publishes it atomically
 *   (and savepoint/transaction rollbacks discard it).
 * - Outside a transaction (standalone writes or replayed `withHeldEffects`),
 *   coalesces notifications in a microtask and publishes them via `sql.batch`.
 */
export function startDaemonModelFlushBridge(
  client: DaemonEventFlushClient,
  options: DaemonModelFlushBridgeOptions = {}
): DaemonModelFlushBridge {
  const requireDaemon = options.requireDaemonDb ?? true;
  let stopped = false;
  let pending: WriteEvent[] = [];
  let scheduled = false;
  let inFlight: Promise<void> = Promise.resolve();

  const drain = (): Promise<void> => {
    scheduled = false;
    if (stopped || pending.length === 0) {
      pending = [];
      return inFlight;
    }
    const batch = pending;
    pending = [];
    const run = inFlight.then(async () => {
      if (stopped) {
        return;
      }
      try {
        await publishWriteEventsToDaemon(client, batch);
      } catch (error) {
        if (options.onError) {
          options.onError(error);
        } else {
          log.warn("Failed to flush model change events to daemon", {
            count: batch.length,
            error: error instanceof Error ? error.message : String(error)
          });
        }
      }
    });
    inFlight = run;
    return run;
  };

  const onModelChange = (
    instance: DBModel,
    event: ModelChangeEvent,
    meta?: ModelChangeMeta
  ): void => {
    if (stopped) {
      return;
    }
    if (requireDaemon && !isDaemonDb()) {
      return;
    }
    const writeEvent = modelChangeToDaemonWriteEvent(instance, event, meta);
    if (!writeEvent) {
      return;
    }
    if (enqueueDaemonTxEvent(writeEvent)) {
      return;
    }
    if (consumeCommittedDaemonTxEvent(writeEvent)) {
      return;
    }
    pending.push(writeEvent);
    if (!scheduled) {
      scheduled = true;
      queueMicrotask(() => {
        void drain();
      });
    }
  };

  ModelObserver.subscribe(onModelChange);

  return {
    stop(): void {
      if (stopped) {
        return;
      }
      stopped = true;
      pending = [];
      scheduled = false;
      ModelObserver.unsubscribe(onModelChange);
    },
    async flush(): Promise<void> {
      await drain();
    }
  };
}

/** Structural subset of `DaemonClient` used to forward `triggers.v1` RPCs. */
export interface DaemonTriggersClient {
  call(
    method: string,
    params?: Record<string, unknown>
  ): Promise<{ result: unknown }>;
}

export interface DaemonTriggerOwnership {
  readonly daemonOwnsLocalTriggers: boolean;
  readonly triggerServiceOptions: {
    readonly scheduler?: false;
    readonly fileWatch?: false;
  };
}

let activeDaemonTriggersClient: DaemonTriggersClient | null = null;

/** Install or clear the daemon client that owns local trigger scheduling (`triggers.v1`). */
export function setDaemonTriggersClient(
  client: DaemonTriggersClient | null
): void {
  activeDaemonTriggersClient = client;
}

/** Return the active daemon triggers client when `triggers.v1` owns local scheduling. */
export function getDaemonTriggersClient(): DaemonTriggersClient | null {
  return activeDaemonTriggersClient;
}

/**
 * Determine whether `nodetool-daemon` owns local trigger scheduling for this
 * server process and update the active daemon triggers client accordingly.
 *
 * The daemon only advertises `triggers.v1` when both `nodetool-scheduler` and
 * the native runner (`nodetool-graph-runner` + guest bundle) are discoverable.
 * When `triggers.v1` is absent (for example in an Electron build that ships
 * `nodetool-daemon` without `nodetool-graph-runner`), Node keeps its local
 * scheduler and file-watch adapters active and leaves the daemon triggers
 * client unset.
 */
export function resolveDaemonTriggerOwnership(
  client: (DaemonTriggersClient & { readonly capabilities: ReadonlySet<string> }) | null
): DaemonTriggerOwnership {
  const daemonOwnsLocalTriggers =
    client !== null && client.capabilities.has(DaemonCapability.triggers);
  setDaemonTriggersClient(daemonOwnsLocalTriggers ? client : null);
  return {
    daemonOwnsLocalTriggers,
    triggerServiceOptions: daemonOwnsLocalTriggers
      ? { scheduler: false, fileWatch: false }
      : {}
  };
}

export interface DaemonTriggerRpcErrorOptions {
  readonly validationAsInvalidInput?: boolean;
  readonly conflictAsAlreadyExists?: boolean;
}

/**
 * Call a `triggers.v1` / `jobs.cancel` RPC on `nodetool-daemon` and translate
 * daemon wire refusals into the tRPC / API errors expected by trigger routers.
 */
export async function callDaemonTriggersRpc(
  client: DaemonTriggersClient,
  method: string,
  params: Record<string, unknown>,
  options: DaemonTriggerRpcErrorOptions = {}
): Promise<unknown> {
  try {
    const reply = await client.call(method, params);
    return reply.result;
  } catch (error) {
    if (isRecord(error) && typeof error.code === "string") {
      const message =
        typeof error.message === "string" && error.message.length > 0
          ? error.message
          : `Daemon trigger RPC ${method} failed`;
      switch (error.code) {
        case "not_found":
          throwApiError(ApiErrorCode.NOT_FOUND, message);
          break;
        case "validation":
          if (options.validationAsInvalidInput) {
            throwApiError(ApiErrorCode.INVALID_INPUT, message);
          }
          throw new TRPCError({ code: "BAD_REQUEST", message });
        case "conflict":
          if (options.conflictAsAlreadyExists) {
            throwApiError(ApiErrorCode.ALREADY_EXISTS, message);
          }
          throw new TRPCError({ code: "CONFLICT", message });
        case "forbidden":
          throwApiError(ApiErrorCode.FORBIDDEN, message);
          break;
        default:
          break;
      }
    }
    throw error;
  }
}

/**
 * Canonicalize a filesystem path even when the leaf file (or nested parent
 * directories) does not exist yet — matching C++ `std::filesystem::weakly_canonical`.
 * Case-folding is applied ONLY on Windows (never blindly on POSIX/macOS, where
 * case-sensitive APFS volumes exist).
 */
export function canonicalizePathForComparison(filePath: string): string {
  const abs = resolvePath(filePath);
  const tail: string[] = [];
  let cursor = abs;
  while (true) {
    try {
      const real = realpathSync.native(cursor);
      const joined = tail.length > 0 ? join(real, ...tail.reverse()) : real;
      return process.platform === "win32" ? joined.toLowerCase() : joined;
    } catch {
      const parent = dirname(cursor);
      if (parent === cursor) {
        return process.platform === "win32" ? abs.toLowerCase() : abs;
      }
      tail.push(cursor.slice(parent.length).replace(/^[/\\]+/, ""));
      cursor = parent;
    }
  }
}

/**
 * Compare two file paths by OS file identity `(dev, ino)` when both files exist
 * on disk (handling case-insensitive APFS, case-sensitive APFS, hardlinks, and
 * symlinks accurately), falling back to canonical path comparison otherwise.
 */
function sameVectorDatabaseFile(a: string, b: string): boolean {
  try {
    const statA = statSync(a, { bigint: true });
    const statB = statSync(b, { bigint: true });
    return statA.dev === statB.dev && statA.ino === statB.ino;
  } catch {
    return (
      canonicalizePathForComparison(a) === canonicalizePathForComparison(b)
    );
  }
}

export interface DaemonVectorStoreClientInfo {
  readonly capabilities: ReadonlySet<string>;
  readonly vectorDatabase?: string;
  readonly welcome?: { readonly vectorDatabase?: string };
}

export interface DaemonVectorStoreDecision {
  readonly useDaemon: boolean;
  readonly daemonVectorDb: string | null;
  readonly expectedVectorDb: string;
  readonly reason:
    | "matched"
    | "missing_capability"
    | "missing_vector_database"
    | "path_mismatch";
}

/**
 * Decide whether the server may delegate `getDefaultStore()` to the connected
 * daemon's `vectors` database (W2-15). Requires both `sql.vectors.v1` and a
 * `welcome.vectorDatabase` canonical path matching `expectedVectorDbPath`
 * (`getDefaultVectorstoreDbPath()`), so a custom `DB_PATH` without
 * `VECTORSTORE_DB_PATH` can never silently hide existing vector collections.
 */
export function shouldUseDaemonVectorStore(
  client: DaemonVectorStoreClientInfo,
  expectedVectorDbPath: string
): DaemonVectorStoreDecision {
  const expectedVectorDb = resolvePath(expectedVectorDbPath);
  if (!client.capabilities.has(DaemonCapability.sqlVectors)) {
    return {
      useDaemon: false,
      daemonVectorDb: null,
      expectedVectorDb,
      reason: "missing_capability"
    };
  }
  const rawDaemonVectorDb =
    client.vectorDatabase ?? client.welcome?.vectorDatabase;
  if (typeof rawDaemonVectorDb !== "string" || rawDaemonVectorDb.trim().length === 0) {
    return {
      useDaemon: false,
      daemonVectorDb: null,
      expectedVectorDb,
      reason: "missing_vector_database"
    };
  }
  const daemonVectorDb = rawDaemonVectorDb.trim();
  const samePath = sameVectorDatabaseFile(daemonVectorDb, expectedVectorDb);
  return {
    useDaemon: samePath,
    daemonVectorDb,
    expectedVectorDb,
    reason: samePath ? "matched" : "path_mismatch"
  };
}
