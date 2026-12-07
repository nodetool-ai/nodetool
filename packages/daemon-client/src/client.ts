// One connection to the daemon of one data folder (daemon.md 4.4, 4.7, 4.10
// and 11.2), the TypeScript twin of native/daemon/client/src/client.cpp for
// tier 1: requests with payloads, cancel and goodbye. The change feed comes
// with tier 2, so event frames are ignored.

import { randomBytes } from "node:crypto";
import type { Socket } from "node:net";

import { discover, type Connected, type DiscoveryInput } from "./discovery.js";
import { endpointFor } from "./endpoint.js";
import { ClientErrorCode, DaemonError } from "./errors.js";
import {
  boundsAfterWelcome,
  boundsBeforeWelcome,
  encodeFrame,
  encodeFrameParts,
  FrameDecoder,
  FrameType,
  headerText,
  isWellFormed,
  type Frame
} from "./frame.js";
import {
  cancelHeader,
  goodbyeHeader,
  helloHeader,
  parseGoodbye,
  parseResponse,
  requestText,
  WIRE_VERSION,
  type Hello,
  type Priority,
  type Welcome
} from "./messages.js";

export interface DaemonIdentity {
  kind: "trusted";
  name: string;
}

export interface ConnectOptions {
  /** The data folder of the daemon. */
  dataDir: string;
  identity: DaemonIdentity;
  /** Capabilities the caller requires. */
  want?: string[];
  /** The nodetool-daemon binary to start. Default: NODETOOL_DAEMON_PATH, then beside process.execPath. */
  daemonPath?: string;
  /** Default true: start the daemon when no endpoint answers. */
  start?: boolean;
  /** Arguments after `serve --database <path> --status <fd>`, for tests. */
  daemonArgs?: string[];
}

export interface CallOptions {
  signal?: AbortSignal;
  /** The client deadline (4.7). Default, also for 0 or less: 30 s, and 60 s for documents.save and assets.import. */
  timeoutMs?: number;
  /** 0 interactive, 1 default, 2 background. */
  priority?: Priority;
}

export interface CallResult {
  result: unknown;
  /** The response payload. Absent when the response carried no bytes. */
  payload?: Uint8Array;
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
type Repeat = "read" | "save" | "import" | "write";

const READ_METHODS = new Set([
  "documents.load",
  "documents.versions",
  "documents.version",
  "settings.list",
  "settings.get",
  "settings.toolRules",
  "daemon.status",
  "secrets.list",
  "secrets.get",
  "assets.textVersions",
  "assets.textVersion",
  "rows.get",
  "rows.getMany",
  "rows.list",
  "rows.loadDocument"
]);

// The repeat classes of client.cpp. Only the named reads are sent again:
// rows.put, rows.patch and rows.batch, and any method the list does not name,
// complete with outcome_unknown.
function repeatOf(method: string): Repeat {
  if (method === "documents.save") {
    return "save";
  }
  if (method === "assets.import") {
    return "import";
  }
  return READ_METHODS.has(method) ? "read" : "write";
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
  /** 0: waiting for credit or for a connection. */
  wireId: number;
  /** The caller has its result. The id still holds credit until the response. */
  finished: boolean;
  /** An assets.import sent a second time (4.10). */
  resent: boolean;
  timer: NodeJS.Timeout | undefined;
  detach: (() => void) | undefined;
  resolve: (value: CallResult) => void;
  reject: (error: DaemonError) => void;
}

/**
 * One connection to the daemon of one data folder. Calls can be pipelined,
 * and responses arrive in any order. Single-threaded: every method runs on the
 * event loop that created the client.
 */
export class DaemonClient {
  private socket: Socket | null = null;
  private decoder = new FrameDecoder();
  private welcomeValue: Welcome;
  private capabilitySet: ReadonlySet<string>;
  private nextLocalId = 1;
  private nextWireId = 1;
  // By local id, in call order.
  private readonly pending = new Map<number, Pending>();
  // Wire id -> local id and payload bytes, for the ids that hold credit.
  private readonly open = new Map<number, { localId: number; bytes: number }>();
  private openBytes = 0;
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
    session: Connected
  ) {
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
    if (process.platform === "win32") {
      throw new DaemonError(ClientErrorCode.unsupported, "The daemon client has no Windows named pipe transport yet");
    }
    if (options.identity?.kind !== "trusted" || !options.identity.name) {
      throw new DaemonError(ClientErrorCode.validation, "identity must be {kind: \"trusted\", name}");
    }
    const endpoint = await endpointFor(options.dataDir);
    const want = [...(options.want ?? [])];
    const hello: Hello = {
      protocol: { min: WIRE_VERSION, max: WIRE_VERSION },
      client: { name: options.identity.name, version: "", pid: process.pid, daemonVersion: "" },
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
    const session = await discover(input);
    // The daemon refuses a missing capability at hello. This check also holds for a daemon that does not.
    const missing = missingCapability(session.welcome, want);
    if (missing !== undefined) {
      session.socket.destroy();
      throw lacks(missing);
    }
    return new DaemonClient(input, session);
  }

  /** The capabilities of the current connection's welcome. */
  get capabilities(): ReadonlySet<string> {
    return this.capabilitySet;
  }

  /** The welcome of the current connection. */
  get welcome(): Welcome {
    return this.welcomeValue;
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
    const body = payload ?? new Uint8Array();
    const limit = this.welcomeValue.limits.maxPayloadBytes;
    if (body.length > limit) {
      return Promise.reject(
        new DaemonError(ClientErrorCode.tooLarge, `the payload is above the daemon's limit of ${limit} bytes`, { limit })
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
        repeat: repeatOf(method),
        wireId: 0,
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
          : method === "documents.save" || method === "assets.import"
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
      if (this.socket) {
        this.pump();
      } else {
        this.scheduleReconnect(0);
      }
    });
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
    const socket = this.socket;
    this.socket = null;
    if (socket === null || socket.destroyed) {
      socket?.destroy();
      this.closePromise = Promise.resolve();
      return this.closePromise;
    }
    this.closePromise = new Promise<void>((resolve) => {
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
    this.pump();
  }

  private onData(socket: Socket, chunk: Uint8Array): void {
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

  private onResponse(socket: Socket, frame: Frame): void {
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
      return;
    }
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
  }

  // The connection is gone: sort the in-flight requests by the classes of 4.10.
  // After a violation of the daemon (4.2) no in-flight request is sent again:
  // the client cannot tell which one the bad frame answered, and a repeat
  // could meet the same fault until its deadline. Each fails with `protocol`.
  private lost(socket: Socket, reason: string, violation = false): void {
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
    if (this.pending.size > 0) {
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
    if (this.closed || this.pending.size === 0) {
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
      if (this.pending.size === 0) {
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
  }

  private failWaiting(error: DaemonError): void {
    for (const entry of this.pending.values()) {
      if (!entry.finished) {
        this.settle(entry, error);
      }
    }
    this.pending.clear();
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
      // A request can wait through a reconnect to a daemon with a smaller limit.
      if (best.payload.length > limits.maxPayloadBytes) {
        this.pending.delete(best.localId);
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
        this.settle(best, new DaemonError(ClientErrorCode.validation, `the request does not fit a frame: ${(error as Error).message}`));
        continue;
      }
      this.nextWireId += 1;
      best.wireId = wireId;
      this.open.set(wireId, { localId: best.localId, bytes: best.payload.length });
      this.openBytes += best.payload.length;
      socket.cork();
      socket.write(parts[0]);
      if (parts[1].length > 0) {
        socket.write(parts[1]);
      }
      socket.uncork();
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
  }

  private settle(entry: Pending, outcome: CallResult | DaemonError): void {
    clearTimeout(entry.timer);
    entry.detach?.();
    entry.finished = true;
    if (outcome instanceof DaemonError) {
      entry.reject(outcome);
    } else {
      entry.resolve(outcome);
    }
  }
}
