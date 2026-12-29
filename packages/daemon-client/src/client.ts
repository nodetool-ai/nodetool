// One connection to the daemon of one data folder (daemon.md 4.4, 4.7, 4.10
// and 11.2), the TypeScript twin of native/daemon/client/src/client.cpp:
// requests with payloads, cancel, goodbye, change-feed subscriptions and sql.v1.

import { randomBytes } from "node:crypto";
import { basename, dirname } from "node:path";

import { discover, type Connected, type DiscoveryInput } from "./discovery.js";
import type { DaemonSocket } from "./windows-pipe.js";
import { endpointFor, type EndpointPlatformDeps } from "./endpoint.js";
import { ClientErrorCode, DaemonError } from "./errors.js";
import {
  boundsAfterWelcome,
  boundsBeforeWelcome,
  encodeFrame,
  encodeFrameParts,
  FrameDecoder,
  FrameError,
  FrameType,
  headerText,
  isWellFormed,
  MAX_HEADER_BYTES,
  type Frame
} from "./frame.js";
import {
  cancelHeader,
  DaemonCapability,
  goodbyeHeader,
  helloHeader,
  parseEventFrame,
  parseGoodbye,
  parseResponse,
  parseSubscribeResult,
  requestText,
  SHIPPED_DAEMON_VERSION,
  subscribeParamsHeader,
  WIRE_VERSION,
  type ChangeEvent,
  type FeedCursor,
  type Hello,
  type Priority,
  type Welcome,
  type WriteEvent
} from "./messages.js";
import {
  decodeDocumentReply,
  stripUndefinedFields,
  type DaemonDocumentApplyBatchParams,
  type DaemonDocumentApplyOpParams,
  type DaemonDocumentCheckpointOutcome,
  type DaemonDocumentCheckpointParams,
  type DaemonDocumentCommitPatchParams,
  type DaemonDocumentDeltasSinceParams,
  type DaemonDocumentDeltasSinceResult,
  type DaemonDocumentMutationOutcome,
  type DaemonDocumentsCallOptions,
  type DaemonDocumentsClient,
  type DaemonDocumentSnapshotParams,
  type DaemonDocumentSnapshotResult,
  type DaemonDocumentUiHintParams,
  type DaemonDocumentUndoParams
} from "./documents.js";
import {
  buildRowsWriteParams,
  parseRowsWriteResult,
  type RowsWriteFileOp,
  type RowsWriteParams,
  type RowsWriteResult
} from "./rows.js";
import {
  encodeSqlParams,
  isSqlTransactionClosedError,
  parseSqlBatchResult,
  parseSqlExecResult,
  parseSqlQueryResult,
  parseSqlTxBeginResult,
  type SqlBatchResult,
  type SqlDatabase,
  type SqlExecResult,
  type SqlQueryResult,
  type SqlSavepointAction,
  type SqlStatement,
  type SqlTxLease,
  type SqlValue
} from "./sql.js";

export interface DaemonIdentity {
  kind: "trusted";
  name: string;
}

export interface ConnectOptions {
  /** The data folder of the daemon. Required unless `database` is supplied. */
  dataDir?: string;
  /** Full path to the SQLite database file (derives `dataDir` and `fileName`). */
  database?: string;
  /** Database file name inside `dataDir` (default: `nodetool.sqlite3`). */
  fileName?: string;
  identity: DaemonIdentity;
  /** Capabilities the caller requires on initial connect and every reconnect. */
  want?: string[];
  /**
   * Capabilities the caller requires on initial connect and every reconnect.
   * Merged with `want`; rejects with `missing_capability` if the initial daemon
   * or any replacement daemon after reconnect does not advertise every entry.
   */
  requireCapabilities?: readonly string[];
  /** The nodetool-daemon binary to start. Default: NODETOOL_DAEMON_PATH, then beside process.execPath. */
  daemonPath?: string;
  /** Default true: start the daemon when no endpoint answers. */
  start?: boolean;
  /** Arguments after `serve --database <path> --status <fd>`, for tests. */
  daemonArgs?: string[];
  /** Shipped daemon version advertised in `hello` and used for §6.5 upgrade handoff (default {@link SHIPPED_DAEMON_VERSION}). */
  daemonVersion?: string;
  /**
   * Optional immutable environment snapshot threaded through endpoint lookup,
   * daemon binary resolution, and cold-start launch without mutating `process.env` (`ASTRA2-3`).
   */
  env?: Readonly<NodeJS.ProcessEnv>;
  /**
   * When true, call `socket.unref()` while the client is idle (no pending or
   * open requests, no active subscriptions, no active SQL transactions, and not
   * closing) and `socket.ref()` whenever work resumes. Useful for one-shot CLIs.
   */
  unrefWhenIdle?: boolean;
}

export interface CallOptions {
  signal?: AbortSignal;
  /** The client deadline (4.7). Default, also for 0 or less: 30 s, and 60 s for long file/write operations. */
  timeoutMs?: number;
  /** 0 interactive, 1 default, 2 background. */
  priority?: Priority;
  /**
   * Capabilities that the active daemon connection must advertise right before
   * sending this call (including after a reconnect). Rejects with
   * `missing_capability` without writing the request if any entry is absent.
   */
  requireCapabilities?: readonly string[];
  /**
   * Optional synchronous guard invoked right before the call is written on the
   * active socket (both initial send and any reconnect retry). Throwing aborts
   * the call without writing to the socket (W2-15).
   */
  assertWelcome?: (welcome: Welcome) => void;
}

export interface CallResult {
  result: unknown;
  /** The response payload. Absent when the response carried no bytes. */
  payload?: Uint8Array;
}

export interface SubscribeOptions {
  kinds: string[];
  projectId?: string;
  id?: string;
  since?: FeedCursor;
  onEvent: (event: ChangeEvent) => void;
  onError?: (error: DaemonError) => void;
}

export interface Subscription {
  /** Unsubscribe from the daemon. Idempotent. */
  unsubscribe(): Promise<void>;
  /** Last applied feed cursor, or null before the first subscribe answer. */
  readonly cursor: FeedCursor | null;
}

export interface SqlQueryOptions extends CallOptions {
  txId?: string;
  database?: SqlDatabase;
}

export interface SqlExecOptions extends CallOptions {
  txId?: string;
  events?: readonly WriteEvent[];
  database?: SqlDatabase;
}

export interface SqlBatchOptions extends CallOptions {
  files?: readonly RowsWriteFileOp[];
  events?: readonly WriteEvent[];
  database?: SqlDatabase;
}

export interface SqlTxBeginOptions extends CallOptions {
  database?: SqlDatabase;
}

export interface SqlTxCommitOptions extends CallOptions {
  files?: readonly RowsWriteFileOp[];
  events?: readonly WriteEvent[];
}

export interface SqlTransactionContext {
  readonly txId: string;
  readonly idleTimeoutMs: number;
  readonly maxDurationMs: number;
  query(sql: string, params?: readonly SqlValue[], options?: Omit<SqlQueryOptions, "txId" | "database">): Promise<SqlQueryResult>;
  exec(sql: string, params?: readonly SqlValue[], options?: Omit<SqlExecOptions, "txId" | "events" | "database">): Promise<SqlExecResult>;
  savepoint(action: SqlSavepointAction, name: string, options?: CallOptions): Promise<void>;
  addEvents(events: readonly WriteEvent[]): void;
}

/** The owner id of a local daemon (`app_host.h:50`). */
export const LOCAL_USER_ID = "1";

const START_TIMEOUT_MS = 10_000;
const MAX_LAUNCHES = 5;
const REQUEST_TIMEOUT_MS = 30_000;
const SAVE_TIMEOUT_MS = 60_000;
const BACKOFF_MIN_MS = 50;
const BACKOFF_MAX_MS = 2_000;
// After `goodbye {reason: "upgrade"}` the client starts no daemon for 5 s (6.5).
const UPGRADE_WINDOW_MS = 5_000;
const CLOSE_WAIT_MS = 2_000;
// The longest delay setTimeout keeps. A longer one fires at once.
const MAX_TIMER_MS = 2_147_483_647;

// How the client treats an in-flight request when the connection is lost (4.10).
type Repeat = "read" | "save" | "import" | "write" | "internal";

const SAVE_TIMEOUT_METHODS = new Set([
  "documents.save",
  "documents.applyOp",
  "documents.applyBatch",
  "documents.commitPatch",
  "documents.undo",
  "documents.redo",
  "documents.checkpoint",
  "assets.import",
  "assets.replaceBytes",
  "rows.write",
  "assets.copyToProject",
  "assets.moveToProject",
  "assets.collectLinked",
  "assets.rescan"
]);

const READ_METHODS = new Set([
  "documents.load",
  "documents.getSnapshot",
  "documents.getDeltasSince",
  "documents.versions",
  "documents.version",
  "settings.list",
  "settings.get",
  "settings.toolRules",
  "daemon.status",
  "secrets.list",
  "secrets.get",
  "assets.localPath",
  "projects.documentByFile",
  "rows.get",
  "rows.getMany",
  "rows.list",
  "rows.loadDocument",
  "runs.list",
  "runs.get",
  "runs.trace",
  "runs.logs",
  "workflows.examples",
  "workflows.example",
  "workflows.exampleThumbnail",
  "triggers.listByWorkflow",
  "triggers.running",
  "jobs.triggersRunning"
]);

const utf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function nonEmptyStringField(params: unknown, key: string): string | undefined {
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    return undefined;
  }
  const value = (params as Record<string, unknown>)[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function hasNonEmptyStringField(params: unknown, key: string): boolean {
  return nonEmptyStringField(params, key) !== undefined;
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Resolve `rows.write` retryability from the effective body the daemon will
 * execute (non-empty payload takes precedence over header params, matching
 * `Daemon::acceptRowsWrite`). Rejects inconsistent header vs payload
 * `mutationId` with `validation`.
 */
function resolveRowsWriteRepeat(paramsText: string, payload: Uint8Array): Repeat {
  const headerObj = parseJsonObject(paramsText);
  const headerMutationId = nonEmptyStringField(headerObj, "mutationId");
  if (payload.length === 0) {
    return headerMutationId !== undefined ? "save" : "write";
  }
  let payloadText: string;
  try {
    payloadText = utf8Decoder.decode(payload);
  } catch {
    return "write";
  }
  const payloadObj = parseJsonObject(payloadText);
  if (payloadObj === null) {
    return "write";
  }
  const hasPayloadMutationKey = Object.prototype.hasOwnProperty.call(payloadObj, "mutationId");
  const payloadMutationId = nonEmptyStringField(payloadObj, "mutationId");
  if (headerMutationId !== undefined && hasPayloadMutationKey && payloadMutationId !== headerMutationId) {
    throw new DaemonError(
      ClientErrorCode.validation,
      "rows.write header mutationId does not match payload mutationId"
    );
  }
  return payloadMutationId !== undefined ? "save" : "write";
}

// The repeat classes of client.cpp and daemon-generic-store.md 3.8.
// `sql.query` is retryable only without `txId`; `sql.exec`, `sql.batch` and
// `sql.tx.*` never retry on reconnect. `rows.write` retryability is derived
// from the serialized body the daemon will actually execute.
const LIVE_DOCUMENT_MUTATION_METHODS = new Set([
  "documents.applyOp",
  "documents.applyBatch",
  "documents.commitPatch",
  "documents.undo",
  "documents.redo"
]);

function repeatOf(method: string, paramsText: string, payload: Uint8Array): Repeat {
  if (method === "documents.save") {
    return "save";
  }
  if (LIVE_DOCUMENT_MUTATION_METHODS.has(method)) {
    const headerObj = parseJsonObject(paramsText);
    return hasNonEmptyStringField(headerObj, "mutationId") ? "save" : "write";
  }
  if (method === "rows.write") {
    return resolveRowsWriteRepeat(paramsText, payload);
  }
  if (method === "assets.import") {
    return "import";
  }
  if (method === "sql.query" || method === "mutations.find") {
    const headerObj = parseJsonObject(paramsText);
    return hasNonEmptyStringField(headerObj, "txId") ? "write" : "read";
  }
  return READ_METHODS.has(method) ? "read" : "write";
}

function syntheticResyncEvent(kind: string, id: string | undefined, projectId: string | undefined): ChangeEvent {
  return {
    kind,
    id: id ?? "",
    projectId: projectId ?? null,
    change: "resync",
    revision: null,
    writerInstance: "",
    ownerId: ""
  };
}

// The first `want` entry that the welcome does not list.
function missingCapability(welcome: Welcome, want: readonly string[]): string | undefined {
  return want.find((capability) => !welcome.capabilities.includes(capability));
}

function lacks(capability: string): DaemonError {
  return new DaemonError(ClientErrorCode.missingCapability, `this daemon lacks ${capability}`, { capability });
}

interface Pending {
  localId: number;
  method: string;
  /** The compact JSON of the params, checked once at the call. */
  paramsText: string;
  payload: Uint8Array;
  priority: Priority;
  repeat: Repeat;
  requireCapabilities: readonly string[];
  assertWelcome: ((welcome: Welcome) => void) | undefined;
  /** 0: waiting for credit or for a connection. */
  wireId: number;
  /** True once the request has been written to a daemon socket at least once (W2-1). */
  everSent: boolean;
  /** The caller has its result. The id still holds credit until the response. */
  finished: boolean;
  /** An assets.import sent a second time (4.10). */
  resent: boolean;
  timer: NodeJS.Timeout | undefined;
  detach: (() => void) | undefined;
  /** Synchronous hook invoked before promise resolution (used for subscribe responses). */
  onSettled?: (outcome: CallResult | DaemonError) => void;
  resolve: (value: CallResult) => void;
  reject: (error: DaemonError) => void;
}

interface ActiveSubscription {
  localSubId: number;
  kinds: string[];
  projectId: string | undefined;
  id: string | undefined;
  initialSince: FeedCursor | undefined;
  applied: FeedCursor | null;
  wireSub: number;
  subscribing: boolean;
  firstAnswer: boolean;
  unsubscribed: boolean;
  onEvent: (event: ChangeEvent) => void;
  onError: ((error: DaemonError) => void) | undefined;
  handle: Subscription;
  initialResolve: ((handle: Subscription) => void) | undefined;
  initialReject: ((error: DaemonError) => void) | undefined;
}

/**
 * One connection to the daemon of one data folder. Calls can be pipelined,
 * and responses arrive in any order. Single-threaded: every method runs on the
 * event loop that created the client.
 */
export class DaemonClient {
  private readonly reconnectListeners = new Set<() => void>();

  /** Re-establish connection-scoped state after a successful reconnect. */
  onReconnect(listener: () => void): () => void {
    this.reconnectListeners.add(listener);
    return () => this.reconnectListeners.delete(listener);
  }

  private socket: DaemonSocket | null = null;
  get connected(): boolean {
    return !this.closed && this.socket !== null && !this.socket.destroyed;
  }
  private decoder = new FrameDecoder();
  private welcomeValue: Welcome;
  private capabilitySet: ReadonlySet<string>;
  private nextLocalId = 1;
  private nextWireId = 1;
  private nextSubId = 1;
  // By local id, in call order.
  private readonly pending = new Map<number, Pending>();
  // Wire id -> local id and payload bytes, for the ids that hold credit.
  private readonly open = new Map<number, { localId: number; bytes: number }>();
  private openBytes = 0;
  // Active change-feed subscriptions by localSubId, and by current daemon wireSub.
  private readonly subscriptions = new Map<number, ActiveSubscription>();
  private readonly subsByWireId = new Map<number, ActiveSubscription>();
  // Active SQL transaction lease IDs on this connection (kept ref'd when unrefWhenIdle is set).
  private readonly activeTxIds = new Set<string>();
  private readonly unrefWhenIdle: boolean;
  private closed = false;
  private closePromise: Promise<void> | null = null;
  // A discovery runs. The timer below is the backoff wait before the next one.
  private discovering = false;
  private reconnectTimer: NodeJS.Timeout | undefined;
  // Aborted by close(): stops a discovery that runs, so no daemon starts after close().
  private readonly stop = new AbortController();
  private backoffMs = BACKOFF_MIN_MS;
  private upgradeUntil = 0;

  private constructor(
    private readonly input: DiscoveryInput,
    session: Connected,
    unrefWhenIdle: boolean
  ) {
    this.unrefWhenIdle = unrefWhenIdle;
    this.welcomeValue = session.welcome;
    this.capabilitySet = new Set(session.welcome.capabilities);
    this.adopt(session);
  }

  /**
   * Discovery and on-demand start (6.2). Rejects with `missing_capability`
   * before any request when a `want` entry is not in the daemon's
   * capabilities, and with the codes of {@link ClientErrorCode} when no
   * daemon can serve the folder.
   */
  static async connect(options: ConnectOptions): Promise<DaemonClient> {
    if (options.identity?.kind !== "trusted" || !options.identity.name) {
      throw new DaemonError(ClientErrorCode.validation, "identity must be {kind: \"trusted\", name}");
    }
    const resolvedDataDir = options.database ? dirname(options.database) : options.dataDir;
    if (!resolvedDataDir) {
      throw new DaemonError(ClientErrorCode.validation, "connect requires dataDir or database");
    }
    const resolvedFileName = options.fileName ?? (options.database ? basename(options.database) : undefined);
    const envSnapshot: Readonly<NodeJS.ProcessEnv> | undefined =
      options.env !== undefined ? Object.freeze({ ...options.env }) : undefined;
    const endpointDeps: EndpointPlatformDeps = {
      createDir: options.start !== false
    };
    if (envSnapshot !== undefined) {
      endpointDeps.env = envSnapshot;
    }
    const endpoint = await endpointFor(resolvedDataDir, resolvedFileName, endpointDeps);
    const want = [...new Set([...(options.want ?? []), ...(options.requireCapabilities ?? [])])];
    const hello: Hello = {
      protocol: { min: WIRE_VERSION, max: WIRE_VERSION },
      client: {
        name: options.identity.name,
        version: "",
        pid: process.pid,
        daemonVersion: options.daemonVersion ?? SHIPPED_DAEMON_VERSION
      },
      database: endpoint.database,
      instance: randomBytes(16).toString("hex"),
      userId: LOCAL_USER_ID,
      app: { kind: "trusted", name: options.identity.name },
      want
    };
    try {
      encodeFrame({ type: FrameType.hello, header: helloHeader(hello), payload: new Uint8Array() }, boundsBeforeWelcome());
    } catch (error) {
      throw new DaemonError(ClientErrorCode.validation, `the identity does not fit a hello frame: ${(error as Error).message}`);
    }
    const input: DiscoveryInput = {
      endpoint,
      hello,
      start: options.start ?? true,
      daemonArgs: [...(options.daemonArgs ?? [])],
      startTimeoutMs: START_TIMEOUT_MS,
      maxLaunches: MAX_LAUNCHES
    };
    if (options.daemonPath !== undefined) {
      input.daemonPath = options.daemonPath;
    }
    if (envSnapshot !== undefined) {
      input.env = envSnapshot;
    }
    const session = await discover(input);
    // The daemon refuses a missing capability at hello. This check also holds for a daemon that does not.
    const missing = missingCapability(session.welcome, want);
    if (missing !== undefined) {
      session.socket.destroy();
      throw lacks(missing);
    }
    return new DaemonClient(input, session, options.unrefWhenIdle === true);
  }

  /** The capabilities of the current connection's welcome. */
  get capabilities(): ReadonlySet<string> {
    return this.capabilitySet;
  }

  /** The welcome of the current connection. */
  get welcome(): Welcome {
    return this.welcomeValue;
  }

  /** Canonical vector database path advertised in `welcome`, when `sql.vectors.v1` is active (W2-15). */
  get vectorDatabase(): string | undefined {
    return this.welcomeValue.vectorDatabase;
  }

  /** This client session's 32-hex writer instance id sent in `hello`. */
  get instance(): string {
    return this.input.hello.instance;
  }

  /**
   * One request (4.4). A daemon error answer rejects with a DaemonError that
   * carries the daemon's code and `data` as `details`. After a lost
   * connection the client reconnects and sends reads and documents.save
   * again, and assets.import once more with the same handle. Any other write
   * rejects with `offline` and `{subject: "outcome_unknown"}` (4.10). After
   * a protocol violation of the daemon, a sent request rejects with
   * `protocol` and is not sent again (4.2). An
   * aborted signal rejects with `cancelled` and sends `cancel`: a request
   * that already runs still completes in the daemon. The client copies
   * `payload` at the call, so the caller can reuse its buffer.
   */
  call(method: string, params: unknown = {}, payload?: Uint8Array, options: CallOptions = {}): Promise<CallResult> {
    if (this.closed) {
      return Promise.reject(new DaemonError(ClientErrorCode.closed, "the daemon client is closed"));
    }
    if (options.signal?.aborted) {
      return Promise.reject(new DaemonError(ClientErrorCode.cancelled, "operation cancelled"));
    }
    if (typeof method !== "string" || method.length === 0 || !isWellFormed(method)) {
      return Promise.reject(new DaemonError(ClientErrorCode.validation, "the method must be a non-empty string"));
    }
    let paramsText: string;
    try {
      paramsText = headerText(params ?? {});
    } catch (error) {
      return Promise.reject(new DaemonError(ClientErrorCode.validation, `the params are not a JSON object: ${(error as Error).message}`));
    }
    // A bad priority would make a header that is not JSON, and a payload that
    // is not bytes a wrong frame length: the daemon would end the connection.
    const priority = options.priority ?? 1;
    if (priority !== 0 && priority !== 1 && priority !== 2) {
      return Promise.reject(new DaemonError(ClientErrorCode.validation, "the priority must be 0, 1 or 2"));
    }
    if (payload !== undefined && !(payload instanceof Uint8Array)) {
      return Promise.reject(new DaemonError(ClientErrorCode.validation, "the payload must be a Uint8Array"));
    }
    // Check encoded request header size before queueing so requests exceeding
    // the 1 MiB frame header bound fail deterministically with `too_large`
    // (`ASTRA-DOC-BE-46`). Reserve 9 digits for `id` so queued wire-id growth
    // cannot pass here and fail later inside `pump()`.
    const idForHeaderCheck = Math.max(this.nextWireId, 999_999_999);
    const headerBytes = Buffer.byteLength(requestText(idForHeaderCheck, method, priority, paramsText), "utf8");
    if (headerBytes > MAX_HEADER_BYTES) {
      return Promise.reject(
        new DaemonError(
          ClientErrorCode.tooLarge,
          `the request header is ${headerBytes} bytes, above the daemon's limit of ${MAX_HEADER_BYTES} bytes`,
          { limit: MAX_HEADER_BYTES, headerBytes }
        )
      );
    }
    const body = payload ?? new Uint8Array();
    const limit = this.welcomeValue.limits.maxPayloadBytes;
    if (body.length > limit) {
      return Promise.reject(
        new DaemonError(ClientErrorCode.tooLarge, `the payload is above the daemon's limit of ${limit} bytes`, { limit })
      );
    }
    let repeat: Repeat;
    try {
      repeat = repeatOf(method, paramsText, body);
    } catch (error) {
      return Promise.reject(
        error instanceof DaemonError ? error : new DaemonError(ClientErrorCode.validation, String(error))
      );
    }
    return new Promise<CallResult>((resolve, reject) => {
      const localId = this.nextLocalId++;
      const entry: Pending = {
        localId,
        method,
        paramsText,
        // A request can wait for credit or be sent again after a reconnect.
        // Not slice(): Buffer.prototype.slice returns a view.
        payload: new Uint8Array(body),
        priority,
        repeat,
        requireCapabilities: [...(options.requireCapabilities ?? [])],
        assertWelcome: options.assertWelcome,
        wireId: 0,
        everSent: false,
        finished: false,
        resent: false,
        timer: undefined,
        detach: undefined,
        resolve,
        reject
      };
      const requested = options.timeoutMs ?? 0;
      // 0 or less is the default, as in client.cpp.
      const timeout =
        requested > 0
          ? Math.min(requested, MAX_TIMER_MS)
          : SAVE_TIMEOUT_METHODS.has(method)
            ? SAVE_TIMEOUT_MS
            : REQUEST_TIMEOUT_MS;
      entry.timer = setTimeout(() => this.end(localId, new DaemonError(ClientErrorCode.timeout, "the daemon did not answer in time")), timeout);
      const signal = options.signal;
      if (signal) {
        const onAbort = (): void => this.end(localId, new DaemonError(ClientErrorCode.cancelled, "operation cancelled"));
        signal.addEventListener("abort", onAbort, { once: true });
        entry.detach = () => signal.removeEventListener("abort", onAbort);
      }
      this.pending.set(localId, entry);
      this.syncSocketRef();
      if (this.socket) {
        this.pump();
      } else {
        this.scheduleReconnect(0);
      }
    });
  }

  /**
   * Subscribe to the daemon's change feed (`changes.subscribe` / `FrameType.event`).
   * Tracks the applied cursor `{epoch, seq}`, advances on marks (`event === null`),
   * resubscribes on `prev` mismatch or reconnect, and delivers synthetic `resync`
   * events when the daemon reports `resync: true`.
   */
  subscribe(options: SubscribeOptions): Promise<Subscription> {
    if (this.closed) {
      return Promise.reject(new DaemonError(ClientErrorCode.closed, "the daemon client is closed"));
    }
    if (!Array.isArray(options.kinds) || options.kinds.some((k) => typeof k !== "string" || k.length === 0)) {
      return Promise.reject(new DaemonError(ClientErrorCode.validation, "subscribe kinds must be an array of non-empty strings"));
    }
    if (typeof options.onEvent !== "function") {
      return Promise.reject(new DaemonError(ClientErrorCode.validation, "subscribe requires an onEvent callback"));
    }
    if (options.projectId !== undefined && typeof options.projectId !== "string") {
      return Promise.reject(new DaemonError(ClientErrorCode.validation, "subscribe projectId must be a string"));
    }
    if (options.id !== undefined && typeof options.id !== "string") {
      return Promise.reject(new DaemonError(ClientErrorCode.validation, "subscribe id must be a string"));
    }
    if (
      options.since !== undefined &&
      (typeof options.since.epoch !== "string" ||
        typeof options.since.seq !== "number" ||
        !Number.isSafeInteger(options.since.seq) ||
        options.since.seq < 0)
    ) {
      return Promise.reject(new DaemonError(ClientErrorCode.validation, "subscribe since must be {epoch: string, seq: uint}"));
    }

    return new Promise<Subscription>((resolve, reject) => {
      const localSubId = this.nextSubId++;
      const sub: ActiveSubscription = {
        localSubId,
        kinds: [...options.kinds],
        projectId: options.projectId,
        id: options.id,
        initialSince: options.since ? { epoch: options.since.epoch, seq: options.since.seq } : undefined,
        applied: null,
        wireSub: 0,
        subscribing: false,
        firstAnswer: true,
        unsubscribed: false,
        onEvent: options.onEvent,
        onError: options.onError,
        handle: {
          unsubscribe: () => this.unsubscribeInternal(sub),
          get cursor(): FeedCursor | null {
            return sub.applied ? { epoch: sub.applied.epoch, seq: sub.applied.seq } : null;
          }
        },
        initialResolve: resolve,
        initialReject: reject
      };
      this.subscriptions.set(localSubId, sub);
      this.syncSocketRef();
      if (this.socket !== null) {
        this.sendSubscribe(sub, sub.initialSince);
        this.pump();
      } else {
        this.scheduleReconnect(0);
      }
    });
  }

  // ---- documents.live.v1 --------------------------------------------------

  private liveDocumentCallOptions(
    options: DaemonDocumentsCallOptions = {}
  ): CallOptions {
    const reqCaps = options.requireCapabilities
      ? [...new Set([DaemonCapability.documentsLive, ...options.requireCapabilities])]
      : [DaemonCapability.documentsLive];
    return {
      ...options,
      requireCapabilities: reqCaps
    };
  }

  /** Typed `documents.live.v1` client surface (D2 §4). */
  readonly documents: DaemonDocumentsClient = {
    getSnapshot: async <TDoc = unknown>(
      params: DaemonDocumentSnapshotParams,
      options?: DaemonDocumentsCallOptions
    ): Promise<DaemonDocumentSnapshotResult<TDoc>> => {
      const reply = await this.call(
        "documents.getSnapshot",
        stripUndefinedFields({
          kind: params.kind,
          id: params.id,
          scope: params.scope
        }),
        undefined,
        this.liveDocumentCallOptions(options)
      );
      return decodeDocumentReply<DaemonDocumentSnapshotResult<TDoc>>(reply);
    },
    getDeltasSince: async (
      params: DaemonDocumentDeltasSinceParams,
      options?: DaemonDocumentsCallOptions
    ): Promise<DaemonDocumentDeltasSinceResult> => {
      const reply = await this.call(
        "documents.getDeltasSince",
        stripUndefinedFields({
          kind: params.kind,
          id: params.id,
          fromRevision: params.fromRevision,
          scope: params.scope
        }),
        undefined,
        this.liveDocumentCallOptions(options)
      );
      return decodeDocumentReply<DaemonDocumentDeltasSinceResult>(reply);
    },
    applyOp: async (
      params: DaemonDocumentApplyOpParams,
      options?: DaemonDocumentsCallOptions
    ): Promise<DaemonDocumentMutationOutcome> => {
      const reply = await this.call(
        "documents.applyOp",
        stripUndefinedFields({
          kind: params.kind,
          id: params.id,
          op: params.op,
          expectedRevision: params.expectedRevision,
          mutationId: params.mutationId,
          idSeed: params.idSeed,
          label: params.label,
          groupId: params.groupId,
          allowIndependent: params.allowIndependent,
          requiresMutationId: params.requiresMutationId,
          editingInstance: params.editingInstance,
          nodeTypeContracts: params.nodeTypeContracts,
          scope: params.scope
        }),
        undefined,
        this.liveDocumentCallOptions(options)
      );
      return decodeDocumentReply<DaemonDocumentMutationOutcome>(reply);
    },
    applyBatch: async (
      params: DaemonDocumentApplyBatchParams,
      options?: DaemonDocumentsCallOptions
    ): Promise<DaemonDocumentMutationOutcome> => {
      const reply = await this.call(
        "documents.applyBatch",
        stripUndefinedFields({
          kind: params.kind,
          id: params.id,
          ops: params.ops,
          expectedRevision: params.expectedRevision,
          mutationId: params.mutationId,
          idSeed: params.idSeed,
          label: params.label,
          groupId: params.groupId,
          editingInstance: params.editingInstance,
          nodeTypeContracts: params.nodeTypeContracts,
          scope: params.scope
        }),
        undefined,
        this.liveDocumentCallOptions(options)
      );
      return decodeDocumentReply<DaemonDocumentMutationOutcome>(reply);
    },
    commitPatch: async (
      params: DaemonDocumentCommitPatchParams,
      options?: DaemonDocumentsCallOptions
    ): Promise<DaemonDocumentMutationOutcome> => {
      const reply = await this.call(
        "documents.commitPatch",
        stripUndefinedFields({
          kind: params.kind,
          id: params.id,
          expectedRevision: params.expectedRevision,
          mutationId: params.mutationId,
          payloadFormat: params.payloadFormat,
          nextDocumentJson: params.nextDocumentJson,
          forwardPayload: params.forwardPayload,
          inversePayload: params.inversePayload,
          delta: params.delta,
          label: params.label,
          groupId: params.groupId,
          editingInstance: params.editingInstance,
          scope: params.scope
        }),
        params.fileBytes,
        this.liveDocumentCallOptions(options)
      );
      return decodeDocumentReply<DaemonDocumentMutationOutcome>(reply);
    },
    undo: async (
      params: DaemonDocumentUndoParams,
      options?: DaemonDocumentsCallOptions
    ): Promise<DaemonDocumentMutationOutcome> => {
      const reply = await this.call(
        "documents.undo",
        stripUndefinedFields({
          kind: params.kind,
          id: params.id,
          expectedRevision: params.expectedRevision,
          mutationId: params.mutationId,
          targetSeq: params.targetSeq,
          targetMutationId: params.targetMutationId,
          allowCrossUserUndo: params.allowCrossUserUndo,
          editingInstance: params.editingInstance,
          scope: params.scope
        }),
        undefined,
        this.liveDocumentCallOptions(options)
      );
      return decodeDocumentReply<DaemonDocumentMutationOutcome>(reply);
    },
    redo: async (
      params: DaemonDocumentUndoParams,
      options?: DaemonDocumentsCallOptions
    ): Promise<DaemonDocumentMutationOutcome> => {
      const reply = await this.call(
        "documents.redo",
        stripUndefinedFields({
          kind: params.kind,
          id: params.id,
          expectedRevision: params.expectedRevision,
          mutationId: params.mutationId,
          targetSeq: params.targetSeq,
          targetMutationId: params.targetMutationId,
          allowCrossUserUndo: params.allowCrossUserUndo,
          editingInstance: params.editingInstance,
          scope: params.scope
        }),
        undefined,
        this.liveDocumentCallOptions(options)
      );
      return decodeDocumentReply<DaemonDocumentMutationOutcome>(reply);
    },
    checkpoint: async (
      params: DaemonDocumentCheckpointParams,
      options?: DaemonDocumentsCallOptions
    ): Promise<DaemonDocumentCheckpointOutcome> => {
      const reply = await this.call(
        "documents.checkpoint",
        stripUndefinedFields({
          kind: params.kind,
          id: params.id,
          expectedRevision: params.expectedRevision,
          name: params.name,
          saveType: params.saveType,
          materializedFileHash: params.materializedFileHash,
          scope: params.scope
        }),
        params.materializedFileBytes,
        this.liveDocumentCallOptions(options)
      );
      return decodeDocumentReply<DaemonDocumentCheckpointOutcome>(reply);
    },
    uiHint: async (
      params: DaemonDocumentUiHintParams,
      options?: DaemonDocumentsCallOptions
    ): Promise<void> => {
      await this.call(
        "documents.uiHint",
        stripUndefinedFields({
          kind: params.kind,
          id: params.id,
          hintType: params.hintType,
          payload: params.payload,
          editingInstance: params.editingInstance,
          scope: params.scope
        }),
        undefined,
        this.liveDocumentCallOptions(options)
      );
    }
  };

  // ---- store.generic.v1 ---------------------------------------------------

  /**
   * Commit one atomic batch of row operations, staged file operations, and
   * change-feed events (`rows.write`, daemon-generic-store.md section 3.3).
   * Retryable on reconnect ONLY when `params.mutationId` is a non-empty string;
   * without `mutationId`, connection loss rejects with `offline` (`subject: "outcome_unknown"`).
   */
  async rowsWrite(params: RowsWriteParams, options: CallOptions = {}): Promise<RowsWriteResult> {
    const wireParams = buildRowsWriteParams(params);
    const reply = await this.call("rows.write", wireParams, undefined, options);
    return parseRowsWriteResult(reply.result, reply.payload);
  }

  // ---- sql.v1 -------------------------------------------------------------

  /**
   * Run a read-only SQL query (`sql.query`). Retryable on reconnect ONLY when
   * `options.txId` is not set. When `options.txId` is set, connection loss
   * rejects with `offline` (`subject: "outcome_unknown"`).
   */
  async sqlQuery(sql: string, params?: readonly SqlValue[], options: SqlQueryOptions = {}): Promise<SqlQueryResult> {
    if (typeof sql !== "string" || sql.length === 0) {
      throw new DaemonError(ClientErrorCode.validation, "sql.query requires a non-empty SQL string");
    }
    const wireParams: Record<string, unknown> = { sql };
    if (params !== undefined) {
      wireParams.params = encodeSqlParams(params);
    }
    if (options.txId !== undefined) {
      wireParams.txId = options.txId;
    }
    if (options.database !== undefined) {
      wireParams.database = options.database;
    }
    const reply = await this.call("sql.query", wireParams, undefined, options);
    return parseSqlQueryResult(reply.result, reply.payload);
  }

  /**
   * Run a write SQL statement (`sql.exec`). Rejects locally with `validation`
   * if both `txId` and `events` are supplied. Never retries on reconnect.
   */
  async sqlExec(sql: string, params?: readonly SqlValue[], options: SqlExecOptions = {}): Promise<SqlExecResult> {
    if (typeof sql !== "string" || sql.length === 0) {
      throw new DaemonError(ClientErrorCode.validation, "sql.exec requires a non-empty SQL string");
    }
    if (options.txId !== undefined && options.events !== undefined) {
      throw new DaemonError(ClientErrorCode.validation, "sql.exec cannot specify both txId and events");
    }
    const wireParams: Record<string, unknown> = { sql };
    if (params !== undefined) {
      wireParams.params = encodeSqlParams(params);
    }
    if (options.txId !== undefined) {
      wireParams.txId = options.txId;
    }
    if (options.events !== undefined) {
      wireParams.events = [...options.events];
    }
    if (options.database !== undefined) {
      wireParams.database = options.database;
    }
    const reply = await this.call("sql.exec", wireParams, undefined, options);
    return parseSqlExecResult(reply.result, reply.payload);
  }

  /** Run multiple SQL statements atomically in one transaction (`sql.batch`). Never retries on reconnect. */
  async sqlBatch(statements: readonly SqlStatement[], options: SqlBatchOptions = {}): Promise<SqlBatchResult> {
    if (!Array.isArray(statements)) {
      throw new DaemonError(ClientErrorCode.validation, "sql.batch requires an array of statements");
    }
    const wireStatements = statements.map((statement) => {
      if (typeof statement?.sql !== "string" || statement.sql.length === 0) {
        throw new DaemonError(ClientErrorCode.validation, "each sql.batch statement requires a non-empty SQL string");
      }
      return statement.params !== undefined
        ? { sql: statement.sql, params: encodeSqlParams(statement.params) }
        : { sql: statement.sql };
    });
    const wireParams: Record<string, unknown> = { statements: wireStatements };
    if (options.files !== undefined) {
      if (!Array.isArray(options.files)) {
        throw new DaemonError(ClientErrorCode.validation, "sql.batch files must be an array");
      }
      wireParams.files = [...options.files];
    }
    if (options.events !== undefined) {
      wireParams.events = [...options.events];
    }
    if (options.database !== undefined) {
      wireParams.database = options.database;
    }
    const reply = await this.call("sql.batch", wireParams, undefined, options);
    return parseSqlBatchResult(reply.result, reply.payload);
  }

  /** Begin an interactive SQLite transaction lease (`sql.tx.begin`). Never retries on reconnect. */
  async sqlTxBegin(options: SqlTxBeginOptions = {}): Promise<SqlTxLease> {
    const wireParams: Record<string, unknown> = {};
    if (options.database !== undefined) {
      wireParams.database = options.database;
    }
    const reply = await this.call("sql.tx.begin", wireParams, undefined, options);
    const lease = parseSqlTxBeginResult(reply.result);
    this.activeTxIds.add(lease.txId);
    this.syncSocketRef();
    return lease;
  }

  /** Manage a savepoint inside an interactive SQLite transaction (`sql.tx.savepoint`). Never retries on reconnect. */
  async sqlTxSavepoint(txId: string, action: SqlSavepointAction, name: string, options: CallOptions = {}): Promise<void> {
    if (typeof txId !== "string" || txId.length === 0) {
      throw new DaemonError(ClientErrorCode.validation, "sql.tx.savepoint requires a non-empty txId");
    }
    if (action !== "create" && action !== "release" && action !== "rollback") {
      throw new DaemonError(ClientErrorCode.validation, "sql.tx.savepoint action must be create, release or rollback");
    }
    if (typeof name !== "string" || name.length === 0) {
      throw new DaemonError(ClientErrorCode.validation, "sql.tx.savepoint requires a non-empty name");
    }
    await this.call("sql.tx.savepoint", { txId, action, name }, undefined, options);
  }

  /** Commit an interactive SQLite transaction (`sql.tx.commit`). Never retries on reconnect. */
  async sqlTxCommit(txId: string, options: SqlTxCommitOptions = {}): Promise<void> {
    if (typeof txId !== "string" || txId.length === 0) {
      throw new DaemonError(ClientErrorCode.validation, "sql.tx.commit requires a non-empty txId");
    }
    const wireParams: Record<string, unknown> = { txId };
    if (options.files !== undefined) {
      if (!Array.isArray(options.files)) {
        throw new DaemonError(ClientErrorCode.validation, "sql.tx.commit files must be an array");
      }
      wireParams.files = [...options.files];
    }
    if (options.events !== undefined) {
      wireParams.events = [...options.events];
    }
    try {
      await this.call("sql.tx.commit", wireParams, undefined, options);
    } finally {
      this.activeTxIds.delete(txId);
      this.syncSocketRef();
    }
  }

  /** Roll back an interactive SQLite transaction (`sql.tx.rollback`). Never retries on reconnect. */
  async sqlTxRollback(txId: string, options: CallOptions = {}): Promise<void> {
    if (typeof txId !== "string" || txId.length === 0) {
      throw new DaemonError(ClientErrorCode.validation, "sql.tx.rollback requires a non-empty txId");
    }
    try {
      await this.call("sql.tx.rollback", { txId }, undefined, options);
    } finally {
      this.activeTxIds.delete(txId);
      this.syncSocketRef();
    }
  }

  /**
   * Run `fn` inside a leased SQLite transaction, committing on resolve and
   * rolling back on error (skipping rollback when SQLite already closed the
   * transaction with `details.transactionClosed === true`). If SQLite closed
   * the transaction on an error that `fn` caught, rejects with that retained
   * error rather than reporting success. Truncates events queued inside any
   * rolled-back savepoint.
   */
  async withSqlTransaction<T>(fn: (tx: SqlTransactionContext) => Promise<T>, options: SqlTxBeginOptions = {}): Promise<T> {
    const lease = await this.sqlTxBegin(options);
    const events: WriteEvent[] = [];
    const savepoints: Array<{ name: string; eventOffset: number }> = [];
    let closedError: unknown = null;
    let hasClosedError = false;
    const findLastSavepoint = (name: string): number => {
      const target = name.toLowerCase();
      for (let i = savepoints.length - 1; i >= 0; i -= 1) {
        if (savepoints[i].name.toLowerCase() === target) {
          return i;
        }
      }
      return -1;
    };
    const track = async <R>(promise: Promise<R>): Promise<R> => {
      try {
        return await promise;
      } catch (error) {
        if (isSqlTransactionClosedError(error)) {
          if (!hasClosedError) {
            closedError = error;
            hasClosedError = true;
          }
          this.activeTxIds.delete(lease.txId);
          this.syncSocketRef();
        }
        throw error;
      }
    };
    const inheritedOptions: CallOptions = {};
    if (options.assertWelcome) {
      inheritedOptions.assertWelcome = options.assertWelcome;
    }
    if (options.requireCapabilities) {
      inheritedOptions.requireCapabilities = options.requireCapabilities;
    }
    const hasInherited = options.assertWelcome !== undefined || options.requireCapabilities !== undefined;
    const mergeCallOptions = <O extends CallOptions>(callOptions?: O): O => {
      if (!hasInherited) {
        return (callOptions ?? {}) as O;
      }
      const merged: CallOptions = { ...inheritedOptions, ...callOptions };
      if (options.assertWelcome && callOptions?.assertWelcome) {
        const parentAssert = options.assertWelcome;
        const childAssert = callOptions.assertWelcome;
        merged.assertWelcome = (welcome) => {
          parentAssert(welcome);
          childAssert(welcome);
        };
      }
      if (options.requireCapabilities && callOptions?.requireCapabilities) {
        merged.requireCapabilities = [...options.requireCapabilities, ...callOptions.requireCapabilities];
      }
      return merged as O;
    };
    const tx: SqlTransactionContext = {
      txId: lease.txId,
      idleTimeoutMs: lease.idleTimeoutMs,
      maxDurationMs: lease.maxDurationMs,
      query: (sql, params, queryOptions) =>
        track(this.sqlQuery(sql, params, { ...mergeCallOptions(queryOptions), txId: lease.txId })),
      exec: (sql, params, execOptions) =>
        track(this.sqlExec(sql, params, { ...mergeCallOptions(execOptions), txId: lease.txId })),
      savepoint: async (action, name, spOptions) => {
        await track(this.sqlTxSavepoint(lease.txId, action, name, mergeCallOptions(spOptions)));
        if (action === "create") {
          savepoints.push({ name, eventOffset: events.length });
        } else if (action === "rollback") {
          const idx = findLastSavepoint(name);
          if (idx !== -1) {
            events.length = savepoints[idx].eventOffset;
            savepoints.length = idx + 1;
          }
        } else if (action === "release") {
          const idx = findLastSavepoint(name);
          if (idx !== -1) {
            savepoints.length = idx;
          }
        }
      },
      addEvents: (batch) => {
        events.push(...batch);
      }
    };
    try {
      const result = await fn(tx);
      if (hasClosedError) {
        throw closedError;
      }
      const commitOptions: SqlTxCommitOptions = { ...inheritedOptions };
      if (events.length > 0) {
        commitOptions.events = events;
      }
      await this.sqlTxCommit(lease.txId, hasInherited || events.length > 0 ? commitOptions : undefined);
      return result;
    } catch (error) {
      if (isSqlTransactionClosedError(error)) {
        this.activeTxIds.delete(lease.txId);
        this.syncSocketRef();
      } else if (!hasClosedError) {
        try {
          await this.sqlTxRollback(lease.txId, hasInherited ? inheritedOptions : undefined);
        } catch {
          // Preserve the original failure from the transaction body.
        }
      }
      throw error;
    }
  }

  /**
   * Rejects every pending call with `closed`, sends `goodbye {reason:
   * "client_exit"}` and closes the socket, which ends the lease (6.3).
   * Idempotent.
   */
  close(): Promise<void> {
    if (this.closePromise) {
      return this.closePromise;
    }
    this.closed = true;
    this.reconnectListeners.clear();
    clearTimeout(this.reconnectTimer);
    this.stop.abort();
    const error = new DaemonError(ClientErrorCode.closed, "the daemon client is closed");
    for (const entry of this.pending.values()) {
      if (!entry.finished) {
        this.settle(entry, error);
      }
    }
    this.pending.clear();
    this.open.clear();
    this.openBytes = 0;
    for (const sub of this.subscriptions.values()) {
      sub.unsubscribed = true;
      sub.wireSub = 0;
      const reject = sub.initialReject;
      sub.initialResolve = undefined;
      sub.initialReject = undefined;
      reject?.(error);
    }
    this.subscriptions.clear();
    this.subsByWireId.clear();
    this.activeTxIds.clear();
    const socket = this.socket;
    this.socket = null;
    if (socket === null || socket.destroyed) {
      socket?.destroy();
      this.closePromise = Promise.resolve();
      return this.closePromise;
    }
    this.closePromise = new Promise<void>((resolve) => {
      socket.ref();
      socket.once("close", () => resolve());
      const timer = setTimeout(() => socket.destroy(), CLOSE_WAIT_MS);
      timer.unref();
      socket.end(encodeFrame({ type: FrameType.goodbye, header: goodbyeHeader("client_exit"), payload: new Uint8Array() }, boundsAfterWelcome()));
    });
    return this.closePromise;
  }

  // ---- connection ---------------------------------------------------------

  private adopt(session: Connected): void {
    const socket = session.socket;
    const decoder = session.decoder;
    this.socket = socket;
    this.decoder = decoder;
    this.welcomeValue = session.welcome;
    this.capabilitySet = new Set(session.welcome.capabilities);
    this.nextWireId = 1;
    socket.on("data", (chunk: Buffer) => this.onData(socket, chunk));
    socket.on("close", () => {
      // EOF inside a frame is a transport violation (4.2), not a loss.
      try {
        decoder.finish();
      } catch (error) {
        this.lost(socket, `the daemon ended the stream inside a frame: ${(error as Error).message}`, true);
        return;
      }
      this.lost(socket, "end of stream");
    });
    socket.on("error", () => undefined);
    // A goodbye can arrive in the read that carried welcome.
    if (session.rest.length > 0) {
      this.onData(socket, session.rest);
      if (socket !== this.socket) {
        return;
      }
    }
    socket.resume();
    if (socket.destroyed) {
      this.lost(socket, "end of stream");
      return;
    }
    // Re-register every active change-feed subscription with its last applied cursor.
    for (const sub of this.subscriptions.values()) {
      if (!sub.unsubscribed && sub.wireSub === 0 && !sub.subscribing) {
        this.sendSubscribe(sub, sub.applied ?? sub.initialSince);
      }
    }
    this.pump();
    this.syncSocketRef();
  }

  private syncSocketRef(): void {
    if (!this.unrefWhenIdle || this.socket === null || this.socket.destroyed) {
      return;
    }
    const busy =
      this.pending.size > 0 ||
      this.open.size > 0 ||
      this.subscriptions.size > 0 ||
      this.activeTxIds.size > 0 ||
      this.closePromise !== null;
    if (busy) {
      this.socket.ref();
    } else {
      this.socket.unref();
    }
  }

  private onData(socket: DaemonSocket, chunk: Uint8Array): void {
    if (socket !== this.socket) {
      return;
    }
    let frames: Frame[];
    try {
      frames = this.decoder.feed(chunk);
    } catch (error) {
      this.lost(socket, `bad frame from the daemon: ${(error as Error).message}`, true);
      return;
    }
    for (const frame of frames) {
      if (socket !== this.socket) {
        return;
      }
      if (frame.type === FrameType.response) {
        this.onResponse(socket, frame);
      } else if (frame.type === FrameType.event) {
        this.onEvent(socket, frame);
      } else if (frame.type === FrameType.goodbye) {
        let why = "goodbye";
        try {
          const goodbye = parseGoodbye(frame.header);
          why = goodbye.error?.message ?? goodbye.reason ?? why;
          if (goodbye.reason === "upgrade") {
            this.upgradeUntil = performance.now() + UPGRADE_WINDOW_MS;
          }
        } catch {
          // A goodbye of the wrong shape still ends the connection.
        }
        this.lost(socket, why);
        return;
      }
    }
  }

  private onEvent(socket: DaemonSocket, frame: Frame): void {
    let eventFrame;
    try {
      eventFrame = parseEventFrame(frame.header);
    } catch (error) {
      this.lost(socket, `bad event frame from the daemon: ${(error as Error).message}`, true);
      return;
    }
    const sub = this.subsByWireId.get(eventFrame.sub);
    if (sub === undefined || sub.unsubscribed) {
      return;
    }
    const baseline = eventFrame.event !== null && eventFrame.event.change === "resync" && eventFrame.event.id === "";
    if (!baseline && (sub.applied === null || eventFrame.prev !== sub.applied.seq)) {
      // The sequence chain broke: replace the daemon subscription from the last applied cursor.
      this.subsByWireId.delete(eventFrame.sub);
      sub.wireSub = 0;
      this.sendUnsubscribe(eventFrame.sub);
      this.sendSubscribe(sub, sub.applied ?? sub.initialSince);
      this.pump();
      return;
    }
    if (sub.applied !== null) {
      sub.applied = { epoch: sub.applied.epoch, seq: eventFrame.seq };
    }
    if (eventFrame.event !== null) {
      this.deliverEvent(sub, eventFrame.event);
    }
  }

  private deliverEvent(sub: ActiveSubscription, event: ChangeEvent): void {
    try {
      sub.onEvent(event);
    } catch (error) {
      sub.onError?.(
        error instanceof DaemonError ? error : new DaemonError(ClientErrorCode.validation, `subscription listener threw: ${(error as Error).message}`)
      );
    }
  }

  private sendSubscribe(sub: ActiveSubscription, sentSince: FeedCursor | undefined): void {
    sub.subscribing = true;
    const params = subscribeParamsHeader({
      kinds: sub.kinds,
      projectId: sub.projectId,
      id: sub.id,
      since: sentSince
    });
    this.enqueueInternal("changes.subscribe", params, 0, (outcome) => {
      sub.subscribing = false;
      if (outcome instanceof DaemonError) {
        if (sub.initialReject !== undefined) {
          // Connection drops are retried via adopt() unless this is a non-retryable daemon answer.
          if (outcome.code === ClientErrorCode.offline && !this.closed && !sub.unsubscribed) {
            return;
          }
          this.subscriptions.delete(sub.localSubId);
          const reject = sub.initialReject;
          sub.initialResolve = undefined;
          sub.initialReject = undefined;
          reject(outcome);
          return;
        }
        if (!sub.unsubscribed && !this.closed && outcome.code !== ClientErrorCode.offline) {
          sub.onError?.(outcome);
        }
        return;
      }
      let answer;
      try {
        answer = parseSubscribeResult(outcome.result);
      } catch (error) {
        const failure = new DaemonError(ClientErrorCode.protocol, `bad changes.subscribe result: ${(error as Error).message}`);
        if (sub.initialReject !== undefined) {
          this.subscriptions.delete(sub.localSubId);
          const reject = sub.initialReject;
          sub.initialResolve = undefined;
          sub.initialReject = undefined;
          reject(failure);
        } else {
          sub.onError?.(failure);
        }
        return;
      }
      if (sub.unsubscribed || this.closed) {
        this.sendUnsubscribe(answer.sub);
        this.pump();
        return;
      }
      sub.wireSub = answer.sub;
      this.subsByWireId.set(answer.sub, sub);
      const replay = !answer.resync && sentSince !== undefined;
      sub.applied = { epoch: answer.epoch, seq: replay ? sentSince.seq : answer.head };
      const isFirstAnswer = sub.firstAnswer;
      sub.firstAnswer = false;
      const resolve = sub.initialResolve;
      sub.initialResolve = undefined;
      sub.initialReject = undefined;
      resolve?.(sub.handle);
      if (answer.resync || (isFirstAnswer && sentSince === undefined)) {
        const kinds = sub.kinds.length > 0 ? sub.kinds : [""];
        for (const kind of kinds) {
          if (sub.unsubscribed || this.closed) {
            break;
          }
          this.deliverEvent(sub, syntheticResyncEvent(kind, sub.id, sub.projectId));
        }
      }
    });
  }

  private sendUnsubscribe(wireSub: number): Promise<void> {
    if (this.closed || this.socket === null) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.enqueueInternal("changes.unsubscribe", { sub: wireSub }, 1, () => resolve());
      this.pump();
    });
  }

  private async unsubscribeInternal(sub: ActiveSubscription): Promise<void> {
    if (sub.unsubscribed) {
      return;
    }
    sub.unsubscribed = true;
    this.subscriptions.delete(sub.localSubId);
    const wireSub = sub.wireSub;
    sub.wireSub = 0;
    if (wireSub !== 0) {
      this.subsByWireId.delete(wireSub);
      await this.sendUnsubscribe(wireSub);
    }
    this.syncSocketRef();
  }

  private enqueueInternal(
    method: string,
    params: Record<string, unknown>,
    priority: Priority,
    onSettled: (outcome: CallResult | DaemonError) => void
  ): void {
    const localId = this.nextLocalId++;
    const paramsText = headerText(params);
    const entry: Pending = {
      localId,
      method,
      paramsText,
      payload: new Uint8Array(),
      priority,
      repeat: "internal",
      requireCapabilities: [],
      assertWelcome: undefined,
      wireId: 0,
      everSent: false,
      finished: false,
      resent: false,
      timer: undefined,
      detach: undefined,
      onSettled,
      resolve: () => undefined,
      reject: () => undefined
    };
    entry.timer = setTimeout(
      () => this.end(localId, new DaemonError(ClientErrorCode.timeout, "the daemon did not answer in time")),
      REQUEST_TIMEOUT_MS
    );
    this.pending.set(localId, entry);
    this.syncSocketRef();
  }

  private wantsConnection(): boolean {
    return this.pending.size > 0 || this.subscriptions.size > 0;
  }

  private onResponse(socket: DaemonSocket, frame: Frame): void {
    let response;
    try {
      response = parseResponse(frame.header);
    } catch (error) {
      // The id of a bad response cannot be trusted, and it would hold its credit for ever.
      this.lost(socket, `bad response from the daemon: ${(error as Error).message}`, true);
      return;
    }
    const opened = this.open.get(response.id);
    if (opened === undefined) {
      return;
    }
    this.open.delete(response.id);
    this.openBytes -= Math.min(this.openBytes, opened.bytes);
    const entry = this.pending.get(opened.localId);
    this.pending.delete(opened.localId);
    this.pump();
    if (entry === undefined || entry.finished) {
      this.syncSocketRef();
      return;
    }
    try {
      if (response.ok) {
        this.settle(entry, frame.payload.length > 0 ? { result: response.result, payload: frame.payload } : { result: response.result });
        return;
      }
      const error = response.error;
      // `not_found` for the handle of a repeated import: the first delivery did not publish (4.8, 4.10).
      if (entry.resent && error.code === "not_found") {
        this.settle(
          entry,
          new DaemonError(ClientErrorCode.offline, "the connection to the NodeTool daemon was lost before the import was applied", {
            subject: "not_applied"
          })
        );
        return;
      }
      this.settle(entry, new DaemonError(error.code, error.message, error.data, error.retryable));
    } finally {
      this.syncSocketRef();
    }
  }

  // The connection is gone: sort the in-flight requests by the classes of 4.10.
  // After a violation of the daemon (4.2) no in-flight request is sent again:
  // the client cannot tell which one the bad frame answered, and a repeat
  // could meet the same fault until its deadline. Each fails with `protocol`.
  private lost(socket: DaemonSocket, reason: string, violation = false): void {
    if (socket !== this.socket) {
      return;
    }
    this.socket = null;
    socket.destroy();
    for (const opened of this.open.values()) {
      const entry = this.pending.get(opened.localId);
      if (entry === undefined) {
        continue;
      }
      if (!violation && !entry.finished && (entry.repeat === "read" || entry.repeat === "save")) {
        entry.wireId = 0;
        continue;
      }
      // An import is sent again once, with the same handle: the daemon tells a repeat by the staged asset id.
      if (!violation && !entry.finished && entry.repeat === "import" && !entry.resent) {
        entry.resent = true;
        entry.wireId = 0;
        continue;
      }
      this.pending.delete(opened.localId);
      if (entry.finished) {
        continue;
      }
      this.settle(
        entry,
        violation
          ? new DaemonError(ClientErrorCode.protocol, `the NodeTool daemon broke the wire protocol: ${reason}`)
          : new DaemonError(ClientErrorCode.offline, `the connection to the NodeTool daemon was lost: ${reason}`, { subject: "outcome_unknown" })
      );
    }
    this.open.clear();
    this.openBytes = 0;
    // Internal subscribe/unsubscribe requests belong to the lost connection.
    for (const [localId, entry] of this.pending.entries()) {
      if (entry.repeat === "internal") {
        this.pending.delete(localId);
        if (!entry.finished) {
          this.settle(
            entry,
            new DaemonError(ClientErrorCode.offline, `the connection to the NodeTool daemon was lost: ${reason}`, { subject: "outcome_unknown" })
          );
        }
      }
    }
    this.subsByWireId.clear();
    this.activeTxIds.clear();
    for (const sub of this.subscriptions.values()) {
      sub.wireSub = 0;
      sub.subscribing = false;
    }
    if (this.wantsConnection()) {
      this.scheduleReconnect(BACKOFF_MIN_MS);
    }
  }

  // A call that finds no connection asks with delay 0. It cuts a backoff wait
  // when it is the only waiting call: the calls that met the failures have ended.
  private scheduleReconnect(delayMs: number): void {
    if (this.closed || this.socket !== null || this.discovering) {
      return;
    }
    if (this.reconnectTimer !== undefined) {
      if (delayMs > 0 || this.pending.size > 1) {
        return;
      }
      clearTimeout(this.reconnectTimer);
      this.backoffMs = BACKOFF_MIN_MS;
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.reconnect();
    }, delayMs);
  }

  private async reconnect(): Promise<void> {
    if (this.closed || !this.wantsConnection()) {
      return;
    }
    this.discovering = true;
    let session: Connected;
    try {
      session = await discover({
        ...this.input,
        start: this.input.start && performance.now() >= this.upgradeUntil,
        signal: this.stop.signal
      });
    } catch (error) {
      this.discovering = false;
      if (this.closed) {
        return;
      }
      const failure = error instanceof DaemonError ? error : new DaemonError(ClientErrorCode.offline, String(error));
      // D2 and section 8 name another owner or a schema this client cannot
      // use: every waiting call gets that answer. With no daemon yet, the
      // calls keep their deadlines and the client tries again.
      if (!failure.retryable) {
        this.failWaiting(failure);
        return;
      }
      if (!this.wantsConnection()) {
        this.backoffMs = BACKOFF_MIN_MS;
        return;
      }
      this.backoffMs = Math.min(this.backoffMs * 2, BACKOFF_MAX_MS);
      this.scheduleReconnect(this.backoffMs);
      return;
    }
    this.discovering = false;
    if (this.closed) {
      session.socket.destroy();
      return;
    }
    // A replacement daemon must serve what connect() required.
    const missing = missingCapability(session.welcome, this.input.hello.want);
    if (missing !== undefined) {
      session.socket.destroy();
      this.failWaiting(lacks(missing));
      return;
    }
    this.backoffMs = BACKOFF_MIN_MS;
    this.adopt(session);
    if (this.socket === session.socket) {
      for (const listener of this.reconnectListeners) {
        queueMicrotask(() => {
          if (this.reconnectListeners.has(listener) && this.socket === session.socket) listener();
        });
      }
    }
  }

  private failWaiting(error: DaemonError): void {
    for (const entry of this.pending.values()) {
      if (!entry.finished) {
        if (entry.everSent && entry.repeat !== "read" && error.code === ClientErrorCode.missingCapability) {
          const details: Record<string, unknown> = { subject: "outcome_unknown" };
          if (error.details && typeof error.details === "object") {
            Object.assign(details, error.details);
          }
          this.settle(
            entry,
            new DaemonError(
              ClientErrorCode.offline,
              `the reconnected daemon lacks a required capability after the request was already sent: ${error.message}`,
              details
            )
          );
        } else {
          this.settle(entry, error);
        }
      }
    }
    this.pending.clear();
    for (const sub of this.subscriptions.values()) {
      if (sub.initialReject !== undefined) {
        this.subscriptions.delete(sub.localSubId);
        const reject = sub.initialReject;
        sub.initialResolve = undefined;
        sub.initialReject = undefined;
        reject(error);
      } else if (!sub.unsubscribed) {
        sub.onError?.(error);
      }
    }
  }

  // ---- requests -----------------------------------------------------------

  // Sends waiting requests while the credits of 4.7 allow it.
  private pump(): void {
    const socket = this.socket;
    if (socket === null) {
      return;
    }
    const limits = this.welcomeValue.limits;
    const bounds = boundsAfterWelcome(limits.maxPayloadBytes);
    let rejectedLocally = false;
    try {
      for (;;) {
        let best: Pending | undefined;
        for (const entry of this.pending.values()) {
          if (entry.wireId === 0 && !entry.finished && (best === undefined || entry.priority < best.priority)) {
            best = entry;
          }
        }
        if (best === undefined || this.open.size >= limits.maxRequests) {
          return;
        }
        // The last credit is kept for a priority 0 request. A request can wait
        // in the daemon without limit, such as a secrets.get while the master
        // key waits for a keychain prompt, and the sidecar's liveness probe
        // must still be sent. `best` has the lowest priority that waits.
        if (best.priority > 0 && limits.maxRequests > 1 && this.open.size === limits.maxRequests - 1) {
          return;
        }
        // A call with required capabilities must never be written to a daemon that lacks them (including after reconnect).
        // W2-1: If the request was already transmitted on a previous connection, downgrade must report `offline`
        // (`subject: "outcome_unknown"`) instead of `missing_capability`, so callers never fall back to a second write.
        const missing = best.requireCapabilities.find((capability) => !this.capabilitySet.has(capability));
        if (missing !== undefined) {
          this.pending.delete(best.localId);
          rejectedLocally = true;
          this.settle(
            best,
            best.everSent && best.repeat !== "read"
              ? new DaemonError(
                  ClientErrorCode.offline,
                  `the reconnected daemon lacks ${missing} after the request was already sent`,
                  { subject: "outcome_unknown", capability: missing }
                )
              : lacks(missing)
          );
          continue;
        }
        if (best.assertWelcome !== undefined) {
          try {
            best.assertWelcome(this.welcomeValue);
          } catch (error) {
            this.pending.delete(best.localId);
            rejectedLocally = true;
            const daemonError =
              error instanceof DaemonError
                ? error
                : new DaemonError(
                    ClientErrorCode.offline,
                    error instanceof Error ? error.message : String(error),
                    best.everSent && best.repeat !== "read" ? { subject: "outcome_unknown" } : undefined
                  );
            this.settle(best, daemonError);
            continue;
          }
        }
        // A request can wait through a reconnect to a daemon with a smaller limit.
        if (best.payload.length > limits.maxPayloadBytes) {
          this.pending.delete(best.localId);
          rejectedLocally = true;
          this.settle(
            best,
            new DaemonError(ClientErrorCode.tooLarge, `the payload is above the daemon's limit of ${limits.maxPayloadBytes} bytes`, {
              limit: limits.maxPayloadBytes
            })
          );
          continue;
        }
        if (this.open.size > 0 && this.openBytes + best.payload.length > limits.maxInboundBytes) {
          return;
        }
        const wireId = this.nextWireId;
        let parts: [Buffer, Uint8Array];
        try {
          parts = encodeFrameParts(FrameType.request, requestText(wireId, best.method, best.priority, best.paramsText), best.payload, bounds);
        } catch (error) {
          this.pending.delete(best.localId);
          rejectedLocally = true;
          const isTooLarge =
            error instanceof FrameError &&
            (error.code === "header_too_long" || error.code === "frame_too_long");
          this.settle(
            best,
            new DaemonError(
              isTooLarge ? ClientErrorCode.tooLarge : ClientErrorCode.validation,
              `the request does not fit a frame: ${(error as Error).message}`,
              isTooLarge
                ? {
                    limit:
                      error.code === "header_too_long"
                        ? MAX_HEADER_BYTES
                        : bounds.maxFrameLen
                  }
                : undefined
            )
          );
          continue;
        }
        this.nextWireId += 1;
        best.wireId = wireId;
        best.everSent = true;
        this.open.set(wireId, { localId: best.localId, bytes: best.payload.length });
        this.openBytes += best.payload.length;
        socket.cork();
        socket.write(parts[0]);
        if (parts[1].length > 0) {
          socket.write(parts[1]);
        }
        socket.uncork();
      }
    } finally {
      if (rejectedLocally) {
        this.syncSocketRef();
      }
    }
  }

  // A deadline or an abort: the caller gets `error` now. A sent request keeps
  // its id, and its credit, until the response arrives (4.7). A request that
  // was not sent can have held back the requests behind it.
  private end(localId: number, error: DaemonError): void {
    const entry = this.pending.get(localId);
    if (entry === undefined || entry.finished) {
      return;
    }
    const sent = entry.wireId !== 0;
    if (!sent) {
      this.pending.delete(localId);
    } else if (this.socket !== null) {
      this.socket.write(encodeFrame({ type: FrameType.cancel, header: cancelHeader(entry.wireId), payload: new Uint8Array() }, boundsAfterWelcome()));
    }
    this.settle(entry, error);
    if (!sent) {
      this.pump();
    }
    this.syncSocketRef();
  }

  private settle(entry: Pending, outcome: CallResult | DaemonError): void {
    clearTimeout(entry.timer);
    entry.detach?.();
    entry.finished = true;
    entry.onSettled?.(outcome);
    if (outcome instanceof DaemonError) {
      entry.reject(outcome);
    } else {
      entry.resolve(outcome);
    }
  }
}
